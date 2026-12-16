// Espace client · Documents, côté serveur : lectures (service_role, toujours filtrées sur la société
// issue du contrôle d'accès), écritures par les fonctions documents_*, accès à l'espace de stockage
// privé « documents » et enveloppe commune des routes. La société et l'acteur viennent
// exclusivement de lib/espaceClientAcces.ts, jamais du corps de la requête.
import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { accesEspaceClient, type AccesEspaceClient, type Acteur, type Operation } from "./espaceClientAcces";
import { reponseErreurSql } from "./taches";
import {
  LIMITES_DOCUMENTS,
  motifRecherche,
  type Auteur,
  type Bibliotheque,
  type DocumentBibliotheque,
  type Dossier,
  type Extension,
  type TacheAssociee,
} from "./documents";

export const ESPACE_STOCKAGE = "documents";
/** Durée de validité des URL d'aperçu et de téléchargement. */
export const DUREE_URL_SECONDES = 60;

export interface ContexteDocuments {
  admin: SupabaseClient;
  societeId: string;
  acteur: Acteur;
  // Faux seulement pour l'opérateur sur une société hors Pilotage (lecture seule).
  ecriture: boolean;
}

export class ErreurDocuments extends Error {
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
  demande: { fonctionnalite: "documents"; operation: Operation; societeDemandee?: string | null },
  journal: string
) => Promise<AccesEspaceClient>;

/** Enveloppe de chaque route /api/documents : contrôle d'accès (lecture pour GET, écriture sinon). */
export async function routeDocuments(
  req: NextRequest,
  operation: Operation,
  journal: string,
  traitement: (ctx: ContexteDocuments) => Promise<NextResponse>,
  controle: Controle = accesEspaceClient
): Promise<NextResponse> {
  const acces = await controle(req, { fonctionnalite: "documents", operation, societeDemandee: req.nextUrl.searchParams.get("societe") }, journal);
  if (!acces.ok) return acces.reponse;
  try {
    return await traitement({
      admin: acces.admin,
      societeId: acces.societeId,
      acteur: acces.acteur,
      ecriture: acces.capacites.canViewDocuments === true,
    });
  } catch (erreur) {
    return reponseErreur(erreur, journal);
  }
}

export function reponseErreur(erreur: unknown, journal: string): NextResponse {
  if (erreur instanceof ErreurDocuments) {
    if (erreur.statut >= 500) console.error(`[${journal}] échec`, erreur.code ?? "inconnu");
    return NextResponse.json({ error: erreur.message }, { status: erreur.statut });
  }
  // Code seulement : jamais de nom de document dans les journaux.
  console.error(`[${journal}] échec inattendu`, (erreur as { code?: string })?.code ?? "inconnu");
  return NextResponse.json({ error: "L'opération n'a pas pu être enregistrée." }, { status: 500 });
}

export async function lireCorpsDocuments(req: NextRequest): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new ErreurDocuments(400, "Requête invalide.");
  }
}

// ---------------------------------------------------------------------------------------------
// Écritures
// ---------------------------------------------------------------------------------------------

export type FonctionDocuments =
  | "documents_dossier_creer"
  | "documents_dossier_renommer"
  | "documents_dossier_supprimer"
  | "documents_depot_ouvrir"
  | "documents_depot_confirmer"
  | "documents_depot_refuser"
  | "documents_renommer"
  | "documents_deplacer"
  | "documents_supprimer"
  | "documents_consulter"
  | "documents_lier"
  | "documents_delier";

/** Appelle une fonction documents_* avec la société et l'acteur du contrôle d'accès. */
export async function ecrireDocuments<T = unknown>(
  ctx: Pick<ContexteDocuments, "admin" | "societeId" | "acteur">,
  fonction: FonctionDocuments,
  parametres: Record<string, unknown>
): Promise<T> {
  const { data, error } = await ctx.admin.rpc(fonction, {
    ...parametres,
    p_organisation: ctx.societeId,
    p_acteur_kind: ctx.acteur.type,
    p_acteur_user: ctx.acteur.userId,
  });
  if (error) {
    const { statut, message } = reponseErreurSql(error);
    throw new ErreurDocuments(statut, message, error.code);
  }
  return data as T;
}

/** Toute écriture est refusée en lecture seule (opérateur sur une société sortie de Pilotage). */
export function exigerEcriture(ctx: ContexteDocuments): void {
  if (!ctx.ecriture) throw new ErreurDocuments(403, "Bibliothèque en lecture seule.");
}

