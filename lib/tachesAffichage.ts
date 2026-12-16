// Espace client · Tâches, côté écran : filtres de la liste, dates, libellés de l'historique et
// client des routes /api/taches. Pur (aucun import navigateur) : testé dans lib/tachesAffichage.test.ts.
import {
  LIBELLES_ATTRIBUTION,
  LIBELLES_PRIORITE,
  LIBELLES_STATUT,
  STATUTS_TACHE,
  type Attribution,
  type EvenementTache,
  type PrioriteTache,
  type StatutTache,
  type Tache,
} from "./taches";

// ---------------------------------------------------------------------------------------------
// Dates (chaînes AAAA-MM-JJ, sans fuseau : une échéance est un jour, pas un instant)
// ---------------------------------------------------------------------------------------------

/** Jour courant à Paris, AAAA-MM-JJ. */
export function aujourdhuiParis(maintenant: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(maintenant);
}

export function ajouterJours(jour: string, n: number): string {
  const d = new Date(`${jour}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Dimanche de la semaine du jour (semaine du lundi au dimanche). */
export function finDeSemaine(jour: string): string {
  const jourSemaine = new Date(`${jour}T00:00:00Z`).getUTCDay(); // 0 = dimanche
  return ajouterJours(jour, (7 - jourSemaine) % 7);
}

export function finDeMois(jour: string): string {
  const d = new Date(`${jour.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}

/** 2026-12-16 → 16/12/2026. */
export function dateFr(jour: string | null): string {
  if (!jour) return "";
  const [a, m, j] = jour.split("-");
  return `${j}/${m}/${a}`;
}

/** Horodatage → « 16/12/2026 à 14:05 », heure de Paris. */
export function horodatageFr(instant: string): string {
  const d = new Date(instant);
  if (Number.isNaN(d.getTime())) return "";
  const jour = dateFr(aujourdhuiParis(d));
  const heure = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" }).format(d);
  return `${jour} à ${heure}`;
}

/** En retard : échéance passée et tâche non terminée. */
export function estEnRetard(tache: Pick<Tache, "echeance" | "statut">, aujourdhui: string): boolean {
  return tache.echeance !== null && tache.statut !== "done" && tache.echeance < aujourdhui;
}

// ---------------------------------------------------------------------------------------------
// Filtres de l'écran → paramètres des routes (lib/taches.ts, lireFiltres)
// ---------------------------------------------------------------------------------------------

export type FiltreEcheance = "" | "retard" | "semaine" | "mois" | "sans";

export interface FiltresEcran {
  statut: StatutTache | "";
  attribution: Attribution | "aucune" | "";
  priorite: PrioriteTache | "";
  echeance: FiltreEcheance;
  /** "" : tous ; "aucun" : sans chantier ; sinon identifiant. */
  chantier: string;
  archivees: boolean;
  /** Filtrée à l'écran, jamais envoyée. */
  recherche: string;
}

export const FILTRES_ECRAN_VIDES: FiltresEcran = {
  statut: "",
  attribution: "",
  priorite: "",
  echeance: "",
  chantier: "",
  archivees: false,
  recherche: "",
};

const STATUTS_OUVERTS = STATUTS_TACHE.filter((s) => s !== "done");

/** Chaîne de requête de GET /api/taches. « En retard » = échéance avant aujourd'hui, hors Terminé. */
export function parametresFiltres(f: FiltresEcran, aujourdhui: string): string {
  const p = new URLSearchParams();
  if (f.echeance === "retard") {
    if (f.statut === "done") p.set("statut", "done"); // combinaison vide, laissée telle quelle
    else p.set("statut", f.statut || STATUTS_OUVERTS.join(","));
    p.set("echeance_au", ajouterJours(aujourdhui, -1));
  } else if (f.statut) {
    p.set("statut", f.statut);
  }
  if (f.attribution) p.set("attribution", f.attribution);
  if (f.priorite) p.set("priorite", f.priorite);
  if (f.chantier) p.set("chantier", f.chantier);
  if (f.echeance === "semaine") {
    p.set("echeance_du", aujourdhui);
    p.set("echeance_au", finDeSemaine(aujourdhui));
  } else if (f.echeance === "mois") {
    p.set("echeance_du", aujourdhui);
    p.set("echeance_au", finDeMois(aujourdhui));
  } else if (f.echeance === "sans") {
    p.set("sans_echeance", "1");
  }
  if (f.archivees) p.set("archivees", "1");
  return p.toString();
}

export function filtresActifs(f: FiltresEcran): boolean {
  return (Object.keys(FILTRES_ECRAN_VIDES) as (keyof FiltresEcran)[]).some((k) => (k === "recherche" ? f.recherche.trim() !== "" : f[k] !== FILTRES_ECRAN_VIDES[k]));
}

/** Recherche à l'écran : titre et description, sans tenir compte des accents ni de la casse. */
export function filtrerParRecherche<T extends Pick<Tache, "titre" | "description">>(taches: T[], recherche: string): T[] {
  const cle = normaliser(recherche.trim());
  if (!cle) return taches;
  return taches.filter((t) => normaliser(t.titre).includes(cle) || normaliser(t.description).includes(cle));
}

function normaliser(texte: string): string {
  return texte.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Ordre de la liste : statut (ordre du flux), puis rang dans la colonne. */
export function trierTaches<T extends Pick<Tache, "statut" | "position" | "creeLe">>(taches: T[]): T[] {
  return [...taches].sort(
    (a, b) => STATUTS_TACHE.indexOf(a.statut) - STATUTS_TACHE.indexOf(b.statut) || a.position - b.position || (a.creeLe < b.creeLe ? -1 : a.creeLe > b.creeLe ? 1 : 0)
  );
}

// ---------------------------------------------------------------------------------------------
// Historique
// ---------------------------------------------------------------------------------------------

export const LIBELLES_ACTEUR: Record<EvenementTache["acteur"], string> = { client: "Client", novanta: "Novanta", systeme: "Automatique" };

const LIBELLES_CHAMP: Record<string, string> = {
  title: "titre",
  description: "description",
  priority: "priorité",
  assignee: "attribution",
  start_date: "début",
  due_date: "échéance",
};

const texte = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const guillemets = (v: unknown): string => (texte(v) ? ` « ${v} »` : "");

function libelleValeur(champ: string, valeur: unknown): string {
  if (valeur === null || valeur === undefined || valeur === "") return "—";
  if (champ === "priority") return LIBELLES_PRIORITE[valeur as PrioriteTache] ?? String(valeur);
  if (champ === "assignee") return LIBELLES_ATTRIBUTION[valeur as Attribution] ?? String(valeur);
  if (champ === "start_date" || champ === "due_date") return dateFr(String(valeur));
  return String(valeur);
}

/** Phrase d'une ligne d'historique. Les détails viennent de la base : lus défensivement. */
export function libelleEvenement(e: Pick<EvenementTache, "type" | "details">): string {
  const d = e.details ?? {};
  switch (e.type) {
    case "creation":
      return "Tâche créée";
    case "statut": {
      const avant = LIBELLES_STATUT[d.avant as StatutTache];
      const apres = LIBELLES_STATUT[d.apres as StatutTache];
      return avant && apres ? `Statut : ${avant} → ${apres}` : "Statut modifié";
    }
    case "modification": {
      const champs = Array.isArray(d.champs) ? d.champs.filter((c): c is string => typeof c === "string") : [];
      if (!champs.length) return "Tâche modifiée";
      const avant = (d.avant ?? {}) as Record<string, unknown>;
      const apres = (d.apres ?? {}) as Record<string, unknown>;
      // Une seule valeur courte modifiée : on montre l'avant et l'après ; sinon la liste des champs.
      if (champs.length === 1 && champs[0] !== "description") {
        const c = champs[0];
        return `${majuscule(LIBELLES_CHAMP[c] ?? c)} : ${libelleValeur(c, avant[c])} → ${libelleValeur(c, apres[c])}`;
      }
      return `Modifié : ${champs.map((c) => LIBELLES_CHAMP[c] ?? c).join(", ")}`;
    }
    case "archivage":
      return "Tâche archivée";
    case "desarchivage":
      return "Tâche désarchivée";
    case "rattachement":
      return `Rattachée au chantier${guillemets(d.titre)}`;
    case "detachement":
      return `Détachée du chantier${guillemets(d.titre)}`;
    case "chantier_supprime":
      return "Chantier supprimé : la tâche est conservée, sans chantier";
    case "checklist_ajout":
      return `Checklist : élément ajouté${guillemets(d.libelle)}`;
    case "checklist_modification":
      return `Checklist :${guillemets(d.libelle) || " élément"} ${d.fait === true ? "fait" : "à faire"}`;
    case "checklist_suppression":
      return `Checklist : élément supprimé${guillemets(d.libelle)}`;
    case "commentaire_ajout":
      return "Commentaire ajouté";
    case "commentaire_modification":
      return "Commentaire modifié";
    case "commentaire_suppression":
      return "Commentaire supprimé";
    default:
      return "Événement";
  }
}

function majuscule(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------------------------------------------------------------------------------------------
// Client des routes /api/taches
// ---------------------------------------------------------------------------------------------

export type ReponseTaches<T> =
  | { ok: true; donnees: T }
  | { ok: false; statut: number; erreur: string; offreRequise: string | null };

export type AppelTaches = <T>(chemin: string, options?: { methode?: "GET" | "POST" | "PATCH" | "DELETE"; corps?: unknown }) => Promise<ReponseTaches<T>>;

const MESSAGES_STATUT: Record<number, string> = {
  401: "Votre session a expiré : reconnectez-vous.",
  403: "Votre offre n'inclut pas les tâches.",
  404: "Élément introuvable : il a peut-être été supprimé.",
};

/**
 * Le jeton est relu à chaque appel (Supabase le renouvelle) ; la société n'est jamais envoyée : le
 * serveur la dérive de la session. Une erreur réseau devient une réponse { ok: false, statut: 0 }.
 */
export function creerAppelTaches(obtenirJeton: () => Promise<string | null>, fetchImpl: typeof fetch = fetch): AppelTaches {
  return async <T>(chemin: string, options: { methode?: "GET" | "POST" | "PATCH" | "DELETE"; corps?: unknown } = {}) => {
    try {
      const jeton = await obtenirJeton();
      if (!jeton) return { ok: false, statut: 401, erreur: MESSAGES_STATUT[401], offreRequise: null };
      const reponse = await fetchImpl(`/api/taches${chemin}`, {
        method: options.methode ?? "GET",
        headers: { Authorization: `Bearer ${jeton}`, ...(options.corps !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: options.corps !== undefined ? JSON.stringify(options.corps) : undefined,
        cache: "no-store",
      });
      const corps = (await reponse.json().catch(() => null)) as Record<string, unknown> | null;
      if (!reponse.ok) {
        return {
          ok: false,
          statut: reponse.status,
          erreur: texte(corps?.error) ?? MESSAGES_STATUT[reponse.status] ?? "L'opération n'a pas abouti. Réessayez.",
          offreRequise: texte(corps?.offreRequise),
        };
      }
      return { ok: true, donnees: corps as T };
    } catch {
      return { ok: false, statut: 0, erreur: "Connexion impossible. Vérifiez votre réseau et réessayez.", offreRequise: null };
    }
  };
}

/** Champs modifiés d'une fiche, au format de PATCH /api/taches/[id] (clés françaises). */
export interface ValeursFiche {
  titre: string;
  description: string;
  statut: StatutTache;
  priorite: PrioriteTache;
  attribution: Attribution | null;
  debut: string | null;
  echeance: string | null;
  chantier: string | null;
}

export function valeursDeTache(t: Tache): ValeursFiche {
  return {
    titre: t.titre,
    description: t.description,
    statut: t.statut,
    priorite: t.priorite,
    attribution: t.attribution,
    debut: t.debut,
    echeance: t.echeance,
    chantier: t.chantier?.id ?? null,
  };
}

export function differences(avant: ValeursFiche, apres: ValeursFiche): Partial<ValeursFiche> {
  const sortie: Partial<ValeursFiche> = {};
  for (const cle of Object.keys(apres) as (keyof ValeursFiche)[]) {
    const a = cle === "titre" ? avant.titre.trim() : avant[cle];
    const b = cle === "titre" ? apres.titre.trim() : apres[cle];
    if (a !== b) (sortie as Record<string, unknown>)[cle] = b;
  }
  return sortie;
}
