// Espace client · Tâches : types, libellés et validation des requêtes (sans accès réseau ni base,
// utilisable côté navigateur). Les règles métier sont revérifiées en base par les fonctions taches_*
// (supabase/migrations/20261222_taches.sql, 20261223_taches_personnes_dependances.sql) ; cette
// validation renvoie un 400 clair avant d'y aller.

export const STATUTS_TACHE = ["todo", "in_progress", "waiting", "to_review", "done"] as const;
export type StatutTache = (typeof STATUTS_TACHE)[number];

export const LIBELLES_STATUT: Record<StatutTache, string> = {
  todo: "À faire",
  in_progress: "En cours",
  waiting: "En attente",
  to_review: "À valider",
  done: "Terminé",
};

export const PRIORITES_TACHE = ["low", "normal", "high"] as const;
export type PrioriteTache = (typeof PRIORITES_TACHE)[number];

export const LIBELLES_PRIORITE: Record<PrioriteTache, string> = { low: "Basse", normal: "Normale", high: "Haute" };

/** Type de compte à l'origine d'une écriture (auteur d'un commentaire, créateur) : pas un responsable. */
export type TypeCompte = "client" | "novanta";
export const LIBELLES_COMPTE: Record<TypeCompte, string> = { client: "Client", novanta: "Novanta" };

/**
 * Personne à qui attribuer des tâches : objet métier de la société (prénom, nom, initiales, couleur),
 * sans compte ni accès au logiciel.
 */
export interface Personne {
  id: string;
  prenom: string;
  nom: string;
  initiales: string;
  couleur: CouleurPersonne;
  archivee: boolean;
}

/** Couleurs proposées (même liste que la contrainte SQL de task_people.color). */
export const COULEURS_PERSONNE = ["#334155", "#0f766e", "#1d4ed8", "#7c3aed", "#b45309", "#be123c", "#15803d", "#6b7280"] as const;
export type CouleurPersonne = (typeof COULEURS_PERSONNE)[number];

export const LIMITES = { titre: 200, description: 10000, libelle: 300, commentaire: 5000, rang: 10000, liste: 500, prenom: 80, nom: 80, initiales: 3 } as const;

export function nomComplet(p: Pick<Personne, "prenom" | "nom">): string {
  return [p.prenom, p.nom].filter(Boolean).join(" ");
}

/** Initiales proposées à la création : « Marie Durand » → « MD », « Paul » → « PA ». */
export function initialesProposees(prenom: string, nom: string): string {
  const lettre = (m: string) => m.trim().charAt(0);
  const p = prenom.trim();
  const n = nom.trim();
  if (p && n) return (lettre(p) + lettre(n)).toUpperCase();
  return p.slice(0, 2).toUpperCase();
}

export interface ChantierLie {
  id: string;
  titre: string;
  statut: "active" | "completed";
}

export interface Tache {
  id: string;
  titre: string;
  description: string;
  statut: StatutTache;
  priorite: PrioriteTache;
  /** Identifiant de la personne responsable, ou null. */
  responsable: string | null;
  /** Identifiants des tâches dont celle-ci dépend (fin-début). */
  predecesseurs: string[];
  debut: string | null;
  echeance: string | null;
  chantier: ChantierLie | null;
  position: number;
  termineeLe: string | null;
  archiveeLe: string | null;
  creePar: TypeCompte;
  creeLe: string;
  modifieeLe: string;
}

/** Tâche liée par une dépendance, telle qu'affichée dans la fiche. */
export interface TacheLiee {
  id: string;
  titre: string;
  statut: StatutTache;
  archivee: boolean;
}

export interface ElementChecklist {
  id: string;
  libelle: string;
  fait: boolean;
  position: number;
}

export interface Commentaire {
  id: string;
  auteur: "client" | "novanta";
  /** Vrai si l'utilisateur connecté en est l'auteur : seul lui peut le modifier ou le supprimer. */
  estAuteur: boolean;
  texte: string;
  creeLe: string;
  modifieLe: string | null;
}

export type TypeEvenement =
  | "creation"
  | "modification"
  | "statut"
  | "archivage"
  | "desarchivage"
  | "rattachement"
  | "detachement"
  | "chantier_supprime"
  | "checklist_ajout"
  | "checklist_modification"
  | "checklist_suppression"
  | "commentaire_ajout"
  | "commentaire_modification"
  | "commentaire_suppression"
  | "dependance_ajout"
  | "dependance_suppression"
  | "document_ajout"
  | "document_retrait";

