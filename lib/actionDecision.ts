import {
  CATALOGUE_KPI,
  CleKpiAuto,
  DonneesPasse,
  formatJourLong,
  libelleAtteinte,
  libellePeriode,
  mentionDuKpi,
  mesurerSurPeriode,
  periodeContenant,
  pnlSur,
  Sens,
  SuiviKpi,
  TYPES_PERIODE,
  TypePeriode,
  decalerMois,
  formatValeurKpi,
} from "./actionChantier";
import type { ResultatProjectionCash } from "./cash-engine";
import { ajouterJours, parseDateISO, toISODate } from "./dates";
import { ConfigExercice } from "./fiscalPeriods";
import { formatMontant, MENTION_HT_ESTIME, MENTION_TTC } from "./format";
import { finDeMois, moisDe } from "./pastAdjustments";
import { libelleMois, moisDeLaPeriode } from "./pastDetail";
import type { IndicateurEconomique } from "./pastHtEstime";
import { Periode } from "./pastTransactions";

/**
 * Module "Action" — DÉCISION : le dossier qui dit POURQUOI un chantier est engagé. Fonctions pures ;
 * la persistance est dans lib/actionDecisionRepository.ts, l'écran dans components/ActionDecision.tsx.
 *
 * Décision et Suivi partagent le même chantier et les mêmes calculs :
 *  - les indicateurs du P&L sont lus par le moteur du module Passé que Suivi utilise déjà
 *    (mesurerSurPeriode / pnlSur, lib/actionChantier.ts) — aucun second moteur ; le dossier ajoute
 *    seulement quatre lectures de ce même P&L (coûts directs, autres coûts variables, coûts de
 *    structure et leur poids), sans les ajouter au catalogue du Suivi ;
 *  - le BFR lit les situations VALIDÉES du module Passé ;
 *  - la projection de trésorerie est celle du module Futur (calculerProjectionCash, mêmes flux) ;
 *  - un indicateur de chantier est lu dans le suivi d'Action (en cours) ou dans sa photographie de
 *    clôture (clôturé), jamais recalculé.
 *
 * Pendant la préparation, les éléments sont DYNAMIQUES : relus à chaque actualisation. À la
 * validation, ce que l'utilisateur a sous les yeux est photographié (PhotographieDecision) : une
 * décision validée ne se relit plus jamais dans les données actuelles. Une donnée manquante reste
 * manquante (valeur null + raison) : jamais un zéro, jamais une estimation silencieuse.
 * Aucun score : la décision appartient à l'utilisateur.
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
 * Critère d'évaluation d'un élément :
 *  - seuil : quantitatif, sur la valeur ou sur l'évolution (vs la période de comparaison), évalué
 *    automatiquement quand la donnée existe ;
 *  - qualitatif : un énoncé libre dont l'utilisateur dit lui-même s'il est satisfait.
 */
export type Critere =
  // seuil null : critère choisi, seuil pas encore saisi — jamais remplacé par 0.
  | { type: "seuil"; porte: "valeur" | "evolution"; operateur: Operateur; seuil: number | null }
  | { type: "qualitatif"; texte: string };

export type ReponseCritere = "oui" | "non" | "indetermine";
export type ResultatCritere = "satisfait" | "non_satisfait" | "indetermine" | "a_completer" | "sans_critere";

// --- Sources ---------------------------------------------------------------------------------

/** Lectures du P&L du module Passé proposées au dossier. */
export type CleLignePnl =
  | Exclude<CleKpiAuto, "bfr">
  | "couts_directs"
  | "autres_couts_variables"
  | "couts_structure"
  | "poids_couts_structure";

export type Comparaison = "aucune" | "precedente" | "n_1";
export type CleProjection = "point_bas" | "rupture" | "solde_fin_horizon";
export type NatureSaisie = "constat" | "risque" | "hypothese";

export type SourceElement =
  | { type: "passe_pnl"; cle: CleLignePnl; typePeriode: TypePeriode; periodeDebut: string; comparaison: Comparaison }
  | { type: "passe_bfr"; comparaison: "aucune" | "precedente" }
  | { type: "futur_projection"; cle: CleProjection }
  | { type: "action_chantier"; initiativeId: string; kpiId: string }
  | { type: "saisie_libre"; nature: NatureSaisie; intitule: string; valeur: string; origine: string };

