import { ajouterJours, estDateValide, parseDateISO, toISODate } from "./dates";
import {
  ApportsScenarios,
  Anomalie,
  calculerModele,
  detteRestante,
  FluxStrategique,
  ModeleStrategique,
  modeleRenseigne,
  niveauBfrResultat,
  ResultatModele,
  Serie,
  StatutScenario,
} from "./strategieMoteur";

// Consolidation tactique / stratégique. SEUL endroit qui décide quels flux comptent, et d'où ils
// viennent : la courbe et les KPIs stratégiques, la fiche scénario et le cockpit tactique (90 / 180
// jours) passent tous par fluxModelesRetenus() et donc par sourceRetenue().

/** Frontière canonique : jusqu'à J+180 inclus, fenêtre tactique ; au-delà, fenêtre stratégique. */
export const FRONTIERE_TACTIQUE_JOURS = 180;

export function dateFrontiere(dateDepart: string): string {
  return toISODate(ajouterJours(parseDateISO(dateDepart), FRONTIERE_TACTIQUE_JOURS));
}

export type Fenetre = "tactique" | "strategique";

export function fenetreDe(date: string, dateDepart: string): Fenetre {
  return date <= dateFrontiere(dateDepart) ? "tactique" : "strategique";
}

export type Composante =
  | { type: "activite" }
  | { type: "scenario"; actif: boolean; statut: StatutScenario };

/** D'où vient la vérité pour une composante dans une fenêtre. */
export type SourceRetenue = "tactique" | "modele" | "aucune";

/**
 * MATRICE CANONIQUE (règle produit) :
 *
 *                                   J0 → J+180     > J+180
 *   Activité actuelle               TACTIQUE       MODÈLE
 *   Scénario actif PLANIFIÉ         MODÈLE         MODÈLE
 *   Scénario actif EN EXÉCUTION     TACTIQUE       MODÈLE
 *   Scénario inactif                aucune         aucune
 *
 * « TACTIQUE » : les données de Futur font foi, les flux du modèle sont neutralisés. Les données
 * de Futur ne sont comptées qu'une fois, dans la fenêtre tactique, quel que soit le nombre de
 * composantes qui s'y réfèrent.
 *
 * Effets induits (décision d'Enis, 2026-12-07) : un scénario PLANIFIÉ n'est pas dans Futur, ni son
 * CA ni les charges et le BFR qu'il induit sur l'Activité actuelle (lignes calculées sur le CA).
 * Dans la fenêtre tactique, l'Activité actuelle contribue donc pour ces seuls effets induits :
 * (Activité consolidée avec les scénarios planifiés) − (Activité de référence). Ceux d'un scénario
 * EN EXÉCUTION sont déjà dans Futur et restent neutralisés.
 */
export function sourceRetenue(composante: Composante, fenetre: Fenetre): SourceRetenue {
  if (composante.type === "activite") return fenetre === "tactique" ? "tactique" : "modele";
  if (!composante.actif) return "aucune";
  if (composante.statut === "planifie") return "modele";
  return fenetre === "tactique" ? "tactique" : "modele";
}

function composanteDe(modele: ModeleStrategique): Composante {
  return modele.type === "activite" ? { type: "activite" } : { type: "scenario", actif: modele.actif, statut: modele.statut };
}

export interface OptionsRetenue {
  // Fiche scénario : ce modèle est ignoré (projection « sans ce scénario »)…
  exclureModeleId?: string;
  // …ou compté sur son modèle complet, comme un scénario actif planifié (projection « avec ») : la
  // fiche analyse le modèle stratégique du scénario, jamais une réconciliation avec Futur.
  modeleCompletId?: string;
}

function contribue(modele: ModeleStrategique, options: OptionsRetenue): boolean {
  if (modele.id === options.exclureModeleId) return false;
  return modele.type === "activite" || modele.actif || modele.id === options.modeleCompletId;
}

export interface ResultatEntreprise {
  activite: ResultatModele | null; // consolidée (variations de CA des scénarios actifs intégrées)
  activiteReference: ResultatModele | null; // sans aucun scénario
  scenarios: Map<string, ResultatModele>; // scénarios contributeurs
  // Effets induits sur l'Activité actuelle par les seuls scénarios planifiés (flux de la consolidée
  // « planifiés » moins ceux de la référence) : ce que l'Activité actuelle apporte en fenêtre tactique.
  induitsPlanifies: FluxStrategique[];
  anomalies: Anomalie[];
}

