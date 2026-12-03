import { ajouterJours, estDateValide, parseDateISO, toISODate } from "./dates";
import { detteRestante, fluxDuModele, FluxStrategique, ModeleStrategique, modeleRenseigne, niveauBfr, StatutScenario } from "./strategieMoteur";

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

/** Flux de modèles retenus par la matrice entre dateDepart et fin (incluses). */
export function fluxModelesRetenus(modeles: ModeleStrategique[], dateDepart: string, fin: string, options: OptionsRetenue = {}): FluxStrategique[] {
  const borne = parseDateISO(fin);
  const retenus: FluxStrategique[] = [];
  for (const modele of modeles) {
    if (modele.id === options.exclureModeleId) continue;
    const composante: Composante = modele.id === options.modeleCompletId ? { type: "scenario", actif: true, statut: "planifie" } : composanteDe(modele);
    for (const flux of fluxDuModele(modele, borne)) {
      if (flux.date < dateDepart || flux.date > fin) continue;
      if (sourceRetenue(composante, fenetreDe(flux.date, dateDepart)) === "modele") retenus.push(flux);
    }
  }
  return retenus;
}

/**
 * Flux de scénarios ajoutés au cockpit tactique (90 / 180 jours) : la même matrice, sur la fenêtre
 * du cockpit. L'Activité actuelle et les scénarios En exécution y sont « tactique » (donc absents :
 * Futur fait foi) ; seuls les scénarios actifs Planifiés y contribuent.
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

function modelesContributeurs(modeles: ModeleStrategique[], options: OptionsRetenue): ModeleStrategique[] {
  return modeles.filter((m) => m.id !== options.exclureModeleId && (m.type === "activite" || m.actif || m.id === options.modeleCompletId));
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
  const modelesParMois = new Map<string, number>();
  for (const flux of fluxModelesRetenus(modeles, dateDepart, fin, options)) {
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

  // Indicateurs économiques (CA, BFR, dette) : lus sur les modèles contributeurs, quelle que soit la
  // source de trésorerie retenue dans la fenêtre tactique.
  const contributeurs = modelesContributeurs(modeles, options);
  const debutDerniereAnnee = grille[Math.max(0, grille.length - 12)].cle + "-01";
  let caAnnuelFinal = 0;
  for (const modele of contributeurs) {
    for (const flux of fluxDuModele(modele, parseDateISO(fin))) {
      if (flux.nature === "entree" && flux.date >= debutDerniereAnnee && flux.date <= fin) caAnnuelFinal += flux.montant;
    }
  }

  return {
    mois,
    frontiere,
    activiteRenseignee: modeleRenseigne(modeles.find((m) => m.type === "activite")),
    kpis: {
      tresorerieMin: pointBas.soldeFin,
      moisPointBas: pointBas.cle,
      besoinFinancementMax: Math.max(0, -pointBas.soldeFin),
      tresorerieFin: mois[mois.length - 1].soldeFin,
      caAnnuelFinal: arrondir(caAnnuelFinal),
      bfrFinal: arrondir(contributeurs.reduce((acc, m) => acc + niveauBfr(m, fin), 0)),
      detteRestante: arrondir(contributeurs.reduce((acc, m) => acc + detteRestante(m, fin), 0)),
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
  };
}
