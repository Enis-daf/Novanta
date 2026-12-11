import {
  BesoinsDonnees,
  CATALOGUE_KPI,
  CauseMesure,
  CleKpiAuto,
  CleKpiPeriodique,
  CleKpiSituation,
  CLES_KPI_AUTO,
  DonneesPasse,
  estCleDelai,
  estCleSituation,
  formatJourLong,
  libelleAtteinte,
  libellePeriode,
  mentionDuKpi,
  mesurerSurPeriode,
  periodeContenant,
  Sens,
  SituationBfrLue,
  SuiviKpi,
  TYPES_PERIODE,
  TypePeriode,
  Unite,
  decalerMois,
  formatValeurKpi,
  valeurDeSituation,
} from "./actionChantier";
import type { ResultatProjectionCash } from "./cash-engine";
import { ajouterJours, parseDateISO, toISODate } from "./dates";
import { ConfigExercice } from "./fiscalPeriods";
import { formatMontant, MENTION_HT_ESTIME, MENTION_TTC } from "./format";
import { finDeMois, moisDe } from "./pastAdjustments";
import { libelleMois, libelleMoisCourt } from "./pastDetail";
import type { IndicateurEconomique } from "./pastHtEstime";
import { Periode } from "./pastTransactions";

/**
 * Module "Action" — DÉCISION : le dossier qui dit POURQUOI un chantier est engagé. Fonctions pures ;
 * la persistance est dans lib/actionDecisionRepository.ts, l'écran dans components/ActionDecision.tsx.
 *
 * Décision et Suivi partagent le même chantier et les mêmes calculs :
 *  - un seul catalogue d'indicateurs (CATALOGUE_KPI, lib/actionChantier.ts) : les lectures du P&L
 *    et les délais clients / fournisseurs passent par le moteur que Suivi utilise déjà
 *    (mesurerSurPeriode) — aucun second moteur, aucune seconde définition ;
 *  - le BFR et ses composantes (créances, dettes) lisent les situations VALIDÉES du module Passé ;
 *  - la projection de trésorerie est celle du module Futur (calculerProjectionCash, mêmes flux) ;
 *  - un indicateur de chantier est lu dans le suivi d'Action (en cours) ou dans sa photographie de
 *    clôture (clôturé), jamais recalculé.
 *
 * Pendant la préparation, les éléments sont DYNAMIQUES : relus à chaque actualisation. À la
 * validation, ce que l'utilisateur a sous les yeux est photographié (PhotographieDecision) : une
 * décision validée ne se relit plus jamais dans les données actuelles. Une donnée manquante reste
 * manquante (valeur null + raison + cause) : jamais un zéro, jamais une estimation silencieuse.
 * Aucun score : la décision appartient à l'utilisateur.
 *
 * Historique : un indicateur du Passé se lit sur les dernières périodes de sa granularité (12 mois,
 * 4 trimestres, 4 semestres, 5 exercices), la période sélectionnée en dernier. Cet historique est
 * la portée des critères « Moyenne des périodes », « Chaque période » et « Fréquence minimale »,
 * évalués par un seul moteur (evaluerHistorique) que le graphique, l'écran et le PDF relisent.
 */

// --- Statuts et critères ---------------------------------------------------------------------

export type StatutEvaluation = "valide" | "non_valide" | "valide_reserve" | "non_concluant" | "non_evalue";

export const STATUTS_EVALUATION: { cle: StatutEvaluation; libelle: string }[] = [
  { cle: "valide", libelle: "Validé" },
  { cle: "non_valide", libelle: "Non validé" },
  { cle: "valide_reserve", libelle: "Validé avec réserve" },
  { cle: "non_concluant", libelle: "Non concluant" },
  { cle: "non_evalue", libelle: "Non évalué" },
];

export function libelleStatut(statut: StatutEvaluation): string {
  return STATUTS_EVALUATION.find((s) => s.cle === statut)?.libelle ?? "Non évalué";
}

export function estStatut(valeur: unknown): valeur is StatutEvaluation {
  return STATUTS_EVALUATION.some((s) => s.cle === valeur);
}

export type Operateur = ">=" | "<=" | ">" | "<";
export const OPERATEURS: { cle: Operateur; libelle: string }[] = [
  { cle: ">=", libelle: "≥" },
  { cle: ">", libelle: ">" },
  { cle: "<=", libelle: "≤" },
  { cle: "<", libelle: "<" },
];

/**
 * Type d'objectif d'un seuil sur la valeur :
 *  - periode   : la seule période sélectionnée (critère d'origine, celui des dossiers existants) ;
 *  - moyenne   : la moyenne simple des périodes de l'historique ;
 *  - chaque    : chaque période de l'historique doit respecter le seuil ;
 *  - frequence : une part minimale (0–100 %) des périodes doit respecter le seuil.
 */
export type PorteeCritere = "periode" | "moyenne" | "chaque" | "frequence";

export const PORTEES: { cle: PorteeCritere; libelle: string; description: string }[] = [
  { cle: "periode", libelle: "Période sélectionnée", description: "Le seuil s'applique à la seule période sélectionnée." },
  { cle: "moyenne", libelle: "Moyenne des périodes", description: "La moyenne simple des périodes de l'historique est comparée au seuil." },
  { cle: "chaque", libelle: "Chaque période", description: "Chaque période de l'historique doit respecter le seuil." },
  { cle: "frequence", libelle: "Fréquence minimale", description: "Une part minimale des périodes de l'historique doit respecter le seuil." },
];

export function libellePortee(portee: PorteeCritere): string {
  return PORTEES.find((p) => p.cle === portee)?.libelle ?? "Période sélectionnée";
}

/**
 * Critère d'évaluation d'un élément :
 *  - seuil : quantitatif, sur la valeur ou sur l'évolution (vs la période de comparaison), évalué
 *    automatiquement quand la donnée existe ; sur la valeur, il peut porter sur l'historique ;
 *  - qualitatif : un énoncé libre dont l'utilisateur dit lui-même s'il est satisfait.
 */
export type Critere =
  // seuil null : critère choisi, seuil pas encore saisi — jamais remplacé par 0.
  // portee absente : « periode » (dossiers et photographies antérieurs, relus tels quels).
  // frequence : part minimale en % (0–100), seulement pour la portée « frequence ».
  | { type: "seuil"; porte: "valeur" | "evolution"; operateur: Operateur; seuil: number | null; portee?: PorteeCritere; frequence?: number | null }
  | { type: "qualitatif"; texte: string };

export function porteeDuCritere(critere: Extract<Critere, { type: "seuil" }>): PorteeCritere {
  return critere.porte === "valeur" && critere.portee ? critere.portee : "periode";
}

export type ReponseCritere = "oui" | "non" | "indetermine";
export type ResultatCritere = "satisfait" | "non_satisfait" | "indetermine" | "a_completer" | "sans_critere";

// --- Sources ---------------------------------------------------------------------------------

/** Lectures périodiques proposées au dossier : P&L du module Passé, délais de l'onglet BFR. */
export type CleLignePnl = CleKpiPeriodique;

export type Comparaison = "aucune" | "precedente" | "n_1";
export type CleProjection = "point_bas" | "rupture" | "solde_fin_horizon";
export type NatureSaisie = "constat" | "risque" | "hypothese";

export type SourceElement =
  | { type: "passe_pnl"; cle: CleLignePnl; typePeriode: TypePeriode; periodeDebut: string; comparaison: Comparaison }
  // cle absente : BFR (dossiers antérieurs) ; sinon une composante de la situation validée.
  | { type: "passe_bfr"; cle?: CleKpiSituation; comparaison: "aucune" | "precedente" }
  | { type: "futur_projection"; cle: CleProjection }
  | { type: "action_chantier"; initiativeId: string; kpiId: string }
  | { type: "saisie_libre"; nature: NatureSaisie; intitule: string; valeur: string; origine: string };

interface DefinitionLigne {
  libelle: string;
  unite: Unite;
  sens: Sens;
  base: "ht" | "ttc";
  description: string;
  origine: string;
}

/** Lectures périodiques, dans l'ordre du catalogue commun : le P&L, puis les délais. */
export const CLES_LIGNES_PNL: CleLignePnl[] = CLES_KPI_AUTO.filter((c): c is CleLignePnl => !estCleSituation(c));
export const CLES_SITUATIONS: CleKpiSituation[] = CLES_KPI_AUTO.filter((c): c is CleKpiSituation => estCleSituation(c));

/** Définition d'une lecture : celle du catalogue commun, rien d'autre. */
export function definitionLigne(cle: CleKpiAuto): DefinitionLigne {
  const kpi = CATALOGUE_KPI[cle];
  return {
    libelle: kpi.libelle,
    unite: kpi.unite,
    sens: kpi.sens,
    base: kpi.base,
    origine: kpi.origine,
    description: kpi.description.replace(/ cumulée?s? sur la période| depuis le début de la période/g, "").replace(/\.$/, " sur la période.").replace(/ sur la période sur la période\.$/, " sur la période."),
  };
}

export function estCleLignePnl(valeur: unknown): valeur is CleLignePnl {
  return typeof valeur === "string" && (CLES_LIGNES_PNL as string[]).includes(valeur);
}

export const PROJECTIONS: Record<CleProjection, { libelle: string; description: string }> = {
  point_bas: { libelle: "Point bas de trésorerie projeté", description: "Solde le plus bas de la projection du module Futur, et sa date." },
  rupture: { libelle: "Rupture de trésorerie projetée", description: "Premier jour où la projection passe sous zéro, sur l'horizon du module Futur." },
  solde_fin_horizon: { libelle: "Solde projeté en fin d'horizon", description: "Solde au dernier jour de la projection du module Futur." },
};

export const NATURES_SAISIE: Record<NatureSaisie, string> = {
  constat: "Constat",
  risque: "Risque identifié",
  hypothese: "Hypothèse",
};

// --- Dossier (en préparation) ----------------------------------------------------------------