/**
 * Calcul économique de l'entreprise, dans l'ordre :
 *  1. Activité actuelle de RÉFÉRENCE (aucun scénario) ;
 *  2. chaque scénario contributeur, sur sa propre base et sur la référence — jamais sur un total qui
 *     contient déjà sa propre variation, d'où l'indépendance des scénarios entre eux et vis-à-vis de
 *     l'ordre d'activation ;
 *  3. Activité actuelle CONSOLIDÉE : CA de référence + variations de CA des scénarios ; les dépenses
 *     et le BFR calculés sur le CA total suivent toujours, ceux calculés sur une sélection de lignes
 *     seulement si l'option est cochée (et seulement pour les variations attribuables à ces lignes).
 * Contributeurs : Activité actuelle et scénarios actifs, moins `exclureModeleId`, plus `modeleCompletId`.
 */
export function calculerEntreprise(modeles: ModeleStrategique[], fin: string, options: OptionsRetenue = {}): ResultatEntreprise {
  const borne = parseDateISO(fin);
  const activite = modeles.find((m) => m.type === "activite") ?? null;
  const reference = activite ? calculerModele(activite, { fin: borne }) : null;
  const scenarios = new Map<string, ResultatModele>();
  const apports: ApportsScenarios = { parLigne: new Map(), horsLigne: [] };
  const apportsPlanifies: ApportsScenarios = { parLigne: new Map(), horsLigne: [] };
  let tousPlanifies = true;
  for (const modele of modeles) {
    if (modele.type !== "scenario" || !contribue(modele, options)) continue;
    const resultat = calculerModele(modele, { fin: borne, reference });
    scenarios.set(modele.id, resultat);
    const composante = composanteRetenue(modele, options);
    const planifie = composante.type === "scenario" && composante.statut === "planifie";
    tousPlanifies &&= planifie;
    for (const cible of planifie ? [apports, apportsPlanifies] : [apports]) {
      for (const [id, serie] of resultat.attributions) cible.parLigne.set(id, [...(cible.parLigne.get(id) ?? []), serie]);
      if (resultat.horsLigne.points.length > 0) cible.horsLigne.push(resultat.horsLigne);
    }
  }
  const consolidee = activite ? calculerModele(activite, { fin: borne, reference, apports }) : null;
  const aucunPlanifie = apportsPlanifies.parLigne.size === 0 && apportsPlanifies.horsLigne.length === 0;
  const consolideePlanifies = !activite || aucunPlanifie ? null : tousPlanifies ? consolidee : calculerModele(activite, { fin: borne, reference, apports: apportsPlanifies });
  return {
    activite: consolidee,
    activiteReference: reference,
    scenarios,
    induitsPlanifies: reference && consolideePlanifies ? ecartFlux(consolideePlanifies.flux, reference.flux) : [],
    anomalies: [...(consolidee?.anomalies ?? []), ...[...scenarios.values()].flatMap((r) => r.anomalies)],
  };
}

/** Flux de `avec` moins flux de `sans`, par origine, nature et date (écarts nuls omis). */
function ecartFlux(avec: FluxStrategique[], sans: FluxStrategique[]): FluxStrategique[] {
  const ecarts = new Map<string, FluxStrategique>();
  const cumuler = (flux: FluxStrategique[], signe: number) => {
    for (const f of flux) {
      const cle = `${f.origineId}|${f.nature}|${f.date}`;
      const courant = ecarts.get(cle);
      if (courant) courant.montant += signe * f.montant;
      else ecarts.set(cle, { ...f, montant: signe * f.montant });
    }
  };
  cumuler(avec, 1);
  cumuler(sans, -1);
  return [...ecarts.values()].map((f) => ({ ...f, montant: arrondir(f.montant) })).filter((f) => f.montant !== 0);
}

function resultatsContributeurs(entreprise: ResultatEntreprise): ResultatModele[] {
  return [...(entreprise.activite ? [entreprise.activite] : []), ...entreprise.scenarios.values()];
}

