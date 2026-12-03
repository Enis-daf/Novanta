import { dateEffectiveFactureFournisseur, dateEffectiveProjection, genererOccurrencesRecurrentes } from "./cash-engine";
import { ajouterJours, estDateValide, parseDateISO } from "./dates";
import { montantOccurrenceChargeFixe } from "./montantCalcule";
import { montantOccurrenceRentreeReguliere } from "./saisonnalite";
import { estOccurrenceRemplacee, Remplacements } from "./remplacementsOccurrences";
import { estPrevisionnelleActive, FacturePrevisionnelle } from "./facturesPrevisionnelles";
import {
  AutreDepense,
  ChargeFixe,
  FactureClient,
  FactureFournisseur,
  Financement,
  RentreeReguliere,
} from "./types";

export interface MoisSynthese {
  cle: string; // "2026-08"
  libelle: string; // "Août"
}

export interface LigneSynthese {
  libelle: string;
  montantsParMois: number[]; // aligné avec ResultatSyntheseMensuelle.mois
  total: number;
}

export interface ResultatSyntheseMensuelle {
  mois: MoisSynthese[];
  lignes: LigneSynthese[];
}

export interface ParametresSyntheseMensuelle {
  dateReleve: string;
  horizonJours: number;
  facturesClients: FactureClient[];
  facturesFournisseurs: FactureFournisseur[];
  chargesFixes: ChargeFixe[];
  autresDepenses: AutreDepense[];
  financements: Financement[];
  rentreesRegulieres: RentreeReguliere[];
  // Factures prévisionnelles : mêmes règles que le moteur (À facturer seulement). Absent = aucune.
  facturesPrevisionnelles?: FacturePrevisionnelle[];
  // Occurrences de Charges fixes remplacées par une facture fournisseur (rapprochement confirmé) :
  // elles ne génèrent aucun flux, la facture portant seule la dépense. Absent = aucun remplacement.
  remplacements?: Remplacements;
  // Flux des scénarios stratégiques actifs Planifiés de la fenêtre (mêmes flux que la courbe, voir
  // ParametresProjectionCash.fluxComplementaires). Ligne affichée seulement s'il y en a.
  fluxScenarios?: readonly { date: string; montant: number }[];
}

const NOMS_MOIS_COURTS = [
  "Janv.",
  "Févr.",
  "Mars",
  "Avr.",
  "Mai",
  "Juin",
  "Juil.",
  "Août",
  "Sept.",
  "Oct.",
  "Nov.",
  "Déc.",
];

interface Occurrence {
  date: Date;
  montant: number;
}