export interface ElementDossier {
  id: string;
  source: SourceElement;
  critere: Critere | null;
  // Critère qualitatif : réponse de l'utilisateur. Sans objet pour un seuil (évalué par Novanta).
  reponse: ReponseCritere | null;
  statut: StatutEvaluation;
  commentaire: string;
  // Calcul de Novanta au moment où l'utilisateur a posé son statut (signatureEvaluation) : s'il a
  // changé depuis, le statut est conservé mais signalé à revoir. null : aucun statut posé.
  signature?: string | null;
}

export interface TexteDecision {
  // La décision retenue = la priorité du chantier ; ce qui change = son changement concret. Une
  // fois le chantier lancé, ces deux textes sont ceux du chantier (jamais ressaisis).
  retenue: string;
  changement: string;
  justification: string;
  reserves: string;
}

export const VERSION_DOSSIER = 1;

export interface DossierDecision {
  version: typeof VERSION_DOSSIER;
  elements: ElementDossier[];
  decision: TexteDecision;
}

export function dossierVide(): DossierDecision {
  return { version: VERSION_DOSSIER, elements: [], decision: { retenue: "", changement: "", justification: "", reserves: "" } };
}

const texte = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const estDateISO = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const estTypePeriodeValide = (v: unknown): v is TypePeriode => TYPES_PERIODE.some((t) => t.cle === v);

function lireSource(brut: unknown): SourceElement | null {
  if (typeof brut !== "object" || brut === null) return null;
  const s = brut as Record<string, unknown>;
  switch (s.type) {
    case "passe_pnl":
      if (!estCleLignePnl(s.cle) || !estTypePeriodeValide(s.typePeriode) || !estDateISO(s.periodeDebut)) return null;
      return {
        type: "passe_pnl",
        cle: s.cle,
        typePeriode: s.typePeriode,
        periodeDebut: s.periodeDebut,
        comparaison: s.comparaison === "precedente" || s.comparaison === "n_1" ? s.comparaison : "aucune",
      };
    case "passe_bfr": {
      const comparaison = s.comparaison === "precedente" ? "precedente" : "aucune";
      return s.cle === "creances_clients" || s.cle === "dettes_fournisseurs" ? { type: "passe_bfr", cle: s.cle, comparaison } : { type: "passe_bfr", comparaison };
    }
    case "futur_projection":
      return s.cle === "point_bas" || s.cle === "rupture" || s.cle === "solde_fin_horizon" ? { type: "futur_projection", cle: s.cle } : null;
    case "action_chantier":
      return typeof s.initiativeId === "string" && typeof s.kpiId === "string"
        ? { type: "action_chantier", initiativeId: s.initiativeId, kpiId: s.kpiId }
        : null;
    case "saisie_libre":
      return {
        type: "saisie_libre",
        nature: s.nature === "risque" || s.nature === "hypothese" ? s.nature : "constat",
        intitule: texte(s.intitule, 200),
        valeur: texte(s.valeur, 500),
        origine: texte(s.origine, 200),
      };
    default:
      return null;
  }
}

function lireCritere(brut: unknown): Critere | null {
  if (typeof brut !== "object" || brut === null) return null;
  const c = brut as Record<string, unknown>;
  if (c.type === "qualitatif") return { type: "qualitatif", texte: texte(c.texte, 500) };
  if (c.type === "seuil" && OPERATEURS.some((o) => o.cle === c.operateur)) {
    const seuil = typeof c.seuil === "number" && Number.isFinite(c.seuil) ? c.seuil : null;
    const porte = c.porte === "evolution" ? "evolution" : "valeur";
    const critere: Extract<Critere, { type: "seuil" }> = { type: "seuil", porte, operateur: c.operateur as Operateur, seuil };
    if (porte === "valeur" && PORTEES.some((p) => p.cle === c.portee) && c.portee !== "periode") {
      critere.portee = c.portee as PorteeCritere;
      if (c.portee === "frequence") {
        critere.frequence = typeof c.frequence === "number" && Number.isFinite(c.frequence) && c.frequence >= 0 && c.frequence <= 100 ? c.frequence : null;
      }
    }
    return critere;
  }
  return null;
}

/** Dossier relu de la base ; tout champ illisible retombe sur une valeur vide, jamais inventée. */
export function lireDossier(brut: unknown): DossierDecision {
  const vide = dossierVide();
  if (typeof brut !== "object" || brut === null) return vide;
  const d = brut as Record<string, unknown>;
  const elements: ElementDossier[] = [];
  for (const e of Array.isArray(d.elements) ? d.elements : []) {
    if (typeof e !== "object" || e === null) continue;
    const el = e as Record<string, unknown>;
    const source = lireSource(el.source);
    if (!source || typeof el.id !== "string") continue;
    elements.push({
      id: el.id,
      source,
      critere: lireCritere(el.critere),
      reponse: el.reponse === "oui" || el.reponse === "non" || el.reponse === "indetermine" ? el.reponse : null,
      statut: estStatut(el.statut) ? el.statut : "non_evalue",
      commentaire: texte(el.commentaire, 2000),
      signature: typeof el.signature === "string" ? el.signature.slice(0, 2000) : null,
    });
  }
  const dec = (typeof d.decision === "object" && d.decision !== null ? d.decision : {}) as Record<string, unknown>;
  return {
    version: VERSION_DOSSIER,
    elements,
    decision: {
      retenue: texte(dec.retenue, 200),
      changement: texte(dec.changement, 2000),
      justification: texte(dec.justification, 4000),
      reserves: texte(dec.reserves, 4000),
    },
  };
}

/** Déplace un élément d'un rang (réorganisation). */
export function deplacerElement(elements: ElementDossier[], id: string, sens: -1 | 1): ElementDossier[] {
  const i = elements.findIndex((e) => e.id === id);
  const j = i + sens;
  if (i < 0 || j < 0 || j >= elements.length) return elements;
  const copie = [...elements];
  [copie[i], copie[j]] = [copie[j], copie[i]];
  return copie;
}

// --- Lecture d'un élément --------------------------------------------------------------------

export type UniteLecture = "eur" | "pct" | "jours" | "date" | "texte" | "libre";
export type UniteSerie = "eur" | "pct" | "jours" | "libre";

/**
 * Pourquoi une valeur manque — affiché tel quel, jamais deviné :
 *  - aucune_donnee : rien de synchronisé pour la période (ou période antérieure à l'historique) ;
 *  - donnees_manquantes : des données existent mais une entrée du calcul manque (factures non réglées…) ;
 *  - denominateur_nul : le ratio se divise par zéro (encaissements nuls) — pas un 0 % ;
 *  - comparaison_indisponible : la période de comparaison n'a pas de valeur ;
 *  - parametre_manquant : un réglage du module Passé manque (axe analytique) ;
 *  - critere_incomplet : le seuil ou la fréquence n'est pas saisi ;
 *  - non_applicable : le critère ne s'applique pas à cet élément ;
 *  - periode_a_venir, hors_offre, chargement ;
 *  - erreur : la lecture ou le calcul a échoué (jamais masqué en donnée absente).
 */
export type CauseIndisponibilite =
  | CauseMesure
  | "periode_a_venir"
  | "comparaison_indisponible"
  | "parametre_manquant"
  | "critere_incomplet"
  | "non_applicable"
  | "hors_offre"
  | "chargement";

export const LIBELLES_CAUSE: Record<CauseIndisponibilite, string> = {
  aucune_donnee: "Aucune donnée pour la période",
  donnees_manquantes: "Données d'entrée manquantes",
  denominateur_nul: "Dénominateur nul",
  erreur: "Erreur de lecture ou de calcul",
  periode_a_venir: "Période à venir",
  comparaison_indisponible: "Comparaison indisponible",
  parametre_manquant: "Paramètre manquant",
  critere_incomplet: "Critère incomplet",
  non_applicable: "Non applicable",
  hors_offre: "Non inclus dans l'offre",
  chargement: "Lecture en cours",
};

export interface PointSerieLecture {
  libelle: string;
  valeur: number | null;
  // Historique (lectures du Passé) — absents des photographies antérieures.
  court?: string; // libellé d'axe : « nov. 26 », « T2 2026 »
  debut?: string;
  fin?: string;
  raison?: string | null;
  cause?: CauseIndisponibilite | null;
  selectionnee?: boolean;
  provisoire?: boolean;
}

export interface HistoriqueSerie {
  granularite: TypePeriode;
  // « 12 derniers mois », « Du T3 2025 au T2 2026 », « T2 2026 ».
  profondeur: string;
  couverture: string;
  selection: string;
}

export interface SerieLecture {
  titre: string;
  forme: "barres" | "courbe";
  unite: UniteSerie;
  points: PointSerieLecture[];
  // Présent : la série est l'historique de l'élément, portée des critères sur l'historique.
  historique?: HistoriqueSerie;
}

export interface ComparaisonLecture {
  libelle: string; // « Mois précédent (oct. 2026) »
  periode: Periode | null;
  valeur: number | null;
  raison: string | null;
  // Écart absolu (même unité) ; évolution relative en % pour un montant, en points pour un taux,
  // en jours pour un délai.
  ecart: number | null;
  evolution: number | null;
  uniteEvolution: "pct" | "pts" | "jours";
}

/** Ce qu'un élément affiche — le même objet vivant (préparation) ou figé (photographie). */
export interface LectureElement {
  disponible: boolean;
  libelle: string;
  origine: string; // « Passé › P&L »
  mention: string | null; // « HT estimé », « TTC »…
  unite: UniteLecture;
  uniteLibre: string | null;
  valeur: number | null;
  // Valeur textuelle : une date, une saisie libre, « Aucune sur l'horizon ».
  valeurTexte: string | null;
  // Pourquoi la valeur manque (jamais remplacée par zéro), et la nature de ce manque.
  raison: string | null;
  cause?: CauseIndisponibilite | null;
  periode: { libelle: string; debut: string; fin: string } | null;
  provisoire: boolean;
  sens: Sens | null;
  comparaison: ComparaisonLecture | null;
  serie: SerieLecture | null;
  // Taux ou délai recalculé sur l'ensemble de l'historique (montants agrégés), à ne pas confondre
  // avec la moyenne simple des périodes. Absent pour un montant ou sans historique.
  historiqueAgrege?: { libelle: string; valeur: number | null; raison: string | null } | null;
  // Paramètres, hypothèses, filtres et contexte nécessaires à la compréhension.
  parametres: { libelle: string; valeur: string }[];
  avertissements: string[];
}

