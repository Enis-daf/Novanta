import type { FluxProjete, SourceFlux } from "./cash-engine";
import { estDateValide } from "./dates";
import { estPrevisionnelleActive, FacturePrevisionnelle } from "./facturesPrevisionnelles";
import { classerDepense, CorrespondanceFutur, DepenseClassable } from "./futurPnl";
import { AjustementGestion, finDeMois, StockFinDeMois, TYPE_VARIATION_STOCK } from "./pastAdjustments";
import { EtagePnl, MappingCategorie, ventilerTransaction } from "./pastCategoryMapping";
import { caFactureADate, FactureVenteCa, rapportHtTtc } from "./pastChiffreAffaires";
import { calculerPnlEnBase, tauxParCategorie } from "./pastHtEstime";
import type { PastTransactionStockee } from "./pastTransactions";
import { dateFrontiere } from "./strategieConsolidation";
import { CleHorsPnl, DetailPnl, LIBELLES_HORS_PNL, LignePnl, PnlLongTerme } from "./strategiePnl";

/**
 * P&L CONTINU Passé / Futur / Long terme — couche de RESTITUTION, pure (aucun réseau, aucune base).
 *
 * Règle validée par le CPO (2026-12-10). Frontière ÉCONOMIQUE, distincte de celle de la trésorerie :
 *  - année de la date de départ (« année en cours ») : mois clos → Passé ; mois restant à courir →
 *    Futur. Un mois appartient à UNE source principale (découpage mensuel, jamais au jour) ;
 *  - années suivantes : P&L Long terme intégral (hypothèses + scénarios actifs), inchangé.
 * La trésorerie garde sa coordination (Futur jusqu'à J+180, puis Long terme) : rien ici ne la touche.
 *
 * Sources :
 *  - CA : factures de vente Pennylane à leur DATE D'ÉMISSION, montant HT initial net des avoirs
 *    (lib/pastChiffreAffaires.ts::caFactureADate), pour TOUS les mois de l'année — une facture
 *    connue n'est jamais perdue par le découpage. Mois Futur : + prévisionnelles actives à leur date
 *    de facturation prévue, ramenées en HT au rapport HT / TTC réel (convention existante). Les
 *    factures ouvertes de Futur ne sont pas reprises (déjà comptées à leur émission), ni les
 *    rentrées régulières (jamais rapprochées des factures : signalées).
 *  - Coûts des mois clos : P&L de trésorerie existant de Passé (étages de la correspondance), en
 *    lecture HT estimé (taux par catégorie ; sans taux : TTC, signalé). Mois de la date de départ :
 *    constaté bancaire jusqu'à la veille + flux de Futur (disjoints : Futur part de la date de départ).
 *  - Coûts des mois Futur : flux de la projection (factures fournisseurs, charges fixes après
 *    rapprochements, autres dépenses), classés par lib/futurPnl.ts::classerDepense. Sans étage :
 *    « À classer », hors EBITDA, jamais effacés.
 *  - Stocks : variation intégrée seulement si les DEUX bornes (fin N-1, fin du dernier mois clos)
 *    sont renseignées. Une valeur absente n'est jamais un zéro.
 *  - Encaissements classés en CA sans facture rattachée : NON intégrés (absence de double compte
 *    non démontrable automatiquement), montrés dans les limites.
 * Aucun ajustement artificiel : un mois non couvert reste à 0 et il est signalé.
 */

export type SourceMois = "passe" | "futur" | "non_couvert";
export type CategorieHybride = "ca" | "gross_margin" | "contribution_margin" | "ebitda" | "extra_pnl" | "a_classer";
export type EtageCoutConstate = "gross_margin" | "contribution_margin" | "ebitda" | "extra_pnl";

/** Un montant du P&L hybride, avec sa provenance (clé `passe:…` ou `futur:…`). */
export interface ContributionMois {
  categorie: CategorieHybride | CleHorsPnl;
  cle: string;
  libelle: string;
  mois: string; // YYYY-MM
  montant: number; // signe du P&L : CA +, coût −
}