interface DefinitionLigne {
  libelle: string;
  unite: "eur" | "pct";
  sens: Sens;
  base: "ht" | "ttc";
  description: string;
  // Couverture de TVA à contrôler (lecture HT estimé).
  indicateur: IndicateurEconomique;
}

const LIGNES_SUPPLEMENTAIRES: Record<Exclude<CleLignePnl, Exclude<CleKpiAuto, "bfr">>, DefinitionLigne> = {
  couts_directs: {
    libelle: "Coûts directs",
    unite: "eur",
    sens: "down",
    base: "ht",
    description: "Coûts directs (COGS) de la période, en montant positif.",
    indicateur: "margeBrute",
  },
  autres_couts_variables: {
    libelle: "Autres coûts variables",
    unite: "eur",
    sens: "down",
    base: "ht",
    description: "Autres coûts variables de la période, en montant positif.",
    indicateur: "margeContributive",
  },
  couts_structure: {
    libelle: "Coûts de structure",
    unite: "eur",
    sens: "down",
    base: "ht",
    description: "Coûts de structure (charges fixes) de la période, en montant positif.",
    indicateur: "ebitda",
  },
  poids_couts_structure: {
    libelle: "Poids des coûts de structure",
    unite: "pct",
    sens: "down",
    base: "ht",
    description: "Coûts de structure rapportés aux encaissements de la période.",
    indicateur: "ebitda",
  },
};

/** Ordre de présentation des lectures du P&L : celui du P&L lui-même. */
export const CLES_LIGNES_PNL: CleLignePnl[] = [
  "encaissements",
  "couts_directs",
  "marge_brute",
  "taux_marge_brute",
  "autres_couts_variables",
  "marge_contributive",
  "taux_marge_contributive",
  "couts_structure",
  "poids_couts_structure",
  "ebitda",
  "taux_ebitda",
  "cash_flow_operationnel",
];