// ---------------------------------------------------------------------------------------------
// Lectures
// ---------------------------------------------------------------------------------------------

export const COLONNES_DOCUMENT = "id, folder_id, name, extension, size_bytes, uploaded_by_kind, available_at, updated_at";

export interface LigneDocument {
  id: string;
  folder_id: string | null;
  name: string;
  extension: Extension;
  size_bytes: number | string;
  uploaded_by_kind: Auteur;
  available_at: string;
  updated_at: string;
}

export function versDocument(l: LigneDocument, acteur: Acteur): DocumentBibliotheque {
  return {
    id: l.id,
    dossierId: l.folder_id,
    nom: l.name,
    extension: l.extension,
    taille: Number(l.size_bytes),
    deposePar: l.uploaded_by_kind,
    deposeLe: l.available_at,
    modifieLe: l.updated_at,
    supprimable: acteur.type === "novanta" || l.uploaded_by_kind === "client",
  };
}

function echecLecture(error: { code?: string }): never {
  throw new ErreurDocuments(500, "La bibliothèque n'a pas pu être lue.", error.code);
}

/** Dossiers (avec leur nombre de documents) et derniers ajouts ; crée les dossiers proposés à la première ouverture. */
export async function lireBibliotheque(ctx: ContexteDocuments): Promise<Bibliotheque> {
  if (ctx.ecriture) {
    const { error } = await ctx.admin.rpc("documents_initialiser", { p_organisation: ctx.societeId });
    if (error) echecLecture(error);
  }
  const [dossiers, rangements, recents] = await Promise.all([
    ctx.admin.from("document_folders").select("id, parent_id, name, position").eq("organization_id", ctx.societeId).order("position").order("name").limit(2000),
    ctx.admin
      .from("documents")
      .select("folder_id")
      .eq("organization_id", ctx.societeId)
      .eq("status", "available")
      .is("deleted_at", null)
      .limit(20000),
    ctx.admin
      .from("documents")
      .select(COLONNES_DOCUMENT)
      .eq("organization_id", ctx.societeId)
      .eq("status", "available")
      .is("deleted_at", null)
      .order("available_at", { ascending: false })
      .limit(LIMITES_DOCUMENTS.recents),
  ]);
  for (const r of [dossiers, rangements, recents]) if (r.error) echecLecture(r.error);
  const parDossier = new Map<string, number>();
  for (const r of (rangements.data ?? []) as { folder_id: string | null }[]) {
    if (r.folder_id) parDossier.set(r.folder_id, (parDossier.get(r.folder_id) ?? 0) + 1);
  }
  return {
    dossiers: ((dossiers.data ?? []) as { id: string; parent_id: string | null; name: string; position: number }[]).map(
      (d): Dossier => ({ id: d.id, parentId: d.parent_id, nom: d.name, position: d.position, documents: parDossier.get(d.id) ?? 0 })
    ),
    recents: ((recents.data ?? []) as LigneDocument[]).map((l) => versDocument(l, ctx.acteur)),
    ecriture: ctx.ecriture,
  };
}

/** Documents d'un dossier (null = racine), ou résultats d'une recherche par nom dans toute la bibliothèque. */
export async function listerDocuments(
  ctx: ContexteDocuments,
  filtre: { dossier: string | null } | { recherche: string }
): Promise<{ documents: DocumentBibliotheque[]; tronquee: boolean }> {
  let q = ctx.admin.from("documents").select(COLONNES_DOCUMENT).eq("organization_id", ctx.societeId).eq("status", "available").is("deleted_at", null);
  let limite: number = LIMITES_DOCUMENTS.liste;
  if ("recherche" in filtre) {
    q = q.ilike("name", motifRecherche(filtre.recherche));
    limite = LIMITES_DOCUMENTS.recherche;
  } else {
    q = filtre.dossier ? q.eq("folder_id", filtre.dossier) : q.is("folder_id", null);
  }
  const { data, error } = await q.order("name").order("id").limit(limite + 1);
  if (error) echecLecture(error);
  const lignes = (data ?? []) as LigneDocument[];
  return { documents: lignes.slice(0, limite).map((l) => versDocument(l, ctx.acteur)), tronquee: lignes.length > limite };
}