// ------------------------------------------------------------------------------------------------
// Constat du Passé (calculé côté serveur, route /api/strategique/pnl-constate)
// ------------------------------------------------------------------------------------------------

export interface MoisConstate {
  mois: string; // YYYY-MM
  caFactures: number; // HT, factures émises dans le mois
  caEncaissements: number; // HT estimé, encaissements classés CA avant la date de départ (repli sans factures)
  facturesSansHt: number;
  // Transactions bancaires du mois, avant la date de départ (lecture HT estimé ; TVA et financement : TTC).
  etages: Record<EtageCoutConstate, number>;
  tva: number;
  financement: number;
  ajustements: { libelle: string; etage: EtagePnl; montant: number }[];
  nonMappees: number; // montant des transactions sans étage ou sans catégorie sur l'axe (exclues)
  sansTaux: number; // montant TTC des coûts dont la catégorie n'a pas de taux de TVA (restés TTC)
  caSansFacture: { montant: number; transactions: number }; // encaissements classés CA non rattachés
}

export type StockConstate =
  | { statut: "inclus"; montant: number; de: string; a: string }
  | { statut: "indisponible"; manquants: string[] }
  | { statut: "sans_objet" };

export interface ConstatPasse {
  annee: number;
  dateDepart: string;
  derniereDateBanque: string | null;
  // Factures : CA à la date d'émission. Encaissements : AUCUNE facture de vente synchronisée (import
  // Excel, Pennylane sans facturation…) — le CA est lu sur les encaissements classés CA (aucun double
  // compte possible) plutôt que présenté à zéro.
  sourceCa: "factures" | "encaissements";
  mois: MoisConstate[]; // les 12 mois de l'année
  stock: StockConstate;
  rapportHtTtc: number | null;
}

export type ReponsePnlConstate = { disponible: true; constat: ConstatPasse } | { disponible: false; raison: string };

