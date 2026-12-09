import { estDateValide } from "./dates";
import type { ExclusionFacture } from "./pastBfr";
import type { Periode } from "./pastTransactions";

/**
 * Chiffre d'affaires de l'exercice en cours, module Passé → Général — pur, sans réseau ni base.
 *
 * Lecture TRANSITOIRE, fondée sur les factures (pas sur les encaissements ni sur la comptabilité) :
 *
 *  - CA facturé à date HT : factures de vente Pennylane ÉMISES (date d'émission) entre le début de
 *    l'exercice et aujourd'hui, nettes de leurs avoirs. Le paiement n'entre pas en jeu.
 *  - CA certain — exercice HT : le CA facturé à date + les factures prévisionnelles de Futur encore
 *    « À facturer » dont la date de facturation prévue appartient à l'exercice. Jamais d'extrapolation.
 *
 * Source des factures : past_bfr_invoices (synchronisation Pennylane du module Passé, payées
 * comprises), déjà classées par lib/pastBfrPennylane.ts::exclusionClient. Rien n'est relu chez
 * Pennylane ici.
 *
 * Avoirs (représentation Pennylane constatée, voir lib/pastBfrPennylane.ts) :
 *  - un avoir client est un document distinct, de montant négatif, qui désigne la facture qu'il
 *    crédite (credited_invoice) ; la facture garde son montant d'origine ;
 *  - une facture intégralement créditée passe au statut « cancelled » : exclue (exclusion
 *    « annulee »), elle n'apporte rien, et son avoir n'est PAS déduit une seconde fois ;
 *  - une facture partiellement créditée reste émise : son avoir est déduit d'elle, quelle que soit
 *    la date de l'avoir. Contribution plancher 0 : un avoir ne rend jamais une facture négative ;
 *  - un avoir sans facture connue (aucun lien, ou facture absente de la synchronisation) se déduit à
 *    sa propre date d'émission, s'il appartient à la période.
 * Montant HT absent (sur la facture ou sur un de ses avoirs) : la facture n'est pas comptée, et elle
 * est dénombrée dans `facturesSansHt` — jamais un montant deviné.
 *
 * Factures prévisionnelles : leur montant est un montant de TRÉSORERIE (saisi TTC dans Futur, aucun
 * champ HT). Il est ramené en HT au rapport HT / TTC réel des factures de vente de l'organisation
 * (décision du 03/12/2026) : celles de l'exercice à date, sinon toutes celles synchronisées. Sans
 * aucune facture de référence, le CA certain est indisponible (jamais un taux de TVA supposé).
 * Anti-doublon : la règle de Futur, et elle seule (lib/facturesPrevisionnelles.ts::
 * estPrevisionnelleActive) — une prévisionnelle rapprochée d'une vraie facture ne compte plus.
 */

/** Facture de vente Pennylane, telle que stockée dans past_bfr_invoices (montants positifs). */
export interface FactureVenteCa {
  pennylaneId: string;
  dateEmission: string | null; // YYYY-MM-DD
  montantHt: number | null;
  montantTtc: number;
  exclusion: ExclusionFacture | null;
  factureAvoireeId: string | null; // avoir : la facture créditée
}

/** Facture prévisionnelle de Futur, réduite à ce qui compte ici. */
export interface PrevisionnelleCa {
  montant: number; // montant de trésorerie (TTC)
  dateFacturationPrevue: string; // YYYY-MM-DD ou ""
  rapprochee: boolean; // true : « Facturée », ne compte plus (estPrevisionnelleActive)
}

export interface CaFacture {
  montant: number;
  // Factures de la période non comptées faute de montant HT (facture ou avoir associé).
  facturesSansHt: number;
}

const dansPeriode = (date: string | null, debut: string, fin: string): date is string =>
  estDateValide(date) && date >= debut && date <= fin;

const arrondi = (n: number) => Math.round(n * 100) / 100;

/** Fin effective d'un « à date » : aujourd'hui, sans dépasser la fin de l'exercice. */
export function finADate(periode: Periode, aujourdhui: string): string {
  return aujourdhui < periode.fin ? aujourdhui : periode.fin;
}