function clefMois(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function moisCouverts(debut: Date, fin: Date): MoisSynthese[] {
  const mois: MoisSynthese[] = [];
  let curseur = new Date(debut.getFullYear(), debut.getMonth(), 1);
  const dernierMois = new Date(fin.getFullYear(), fin.getMonth(), 1);
  while (curseur <= dernierMois) {
    mois.push({ cle: clefMois(curseur), libelle: NOMS_MOIS_COURTS[curseur.getMonth()] });
    curseur = new Date(curseur.getFullYear(), curseur.getMonth() + 1, 1);
  }
  return mois;
}

function dansHorizon(date: Date, debut: Date, fin: Date): boolean {
  return date >= debut && date <= fin;
}

function agreger(occurrences: Occurrence[], mois: MoisSynthese[]): LigneSynthese["montantsParMois"] {
  const parCle = new Map<string, number>();
  for (const { date, montant } of occurrences) {
    const cle = clefMois(date);
    parCle.set(cle, (parCle.get(cle) ?? 0) + montant);
  }
  return mois.map((m) => parCle.get(m.cle) ?? 0);
}

function ligne(libelle: string, occurrences: Occurrence[], mois: MoisSynthese[]): LigneSynthese {
  const montantsParMois = agreger(occurrences, mois);
  const total = montantsParMois.reduce((acc, v) => acc + v, 0);
  return { libelle, montantsParMois, total };
}

function occurrencesFacturesClients(factures: FactureClient[], debut: Date, fin: Date): Occurrence[] {
  const res: Occurrence[] = [];
  for (const f of factures) {
    if (f.litigieuse || f.payee) continue;
    if (!estDateValide(f.dateEncaissementAnticipee)) continue;
    const date = parseDateISO(f.dateEncaissementAnticipee);
    if (!dansHorizon(date, debut, fin)) continue;
    res.push({ date, montant: f.montant });
  }
  return res;
}

function occurrencesFacturesPrevisionnelles(previsions: FacturePrevisionnelle[], debut: Date, fin: Date): Occurrence[] {
  const res: Occurrence[] = [];
  for (const p of previsions) {
    if (!estPrevisionnelleActive(p)) continue; // rapprochée : la vraie facture compte seule
    if (!estDateValide(p.dateEncaissementPrevue)) continue;
    const date = parseDateISO(p.dateEncaissementPrevue);
    if (!dansHorizon(date, debut, fin)) continue;
    res.push({ date, montant: p.montant });
  }
  return res;
}

function occurrencesFacturesFournisseurs(factures: FactureFournisseur[], dateReleve: string, debut: Date, fin: Date): Occurrence[] {
  const res: Occurrence[] = [];
  for (const f of factures) {
    if (f.litigieuse || f.payee) continue;
    // Même date que le moteur : une facture en retard compte au premier jour de la projection.
    const dateEffective = dateEffectiveFactureFournisseur(f, dateReleve);
    if (!estDateValide(dateEffective)) continue;
    const date = parseDateISO(dateEffective);
    if (!dansHorizon(date, debut, fin)) continue;
    res.push({ date, montant: -f.montant });
  }
  return res;
}

function occurrencesFinancements(financements: Financement[], debut: Date, fin: Date): Occurrence[] {
  const res: Occurrence[] = [];
  for (const f of financements) {
    if (f.verse) continue;
    if (!estDateValide(f.dateEncaissementPrevue)) continue;
    const date = parseDateISO(f.dateEncaissementPrevue);
    if (!dansHorizon(date, debut, fin)) continue;
    res.push({ date, montant: f.montant });
  }
  return res;
}

function occurrencesAutresDepenses(depenses: AutreDepense[], dateReleve: string, debut: Date, fin: Date): Occurrence[] {
  const res: Occurrence[] = [];
  for (const d of depenses) {
    // Facturée et Payée sont deux raisons distinctes d'exclusion, comportement identique.
    if (d.facturee || d.payee) continue;
    // Même date que le moteur : une dépense en retard compte au premier jour de la projection.
    const dateEffective = dateEffectiveProjection(d.datePrevue, dateReleve);
    if (!estDateValide(dateEffective)) continue;
    const date = parseDateISO(dateEffective);
    if (!dansHorizon(date, debut, fin)) continue;
    res.push({ date, montant: -d.montant });
  }
  return res;
}

function occurrencesRentreesRegulieres(rentrees: RentreeReguliere[], debut: Date, fin: Date): Occurrence[] {
  const res: Occurrence[] = [];
  for (const r of rentrees) {
    for (const occ of genererOccurrencesRecurrentes(r.dateDebut, r.frequence, r.dateFin, fin)) {
      if (!dansHorizon(occ, debut, fin)) continue;
      const montant = montantOccurrenceRentreeReguliere(r, occ);
      if (montant === null) continue; // profil de saisonnalité indisponible : occurrence exclue
      res.push({ date: occ, montant });
    }
  }
  return res;
}

function occurrencesChargesFixes(
  charges: ChargeFixe[],
  rentreesRegulieres: RentreeReguliere[],
  debut: Date,
  fin: Date,
  remplacements?: Remplacements
): Occurrence[] {
  const res: Occurrence[] = [];
  for (const c of charges) {
    if (c.aCouper) continue;
    const occurrencesCharge = genererOccurrencesRecurrentes(c.datePrevue, c.recurrence, c.dateFin, fin);
    occurrencesCharge.forEach((occ, index) => {
      if (!dansHorizon(occ, debut, fin)) return;
      if (estOccurrenceRemplacee(remplacements, c.id, occ)) return; // la facture porte seule la dépense
      const precedente = index > 0 ? occurrencesCharge[index - 1] : null;
      const montant = montantOccurrenceChargeFixe(c, occ, precedente, charges, rentreesRegulieres, fin, remplacements);
      if (montant === null) return; // source indisponible : occurrence exclue
      res.push({ date: occ, montant: -montant });
    });
  }
  return res;
}

/**
 * Synthèse mensuelle en lecture seule, calculée côté interface à partir des mêmes
 * données que le moteur de calcul, mais indépendamment de celui-ci (aucun effet sur
 * calculerProjectionCash, les KPIs ou la courbe).
 */
export function calculerSyntheseMensuelle(params: ParametresSyntheseMensuelle): ResultatSyntheseMensuelle {
  const {
    dateReleve,
    horizonJours,
    facturesClients,
    facturesFournisseurs,
    chargesFixes,
    autresDepenses,
    financements,
    rentreesRegulieres,
    facturesPrevisionnelles = [],
    remplacements,
    fluxScenarios = [],
  } = params;

  if (!estDateValide(dateReleve)) {
    return { mois: [], lignes: [] };
  }

  const debut = parseDateISO(dateReleve);
  const fin = ajouterJours(debut, horizonJours);
  const mois = moisCouverts(debut, fin);

  const lignes: LigneSynthese[] = [
    ligne("Factures clients", occurrencesFacturesClients(facturesClients, debut, fin), mois),
    ligne("Factures prévisionnelles", occurrencesFacturesPrevisionnelles(facturesPrevisionnelles, debut, fin), mois),
    ligne("Rentrées régulières", occurrencesRentreesRegulieres(rentreesRegulieres, debut, fin), mois),
    ligne("Financements", occurrencesFinancements(financements, debut, fin), mois),
    ligne("Factures fournisseurs", occurrencesFacturesFournisseurs(facturesFournisseurs, dateReleve, debut, fin), mois),
    ligne("Charges fixes", occurrencesChargesFixes(chargesFixes, rentreesRegulieres, debut, fin, remplacements), mois),
    ligne("Autres dépenses", occurrencesAutresDepenses(autresDepenses, dateReleve, debut, fin), mois),
  ];
  const occurrencesScenarios = fluxScenarios
    .filter((f) => estDateValide(f.date) && parseDateISO(f.date) >= debut && parseDateISO(f.date) <= fin)
    .map((f) => ({ date: parseDateISO(f.date), montant: f.montant }));
  if (occurrencesScenarios.length > 0) lignes.push(ligne("Scénarios planifiés", occurrencesScenarios, mois));

  return { mois, lignes };
}