/** Flux de modèles retenus par la matrice entre dateDepart et fin (incluses). */
export function fluxModelesRetenus(modeles: ModeleStrategique[], dateDepart: string, fin: string, options: OptionsRetenue = {}, entreprise?: ResultatEntreprise): FluxStrategique[] {
  const calcul = entreprise ?? calculerEntreprise(modeles, fin, options);
  const retenus: FluxStrategique[] = [];
  for (const resultat of resultatsContributeurs(calcul)) {
    const composante = composanteRetenue(resultat.modele, options);
    for (const flux of resultat.flux) {
      if (flux.date < dateDepart || flux.date > fin) continue;
      if (sourceRetenue(composante, fenetreDe(flux.date, dateDepart)) === "modele") retenus.push(flux);
    }
  }
  // Fenêtre tactique : l'Activité actuelle est dans Futur, pas les effets qu'y induisent les
  // scénarios planifiés (voir la matrice).
  for (const flux of calcul.induitsPlanifies) {
    if (flux.date < dateDepart || flux.date > fin) continue;
    if (fenetreDe(flux.date, dateDepart) === "tactique") retenus.push(flux);
  }
  return retenus;
}

/** Composante d'un modèle pour la matrice : le scénario analysé en modèle complet compte comme planifié. */
function composanteRetenue(modele: ModeleStrategique, options: OptionsRetenue): Composante {
  return modele.id === options.modeleCompletId ? { type: "scenario", actif: true, statut: "planifie" } : composanteDe(modele);
}

/**
 * Flux de scénarios ajoutés au cockpit tactique (90 / 180 jours) : la même matrice, sur la fenêtre
 * du cockpit. L'Activité actuelle et les scénarios En exécution y sont « tactique » (donc absents :
 * Futur fait foi) ; seuls les scénarios actifs Planifiés y contribuent, avec les effets qu'ils
 * induisent sur l'Activité actuelle (charges et BFR calculés sur le CA).
 */
export function fluxScenariosCockpit(modeles: ModeleStrategique[], dateDepart: string, horizonJours: number): FluxStrategique[] {
  if (!estDateValide(dateDepart)) return [];
  const jours = Math.min(horizonJours, FRONTIERE_TACTIQUE_JOURS);
  return fluxModelesRetenus(modeles, dateDepart, toISODate(ajouterJours(parseDateISO(dateDepart), jours)));
}

export const HORIZONS_STRATEGIQUES = [12, 36, 60] as const;
export type HorizonStrategique = (typeof HORIZONS_STRATEGIQUES)[number];

/** Flux tactique minimal (FluxProjete de lib/cash-engine.ts convient). */
export interface FluxDate {
  date: string;
  montant: number;
}

export interface MoisStrategique {
  cle: string; // "2027-03"
  fin: string; // dernier jour du mois (ou fin d'horizon)
  tactique: number; // flux de Futur (fenêtre tactique)
  modeles: number; // flux des modèles retenus
  soldeFin: number;
}

export interface KpisStrategiques {
  tresorerieMin: number;
  moisPointBas: string;
  besoinFinancementMax: number; // ≥ 0
  tresorerieFin: number;
  caAnnuelFinal: number; // entrées des modèles sur les 12 derniers mois de l'horizon
  bfrFinal: number;
  detteRestante: number;
}

export interface ProjectionStrategique {
  mois: MoisStrategique[];
  kpis: KpisStrategiques;
  frontiere: string;
  // Activité actuelle absente ou vide : au-delà de J+180, l'entreprise n'est représentée que par
  // ses scénarios — à signaler, jamais à masquer.
  activiteRenseignee: boolean;
  anomalies: Anomalie[];
  entreprise: ResultatEntreprise;
}

export interface ParametresProjectionStrategique {
  soldeInitial: number;
  dateDepart: string;
  horizonMois: number;
  // Flux de Futur sur la fenêtre tactique (listerFluxProjetes, horizon FRONTIERE_TACTIQUE_JOURS).
  // Au-delà de la frontière, ignorés.
  fluxTactiques: FluxDate[];
  modeles: ModeleStrategique[];
  options?: OptionsRetenue;
}

function cleMois(date: string): string {
  return date.slice(0, 7);
}

function finDeMois(annee: number, mois: number): string {
  return toISODate(new Date(annee, mois + 1, 0));
}

/** Mois de l'horizon : exactement `horizonMois` mois, du mois de dateDepart inclus. */
export function moisHorizon(dateDepart: string, horizonMois: number): { cle: string; fin: string }[] {
  const depart = parseDateISO(dateDepart);
  const mois: { cle: string; fin: string }[] = [];
  for (let i = 0; i < horizonMois; i++) {
    const d = new Date(depart.getFullYear(), depart.getMonth() + i, 1);
    mois.push({ cle: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, fin: finDeMois(d.getFullYear(), d.getMonth()) });
  }
  return mois;
}

