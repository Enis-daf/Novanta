// Espace client · Tâches, côté serveur : lectures (service_role, toujours filtrées sur la société
// issue du contrôle d'accès), écritures par les fonctions taches_* et enveloppe commune des routes.
// La société et l'acteur viennent exclusivement de lib/espaceClientAcces.ts, jamais du corps.
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { accesEspaceClient, type AccesEspaceClient, type Acteur, type Operation } from "./espaceClientAcces";
import {
  LIMITES,
  reponseErreurSql,
  type ChantierLie,
  type Commentaire,
  type ElementChecklist,
  type EvenementTache,
  type FicheTache,
  type FiltresTaches,
  type Personne,
  type Tache,
  type TacheLiee,
} from "./taches";

export interface ContexteTaches {
  admin: SupabaseClient;
  societeId: string;
  acteur: Acteur;
}

/** Erreur métier remontée par une fonction SQL ou une lecture, déjà traduite en HTTP. */
export class ErreurTaches extends Error {
  constructor(
    readonly statut: number,
    message: string,
    readonly code?: string
  ) {
    super(message);
  }
}

type Controle = (
  req: NextRequest,
  demande: { fonctionnalite: "taches"; operation: Operation; societeDemandee?: string | null },
  journal: string
) => Promise<AccesEspaceClient>;

/**
 * Enveloppe de chaque route /api/taches : contrôle d'accès (lecture pour GET, écriture sinon), puis
 * traitement. `?societe=` n'est pris en compte que pour l'opérateur Novanta (ignoré pour un client).
 */
export async function routeTaches(
  req: NextRequest,
  operation: Operation,
  journal: string,
  traitement: (ctx: ContexteTaches) => Promise<NextResponse>,
  controle: Controle = accesEspaceClient
): Promise<NextResponse> {
  const acces = await controle(req, { fonctionnalite: "taches", operation, societeDemandee: req.nextUrl.searchParams.get("societe") }, journal);
  if (!acces.ok) return acces.reponse;
  try {
    return await traitement({ admin: acces.admin, societeId: acces.societeId, acteur: acces.acteur });
  } catch (erreur) {
    if (erreur instanceof ErreurTaches) {
      if (erreur.statut >= 500) console.error(`[${journal}] échec`, erreur.code ?? "inconnu");
      return NextResponse.json({ error: erreur.message }, { status: erreur.statut });
    }
    // Code seulement : jamais de contenu de tâche dans les journaux.
    console.error(`[${journal}] échec inattendu`, (erreur as { code?: string })?.code ?? "inconnu");
    return NextResponse.json({ error: "L'opération n'a pas pu être enregistrée." }, { status: 500 });
  }
}

/** Corps JSON, ou 400. */
export async function lireCorps(req: NextRequest): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new ErreurTaches(400, "Requête invalide.");
  }
}

// ---------------------------------------------------------------------------------------------
// Écritures
// ---------------------------------------------------------------------------------------------

const FONCTIONS = [
  "taches_creer",
  "taches_modifier",
  "taches_deplacer",
  "taches_archiver",
  "taches_checklist_ajouter",
  "taches_checklist_modifier",
  "taches_checklist_supprimer",
  "taches_commentaire_ajouter",
  "taches_commentaire_modifier",
  "taches_commentaire_supprimer",
  "taches_personne_creer",
  "taches_personne_modifier",
  "taches_personne_archiver",
  "taches_dependance_ajouter",
  "taches_dependance_supprimer",
] as const;
export type FonctionTaches = (typeof FONCTIONS)[number];

/** Appelle une fonction taches_* avec la société et l'acteur du contrôle d'accès. */
export async function ecrire<T = unknown>(ctx: ContexteTaches, fonction: FonctionTaches, parametres: Record<string, unknown>): Promise<T> {
  const { data, error } = await ctx.admin.rpc(fonction, {
    ...parametres,
    p_organisation: ctx.societeId,
    p_acteur_kind: ctx.acteur.type,
    p_acteur_user: ctx.acteur.userId,
  });
  if (error) {
    const { statut, message } = reponseErreurSql(error);
    throw new ErreurTaches(statut, message, error.code);
  }
  return data as T;
}

// ---------------------------------------------------------------------------------------------
// Lectures
// ---------------------------------------------------------------------------------------------

const COLONNES_TACHE =
  "id, title, description, status, priority, assignee_person_id, start_date, due_date, initiative_id, position, completed_at, archived_at, created_by_kind, created_at, updated_at, initiative:action_initiatives(id, title, status)";