export interface EvenementTache {
  id: number;
  type: TypeEvenement;
  acteur: "client" | "novanta" | "systeme";
  details: Record<string, unknown>;
  le: string;
}

export interface FicheTache extends Tache {
  checklist: ElementChecklist[];
  commentaires: Commentaire[];
  historique: EvenementTache[];
  /** Tâches dont celle-ci dépend, et tâches qui dépendent d'elle. */
  dependDe: TacheLiee[];
  bloque: TacheLiee[];
}

// ---------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------

export type Validation<T> = { ok: true; valeur: T } | { ok: false; erreur: string };

const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function estUuid(valeur: unknown): valeur is string {
  return typeof valeur === "string" && RE_UUID.test(valeur);
}

export function estDate(valeur: unknown): valeur is string {
  if (typeof valeur !== "string" || !RE_DATE.test(valeur)) return false;
  const d = new Date(`${valeur}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === valeur;
}

const estObjet = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const refus = (erreur: string): { ok: false; erreur: string } => ({ ok: false, erreur });

/** Champs d'une tâche, côté API (français) → colonnes SQL (taches_creer / taches_modifier). */
const CHAMPS_TACHE = {
  titre: "title",
  description: "description",
  statut: "status",
  priorite: "priority",
  responsable: "assignee_person_id",
  debut: "start_date",
  echeance: "due_date",
  chantier: "initiative_id",
} as const;
type ChampTache = keyof typeof CHAMPS_TACHE;

function validerChamp(champ: ChampTache, valeur: unknown): string | null {
  switch (champ) {
    case "titre":
      if (typeof valeur !== "string" || !valeur.trim()) return "Le titre est obligatoire.";
      if (valeur.trim().length > LIMITES.titre) return `Le titre dépasse ${LIMITES.titre} caractères.`;
      return null;
    case "description":
      if (typeof valeur !== "string") return "Description invalide.";
      if (valeur.length > LIMITES.description) return `La description dépasse ${LIMITES.description} caractères.`;
      return null;
    case "statut":
      return (STATUTS_TACHE as readonly unknown[]).includes(valeur) ? null : "Statut invalide.";
    case "priorite":
      return (PRIORITES_TACHE as readonly unknown[]).includes(valeur) ? null : "Priorité invalide.";
    case "responsable":
      return valeur === null || estUuid(valeur) ? null : "Responsable invalide.";
    case "debut":
    case "echeance":
      return valeur === null || estDate(valeur) ? null : "Date invalide (AAAA-MM-JJ).";
    case "chantier":
      return valeur === null || estUuid(valeur) ? null : "Chantier invalide.";
  }
}

/**
 * Corps d'une création (titre obligatoire) ou d'une modification (au moins un champ). Toute autre
 * clé est refusée : la société et l'auteur ne viennent jamais du navigateur.
 */
export function validerTache(corps: unknown, mode: "creation" | "modification"): Validation<Record<string, unknown>> {
  if (!estObjet(corps)) return refus("Requête invalide.");
  const sortie: Record<string, unknown> = {};
  for (const [cle, valeur] of Object.entries(corps)) {
    if (!(cle in CHAMPS_TACHE)) return refus(`Champ inconnu : ${cle}.`);
    const erreur = validerChamp(cle as ChampTache, valeur);
    if (erreur) return refus(erreur);
    sortie[CHAMPS_TACHE[cle as ChampTache]] = typeof valeur === "string" && cle === "titre" ? valeur.trim() : valeur;
  }
  if (mode === "creation" && !("title" in sortie)) return refus("Le titre est obligatoire.");
  if (mode === "modification" && Object.keys(sortie).length === 0) return refus("Aucune modification.");
  const debut = sortie.start_date;
  const echeance = sortie.due_date;
  if (typeof debut === "string" && typeof echeance === "string" && debut > echeance) return refus("Le début doit précéder l'échéance.");
  return { ok: true, valeur: sortie };
}

export function validerDeplacement(corps: unknown): Validation<{ statut: StatutTache; rang: number }> {
  if (!estObjet(corps)) return refus("Requête invalide.");
  const { statut, rang, ...reste } = corps;
  if (Object.keys(reste).length) return refus("Requête invalide.");
  if (!(STATUTS_TACHE as readonly unknown[]).includes(statut)) return refus("Statut invalide.");
  if (typeof rang !== "number" || !Number.isInteger(rang) || rang < 0 || rang > LIMITES.rang) return refus("Rang invalide.");
  return { ok: true, valeur: { statut: statut as StatutTache, rang } };
}

export function validerArchivage(corps: unknown): Validation<boolean> {
  if (!estObjet(corps) || typeof corps.archiver !== "boolean" || Object.keys(corps).length !== 1) return refus("Requête invalide.");
  return { ok: true, valeur: corps.archiver };
}

export function validerLibelle(corps: unknown): Validation<string> {
  if (!estObjet(corps) || Object.keys(corps).length !== 1 || typeof corps.libelle !== "string") return refus("Requête invalide.");
  const libelle = corps.libelle.trim();
  if (!libelle) return refus("Le libellé est obligatoire.");
  if (libelle.length > LIMITES.libelle) return refus(`Le libellé dépasse ${LIMITES.libelle} caractères.`);
  return { ok: true, valeur: libelle };
}

export function validerElement(corps: unknown): Validation<{ libelle: string | null; fait: boolean | null }> {
  if (!estObjet(corps)) return refus("Requête invalide.");
  const { libelle, fait, ...reste } = corps;
  if (Object.keys(reste).length) return refus("Requête invalide.");
  if (libelle === undefined && fait === undefined) return refus("Aucune modification.");
  if (fait !== undefined && typeof fait !== "boolean") return refus("Requête invalide.");
  if (libelle !== undefined) {
    const l = validerLibelle({ libelle });
    if (!l.ok) return l;
    return { ok: true, valeur: { libelle: l.valeur, fait: fait ?? null } };
  }
  return { ok: true, valeur: { libelle: null, fait: (fait as boolean | undefined) ?? null } };
}

export function validerCommentaire(corps: unknown): Validation<string> {
  if (!estObjet(corps) || Object.keys(corps).length !== 1 || typeof corps.texte !== "string") return refus("Requête invalide.");
  const texte = corps.texte.trim();
  if (!texte) return refus("Le commentaire est vide.");
  if (texte.length > LIMITES.commentaire) return refus(`Le commentaire dépasse ${LIMITES.commentaire} caractères.`);
  return { ok: true, valeur: texte };
}

/** Corps d'une personne : prénom obligatoire à la création ; clés françaises → colonnes SQL. */
export function validerPersonne(corps: unknown, mode: "creation" | "modification"): Validation<Record<string, string>> {
  if (!estObjet(corps)) return refus("Requête invalide.");
  const champs: Record<string, string> = { prenom: "first_name", nom: "last_name", initiales: "initials", couleur: "color" };
  const sortie: Record<string, string> = {};
  for (const [cle, valeur] of Object.entries(corps)) {
    if (!(cle in champs)) return refus(`Champ inconnu : ${cle}.`);
    if (typeof valeur !== "string") return refus("Requête invalide.");
    const v = cle === "initiales" ? valeur.trim().toUpperCase() : valeur.trim();
    if (cle === "prenom" && (!v || v.length > LIMITES.prenom)) return refus(v ? `Le prénom dépasse ${LIMITES.prenom} caractères.` : "Le prénom est obligatoire.");
    if (cle === "nom" && v.length > LIMITES.nom) return refus(`Le nom dépasse ${LIMITES.nom} caractères.`);
    if (cle === "initiales" && (!v || [...v].length > LIMITES.initiales || /\s/.test(v))) return refus("Initiales : 1 à 3 caractères, sans espace.");
    if (cle === "couleur" && !(COULEURS_PERSONNE as readonly string[]).includes(v)) return refus("Couleur invalide.");
    sortie[champs[cle]] = v;
  }
  if (mode === "creation" && !(sortie.first_name && sortie.initials && sortie.color)) return refus("Prénom, initiales et couleur sont obligatoires.");
  if (mode === "modification" && Object.keys(sortie).length === 0) return refus("Aucune modification.");
  return { ok: true, valeur: sortie };
}

export function validerArchivagePersonne(corps: unknown): Validation<boolean> {
  return validerArchivage(corps);
}

export function validerDependance(corps: unknown): Validation<string> {
  if (!estObjet(corps) || Object.keys(corps).length !== 1 || !estUuid(corps.predecesseur)) return refus("Requête invalide.");
  return { ok: true, valeur: corps.predecesseur };
}

// ---------------------------------------------------------------------------------------------
// Filtres de la liste (paramètres d'URL)
// ---------------------------------------------------------------------------------------------

export interface FiltresTaches {
  statuts: StatutTache[];
  /** Identifiant de personne, ou "aucun" pour les tâches sans responsable. */
  responsable: string | "aucun" | null;
  priorites: PrioriteTache[];
  /** Identifiant de chantier, ou "aucun" pour les tâches sans chantier. */
  chantier: string | "aucun" | null;
  echeanceDu: string | null;
  echeanceAu: string | null;
  sansEcheance: boolean;
  archivees: boolean;
}

export const FILTRES_VIDES: FiltresTaches = {
  statuts: [],
  responsable: null,
  priorites: [],
  chantier: null,
  echeanceDu: null,
  echeanceAu: null,
  sansEcheance: false,
  archivees: false,
};

/** Paramètres inconnus ignorés (dont `societe`, lu par le contrôle d'accès) ; valeur invalide refusée. */
export function lireFiltres(params: URLSearchParams): Validation<FiltresTaches> {
  const f: FiltresTaches = { ...FILTRES_VIDES, statuts: [], priorites: [] };
  const liste = (cle: string) => (params.get(cle) ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const s of liste("statut")) {
    if (!(STATUTS_TACHE as readonly string[]).includes(s)) return refus("Filtre de statut invalide.");
    f.statuts.push(s as StatutTache);
  }
  for (const p of liste("priorite")) {
    if (!(PRIORITES_TACHE as readonly string[]).includes(p)) return refus("Filtre de priorité invalide.");
    f.priorites.push(p as PrioriteTache);
  }
  const responsable = params.get("responsable");
  if (responsable !== null) {
    if (responsable !== "aucun" && !estUuid(responsable)) return refus("Filtre de responsable invalide.");
    f.responsable = responsable;
  }
  const chantier = params.get("chantier");
  if (chantier !== null) {
    if (chantier !== "aucun" && !estUuid(chantier)) return refus("Filtre de chantier invalide.");
    f.chantier = chantier;
  }
  for (const [cle, champ] of [["echeance_du", "echeanceDu"], ["echeance_au", "echeanceAu"]] as const) {
    const v = params.get(cle);
    if (v === null) continue;
    if (!estDate(v)) return refus("Filtre d'échéance invalide.");
    f[champ] = v;
  }
  f.sansEcheance = params.get("sans_echeance") === "1";
  f.archivees = params.get("archivees") === "1";
  return { ok: true, valeur: f };
}

// ---------------------------------------------------------------------------------------------
// Erreurs des fonctions SQL → HTTP
// ---------------------------------------------------------------------------------------------

/**
 * Codes posés par les fonctions taches_* : P0002 introuvable, 22023 paramètre invalide, 55000 état
 * incompatible (tâche archivée, chantier clôturé), 42501 interdit (commentaire d'un autre auteur).
 * Contraintes (23514, 23502, 23503) : 400 générique. Tout le reste : 500, sans détail.
 */
export function reponseErreurSql(erreur: { code?: string; message?: string } | null | undefined): { statut: number; message: string } {
  const message = erreur?.message ?? "";
  switch (erreur?.code) {
    case "P0002":
      return { statut: 404, message: message || "Introuvable." };
    case "22023":
      return { statut: 400, message: message || "Requête invalide." };
    case "55000":
      return { statut: 409, message: message || "Opération impossible dans l'état actuel." };
    case "42501":
      // « permission denied » = droits de la base mal posés, pas un refus métier : 500.
      if (/permission denied/i.test(message)) return { statut: 500, message: "L'opération n'a pas pu être enregistrée." };
      return { statut: 403, message: message || "Action non autorisée." };
    case "23514":
    case "23502":
    case "23503":
      return { statut: 400, message: "Valeur invalide." };
    default:
      return { statut: 500, message: "L'opération n'a pas pu être enregistrée." };
  }
}
