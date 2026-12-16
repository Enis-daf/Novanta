import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { Capacite, Capacites, chargerDroitsOrganisation, refusOffre } from "./offres";
import { estOperateurNovanta, estUuid } from "./operateurNovanta";

/**
 * Contrôle d'accès UNIQUE de l'espace client (Tâches, Documents) et de l'espace opérateur /novanta.
 * Appelé en tête de chaque route, revérifié à chaque appel, sans cache. Les tables de ces
 * fonctionnalités sont fermées au navigateur : seules les routes y accèdent, en service_role, APRÈS
 * ce contrôle, et toujours sur la société qu'il renvoie.
 *
 * Chaîne :
 *  1. session valide (sinon 401) ;
 *  2. acteur : l'opérateur Novanta (lib/operateurNovanta.ts) ou le client ;
 *  3. société : celle du client, dérivée de sa session (un identifiant envoyé est ignoré) ; pour
 *     l'opérateur, celle qu'il demande, qui doit exister (sinon 404) — sans demande, la sienne ;
 *  4. environnement : hors Production Vercel (Preview, poste local, variable absente — toutes ces
 *     bases sont la base de production), seul le Compte démo est accessible, au client comme à
 *     l'opérateur (sinon 404) ;
 *  5. offre : Tâches et Documents exigent Pilotage (sinon 403 + offre requise), sauf une exception :
 *     l'opérateur garde la LECTURE des documents d'une société sortie de Pilotage, pour les lui
 *     restituer. Aucune écriture hors Pilotage.
 */

export type Fonctionnalite = "taches" | "documents";
export type Operation = "lecture" | "ecriture";
export type TypeActeur = "client" | "novanta";

export interface Acteur {
  type: TypeActeur;
  userId: string;
}

/** Compte démo : seule société ouverte hors Production. Identifiant immuable, jamais le nom affiché. */
export const SOCIETE_DEMO = "9d5170e6-019f-41ae-9782-c86085cb59cd";

export const CAPACITE_PAR_FONCTIONNALITE: Record<Fonctionnalite, Capacite> = {
  taches: "canViewTasks",
  documents: "canViewDocuments",
};

/** Production seulement si Vercel le dit exactement : toute autre valeur, ou son absence, ne l'est pas. */
export function estProduction(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VERCEL_ENV === "production";
}

export function societeOuverteDansEnvironnement(societeId: string, production: boolean): boolean {
  return production || societeId === SOCIETE_DEMO;
}

export type Verdict = { ok: true } | { ok: false; statut: 403; capacite: Capacite } | { ok: false; statut: 404 };

/** Règle pure, une fois la société résolue : environnement, puis offre et exception opérateur. */
export function verdictAcces(entree: {
  acteur: TypeActeur;
  societeId: string;
  production: boolean;
  capacites: Capacites;
  fonctionnalite: Fonctionnalite;
  operation: Operation;
}): Verdict {
  if (!societeOuverteDansEnvironnement(entree.societeId, entree.production)) return { ok: false, statut: 404 };
  const capacite = CAPACITE_PAR_FONCTIONNALITE[entree.fonctionnalite];
  if (entree.capacites[capacite] === true) return { ok: true };
  if (entree.acteur === "novanta" && entree.fonctionnalite === "documents" && entree.operation === "lecture") return { ok: true };
  return { ok: false, statut: 403, capacite };
}

export interface DependancesEspaceClient {
  env: NodeJS.ProcessEnv;
  authentifier: (req: NextRequest) => Promise<{ supabase: SupabaseClient; user: User } | null>;
  // Client service_role (lib/supabaseAdmin.ts) : null si non configuré ⇒ accès refusé.
  admin: SupabaseClient | null;
  // Société du client, dérivée de sa session (getOrCreateCompanyForBilling).
  societeDuClient: (supabase: SupabaseClient, user: User) => Promise<string | null>;
  // Existence d'une société, lue en service_role (demande de l'opérateur).
  societeExiste: (admin: SupabaseClient, societeId: string) => Promise<boolean>;
  // Capacités de l'offre effective de la société (lib/offres.ts).
  capacites: (client: SupabaseClient, societeId: string) => Promise<Capacites>;
}

export type AccesEspaceClient =
  | { ok: true; acteur: Acteur; societeId: string; admin: SupabaseClient; capacites: Capacites }
  | { ok: false; reponse: NextResponse };

