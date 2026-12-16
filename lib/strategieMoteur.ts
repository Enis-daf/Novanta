import type { CleOrigine, OrigineFutur } from "./strategieImportFutur";
import { ajouterMois, estDateValide, genererOccurrencesRecurrentes, parseDateISO, toISODate } from "./dates";
import { montantMoisSaisonnalise, repartitionUniforme } from "./saisonnalite";
import type { GroupeEtage } from "./futurPnl";

// Moteur stratégique (offre Pilotage) : transforme les HYPOTHÈSES d'un modèle (Activité actuelle ou
// scénario) en séries économiques puis en flux de trésorerie datés. Aucune règle de fenêtre ici
// (frontière J+180, statuts) : voir lib/strategieConsolidation.ts, seul endroit qui décide quels
// flux comptent.
//
// Une SÉRIE est la forme commune de toute ligne : montants annuels « théoriques » par année civile
// et points datés (une occurrence mensuelle, ou une date ponctuelle). Toutes les briques passent par
// elle — c'est le socle commun des lignes calculées, du BFR et des scénarios :
//  - ligne annuelle : montants saisis, ou un montant de référence + croissance en % (composée ou sur
//    base fixe) ; répartie par mois (uniforme, personnalisée, ou identique à une autre ligne) ; une
//    occurrence par mois ancrée sur le jour de la date de début (même convention que les Rentrées
//    régulières) ;
//  - ligne calculée : coefficient × une SÉLECTION de sources (une ligne, plusieurs lignes, ou le CA
//    total). Deux paramètres indépendants : la RÉPARTITION (variable : suit les mois de sa base ;
//    lissée : montant annuel à parts égales sur les mois où la base existe) et le DÉBUT de l'impact
//    (immédiat : année N sur la base N ; année suivante : année N sur la base N−1), plus, en année
//    suivante, le récurrent cumulé (Récurrent(N) = Récurrent(N−1) + Base(N−1) × coefficient) ;
//  - ligne ponctuelle : un montant à une date ;
//  - BFR en % d'une sélection : seule la VARIATION du BFR touche la trésorerie ;
//  - emprunt à taux fixe : versement, différé (intérêts seuls), échéances constantes.
//
// Les dépendances entre lignes forment un graphe sans cycle : un cycle (A dépend de B qui dépend de
// A, ou une ligne de CA calculée sur le CA total) est une anomalie, jamais une approximation.
//
// Signes : le montant économique d'une ligne est signé tel que saisi. Trésorerie = + montant pour
// une entrée, − montant pour une sortie. Une entrée négative baisse les encaissements, une sortie
// négative est une économie. Le signe n'est appliqué qu'une fois, à la sortie du moteur.

export type DirectionLigne = "entree" | "sortie";
export type ModeLigne = "annuel" | "calcule" | "ponctuel";
// Entrées seulement : « ca » = chiffre d'affaires (compte dans le CA total), « autre » = subvention,
// apport, cession… null = ligne enregistrée avant la distinction, traitée comme du CA (c'est ce
// qu'elle était déjà dans les indicateurs).
export type NatureEntree = "ca" | "autre";
export type ModeMontants = "saisie" | "croissance";
export type ModeCroissance = "composee" | "base_fixe";
// Début de l'impact d'une ligne calculée : meme_periode = immédiat ; annee_suivante = à partir de
// l'année suivante ; recurrent = à partir de l'année suivante, montant cumulé d'année en année.
export type Decalage = "meme_periode" | "annee_suivante" | "recurrent";
// Répartition mensuelle d'une ligne calculée. null = ligne enregistrée avant ce choix : calcul
// d'origine conservé tel quel (immédiat : variable ; décalée : sa répartition propre, depuis sa date
// de début). Jamais convertie en silence.
export type Repartition = "variable" | "lissee";
// Étage P&L d'une dépense : la nomenclature de Novanta (lib/futurPnl.ts::GROUPES_ETAGE, mêmes clés
// que Passé). null = « À classer ».
export type EtageLongTerme = GroupeEtage;

export interface Croissance {
  anneeReference: number;
  montantReference: number;
  // composee : année N = année N−1 × (1 + taux N) ; base_fixe : année N = référence × (1 + taux N).
  mode: ModeCroissance;
  taux: Record<string, number>; // % par année postérieure à la référence ; absent = 0 %
}

export interface SelectionSources {
  type: "lignes" | "ca_total";
  ids: string[]; // type "lignes"
  // « modele » : lignes du modèle lui-même. « activite » : lignes (ou CA total de référence) de
  // l'Activité actuelle — scénarios seulement.
  perimetre: "modele" | "activite";
  // Activité actuelle, sélection de lignes : compter aussi les variations de CA des scénarios
  // actifs attribuables à ces lignes. Le CA total les inclut toujours.
  inclureScenarios: boolean;
}

// Scénario, ligne de CA : CA de l'Activité actuelle que la ligne MODIFIE (« Modifier un CA
// existant »). La variation est rattachée à ces lignes : leurs dépendances (charges, BFR, CA calculés
// sur elles) la suivent. « aucune » = nouvelle source de CA (choix explicite) : elle ne compte que
// dans le CA total. null = choix jamais fait (ligne enregistrée avant) : voir cibleDe.
export interface CibleCa {
  type: "lignes" | "ca_total"; // ca_total : CA de référence de l'Activité actuelle (lignes de CA saisies)
  ids: string[];
  // Variation en euros : « cible » = répartition mensuelle identique au CA concerné (référence
  // dynamique) ; « propre » = répartition de la ligne (uniforme ou personnalisée). En % : sans objet.
  profil: "cible" | "propre";
}

export interface LigneStrategique {
  id: string;
  direction: DirectionLigne;
  libelle: string;
  mode: ModeLigne;
  nature: NatureEntree | null; // entrées seulement
  // annuel (et calculé décalé) : première occurrence (son jour ancre les suivantes) ; ponctuel : date.
  dateDebut: string | null;
  dateFin: string | null; // null = sans fin
  modeMontants: ModeMontants; // annuel
  montantsAnnuels: Record<string, number> | null; // annuel, saisie : { "2027": 300000, ... }
  croissance: Croissance | null; // annuel, croissance
  ponderations: number[] | null; // 12 poids (total 100 %) ; null = uniforme (ou référence)
  repartitionRef: string | null; // répartition identique à une autre ligne du même modèle
  montant: number | null; // ponctuel
  sources: SelectionSources | null; // calcule
  taux: number | null; // calcule : coefficient en %
  decalage: Decalage; // calcule
  repartition: Repartition | null; // calcule
  montantInitial: number | null; // calcule récurrent : récurrent déjà existant la première année
  etage: EtageLongTerme | null; // sorties : étage P&L ; null = À classer
  cible: CibleCa | "aucune" | null; // scénario, ligne de CA : CA modifié (voir CibleCa)
  // Activité actuelle : source Futur de la ligne reprise (lib/strategieImportFutur.ts). Sans effet
  // sur le calcul — la ligne est une hypothèse indépendante.
  origine?: OrigineFutur | null;
  // Scénario : prise d'effet propre à la ligne (1er du mois, "AAAA-MM-01"), jamais avant celle du
  // scénario — elle ne peut que la retarder. null / absente = celle du scénario.
  dateEffet?: string | null;
}

export interface EmpruntStrategique {
  id: string;
  libelle: string;
  montant: number;
  dateVersement: string;
  tauxAnnuel: number; // %
  dureeMois: number; // durée totale, différé compris
  differeMois: number; // intérêts seuls pendant le différé
}

export interface BfrStrategique {
  sources: SelectionSources; // toujours sur le périmètre du modèle
  taux: number; // BFR / base, en %
  // BFR de départ (avant la première année de la base). null = constaté au même taux sur la
  // première année (activité existante) ; 0 = nouvelle activité.
  initial: number | null;
}

export type TypeModele = "activite" | "scenario";
export type StatutScenario = "planifie" | "en_execution";

export interface ModeleStrategique {
  id: string;
  type: TypeModele;
  nom: string;
  actif: boolean; // toujours true pour l'Activité actuelle
  statut: StatutScenario; // sans effet pour l'Activité actuelle
  lignes: LigneStrategique[];
  emprunts: EmpruntStrategique[];
  bfr: BfrStrategique | null;
  position: number;
  // Activité actuelle : sources Futur retirées volontairement du Long terme (jamais recréées d'office).
  originesRetirees?: CleOrigine[];
  // Scénario : date de prise d'effet globale (1er du mois, "AAAA-MM-01"). Aucun effet du scénario
  // avant ce mois, sur les montants mensuels réellement projetés. null / absente = dès le début de la
  // période modélisée (comportement des scénarios enregistrés avant cette date). Distincte de la
  // création, de l'activation, du démarrage d'une nouvelle activité et des dates de flux.
  dateEffet?: string | null;
}

export type NatureFluxStrategique = "entree" | "sortie" | "bfr" | "emprunt_versement" | "emprunt_capital" | "emprunt_interets";

export interface FluxStrategique {
  modeleId: string;
  origineId: string; // ligne, emprunt, ou modèle (BFR)
  nature: NatureFluxStrategique;
  libelle: string;
  date: string; // YYYY-MM-DD
  montant: number; // signé : + entrée de trésorerie, − sortie
  ca?: boolean; // entrée de chiffre d'affaires
}

