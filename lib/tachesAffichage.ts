// Espace client · Tâches, côté écran : filtres de la liste, dates, libellés de l'historique et
// client des routes /api/taches. Pur (aucun import navigateur) : testé dans lib/tachesAffichage.test.ts.
import {
  LIBELLES_PRIORITE,
  LIBELLES_STATUT,
  nomComplet,
  STATUTS_TACHE,
  type EvenementTache,
  type Personne,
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
  /** "" : tous ; "aucun" : sans responsable ; sinon identifiant de personne. */
  responsable: string;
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
  responsable: "",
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
  if (f.responsable) p.set("responsable", f.responsable);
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
  assignee_person_id: "responsable",
  start_date: "début",
  due_date: "échéance",
};

const texte = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const guillemets = (v: unknown): string => (texte(v) ? ` « ${v} »` : "");

const ANCIENNES_ATTRIBUTIONS: Record<string, string> = { client: "Client", novanta: "Novanta" };

function libelleValeur(champ: string, valeur: unknown, personnes: ReadonlyMap<string, Personne>): string {
  if (valeur === null || valeur === undefined || valeur === "") return "—";
  if (champ === "priority") return LIBELLES_PRIORITE[valeur as PrioriteTache] ?? String(valeur);
  if (champ === "assignee") return ANCIENNES_ATTRIBUTIONS[String(valeur)] ?? String(valeur);
  if (champ === "assignee_person_id") {
    const p = personnes.get(String(valeur));
    return p ? nomComplet(p) : "personne supprimée";
  }
  if (champ === "start_date" || champ === "due_date") return dateFr(String(valeur));
  return String(valeur);
}

/** Phrase d'une ligne d'historique. Les détails viennent de la base : lus défensivement. */
export function libelleEvenement(e: Pick<EvenementTache, "type" | "details">, personnes: ReadonlyMap<string, Personne> = new Map()): string {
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
        return `${majuscule(LIBELLES_CHAMP[c] ?? c)} : ${libelleValeur(c, avant[c], personnes)} → ${libelleValeur(c, apres[c], personnes)}`;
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
    case "dependance_ajout":
      return d.sens === "successeur" ? `${titreOu(d.titre)} dépend désormais de cette tâche` : `Dépend désormais de ${titreOu(d.titre)}`;
    case "dependance_suppression":
      return d.sens === "successeur" ? `${titreOu(d.titre)} ne dépend plus de cette tâche` : `Ne dépend plus de ${titreOu(d.titre)}`;
    case "document_ajout":
      return `Document associé${guillemets(d.nom)}`;
    case "document_retrait":
      return `Document retiré${guillemets(d.nom)}`;
    default:
      return "Événement";
  }
}

function titreOu(v: unknown): string {
  return texte(v) ? `« ${v} »` : "une tâche";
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
  return creerAppel("/api/taches", obtenirJeton, fetchImpl, MESSAGES_STATUT);
}