/** CA facturé HT, net des avoirs, des factures émises entre `periode.debut` et `aujourdhui`. */
export function caFactureADate(factures: FactureVenteCa[], periode: Periode, aujourdhui: string): CaFacture {
  const fin = finADate(periode, aujourdhui);
  const parId = new Map(factures.filter((f) => f.exclusion !== "avoir").map((f) => [f.pennylaneId, f]));
  const avoirsParFacture = new Map<string, FactureVenteCa[]>();
  const avoirsIsoles: FactureVenteCa[] = [];
  for (const f of factures) {
    if (f.exclusion !== "avoir") continue;
    if (f.factureAvoireeId && parId.has(f.factureAvoireeId)) {
      const liste = avoirsParFacture.get(f.factureAvoireeId) ?? [];
      liste.push(f);
      avoirsParFacture.set(f.factureAvoireeId, liste);
    } else {
      avoirsIsoles.push(f);
    }
  }

  let montant = 0;
  let facturesSansHt = 0;
  for (const f of factures) {
    if (f.exclusion !== null || !dansPeriode(f.dateEmission, periode.debut, fin)) continue;
    const avoirs = avoirsParFacture.get(f.pennylaneId) ?? [];
    if (f.montantHt === null || avoirs.some((a) => a.montantHt === null)) {
      facturesSansHt++;
      continue;
    }
    const credite = avoirs.reduce((s, a) => s + (a.montantHt as number), 0);
    montant += Math.max(0, f.montantHt - credite);
  }
  for (const a of avoirsIsoles) {
    if (!dansPeriode(a.dateEmission, periode.debut, fin)) continue;
    if (a.montantHt === null) {
      facturesSansHt++;
      continue;
    }
    montant -= a.montantHt;
  }
  return { montant: arrondi(montant), facturesSansHt };
}

/**
 * Rapport HT / TTC réel des factures de vente émises : celles de la période à date, sinon toutes.
 * null sans facture de référence (ni montant HT, ni TTC positif).
 */
export function rapportHtTtc(factures: FactureVenteCa[], periode: Periode, aujourdhui: string): number | null {
  const fin = finADate(periode, aujourdhui);
  const rapport = (liste: FactureVenteCa[]) => {
    let ht = 0;
    let ttc = 0;
    for (const f of liste) {
      if (f.exclusion !== null || f.montantHt === null || f.montantTtc <= 0) continue;
      ht += f.montantHt;
      ttc += f.montantTtc;
    }
    return ttc > 0 ? ht / ttc : null;
  };
  return rapport(factures.filter((f) => dansPeriode(f.dateEmission, periode.debut, fin))) ?? rapport(factures);
}

/** Prévisionnelles encore « À facturer » dont la facturation prévue tombe dans l'exercice. */
export function previsionnellesDeLExercice(previsionnelles: PrevisionnelleCa[], periode: Periode): PrevisionnelleCa[] {
  return previsionnelles.filter((p) => !p.rapprochee && p.montant > 0 && dansPeriode(p.dateFacturationPrevue, periode.debut, periode.fin));
}

/**
 * CA certain — exercice HT. null quand une prévisionnelle doit être ramenée en HT sans rapport
 * HT / TTC disponible : jamais un total présenté comme certain sur une conversion supposée.
 */
export function caCertainExercice(
  facture: CaFacture,
  previsionnelles: PrevisionnelleCa[],
  factures: FactureVenteCa[],
  periode: Periode,
  aujourdhui: string
): number | null {
  const retenues = previsionnellesDeLExercice(previsionnelles, periode);
  if (retenues.length === 0) return facture.montant;
  const rapport = rapportHtTtc(factures, periode, aujourdhui);
  if (rapport === null) return null;
  const aEmettre = retenues.reduce((s, p) => s + p.montant, 0) * rapport;
  return arrondi(facture.montant + aEmettre);
}

// --- Contrat de la route /api/passe/chiffre-affaires ---------------------------------------------

export const LIBELLE_CA_FACTURE = "CA facturé à date";
export const SOURCE_CA_FACTURE = "Factures de vente dans Pennylane";
export const LIBELLE_CA_CERTAIN = "CA certain — exercice";
export const SOURCE_CA_CERTAIN = "Pennylane + factures prévisionnelles dans Novanta";

export interface ReponseChiffreAffaires {
  exercice: Periode;
  libelleExercice: string; // « Exercice 2026 » ou « Exercice 2026/2027 »
  // null : aucune facture Pennylane synchronisée — pas de zéro présenté comme un total.
  facture: CaFacture | null;
  // Absent : l'offre n'inclut pas Futur (aucune donnée Futur lue). null : indisponible.
  certain?: number | null;
}