function lectureIndisponible(libelle: string, origine: string, raison: string, cause: CauseIndisponibilite): LectureElement {
  return {
    disponible: false,
    libelle,
    origine,
    mention: null,
    unite: "texte",
    uniteLibre: null,
    valeur: null,
    valeurTexte: null,
    raison,
    cause,
    periode: null,
    provisoire: false,
    sens: null,
    comparaison: null,
    serie: null,
    parametres: [],
    avertissements: [],
  };
}

// Valeur figée : arrondie au dix-millième, sans bruit flottant.
const arrondir = (v: number) => Math.round(v * 10_000) / 10_000;

/** Écart et évolution : relative (%) pour un montant, en points pour un taux, en jours pour un délai. */
export function evolutionEntre(valeur: number | null, comparee: number | null, unite: UniteSerie): { ecart: number | null; evolution: number | null } {
  if (valeur === null || comparee === null) return { ecart: null, evolution: null };
  const ecart = arrondir(valeur - comparee);
  if (unite === "pct" || unite === "jours") return { ecart, evolution: ecart };
  if (comparee === 0) return { ecart, evolution: null };
  return { ecart, evolution: arrondir(((valeur - comparee) / Math.abs(comparee)) * 100) };
}

// --- Données sources -------------------------------------------------------------------------

/** Données de Futur lues pour le dossier : la projection telle que Futur la calcule. */
export interface DonneesFuturDecision {
  resultat: ResultatProjectionCash;
  soldeInitial: number;
  dateDepart: string;
  horizonJours: number;
  // Nombre de lignes prises en compte, par nature (hypothèses de la projection).
  lignes: { libelle: string; nombre: number }[];
  origineSolde: string | null;
}

export interface ChantierSource {
  id: string;
  titre: string;
  statut: "active" | "completed";
  // Chantier clôturé : date de la photographie (résultats figés).
  clotureLe: string | null;
  libellePeriode: string;
  // Indicateurs : suivi vivant (en cours) ou photographié à la clôture. null : en cours de lecture.
  suivis: SuiviKpi[] | null;
}

/** Droits de l'offre utiles au dossier (lib/offres.ts). */
export interface DroitsDecision {
  passe: boolean; // canViewReporting
  bfr: boolean; // canViewWorkingCapital
  futur: boolean; // canViewForecast
  delaiClients: boolean; // canViewDSO (Délai clients de l'onglet BFR)
  delaiFournisseurs: boolean; // canViewDPO (Délai fournisseurs)
}

/** L'offre ouvre-t-elle cet indicateur du catalogue ? (Décision et Suivi, même règle.) */
export function indicateurAutorise(cle: CleKpiAuto, droits: DroitsDecision): boolean {
  if (cle === "delai_clients") return droits.bfr && droits.delaiClients;
  if (cle === "delai_fournisseurs") return droits.bfr && droits.delaiFournisseurs;
  if (CATALOGUE_KPI[cle].famille === "bfr") return droits.bfr;
  return droits.passe;
}

export interface SourcesDecision {
  aujourdhui: string;
  exercice: ConfigExercice;
  droits: DroitsDecision;
  // null : pas encore chargées (ou erreur) ; voir passeErreur.
  passe: { donnees: DonneesPasse; axeAConfigurer: boolean } | null;
  passeErreur: string | null;
  // undefined : pas encore chargées ; null : projection jamais initialisée dans Futur.
  futur: DonneesFuturDecision | null | undefined;
  futurErreur: string | null;
  chantiers: ChantierSource[];
}

// --- Lectures du P&L -------------------------------------------------------------------------

const LIBELLE_PRECEDENTE: Record<TypePeriode, string> = {
  month: "Mois précédent",
  quarter: "Trimestre précédent",
  semester: "Semestre précédent",
  year: "Exercice précédent",
};

export const LIBELLES_COMPARAISON: Record<Comparaison, string> = {
  aucune: "Sans comparaison",
  precedente: "vs période précédente",
  n_1: "vs même période N-1",
};

function veille(dateISO: string): string {
  return toISODate(ajouterJours(parseDateISO(dateISO), -1));
}

export function periodeDeSource(source: Extract<SourceElement, { type: "passe_pnl" }>, exercice: ConfigExercice): Periode {
  return periodeContenant(source.typePeriode, source.periodeDebut, exercice);
}

export function periodeDeComparaison(type: TypePeriode, periode: Periode, comparaison: Comparaison, exercice: ConfigExercice): Periode | null {
  if (comparaison === "aucune") return null;
  if (comparaison === "precedente") return periodeContenant(type, veille(periode.debut), exercice);
  return { debut: decalerMois(periode.debut, -12), fin: decalerMois(periode.fin, -12) };
}

/** Périodes proposées au choix : la période en cours puis les précédentes. */
export function periodesChoisissables(type: TypePeriode, aujourdhui: string, exercice: ConfigExercice): { debut: string; libelle: string; enCours: boolean }[] {
  const nombre = { month: 13, quarter: 9, semester: 5, year: 4 }[type];
  const resultat: { debut: string; libelle: string; enCours: boolean }[] = [];
  let periode = periodeContenant(type, aujourdhui, exercice);
  for (let i = 0; i < nombre; i++) {
    resultat.push({ debut: periode.debut, libelle: libellePeriode(type, periode, exercice), enCours: i === 0 });
    periode = periodeContenant(type, veille(periode.debut), exercice);
  }
  return resultat;
}

/** Dernière période complète du type (période proposée par défaut à l'ajout). */
export function dernierePeriodeClose(type: TypePeriode, aujourdhui: string, exercice: ConfigExercice): Periode {
  const enCours = periodeContenant(type, aujourdhui, exercice);
  return periodeContenant(type, veille(enCours.debut), exercice);
}

interface MesureLigne {
  valeur: number | null;
  raison: string | null;
  avertissements: string[];
  cause: CauseIndisponibilite | null;
}

/** Une lecture périodique sur une période — le moteur du Suivi (mesurerSurPeriode), rien d'autre. */
export function mesurerLigne(cle: CleLignePnl, donnees: DonneesPasse, periode: Periode, aujourdhui: string = periode.fin): MesureLigne {
  const m = mesurerSurPeriode(cle, donnees, periode, aujourdhui);
  if (m.valeur === null) return { valeur: null, raison: m.raison ?? "Valeur non calculée.", avertissements: m.avertissements, cause: m.cause ?? "erreur" };
  return { valeur: arrondir(m.valeur), raison: null, avertissements: m.avertissements, cause: null };
}

/** Date de la dernière transaction lue (null : aucune). */
function derniereTransaction(donnees: DonneesPasse): string | null {
  let derniere: string | null = null;
  for (const t of donnees.transactions) if (derniere === null || t.transactionDate > derniere) derniere = t.transactionDate;
  return derniere;
}

/** Pourquoi une période ne peut pas être lue (ou null si elle peut l'être). */
function raisonPeriodeIlisible(cle: CleLignePnl, periode: Periode, donnees: DonneesPasse, aujourdhui: string): { raison: string; cause: CauseIndisponibilite } | null {
  if (periode.debut > aujourdhui) return { raison: "Période à venir : aucune donnée.", cause: "periode_a_venir" };
  // Les délais se lisent sur les factures de l'onglet BFR, pas sur les transactions bancaires.
  if (estCleDelai(cle)) return null;
  if (donnees.premiereOperation === null) {
    return { raison: "Aucune transaction synchronisée dans Passé (connectez Pennylane ou importez un relevé).", cause: "aucune_donnee" };
  }
  if (periode.fin < donnees.premiereOperation) {
    return { raison: `Aucune donnée : l'historique commence le ${formatJourLong(donnees.premiereOperation)}.`, cause: "aucune_donnee" };
  }
  const fin = periode.fin > aujourdhui ? aujourdhui : periode.fin;
  if (!donnees.transactions.some((t) => t.transactionDate >= periode.debut && t.transactionDate <= fin)) {
    // Sans aucune transaction, un taux se diviserait par zéro : la vraie cause est l'absence de données.
    const derniere = derniereTransaction(donnees);
    return {
      raison:
        derniere !== null && derniere < periode.debut
          ? `Aucune transaction synchronisée sur la période (dernière opération lue : ${formatJourLong(derniere)}).`
          : "Aucune transaction synchronisée sur la période.",
      cause: "aucune_donnee",
    };
  }
  return null;
}

function lireMesure(cle: CleLignePnl, donnees: DonneesPasse, periode: Periode, aujourdhui: string): MesureLigne {
  const ilisible = raisonPeriodeIlisible(cle, periode, donnees, aujourdhui);
  if (ilisible) return { valeur: null, raison: ilisible.raison, avertissements: [], cause: ilisible.cause };
  const fin = periode.fin > aujourdhui ? aujourdhui : periode.fin;
  const mesure = mesurerLigne(cle, donnees, { debut: periode.debut, fin }, aujourdhui);
  const avertissements = [...mesure.avertissements];
  if (!estCleDelai(cle) && donnees.premiereOperation! > periode.debut) {
    avertissements.push(`Historique partiel : la première opération date du ${formatJourLong(donnees.premiereOperation!)}.`);
  }
  return { ...mesure, avertissements };
}

// --- Historique par granularité --------------------------------------------------------------

/** Profondeur de l'historique : 12 mois, 4 trimestres, 4 semestres, 5 exercices. */
export const PROFONDEUR_HISTORIQUE: Record<TypePeriode, number> = { month: 12, quarter: 4, semester: 4, year: 5 };