function arrondir(montant: number): number {
  return Math.round(montant * 100) / 100;
}

export function projectionStrategique(params: ParametresProjectionStrategique): ProjectionStrategique {
  const { soldeInitial, dateDepart, horizonMois, fluxTactiques, modeles, options = {} } = params;
  const frontiere = dateFrontiere(dateDepart);
  const grille = moisHorizon(dateDepart, horizonMois);
  const fin = grille[grille.length - 1].fin;

  const tactiqueParMois = new Map<string, number>();
  for (const flux of fluxTactiques) {
    if (flux.date < dateDepart || flux.date > frontiere || flux.date > fin) continue;
    tactiqueParMois.set(cleMois(flux.date), (tactiqueParMois.get(cleMois(flux.date)) ?? 0) + flux.montant);
  }
  const entreprise = calculerEntreprise(modeles, fin, options);
  const modelesParMois = new Map<string, number>();
  for (const flux of fluxModelesRetenus(modeles, dateDepart, fin, options, entreprise)) {
    modelesParMois.set(cleMois(flux.date), (modelesParMois.get(cleMois(flux.date)) ?? 0) + flux.montant);
  }

  let solde = soldeInitial;
  const mois: MoisStrategique[] = grille.map(({ cle, fin: finMois }) => {
    const tactique = arrondir(tactiqueParMois.get(cle) ?? 0);
    const flux = arrondir(modelesParMois.get(cle) ?? 0);
    solde = arrondir(solde + tactique + flux);
    return { cle, fin: finMois, tactique, modeles: flux, soldeFin: solde };
  });

  let pointBas = mois[0];
  for (const m of mois) if (m.soldeFin < pointBas.soldeFin) pointBas = m;

  // Indicateurs économiques (CA consolidé, BFR, dette) : lus sur les modèles contributeurs, quelle
  // que soit la source de trésorerie retenue dans la fenêtre tactique. CA = lignes de chiffre
  // d'affaires seulement (ni financements, ni autres entrées).
  const contributeurs = resultatsContributeurs(entreprise);
  const debutDerniereAnnee = grille[Math.max(0, grille.length - 12)].cle + "-01";
  let caAnnuelFinal = 0;
  for (const resultat of contributeurs) {
    for (const flux of resultat.flux) {
      if (flux.ca && flux.date >= debutDerniereAnnee && flux.date <= fin) caAnnuelFinal += flux.montant;
    }
  }

  return {
    mois,
    frontiere,
    activiteRenseignee: modeleRenseigne(modeles.find((m) => m.type === "activite")),
    anomalies: entreprise.anomalies,
    entreprise,
    kpis: {
      tresorerieMin: pointBas.soldeFin,
      moisPointBas: pointBas.cle,
      besoinFinancementMax: Math.max(0, -pointBas.soldeFin),
      tresorerieFin: mois[mois.length - 1].soldeFin,
      caAnnuelFinal: arrondir(caAnnuelFinal),
      bfrFinal: arrondir(contributeurs.reduce((acc, r) => acc + niveauBfrResultat(r, fin), 0)),
      detteRestante: arrondir(contributeurs.reduce((acc, r) => acc + detteRestante(r.modele, fin), 0)),
    },
  };
}

export interface AnalyseScenario {
  sans: ProjectionStrategique; // entreprise + autres scénarios actifs, scénario courant exclu
  avec: ProjectionStrategique; // la même + scénario courant (modèle complet)
  impactParMois: { cle: string; impact: number }[]; // avec − sans, cumulé (écart de solde)
  kpis: {
    impactPointBas: number;
    besoinCashMax: number; // ≤ 0 : creux de l'impact cumulé
    moisBesoinMax: string | null;
    cashCumule: number; // impact cumulé en fin d'horizon
    detteRestante: number;
    moisRetour: string | null; // premier mois après le creux où l'impact cumulé redevient ≥ 0
  };
  impactEconomique: ImpactEconomique;
}

export type RubriqueImpact =
  | "caAdditionnel"
  | "autresEntrees"
  | "entreesExistantes"
  | "chargesExistantes"
  | "chargesSpecifiques"
  | "bfr"
  | "financement";

/**
 * Décomposition de l'impact du scénario (avec − sans), par année, en trésorerie (+ encaissement,
 * − décaissement), sur les flux retenus par la matrice : la somme des rubriques est l'impact cumulé
 * de la courbe. Le scénario y est compté en modèle complet (comme planifié) : ses effets indirects
 * (charges et BFR de l'Activité actuelle) comptent dès son démarrage, comme son CA.
 */
