import { parseDateISO } from "./dates";
import { moisHorizon } from "./strategieConsolidation";
import type { LigneStrategique, ModeleStrategique } from "./strategieMoteur";

// Règles d'écran du Long terme (libellés, valeurs par défaut des nouvelles saisies).
// Aucun calcul de trésorerie ici : voir lib/strategieConsolidation.ts.

export const HORIZON_SAISIE_MOIS = 60;

export const LIBELLES_HORIZON: Record<number, string> = { 12: "1 an", 36: "3 ans", 60: "5 ans" };

export const EXPLICATION_SCENARIO =
  "Sur les 180 prochains jours, Futur représente toute la trésorerie : saisissez-y les flux opérationnels du projet. Au-delà, les hypothèses du scénario prennent le relais.";

/**
 * Phrase qui dit ce que fait réellement une ligne calculée (le cumul d'un récurrent n'est jamais
 * implicite). `base` : libellé de la base de calcul, déjà formulé (« du CA total »…).
 */
export function explicationCalculee(ligne: LigneStrategique, base: string): string {
  const taux = typeof ligne.taux === "number" && Number.isFinite(ligne.taux) ? ligne.taux : 0;
  const coef = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(taux) / 100);
  const pct = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(taux);
  const lissee = ligne.repartition === "lissee";
  if (ligne.decalage === "recurrent") {
    const objet = ligne.direction === "entree" ? "de revenu récurrent annuel" : "de dépense récurrente annuelle";
    return `Chaque euro ${base} génère ${coef} € ${objet} à partir de l'année suivante, qui s'ajoute d'année en année (récurrent acquis), réparti à parts égales sur les mois.`;
  }
  if (ligne.decalage === "annee_suivante") {
    return lissee
      ? `Chaque année : ${pct} % ${base} de l'année précédente, à parts égales sur les douze mois.`
      : `Chaque mois : ${pct} % ${base} du même mois de l'année précédente.`;
  }
  return lissee
    ? `Chaque année : ${pct} % ${base} de l'année, à parts égales sur les mois où la base existe.`
    : `Chaque mois : ${pct} % ${base} du même mois.`;
}

export const AVERTISSEMENT_ACTIVITE = "Projection long terme incomplète — renseignez l'Activité actuelle.";

const FORMAT_MOIS = new Intl.DateTimeFormat("fr-FR", { month: "short", year: "numeric" });

/** "2028-09" → "sept. 2028". */
export function libelleMois(cle: string | null): string {
  if (!cle) return "—";
  const [annee, mois] = cle.split("-").map(Number);
  return FORMAT_MOIS.format(new Date(annee, mois - 1, 1));
}

/** Années saisissables : toutes celles touchées par l'horizon le plus long (5 ans). */
export function anneesSaisie(dateDepart: string): number[] {
  const mois = moisHorizon(dateDepart, HORIZON_SAISIE_MOIS);
  const premiere = Number(mois[0].cle.slice(0, 4));
  const derniere = Number(mois[mois.length - 1].cle.slice(0, 4));
  return Array.from({ length: derniere - premiere + 1 }, (_, i) => premiere + i);
}

/** Premier jour du mois suivant dateDepart : date de début proposée pour une nouvelle ligne. */
export function dateDebutParDefaut(dateDepart: string): string {
  const d = parseDateISO(dateDepart);
  const suivant = new Date(d.getFullYear(), d.getMonth() + 1, 1);
  return `${suivant.getFullYear()}-${String(suivant.getMonth() + 1).padStart(2, "0")}-01`;
}

function identifiant(): string {
  return crypto.randomUUID();
}

export function nouvelleLigne(direction: LigneStrategique["direction"], dateDepart: string): LigneStrategique {
  return {
    id: identifiant(),
    direction,
    libelle: "",
    mode: "annuel",
    dateDebut: dateDebutParDefaut(dateDepart),
    dateFin: null,
    nature: direction === "entree" ? "ca" : null,
    modeMontants: "saisie",
    montantsAnnuels: {},
    croissance: null,
    ponderations: null,
    repartitionRef: null,
    montant: null,
    sources: null,
    taux: null,
    decalage: "meme_periode",
    repartition: null,
    montantInitial: null,
    etage: null,
    cible: null,
  };
}

export function nouveauModele(type: ModeleStrategique["type"], position: number): ModeleStrategique {
  return {
    id: identifiant(),
    type,
    nom: type === "activite" ? "Activité actuelle" : "",
    actif: true,
    // Sans effet depuis l'itération 3 (tous les scénarios suivent la même règle) ; l'Activité
    // actuelle garde la valeur historique attendue par la base.
    statut: type === "activite" ? "planifie" : "en_execution",
    lignes: [],
    emprunts: [],
    bfr: null,
    position,
  };
}

export function nouvelEmprunt(dateDepart: string) {
  return { id: identifiant(), libelle: "", montant: 0, dateVersement: dateDebutParDefaut(dateDepart), tauxAnnuel: 0, dureeMois: 60, differeMois: 0 };
}

/**
 * Scénario : conséquence du choix « nouvelle » / « modifier » sur les dépendances, affichée dès la
 * création de la ligne (cas « Victoire du RN », 2026-12-15 : une baisse saisie en nouvelle source ne
 * touchait pas les COGS calculés sur le CA visé).
 */
export function explicationIntention(depense: boolean, modifier: boolean): string {
  if (depense)
    return modifier
      ? "Modifier une dépense existante : la variation est rattachée à la dépense choisie. Les lignes calculées sur elle qui suivent les modifications des scénarios (charges sociales, TVA…) sont recalculées ; celles dont le suivi est désactivé ne bougent pas."
      : "Nouvelle dépense : une charge distincte. Les dépenses existantes, et les lignes calculées sur elles (charges sociales, TVA…), ne changent pas.";
  return modifier
    ? "Modifier un CA existant : la variation est rattachée au CA choisi. Les lignes calculées sur lui qui suivent les modifications des scénarios (COGS, CA récurrent, BFR, TVA…) sont recalculées ; celles dont le suivi est désactivé ne bougent pas."
    : "Nouvelle source de CA : un CA distinct, compté dans le CA total. Les CA existants, et les lignes calculées sur eux (COGS, CA récurrent, BFR sur une ligne…), ne changent pas.";
}

/** Date de prise d'effet d'un scénario : ce qu'elle fait et ne fait pas. */
export function explicationDateEffet(dateEffet: string | null): string {
  const independante = "Indépendante de l'activation, de la création du scénario et des dates de démarrage de ses lignes ; la Situation de base n'est jamais modifiée.";
  return dateEffet
    ? `Aucun effet du scénario avant ${libelleMois(dateEffet.slice(0, 7))} : à partir de ce mois, ses lignes s'appliquent aux montants mensuels projetés (saisonnalité comprise). ${independante}`
    : `Effet dès le début de la période modélisée. ${independante}`;
}