/** Noms des périodes pour les décomptes : « 8 mois sur 12 », « 4 années sur 5 ». */
export const NOMS_PERIODES: Record<TypePeriode, { singulier: string; pluriel: string; feminin: boolean }> = {
  month: { singulier: "mois", pluriel: "mois", feminin: false },
  quarter: { singulier: "trimestre", pluriel: "trimestres", feminin: false },
  semester: { singulier: "semestre", pluriel: "semestres", feminin: false },
  year: { singulier: "année", pluriel: "années", feminin: true },
};

/** Les périodes de l'historique, de la plus ancienne à la période sélectionnée (incluse, en dernier). */
export function periodesHistorique(type: TypePeriode, periode: Periode, exercice: ConfigExercice): Periode[] {
  const periodes: Periode[] = [periode];
  while (periodes.length < PROFONDEUR_HISTORIQUE[type]) periodes.unshift(periodeContenant(type, veille(periodes[0].debut), exercice));
  return periodes;
}

/** Libellé d'axe compact : « nov. 26 », « T2 2026 », « S1 26-27 », « 2026 ». */
function libelleCourt(type: TypePeriode, periode: Periode, exercice: ConfigExercice): string {
  if (type === "month") return libelleMoisCourt(moisDe(periode.debut), true);
  return libellePeriode(type, periode, exercice).replace(/^Exercice |exercice /g, "").replace(" · ", " ");
}

function enteteHistorique(type: TypePeriode, periodes: Periode[], exercice: ConfigExercice): HistoriqueSerie {
  const n = periodes.length;
  const nom = NOMS_PERIODES[type];
  const premier = libellePeriode(type, periodes[0], exercice);
  const dernier = libellePeriode(type, periodes[n - 1], exercice);
  const derniers = nom.feminin ? "dernières" : "derniers";
  return {
    granularite: type,
    profondeur: `${n} ${derniers} ${type === "year" ? "exercices" : nom.pluriel}`,
    couverture: `De ${premier} à ${dernier} (du ${formatJourLong(periodes[0].debut)} au ${formatJourLong(periodes[n - 1].fin)})`,
    selection: dernier,
  };
}

function lirePnl(source: Extract<SourceElement, { type: "passe_pnl" }>, sources: SourcesDecision): LectureElement {
  const definition = definitionLigne(source.cle);
  const origine = definition.origine;
  const delai = estCleDelai(source.cle);
  if (!sources.droits.passe || !indicateurAutorise(source.cle, sources.droits)) {
    return lectureIndisponible(definition.libelle, origine, `${definition.libelle} n'est pas inclus dans votre offre.`, "hors_offre");
  }
  if (sources.passeErreur) return lectureIndisponible(definition.libelle, origine, sources.passeErreur, "erreur");
  if (!sources.passe) return lectureIndisponible(definition.libelle, origine, "Données du module Passé en cours de lecture.", "chargement");
  const { exercice, aujourdhui } = sources;
  const { donnees, axeAConfigurer } = sources.passe;
  const periode = periodeDeSource(source, exercice);
  const libellePer = libellePeriode(source.typePeriode, periode, exercice);
  const provisoire = periode.fin >= aujourdhui && periode.debut <= aujourdhui;
  const mention = delai ? "Factures réglées · pondéré HT" : definition.base === "ttc" ? MENTION_TTC : MENTION_HT_ESTIME;
  const parametres = delai
    ? [
        { libelle: "Calcul", valeur: "Délai réel de paiement des factures émises sur chaque période, pondéré par leur montant HT (onglet BFR du module Passé)" },
        { libelle: "Exercice", valeur: exercice.mois === 1 && exercice.jour === 1 ? "civil" : `débute le ${exercice.jour}/${String(exercice.mois).padStart(2, "0")}` },
      ]
    : [
        { libelle: "Calcul", valeur: "P&L du module Passé (transactions bancaires, correspondance P&L, ajustements de gestion)" },
        { libelle: "Lecture des montants", valeur: definition.base === "ttc" ? "TTC" : "HT estimé à partir des taux de TVA renseignés dans Passé" },
        { libelle: "Exercice", valeur: exercice.mois === 1 && exercice.jour === 1 ? "civil" : `débute le ${exercice.jour}/${String(exercice.mois).padStart(2, "0")}` },
      ];
  const base: Omit<LectureElement, "valeur" | "raison" | "cause" | "comparaison" | "serie" | "avertissements"> = {
    disponible: true,
    libelle: definition.libelle,
    origine,
    mention,
    unite: definition.unite,
    uniteLibre: null,
    valeurTexte: null,
    periode: { libelle: libellePer, debut: periode.debut, fin: periode.fin },
    provisoire,
    sens: definition.sens,
    parametres,
  };
  if (axeAConfigurer && !delai) {
    return {
      ...base,
      valeur: null,
      raison: "Plusieurs axes analytiques : choisissez-en un dans Passé › Correspondance P&L.",
      cause: "parametre_manquant",
      comparaison: null,
      serie: null,
      avertissements: [],
    };
  }

  // L'historique : la période sélectionnée en dernier. Sa valeur EST celle de l'élément (même calcul).
  const periodes = periodesHistorique(source.typePeriode, periode, exercice);
  const mesures = periodes.map((p) => lireMesure(source.cle, donnees, p, aujourdhui));
  const mesure = mesures[mesures.length - 1];
  const avertissements = [...mesure.avertissements];
  if (provisoire && mesure.valeur !== null) avertissements.unshift(`Période en cours : valeur provisoire, arrêtée au ${formatJourLong(aujourdhui)}.`);

  let comparaison: ComparaisonLecture | null = null;
  const periodeComparee = periodeDeComparaison(source.typePeriode, periode, source.comparaison, exercice);
  if (periodeComparee) {
    const m = lireMesure(source.cle, donnees, periodeComparee, aujourdhui);
    const nom = libellePeriode(source.typePeriode, periodeComparee, exercice);
    const { ecart, evolution } = evolutionEntre(mesure.valeur, m.valeur, definition.unite);
    comparaison = {
      libelle: source.comparaison === "precedente" ? `${LIBELLE_PRECEDENTE[source.typePeriode]} (${nom})` : `Même période N-1 (${nom})`,
      periode: periodeComparee,
      valeur: m.valeur,
      raison: m.raison ?? (mesure.valeur !== null && m.valeur === 0 && definition.unite === "eur" ? "Valeur de comparaison nulle : évolution non calculable." : null),
      ecart,
      evolution,
      uniteEvolution: definition.unite === "pct" ? "pts" : definition.unite === "jours" ? "jours" : "pct",
    };
    for (const a of m.avertissements) if (!avertissements.includes(a)) avertissements.push(`Comparaison : ${a.charAt(0).toLowerCase()}${a.slice(1)}`);
  }

  const historique = enteteHistorique(source.typePeriode, periodes, exercice);
  const serie: SerieLecture = {
    titre: `${historique.profondeur.charAt(0).toUpperCase()}${historique.profondeur.slice(1)}, période par période`,
    forme: "barres",
    unite: definition.unite,
    historique,
    points: periodes.map((p, i) => ({
      libelle: libellePeriode(source.typePeriode, p, exercice),
      court: libelleCourt(source.typePeriode, p, exercice),
      debut: p.debut,
      fin: p.fin,
      valeur: mesures[i].valeur,
      raison: mesures[i].raison,
      cause: mesures[i].cause,
      selectionnee: i === periodes.length - 1,
      provisoire: p.debut <= aujourdhui && p.fin >= aujourdhui,
    })),
  };

  // Ratio ou délai : recalculé sur tout l'historique (jamais la moyenne des périodes).
  let historiqueAgrege: LectureElement["historiqueAgrege"] = null;
  if (definition.unite === "pct" || definition.unite === "jours") {
    const debutH = periodes[0].debut;
    const finH = periodes[periodes.length - 1].fin;
    const ilisible = debutH > aujourdhui ? { raison: "Période à venir : aucune donnée." } : null;
    const m = ilisible ? null : mesurerLigne(source.cle, donnees, { debut: debutH, fin: finH > aujourdhui ? aujourdhui : finH }, aujourdhui);
    historiqueAgrege = {
      libelle: delai ? "Délai sur toutes les factures de l'historique" : "Taux sur l'ensemble de l'historique (montants agrégés)",
      valeur: m ? m.valeur : null,
      raison: ilisible ? ilisible.raison : (m?.raison ?? null),
    };
  }

  return {
    ...base,
    valeur: mesure.valeur,
    raison: mesure.raison,
    cause: mesure.cause,
    comparaison,
    serie,
    historiqueAgrege,
    avertissements,
  };
}

// --- BFR ---------------------------------------------------------------------------------------

const LIBELLES_SITUATION: Record<CleKpiSituation, string> = {
  bfr: "BFR — dernière situation validée",
  creances_clients: "Créances clients HT — dernière situation validée",
  dettes_fournisseurs: "Dettes fournisseurs HT — dernière situation validée",
};