interface LigneTache {
  id: string;
  title: string;
  description: string;
  status: Tache["statut"];
  priority: Tache["priorite"];
  assignee_person_id: string | null;
  start_date: string | null;
  due_date: string | null;
  initiative_id: string | null;
  position: number;
  completed_at: string | null;
  archived_at: string | null;
  created_by_kind: Tache["creePar"];
  created_at: string;
  updated_at: string;
  initiative: { id: string; title: string; status: ChantierLie["statut"] } | { id: string; title: string; status: ChantierLie["statut"] }[] | null;
}

function versTache(l: LigneTache, predecesseurs: string[] = []): Tache {
  const chantier = Array.isArray(l.initiative) ? (l.initiative[0] ?? null) : l.initiative;
  return {
    id: l.id,
    titre: l.title,
    description: l.description,
    statut: l.status,
    priorite: l.priority,
    responsable: l.assignee_person_id,
    predecesseurs,
    debut: l.start_date,
    echeance: l.due_date,
    chantier: l.initiative_id && chantier ? { id: chantier.id, titre: chantier.title, statut: chantier.status } : null,
    position: l.position,
    termineeLe: l.completed_at,
    archiveeLe: l.archived_at,
    creePar: l.created_by_kind,
    creeLe: l.created_at,
    modifieeLe: l.updated_at,
  };
}

function echecLecture(error: { code?: string }): never {
  throw new ErreurTaches(500, "Les tâches n'ont pas pu être lues.", error.code);
}

export async function listerTaches(ctx: ContexteTaches, filtres: FiltresTaches): Promise<{ taches: Tache[]; tronquee: boolean }> {
  let q = ctx.admin.from("tasks").select(COLONNES_TACHE).eq("organization_id", ctx.societeId);
  q = filtres.archivees ? q.not("archived_at", "is", null) : q.is("archived_at", null);
  if (filtres.statuts.length) q = q.in("status", filtres.statuts);
  if (filtres.priorites.length) q = q.in("priority", filtres.priorites);
  if (filtres.responsable === "aucun") q = q.is("assignee_person_id", null);
  else if (filtres.responsable) q = q.eq("assignee_person_id", filtres.responsable);
  if (filtres.chantier === "aucun") q = q.is("initiative_id", null);
  else if (filtres.chantier) q = q.eq("initiative_id", filtres.chantier);
  if (filtres.sansEcheance) q = q.is("due_date", null);
  if (filtres.echeanceDu) q = q.gte("due_date", filtres.echeanceDu);
  if (filtres.echeanceAu) q = q.lte("due_date", filtres.echeanceAu);
  const { data, error } = await q.order("position").order("created_at").order("id").limit(LIMITES.liste + 1);
  if (error) echecLecture(error);
  const lignes = ((data ?? []) as unknown as LigneTache[]).slice(0, LIMITES.liste + 1);
  const gardees = lignes.slice(0, LIMITES.liste);
  const predecesseurs = await lirePredecesseurs(ctx, gardees.map((l) => l.id));
  return { taches: gardees.map((l) => versTache(l, predecesseurs.get(l.id) ?? [])), tronquee: lignes.length > LIMITES.liste };
}

/** Prédécesseurs des tâches données, par successeur (dépendances de la même société uniquement). */
async function lirePredecesseurs(ctx: ContexteTaches, ids: string[]): Promise<Map<string, string[]>> {
  const parTache = new Map<string, string[]>();
  if (!ids.length) return parTache;
  const { data, error } = await ctx.admin
    .from("task_dependencies")
    .select("predecessor_id, successor_id")
    .eq("organization_id", ctx.societeId)
    .in("successor_id", ids)
    .limit(ids.length * 50);
  if (error) echecLecture(error);
  for (const d of (data ?? []) as { predecessor_id: string; successor_id: string }[]) {
    parTache.set(d.successor_id, [...(parTache.get(d.successor_id) ?? []), d.predecessor_id]);
  }
  return parTache;
}