export function definitionLigne(cle: CleLignePnl): DefinitionLigne {
  if (cle in LIGNES_SUPPLEMENTAIRES) return LIGNES_SUPPLEMENTAIRES[cle as keyof typeof LIGNES_SUPPLEMENTAIRES];
  const kpi = CATALOGUE_KPI[cle as Exclude<CleKpiAuto, "bfr">];
  const indicateurs: Record<Exclude<CleKpiAuto, "bfr">, IndicateurEconomique> = {
    encaissements: "ca",
    marge_brute: "margeBrute",
    taux_marge_brute: "margeBrute",
    marge_contributive: "margeContributive",
    taux_marge_contributive: "margeContributive",
    ebitda: "ebitda",
    taux_ebitda: "ebitda",
    cash_flow_operationnel: "cashFlowOperationnel",
  };
  return {
    libelle: kpi.libelle,
    unite: kpi.unite,
    sens: kpi.sens,
    base: kpi.base,
    description: kpi.description.replace(/ cumulée?s? sur la période| depuis le début de la période/g, "").replace(/\.$/, " sur la période."),
    indicateur: indicateurs[cle as Exclude<CleKpiAuto, "bfr">],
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
    case "passe_bfr":
      return { type: "passe_bfr", comparaison: s.comparaison === "precedente" ? "precedente" : "aucune" };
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
    return { type: "seuil", porte: c.porte === "evolution" ? "evolution" : "valeur", operateur: c.operateur as Operateur, seuil };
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

export type UniteLecture = "eur" | "pct" | "date" | "texte" | "libre";

export interface PointSerieLecture {
  libelle: string;
  valeur: number | null;
}

export interface SerieLecture {
  titre: string;
  forme: "barres" | "courbe";
  unite: "eur" | "pct" | "libre";
  points: PointSerieLecture[];
}

export interface ComparaisonLecture {
  libelle: string; // « Mois précédent (oct. 2026) »
  periode: Periode | null;
  valeur: number | null;
  raison: string | null;
  // Écart absolu (même unité) ; évolution relative en % pour un montant, en points pour un taux.
  ecart: number | null;
  evolution: number | null;
  uniteEvolution: "pct" | "pts";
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
  // Pourquoi la valeur manque (jamais remplacée par zéro).
  raison: string | null;
  periode: { libelle: string; debut: string; fin: string } | null;
  provisoire: boolean;
  sens: Sens | null;
  comparaison: ComparaisonLecture | null;
  serie: SerieLecture | null;
  // Paramètres, hypothèses, filtres et contexte nécessaires à la compréhension.
  parametres: { libelle: string; valeur: string }[];
  avertissements: string[];
}

function lectureIndisponible(libelle: string, origine: string, raison: string): LectureElement {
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

/** Écart et évolution : relative (%) pour un montant, en points pour un taux. */
export function evolutionEntre(valeur: number | null, comparee: number | null, unite: "eur" | "pct" | "libre"): { ecart: number | null; evolution: number | null } {
  if (valeur === null || comparee === null) return { ecart: null, evolution: null };
  const ecart = arrondir(valeur - comparee);
  if (unite === "pct") return { ecart, evolution: ecart };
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
}

/** Une lecture du P&L du module Passé sur une période — le moteur du Suivi, rien d'autre. */
export function mesurerLigne(cle: CleLignePnl, donnees: DonneesPasse, periode: Periode): MesureLigne {
  if (!(cle in LIGNES_SUPPLEMENTAIRES)) {
    const m = mesurerSurPeriode(cle as Exclude<CleKpiAuto, "bfr">, donnees, periode);
    return { valeur: m.valeur === null ? null : arrondir(m.valeur), raison: m.raison, avertissements: m.avertissements };
  }
  const definition = definitionLigne(cle);
  const pnl = pnlSur(donnees, periode, definition.base);
  const avertissements: string[] = [];
  if (pnl.couvertures && !pnl.couvertures[definition.indicateur].complete) {
    avertissements.push("TVA non renseignée sur une partie des catégories : montant HT estimé partiel.");
  }
  if (pnl.nonMappees.nombreCategories > 0) {
    const n = pnl.nonMappees.nombreCategories;
    avertissements.push(`${n} catégorie${n > 1 ? "s" : ""} sans correspondance P&L, exclue${n > 1 ? "s" : ""} du calcul.`);
  }
  // Les coûts sont négatifs dans le P&L : le dossier les présente en montant positif.
  switch (cle) {
    case "couts_directs":
      return { valeur: arrondir(-pnl.coutsDirects), raison: null, avertissements };
    case "autres_couts_variables":
      return { valeur: arrondir(-pnl.coutsCommerciaux), raison: null, avertissements };
    case "couts_structure":
      return { valeur: arrondir(-pnl.coutsStructure), raison: null, avertissements };
    case "poids_couts_structure":
      return pnl.ca === 0
        ? { valeur: null, raison: "Encaissements nuls : poids non calculable.", avertissements }
        : { valeur: arrondir((-pnl.coutsStructure / pnl.ca) * 100), raison: null, avertissements };
    default:
      return { valeur: null, raison: "Lecture inconnue.", avertissements };
  }
}

/** Pourquoi une période ne peut pas être lue (ou null si elle peut l'être). */
function raisonPeriodeIlisible(periode: Periode, donnees: DonneesPasse, aujourdhui: string): string | null {
  if (periode.debut > aujourdhui) return "Période à venir : aucune donnée.";
  if (donnees.premiereOperation === null) return "Aucune transaction synchronisée dans Passé (connectez Pennylane ou importez un relevé).";
  if (periode.fin < donnees.premiereOperation) return `Aucune donnée : l'historique commence le ${formatJourLong(donnees.premiereOperation)}.`;
  return null;
}

function lireMesure(cle: CleLignePnl, donnees: DonneesPasse, periode: Periode, aujourdhui: string): MesureLigne {
  const raison = raisonPeriodeIlisible(periode, donnees, aujourdhui);
  if (raison) return { valeur: null, raison, avertissements: [] };
  const fin = periode.fin > aujourdhui ? aujourdhui : periode.fin;
  const mesure = mesurerLigne(cle, donnees, { debut: periode.debut, fin });
  const avertissements = [...mesure.avertissements];
  if (donnees.premiereOperation! > periode.debut) {
    avertissements.push(`Historique partiel : la première opération date du ${formatJourLong(donnees.premiereOperation!)}.`);
  }
  return { ...mesure, avertissements };
}

function lirePnl(source: Extract<SourceElement, { type: "passe_pnl" }>, sources: SourcesDecision): LectureElement {
  const definition = definitionLigne(source.cle);
  const origine = "Passé › P&L";
  if (!sources.droits.passe) return lectureIndisponible(definition.libelle, origine, "Le reporting du module Passé n'est pas inclus dans votre offre.");
  if (sources.passeErreur) return lectureIndisponible(definition.libelle, origine, sources.passeErreur);
  if (!sources.passe) return lectureIndisponible(definition.libelle, origine, "Données du module Passé en cours de lecture.");
  const { exercice, aujourdhui } = sources;
  const { donnees, axeAConfigurer } = sources.passe;
  const periode = periodeDeSource(source, exercice);
  const libellePer = libellePeriode(source.typePeriode, periode, exercice);
  const provisoire = periode.fin >= aujourdhui && periode.debut <= aujourdhui;
  const mention = definition.base === "ttc" ? MENTION_TTC : MENTION_HT_ESTIME;
  const parametres = [
    { libelle: "Calcul", valeur: "P&L du module Passé (transactions bancaires, correspondance P&L, ajustements de gestion)" },
    { libelle: "Lecture des montants", valeur: definition.base === "ttc" ? "TTC" : "HT estimé à partir des taux de TVA renseignés dans Passé" },
    { libelle: "Exercice", valeur: exercice.mois === 1 && exercice.jour === 1 ? "civil" : `débute le ${exercice.jour}/${String(exercice.mois).padStart(2, "0")}` },
  ];
  const base: Omit<LectureElement, "valeur" | "raison" | "comparaison" | "serie" | "avertissements"> = {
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
  if (axeAConfigurer) {
    return {
      ...base,
      valeur: null,
      raison: "Plusieurs axes analytiques : choisissez-en un dans Passé › Correspondance P&L.",
      comparaison: null,
      serie: null,
      avertissements: [],
    };
  }

  const mesure = lireMesure(source.cle, donnees, periode, aujourdhui);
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
      raison: m.raison ?? (mesure.valeur !== null && m.valeur === 0 && definition.unite !== "pct" ? "Valeur de comparaison nulle : évolution non calculable." : null),
      ecart,
      evolution,
      uniteEvolution: definition.unite === "pct" ? "pts" : "pct",
    };
    for (const a of m.avertissements) if (!avertissements.includes(a)) avertissements.push(`Comparaison : ${a.charAt(0).toLowerCase()}${a.slice(1)}`);
  }

  return {
    ...base,
    valeur: mesure.valeur,
    raison: mesure.raison,
    comparaison,
    serie: serieMensuelle(source.cle, donnees, periode, aujourdhui, definition.unite),
    avertissements,
  };
}

/** Douze mois jusqu'à la fin de la période (chaque mois pris seul) : le graphique de l'élément. */
function serieMensuelle(cle: CleLignePnl, donnees: DonneesPasse, periode: Periode, aujourdhui: string, unite: "eur" | "pct"): SerieLecture | null {
  const dernier = moisDe(periode.fin > aujourdhui ? aujourdhui : periode.fin);
  const premier = moisDe(decalerMois(`${dernier}-01`, -11));
  const mois = moisDeLaPeriode({ debut: `${premier}-01`, fin: finDeMois(dernier) });
  const points = mois.map((m) => {
    const p: Periode = { debut: `${m}-01`, fin: finDeMois(m) };
    const mesure = lireMesure(cle, donnees, p, aujourdhui);
    return { libelle: libelleMois(m), valeur: mesure.valeur };
  });
  if (points.every((p) => p.valeur === null)) return null;
  return { titre: "Douze derniers mois, mois par mois", forme: "barres", unite, points };
}

// --- BFR ---------------------------------------------------------------------------------------

function lireBfr(source: Extract<SourceElement, { type: "passe_bfr" }>, sources: SourcesDecision): LectureElement {
  const libelle = "BFR — dernière situation validée";
  const origine = "Passé › BFR";
  if (!sources.droits.bfr) return lectureIndisponible(libelle, origine, "L'onglet BFR n'est pas inclus dans votre offre.");
  if (sources.passeErreur) return lectureIndisponible(libelle, origine, sources.passeErreur);
  if (!sources.passe) return lectureIndisponible(libelle, origine, "Données du module Passé en cours de lecture.");
  const situations = [...sources.passe.donnees.situationsBfr].sort((a, b) => (a.date < b.date ? -1 : 1));
  const derniere = situations[situations.length - 1];
  const parametres = [
    { libelle: "Calcul", valeur: "Créances clients + stocks − dettes fournisseurs, HT, situation validée dans Passé › BFR" },
  ];
  if (!derniere) {
    return {
      ...lectureIndisponible(libelle, origine, "Aucune situation BFR validée : validez-en une dans Passé › BFR."),
      disponible: true,
      unite: "eur",
      mention: "HT",
      sens: "down",
      parametres,
    };
  }
  const precedente = situations[situations.length - 2] ?? null;
  let comparaison: ComparaisonLecture | null = null;
  if (source.comparaison === "precedente") {
    const { ecart, evolution } = evolutionEntre(derniere.bfr, precedente?.bfr ?? null, "eur");
    comparaison = {
      libelle: precedente ? `Situation précédente (${formatJourLong(precedente.date)})` : "Situation précédente",
      periode: precedente ? { debut: precedente.date, fin: precedente.date } : null,
      valeur: precedente ? precedente.bfr : null,
      raison: precedente ? null : "Aucune situation validée antérieure.",
      ecart,
      evolution,
      uniteEvolution: "pct",
    };
  }
  const recentes = situations.slice(-12);
  return {
    disponible: true,
    libelle,
    origine,
    mention: "HT",
    unite: "eur",
    uniteLibre: null,
    valeur: derniere.bfr,
    valeurTexte: null,
    raison: null,
    periode: { libelle: `Situation au ${formatJourLong(derniere.date)}`, debut: derniere.date, fin: derniere.date },
    provisoire: false,
    sens: "down",
    comparaison,
    serie: recentes.length > 1 ? { titre: "Situations validées", forme: "barres", unite: "eur", points: recentes.map((s) => ({ libelle: libelleMois(moisDe(s.date)), valeur: s.bfr })) } : null,
    parametres,
    avertissements: [],
  };
}

// --- Projection de trésorerie (Futur) ----------------------------------------------------------

function lireProjection(source: Extract<SourceElement, { type: "futur_projection" }>, sources: SourcesDecision): LectureElement {
  const { libelle } = PROJECTIONS[source.cle];
  const origine = "Futur › Projection de trésorerie";
  if (!sources.droits.futur) return lectureIndisponible(libelle, origine, "Le module Futur n'est pas inclus dans votre offre.");
  if (sources.futurErreur) return lectureIndisponible(libelle, origine, sources.futurErreur);
  if (sources.futur === undefined) return lectureIndisponible(libelle, origine, "Projection en cours de lecture.");
  if (sources.futur === null) return lectureIndisponible(libelle, origine, "Projection pas encore réalisée : ouvrez le module Futur pour la paramétrer.");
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
  if (!chantier) return lectureIndisponible("Indicateur de chantier", origine, "Chantier introuvable : il a été supprimé.");
  if (chantier.suivis === null) return lectureIndisponible(`Indicateur du chantier « ${chantier.titre} »`, origine, "Données du chantier en cours de lecture.");
  const suivi = chantier.suivis.find((s) => s.kpi.id === source.kpiId);
  if (!suivi) return lectureIndisponible(`Indicateur du chantier « ${chantier.titre} »`, origine, "Indicateur introuvable dans ce chantier.");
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
            uniteEvolution: unite === "pct" ? "pts" : "pct",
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

export function evaluerCritere(critere: Critere | null, reponse: ReponseCritere | null, lecture: LectureElement): ResultatCritere {
  if (!critere) return "sans_critere";
  if (critere.type === "qualitatif") return reponse === "oui" ? "satisfait" : reponse === "non" ? "non_satisfait" : "indetermine";
  if (critere.seuil === null) return "a_completer";
  const grandeur = grandeurDuCritere(critere, lecture);
  if (grandeur === null || !Number.isFinite(grandeur)) return "indetermine";
  const a = arrondir(grandeur);
  const b = arrondir(critere.seuil);
  const ok = critere.operateur === ">=" ? a >= b : critere.operateur === "<=" ? a <= b : critere.operateur === ">" ? a > b : a < b;
  return ok ? "satisfait" : "non_satisfait";
}

export const LIBELLES_RESULTAT: Record<ResultatCritere, string> = {
  satisfait: "Critère satisfait",
  non_satisfait: "Critère non satisfait",
  indetermine: "Critère non évaluable",
  a_completer: "Seuil à saisir",
  sans_critere: "Aucun critère",
};

/** Statut proposé par le résultat du critère — une proposition, jamais imposée. */
export function statutSuggere(resultat: ResultatCritere): StatutEvaluation | null {
  if (resultat === "satisfait") return "valide";
  if (resultat === "non_satisfait") return "non_valide";
  if (resultat === "indetermine") return "non_concluant";
  return null;
}

/** Unité du seuil saisi : €, % (taux ou évolution relative) ou points. */
export function uniteDuSeuil(critere: Pick<Extract<Critere, { type: "seuil" }>, "porte">, lecture: Pick<LectureElement, "unite" | "uniteLibre">): string {
  if (critere.porte === "evolution") return lecture.unite === "pct" ? "pts" : "%";
  if (lecture.unite === "eur") return "€";
  if (lecture.unite === "pct") return "%";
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
  return critere.porte === "evolution" ? `Évolution ${op} ${critere.seuil > 0 ? "+" : ""}${nombre}` : `Valeur ${op} ${nombre}`;
}

/** Un seuil peut-il porter sur cette lecture ? (Pas sur une date ni sur une saisie libre.) */
export function seuilPossible(lecture: Pick<LectureElement, "unite">): boolean {
  return lecture.unite === "eur" || lecture.unite === "pct" || lecture.unite === "libre";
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
  if (unite === "pct") return `${formatPct.format(valeur)} %`;
  return `${formatNombre(valeur)}${uniteLibre ? ` ${uniteLibre}` : ""}`;
}

/** « +12,0 % », « −3,4 pts ». */
export function formatEvolution(evolution: number, unite: "pct" | "pts"): string {
  const signe = evolution > 0 ? "+" : evolution < 0 ? "−" : "";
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
}

export const VERSION_PHOTOGRAPHIE_DECISION = 1;

/** Exactement ce que l'utilisateur avait sous les yeux en validant. Jamais recalculé. */
export interface PhotographieDecision {
  version: typeof VERSION_PHOTOGRAPHIE_DECISION;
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
      return {
        id: e.id,
        source: e.source,
        lecture,
        critere: e.critere,
        reponse: e.reponse,
        resultat: evaluerCritere(e.critere, e.reponse, lecture),
        statut: e.statut,
        commentaire: e.commentaire.trim(),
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
  if (p.version !== VERSION_PHOTOGRAPHIE_DECISION || !Array.isArray(p.elements) || !p.decision || typeof p.donneesLuesLe !== "string") return null;
  const valides = p.elements.every(
    (e) => e && typeof e.id === "string" && e.lecture && typeof e.lecture.libelle === "string" && Array.isArray(e.lecture.parametres) && estStatut(e.statut)
  );
  return valides ? (p as PhotographieDecision) : null;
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
  // Indicateurs du dossier qui existent dans le catalogue du Suivi, dans l'ordre du dossier.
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
    if (e.source.type === "passe_pnl" && e.source.cle in CATALOGUE_KPI) cle = e.source.cle as CleKpiAuto;
    if (e.source.type === "passe_bfr") cle = "bfr";
    if (!cle) continue;
    if (!indicateurs.includes(cle)) indicateurs.push(cle);
    if (e.critere?.type === "seuil" && e.critere.porte === "valeur" && e.critere.seuil !== null && !seuils[cle]) seuils[cle] = { operateur: e.critere.operateur, seuil: e.critere.seuil };
  }
  return { titre: dossier.decision.retenue.trim(), changement: dossier.decision.changement.trim(), indicateurs, seuils, validee };
}

// --- Fenêtre de données Passé à charger ------------------------------------------------------------

/** Plus ancienne date que les éléments P&L ont besoin de lire (période, comparaison, 12 mois). */
export function debutFenetrePasse(elements: ElementDossier[], exercice: ConfigExercice, aujourdhui: string): string | null {
  let debut: string | null = null;
  const garder = (d: string) => {
    if (debut === null || d < debut) debut = d;
  };
  for (const e of elements) {
    if (e.source.type !== "passe_pnl") continue;
    const periode = periodeDeSource(e.source, exercice);
    garder(periode.debut);
    const comparee = periodeDeComparaison(e.source.typePeriode, periode, e.source.comparaison, exercice);
    if (comparee) garder(comparee.debut);
    const dernier = moisDe(periode.fin > aujourdhui ? aujourdhui : periode.fin);
    garder(`${moisDe(decalerMois(`${dernier}-01`, -11))}-01`);
  }
  return debut;
}