const introuvable = () => NextResponse.json({ error: "Introuvable." }, { status: 404 });

export async function verifierAccesEspaceClient(
  req: NextRequest,
  demande: { fonctionnalite: Fonctionnalite; operation: Operation; societeDemandee?: string | null },
  deps: DependancesEspaceClient,
  journal: string
): Promise<AccesEspaceClient> {
  let auth: { supabase: SupabaseClient; user: User } | null;
  try {
    auth = await deps.authentifier(req);
  } catch {
    auth = null;
  }
  if (!auth) return { ok: false, reponse: NextResponse.json({ error: "Authentification requise." }, { status: 401 }) };
  if (!deps.admin) {
    console.error(`[${journal}] client service_role non configuré : accès refusé`);
    return { ok: false, reponse: NextResponse.json({ error: "Service indisponible." }, { status: 503 }) };
  }
  const admin = deps.admin;
  const operateur = estOperateurNovanta(auth.user.id, deps.env);
  const demandee = demande.societeDemandee ?? null;

  try {
    let societeId: string | null;
    let lecteurOffre: SupabaseClient;
    if (operateur && demandee !== null) {
      // Seul l'opérateur choisit une société ; une valeur mal formée ou inconnue n'existe pas.
      if (!estUuid(demandee) || !(await deps.societeExiste(admin, demandee))) return { ok: false, reponse: introuvable() };
      societeId = demandee;
      lecteurOffre = admin;
    } else {
      // Client (ou opérateur sur sa propre société) : la société vient de la session. Un identifiant
      // envoyé par un client est ignoré, jamais une erreur qui révélerait son existence.
      societeId = await deps.societeDuClient(auth.supabase, auth.user);
      lecteurOffre = auth.supabase;
    }
    if (!societeId) return { ok: false, reponse: NextResponse.json({ error: "Accès refusé." }, { status: 403 }) };

    const capacites = await deps.capacites(lecteurOffre, societeId);
    const verdict = verdictAcces({
      acteur: operateur ? "novanta" : "client",
      societeId,
      production: estProduction(deps.env),
      capacites,
      fonctionnalite: demande.fonctionnalite,
      operation: demande.operation,
    });
    if (!verdict.ok) {
      return { ok: false, reponse: verdict.statut === 404 ? introuvable() : NextResponse.json(refusOffre(verdict.capacite), { status: 403 }) };
    }
    return { ok: true, acteur: { type: operateur ? "novanta" : "client", userId: auth.user.id }, societeId, admin, capacites };
  } catch (erreur) {
    // Code seulement : jamais de donnée d'entreprise dans les journaux.
    console.error(`[${journal}] accès illisible pour l'utilisateur ${auth.user.id}`, (erreur as { code?: string })?.code ?? "inconnu");
    return { ok: false, reponse: NextResponse.json({ error: "Impossible de vérifier votre accès." }, { status: 500 }) };
  }
}

/** Dépendances réelles, chargées à la demande (le client service_role ne s'importe que côté serveur). */
export async function dependancesEspaceClient(): Promise<DependancesEspaceClient> {
  const [{ requireUser }, { supabaseAdmin }, { getOrCreateCompanyForBilling }] = await Promise.all([
    import("./supabaseServer"),
    import("./supabaseAdmin"),
    import("./billing"),
  ]);
  return {
    env: process.env,
    authentifier: requireUser,
    admin: supabaseAdmin,
    societeDuClient: async (supabase, user) => (await getOrCreateCompanyForBilling(supabase, user))?.id ?? null,
    societeExiste: async (admin, societeId) => {
      const { data, error } = await admin.from("companies").select("id").eq("id", societeId).maybeSingle();
      if (error) throw error;
      return data?.id === societeId;
    },
    capacites: async (client, societeId) => (await chargerDroitsOrganisation(client, societeId)).capacites,
  };
}

/** Point d'entrée des routes : `const acces = await accesEspaceClient(req, { … }, "taches");`. */
export async function accesEspaceClient(
  req: NextRequest,
  demande: { fonctionnalite: Fonctionnalite; operation: Operation; societeDemandee?: string | null },
  journal: string
): Promise<AccesEspaceClient> {
  return verifierAccesEspaceClient(req, demande, await dependancesEspaceClient(), journal);
}