/** Fiche complète, ou null si la tâche n'existe pas dans cette société. */
export async function lireFiche(ctx: ContexteTaches, tacheId: string): Promise<FicheTache | null> {
  const { data, error } = await ctx.admin.from("tasks").select(COLONNES_TACHE).eq("organization_id", ctx.societeId).eq("id", tacheId).maybeSingle();
  if (error) echecLecture(error);
  if (!data) return null;
  const tache = versTache(data as unknown as LigneTache);

  const [checklist, commentaires, historique, liens] = await Promise.all([
    ctx.admin
      .from("task_checklist_items")
      .select("id, label, done, position")
      .eq("organization_id", ctx.societeId)
      .eq("task_id", tacheId)
      .order("position"),
    ctx.admin
      .from("task_comments")
      .select("id, author_kind, author_user, body, created_at, edited_at")
      .eq("organization_id", ctx.societeId)
      .eq("task_id", tacheId)
      .is("deleted_at", null)
      .order("created_at"),
    ctx.admin
      .from("task_events")
      .select("id, actor_kind, kind, details, at")
      .eq("organization_id", ctx.societeId)
      .eq("task_id", tacheId)
      .order("id")
      .limit(1000),
    ctx.admin
      .from("task_dependencies")
      .select("predecessor_id, successor_id")
      .eq("organization_id", ctx.societeId)
      .or(`predecessor_id.eq.${tacheId},successor_id.eq.${tacheId}`)
      .limit(500),
  ]);
  for (const r of [checklist, commentaires, historique, liens]) if (r.error) echecLecture(r.error);

  const couples = (liens.data ?? []) as { predecessor_id: string; successor_id: string }[];
  const idsLies = [...new Set(couples.map((d) => (d.successor_id === tacheId ? d.predecessor_id : d.successor_id)))];
  const lies = new Map<string, TacheLiee>();
  if (idsLies.length) {
    const r = await ctx.admin.from("tasks").select("id, title, status, archived_at").eq("organization_id", ctx.societeId).in("id", idsLies);
    if (r.error) echecLecture(r.error);
    for (const t of (r.data ?? []) as { id: string; title: string; status: Tache["statut"]; archived_at: string | null }[]) {
      lies.set(t.id, { id: t.id, titre: t.title, statut: t.status, archivee: t.archived_at !== null });
    }
  }
  const liees = (ids: string[]) => ids.map((id) => lies.get(id)).filter((t): t is TacheLiee => Boolean(t));

  return {
    ...tache,
    predecesseurs: couples.filter((d) => d.successor_id === tacheId).map((d) => d.predecessor_id),
    dependDe: liees(couples.filter((d) => d.successor_id === tacheId).map((d) => d.predecessor_id)),
    bloque: liees(couples.filter((d) => d.predecessor_id === tacheId).map((d) => d.successor_id)),
    checklist: ((checklist.data ?? []) as { id: string; label: string; done: boolean; position: number }[]).map(
      (e): ElementChecklist => ({ id: e.id, libelle: e.label, fait: e.done, position: e.position })
    ),
    commentaires: (
      (commentaires.data ?? []) as { id: string; author_kind: "client" | "novanta"; author_user: string; body: string; created_at: string; edited_at: string | null }[]
    ).map(
      (c): Commentaire => ({
        id: c.id,
        auteur: c.author_kind,
        estAuteur: c.author_kind === ctx.acteur.type && c.author_user === ctx.acteur.userId,
        texte: c.body,
        creeLe: c.created_at,
        modifieLe: c.edited_at,
      })
    ),
    historique: ((historique.data ?? []) as { id: number; actor_kind: EvenementTache["acteur"]; kind: EvenementTache["type"]; details: Record<string, unknown>; at: string }[]).map(
      (e): EvenementTache => ({ id: e.id, type: e.kind, acteur: e.actor_kind, details: e.details ?? {}, le: e.at })
    ),
  };
}

/** Chantiers de la société (filtre de la liste, titres) ; seul un chantier « active » est rattachable. */
export async function listerChantiers(ctx: ContexteTaches): Promise<ChantierLie[]> {
  const { data, error } = await ctx.admin
    .from("action_initiatives")
    .select("id, title, status")
    .eq("organization_id", ctx.societeId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) echecLecture(error);
  return ((data ?? []) as { id: string; title: string; status: ChantierLie["statut"] }[]).map((c) => ({ id: c.id, titre: c.title, statut: c.status }));
}

/** Personnes de la société, archivées comprises (pour afficher le responsable des anciennes tâches). */
export async function listerPersonnes(ctx: ContexteTaches): Promise<Personne[]> {
  const { data, error } = await ctx.admin
    .from("task_people")
    .select("id, first_name, last_name, initials, color, archived_at")
    .eq("organization_id", ctx.societeId)
    .order("first_name")
    .order("last_name")
    .limit(200);
  if (error) echecLecture(error);
  return ((data ?? []) as { id: string; first_name: string; last_name: string; initials: string; color: Personne["couleur"]; archived_at: string | null }[]).map((p) => ({
    id: p.id,
    prenom: p.first_name,
    nom: p.last_name,
    initiales: p.initials,
    couleur: p.color,
    archivee: p.archived_at !== null,
  }));
}