function lireBfr(source: Extract<SourceElement, { type: "passe_bfr" }>, sources: SourcesDecision): LectureElement {
  const cle: CleKpiSituation = source.cle ?? "bfr";
  const libelle = LIBELLES_SITUATION[cle];
  const origine = "Passé › BFR";
  const sens = CATALOGUE_KPI[cle].sens;
  if (!sources.droits.bfr) return lectureIndisponible(libelle, origine, "L'onglet BFR n'est pas inclus dans votre offre.", "hors_offre");
  if (sources.passeErreur) return lectureIndisponible(libelle, origine, sources.passeErreur, "erreur");
  if (!sources.passe) return lectureIndisponible(libelle, origine, "Données du module Passé en cours de lecture.", "chargement");
  const valeurDe = (s: SituationBfrLue) => valeurDeSituation(cle, s);
  const situations = [...sources.passe.donnees.situationsBfr].filter((s) => valeurDe(s) !== null).sort((a, b) => (a.date < b.date ? -1 : 1));
  const derniere = situations[situations.length - 1];
  const parametres = [
    {
      libelle: "Calcul",
      valeur:
        cle === "bfr"
          ? "Créances clients + stocks − dettes fournisseurs, HT, situation validée dans Passé › BFR"
          : `${CATALOGUE_KPI[cle].libelle} de la situation validée dans Passé › BFR (stock de fin de mois, jamais additionné)`,
    },
  ];
  if (!derniere) {
    return {
      ...lectureIndisponible(libelle, origine, "Aucune situation BFR validée : validez-en une dans Passé › BFR.", "aucune_donnee"),
      disponible: true,
      unite: "eur",
      mention: "HT",
      sens,
      parametres,
    };
  }
  const precedente = situations[situations.length - 2] ?? null;
  let comparaison: ComparaisonLecture | null = null;
  if (source.comparaison === "precedente") {
    const { ecart, evolution } = evolutionEntre(valeurDe(derniere), precedente ? valeurDe(precedente) : null, "eur");
    comparaison = {
      libelle: precedente ? `Situation précédente (${formatJourLong(precedente.date)})` : "Situation précédente",
      periode: precedente ? { debut: precedente.date, fin: precedente.date } : null,
      valeur: precedente ? valeurDe(precedente) : null,
      raison: precedente ? null : "Aucune situation validée antérieure.",
      ecart,
      evolution,
      uniteEvolution: "pct",
    };
  }
  // Historique : les 12 fins de mois jusqu'à la dernière situation ; un mois sans situation validée
  // reste sans valeur (jamais la situation voisine).
  const dernierMois = moisDe(derniere.date);
  const mois = Array.from({ length: PROFONDEUR_HISTORIQUE.month }, (_, i) => moisDe(decalerMois(`${dernierMois}-01`, i - (PROFONDEUR_HISTORIQUE.month - 1))));
  const parFin = new Map(situations.map((s) => [s.date, s]));
  const points: PointSerieLecture[] = mois.map((m, i) => {
    const s = parFin.get(finDeMois(m));
    return {
      libelle: `Fin ${libelleMois(m).toLowerCase()}`,
      court: libelleMoisCourt(m, true),
      debut: finDeMois(m),
      fin: finDeMois(m),
      valeur: s ? valeurDe(s) : null,
      raison: s ? null : "Situation BFR non validée pour cette fin de mois.",
      cause: s ? null : "aucune_donnee",
      selectionnee: i === mois.length - 1,
      provisoire: false,
    };
  });
  return {
    disponible: true,
    libelle,
    origine,
    mention: "HT",
    unite: "eur",
    uniteLibre: null,
    valeur: valeurDe(derniere),
    valeurTexte: null,
    raison: null,
    cause: null,
    periode: { libelle: `Situation au ${formatJourLong(derniere.date)}`, debut: derniere.date, fin: derniere.date },
    provisoire: false,
    sens,
    comparaison,
    serie: {
      titre: "12 dernières fins de mois, situations validées",
      forme: "barres",
      unite: "eur",
      historique: {
        granularite: "month",
        profondeur: "12 derniers mois",
        couverture: `De fin ${libelleMois(mois[0]).toLowerCase()} à fin ${libelleMois(dernierMois).toLowerCase()}`,
        selection: `Fin ${libelleMois(dernierMois).toLowerCase()}`,
      },
      points,
    },
    parametres,
    avertissements: [],
  };
}

// --- Projection de trésorerie (Futur) ----------------------------------------------------------

function lireProjection(source: Extract<SourceElement, { type: "futur_projection" }>, sources: SourcesDecision): LectureElement {
  const { libelle } = PROJECTIONS[source.cle];
  const origine = "Futur › Projection de trésorerie";
  if (!sources.droits.futur) return lectureIndisponible(libelle, origine, "Le module Futur n'est pas inclus dans votre offre.", "hors_offre");
  if (sources.futurErreur) return lectureIndisponible(libelle, origine, sources.futurErreur, "erreur");
  if (sources.futur === undefined) return lectureIndisponible(libelle, origine, "Projection en cours de lecture.", "chargement");
  if (sources.futur === null) return lectureIndisponible(libelle, origine, "Projection pas encore réalisée : ouvrez le module Futur pour la paramétrer.", "parametre_manquant");
  const f = sources.futur;
  const { resultat } = f;
  const fin = resultat.serie[resultat.serie.length - 1].date;
  const parametres = [
    { libelle: "Solde de départ", valeur: `${formatMontant(f.soldeInitial)} au ${formatJourLong(f.dateDepart)}` },
    ...(f.origineSolde ? [{ libelle: "Origine du solde", valeur: f.origineSolde }] : []),
    { libelle: "Horizon", valeur: `${f.horizonJours} jours, jusqu'au ${formatJourLong(fin)}` },
    { libelle: "Hypothèses", valeur: "Projection déterministe du module Futur : chaque ligne à sa date prévue, mêmes flux que la courbe" },
    ...f.lignes.map((l) => ({ libelle: l.libelle, valeur: `${l.nombre} ligne${l.nombre > 1 ? "s" : ""}` })),
  ];
  const avertissements: string[] = [];
  const ecartJours = Math.round((parseDateISO(sources.aujourdhui).getTime() - parseDateISO(f.dateDepart).getTime()) / 86_400_000);
  if (ecartJours > 31) avertissements.push(`Solde de départ ancien (relevé du ${formatJourLong(f.dateDepart)}) : à mettre à jour dans Futur.`);
  const commun = {
    disponible: true,
    libelle,
    origine,
    mention: MENTION_TTC,
    uniteLibre: null,
    raison: null,
    cause: null,
    periode: { libelle: `Projection du ${formatJourLong(f.dateDepart)} au ${formatJourLong(fin)}`, debut: f.dateDepart, fin },
    provisoire: false,
    sens: "up" as Sens,
    comparaison: null,
    serie: serieProjection(resultat),
    parametres,
    avertissements,
  };
  switch (source.cle) {
    case "point_bas":
      return {
        ...commun,
        unite: "eur",
        valeur: arrondir(resultat.pointBas),
        valeurTexte: null,
        parametres: [{ libelle: "Date du point bas", valeur: formatJourLong(resultat.dateDuPointBas) }, ...parametres],
      };
    case "solde_fin_horizon":
      return { ...commun, unite: "eur", valeur: arrondir(resultat.soldeJ90), valeurTexte: null };
    case "rupture":
      return {
        ...commun,
        unite: "date",
        valeur: null,
        valeurTexte: resultat.datePassageSousZero ? formatJourLong(resultat.datePassageSousZero) : `Aucune sur l'horizon (${f.horizonJours} jours)`,
        parametres: [
          { libelle: "Point bas", valeur: `${formatMontant(resultat.pointBas)} le ${formatJourLong(resultat.dateDuPointBas)}` },
          ...parametres,
        ],
      };
  }
}

/** La courbe de Futur, un point par semaine (et le dernier jour) : de quoi la redessiner. */
export function serieProjection(resultat: ResultatProjectionCash): SerieLecture {
  const points: PointSerieLecture[] = [];
  resultat.serie.forEach((p, i) => {
    if (i % 7 === 0 || i === resultat.serie.length - 1) points.push({ libelle: formatJourLong(p.date), valeur: arrondir(p.solde) });
  });
  return { titre: "Solde projeté, semaine par semaine", forme: "courbe", unite: "eur", points };
}

// --- Indicateur d'un chantier (Action) --------------------------------------------------------

function lireChantier(source: Extract<SourceElement, { type: "action_chantier" }>, sources: SourcesDecision): LectureElement {
  const chantier = sources.chantiers.find((c) => c.id === source.initiativeId);
  const origine = "Action › Suivi d'un chantier";
  if (!chantier) return lectureIndisponible("Indicateur de chantier", origine, "Chantier introuvable : il a été supprimé.", "aucune_donnee");
  if (chantier.suivis === null) return lectureIndisponible(`Indicateur du chantier « ${chantier.titre} »`, origine, "Données du chantier en cours de lecture.", "chargement");
  const suivi = chantier.suivis.find((s) => s.kpi.id === source.kpiId);
  if (!suivi) return lectureIndisponible(`Indicateur du chantier « ${chantier.titre} »`, origine, "Indicateur introuvable dans ce chantier.", "aucune_donnee");
  const unite = suivi.unite === "libre" ? "libre" : suivi.unite;
  const uniteLibre = suivi.kpi.unitePersonnalisee;
  const formater = (v: number) => formatValeurKpi(v, suivi.unite, uniteLibre);
  const atteinte = libelleAtteinte(suivi.atteinte, suivi.etat).texte;
  const ref = suivi.kpi.reference;
  const derniereValeur = suivi.actuelle;
  return {
    disponible: true,
    libelle: `${suivi.libelle} — chantier « ${chantier.titre} »`,
    origine: chantier.statut === "completed" ? `${origine} (clôturé)` : origine,
    mention: mentionDuKpi(suivi.kpi.cle),
    unite,
    uniteLibre,
    valeur: derniereValeur ? arrondir(derniereValeur.valeur) : null,
    valeurTexte: null,
    raison: derniereValeur ? null : (suivi.messages[0] ?? "Aucune valeur sur la période du chantier."),
    cause: derniereValeur ? null : "aucune_donnee",
    periode: { libelle: chantier.libellePeriode, debut: suivi.points[0] ? `${suivi.points[0].mois}-01` : "", fin: suivi.points.length ? finDeMois(suivi.points[suivi.points.length - 1].mois) : "" },
    provisoire: derniereValeur?.source === "en_cours",
    sens: suivi.kpi.sens,
    comparaison:
      ref.valeur !== null && derniereValeur
        ? {
            libelle: `Référence du chantier (${ref.libelle ?? "figée au lancement"})`,
            periode: ref.periode,
            valeur: ref.valeur,
            raison: null,
            ...evolutionEntre(derniereValeur.valeur, ref.valeur, unite),
            uniteEvolution: unite === "pct" ? "pts" : unite === "jours" ? "jours" : "pct",
          }
        : null,
    serie: suivi.points.some((p) => p.valeur !== null)
      ? {
          titre: suivi.nature === "cumulatif" || suivi.nature === "taux" ? "Depuis le début du chantier, fin de chaque mois" : "Valeur de chaque mois",
          forme: "barres",
          unite,
          points: suivi.points.map((p) => ({ libelle: libelleMois(p.mois), valeur: p.valeur })),
        }
      : null,
    parametres: [
      { libelle: "Objectif du chantier", valeur: formater(suivi.kpi.cible) },
      { libelle: "Atteinte", valeur: atteinte },
      ...(chantier.clotureLe ? [{ libelle: "Résultats", valeur: `figés à la clôture du ${formatJourLong(chantier.clotureLe.slice(0, 10))}` }] : []),
    ],
    avertissements: suivi.messages.filter((m) => m !== (derniereValeur ? null : suivi.messages[0])),
  };
}