const arrondir = (n: number) => Math.round(n * 100) / 100;
const moisDeLAnnee = (annee: number) => Array.from({ length: 12 }, (_, i) => `${annee}-${String(i + 1).padStart(2, "0")}`);
const moisPrecedent = (mois: string) => {
  const [a, m] = mois.split("-").map(Number);
  return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, "0")}`;
};

/** Mois clos de l'année (avant celui de la date de départ) couverts par la banque. */
function dernierMoisClos(annee: number, dateDepart: string, derniereDateBanque: string | null): string | null {
  if (!derniereDateBanque) return null;
  const limite = moisPrecedent(dateDepart.slice(0, 7));
  const fin = derniereDateBanque.slice(0, 7) < limite ? derniereDateBanque.slice(0, 7) : limite;
  return fin.startsWith(`${annee}-`) ? fin : null;
}

export interface EntreesConstat {
  dateDepart: string;
  transactions: PastTransactionStockee[]; // de l'année, toutes dates (filtrées ici)
  axeId: string | null;
  mappings: ReadonlyMap<string, MappingCategorie>;
  ajustements: AjustementGestion[];
  stocks: StockFinDeMois[];
  sansStock: boolean;
  facturesVente: FactureVenteCa[];
  // Transactions (id Novanta) reliées à un règlement de facture client.
  transactionsRegleesClient: ReadonlySet<string>;
  derniereDateBanque: string | null;
}

export function calculerConstatPasse(e: EntreesConstat): ConstatPasse {
  const annee = Number(e.dateDepart.slice(0, 4));
  const taux = tauxParCategorie(e.mappings);
  const avantDepart = e.transactions.filter((t) => t.transactionDate.startsWith(`${annee}-`) && t.transactionDate < e.dateDepart);
  const mois = moisDeLAnnee(annee).map((m): MoisConstate => {
    const duMois = avantDepart.filter((t) => t.transactionDate.startsWith(m));
    const pnl = calculerPnlEnBase(duMois, e.axeId, e.mappings, [], "ht");
    const pnlTtc = calculerPnlEnBase(duMois, e.axeId, e.mappings, [], "ttc");
    let sansTaux = 0;
    let caSansFacture = 0;
    const sansFacture = new Set<string>();
    let sansCategorie = 0; // aucune catégorie sur l'axe : exclue du P&L de Passé, signalée ici
    for (const t of duMois) {
      const parts = ventilerTransaction(t, e.axeId);
      if (parts.length === 0) sansCategorie += t.amount;
      for (const part of parts) {
        const etage = e.mappings.get(part.sourceCategoryId)?.pnlStage ?? null;
        if (etage === "revenue" && !e.transactionsRegleesClient.has(t.id)) {
          caSansFacture += part.montant;
          sansFacture.add(t.id);
        }
        if ((etage === "gross_margin" || etage === "contribution_margin" || etage === "ebitda" || etage === "extra_pnl") && (taux.get(part.sourceCategoryId) ?? null) === null) sansTaux += part.montant;
      }
    }
    const facture = caFactureADate(e.facturesVente, { debut: `${m}-01`, fin: finDeMois(m) }, finDeMois(m));
    return {
      mois: m,
      caFactures: facture.montant,
      caEncaissements: arrondir(pnl.ca),
      facturesSansHt: facture.facturesSansHt,
      etages: { gross_margin: arrondir(pnl.coutsDirects), contribution_margin: arrondir(pnl.coutsCommerciaux), ebitda: arrondir(pnl.coutsStructure), extra_pnl: arrondir(pnl.extraPnl) },
      tva: arrondir(pnlTtc.tva),
      financement: arrondir(pnlTtc.financements),
      ajustements: e.ajustements
        .filter((a) => a.type !== TYPE_VARIATION_STOCK && a.date.startsWith(m) && a.date < e.dateDepart)
        .map((a) => ({ libelle: a.label, etage: a.etage, montant: a.montant })),
      nonMappees: arrondir(pnl.nonMappees.montant + sansCategorie),
      sansTaux: arrondir(sansTaux),
      caSansFacture: { montant: arrondir(caSansFacture), transactions: sansFacture.size },
    };
  });

  const finClos = dernierMoisClos(annee, e.dateDepart, e.derniereDateBanque);
  let stock: StockConstate = { statut: "sans_objet" };
  if (!e.sansStock && finClos) {
    const debut = `${annee - 1}-12`;
    const valeur = (m: string) => e.stocks.find((s) => s.mois === m)?.valeur;
    const vDebut = valeur(debut);
    const vFin = valeur(finClos);
    if (vDebut !== undefined && vFin !== undefined) stock = { statut: "inclus", montant: arrondir(vFin - vDebut), de: debut, a: finClos };
    else stock = { statut: "indisponible", manquants: [...(vDebut === undefined ? [debut] : []), ...(vFin === undefined ? [finClos] : [])] };
  }

  return {
    annee,
    dateDepart: e.dateDepart,
    derniereDateBanque: e.derniereDateBanque,
    sourceCa: e.facturesVente.length > 0 ? "factures" : "encaissements",
    mois,
    stock,
    rapportHtTtc: rapportHtTtc(e.facturesVente, { debut: `${annee}-01-01`, fin: `${annee}-12-31` }, e.dateDepart),
  };
}

// ------------------------------------------------------------------------------------------------
// Futur (calculé côté client, à partir des flux de la projection et des lignes de Futur)
// ------------------------------------------------------------------------------------------------

export interface DonneesFuturPnl {
  annee: number;
  contributions: ContributionMois[]; // coûts et hors P&L des mois de l'année, dès la date de départ
  previsionnelles: { mois: string; montantTtc: number }[]; // actives, facturation prévue dans l'année à partir du mois de départ
  previsionnellesMoisClos: { nombre: number; montantTtc: number }; // actives, datées d'un mois clos
  rentrees: { nombre: number; montant: number }; // rentrées régulières de l'année (non intégrées)
}

export interface EntreesFuturPnl {
  dateDepart: string;
  flux: FluxProjete[];
  facturesFournisseurs: (DepenseClassable & { id: string })[];
  chargesFixes: (DepenseClassable & { id: string })[];
  autresDepenses: (DepenseClassable & { id: string })[];
  facturesPrevisionnelles: FacturePrevisionnelle[];
  correspondance: CorrespondanceFutur;
}

const LIBELLES_FUTUR: Partial<Record<SourceFlux, string>> = {
  facture_fournisseur: "Futur — factures fournisseurs",
  charge_fixe: "Futur — charges fixes",
  autre_depense: "Futur — autres dépenses",
  financement: "Futur — financements",
};

export function donneesFuturPnl(e: EntreesFuturPnl): DonneesFuturPnl {
  const annee = Number(e.dateDepart.slice(0, 4));
  const moisDepart = e.dateDepart.slice(0, 7);
  const index: Partial<Record<SourceFlux, Map<string, DepenseClassable>>> = {
    facture_fournisseur: new Map(e.facturesFournisseurs.map((x) => [x.id, x])),
    charge_fixe: new Map(e.chargesFixes.map((x) => [x.id, x])),
    autre_depense: new Map(e.autresDepenses.map((x) => [x.id, x])),
  };
  const contributions: ContributionMois[] = [];
  let rentrees = { nombre: 0, montant: 0 };
  for (const f of e.flux) {
    const mois = f.date.slice(0, 7);
    if (!mois.startsWith(`${annee}-`) || mois < moisDepart) continue;
    if (f.source === "rentree_reguliere") {
      rentrees = { nombre: rentrees.nombre + 1, montant: arrondir(rentrees.montant + f.montant) };
      continue;
    }
    if (f.source === "financement") {
      contributions.push({ categorie: "financement_constate", cle: "futur:financement", libelle: LIBELLES_FUTUR.financement!, mois, montant: f.montant });
      continue;
    }
    const table = index[f.source];
    if (!table) continue; // factures clients et prévisionnelles : CA lu à la date d'émission / de facturation
    const ligne = table.get(f.sourceId);
    const etage = ligne ? classerDepense(ligne, e.correspondance).etage : null;
    const libelle = LIBELLES_FUTUR[f.source]!;
    if (etage === "vat") contributions.push({ categorie: "tva", cle: "futur:tva", libelle: "Futur — TVA", mois, montant: f.montant });
    else if (etage === "financing") contributions.push({ categorie: "financement_constate", cle: "futur:financement", libelle: LIBELLES_FUTUR.financement!, mois, montant: f.montant });
    else contributions.push({ categorie: etage ?? "a_classer", cle: `futur:${f.source}`, libelle, mois, montant: f.montant });
  }
  const previsionnelles: DonneesFuturPnl["previsionnelles"] = [];
  const clos = { nombre: 0, montantTtc: 0 };
  for (const p of e.facturesPrevisionnelles) {
    if (!estPrevisionnelleActive(p) || !estDateValide(p.dateFacturationPrevue) || p.montant <= 0) continue;
    const mois = p.dateFacturationPrevue.slice(0, 7);
    if (!mois.startsWith(`${annee}-`)) continue;
    if (mois < moisDepart) {
      clos.nombre++;
      clos.montantTtc = arrondir(clos.montantTtc + p.montant);
    } else previsionnelles.push({ mois, montantTtc: p.montant });
  }
  return { annee, contributions, previsionnelles, previsionnellesMoisClos: clos, rentrees };
}

// ------------------------------------------------------------------------------------------------
// Assemblage : sources par mois, contributions, limites
// ------------------------------------------------------------------------------------------------

export interface PnlHybrideEntrees {
  annee: number;
  sources: Record<string, SourceMois>; // YYYY-MM → source principale
  contributions: ContributionMois[];
  limites: string[];
  frontiereEconomique: string; // dernier jour de l'année en cours
  frontiereTresorerie: string; // J+180
}

const NOMS_MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const nomMois = (m: string) => `${NOMS_MOIS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const jour = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const euros = (n: number) => `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(Math.round(n)).replace(/ | /g, " ")} €`;

export const LIBELLES_SOURCE_MOIS: Record<SourceMois, string> = { passe: "Passé (constaté)", futur: "Futur (prévu)", non_couvert: "Non couvert" };

/**
 * Sources et contributions de l'année en cours. null sans constat du Passé (offre, accès ou données
 * indisponibles) : le P&L reste alors 100 % Long terme, comme avant.
 */
export function entreesPnlHybride(constat: ConstatPasse | null, futur: DonneesFuturPnl | null, dateDepart: string): PnlHybrideEntrees | null {
  if (!constat || constat.dateDepart !== dateDepart) return null;
  const annee = constat.annee;
  const moisDepart = dateDepart.slice(0, 7);
  const frontiere = dateFrontiere(dateDepart);
  const finClos = dernierMoisClos(annee, dateDepart, constat.derniereDateBanque);
  const sources: Record<string, SourceMois> = {};
  for (const m of moisDeLAnnee(annee)) {
    if (m < moisDepart) sources[m] = finClos !== null && m <= finClos ? "passe" : "non_couvert";
    else sources[m] = futur && `${m}-01` <= frontiere ? "futur" : "non_couvert";
  }

  const contributions: ContributionMois[] = [];
  const ajouter = (c: ContributionMois) => {
    if (c.montant !== 0) contributions.push({ ...c, montant: arrondir(c.montant) });
  };
  const limites: string[] = [];
  let caSansFacture = 0;
  let nbSansFacture = 0;
  let facturesSansHt = 0;
  let nonMappees = 0;
  let sansTaux = 0;

  for (const c of constat.mois) {
    const m = c.mois;
    // Toute facture émise est comptée, quel que soit l'horizon du mois.
    if (constat.sourceCa === "factures") ajouter({ categorie: "ca", cle: "passe:factures_clients", libelle: "Factures clients émises (Pennylane, HT)", mois: m, montant: c.caFactures });
    facturesSansHt += c.facturesSansHt;
    // Constaté bancaire : mois clos, et part du mois de départ antérieure à la date de départ.
    if (sources[m] === "passe" || m === moisDepart) {
      for (const etage of ["gross_margin", "contribution_margin", "ebitda", "extra_pnl"] as const) {
        ajouter({ categorie: etage, cle: `passe:${etage}`, libelle: "Constaté — banque (HT estimé)", mois: m, montant: c.etages[etage] });
      }
      if (constat.sourceCa === "encaissements") ajouter({ categorie: "ca", cle: "passe:encaissements_ca", libelle: "Encaissements classés en CA (banque, HT estimé)", mois: m, montant: c.caEncaissements });
      ajouter({ categorie: "tva", cle: "passe:tva", libelle: "Constaté — TVA (banque)", mois: m, montant: c.tva });
      ajouter({ categorie: "financement_constate", cle: "passe:financement", libelle: "Constaté — financement (banque)", mois: m, montant: c.financement });
      for (const a of c.ajustements) {
        const categorie: CategorieHybride | CleHorsPnl | null =
          a.etage === "revenue" ? "ca" : a.etage === "vat" ? "tva" : a.etage === "financing" ? "financement_constate" : a.etage;
        ajouter({ categorie, cle: `passe:ajustement:${a.libelle}`, libelle: `Ajustement de gestion — ${a.libelle}`, mois: m, montant: a.montant });
      }
      if (constat.sourceCa === "factures") caSansFacture += c.caSansFacture.montant;
      nbSansFacture += c.caSansFacture.transactions;
      nonMappees += c.nonMappees;
      sansTaux += c.sansTaux;
    }
  }
  if (constat.stock.statut === "inclus") {
    ajouter({ categorie: "gross_margin", cle: "passe:stock", libelle: "Variation de stock (constatée)", mois: constat.stock.a, montant: constat.stock.montant });
  }

  let previsionnellesNonConverties = 0;
  if (futur) {
    for (const c of futur.contributions) if (sources[c.mois] === "futur") ajouter(c);
    for (const p of futur.previsionnelles) {
      if (sources[p.mois] !== "futur") continue;
      if (constat.rapportHtTtc === null) previsionnellesNonConverties++;
      else ajouter({ categorie: "ca", cle: "futur:previsionnelles", libelle: "Factures prévisionnelles (Futur, HT au rapport réel)", mois: p.mois, montant: p.montantTtc * constat.rapportHtTtc });
    }
  }

  // Limites, sans bruit : une phrase par sujet, seulement quand il y a lieu.
  const moisPasse = Object.keys(sources).filter((m) => sources[m] === "passe");
  const moisFutur = Object.keys(sources).filter((m) => sources[m] === "futur");
  const nonCouverts = Object.keys(sources).filter((m) => sources[m] === "non_couvert");
  if (moisPasse.length > 0)
    limites.push(`${annee} : ${moisPasse.length === 1 ? nomMois(moisPasse[0]) : `${nomMois(moisPasse[0])} à ${nomMois(moisPasse[moisPasse.length - 1])}`} constatés (données bancaires jusqu'au ${jour(constat.derniereDateBanque!)})${moisFutur.length > 0 ? `, ${moisFutur.length === 1 ? nomMois(moisFutur[0]) : `${nomMois(moisFutur[0])} à ${nomMois(moisFutur[moisFutur.length - 1])}`} prévus dans Futur` : ""}.`);
  if (constat.sourceCa === "encaissements") limites.push("CA lu sur les encaissements classés en CA (date d'encaissement, HT estimé) : aucune facture de vente synchronisée.");
  if (nonCouverts.length > 0) limites.push(`Mois non couverts, comptés à 0 : ${nonCouverts.map(nomMois).join(", ")}.`);
  for (const m of moisFutur) {
    const ca = contributions.some((c) => c.mois === m && c.categorie === "ca");
    const couts = contributions.some((c) => c.mois === m && (c.categorie === "gross_margin" || c.categorie === "contribution_margin" || c.categorie === "ebitda" || c.categorie === "a_classer"));
    if (!ca || !couts) limites.push(`${nomMois(m)} : ${!ca && !couts ? "aucun CA ni aucune charge" : !ca ? "aucun CA" : "aucune charge"} prévu dans Futur.`);
  }
  if (constat.stock.statut === "inclus") limites.push(`Stocks : variation de ${euros(constat.stock.montant)} intégrée (fin ${nomMois(constat.stock.de)} → fin ${nomMois(constat.stock.a)}).`);
  if (constat.stock.statut === "indisponible") limites.push(`Stocks : aucun retraitement en ${annee}, valeur manquante (${constat.stock.manquants.map((m) => `fin ${nomMois(m)}`).join(", ")}).`);
  limites.push(`Conventions : ${constat.sourceCa === "factures" ? "CA des factures en HT" : "CA des encaissements en HT estimé"} ; coûts constatés en HT estimé (taux de TVA des catégories de Passé${sansTaux !== 0 ? `, ${euros(Math.abs(sansTaux))} sans taux restés en TTC` : ""}) ; charges prévues dans Futur en TTC.`);
  const aClasserFutur = contributions.filter((c) => c.categorie === "a_classer").reduce((s, c) => s + c.montant, 0);
  if (aClasserFutur !== 0) limites.push(`${euros(Math.abs(aClasserFutur))} de dépenses de Futur sans étage P&L : « À classer », hors EBITDA.`);
  if (caSansFacture !== 0) limites.push(`${euros(caSansFacture)} d'encaissements classés en CA sans facture rattachée (${nbSansFacture} transaction${nbSansFacture > 1 ? "s" : ""}) : non intégrés, faute de pouvoir exclure un double compte.`);
  if (facturesSansHt > 0) limites.push(`${facturesSansHt} facture${facturesSansHt > 1 ? "s" : ""} de vente sans montant HT : non comptée${facturesSansHt > 1 ? "s" : ""}.`);
  if (nonMappees !== 0) limites.push(`${euros(Math.abs(nonMappees))} de transactions sans étage P&L dans Passé : exclues.`);
  if (futur && futur.previsionnellesMoisClos.nombre > 0)
    limites.push(`${futur.previsionnellesMoisClos.nombre} facture${futur.previsionnellesMoisClos.nombre > 1 ? "s" : ""} prévisionnelle${futur.previsionnellesMoisClos.nombre > 1 ? "s" : ""} non rapprochée${futur.previsionnellesMoisClos.nombre > 1 ? "s" : ""}, datée${futur.previsionnellesMoisClos.nombre > 1 ? "s" : ""} d'un mois clos (${euros(futur.previsionnellesMoisClos.montantTtc)} TTC) : non comptée${futur.previsionnellesMoisClos.nombre > 1 ? "s" : ""}, à vérifier dans Futur.`);
  if (previsionnellesNonConverties > 0) limites.push(`Factures prévisionnelles non converties en HT faute de facture de référence : non comptées.`);
  if (futur && futur.rentrees.nombre > 0) limites.push(`Rentrées régulières de Futur (${euros(futur.rentrees.montant)}) : non intégrées au CA, faute de rapprochement avec les factures.`);

  return { annee, sources, contributions, limites, frontiereEconomique: `${annee}-12-31`, frontiereTresorerie: frontiere };
}

// ------------------------------------------------------------------------------------------------
// Composition avec le P&L Long terme (annuel ou mensuel)
// ------------------------------------------------------------------------------------------------

const CATEGORIES: CategorieHybride[] = ["ca", "gross_margin", "contribution_margin", "ebitda", "a_classer"];

/**
 * Remplace, dans un P&L Long terme, les périodes de l'année en cours par les contributions
 * Passé / Futur. Les autres périodes restent STRICTEMENT celles du P&L d'origine (valeurs, ratios,
 * détails). `mensuel` : clés AAAAMM (pnlLongTermeMensuel) ; sinon clés année (pnlLongTerme).
 */
export function composerPnlHybride(base: PnlLongTerme, entrees: PnlHybrideEntrees | null, mensuel = false): PnlLongTerme {
  if (!entrees) return base;
  const periodeDe = (mois: string) => (mensuel ? Number(mois.replace("-", "")) : Number(mois.slice(0, 4)));
  const remplacees = new Set(base.annees.filter((p) => (mensuel ? Math.floor(p / 100) === entrees.annee : p === entrees.annee)));
  if (remplacees.size === 0) return base;
  const annees = base.annees;
  const zeros = () => Object.fromEntries(annees.map((a) => [a, 0])) as Record<number, number>;

  const totaux: Record<string, Record<number, number>> = {};
  const nouveaux: Record<string, Map<string, DetailPnl>> = {};
  for (const c of entrees.contributions) {
    const p = periodeDe(c.mois);
    if (!remplacees.has(p)) continue;
    const total = (totaux[c.categorie] ??= zeros());
    total[p] = arrondir(total[p] + c.montant);
    const details = (nouveaux[c.categorie] ??= new Map());
    const d = details.get(c.cle) ?? { cle: c.cle, libelle: c.libelle, valeurs: zeros() };
    d.valeurs[p] = arrondir(d.valeurs[p] + c.montant);
    details.set(c.cle, d);
  }
  const valeur = (cat: string, p: number) => totaux[cat]?.[p] ?? 0;
  const fusionDetails = (anciens: DetailPnl[] | undefined, cat: string): DetailPnl[] =>
    [
      ...(anciens ?? []).map((d) => ({ ...d, valeurs: Object.fromEntries(annees.map((a) => [a, remplacees.has(a) ? 0 : d.valeurs[a] ?? 0])) })),
      ...(nouveaux[cat]?.values() ?? []),
    ].filter((d) => annees.some((a) => d.valeurs[a] !== 0));
  const fusionValeurs = (anciennes: Record<number, number> | undefined, nouvelle: (p: number) => number) =>
    Object.fromEntries(annees.map((a) => [a, remplacees.has(a) ? arrondir(nouvelle(a)) : anciennes?.[a] ?? 0]));

  const ca = (p: number) => valeur("ca", p);
  const mb = (p: number) => ca(p) + valeur("gross_margin", p);
  const mc = (p: number) => mb(p) + valeur("contribution_margin", p);
  const eb = (p: number) => mc(p) + valeur("ebitda", p);
  const soldes: Record<string, (p: number) => number> = { marge_brute: mb, marge_contributive: mc, ebitda_solde: eb };

  const parCle = new Map(base.lignes.map((l) => [l.cle, l]));
  const lignes: LignePnl[] = base.lignes
    .filter((l) => l.cle !== "a_classer")
    .map((l) => {
      if (l.niveau === "solde") {
        const f = soldes[l.cle];
        const incomplet = Object.fromEntries(annees.map((a) => [a, remplacees.has(a) ? valeur("a_classer", a) !== 0 : l.incomplet?.[a] ?? false]));
        const ratios = l.ratios ? Object.fromEntries(annees.map((a) => [a, remplacees.has(a) ? (arrondir(ca(a)) === 0 ? null : arrondir(f(a)) / arrondir(ca(a))) : l.ratios![a]])) : undefined;
        return { ...l, valeurs: fusionValeurs(l.valeurs, f), ...(ratios ? { ratios } : {}), incomplet };
      }
      return { ...l, valeurs: fusionValeurs(l.valeurs, (p) => valeur(l.cle, p)), details: fusionDetails(l.details, l.cle) };
    });
  const ancienAClasser = parCle.get("a_classer");
  const aClasserValeurs = fusionValeurs(ancienAClasser?.valeurs, (p) => valeur("a_classer", p));
  const aClasser = annees.some((a) => aClasserValeurs[a] !== 0);
  if (aClasser)
    lignes.push({
      cle: "a_classer",
      libelle: ancienAClasser?.libelle ?? "Dépenses à classer",
      niveau: "secondaire",
      valeurs: aClasserValeurs,
      details: fusionDetails(ancienAClasser?.details, "a_classer"),
    });

  const extraPnl = { valeurs: fusionValeurs(base.extraPnl.valeurs, (p) => valeur("extra_pnl", p)), details: fusionDetails(base.extraPnl.details, "extra_pnl") };

  const horsCles = [...new Set([...base.horsPnl.map((h) => h.cle), ...(Object.keys(totaux).filter((k) => !CATEGORIES.includes(k as CategorieHybride) && k !== "extra_pnl") as CleHorsPnl[])])];
  const horsPnl = (Object.keys(LIBELLES_HORS_PNL) as CleHorsPnl[])
    .filter((cle) => horsCles.includes(cle))
    .map((cle) => ({ cle, libelle: LIBELLES_HORS_PNL[cle], valeurs: fusionValeurs(base.horsPnl.find((h) => h.cle === cle)?.valeurs, (p) => valeur(cle, p)) }))
    .filter((l) => annees.some((a) => l.valeurs[a] !== 0));

  return { annees, lignes, horsPnl, aClasser, extraPnl };
}