export interface Anomalie {
  modeleId: string;
  ligneId: string | null;
  message: string;
}

// ------------------------------------------------------------------------------------------------
// Séries
// ------------------------------------------------------------------------------------------------

export interface PointSerie {
  date: string;
  montant: number; // économique, signé tel que saisi
  cumul: number; // part théorique de l'année atteinte à cette date (0 à 1)
}

export interface Serie {
  annuel: Map<number, number>; // montant annuel théorique par année civile
  points: PointSerie[]; // triés, une date au plus une fois
}

function arrondirCentimes(montant: number): number {
  return Math.round(montant * 100) / 100;
}

export function serieVide(): Serie {
  return { annuel: new Map(), points: [] };
}

/** Σ coef × série. La part cumulée d'une date est la moyenne des parts, pondérée par les montants annuels. */
export function combinerSeries(parts: { serie: Serie; coef: number }[]): Serie {
  const utiles = parts.filter((p) => p.coef !== 0 && (p.serie.points.length > 0 || p.serie.annuel.size > 0));
  if (utiles.length === 0) return serieVide();
  if (utiles.length === 1 && utiles[0].coef === 1) return utiles[0].serie;

  const annuel = new Map<number, number>();
  for (const { serie, coef } of utiles) for (const [annee, montant] of serie.annuel) annuel.set(annee, (annuel.get(annee) ?? 0) + coef * montant);

  const dates = [...new Set(utiles.flatMap((p) => p.serie.points.map((pt) => pt.date)))].sort();
  const curseurs = utiles.map(() => 0);
  const derniers: { annee: number; cumul: number }[] = utiles.map(() => ({ annee: -1, cumul: 0 }));
  const points: PointSerie[] = [];
  for (const date of dates) {
    const annee = Number(date.slice(0, 4));
    let montant = 0;
    utiles.forEach(({ serie, coef }, i) => {
      while (curseurs[i] < serie.points.length && serie.points[curseurs[i]].date <= date) {
        const pt = serie.points[curseurs[i]];
        derniers[i] = { annee: Number(pt.date.slice(0, 4)), cumul: pt.cumul };
        if (pt.date === date) montant += coef * pt.montant;
        curseurs[i]++;
      }
    });
    let numerateur = 0;
    let denominateur = 0;
    let somme = 0;
    let presents = 0;
    utiles.forEach(({ serie, coef }, i) => {
      const part = derniers[i].annee === annee ? derniers[i].cumul : 0;
      const poids = coef * (serie.annuel.get(annee) ?? 0);
      numerateur += poids * part;
      denominateur += poids;
      if (serie.points.some((pt) => pt.date.startsWith(String(annee)))) {
        somme += part;
        presents++;
      }
    });
    const cumul = Math.abs(denominateur) > 1e-9 ? numerateur / denominateur : presents > 0 ? somme / presents : 0;
    points.push({ date, montant: arrondirCentimes(montant), cumul });
  }
  return { annuel, points };
}

/**
 * coef % × série (ligne calculée sur la même période). Arrondi au centime sur le CUMUL de l'année
 * (chaque point = écart entre deux cumuls arrondis) : la somme annuelle vaut exactement coef × la
 * somme annuelle de la base.
 */
function appliquerTaux(serie: Serie, taux: number): Serie {
  const facteur = taux / 100;
  const annuel = new Map<number, number>();
  for (const [annee, montant] of serie.annuel) annuel.set(annee, montant * facteur);
  let anneeCourante = "";
  let cumulBase = 0;
  let cumulArrondi = 0;
  const points = serie.points.map((pt) => {
    if (pt.date.slice(0, 4) !== anneeCourante) {
      anneeCourante = pt.date.slice(0, 4);
      cumulBase = 0;
      cumulArrondi = 0;
    }
    cumulBase += pt.montant;
    const nouveau = arrondirCentimes(cumulBase * facteur);
    const montant = arrondirCentimes(nouveau - cumulArrondi);
    cumulArrondi = nouveau;
    return { date: pt.date, montant, cumul: pt.cumul };
  });
  return { annuel, points };
}

/** Poids valides (12 poids positifs, total dans la tolérance) normalisés à 1, ou null. */
function poidsNormalises(poids: number[]): number[] | null {
  if (montantMoisSaisonnalise({ montantAnnuel: 1, ponderationsMensuelles: poids }, 0) === null) return null;
  const total = poids.reduce((a, p) => a + p, 0);
  return poids.map((p) => p / total);
}

/**
 * Série d'une ligne répartie par mois : montants annuels → une occurrence par mois dès dateDebut.
 * Montant d'un mois = annuel × part cumulée à la fin du mois − annuel × part cumulée à la fin du mois
 * précédent, chacun arrondi au centime : une année complète totalise exactement son montant annuel.
 */
function serieRepartie(ligne: LigneStrategique, montantAnnuel: (annee: number) => number, poids: number[], fin: Date): Serie | null {
  if (!estDateValide(ligne.dateDebut)) return serieVide();
  const normalises = poidsNormalises(poids);
  if (!normalises) return null;
  const occurrences = genererOccurrencesRecurrentes(ligne.dateDebut, "mensuel", ligne.dateFin, fin);
  const totalPoids = poids.reduce((a, p) => a + p, 0);
  const partCumulee = (mois: number) => normalises.slice(0, mois + 1).reduce((a, p) => a + p, 0);
  const annuel = new Map<number, number>();
  const points: PointSerie[] = [];
  let anneeCourante = -1;
  let poidsCumules = 0;
  for (const date of occurrences) {
    const annee = date.getFullYear();
    if (annee !== anneeCourante) {
      anneeCourante = annee;
      poidsCumules = 0;
      annuel.set(annee, montantAnnuel(annee));
    }
    poidsCumules += poids[date.getMonth()];
    const a = annuel.get(annee) ?? 0;
    const mois = date.getMonth();
    const montant = arrondirCentimes(arrondirCentimes(a * (mois === 11 ? 1 : partCumulee(mois))) - arrondirCentimes(mois === 0 ? 0 : a * partCumulee(mois - 1)));
    points.push({ date: toISODate(date), montant, cumul: totalPoids > 0 ? poidsCumules / totalPoids : 0 });
  }
  return { annuel, points };
}

// ------------------------------------------------------------------------------------------------
// Montants annuels
// ------------------------------------------------------------------------------------------------