/** Un document disponible de la société et les tâches auxquelles il est associé. */
export async function lireDocument(ctx: ContexteDocuments, id: string): Promise<{ document: DocumentBibliotheque; taches: TacheAssociee[] } | null> {
  const { data, error } = await ctx.admin
    .from("documents")
    .select(COLONNES_DOCUMENT)
    .eq("organization_id", ctx.societeId)
    .eq("id", id)
    .eq("status", "available")
    .is("deleted_at", null)
    .maybeSingle();
  if (error) echecLecture(error);
  if (!data) return null;
  const liens = await ctx.admin.from("task_documents").select("task_id").eq("organization_id", ctx.societeId).eq("document_id", id).limit(500);
  if (liens.error) echecLecture(liens.error);
  const ids = ((liens.data ?? []) as { task_id: string }[]).map((l) => l.task_id);
  let taches: TacheAssociee[] = [];
  if (ids.length) {
    const t = await ctx.admin.from("tasks").select("id, title, status, archived_at").eq("organization_id", ctx.societeId).in("id", ids);
    if (t.error) echecLecture(t.error);
    taches = ((t.data ?? []) as { id: string; title: string; status: string; archived_at: string | null }[]).map((x) => ({
      id: x.id,
      titre: x.title,
      statut: x.status,
      archivee: x.archived_at !== null,
    }));
  }
  return { document: versDocument(data as LigneDocument, ctx.acteur), taches };
}

/** Documents associés à une tâche de la société (supprimés exclus), ou null si la tâche n'existe pas. */
export async function documentsDeLaTache(
  ctx: Pick<ContexteDocuments, "admin" | "societeId" | "acteur">,
  tacheId: string
): Promise<DocumentBibliotheque[] | null> {
  const tache = await ctx.admin.from("tasks").select("id").eq("organization_id", ctx.societeId).eq("id", tacheId).maybeSingle();
  if (tache.error) echecLecture(tache.error);
  if (!tache.data) return null;
  const liens = await ctx.admin.from("task_documents").select("document_id, linked_at").eq("organization_id", ctx.societeId).eq("task_id", tacheId).limit(500);
  if (liens.error) echecLecture(liens.error);
  const ids = ((liens.data ?? []) as { document_id: string }[]).map((l) => l.document_id);
  if (!ids.length) return [];
  const docs = await ctx.admin
    .from("documents")
    .select(COLONNES_DOCUMENT)
    .eq("organization_id", ctx.societeId)
    .in("id", ids)
    .eq("status", "available")
    .is("deleted_at", null)
    .order("name");
  if (docs.error) echecLecture(docs.error);
  return ((docs.data ?? []) as LigneDocument[]).map((l) => versDocument(l, ctx.acteur));
}

// ---------------------------------------------------------------------------------------------
// Stockage privé
// ---------------------------------------------------------------------------------------------

function echecStockage(motif: string): never {
  throw new ErreurDocuments(502, motif);
}

/** URL de dépôt direct navigateur → stockage, pour un chemin généré par documents_depot_ouvrir. */
export async function urlDeDepot(admin: SupabaseClient, chemin: string): Promise<{ jeton: string }> {
  const { data, error } = await admin.storage.from(ESPACE_STOCKAGE).createSignedUploadUrl(chemin);
  if (error || !data) echecStockage("Le dépôt n'a pas pu être préparé. Réessayez.");
  return { jeton: data.token };
}

/** Contenu réel d'un objet déposé (null s'il n'a jamais été reçu). */
export async function lireObjet(admin: SupabaseClient, chemin: string): Promise<Uint8Array | null> {
  const { data, error } = await admin.storage.from(ESPACE_STOCKAGE).download(chemin);
  if (error || !data) return null;
  return new Uint8Array(await data.arrayBuffer());
}

export async function supprimerObjets(admin: SupabaseClient, chemins: string[]): Promise<boolean> {
  if (!chemins.length) return true;
  const { error } = await admin.storage.from(ESPACE_STOCKAGE).remove(chemins);
  return !error;
}

/** URL signée de 60 s, servie par le domaine Supabase (jamais par Novanta) ; en pièce jointe pour un téléchargement. */
export async function urlSignee(admin: SupabaseClient, chemin: string, telechargement: string | null): Promise<string> {
  const { data, error } = await admin.storage
    .from(ESPACE_STOCKAGE)
    .createSignedUrl(chemin, DUREE_URL_SECONDES, telechargement ? { download: telechargement } : undefined);
  if (error || !data?.signedUrl) echecStockage("Le document n'a pas pu être ouvert. Réessayez.");
  return data.signedUrl;
}

export function empreinteSha256(octets: Uint8Array): string {
  return createHash("sha256").update(octets).digest("hex");
}