export interface ImpactEconomique {
  annees: string[];
  rubriques: Record<RubriqueImpact, Record<string, number>>;
  totaux: Record<string, number>;
}

const RUBRIQUES: RubriqueImpact[] = ["caAdditionnel", "autresEntrees", "entreesExistantes", "chargesExistantes", "chargesSpecifiques", "bfr", "financement"];

function rubriqueDe(flux: FluxStrategique, scenarioId: string): RubriqueImpact | null {
  const duScenario = flux.modeleId === scenarioId;
  if (flux.nature === "bfr") return "bfr";
  if (flux.nature === "emprunt_versement" || flux.nature === "emprunt_capital" || flux.nature === "emprunt_interets") return duScenario ? "financement" : null;
  if (flux.nature === "entree") return duScenario ? (flux.ca ? "caAdditionnel" : "autresEntrees") : "entreesExistantes";
  return duScenario ? "chargesSpecifiques" : "chargesExistantes";
}

function impactEconomique(avec: ProjectionStrategique, sans: ProjectionStrategique, params: Omit<ParametresProjectionStrategique, "options">, scenarioId: string): ImpactEconomique {
  const fin = avec.mois[avec.mois.length - 1].fin;
  const annees = [...new Set(avec.mois.map((m) => m.cle.slice(0, 4)))];
  const rubriques = Object.fromEntries(RUBRIQUES.map((r) => [r, Object.fromEntries(annees.map((a) => [a, 0]))])) as Record<RubriqueImpact, Record<string, number>>;
  const cumuler = (flux: FluxStrategique[], signe: number) => {
    for (const f of flux) {
      const rubrique = rubriqueDe(f, scenarioId);
      const annee = f.date.slice(0, 4);
      if (!rubrique || !(annee in rubriques[rubrique])) continue;
      rubriques[rubrique][annee] += signe * f.montant;
    }
  };
  cumuler(fluxModelesRetenus(params.modeles, params.dateDepart, fin, { modeleCompletId: scenarioId }, avec.entreprise), 1);
  cumuler(fluxModelesRetenus(params.modeles, params.dateDepart, fin, { exclureModeleId: scenarioId }, sans.entreprise), -1);
  const totaux: Record<string, number> = {};
  for (const annee of annees) {
    for (const r of RUBRIQUES) rubriques[r][annee] = arrondir(rubriques[r][annee]);
    totaux[annee] = arrondir(RUBRIQUES.reduce((acc, r) => acc + rubriques[r][annee], 0));
  }
  return { annees, rubriques, totaux };
}

/** Analyse marginale d'un scénario : AVEC − SANS, où SANS garde les autres scénarios actifs. */
export function analyserScenario(params: Omit<ParametresProjectionStrategique, "options">, scenarioId: string): AnalyseScenario {
  const sans = projectionStrategique({ ...params, options: { exclureModeleId: scenarioId } });
  const avec = projectionStrategique({ ...params, options: { modeleCompletId: scenarioId } });
  const impactParMois = avec.mois.map((m, i) => ({ cle: m.cle, impact: arrondir(m.soldeFin - sans.mois[i].soldeFin) }));

  let creux = 0;
  let moisBesoinMax: string | null = null;
  let indexCreux = -1;
  impactParMois.forEach((m, i) => {
    if (m.impact < creux) {
      creux = m.impact;
      moisBesoinMax = m.cle;
      indexCreux = i;
    }
  });
  const retour = indexCreux >= 0 ? impactParMois.slice(indexCreux + 1).find((m) => m.impact >= 0) : undefined;
  const scenario = params.modeles.find((m) => m.id === scenarioId);
  const fin = avec.mois[avec.mois.length - 1].fin;

  return {
    sans,
    avec,
    impactParMois,
    kpis: {
      impactPointBas: arrondir(avec.kpis.tresorerieMin - sans.kpis.tresorerieMin),
      besoinCashMax: creux,
      moisBesoinMax,
      cashCumule: impactParMois[impactParMois.length - 1]?.impact ?? 0,
      detteRestante: scenario ? detteRestante(scenario, fin) : 0,
      moisRetour: retour?.cle ?? null,
    },
    impactEconomique: impactEconomique(avec, sans, params, scenarioId),
  };
}