// --- Saisie libre -------------------------------------------------------------------------------

function lireSaisie(source: Extract<SourceElement, { type: "saisie_libre" }>): LectureElement {
  const valeur = source.valeur.trim();
  return {
    disponible: true,
    libelle: source.intitule.trim() || NATURES_SAISIE[source.nature],
    origine: `Saisie libre · ${NATURES_SAISIE[source.nature]}`,
    mention: null,
    unite: "texte",
    uniteLibre: null,
    valeur: null,
    valeurTexte: valeur || null,
    raison: valeur ? null : "Aucune valeur saisie.",
    cause: valeur ? null : "donnees_manquantes",
    periode: null,
    provisoire: false,
    sens: null,
    comparaison: null,
    serie: null,
    parametres: source.origine.trim() ? [{ libelle: "Source indiquée", valeur: source.origine.trim() }] : [],
    avertissements: ["Élément saisi par l'utilisateur : il ne provient pas des données de Novanta."],
  };
}

/** Lecture d'un élément dans les données actuelles (préparation seulement). */
export function lireElement(source: SourceElement, sources: SourcesDecision): LectureElement {
  switch (source.type) {
    case "passe_pnl":
      return lirePnl(source, sources);
    case "passe_bfr":
      return lireBfr(source, sources);
    case "futur_projection":
      return lireProjection(source, sources);
    case "action_chantier":
      return lireChantier(source, sources);
    case "saisie_libre":
      return lireSaisie(source);
  }
}

// --- Critères ------------------------------------------------------------------------------------

/** Ce que le seuil compare : la valeur, ou l'évolution vs la comparaison. null : pas de nombre. */
export function grandeurDuCritere(critere: Extract<Critere, { type: "seuil" }>, lecture: LectureElement): number | null {
  if (critere.porte === "evolution") return lecture.comparaison?.evolution ?? null;
  return lecture.valeur;
}

/**
 * Satisfaction d'une valeur. Les deux nombres sont ramenés au dix-millième (précision des valeurs
 * lues) pour écarter le bruit flottant — jamais à l'arrondi d'affichage.
 */
export function respecteSeuil(valeur: number, operateur: Operateur, seuil: number): boolean {
  const a = arrondir(valeur);
  const b = arrondir(seuil);
  return operateur === ">=" ? a >= b : operateur === "<=" ? a <= b : operateur === ">" ? a > b : a < b;
}

export type ResultatPeriode = "satisfait" | "non_satisfait" | "non_evaluable";

/** Le calcul de Novanta sur l'historique : un seul moteur, relu par l'écran, le graphique et le PDF. */
export interface EvaluationHistorique {
  portee: PorteeCritere;
  granularite: TypePeriode;
  operateur: Operateur;
  seuil: number;
  frequence: number | null; // part minimale en %, portée « frequence »
  resultats: ResultatPeriode[]; // un par période de l'historique, dans l'ordre
  total: number;
  evaluables: number;
  satisfaits: number;
  nonSatisfaits: number;
  nonEvaluables: number;
  // Sur les périodes évaluables, NON arrondis (l'arrondi est réservé à l'affichage). null : aucune.
  tauxSatisfaction: number | null;
  tauxNonSatisfaction: number | null;
  // Moyenne simple des périodes évaluables (non pondérée). null : aucune période évaluable.
  moyenne: number | null;
  resultat: ResultatCritere; // résultat global, distinct du taux individuel
  raison: string | null; // pourquoi le résultat global n'est pas conclu
}

/**
 * Évalue un seuil sur un historique. Une période sans valeur n'est jamais 0, jamais satisfaite,
 * jamais non satisfaite : elle est non évaluable. Les taux portent sur les périodes évaluables.
 * Une seule période non évaluable rend le résultat global non concluant (« indetermine ») : les
 * résultats partiels restent affichés ; sans aucune période évaluable, aucun taux.
 */
export function evaluerHistorique(
  valeurs: readonly (number | null)[],
  operateur: Operateur,
  seuil: number,
  portee: PorteeCritere,
  frequence: number | null,
  granularite: TypePeriode
): EvaluationHistorique {
  const resultats: ResultatPeriode[] = valeurs.map((v) =>
    v === null || !Number.isFinite(v) ? "non_evaluable" : respecteSeuil(v, operateur, seuil) ? "satisfait" : "non_satisfait"
  );
  const total = resultats.length;
  const satisfaits = resultats.filter((r) => r === "satisfait").length;
  const nonSatisfaits = resultats.filter((r) => r === "non_satisfait").length;
  const evaluables = satisfaits + nonSatisfaits;
  const nonEvaluables = total - evaluables;
  const lues = valeurs.filter((v): v is number => v !== null && Number.isFinite(v));
  const moyenne = lues.length > 0 ? lues.reduce((a, b) => a + b, 0) / lues.length : null;
  const base: Omit<EvaluationHistorique, "resultat" | "raison"> = {
    portee,
    granularite,
    operateur,
    seuil,
    frequence: portee === "frequence" ? frequence : null,
    resultats,
    total,
    evaluables,
    satisfaits,
    nonSatisfaits,
    nonEvaluables,
    tauxSatisfaction: evaluables > 0 ? (satisfaits / evaluables) * 100 : null,
    tauxNonSatisfaction: evaluables > 0 ? (nonSatisfaits / evaluables) * 100 : null,
    moyenne,
  };
  const nom = NOMS_PERIODES[granularite];

  if (portee === "periode") {
    const derniere = resultats[total - 1];
    if (derniere === undefined || derniere === "non_evaluable") return { ...base, resultat: "indetermine", raison: "Période sélectionnée non évaluable." };
    return { ...base, resultat: derniere, raison: null };
  }
  if (portee === "frequence" && (frequence === null || !Number.isFinite(frequence) || frequence < 0 || frequence > 100)) {
    return { ...base, resultat: "a_completer", raison: "Fréquence minimale à saisir (entre 0 et 100 %)." };
  }
  if (evaluables === 0) return { ...base, resultat: "indetermine", raison: `Aucun${nom.feminin ? "e" : ""} ${nom.singulier} évaluable : aucun taux calculable.` };
  if (nonEvaluables > 0) {
    const n = nonEvaluables;
    return {
      ...base,
      resultat: "indetermine",
      raison: `${n} ${n > 1 ? nom.pluriel : nom.singulier} non évaluable${n > 1 ? "s" : ""} sur ${total} : résultat global non concluant.`,
    };
  }
  switch (portee) {
    case "moyenne":
      return { ...base, resultat: respecteSeuil(moyenne!, operateur, seuil) ? "satisfait" : "non_satisfait", raison: null };
    case "chaque":
      return { ...base, resultat: nonSatisfaits === 0 ? "satisfait" : "non_satisfait", raison: null };
    case "frequence":
      // Comparaison exacte, sans arrondi : satisfaits / évaluables ≥ fréquence / 100.
      return { ...base, resultat: satisfaits * 100 >= frequence! * evaluables ? "satisfait" : "non_satisfait", raison: null };
  }
}

/** Le calcul de Novanta pour un élément : son résultat, sa cause, et l'historique s'il y a lieu. */
export interface EvaluationElement {
  resultat: ResultatCritere;
  // Pourquoi le résultat n'est pas conclu (cause réelle), null sinon.
  raison: string | null;
  cause: CauseIndisponibilite | null;
  // Seuil sur la valeur d'un élément à historique : le décompte période par période (toutes portées).
  historique: EvaluationHistorique | null;
}

export function evaluerElement(critere: Critere | null, reponse: ReponseCritere | null, lecture: LectureElement): EvaluationElement {
  const sans = (resultat: ResultatCritere, raison: string | null = null, cause: CauseIndisponibilite | null = null): EvaluationElement => ({
    resultat,
    raison,
    cause,
    historique: null,
  });
  if (!critere) return sans("sans_critere");
  if (critere.type === "qualitatif") {
    if (reponse === "oui") return sans("satisfait");
    if (reponse === "non") return sans("non_satisfait");
    return sans("indetermine", "Appréciation de l'utilisateur : indéterminée.", null);
  }
  if (critere.seuil === null) return sans("a_completer", "Seuil à saisir.", "critere_incomplet");
  const portee = porteeDuCritere(critere);
  const serie = lecture.serie?.historique ? lecture.serie : null;

  if (critere.porte === "evolution") {
    const evolution = lecture.comparaison?.evolution ?? null;
    if (evolution !== null && Number.isFinite(evolution)) return sans(respecteSeuil(evolution, critere.operateur, critere.seuil) ? "satisfait" : "non_satisfait");
    if (lecture.valeur === null) return sans("indetermine", lecture.raison ?? "Valeur indisponible.", lecture.cause ?? "erreur");
    if (!lecture.comparaison) return sans("indetermine", "Aucune période de comparaison choisie : l'évolution n'existe pas.", "parametre_manquant");
    return sans("indetermine", lecture.comparaison.raison ?? "Évolution non calculable.", "comparaison_indisponible");
  }

  if (portee !== "periode" && !serie) {
    return sans("indetermine", "Cet élément n'a pas d'historique : seul un critère sur la valeur seule s'applique.", "non_applicable");
  }
  const historique = serie
    ? evaluerHistorique(
        serie.points.map((p) => p.valeur),
        critere.operateur,
        critere.seuil,
        portee,
        portee === "frequence" ? (critere.frequence ?? null) : null,
        serie.historique!.granularite
      )
    : null;

  if (portee === "periode") {
    // La valeur de l'élément (celle de la période sélectionnée, dernier point de l'historique).
    if (lecture.valeur === null || !Number.isFinite(lecture.valeur)) {
      return { resultat: "indetermine", raison: lecture.raison ?? "Valeur indisponible.", cause: lecture.cause ?? "erreur", historique };
    }
    return { resultat: respecteSeuil(lecture.valeur, critere.operateur, critere.seuil) ? "satisfait" : "non_satisfait", raison: null, cause: null, historique };
  }
  const h = historique!;
  const cause: CauseIndisponibilite | null =
    h.resultat === "a_completer" ? "critere_incomplet" : h.resultat === "indetermine" ? causeDominante(serie!.points) : null;
  return { resultat: h.resultat, raison: h.raison, cause, historique: h };
}

