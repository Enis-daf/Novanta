import { ajouterJours, estDateValide, parseDateISO, toISODate } from "./dates";
import {
  ApportsScenarios,
  Anomalie,
  calculerModele,
  combinerSeries,
  detteRestante,
  estLigneCa,
  FluxStrategique,
  LigneStrategique,
  ModeleStrategique,
  modeleRenseigne,
  moisEffet,
  niveauBfrResultat,
  PalierBfr,
  ReferencesExternes,
  ResultatModele,
  scenariosRequis,
  Serie,
  serieVide,
} from "./strategieMoteur";

// Consolidation tactique / Long terme. SEUL endroit qui décide quels flux comptent, et d'où ils
// viennent : la courbe et les KPIs du Long terme et la fiche scénario passent tous par
// fluxModelesRetenus() et donc par sourceRetenue(). Le cockpit tactique (90 / 180 jours) n'en reçoit
// rien : jusqu'à J+180, Futur représente toute la trésorerie prospective.

/** Frontière canonique : jusqu'à J+180 inclus, fenêtre tactique ; au-delà, fenêtre stratégique. */
export const FRONTIERE_TACTIQUE_JOURS = 180;

export function dateFrontiere(dateDepart: string): string {
  return toISODate(ajouterJours(parseDateISO(dateDepart), FRONTIERE_TACTIQUE_JOURS));
}

export type Fenetre = "tactique" | "strategique";

export function fenetreDe(date: string, dateDepart: string): Fenetre {
  return date <= dateFrontiere(dateDepart) ? "tactique" : "strategique";
}

export type Composante = { type: "activite" } | { type: "scenario"; actif: boolean };

/** D'où vient la vérité pour une composante dans une fenêtre. */
export type SourceRetenue = "tactique" | "modele" | "aucune";

/**
 * MATRICE CANONIQUE (règle produit, itération 3) :
 *
 *                                   J0 → J+180     > J+180
 *   Activité actuelle               TACTIQUE       MODÈLE
 *   Scénario actif                  TACTIQUE       MODÈLE
 *   Scénario inactif                aucune         aucune
 *
 * « TACTIQUE » : les données de Futur font foi et représentent toute la trésorerie prospective ;
 * aucune hypothèse du Long terme n'y est ajoutée (les flux opérationnels des projets se saisissent
 * dans Futur). Au-delà de J+180, l'Activité actuelle et les scénarios actifs prennent le relais, à
 * partir de la trésorerie finale du tactique. La distinction Planifié / En exécution n'existe plus :
 * tous les scénarios suivent cette règle (le statut enregistré est conservé, sans effet).
 */
export function sourceRetenue(composante: Composante, fenetre: Fenetre): SourceRetenue {
  if (composante.type === "scenario" && !composante.actif) return "aucune";
  return fenetre === "tactique" ? "tactique" : "modele";
}

function composanteDe(modele: ModeleStrategique): Composante {
  return modele.type === "activite" ? { type: "activite" } : { type: "scenario", actif: modele.actif };
}

export interface OptionsRetenue {
  // Fiche scénario : ce modèle est ignoré (projection « sans ce scénario »)…
  exclureModeleId?: string;
  // …ou compté comme un scénario actif, même s'il ne l'est pas (projection « avec ») : même règle
  // que la page principale (rien avant J+180).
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
  // Références entre périmètres : toutes les lignes de la société (actives ou non) ; contributions
  // des scénarios ajoutées au fil du calcul. Référence = aucune contribution de scénario.
  const externes: ReferencesExternes = { lignes: new Map(), series: new Map(), enAttente: new Set() };
  for (const m of modeles) for (const l of m.lignes) externes.lignes.set(l.id, { ligne: l, modeleId: m.id });
  const reference = activite ? calculerModele(activite, { fin: borne, externes: { ...externes, enAttente: undefined } }) : null;
  const scenarios = new Map<string, ResultatModele>();
  const apports: ApportsScenarios = { parLigne: new Map(), horsLigne: [] };
  // Un scénario qui s'appuie sur la ligne d'un autre est calculé après lui. L'ordre ne dépend que des
  // références, jamais de l'ordre d'activation. Cycle (refusé à l'enregistrement) : anomalie.
  const contributeurs = modeles.filter((m) => m.type === "scenario" && contribue(m, options));
  const restants = new Set(contributeurs.map((m) => m.id));
  const ordre: ModeleStrategique[] = [];
  while (restants.size > 0) {
    const pret = contributeurs.find((m) => restants.has(m.id) && [...scenariosRequis(m, modeles)].every((id) => !restants.has(id)));
    const suivant = pret ?? contributeurs.find((m) => restants.has(m.id))!;
    ordre.push(suivant);
    restants.delete(suivant.id);
  }
  for (const m of ordre) externes.enAttente!.add(m.id);
  for (const modele of ordre) {
    externes.enAttente!.delete(modele.id);
    const resultat = calculerModele(modele, { fin: borne, reference, externes });
    for (const [id, serie] of resultat.propres) externes.series.set(id, serie);
    scenarios.set(modele.id, resultat);
    for (const [id, serie] of resultat.attributions) apports.parLigne.set(id, [...(apports.parLigne.get(id) ?? []), serie]);
    if (resultat.horsLigne.points.length > 0) apports.horsLigne.push(resultat.horsLigne);
  }
  const paliersBfr = activite?.bfr ? paliersBfrDates(activite, ordre, scenarios, borne, reference, externes) : undefined;
  const consolidee = activite ? calculerModele(activite, { fin: borne, reference, apports, externes, paliersBfr }) : null;
  return {
    activite: consolidee,
    activiteReference: reference,
    scenarios,
    anomalies: [...(consolidee?.anomalies ?? []), ...[...scenarios.values()].flatMap((r) => r.anomalies)],
  };
}