/** Même client pour une autre famille de routes de l'espace client (ex. /api/documents). */
export function creerAppel(
  base: string,
  obtenirJeton: () => Promise<string | null>,
  fetchImpl: typeof fetch = fetch,
  messages: Record<number, string> = MESSAGES_STATUT
): AppelTaches {
  return async <T>(chemin: string, options: { methode?: "GET" | "POST" | "PATCH" | "DELETE"; corps?: unknown } = {}) => {
    try {
      const jeton = await obtenirJeton();
      if (!jeton) return { ok: false, statut: 401, erreur: messages[401], offreRequise: null };
      const reponse = await fetchImpl(`${base}${chemin}`, {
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
          erreur: texte(corps?.error) ?? messages[reponse.status] ?? "L'opération n'a pas abouti. Réessayez.",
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
  responsable: string | null;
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
    responsable: t.responsable,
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

// ---------------------------------------------------------------------------------------------
// Blocages (dépendances fin-début)
// ---------------------------------------------------------------------------------------------

/**
 * Prédécesseurs non terminés d'une tâche, parmi les tâches connues. Une tâche terminée n'est plus
 * bloquée. Un prédécesseur absent de la liste (archivé, filtré) ne bloque pas l'affichage.
 */
export function bloquants<T extends Pick<Tache, "id" | "statut" | "predecesseurs">>(tache: T, parId: ReadonlyMap<string, T>): T[] {
  if (tache.statut === "done") return [];
  return tache.predecesseurs.map((id) => parId.get(id)).filter((p): p is T => Boolean(p) && p!.statut !== "done");
}

// ---------------------------------------------------------------------------------------------
// Kanban : colonnes, rang de dépôt, déplacement optimiste
// ---------------------------------------------------------------------------------------------

export function colonnesKanban<T extends Pick<Tache, "statut" | "position" | "creeLe">>(taches: T[]): Record<StatutTache, T[]> {
  const colonnes = Object.fromEntries(STATUTS_TACHE.map((s) => [s, [] as T[]])) as Record<StatutTache, T[]>;
  for (const t of trierTaches(taches)) colonnes[t.statut].push(t);
  return colonnes;
}

/**
 * Rang attendu par POST /api/taches/[id]/deplacer : place dans la colonne cible, la tâche déplacée
 * exclue. `avant` : carte devant laquelle on dépose (null = en fin de colonne).
 */
export function rangDepot(idsColonne: string[], deplacee: string, avant: string | null): number {
  const autres = idsColonne.filter((id) => id !== deplacee);
  // Déposée devant elle-même : sa place ne change pas.
  if (avant === deplacee) return Math.max(0, idsColonne.indexOf(deplacee));
  if (avant === null) return autres.length;
  const i = autres.indexOf(avant);
  return i < 0 ? autres.length : i;
}

/** Même calcul que taches_deplacer, appliqué localement pour un affichage immédiat. */
export function appliquerDeplacement<T extends Pick<Tache, "id" | "statut" | "position" | "creeLe" | "termineeLe">>(
  taches: T[],
  id: string,
  statut: StatutTache,
  rang: number,
  maintenant: string = new Date().toISOString()
): T[] {
  const deplacee = taches.find((t) => t.id === id);
  if (!deplacee) return taches;
  const colonnes = colonnesKanban(taches.filter((t) => t.id !== id));
  const cible = [...colonnes[statut]];
  cible.splice(Math.min(Math.max(rang, 0), cible.length), 0, deplacee);
  const nouvelles = new Map<string, Partial<T>>();
  cible.forEach((t, i) => nouvelles.set(t.id, { position: i } as Partial<T>));
  if (deplacee.statut !== statut) colonnes[deplacee.statut].forEach((t, i) => nouvelles.set(t.id, { position: i } as Partial<T>));
  const termineeLe = statut === "done" ? deplacee.termineeLe ?? maintenant : null;
  return taches.map((t) =>
    t.id === id ? { ...t, ...nouvelles.get(t.id), statut, termineeLe } : nouvelles.has(t.id) ? { ...t, ...nouvelles.get(t.id) } : t
  );
}

// ---------------------------------------------------------------------------------------------
// Calendrier et Gantt : intervalles de dates
// ---------------------------------------------------------------------------------------------

/** Nombre de jours de a à b (b - a). */
export function ecartJours(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/** Lundi de la semaine du jour. */
export function debutDeSemaine(jour: string): string {
  const j = new Date(`${jour}T00:00:00Z`).getUTCDay();
  return ajouterJours(jour, -((j + 6) % 7));
}

/**
 * Intervalle affiché d'une tâche : du début à l'échéance ; une seule date renseignée = un jour.
 * null si aucune date. Un début après l'échéance (impossible en base) est ramené à l'échéance.
 */
export function intervalle(t: Pick<Tache, "debut" | "echeance">): { du: string; au: string } | null {
  const du = t.debut ?? t.echeance;
  const au = t.echeance ?? t.debut;
  if (!du || !au) return null;
  return du <= au ? { du, au } : { du: au, au };
}

/** Décale les dates renseignées d'une tâche de n jours (durée conservée). */
export function decaler(t: Pick<Tache, "debut" | "echeance">, n: number): { debut: string | null; echeance: string | null } {
  return { debut: t.debut ? ajouterJours(t.debut, n) : null, echeance: t.echeance ? ajouterJours(t.echeance, n) : null };
}

/** Semaines (lundi → dimanche) couvrant le mois de `jour`, chacune de 7 jours AAAA-MM-JJ. */
export function grilleMois(jour: string): string[][] {
  const premier = `${jour.slice(0, 7)}-01`;
  const dernier = finDeMois(premier);
  const semaines: string[][] = [];
  for (let lundi = debutDeSemaine(premier); lundi <= dernier; lundi = ajouterJours(lundi, 7)) {
    semaines.push(Array.from({ length: 7 }, (_, i) => ajouterJours(lundi, i)));
  }
  return semaines;
}

export function moisVoisin(jour: string, n: number): string {
  const d = new Date(`${jour.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const MOIS_COURTS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

/** « décembre 2026 ». */
export function libelleMois(jour: string, court = false): string {
  const m = Number(jour.slice(5, 7)) - 1;
  return `${(court ? MOIS_COURTS : MOIS)[m]} ${jour.slice(0, 4)}`;
}

/** « 16 déc. » */
export function dateCourte(jour: string | null): string {
  if (!jour) return "";
  return `${Number(jour.slice(8, 10))} ${MOIS_COURTS[Number(jour.slice(5, 7)) - 1]}`;
}

/** Bornes de la frise du Gantt : de lundi à dimanche, au moins 2 semaines avant et 10 après aujourd'hui. */
export function bornesGantt(taches: Pick<Tache, "debut" | "echeance">[], aujourdhui: string): { du: string; au: string } {
  let du = ajouterJours(aujourdhui, -14);
  let au = ajouterJours(aujourdhui, 70);
  for (const t of taches) {
    const i = intervalle(t);
    if (!i) continue;
    if (i.du < du) du = ajouterJours(i.du, -7);
    if (i.au > au) au = ajouterJours(i.au, 14);
  }
  return { du: debutDeSemaine(du), au: ajouterJours(debutDeSemaine(au), 6) };
}

export type ModeGlisse = "deplacer" | "debut" | "fin";

/**
 * Dates d'une tâche après un glissement de n jours sur le Gantt : la barre entière (durée conservée),
 * son début ou sa fin (jamais l'un au-delà de l'autre).
 */
export function datesApres(base: { debut: string | null; echeance: string | null }, mode: ModeGlisse, n: number): { debut: string | null; echeance: string | null } {
  if (mode === "deplacer") return decaler(base, n);
  const i = intervalle(base);
  if (!i) return base;
  if (mode === "debut") {
    const debut = ajouterJours(i.du, n);
    return { debut: debut > i.au ? i.au : debut, echeance: i.au };
  }
  const fin = ajouterJours(i.au, n);
  return { debut: i.du, echeance: fin < i.du ? i.du : fin };
}