/**
 * Cause principale parmi les périodes sans valeur (affichée, jamais devinée) : celle de la période
 * sélectionnée quand elle-même manque ; sinon la plus fréquente, la plus récente en cas d'égalité.
 */
export function causeDominante(points: PointSerieLecture[]): CauseIndisponibilite | null {
  const n = points.length;
  const indexSelection = points.findIndex((p) => p.selectionnee === true);
  const selection = points[indexSelection >= 0 ? indexSelection : n - 1];
  if (selection && selection.valeur === null) return selection.cause ?? "erreur";
  const compte = new Map<CauseIndisponibilite, number>();
  let meilleure: CauseIndisponibilite | null = null;
  for (let i = n - 1; i >= 0; i--) {
    const p = points[i];
    if (p.valeur !== null) continue;
    const c = p.cause ?? "erreur";
    compte.set(c, (compte.get(c) ?? 0) + 1);
    if (meilleure === null || compte.get(c)! > compte.get(meilleure)!) meilleure = c;
  }
  return meilleure;
}

export function evaluerCritere(critere: Critere | null, reponse: ReponseCritere | null, lecture: LectureElement): ResultatCritere {
  return evaluerElement(critere, reponse, lecture).resultat;
}

/**
 * Empreinte du calcul de Novanta pour un élément : posée avec le statut de l'utilisateur, elle dit
 * si le calcul a changé depuis (réévaluation à faire). Le statut n'est jamais modifié pour autant.
 */
export function signatureEvaluation(evaluation: EvaluationElement, lecture: Pick<LectureElement, "valeur" | "comparaison" | "periode">): string {
  const h = evaluation.historique;
  return JSON.stringify([
    evaluation.resultat,
    lecture.periode?.debut ?? null,
    lecture.valeur,
    lecture.comparaison?.evolution ?? null,
    h ? [h.portee, h.satisfaits, h.nonSatisfaits, h.nonEvaluables, h.moyenne === null ? null : arrondir(h.moyenne)] : null,
  ]);
}

/** Le statut posé repose-t-il sur un calcul qui a changé depuis ? */
export function reevaluationNecessaire(element: Pick<ElementDossier, "statut" | "signature">, signatureActuelle: string): boolean {
  return element.statut !== "non_evalue" && typeof element.signature === "string" && element.signature !== signatureActuelle;
}

/** La cause, dite une fois : « Aucune donnée pour la période — … » ou, sur l'historique, sa cause principale. */
export function texteCause(raison: string, cause: CauseIndisponibilite | null, historique: boolean): string {
  if (!cause) return raison;
  return historique ? `${raison} Cause principale : ${LIBELLES_CAUSE[cause].toLowerCase()}.` : `${LIBELLES_CAUSE[cause]} — ${raison}`;
}

export const LIBELLES_RESULTAT: Record<ResultatCritere, string> = {
  satisfait: "Critère satisfait",
  non_satisfait: "Critère non satisfait",
  indetermine: "Non concluant",
  a_completer: "Critère incomplet",
  sans_critere: "Aucun critère",
};

// --- Décomptes ----------------------------------------------------------------------------------

const formatTaux = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });

/** « 8 mois sur 12 », « 1 trimestre sur 4 », « 4 années sur 5 ». */
export function formatDecompte(n: number, total: number, granularite: TypePeriode, suffixe = ""): string {
  const nom = NOMS_PERIODES[granularite];
  return `${n} ${n > 1 ? nom.pluriel : nom.singulier} sur ${total}${suffixe}`;
}

/** Taux affiché, arrondi au dixième (le calcul, lui, n'est jamais arrondi). */
export function formatTauxPct(taux: number): string {
  return `${formatTaux.format(taux)} %`;
}

/** Les lignes du décompte, toujours toutes : satisfait, non satisfait, non évaluable. */
export function lignesDecompte(h: EvaluationHistorique): { cle: ResultatPeriode; libelle: string; texte: string }[] {
  const g = h.granularite;
  const evaluables = h.evaluables > 0 ? ` évaluable${h.evaluables > 1 ? "s" : ""}` : "";
  const taux = (t: number | null) => (t === null ? " — aucun taux" : ` — ${formatTauxPct(t)}`);
  return [
    { cle: "satisfait", libelle: "Satisfait", texte: `${formatDecompte(h.satisfaits, h.evaluables, g, evaluables)}${taux(h.tauxSatisfaction)}` },
    { cle: "non_satisfait", libelle: "Non satisfait", texte: `${formatDecompte(h.nonSatisfaits, h.evaluables, g, evaluables)}${taux(h.tauxNonSatisfaction)}` },
    { cle: "non_evaluable", libelle: "Non évaluable", texte: formatDecompte(h.nonEvaluables, h.total, g) },
  ];
}

/** Statut proposé par le résultat du critère — une proposition, jamais imposée. */
export function statutSuggere(resultat: ResultatCritere): StatutEvaluation | null {
  if (resultat === "satisfait") return "valide";
  if (resultat === "non_satisfait") return "non_valide";
  if (resultat === "indetermine") return "non_concluant";
  return null;
}

/** Unité du seuil saisi : €, % (taux ou évolution relative) ou points. */
export function uniteDuSeuil(critere: Pick<Extract<Critere, { type: "seuil" }>, "porte">, lecture: Pick<LectureElement, "unite" | "uniteLibre">): string {
  if (critere.porte === "evolution") return lecture.unite === "pct" ? "pts" : lecture.unite === "jours" ? "j" : "%";
  if (lecture.unite === "eur") return "€";
  if (lecture.unite === "pct") return "%";
  if (lecture.unite === "jours") return "j";
  return lecture.uniteLibre ?? "";
}

/** Le critère se dit en clair : « ≥ 100 000 € », « évolution ≤ 3 % ». */
export function libelleCritere(critere: Critere | null, lecture: Pick<LectureElement, "unite" | "uniteLibre">): string {
  if (!critere) return "Aucun critère";
  if (critere.type === "qualitatif") return critere.texte.trim() || "Critère qualitatif (non rédigé)";
  const op = OPERATEURS.find((o) => o.cle === critere.operateur)!.libelle;
  if (critere.seuil === null) return `${critere.porte === "evolution" ? "Évolution" : "Valeur"} ${op} (seuil à saisir)`;
  const unite = uniteDuSeuil(critere, lecture);
  const nombre = critere.porte === "valeur" && lecture.unite === "eur" ? formatMontant(critere.seuil) : `${formatNombre(critere.seuil)}${unite ? ` ${unite}` : ""}`;
  if (critere.porte === "evolution") return `Évolution ${op} ${critere.seuil > 0 ? "+" : ""}${nombre}`;
  switch (porteeDuCritere(critere)) {
    case "periode":
      return `Valeur ${op} ${nombre}`;
    case "moyenne":
      return `Moyenne des périodes ${op} ${nombre}`;
    case "chaque":
      return `Chaque période ${op} ${nombre}`;
    case "frequence":
      return `Au moins ${critere.frequence === null || critere.frequence === undefined ? "(fréquence à saisir)" : formatTauxPct(critere.frequence)} des périodes ${op} ${nombre}`;
  }
}

/** Un seuil peut-il porter sur cette lecture ? (Pas sur une date ni sur une saisie libre.) */
export function seuilPossible(lecture: Pick<LectureElement, "unite">): boolean {
  return lecture.unite === "eur" || lecture.unite === "pct" || lecture.unite === "jours" || lecture.unite === "libre";
}

/** Les portées sur l'historique s'offrent-elles à cet élément ? (Une série d'historique, pas une illustration.) */
export function historiquePossible(lecture: Pick<LectureElement, "serie">): boolean {
  return Boolean(lecture.serie?.historique);
}

// --- Présentation ------------------------------------------------------------------------------

const formatNombreFr = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });
const formatPct = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function formatNombre(v: number): string {
  return formatNombreFr.format(v);
}

/** La valeur d'une lecture, en clair : « 128 500 € », « 18,0 % », « 12 févr. 2027 », « — ». */
export function formatValeurLecture(lecture: Pick<LectureElement, "unite" | "uniteLibre" | "valeur" | "valeurTexte">): string {
  if (lecture.valeurTexte !== null) return lecture.valeurTexte;
  if (lecture.valeur === null) return "—";
  return formatNombreUnite(lecture.valeur, lecture.unite, lecture.uniteLibre);
}

export function formatNombreUnite(valeur: number, unite: UniteLecture, uniteLibre: string | null): string {
  if (unite === "eur") return formatMontant(valeur);
  if (unite === "pct") return `${formatPct.format(valeur)}\u00a0%`;
  if (unite === "jours") return `${formatJours.format(valeur)}\u00a0j`;
  return `${formatNombre(valeur)}${uniteLibre ? ` ${uniteLibre}` : ""}`;
}