/**
 * BFR de l'Activité actuelle avec des scénarios datés : base du BFR sous les seuls effets déjà en
 * vigueur, à chaque mois de prise d'effet (voir lib/strategieMoteur.ts::variationsBfr). Même moteur,
 * mêmes séries de scénario : seules les contributions dont la prise d'effet n'est pas encore atteinte
 * sont retirées. undefined : aucune date — calcul inchangé.
 */
function paliersBfrDates(
  activite: ModeleStrategique,
  ordre: ModeleStrategique[],
  scenarios: Map<string, ResultatModele>,
  borne: Date,
  reference: ResultatModele | null,
  externes: ReferencesExternes
): PalierBfr[] | undefined {
  const dates = new Set<string>();
  for (const m of ordre) for (const l of m.lignes) {
    const mois = moisEffet(m, l);
    if (mois) dates.add(mois);
  }
  if (dates.size === 0) return undefined;
  const enVigueur = (m: ModeleStrategique, l: LigneStrategique, jusqua: string) => {
    const mois = moisEffet(m, l);
    return mois === null || (jusqua !== "" && mois <= jusqua);
  };
  const apportsJusqua = (jusqua: string): ApportsScenarios => {
    const apports: ApportsScenarios = { parLigne: new Map(), horsLigne: [] };
    for (const m of ordre) {
      const r = scenarios.get(m.id)!;
      for (const l of m.lignes) {
        if (!enVigueur(m, l, jusqua)) continue;
        for (const [id, serie] of r.attributionsParLigne.get(l.id) ?? []) apports.parLigne.set(id, [...(apports.parLigne.get(id) ?? []), serie]);
        if (!estLigneCa(l)) continue;
        const propre = r.propres.get(l.id) ?? serieVide();
        const attribue = r.attribuees.get(l.id);
        const hors = attribue ? combinerSeries([{ serie: propre, coef: 1 }, { serie: attribue, coef: -1 }]) : propre;
        if (hors.points.length > 0) apports.horsLigne.push(hors);
      }
    }
    return apports;
  };
  return ["", ...[...dates].sort()].map((mois) => ({
    mois,
    base: calculerModele(activite, { fin: borne, reference, apports: apportsJusqua(mois), externes }).bfr?.base ?? serieVide(),
  }));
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
  return retenus;
}

/** Composante d'un modèle pour la matrice : le scénario analysé dans sa fiche compte comme actif. */
function composanteRetenue(modele: ModeleStrategique, options: OptionsRetenue): Composante {
  return modele.id === options.modeleCompletId ? { type: "scenario", actif: true } : composanteDe(modele);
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
 * de la courbe. Même règle que la page principale : rien avant J+180 (Futur fait foi) ; au-delà, les
 * effets directs et indirects (charges et BFR de l'Activité actuelle) du scénario.
 */
export interface ImpactEconomique {
  annees: string[];
  rubriques: Record<RubriqueImpact, Record<string, number>>;
  totaux: Record<string, number>;
}

const RUBRIQUES: RubriqueImpact[] = ["caAdditionnel", "autresEntrees", "entreesExistantes", "chargesExistantes", "chargesSpecifiques", "bfr", "financement"];

function rubriqueDe(flux: FluxStrategique, scenarioId: string, modifiantes: Set<string>): RubriqueImpact | null {
  const duScenario = flux.modeleId === scenarioId;
  if (flux.nature === "bfr") return "bfr";
  if (flux.nature === "emprunt_versement" || flux.nature === "emprunt_capital" || flux.nature === "emprunt_interets") return duScenario ? "financement" : null;
  if (flux.nature === "entree") return duScenario ? (flux.ca ? "caAdditionnel" : "autresEntrees") : "entreesExistantes";
  // Une sortie du scénario qui MODIFIE une dépense de l'Activité actuelle : impact sur une charge existante.
  return duScenario && !modifiantes.has(flux.origineId) ? "chargesSpecifiques" : "chargesExistantes";
}

function impactEconomique(avec: ProjectionStrategique, sans: ProjectionStrategique, params: Omit<ParametresProjectionStrategique, "options">, scenarioId: string): ImpactEconomique {
  const fin = avec.mois[avec.mois.length - 1].fin;
  const annees = [...new Set(avec.mois.map((m) => m.cle.slice(0, 4)))];
  const rubriques = Object.fromEntries(RUBRIQUES.map((r) => [r, Object.fromEntries(annees.map((a) => [a, 0]))])) as Record<RubriqueImpact, Record<string, number>>;
  const scenario = params.modeles.find((m) => m.id === scenarioId);
  const modifiantes = new Set((scenario?.lignes ?? []).filter((l) => l.direction === "sortie" && l.cible && l.cible !== "aucune").map((l) => l.id));
  const cumuler = (flux: FluxStrategique[], signe: number) => {
    for (const f of flux) {
      const rubrique = rubriqueDe(f, scenarioId, modifiantes);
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
