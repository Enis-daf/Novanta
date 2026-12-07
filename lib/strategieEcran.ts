import { parseDateISO } from "./dates";
import { moisHorizon } from "./strategieConsolidation";
import type { LigneStrategique, ModeleStrategique } from "./strategieMoteur";

// Règles d'écran des scénarios stratégiques (libellés, valeurs par défaut des nouvelles saisies).
// Aucun calcul de trésorerie ici : voir lib/strategieConsolidation.ts.

export const HORIZON_SAISIE_MOIS = 60;

export const LIBELLES_HORIZON: Record<number, string> = { 12: "1 an", 36: "3 ans", 60: "5 ans" };

export const EXPLICATIONS_STATUT = {
  planifie: "Les hypothèses du scénario sont ajoutées à la projection dès leur date de début.",
  en_execution:
    "Sur les 180 prochains jours, les données de Futur remplacent les hypothèses du scénario. Au-delà, les hypothèses long terme reprennent.",
} as const;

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
    montantInitial: null,
  };
}

export function nouveauModele(type: ModeleStrategique["type"], position: number): ModeleStrategique {
  return {
    id: identifiant(),
    type,
    nom: type === "activite" ? "Activité actuelle" : "",
    actif: true,
    statut: "planifie",
    lignes: [],
    emprunts: [],
    bfr: null,
    position,
  };
}

export function nouvelEmprunt(dateDepart: string) {
  return { id: identifiant(), libelle: "", montant: 0, dateVersement: dateDebutParDefaut(dateDepart), tauxAnnuel: 0, dureeMois: 60, differeMois: 0 };
}