const formatJours = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });

/** « +12,0 % », « −3,4 pts », « +4,5 j ». */
export function formatEvolution(evolution: number, unite: "pct" | "pts" | "jours"): string {
  const signe = evolution > 0 ? "+" : evolution < 0 ? "−" : "";
  if (unite === "jours") return `${signe}${formatJours.format(Math.abs(evolution))}\u00a0j`;
  return `${signe}${formatPct.format(Math.abs(evolution))} ${unite === "pts" ? "pts" : "%"}`;
}

// --- Photographie à la validation ------------------------------------------------------------------

export interface ElementPhotographie {
  id: string;
  source: SourceElement;
  lecture: LectureElement;
  critere: Critere | null;
  reponse: ReponseCritere | null;
  resultat: ResultatCritere;
  statut: StatutEvaluation;
  commentaire: string;
  // Depuis la version 2 : le calcul complet figé (cause, historique, décompte, taux, moyenne) et la
  // réévaluation signalée au moment de valider. Absents des photographies antérieures, qui
  // s'affichent avec leur seul résultat d'origine, sans jamais être réévaluées.
  evaluation?: EvaluationElement;
  reevaluationNecessaire?: boolean;
}

// 2 : évaluation figée par élément (historique, portée, décompte). Les versions 1 restent lisibles.
export const VERSION_PHOTOGRAPHIE_DECISION = 2;
const VERSIONS_PHOTOGRAPHIE_LISIBLES = [1, 2];

/** Exactement ce que l'utilisateur avait sous les yeux en validant. Jamais recalculé. */
export interface PhotographieDecision {
  version: number;
  organisation: string;
  // Heure à laquelle les données affichées ont été lues (la validation, elle, est datée par la base).
  donneesLuesLe: string;
  decideur: { id: string | null; email: string | null };
  chantier: { id: string; titre: string; changement: string; libellePeriode: string; periode: Periode } | null;
  decision: TexteDecision;
  elements: ElementPhotographie[];
  revision: { revisesId: string | null; numero: number };
}

export interface ContexteValidation {
  organisation: string;
  donneesLuesLe: string;
  decideur: { id: string | null; email: string | null };
  chantier: PhotographieDecision["chantier"];
  revisesId: string | null;
  numero: number;
}

/** Pourquoi la décision ne peut pas encore être validée (null : elle peut l'être). */
export function erreurValidation(dossier: DossierDecision, lectures: ReadonlyMap<string, LectureElement>, avecChantier: boolean): string | null {
  if (dossier.elements.length === 0) return "Ajoutez au moins un élément justificatif.";
  if (!avecChantier && dossier.decision.retenue.trim() === "") return "Formulez la décision retenue.";
  if (dossier.decision.justification.trim() === "") return "Rédigez la justification globale.";
  if (dossier.elements.some((e) => !lectures.has(e.id))) return "Les éléments sont encore en cours de lecture.";
  if (dossier.elements.some((e) => e.critere?.type === "seuil" && e.critere.seuil === null)) return "Saisissez le seuil de chaque critère chiffré, ou retirez ce critère.";
  if (dossier.elements.some((e) => e.critere?.type === "seuil" && porteeDuCritere(e.critere) === "frequence" && (e.critere.frequence ?? null) === null)) {
    return "Saisissez la fréquence minimale (entre 0 et 100 %) de chaque critère « Fréquence minimale ».";
  }
  return null;
}

export function photographierDecision(dossier: DossierDecision, lectures: ReadonlyMap<string, LectureElement>, contexte: ContexteValidation): PhotographieDecision {
  const erreur = erreurValidation(dossier, lectures, contexte.chantier !== null);
  if (erreur) throw new Error(erreur);
  const decision: TexteDecision = contexte.chantier
    ? { ...dossier.decision, retenue: contexte.chantier.titre, changement: contexte.chantier.changement }
    : { ...dossier.decision };
  const photo: PhotographieDecision = {
    version: VERSION_PHOTOGRAPHIE_DECISION,
    organisation: contexte.organisation,
    donneesLuesLe: contexte.donneesLuesLe,
    decideur: contexte.decideur,
    chantier: contexte.chantier,
    decision: {
      retenue: decision.retenue.trim(),
      changement: decision.changement.trim(),
      justification: decision.justification.trim(),
      reserves: decision.reserves.trim(),
    },
    elements: dossier.elements.map((e) => {
      const lecture = lectures.get(e.id)!;
      const evaluation = evaluerElement(e.critere, e.reponse, lecture);
      return {
        id: e.id,
        source: e.source,
        lecture,
        critere: e.critere,
        reponse: e.reponse,
        resultat: evaluation.resultat,
        statut: e.statut,
        commentaire: e.commentaire.trim(),
        evaluation,
        reevaluationNecessaire: reevaluationNecessaire(e, signatureEvaluation(evaluation, lecture)),
      };
    }),
    revision: { revisesId: contexte.revisesId, numero: contexte.numero },
  };
  // Copie profonde : la photographie ne partage rien avec l'état vivant de l'écran.
  return JSON.parse(JSON.stringify(photo)) as PhotographieDecision;
}

/** Photographie relue de la base ; null si absente ou illisible (jamais reconstituée). */
export function lirePhotographieDecision(brut: unknown): PhotographieDecision | null {
  if (typeof brut !== "object" || brut === null) return null;
  const p = brut as Partial<PhotographieDecision>;
  if (!VERSIONS_PHOTOGRAPHIE_LISIBLES.includes(p.version as number) || !Array.isArray(p.elements) || !p.decision || typeof p.donneesLuesLe !== "string") return null;
  const valides = p.elements.every(
    (e) => e && typeof e.id === "string" && e.lecture && typeof e.lecture.libelle === "string" && Array.isArray(e.lecture.parametres) && estStatut(e.statut)
  );
  return valides ? (p as PhotographieDecision) : null;
}

/**
 * Évaluation d'un élément photographié : celle figée à la validation, ou — photographie antérieure
 * à la version 2 — son seul résultat d'origine, sans rien recalculer.
 */
export function evaluationFigee(e: ElementPhotographie): EvaluationElement {
  if (e.evaluation) return e.evaluation;
  return { resultat: e.resultat, raison: e.resultat === "indetermine" ? (e.lecture.raison ?? null) : null, cause: e.lecture.cause ?? null, historique: null };
}

/** Dossier à rouvrir pour réviser une décision validée : mêmes éléments et évaluations, relus. */
export function dossierDeRevision(photo: PhotographieDecision): DossierDecision {
  return lireDossier({
    version: VERSION_DOSSIER,
    elements: photo.elements.map((e) => ({ id: e.id, source: e.source, critere: e.critere, reponse: e.reponse, statut: e.statut, commentaire: e.commentaire })),
    decision: photo.decision,
  });
}

/** Décompte des statuts (affiché, jamais transformé en score ni en décision). */
export function decompteStatuts(statuts: StatutEvaluation[]): { statut: StatutEvaluation; libelle: string; nombre: number }[] {
  return STATUTS_EVALUATION.map((s) => ({ statut: s.cle, libelle: s.libelle, nombre: statuts.filter((x) => x === s.cle).length })).filter((d) => d.nombre > 0);
}

// --- Articulation avec le Suivi ------------------------------------------------------------------

/** Ce que le Suivi peut reprendre du dossier — sur proposition, jamais d'office. */
export interface PreparationSuivi {
  titre: string;
  changement: string;
  // Indicateurs du dossier (catalogue commun), dans l'ordre du dossier.
  indicateurs: CleKpiAuto[];
  // Seuils de décision portant sur la valeur, par indicateur : un critère, pas un objectif.
  seuils: Partial<Record<CleKpiAuto, { operateur: Operateur; seuil: number }>>;
  validee: boolean;
}

export function preparationSuivi(dossier: Pick<DossierDecision, "elements" | "decision">, validee: boolean): PreparationSuivi {
  const indicateurs: CleKpiAuto[] = [];
  const seuils: PreparationSuivi["seuils"] = {};
  for (const e of dossier.elements) {
    let cle: CleKpiAuto | null = null;
    if (e.source.type === "passe_pnl" && e.source.cle in CATALOGUE_KPI) cle = e.source.cle;
    if (e.source.type === "passe_bfr") cle = e.source.cle ?? "bfr";
    if (!cle) continue;
    if (!indicateurs.includes(cle)) indicateurs.push(cle);
    if (e.critere?.type === "seuil" && e.critere.porte === "valeur" && e.critere.seuil !== null && !seuils[cle]) seuils[cle] = { operateur: e.critere.operateur, seuil: e.critere.seuil };
  }
  return { titre: dossier.decision.retenue.trim(), changement: dossier.decision.changement.trim(), indicateurs, seuils, validee };
}

// --- Fenêtre de données Passé à charger ------------------------------------------------------------

/** Données à lire pour les éléments du dossier : situations BFR validées, factures (délais). */
export function besoinsDuDossier(elements: ElementDossier[]): BesoinsDonnees {
  return {
    bfr: elements.some((e) => e.source.type === "passe_bfr"),
    factures: elements.some((e) => e.source.type === "passe_pnl" && estCleDelai(e.source.cle)),
  };
}

/** Plus ancienne date que les éléments périodiques ont besoin de lire (historique, comparaison). */
export function debutFenetrePasse(elements: ElementDossier[], exercice: ConfigExercice, aujourdhui: string): string | null {
  let debut: string | null = null;
  const garder = (d: string) => {
    if (debut === null || d < debut) debut = d;
  };
  for (const e of elements) {
    if (e.source.type !== "passe_pnl") continue;
    const periode = periodeDeSource(e.source, exercice);
    garder(periodesHistorique(e.source.typePeriode, periode, exercice)[0].debut);
    const comparee = periodeDeComparaison(e.source.typePeriode, periode, e.source.comparaison, exercice);
    if (comparee) garder(comparee.debut);
  }
  void aujourdhui; // la fenêtre se ferme à aujourd'hui côté appelant
  return debut;
}