function nombreFini(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Montants calculés d'une croissance, année par année, de la référence jusqu'à anneeFin. */
export function montantsCroissance(croissance: Croissance, anneeFin: number): Record<string, number> {
  const resultat: Record<string, number> = {};
  const reference = nombreFini(croissance.montantReference);
  let precedent = reference;
  resultat[String(croissance.anneeReference)] = arrondirCentimes(reference);
  for (let annee = croissance.anneeReference + 1; annee <= anneeFin; annee++) {
    const taux = nombreFini(croissance.taux[String(annee)]) / 100;
    const montant = croissance.mode === "composee" ? precedent * (1 + taux) : reference * (1 + taux);
    precedent = montant;
    resultat[String(annee)] = arrondirCentimes(montant);
  }
  return resultat;
}

/** Montant annuel saisi (ou issu de la croissance) d'une ligne annuelle. */
export function montantAnnuelLigne(ligne: LigneStrategique, annee: number): number {
  if (ligne.modeMontants === "croissance" && ligne.croissance) {
    if (annee < ligne.croissance.anneeReference) return 0;
    return montantsCroissance(ligne.croissance, annee)[String(annee)] ?? 0;
  }
  return nombreFini(ligne.montantsAnnuels?.[String(annee)]);
}

/** Taux de croissance composés implicites de montants saisis (2 décimales), ou null s'ils ne les reproduisent pas exactement. */
export function croissanceDepuisSaisie(montants: Record<string, number>, annees: number[]): Croissance | null {
  const renseignees = annees.filter((a) => typeof montants[String(a)] === "number");
  if (renseignees.length === 0) return null;
  const reference = renseignees[0];
  const taux: Record<string, number> = {};
  let precedent = montants[String(reference)];
  for (const annee of annees.filter((a) => a > reference)) {
    const montant = montants[String(annee)];
    if (typeof montant !== "number" || precedent === 0) return null;
    taux[String(annee)] = Math.round((montant / precedent - 1) * 10000) / 100;
    precedent = montant;
  }
  const croissance: Croissance = { anneeReference: reference, montantReference: montants[String(reference)], mode: "composee", taux };
  const recalcules = montantsCroissance(croissance, annees[annees.length - 1]);
  return annees.filter((a) => a >= reference).every((a) => recalcules[String(a)] === montants[String(a)]) ? croissance : null;
}

// ------------------------------------------------------------------------------------------------
// Calcul d'un modèle
// ------------------------------------------------------------------------------------------------

/** La ligne compte-t-elle dans le CA total ? */
export function estLigneCa(ligne: LigneStrategique): boolean {
  return ligne.direction === "entree" && ligne.nature !== "autre";
}

/**
 * Ligne de scénario qui peut MODIFIER une ligne existante de l'Activité actuelle : une ligne de CA
 * (modifie un CA) ou une dépense (modifie une dépense). Même mécanisme : rattachement de la variation
 * à la ligne visée, propagation à ses dépendances dans la passe consolidée.
 */
export function estLigneModifiante(ligne: LigneStrategique): boolean {
  return estLigneCa(ligne) || ligne.direction === "sortie";
}

/** Une ligne de l'Activité actuelle peut-elle être la cible de cette ligne de scénario ? (CA ↔ CA, dépense ↔ dépense) */
export function cibleCompatible(ligne: LigneStrategique, visee: LigneStrategique): boolean {
  return ligne.direction === "sortie" ? visee.direction === "sortie" : estLigneCa(visee);
}

/** La ligne a-t-elle une répartition mensuelle propre (montants annuels répartis par mois) ? */
export function aRepartition(ligne: LigneStrategique): boolean {
  return ligne.mode === "annuel" || (ligne.mode === "calcule" && ligne.decalage !== "meme_periode" && ligne.repartition === null);
}

/**
 * Ligne de CA de l'Activité actuelle qui suit les modifications d'une autre ligne de CA (calculée sur
 * elle, option de suivi cochée) : une modification du CA total ne lui est pas appliquée en direct —
 * elle la reçoit par propagation, avec son décalage — pour ne jamais compter deux fois le delta.
 */
export function suitUnAutreCa(ligne: LigneStrategique, lignes: LigneStrategique[]): boolean {
  if (!estLigneCa(ligne) || ligne.mode !== "calcule" || !ligne.sources || ligne.sources.perimetre !== "modele") return false;
  if (ligne.sources.type !== "lignes" || !ligne.sources.inclureScenarios) return false;
  return ligne.sources.ids.some((id) => lignes.some((l) => l.id === id && estLigneCa(l)));
}

/** Lignes de CA de l'Activité actuelle effectivement modifiées par une cible. */
export function lignesCiblees(cible: CibleCa, lignesActivite: LigneStrategique[]): string[] {
  if (cible.type === "lignes") return cible.ids;
  return lignesActivite.filter((l) => estLigneCa(l) && !suitUnAutreCa(l, lignesActivite)).map((l) => l.id);
}

/**
 * CA modifié par une ligne de scénario. Choix explicite (cible ou « aucune »), sinon lecture d'une
 * ligne enregistrée avant ce choix, sans en changer le calcul : une ligne de CA calculée sur des lignes
 * de CA (ou le CA total) de l'Activité actuelle, immédiate et variable, était déjà traitée comme une
 * modification de ces lignes — elle le reste, désormais explicitement.
 */
export function cibleDe(ligne: LigneStrategique, lignesActivite: LigneStrategique[]): CibleCa | null {
  if (ligne.cible === "aucune") return null;
  if (ligne.cible) return ligne.cible;
  if (!estLigneCa(ligne) || ligne.mode !== "calcule" || !ligne.sources || ligne.sources.perimetre !== "activite") return null;
  if (ligne.decalage !== "meme_periode" || ligne.repartition === "lissee") return null;
  if (ligne.sources.type === "ca_total") return { type: "ca_total", ids: [], profil: "cible" };
  const ca = new Set(lignesActivite.filter(estLigneCa).map((l) => l.id));
  if (ligne.sources.ids.length === 0 || !ligne.sources.ids.every((id) => ca.has(id))) return null;
  return { type: "lignes", ids: [...ligne.sources.ids], profil: "cible" };
}

/**
 * Mois de prise d'effet ("AAAA-MM") d'une ligne de scénario : le plus tardif de celui du scénario et
 * du sien (une date de ligne ne peut que retarder). null = dès le début de la période modélisée.
 * Toujours null pour l'Activité actuelle (Situation de base, jamais datée).
 */
export function moisEffet(modele: Pick<ModeleStrategique, "type" | "dateEffet">, ligne: Pick<LigneStrategique, "dateEffet"> | null): string | null {
  if (modele.type !== "scenario") return null;
  const mois = [modele.dateEffet, ligne?.dateEffet].filter((d): d is string => typeof d === "string" && /^\d{4}-\d{2}/.test(d)).map((d) => d.slice(0, 7));
  return mois.length === 0 ? null : mois.sort()[mois.length - 1];
}

/**
 * Série privée de ses mois antérieurs au mois d'effet. Les montants mensuels conservés sont ceux
 * réellement projetés (saisonnalité comprise) : ni année pleine, ni prorata, ni prorata journalier.
 * Part cumulée de l'année d'effet ramenée aux mois conservés (elle atteint 1 en fin d'année).
 */
export function masquerAvant(serie: Serie, mois: string | null): Serie {
  if (!mois || serie.points.every((p) => p.date.slice(0, 7) >= mois)) return serie;
  const anneeEffet = Number(mois.slice(0, 4));
  const avant = serie.points.filter((p) => p.date.slice(0, 7) < mois && p.date.startsWith(String(anneeEffet)));
  const ancre = avant.length > 0 ? avant[avant.length - 1].cumul : 0;
  const points = serie.points
    .filter((p) => p.date.slice(0, 7) >= mois)
    .map((p) => (p.date.startsWith(String(anneeEffet)) && ancre > 0 ? { ...p, cumul: ancre >= 1 - 1e-9 ? 1 : Math.max(0, (p.cumul - ancre) / (1 - ancre)) } : p));
  const annuel = new Map<number, number>();
  for (const [annee, montant] of serie.annuel) {
    if (annee > anneeEffet) annuel.set(annee, montant);
    else if (annee === anneeEffet) annuel.set(annee, arrondirCentimes(points.reduce((a, p) => (p.date.startsWith(String(annee)) ? a + p.montant : a), 0)));
  }
  return { annuel, points };
}

/** Somme des points d'une série sur une année civile (montant économique de l'année). */
export function sommeAnnee(serie: Serie, annee: number): number {
  const prefixe = String(annee);
  return arrondirCentimes(serie.points.reduce((a, p) => (p.date.startsWith(prefixe) ? a + p.montant : a), 0));
}

/** Série décalée d'un an (même mois de l'année suivante ; le 29 février devient le 28). */
function decalerUnAn(serie: Serie): Serie {
  const annuel = new Map<number, number>();
  for (const [annee, montant] of serie.annuel) annuel.set(annee + 1, montant);
  const points = serie.points.map((pt) => {
    const annee = Number(pt.date.slice(0, 4)) + 1;
    const reste = pt.date.slice(4) === "-02-29" ? "-02-28" : pt.date.slice(4);
    return { date: `${annee}${reste}`, montant: pt.montant, cumul: pt.cumul };
  });
  return { annuel, points };
}

/**
 * Répartition lissée : chaque montant annuel à parts égales sur ses mois (premier → dernier mois de
 * l'année), arrondi sur le cumul (la somme de l'année est exacte). Le jour du mois est l'ancre.
 */
function serieLissee(annuels: Map<number, number>, mois: (annee: number) => { premier: number; dernier: number } | null, jour: number, fin: Date): Serie {
  const annuel = new Map<number, number>();
  const points: PointSerie[] = [];
  for (const [annee, montantAnnuel] of [...annuels].sort((a, b) => a[0] - b[0])) {
    const plage = mois(annee);
    if (!plage || montantAnnuel === 0) continue;
    annuel.set(annee, montantAnnuel);
    const n = plage.dernier - plage.premier + 1;
    let cumulArrondi = 0;
    for (let k = 0; k < n; k++) {
      const date = new Date(annee, plage.premier + k, jour);
      if (date > fin) break;
      const nouveau = arrondirCentimes((montantAnnuel * (k + 1)) / n);
      points.push({ date: toISODate(date), montant: arrondirCentimes(nouveau - cumulArrondi), cumul: (k + 1) / n });
      cumulArrondi = nouveau;
    }
  }
  return { annuel, points };
}

/** Apports des scénarios actifs à l'Activité actuelle (passe consolidée). */
export interface ApportsScenarios {
  parLigne: Map<string, Serie[]>; // variations de CA attribuables à une ligne de l'Activité actuelle
  horsLigne: Serie[]; // CA des scénarios non attribuable à une ligne précise
}

/**
 * Références entre périmètres (Activité actuelle ↔ scénarios, scénario ↔ scénario). Une ligne peut
 * s'appuyer sur une ligne d'un autre modèle de la société : sa CONTRIBUTION financière est celle de
 * la ligne si son modèle contribue au calcul (Activité actuelle, scénario actif), nulle sinon — une
 * ligne inactive n'est jamais une ligne introuvable. Son PROFIL de répartition (saisonnalité), lui,
 * ne dépend pas de l'activation.
 */
export interface ReferencesExternes {
  lignes: Map<string, { ligne: LigneStrategique; modeleId: string }>; // toutes les lignes de la société
  series: Map<string, Serie>; // lignes des scénarios contributeurs déjà calculés
  enAttente?: Set<string>; // scénarios contributeurs non encore calculés (ordre impossible : anomalie)
}

export interface ContexteCalcul {
  fin: Date; // borne des flux de trésorerie ; les séries vont jusqu'au 31/12 de son année
  reference?: ResultatModele | null; // Activité actuelle de référence (sources « activite », options non cochées)
  apports?: ApportsScenarios; // Activité actuelle seulement : passe consolidée
  externes?: ReferencesExternes; // lignes des autres modèles (lib/strategieConsolidation.ts::calculerEntreprise)
  // Activité actuelle, passe consolidée, scénarios datés : base du BFR à chaque prise d'effet (voir
  // variationsBfr). Premier palier : mois "" (avant toute date).
  paliersBfr?: PalierBfr[];
}

export interface PalierBfr {
  mois: string; // "AAAA-MM" à partir duquel ce palier s'applique ; "" = dès le début
  base: Serie; // base du BFR avec les seuls effets de scénario déjà en vigueur à ce mois
}

export interface ResultatModele {
  modele: ModeleStrategique;
  propres: Map<string, Serie>; // série de chaque ligne, sur ses sources
  consolidees: Map<string, Serie>; // propre + variations de CA attribuées (Activité actuelle)
  caTotal: Serie; // CA total du modèle (consolidé pour l'Activité actuelle en passe consolidée)
  attributions: Map<string, Serie>; // scénario : variations de CA attribuées aux lignes de l'Activité actuelle
  attribuees: Map<string, Serie>; // scénario : part de chacune de ses lignes rattachée à l'Activité actuelle
  // Scénario : mêmes parts, ligne de scénario → ligne de l'Activité actuelle (paliers du BFR daté).
  attributionsParLigne: Map<string, Map<string, Serie>>;
  horsLigne: Serie; // scénario : CA non attribuable
  // base / taux : exposés pour l'export d'audit (lecture seule, aucun effet sur le calcul).
  bfr: { depart: number; variations: { date: string; montant: number }[]; base: Serie; taux: number; paliers?: PalierBfr[] } | null;
  flux: FluxStrategique[]; // trésorerie, jusqu'au 31/12 de l'année de fin
  anomalies: Anomalie[];
}

class ErreurDependance extends Error {
  constructor(readonly ligneId: string, readonly chaine: string[]) {
    super("dépendance circulaire");
  }
}

function libelleDe(ligne: LigneStrategique): string {
  return ligne.libelle.trim() ? `« ${ligne.libelle.trim()} »` : "Une ligne";
}

/** Calcule toutes les séries et les flux d'un modèle. Jamais d'exception : les anomalies sont listées. */
export function calculerModele(modele: ModeleStrategique, ctx: ContexteCalcul): ResultatModele {
  const finCalcul = new Date(ctx.fin.getFullYear(), 11, 31);
  const anneeFin = finCalcul.getFullYear();
  const parId = new Map(modele.lignes.map((l) => [l.id, l]));
  const anomalies: Anomalie[] = [];
  const signaler = (ligneId: string | null, message: string) => {
    if (!anomalies.some((a) => a.ligneId === ligneId && a.message === message)) anomalies.push({ modeleId: modele.id, ligneId, message });
  };
  const consolide = !!ctx.apports && modele.type === "activite";
  const reference = ctx.reference ?? null;

  // Ligne d'un AUTRE modèle prise comme base : sa contribution (nulle si son modèle ne contribue pas),
  // ou null si la société ne la connaît pas. Une ligne de l'Activité actuelle vue d'un scénario : sa
  // série de référence, comme le périmètre « Activité actuelle ».
  const contributionExterne = (ligne: LigneStrategique | null, id: string): Serie | null => {
    const connue = ctx.externes?.lignes.get(id);
    if (!connue || connue.modeleId === modele.id) return null;
    if (reference && connue.modeleId === reference.modele.id) return reference.propres.get(id) ?? serieVide();
    if (ctx.externes!.enAttente?.has(connue.modeleId)) {
      signaler(ligne?.id ?? null, `${ligne ? libelleDe(ligne) : "BFR"} : dépendance circulaire entre scénarios.`);
      return serieVide();
    }
    return ctx.externes!.series.get(id) ?? serieVide();
  };
  // Définition d'une ligne, quel que soit son modèle (profil de répartition).
  const ligneConnue = (id: string): LigneStrategique | undefined =>
    parId.get(id) ?? ctx.externes?.lignes.get(id)?.ligne ?? reference?.modele.lignes.find((l) => l.id === id);

  // Poids mensuels effectifs (référence dynamique à une autre ligne, résolue à chaque calcul).
  const poidsResolus = new Map<string, number[] | null>();
  const poidsDe = (ligne: LigneStrategique, chemin: string[] = []): number[] | null => {
    if (poidsResolus.has(ligne.id)) return poidsResolus.get(ligne.id) ?? null;
    let resultat: number[] | null;
    if (!ligne.repartitionRef) resultat = ligne.ponderations ?? repartitionUniforme();
    else if (chemin.includes(ligne.id)) {
      signaler(ligne.id, `${libelleDe(ligne)} : répartition circulaire.`);
      resultat = null;
    } else {
      const ref = ligneConnue(ligne.repartitionRef);
      if (!ref || !aRepartition(ref)) {
        signaler(ligne.id, `${libelleDe(ligne)} : la ligne de référence de la répartition est introuvable.`);
        resultat = null;
      } else resultat = poidsDe(ref, [...chemin, ligne.id]);
    }
    poidsResolus.set(ligne.id, resultat);
    return resultat;
  };

  const propres = new Map<string, Serie>();
  const consolidees = new Map<string, Serie>();
  const enCours: string[] = [];
  let caTotalCache: Serie | null = null;
  const attributions = new Map<string, Serie[]>();
  const attribueParLigne = new Map<string, Serie>(); // scénario : part de chaque ligne attribuée à l'Activité actuelle
  const attributionsParLigne = new Map<string, Map<string, Serie>>();
  // Prise d'effet (scénario) : aucun effet d'une ligne avant son mois d'effet — ni sa série, ni sa
  // part rattachée à l'Activité actuelle. Une seule règle, appliquée ici et dans rattacher.
  const effet = (ligne: LigneStrategique) => moisEffet(modele, ligne);

  const caTotal = (): Serie => {
    if (caTotalCache) return caTotalCache;
    if (enCours.includes("ca_total")) throw new ErreurDependance("ca_total", [...enCours]);
    enCours.push("ca_total");
    let parts: { serie: Serie; coef: number }[];
    try {
      parts = modele.lignes.filter(estLigneCa).map((l) => ({ serie: consolidee(l), coef: 1 }));
    } finally {
      enCours.pop();
    }
    if (consolide) for (const s of ctx.apports!.horsLigne) parts.push({ serie: s, coef: 1 });
    caTotalCache = combinerSeries(parts);
    return caTotalCache;
  };

  // Série d'une ligne prise comme SOURCE : consolidée (avec les variations de CA des scénarios) ou
  // de référence (Activité actuelle sans scénario).
  const consolidee = (ligne: LigneStrategique): Serie => {
    const propre = serie(ligne);
    if (!consolide) return propre;
    if (consolidees.has(ligne.id)) return consolidees.get(ligne.id)!;
    const apports = ctx.apports!.parLigne.get(ligne.id) ?? [];
    const resultat = apports.length === 0 ? propre : combinerSeries([{ serie: propre, coef: 1 }, ...apports.map((s) => ({ serie: s, coef: 1 }))]);
    consolidees.set(ligne.id, resultat);
    return resultat;
  };

  /** Base d'une sélection, et ce qu'elle contient de lignes de CA de l'Activité actuelle (attribution). */
  const base = (ligne: LigneStrategique | null, selection: SelectionSources): { serie: Serie; caActivite: string[] | "total" | null } => {
    if (selection.perimetre === "activite") {
      if (modele.type !== "scenario" || !reference) {
        signaler(ligne?.id ?? null, `${ligne ? libelleDe(ligne) : "BFR"} : l'Activité actuelle n'est pas renseignée.`);
        return { serie: serieVide(), caActivite: null };
      }
      if (selection.type === "ca_total") return { serie: reference.caTotal, caActivite: "total" };
      const parts: { serie: Serie; coef: number }[] = [];
      const ca: string[] = [];
      for (const id of selection.ids) {
        const source = reference.modele.lignes.find((l) => l.id === id);
        const s = reference.propres.get(id);
        if (!source || !s) {
          // Ligne déplacée depuis dans un scénario : même référence, contribution selon son activation.
          const externe = contributionExterne(ligne, id);
          if (externe) parts.push({ serie: externe, coef: 1 });
          else signaler(ligne?.id ?? null, `${ligne ? libelleDe(ligne) : "BFR"} : une ligne de base de l'Activité actuelle est introuvable.`);
          continue;
        }
        parts.push({ serie: s, coef: 1 });
        if (estLigneCa(source)) ca.push(id);
      }
      return { serie: combinerSeries(parts), caActivite: ca };
    }
    if (selection.type === "ca_total") return { serie: caTotal(), caActivite: null };
    const parts: { serie: Serie; coef: number }[] = [];
    for (const id of selection.ids) {
      const source = parId.get(id);
      if (!source) {
        const externe = contributionExterne(ligne, id);
        if (externe) parts.push({ serie: externe, coef: 1 });
        else signaler(ligne?.id ?? null, `${ligne ? libelleDe(ligne) : "BFR"} : une ligne de base est introuvable.`);
        continue;
      }
      if (source.id === ligne?.id) {
        signaler(ligne?.id ?? null, `${ligne ? libelleDe(ligne) : "BFR"} : une ligne de base est introuvable.`);
        continue;
      }
      // Activité actuelle : la sélection de lignes reste sur le CA de RÉFÉRENCE, sauf option cochée.
      if (consolide && !selection.inclureScenarios && reference) parts.push({ serie: reference.propres.get(id) ?? serie(source), coef: 1 });
      else parts.push({ serie: consolidee(source), coef: 1 });
    }
    return { serie: combinerSeries(parts), caActivite: null };
  };

  // Rattachement d'une variation de CA de scénario aux lignes de CA de l'Activité actuelle qu'elle
  // MODIFIE (cible explicite ou ancienne ligne équivalente, voir cibleDe), ligne par ligne : un
  // pourcentage s'applique à chaque ligne visée (B = x × A est linéaire, mois par mois). Les
  // dépendances de ces lignes suivent dans la passe consolidée de l'Activité actuelle.
  const rattacher = (ligne: LigneStrategique, ids: string[], partsBrutes: { id: string; serie: Serie }[]): Serie => {
    const parts = partsBrutes.map((p) => ({ id: p.id, serie: masquerAvant(p.serie, effet(ligne)) }));
    for (const { id, serie: part } of parts) attributions.set(id, [...(attributions.get(id) ?? []), part]);
    attributionsParLigne.set(ligne.id, new Map(parts.map((p) => [p.id, p.serie])));
    const attribue = combinerSeries(parts.map((p) => ({ serie: p.serie, coef: 1 })));
    attribueParLigne.set(ligne.id, attribue);
    void ids;
    return attribue;
  };
  const ciblesValides = (ligne: LigneStrategique, cible: CibleCa): string[] => {
    const ids = lignesCiblees(cible, reference!.modele.lignes);
    const valides = ids.filter((id) => reference!.propres.has(id) && reference!.modele.lignes.some((l) => l.id === id && cibleCompatible(ligne, l)));
    if (valides.length !== ids.length || (cible.type === "lignes" && ids.length === 0))
      signaler(ligne.id, `${libelleDe(ligne)} : ${ligne.direction === "sortie" ? "une dépense concernée" : "un CA concerné"} de l'Activité actuelle est introuvable.`);
    return valides;
  };
  const attribuer = (ligne: LigneStrategique, resultat: Serie): Serie => {
    if (modele.type !== "scenario" || !reference || typeof ligne.taux !== "number") return resultat;
    const cible = cibleDe(ligne, reference.modele.lignes);
    if (!cible) return resultat;
    const ids = ciblesValides(ligne, cible);
    return rattacher(ligne, ids, ids.map((id) => ({ id, serie: appliquerTaux(reference.propres.get(id)!, ligne.taux as number) })));
  };

  // « Modifier un CA existant » en euros : montant annuel saisi, rattaché aux CA concernés au prorata
  // de leurs montants de référence de l'année. Répartition « cible » : chaque part suit le profil
  // mensuel de son CA (référence dynamique) — la variation agrégée suit donc leur distribution
  // pondérée ; « propre » : répartition de la ligne (uniforme, personnalisée). Une année dont la base
  // est nulle n'est jamais attribuée au hasard : elle est signalée et laissée de côté.
  const modificationEuros = (ligne: LigneStrategique, cible: CibleCa): Serie => {
    const ids = ciblesValides(ligne, cible);
    if (ids.length === 0) return serieVide();
    const debut = estDateValide(ligne.dateDebut) ? parseDateISO(ligne.dateDebut) : null;
    const finLigne = estDateValide(ligne.dateFin) ? parseDateISO(ligne.dateFin) : null;
    const debutIso = debut ? toISODate(new Date(debut.getFullYear(), debut.getMonth(), 1)) : "";
    const finIso = finLigne ? toISODate(finLigne) : "9999";
    const dansBornes = (date: string) => date >= debutIso && date <= finIso;
    const premiereAnnee = debut ? debut.getFullYear() : anneeFin + 1;
    const derniereAnnee = finLigne ? Math.min(anneeFin, finLigne.getFullYear()) : anneeFin;
    const partsParId = new Map<string, Serie[]>(ids.map((id) => [id, []]));
    const baseAnnee = (id: string, annee: number, bornee: boolean) =>
      reference!.propres.get(id)!.points.filter((p) => p.date.startsWith(String(annee)) && (!bornee || dansBornes(p.date)));

    if (cible.profil === "cible") {
      for (let annee = premiereAnnee; annee <= derniereAnnee; annee++) {
        const montant = montantAnnuelLigne(ligne, annee);
        if (montant === 0) continue;
        const bases = ids.map((id) => ({ id, points: baseAnnee(id, annee, true) }));
        const total = bases.reduce((a, b) => a + b.points.reduce((x, p) => x + p.montant, 0), 0);
        if (Math.abs(total) < 0.005) {
          signaler(ligne.id, `${libelleDe(ligne)} : ${annee}, ${ligne.direction === "sortie" ? "la dépense concernée est nulle" : "le CA concerné est nul"} — la variation ne peut pas suivre sa répartition. Choisissez une répartition uniforme ou personnalisée.`);
          continue;
        }
        const taux = (montant / total) * 100;
        let reparti = 0;
        const parts = bases.map((b) => {
          const partielle = appliquerTaux({ annuel: new Map([[annee, b.points.reduce((x, p) => x + p.montant, 0)]]), points: b.points }, taux);
          reparti += partielle.points.reduce((x, p) => x + p.montant, 0);
          return { id: b.id, serie: partielle };
        });
        // Arrondis : l'écart de centimes va au dernier mois de la dernière part non vide.
        const ecart = arrondirCentimes(montant - reparti);
        const derniere = [...parts].reverse().find((p) => p.serie.points.length > 0);
        if (ecart !== 0 && derniere) {
          const pts = derniere.serie.points;
          pts[pts.length - 1] = { ...pts[pts.length - 1], montant: arrondirCentimes(pts[pts.length - 1].montant + ecart) };
        }
        for (const p of parts) {
          p.serie.annuel.set(annee, arrondirCentimes(p.serie.points.reduce((x, pt) => x + pt.montant, 0)));
          partsParId.get(p.id)!.push(p.serie);
        }
      }
    } else {
      const poids = poidsDe(ligne);
      if (!poids) return serieVide();
      const propre = serieRepartie(ligne, (annee) => (annee >= premiereAnnee && annee <= derniereAnnee ? montantAnnuelLigne(ligne, annee) : 0), poids, finCalcul);
      if (!propre) {
        signaler(ligne.id, `${libelleDe(ligne)} : répartition mensuelle invalide.`);
        return serieVide();
      }
      const annees = [...new Set(propre.points.map((p) => Number(p.date.slice(0, 4))))];
      for (const annee of annees) {
        const pointsAnnee = propre.points.filter((p) => p.date.startsWith(String(annee)));
        const parts = ids.map((id) => ({ id, base: baseAnnee(id, annee, false).reduce((x, p) => x + p.montant, 0) }));
        const total = parts.reduce((a, p) => a + p.base, 0);
        if (ids.length > 1 && Math.abs(total) < 0.005) {
          if (pointsAnnee.some((p) => p.montant !== 0)) signaler(ligne.id, `${libelleDe(ligne)} : ${annee}, ${ligne.direction === "sortie" ? "les dépenses concernées sont nulles" : "les CA concernés sont nuls"} — impossible de répartir la variation entre elles. Choisissez une seule ligne concernée.`);
          continue;
        }
        const series = parts.map((p) => ({ id: p.id, points: [] as PointSerie[], part: ids.length === 1 ? 1 : p.base / total }));
        for (const pt of pointsAnnee) {
          let attribue = 0;
          series.forEach((s, i) => {
            const montant = i === series.length - 1 ? arrondirCentimes(pt.montant - attribue) : arrondirCentimes(pt.montant * s.part);
            attribue += montant;
            s.points.push({ date: pt.date, montant, cumul: pt.cumul });
          });
        }
        for (const s of series) partsParId.get(s.id)!.push({ annuel: new Map([[annee, arrondirCentimes(s.points.reduce((x, p) => x + p.montant, 0))]]), points: s.points });
      }
    }
    const parts = [...partsParId].map(([id, series]) => ({ id, serie: combinerSeries(series.map((x) => ({ serie: x, coef: 1 }))) })).filter((p) => p.serie.points.length > 0);
    return rattacher(ligne, ids, parts);
  };

  // Ligne calculée avec répartition explicite (variable ou lissée) × début (immédiat, année
  // suivante, récurrent cumulé). Variable et lissée donnent le même montant annuel.
  const calculeeRepartie = (ligne: LigneStrategique, source: Serie, caActivite: string[] | "total" | null): Serie => {
    const taux = ligne.taux as number;
    const coef = taux / 100;
    const debut = estDateValide(ligne.dateDebut) ? parseDateISO(ligne.dateDebut) : null;
    const finLigne = estDateValide(ligne.dateFin) ? parseDateISO(ligne.dateFin) : null;
    const borner = (s: Serie): Serie => {
      if (!debut && !finLigne) return s;
      const debutIso = debut ? toISODate(new Date(debut.getFullYear(), debut.getMonth(), 1)) : "";
      const finIso = finLigne ? toISODate(finLigne) : "9999";
      const points = s.points.filter((p) => p.date >= debutIso && p.date <= finIso);
      const annuel = new Map<number, number>();
      for (const p of points) annuel.set(Number(p.date.slice(0, 4)), arrondirCentimes((annuel.get(Number(p.date.slice(0, 4))) ?? 0) + p.montant));
      return { annuel, points };
    };
    const nonNuls = source.points.filter((p) => p.montant !== 0);
    const jourAncre = debut ? debut.getDate() : nonNuls.length > 0 ? Math.min(28, Number(nonNuls[0].date.slice(8, 10))) : 1;

    if (ligne.decalage === "meme_periode") {
      if (ligne.repartition === "variable") return borner(attribuer(ligne, appliquerTaux(source, taux)));
      // Lissée : même montant annuel que la variable, à parts égales sur les mois où la base EXISTE —
      // de son premier à son dernier mois (bornes de ses lignes : début, fin), jamais avant son
      // démarrage. Un mois à 0 par saisonnalité reste un mois de la base : il ne réduit pas le nombre
      // de mois du lissage (arbitrage d'Enis, 2026-12-09, cas « Microsoft serveurs »).
      if (nonNuls.length === 0) return serieVide();
      const datesBase = source.points.map((p) => p.date.slice(0, 7)).sort();
      const premier = datesBase[0];
      const dernier = datesBase[datesBase.length - 1];
      // Total annuel pris sur la série variable elle-même (arrondie mois par mois) : au centime près
      // le même montant que la répartition variable.
      const variable = appliquerTaux(source, taux);
      const annuels = new Map<number, number>();
      for (let annee = Number(premier.slice(0, 4)); annee <= Number(dernier.slice(0, 4)); annee++) {
        annuels.set(annee, sommeAnnee(variable, annee));
      }
      const mois = (annee: number) => ({
        premier: annee === Number(premier.slice(0, 4)) ? Number(premier.slice(5, 7)) - 1 : 0,
        dernier: annee === Number(dernier.slice(0, 4)) ? Number(dernier.slice(5, 7)) - 1 : 11,
      });
      return borner(serieLissee(annuels, mois, jourAncre, finCalcul));
    }

    if (ligne.decalage === "annee_suivante" && ligne.repartition === "variable") {
      // Même mois de l'année précédente : mars N = coefficient × base de mars N−1.
      return borner(appliquerTaux(decalerUnAn(source), taux));
    }

    // Lissée, année suivante (simple ou récurrent cumulé) : douze mois de l'année N.
    const anneesBase = [...new Set(source.points.map((p) => Number(p.date.slice(0, 4))))];
    if (anneesBase.length === 0 && !(ligne.decalage === "recurrent" && nombreFini(ligne.montantInitial) !== 0)) return serieVide();
    const premiereAnnee = debut ? debut.getFullYear() : Math.min(...anneesBase) + 1;
    const annuels = new Map<number, number>();
    let recurrent = nombreFini(ligne.montantInitial);
    // Même total annuel que la répartition variable de l'année suivante (arrondie mois par mois).
    const variable = appliquerTaux(source, taux);
    for (let annee = premiereAnnee; annee <= anneeFin; annee++) {
      const precedent = sommeAnnee(variable, annee - 1);
      if (ligne.decalage === "annee_suivante") annuels.set(annee, precedent);
      else {
        recurrent += precedent;
        annuels.set(annee, arrondirCentimes(recurrent));
      }
    }
    const mois = (annee: number) => {
      const premierMois = debut && annee === debut.getFullYear() ? debut.getMonth() : 0;
      const dernierMois = finLigne && annee === finLigne.getFullYear() ? finLigne.getMonth() : 11;
      if (finLigne && annee > finLigne.getFullYear()) return null;
      return dernierMois >= premierMois ? { premier: premierMois, dernier: dernierMois } : null;
    };
    return serieLissee(annuels, mois, jourAncre, finCalcul);
  };

  const calculerSerie = (ligne: LigneStrategique): Serie => {
    if (ligne.mode === "ponctuel") {
      if (!estDateValide(ligne.dateDebut) || typeof ligne.montant !== "number" || !Number.isFinite(ligne.montant)) return serieVide();
      const date = parseDateISO(ligne.dateDebut);
      if (date > finCalcul) return serieVide();
      return { annuel: new Map([[date.getFullYear(), ligne.montant]]), points: [{ date: ligne.dateDebut, montant: ligne.montant, cumul: 1 }] };
    }
    if (ligne.mode === "annuel") {
      if (modele.type === "scenario" && ligne.cible && ligne.cible !== "aucune" && estLigneModifiante(ligne)) {
        if (!reference) {
          signaler(ligne.id, `${libelleDe(ligne)} : l'Activité actuelle n'est pas renseignée.`);
          return serieVide();
        }
        return modificationEuros(ligne, ligne.cible);
      }
      const poids = poidsDe(ligne);
      if (!poids) return serieVide();
      const debut = estDateValide(ligne.dateDebut) ? parseDateISO(ligne.dateDebut).getFullYear() : anneeFin;
      const finLigne = estDateValide(ligne.dateFin) ? parseDateISO(ligne.dateFin).getFullYear() : anneeFin;
      const resultat = serieRepartie(ligne, (annee) => (annee >= debut && annee <= finLigne ? montantAnnuelLigne(ligne, annee) : 0), poids, finCalcul);
      if (!resultat) signaler(ligne.id, `${libelleDe(ligne)} : répartition mensuelle invalide.`);
      return resultat ?? serieVide();
    }
    // Ligne calculée.
    if (!ligne.sources || typeof ligne.taux !== "number" || !Number.isFinite(ligne.taux)) {
      signaler(ligne.id, `${libelleDe(ligne)} : base de calcul ou coefficient manquant.`);
      return serieVide();
    }
    const { serie: source, caActivite } = base(ligne, ligne.sources);
    if (ligne.repartition !== null) return calculeeRepartie(ligne, source, caActivite);
    if (ligne.decalage === "meme_periode") return attribuer(ligne, appliquerTaux(source, ligne.taux));
    // Décalage d'une année : montants annuels calculés sur l'année précédente de la base, répartis
    // par mois comme une ligne annuelle.
    const poids = poidsDe(ligne);
    if (!poids) return serieVide();
    const debut = estDateValide(ligne.dateDebut) ? parseDateISO(ligne.dateDebut).getFullYear() : anneeFin;
    const coef = ligne.taux / 100;
    const annuels = new Map<number, number>();
    // Récurrent(N) = Récurrent(N−1) + Base(N−1) × coefficient, à partir du récurrent initial.
    let recurrent = nombreFini(ligne.montantInitial);
    for (let annee = debut; annee <= anneeFin; annee++) {
      const precedent = source.annuel.get(annee - 1) ?? 0;
      if (ligne.decalage === "annee_suivante") annuels.set(annee, arrondirCentimes(precedent * coef));
      else {
        recurrent += precedent * coef;
        annuels.set(annee, arrondirCentimes(recurrent));
      }
    }
    const finLigne = estDateValide(ligne.dateFin) ? parseDateISO(ligne.dateFin).getFullYear() : anneeFin;
    const resultat = serieRepartie(ligne, (annee) => (annee <= finLigne ? annuels.get(annee) ?? 0 : 0), poids, finCalcul);
    if (!resultat) signaler(ligne.id, `${libelleDe(ligne)} : répartition mensuelle invalide.`);
    return resultat ?? serieVide();
  };

  function serie(ligne: LigneStrategique): Serie {
    const deja = propres.get(ligne.id);
    if (deja) return deja;
    if (enCours.includes(ligne.id)) throw new ErreurDependance(ligne.id, [...enCours]);
    enCours.push(ligne.id);
    let resultat: Serie;
    try {
      resultat = calculerSerie(ligne);
    } finally {
      enCours.pop();
    }
    const mois = effet(ligne);
    if (mois && ligne.mode === "ponctuel" && resultat.points.some((p) => p.date.slice(0, 7) < mois))
      signaler(ligne.id, `${libelleDe(ligne)} : date antérieure à la prise d'effet — montant non pris en compte.`);
    resultat = masquerAvant(resultat, mois);
    propres.set(ligne.id, resultat);
    return resultat;
  }

  // Cycle : seules les lignes DU cycle sont neutralisées (série vide) et signalées ; les autres
  // sont ensuite calculées normalement. Jamais d'approximation successive.
  for (const ligne of modele.lignes) {
    for (let essai = 0; essai <= modele.lignes.length && !propres.has(ligne.id); essai++) {
      try {
        serie(ligne);
      } catch (e) {
        if (!(e instanceof ErreurDependance)) throw e;
        const chaine = [...e.chaine, e.ligneId];
        const debut = chaine.indexOf(e.ligneId);
        const enCycle = chaine.slice(debut).filter((id) => id !== "ca_total");
        enCours.length = 0;
        caTotalCache = null;
        consolidees.clear();
        for (const id of new Set(enCycle)) {
          const l = parId.get(id);
          if (!l) continue;
          signaler(id, `${libelleDe(l)} : dépendance circulaire (une ligne ne peut pas dépendre d'elle-même, directement ou via le CA total).`);
          propres.set(id, serieVide());
        }
      }
    }
  }

  // BFR : stock en % de la base ; seule sa variation touche la trésorerie.
  let bfr: ResultatModele["bfr"] = null;
  if (modele.bfr) {
    let baseBfr: Serie;
    try {
      baseBfr = base(null, { ...modele.bfr.sources, perimetre: "modele" }).serie;
    } catch (e) {
      if (!(e instanceof ErreurDependance)) throw e;
      baseBfr = serieVide();
    }
    // BFR initial « constaté » : toujours celui de l'entreprise telle qu'elle est (référence), jamais
    // recalculé sur un CA qui contient déjà les scénarios — sinon leur consommation de BFR disparaîtrait.
    const departReference = consolide && modele.bfr.initial === null ? reference?.bfr?.depart : undefined;
    const paliers = consolide ? ctx.paliersBfr : undefined;
    bfr = { ...variationsBfr(baseBfr, modele.bfr, departReference, paliers), base: baseBfr, taux: modele.bfr.taux, ...(paliers ? { paliers } : {}) };
  }

  const flux: FluxStrategique[] = [];
  for (const ligne of modele.lignes) {
    const s = propres.get(ligne.id) ?? serieVide();
    for (const pt of s.points) {
      if (pt.montant === 0) continue;
      flux.push({
        modeleId: modele.id,
        origineId: ligne.id,
        nature: ligne.direction,
        libelle: ligne.libelle,
        date: pt.date,
        montant: ligne.direction === "entree" ? pt.montant : -pt.montant,
        ...(estLigneCa(ligne) ? { ca: true } : {}),
      });
    }
  }
  if (bfr) {
    for (const v of bfr.variations) {
      flux.push({ modeleId: modele.id, origineId: modele.id, nature: "bfr", libelle: "Variation du BFR", date: v.date, montant: v.montant });
    }
  }
  for (const emprunt of modele.emprunts) flux.push(...fluxEmprunt(modele, emprunt, finCalcul));

  const consolideesFinales = new Map<string, Serie>();
  for (const ligne of modele.lignes) consolideesFinales.set(ligne.id, consolide ? consolidee(ligne) : propres.get(ligne.id) ?? serieVide());
  const attributionsCombinees = new Map<string, Serie>();
  for (const [id, parts] of attributions) attributionsCombinees.set(id, combinerSeries(parts.map((s) => ({ serie: s, coef: 1 }))));

  let caTotalFinal: Serie;
  try {
    caTotalFinal = caTotal();
  } catch (e) {
    if (!(e instanceof ErreurDependance)) throw e;
    caTotalFinal = serieVide();
  }

  return {
    modele,
    propres,
    consolidees: consolideesFinales,
    caTotal: caTotalFinal,
    attributions: attributionsCombinees,
    attribuees: attribueParLigne,
    attributionsParLigne,
    horsLigne: combinerSeries(
      modele.type !== "scenario"
        ? []
        : modele.lignes.filter(estLigneCa).flatMap((l) => {
            const propre = propres.get(l.id) ?? serieVide();
            const attribue = attribueParLigne.get(l.id);
            return attribue ? [{ serie: propre, coef: 1 }, { serie: attribue, coef: -1 }] : [{ serie: propre, coef: 1 }];
          })
    ),
    bfr,
    flux,
    anomalies,
  };
}

/**
 * Variations du BFR. Cible de fin d'année = taux × montant annuel de la base ; dans l'année, le niveau
 * suit la part cumulée de la base (montée progressive, mêmes dates que la base). Chaque année part du
 * niveau effectivement atteint l'année précédente : aucune variation n'est perdue d'une année à
 * l'autre. Un CA qui monte consomme du cash, un CA qui baisse en libère. Jamais le stock entier
 * chaque année.
 *
 * Scénarios datés (paliers) : la cible annuelle tiendrait compte, dès janvier, d'un effet qui ne
 * commence qu'en septembre. Convention : avant chaque prise d'effet, le BFR suit exactement la
 * trajectoire sans les effets pas encore en vigueur (cible et profil de leur base) ; à partir du mois
 * d'effet, il glisse depuis le niveau atteint vers la nouvelle cible de fin d'année, au rythme de la
 * part restante de l'année. Même niveau au 31/12, aucun effet avant la date. Sans palier (aucune
 * date) : calcul inchangé.
 */
function variationsBfr(baseBfr: Serie, bfr: BfrStrategique, departImpose?: number, paliers?: PalierBfr[]): { depart: number; variations: { date: string; montant: number }[] } {
  const taux = bfr.taux / 100;
  const premiere = baseBfr.points[0];
  const avecPaliers = !!paliers && paliers.length > 0;
  const annuelDepart = avecPaliers ? paliers![0].base.annuel : baseBfr.annuel;
  if (!premiere) return { depart: arrondirCentimes(departImpose ?? bfr.initial ?? 0), variations: [] };
  const premiereAnnee = Number(premiere.date.slice(0, 4));
  const depart = arrondirCentimes(departImpose ?? bfr.initial ?? taux * (annuelDepart.get(premiereAnnee) ?? 0));
  // Part cumulée d'un palier à la fin d'un mois (dernier point connu du mois ou avant, même année).
  const cumuls = (paliers ?? []).map((p) => new Map(p.base.points.map((pt) => [pt.date.slice(0, 7), pt.cumul])));
  const cumulPalier = (i: number, mois: string, inclus: boolean): number => {
    let trouve = 0;
    let cle = "";
    for (const [m, c] of cumuls[i]) if (m.slice(0, 4) === mois.slice(0, 4) && (inclus ? m <= mois : m < mois) && m > cle) {
      cle = m;
      trouve = c;
    }
    return trouve;
  };
  const variations: { date: string; montant: number }[] = [];
  let niveau = depart;
  let anneeCourante = -1;
  let departAnnee = depart;
  let ancre = 0;
  let palier = -1;
  for (const pt of baseBfr.points) {
    const annee = Number(pt.date.slice(0, 4));
    const mois = pt.date.slice(0, 7);
    let i = -1;
    if (avecPaliers) paliers!.forEach((p, k) => {
      if (p.mois <= mois) i = k;
    });
    if (annee !== anneeCourante) {
      anneeCourante = annee;
      departAnnee = niveau;
      ancre = 0;
      palier = i;
    } else if (i !== palier) {
      // Prise d'effet en cours d'année : on repart du niveau atteint, sur la part restante.
      departAnnee = niveau;
      ancre = cumulPalier(i, mois, false);
      palier = i;
    }
    const annuel = i >= 0 ? paliers![i].base.annuel : baseBfr.annuel;
    const cumul = i >= 0 ? cumulPalier(i, mois, true) : pt.cumul;
    const cible = taux * (annuel.get(annee) ?? 0);
    const part = ancre === 0 ? cumul : ancre >= 1 - 1e-9 ? 1 : (cumul - ancre) / (1 - ancre);
    const nouveau = arrondirCentimes(departAnnee + (cible - departAnnee) * part);
    const montant = arrondirCentimes(-(nouveau - niveau));
    niveau = nouveau;
    if (montant !== 0) variations.push({ date: pt.date, montant });
  }
  return { depart, variations };
}

// ------------------------------------------------------------------------------------------------
// Emprunts
// ------------------------------------------------------------------------------------------------

export interface EcheanceEmprunt {
  date: string;
  interets: number;
  capital: number;
  capitalRestant: number;
}

/** Tableau d'amortissement mensuel : première échéance un mois après le versement. */
export function echeancierEmprunt(emprunt: EmpruntStrategique): EcheanceEmprunt[] {
  if (!estDateValide(emprunt.dateVersement) || !(emprunt.montant > 0) || !(emprunt.dureeMois >= 1)) return [];
  const r = emprunt.tauxAnnuel / 100 / 12;
  const differe = Math.max(0, Math.min(emprunt.differeMois, emprunt.dureeMois - 1));
  const n = emprunt.dureeMois - differe;
  const annuite = r === 0 ? emprunt.montant / n : (emprunt.montant * r) / (1 - Math.pow(1 + r, -n));
  const premiere = toISODate(ajouterMois(parseDateISO(emprunt.dateVersement), 1));
  const dates = genererOccurrencesRecurrentes(premiere, "mensuel", null, ajouterMois(parseDateISO(emprunt.dateVersement), emprunt.dureeMois)).slice(0, emprunt.dureeMois);
  const echeances: EcheanceEmprunt[] = [];
  let restant = emprunt.montant;
  dates.forEach((date, index) => {
    const interets = arrondirCentimes(restant * r);
    let capital = index < differe ? 0 : arrondirCentimes(annuite - restant * r);
    if (index === dates.length - 1) capital = arrondirCentimes(restant);
    restant = arrondirCentimes(restant - capital);
    echeances.push({ date: toISODate(date), interets, capital, capitalRestant: restant });
  });
  return echeances;
}

function fluxEmprunt(modele: ModeleStrategique, emprunt: EmpruntStrategique, fin: Date): FluxStrategique[] {
  if (!estDateValide(emprunt.dateVersement)) return [];
  const flux: FluxStrategique[] = [];
  const base = { modeleId: modele.id, origineId: emprunt.id };
  if (parseDateISO(emprunt.dateVersement) <= fin) {
    flux.push({ ...base, nature: "emprunt_versement", libelle: `${emprunt.libelle} — versement`, date: emprunt.dateVersement, montant: emprunt.montant });
  }
  for (const echeance of echeancierEmprunt(emprunt)) {
    if (parseDateISO(echeance.date) > fin) break;
    if (echeance.interets > 0) flux.push({ ...base, nature: "emprunt_interets", libelle: `${emprunt.libelle} — intérêts`, date: echeance.date, montant: -echeance.interets });
    if (echeance.capital > 0) flux.push({ ...base, nature: "emprunt_capital", libelle: `${emprunt.libelle} — capital`, date: echeance.date, montant: -echeance.capital });
  }
  return flux;
}

// ------------------------------------------------------------------------------------------------
// Lecture d'un modèle seul (sans scénario) et indicateurs
// ------------------------------------------------------------------------------------------------

/**
 * Flux de trésorerie d'un modèle calculé seul (Activité actuelle sans scénario, ou scénario sur sa
 * référence), de ses premières dates jusqu'à `fin` incluse, quel que soit son statut.
 */
export function fluxDuModele(modele: ModeleStrategique, fin: Date, reference: ResultatModele | null = null): FluxStrategique[] {
  const borne = toISODate(fin);
  return calculerModele(modele, { fin, reference }).flux.filter((f) => f.date <= borne);
}

/** Niveau de BFR d'un résultat à une date (BFR de départ + variations jusqu'à cette date incluse). */
export function niveauBfrResultat(resultat: ResultatModele, date: string): number {
  if (!resultat.bfr) return 0;
  const variations = resultat.bfr.variations.filter((v) => v.date <= date).reduce((acc, v) => acc - v.montant, 0);
  return arrondirCentimes(resultat.bfr.depart + variations);
}

/** Niveau de BFR d'un modèle calculé seul. */
export function niveauBfr(modele: ModeleStrategique, date: string): number {
  return niveauBfrResultat(calculerModele(modele, { fin: parseDateISO(date) }), date);
}

/** Capital restant dû sur les emprunts du modèle à une date (0 avant versement). */
export function detteRestante(modele: ModeleStrategique, date: string): number {
  const borne = parseDateISO(date);
  let total = 0;
  for (const emprunt of modele.emprunts) {
    if (!estDateValide(emprunt.dateVersement) || parseDateISO(emprunt.dateVersement) > borne) continue;
    let restant = emprunt.montant;
    for (const echeance of echeancierEmprunt(emprunt)) {
      if (parseDateISO(echeance.date) > borne) break;
      restant = echeance.capitalRestant;
    }
    total += restant;
  }
  return arrondirCentimes(total);
}

/** Le modèle porte-t-il au moins une hypothèse ? (Activité actuelle « configurée ».) */
export function modeleRenseigne(modele: ModeleStrategique | undefined): boolean {
  return !!modele && (modele.lignes.length > 0 || modele.emprunts.length > 0);
}

/** Lignes dont dépend une ligne (sources, répartition), dans son modèle. */
export function dependancesLigne(ligne: LigneStrategique, modele: ModeleStrategique): string[] {
  const ids: string[] = [];
  if (ligne.repartitionRef) ids.push(ligne.repartitionRef);
  if (ligne.mode === "calcule" && ligne.sources && ligne.sources.perimetre === "modele") {
    if (ligne.sources.type === "ca_total") ids.push(...modele.lignes.filter((l) => estLigneCa(l) && l.id !== ligne.id).map((l) => l.id));
    else ids.push(...ligne.sources.ids);
  }
  return ids;
}

/** Premier cycle de dépendances du modèle, sous forme de libellés (A → B → A), ou null. */
export function cycleDependances(modele: ModeleStrategique): string[] | null {
  const parId = new Map(modele.lignes.map((l) => [l.id, l]));
  const etat = new Map<string, "encours" | "fait">();
  const pile: string[] = [];
  let trouve: string[] | null = null;
  const visiter = (id: string): boolean => {
    if (etat.get(id) === "fait") return false;
    if (etat.get(id) === "encours") {
      trouve = [...pile.slice(pile.indexOf(id)), id];
      return true;
    }
    const ligne = parId.get(id);
    if (!ligne) return false;
    etat.set(id, "encours");
    pile.push(id);
    // Une ligne de CA calculée sur le CA total dépend d'elle-même.
    if (ligne.mode === "calcule" && ligne.sources?.perimetre === "modele" && ligne.sources.type === "ca_total" && estLigneCa(ligne)) {
      trouve = [id, id];
      return true;
    }
    for (const dep of dependancesLigne(ligne, modele)) if (visiter(dep)) return true;
    pile.pop();
    etat.set(id, "fait");
    return false;
  };
  for (const ligne of modele.lignes) if (visiter(ligne.id)) break;
  if (!trouve) return null;
  return (trouve as string[]).map((id) => {
    const l = parId.get(id);
    return l?.libelle.trim() || "(sans libellé)";
  });
}

// ------------------------------------------------------------------------------------------------
// Dépendances entre périmètres (Activité actuelle ↔ scénarios, scénario ↔ scénario)
// ------------------------------------------------------------------------------------------------

/** Lignes, de tout modèle, dont dépend une ligne (bases, répartition, CA modifié). */
export function referencesLigne(ligne: LigneStrategique, modele: ModeleStrategique, activite: ModeleStrategique | null): string[] {
  const ids: string[] = [];
  if (ligne.repartitionRef) ids.push(ligne.repartitionRef);
  const caDe = (m: ModeleStrategique | null) => (m ? m.lignes.filter((l) => estLigneCa(l) && l.id !== ligne.id).map((l) => l.id) : []);
  if (ligne.mode === "calcule" && ligne.sources) {
    if (ligne.sources.type === "lignes") ids.push(...ligne.sources.ids);
    else ids.push(...caDe(ligne.sources.perimetre === "activite" ? activite : modele));
  }
  if (ligne.cible && ligne.cible !== "aucune") ids.push(...(ligne.cible.type === "lignes" ? ligne.cible.ids : caDe(activite)));
  return ids;
}

/** Premier cycle de dépendances de la société, toutes lignes confondues (A → B → A), ou null. */
export function cycleSociete(modeles: ModeleStrategique[]): string[] | null {
  const activite = modeles.find((m) => m.type === "activite") ?? null;
  const proprietaire = new Map<string, { ligne: LigneStrategique; modele: ModeleStrategique }>();
  for (const m of modeles) for (const l of m.lignes) proprietaire.set(l.id, { ligne: l, modele: m });
  const etat = new Map<string, "encours" | "fait">();
  const pile: string[] = [];
  let trouve: string[] | null = null;
  const visiter = (id: string): boolean => {
    if (etat.get(id) === "fait") return false;
    if (etat.get(id) === "encours") {
      trouve = [...pile.slice(pile.indexOf(id)), id];
      return true;
    }
    const p = proprietaire.get(id);
    if (!p) return false;
    etat.set(id, "encours");
    pile.push(id);
    for (const dep of referencesLigne(p.ligne, p.modele, activite)) if (visiter(dep)) return true;
    pile.pop();
    etat.set(id, "fait");
    return false;
  };
  for (const id of proprietaire.keys()) if (visiter(id)) break;
  if (!trouve) return null;
  return (trouve as string[]).map((id) => proprietaire.get(id)?.ligne.libelle.trim() || "(sans libellé)");
}

/**
 * Scénarios dont un scénario utilise la CONTRIBUTION (bases de ses lignes et de son BFR ; une
 * répartition n'emprunte qu'un profil). Sert à l'ordre de calcul.
 */
export function scenariosRequis(scenario: ModeleStrategique, modeles: ModeleStrategique[]): Set<string> {
  const proprietaire = new Map<string, ModeleStrategique>();
  for (const m of modeles) for (const l of m.lignes) proprietaire.set(l.id, m);
  const ids = [...scenario.lignes.flatMap((l) => (l.mode === "calcule" && l.sources?.type === "lignes" ? l.sources.ids : [])), ...(scenario.bfr?.sources.type === "lignes" ? scenario.bfr.sources.ids : [])];
  const requis = new Set<string>();
  for (const id of ids) {
    const m = proprietaire.get(id);
    if (m && m.type === "scenario" && m.id !== scenario.id) requis.add(m.id);
  }
  return requis;
}

/** Deux scénarios (ou plus) qui s'appuient l'un sur l'autre : aucun ordre de calcul possible. */
export function cycleScenarios(modeles: ModeleStrategique[]): string[] | null {
  const scenarios = modeles.filter((m) => m.type === "scenario");
  const requis = new Map(scenarios.map((s) => [s.id, scenariosRequis(s, modeles)]));
  const etat = new Map<string, "encours" | "fait">();
  const pile: string[] = [];
  let trouve: string[] | null = null;
  const visiter = (id: string): boolean => {
    if (etat.get(id) === "fait") return false;
    if (etat.get(id) === "encours") {
      trouve = [...pile.slice(pile.indexOf(id)), id];
      return true;
    }
    etat.set(id, "encours");
    pile.push(id);
    for (const dep of requis.get(id) ?? []) if (visiter(dep)) return true;
    pile.pop();
    etat.set(id, "fait");
    return false;
  };
  for (const s of scenarios) if (visiter(s.id)) break;
  if (!trouve) return null;
  return (trouve as string[]).map((id) => scenarios.find((s) => s.id === id)?.nom.trim() || "sans nom");
}
