import { ajouterMois, estDateValide, genererOccurrencesRecurrentes, parseDateISO, toISODate } from "./dates";
import { montantMoisSaisonnalise, repartitionUniforme } from "./saisonnalite";

// Moteur stratégique (offre Pilotage) : transforme les HYPOTHÈSES d'un modèle (Activité actuelle ou
// scénario) en flux mensuels datés. Aucune règle de consolidation ici (frontière J+180, statuts,
// scénarios actifs) : voir lib/strategieConsolidation.ts, seul endroit qui décide quels flux comptent.
//
// Briques, toutes réutilisées de Futur :
//  - ligne annuelle : un montant par année civile, réparti par mois comme une Rentrée régulière
//    saisonnalisée (montantMoisSaisonnalise, 1/12 par défaut) ; une occurrence par mois, ancrée sur
//    le jour de la date de début (genererOccurrencesRecurrentes, fréquence mensuelle) — même
//    convention de datation que les Rentrées régulières et les Charges fixes ;
//  - ligne calculée B = A × x : un seul niveau, la source n'est jamais elle-même calculée (même règle
//    que les Charges calculées), occurrences aux dates de la source ;
//  - ligne ponctuelle : un montant à une date ;
//  - BFR en % d'une ligne d'entrée annuelle : seule la VARIATION du BFR touche la trésorerie ;
//  - emprunt à taux fixe : versement, différé (intérêts seuls), échéances constantes.

export type DirectionLigne = "entree" | "sortie";
export type ModeLigne = "annuel" | "calcule" | "ponctuel";

export interface LigneStrategique {
  id: string;
  direction: DirectionLigne;
  libelle: string;
  mode: ModeLigne;
  // annuel : première occurrence (son jour ancre les suivantes) ; ponctuel : date du flux.
  dateDebut: string | null;
  dateFin: string | null; // annuel seulement ; null = sans fin
  montantsAnnuels: Record<string, number> | null; // annuel : { "2027": 300000, ... }
  ponderations: number[] | null; // annuel : 12 poids (total 100 %) ; null = uniforme
  montant: number | null; // ponctuel
  sourceId: string | null; // calcule
  taux: number | null; // calcule : %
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
  sourceId: string; // ligne d'entrée annuelle du modèle
  taux: number; // BFR / CA, en %
  // BFR de départ (fin de l'année précédant la première année de la ligne). null = constaté au même
  // taux sur la première année (activité existante) ; 0 = nouvelle activité.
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
}

export type NatureFluxStrategique = "entree" | "sortie" | "bfr" | "emprunt_versement" | "emprunt_capital" | "emprunt_interets";

export interface FluxStrategique {
  modeleId: string;
  origineId: string; // ligne, emprunt, ou modèle (BFR)
  nature: NatureFluxStrategique;
  libelle: string;
  date: string; // YYYY-MM-DD
  montant: number; // signé : + entrée de trésorerie, − sortie
}

function arrondirCentimes(montant: number): number {
  return Math.round(montant * 100) / 100;
}

function montantAnnuel(ligne: LigneStrategique, annee: number): number {
  const valeur = ligne.montantsAnnuels?.[String(annee)];
  return typeof valeur === "number" && Number.isFinite(valeur) ? valeur : 0;
}

function ponderationsEffectives(ligne: LigneStrategique): number[] {
  return ligne.ponderations ?? repartitionUniforme();
}

/** Dates des occurrences mensuelles d'une ligne annuelle, de sa date de début jusqu'à `fin`. */
function occurrencesAnnuelles(ligne: LigneStrategique, fin: Date): Date[] {
  if (ligne.mode !== "annuel" || !estDateValide(ligne.dateDebut)) return [];
  return genererOccurrencesRecurrentes(ligne.dateDebut, "mensuel", ligne.dateFin, fin);
}

/** Montant (positif) d'une ligne annuelle pour l'occurrence du mois de `date`. null = indisponible. */
export function montantMensuelLigneAnnuelle(ligne: LigneStrategique, date: Date): number | null {
  const annuel = montantAnnuel(ligne, date.getFullYear());
  if (annuel === 0) return 0;
  return montantMoisSaisonnalise({ montantAnnuel: annuel, ponderationsMensuelles: ponderationsEffectives(ligne) }, date.getMonth());
}

function signe(direction: DirectionLigne, montant: number): number {
  return direction === "entree" ? montant : -montant;
}

/** Flux (positifs, non signés) d'une ligne non calculée, datés, jusqu'à `fin`. */
function fluxBrutsLigne(ligne: LigneStrategique, fin: Date): { date: Date; montant: number }[] {
  if (ligne.mode === "ponctuel") {
    if (!estDateValide(ligne.dateDebut) || ligne.montant === null) return [];
    const date = parseDateISO(ligne.dateDebut);
    return date <= fin && ligne.montant > 0 ? [{ date, montant: ligne.montant }] : [];
  }
  if (ligne.mode !== "annuel") return [];
  const flux: { date: Date; montant: number }[] = [];
  for (const date of occurrencesAnnuelles(ligne, fin)) {
    const montant = montantMensuelLigneAnnuelle(ligne, date);
    if (montant !== null && montant > 0) flux.push({ date, montant });
  }
  return flux;
}

/** BFR cible en fin d'année civile (taux × montant annuel de la ligne source). */
function bfrFinAnnee(ligne: LigneStrategique, bfr: BfrStrategique, annee: number): number {
  return (bfr.taux / 100) * montantAnnuel(ligne, annee);
}

function bfrDepart(ligne: LigneStrategique, bfr: BfrStrategique): number {
  if (!estDateValide(ligne.dateDebut)) return 0;
  const premiereAnnee = parseDateISO(ligne.dateDebut).getFullYear();
  return bfr.initial ?? bfrFinAnnee(ligne, bfr, premiereAnnee);
}

/**
 * Variations mensuelles du BFR. Le BFR suit la progression mensuelle du CA de la ligne source : la
 * variation annuelle (BFR fin d'année − BFR fin d'année précédente) est répartie selon les mêmes
 * poids mensuels que le CA, aux mêmes dates. Un CA qui monte consomme du cash (flux négatif), un CA
 * qui baisse en libère. Jamais une dépense annuelle répétée.
 */
function fluxBfr(modele: ModeleStrategique, fin: Date): FluxStrategique[] {
  const bfr = modele.bfr;
  if (!bfr) return [];
  const ligne = modele.lignes.find((l) => l.id === bfr.sourceId);
  if (!ligne || ligne.mode !== "annuel" || ligne.direction !== "entree" || !estDateValide(ligne.dateDebut)) return [];
  const premiereAnnee = parseDateISO(ligne.dateDebut).getFullYear();
  const poids = ponderationsEffectives(ligne);
  const totalPoids = poids.reduce((a, p) => a + p, 0);
  if (totalPoids <= 0) return [];
  const flux: FluxStrategique[] = [];
  // Niveau cumulé arrondi, puis différence entre deux niveaux : la somme des variations d'une année
  // vaut exactement la variation annuelle (pas de dérive d'arrondi mois par mois).
  let anneeCourante = -1;
  let poidsCumules = 0;
  let niveauPrecedent = 0;
  for (const date of occurrencesAnnuelles(ligne, fin)) {
    const annee = date.getFullYear();
    const depart = annee === premiereAnnee ? bfrDepart(ligne, bfr) : bfrFinAnnee(ligne, bfr, annee - 1);
    if (annee !== anneeCourante) {
      anneeCourante = annee;
      poidsCumules = 0;
      niveauPrecedent = arrondirCentimes(depart);
    }
    poidsCumules += poids[date.getMonth()];
    const niveau = arrondirCentimes(depart + (bfrFinAnnee(ligne, bfr, annee) - depart) * (poidsCumules / totalPoids));
    const montant = arrondirCentimes(-(niveau - niveauPrecedent));
    niveauPrecedent = niveau;
    if (montant !== 0) {
      flux.push({ modeleId: modele.id, origineId: modele.id, nature: "bfr", libelle: `Variation du BFR — ${ligne.libelle}`, date: toISODate(date), montant });
    }
  }
  return flux;
}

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

/**
 * Tous les flux d'un modèle, de ses premières dates jusqu'à `fin` (incluse), quel que soit son
 * statut : la sélection (scénario actif, frontière J+180, Planifié / En exécution) appartient à
 * lib/strategieConsolidation.ts.
 */
export function fluxDuModele(modele: ModeleStrategique, fin: Date): FluxStrategique[] {
  const flux: FluxStrategique[] = [];
  const parId = new Map(modele.lignes.map((l) => [l.id, l]));

  for (const ligne of modele.lignes) {
    if (ligne.mode === "calcule") {
      const source = ligne.sourceId ? parId.get(ligne.sourceId) : undefined;
      // Un seul niveau : une source calculée (ou absente) ne produit rien.
      if (!source || source.mode === "calcule" || source.id === ligne.id || ligne.taux === null) continue;
      for (const brut of fluxBrutsLigne(source, fin)) {
        const montant = arrondirCentimes((brut.montant * ligne.taux) / 100);
        if (montant !== 0) flux.push({ modeleId: modele.id, origineId: ligne.id, nature: ligne.direction, libelle: ligne.libelle, date: toISODate(brut.date), montant: signe(ligne.direction, montant) });
      }
      continue;
    }
    for (const brut of fluxBrutsLigne(ligne, fin)) {
      flux.push({ modeleId: modele.id, origineId: ligne.id, nature: ligne.direction, libelle: ligne.libelle, date: toISODate(brut.date), montant: signe(ligne.direction, brut.montant) });
    }
  }

  flux.push(...fluxBfr(modele, fin));
  for (const emprunt of modele.emprunts) flux.push(...fluxEmprunt(modele, emprunt, fin));
  return flux;
}

/** Niveau de BFR du modèle à une date (BFR de départ + variations jusqu'à cette date incluse). */
export function niveauBfr(modele: ModeleStrategique, date: string): number {
  const bfr = modele.bfr;
  if (!bfr) return 0;
  const ligne = modele.lignes.find((l) => l.id === bfr.sourceId);
  if (!ligne) return 0;
  const variations = fluxBfr(modele, parseDateISO(date)).reduce((acc, f) => acc - f.montant, 0);
  return arrondirCentimes(bfrDepart(ligne, bfr) + variations);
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
