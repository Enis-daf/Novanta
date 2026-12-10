import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FluxProjete } from "./cash-engine";
import type { FacturePrevisionnelle } from "./facturesPrevisionnelles";
import { CORRESPONDANCE_VIDE } from "./futurPnl";
import type { MappingCategorie } from "./pastCategoryMapping";
import type { FactureVenteCa } from "./pastChiffreAffaires";
import type { PastTransactionStockee } from "./pastTransactions";
import {
  calculerConstatPasse,
  composerPnlHybride,
  ConstatPasse,
  donneesFuturPnl,
  entreesPnlHybride,
  EntreesConstat,
  MoisConstate,
} from "./pnlHybride";
import { projectionStrategique } from "./strategieConsolidation";
import { construireClasseurLongTerme, controlesAudit } from "./strategieExport";
import { anneesProjection, indicateursAnnuels } from "./strategieIndicateurs";
import type { LigneStrategique, ModeleStrategique } from "./strategieMoteur";
import { pnlLongTerme, pnlLongTermeMensuel } from "./strategiePnl";

// P&L continu Passé / Futur / Long terme (validation CPO du 2026-12-10). Fonctions pures.

const DEPART = "2026-12-09";
let n = 0;
const uid = () => `00000000-0000-4000-f000-${String(++n).padStart(12, "0")}`;

// --- Passé ---------------------------------------------------------------------------------------

const AXE = "axe-1";
const MAPPINGS = new Map<string, MappingCategorie>(
  (
    [
      ["cat-ventes", "revenue", 20],
      ["cat-achats", "gross_margin", 20],
      ["cat-loyer", "ebitda", null], // sans taux : reste TTC
      ["cat-emprunt", "financing", null],
      ["cat-tva", "vat", null],
    ] as const
  ).map(([id, etage, taux]) => [id, { sourceCategoryId: id, sourceCategoryName: id, sourceGroupId: AXE, pnlStage: etage, vatRate: taux }])
);

function tx(date: string, montant: number, categorie: string | null, id = uid()): PastTransactionStockee {
  return {
    id,
    sourceType: "pennylane",
    transactionDate: date,
    label: categorie ?? "?",
    amount: montant,
    currency: "EUR",
    affectations: categorie ? [{ groupId: AXE, categoryId: categorie, categoryName: categorie, weight: 1 }] : [],
  } as PastTransactionStockee;
}

function facture(id: string, date: string, ht: number, extra: Partial<FactureVenteCa> = {}): FactureVenteCa {
  return { pennylaneId: id, dateEmission: date, montantHt: ht, montantTtc: ht * 1.2, exclusion: null, factureAvoireeId: null, ...extra };
}

function entreesConstat(extra: Partial<EntreesConstat> = {}): EntreesConstat {
  const encaissementRelie = tx("2026-11-20", 120_000, "cat-ventes", "tx-relie");
  return {
    dateDepart: DEPART,
    transactions: [
      encaissementRelie,
      tx("2026-11-21", 12_000, "cat-ventes", "tx-non-relie"),
      tx("2026-03-10", -12_000, "cat-achats"),
      tx("2026-11-05", -2_000, "cat-loyer"),
      tx("2026-11-06", 900_000, "cat-emprunt"),
      tx("2026-11-07", -50_000, "cat-tva"),
      tx("2026-11-08", -1_000, null), // sans catégorie : exclue, signalée
      tx("2026-12-03", -6_000, "cat-achats"), // mois de départ, avant la date de départ
      tx("2026-12-10", -9_999, "cat-achats"), // après la date de départ : jamais constatée
    ],
    axeId: AXE,
    mappings: MAPPINGS,
    ajustements: [{ id: "a1", date: "2026-06-30", label: "Prime annuelle", montant: -3_000, etage: "ebitda", type: "manual", notes: null }],
    stocks: [
      { mois: "2025-12", valeur: 50_000 },
      { mois: "2026-10", valeur: 60_000 },
    ],
    sansStock: false,
    facturesVente: [
      facture("F-mars", "2026-03-15", 100_000),
      facture("F-nov", "2026-11-28", 200_000), // émise en novembre, encaissée en décembre (Futur)
      facture("F-partielle", "2026-06-10", 50_000), // partiellement payée : montant initial
      facture("F-dec", "2026-12-02", 30_000), // émise en décembre : jamais perdue
      facture("F-annulee", "2026-05-01", 40_000, { exclusion: "annulee" }),
    ],
    transactionsRegleesClient: new Set([encaissementRelie.id]),
    derniereDateBanque: "2026-11-30",
    ...extra,
  };
}

const mois = (c: ConstatPasse, m: string) => c.mois.find((x) => x.mois === m) as MoisConstate;

describe("Constat du Passé", () => {
  const c = calculerConstatPasse(entreesConstat());

  test("CA à la date de facturation, montant HT initial, annulées exclues", () => {
    assert.equal(mois(c, "2026-03").caFactures, 100_000);
    assert.equal(mois(c, "2026-06").caFactures, 50_000);
    assert.equal(mois(c, "2026-11").caFactures, 200_000);
    assert.equal(mois(c, "2026-12").caFactures, 30_000);
    assert.equal(mois(c, "2026-05").caFactures, 0);
  });

  test("coûts en HT estimé (taux de la catégorie), sans taux : TTC signalé", () => {
    assert.equal(mois(c, "2026-03").etages.gross_margin, -10_000);
    assert.equal(mois(c, "2026-11").etages.ebitda, -2_000);
    assert.equal(mois(c, "2026-11").sansTaux, -2_000);
  });

  test("financement et TVA hors étages économiques ; sans catégorie exclue", () => {
    assert.equal(mois(c, "2026-11").financement, 900_000);
    assert.equal(mois(c, "2026-11").tva, -50_000);
    assert.equal(mois(c, "2026-11").nonMappees, -1_000);
  });

  test("encaissement classé CA sans facture rattachée : isolé, jamais ajouté au CA", () => {
    assert.deepEqual(mois(c, "2026-11").caSansFacture, { montant: 12_000, transactions: 1 });
    assert.equal(mois(c, "2026-11").caFactures, 200_000);
  });

  test("mois de départ : constaté seulement avant la date de départ", () => {
    assert.equal(mois(c, "2026-12").etages.gross_margin, -5_000);
  });

  test("ajustements de gestion repris au mois", () => {
    assert.deepEqual(mois(c, "2026-06").ajustements, [{ libelle: "Prime annuelle", etage: "ebitda", montant: -3_000 }]);
  });

  test("stocks : fin novembre manquante → aucun retraitement (donnée manquante ≠ 0)", () => {
    assert.deepEqual(c.stock, { statut: "indisponible", manquants: ["2026-11"] });
  });

  test("stocks : deux bornes connues → variation intégrée", () => {
    const avec = calculerConstatPasse(entreesConstat({ stocks: [{ mois: "2025-12", valeur: 50_000 }, { mois: "2026-11", valeur: 65_000 }] }));
    assert.deepEqual(avec.stock, { statut: "inclus", montant: 15_000, de: "2025-12", a: "2026-11" });
  });

  test("organisation sans stock : sans objet", () => {
    assert.deepEqual(calculerConstatPasse(entreesConstat({ sansStock: true })).stock, { statut: "sans_objet" });
  });
});

// --- Futur ---------------------------------------------------------------------------------------

function flux(source: FluxProjete["source"], sourceId: string, date: string, montant: number): FluxProjete {
  return { source, sourceId, libelle: sourceId, date, montant };
}

function prev(date: string, montant: number, rapprochee = false): FacturePrevisionnelle {
  return { id: uid(), client: "Client", montant, dateFacturationPrevue: date, dateEncaissementPrevue: date, rapprochement: rapprochee ? ({ factureId: "x" } as never) : null, facturesIgnorees: [] };
}

function futur() {
  return donneesFuturPnl({
    dateDepart: DEPART,
    flux: [
      flux("facture_client", "fc-nov", "2026-12-15", 240_000), // F-nov encaissée : CA déjà en novembre
      flux("facture_fournisseur", "ff-1", "2026-12-20", -24_000),
      flux("charge_fixe", "cf-salaires", "2026-12-28", -60_000),
      flux("charge_fixe", "cf-pret", "2026-12-15", -5_000),
      flux("autre_depense", "ad-1", "2026-12-18", -7_000), // sans étage : À classer
      flux("rentree_reguliere", "rr-1", "2026-12-12", 8_000),
      flux("facture_previsionnelle", "pv", "2026-12-30", 12_000), // CA lu à la date de facturation
      flux("charge_fixe", "cf-salaires", "2027-01-28", -60_000), // année suivante : Long terme
    ],
    facturesFournisseurs: [{ id: "ff-1", etagePnlManuel: "gross_margin" }],
    chargesFixes: [
      { id: "cf-salaires", etagePnlManuel: "ebitda" },
      { id: "cf-pret", etagePnlManuel: "financing" },
    ],
    autresDepenses: [{ id: "ad-1" }],
    facturesPrevisionnelles: [prev("2026-12-20", 12_000), prev("2026-12-22", 99_000, true), prev("2026-11-25", 6_000), prev("2027-02-01", 50_000)],
    correspondance: CORRESPONDANCE_VIDE,
  });
}

describe("Futur", () => {
  const f = futur();
  test("charges classées par étage ; financement hors P&L ; sans étage À classer", () => {
    const parCle = Object.fromEntries(f.contributions.map((c) => [`${c.categorie}|${c.cle}`, c.montant]));
    assert.deepEqual(parCle, {
      "gross_margin|futur:facture_fournisseur": -24_000,
      "ebitda|futur:charge_fixe": -60_000,
      "financement_constate|futur:financement": -5_000,
      "a_classer|futur:autre_depense": -7_000,
    });
  });
  test("factures clients ouvertes et flux de prévisionnelles jamais comptés en CA (double compte)", () => {
    assert.ok(!f.contributions.some((c) => c.categorie === "ca"));
  });
  test("prévisionnelles : actives, à la date de facturation, année en cours ; rapprochée exclue", () => {
    assert.deepEqual(f.previsionnelles, [{ mois: "2026-12", montantTtc: 12_000 }]);
    assert.deepEqual(f.previsionnellesMoisClos, { nombre: 1, montantTtc: 6_000 });
  });
  test("rentrées régulières isolées", () => {
    assert.deepEqual(f.rentrees, { nombre: 1, montant: 8_000 });
  });
});

// --- Composition -------------------------------------------------------------------------------

const ans = (v: number) => Object.fromEntries([2026, 2027, 2028, 2029, 2030, 2031].map((a) => [String(a), v]));
function ligne(direction: "entree" | "sortie", extra: Partial<LigneStrategique> = {}): LigneStrategique {
  return {
    id: uid(),
    direction,
    libelle: direction === "entree" ? "CA" : "Charges",
    mode: "annuel",
    nature: direction === "entree" ? "ca" : null,
    dateDebut: "2026-01-10",
    dateFin: null,
    modeMontants: "saisie",
    montantsAnnuels: ans(1_200_000),
    croissance: null,
    ponderations: null,
    repartitionRef: null,
    montant: null,
    sources: null,
    taux: null,
    decalage: "meme_periode",
    repartition: null,
    montantInitial: null,
    etage: direction === "sortie" ? "ebitda" : null,
    cible: null,
    origine: null,
    ...extra,
  };
}

function modeles(scenarioActif: boolean): ModeleStrategique[] {
  const ca = ligne("entree");
  const sal = ligne("sortie", { montantsAnnuels: ans(600_000) });
  const sansEtage = ligne("sortie", { libelle: "Divers", montantsAnnuels: ans(10_000), etage: null });
  const activite: ModeleStrategique = { id: uid(), type: "activite", nom: "Activité actuelle", actif: true, statut: "planifie", lignes: [ca, sal, sansEtage], emprunts: [], bfr: null, position: 0, originesRetirees: [] };
  const scenario: ModeleStrategique = { id: uid(), type: "scenario", nom: "Export", actif: scenarioActif, statut: "en_execution", lignes: [ligne("entree", { libelle: "CA export", montantsAnnuels: ans(300_000) })], emprunts: [], bfr: null, position: 1 };
  return [activite, scenario];
}

const FLUX_TRESORERIE = [
  { date: "2026-12-15", montant: 240_000, source: "facture_client", sourceId: "fc", libelle: "FC" },
  { date: "2027-01-28", montant: -60_000, source: "charge_fixe", sourceId: "cf", libelle: "Salaires" },
];

function contexte(scenarioActif = true, constatExtra: Partial<EntreesConstat> = {}) {
  const lesModeles = modeles(scenarioActif);
  const projection = projectionStrategique({ soldeInitial: 200_000, dateDepart: DEPART, horizonMois: 60, fluxTactiques: FLUX_TRESORERIE, modeles: lesModeles });
  const annees = anneesProjection(projection);
  const base = pnlLongTerme(projection.entreprise, annees);
  const constat = calculerConstatPasse(entreesConstat(constatExtra));
  const hybride = entreesPnlHybride(constat, futur(), DEPART)!;
  return { modeles: lesModeles, projection, annees, base, constat, hybride, pnl: composerPnlHybride(base, hybride) };
}
const val = (pnl: ReturnType<typeof contexte>["pnl"], cle: string, annee: number) => pnl.lignes.find((l) => l.cle === cle)!.valeurs[annee];

describe("P&L hybride", () => {
  test("année en cours : janvier à novembre Passé, décembre Futur (aucune année codée en dur)", () => {
    const { hybride } = contexte();
    assert.equal(hybride.annee, 2026);
    assert.equal(hybride.sources["2026-01"], "passe");
    assert.equal(hybride.sources["2026-11"], "passe");
    assert.equal(hybride.sources["2026-12"], "futur");
    assert.equal(hybride.frontiereEconomique, "2026-12-31");
    assert.equal(hybride.frontiereTresorerie, "2027-06-07");
    // Autre date de départ : la règle suit.
    const autre = entreesPnlHybride(calculerConstatPasse(entreesConstat({ dateDepart: "2027-03-15", derniereDateBanque: "2027-02-27", transactions: [] })), null, "2027-03-15")!;
    assert.equal(autre.annee, 2027);
    assert.equal(autre.sources["2027-02"], "passe");
    assert.equal(autre.sources["2027-03"], "non_couvert"); // sans données Futur : signalé
  });

  test("année en cours : CA = factures émises + prévisionnelles HT ; coûts constatés + Futur", () => {
    const { pnl, constat } = contexte();
    const rapport = constat.rapportHtTtc!;
    assert.ok(Math.abs(rapport - 1 / 1.2) < 1e-9);
    assert.equal(val(pnl, "ca", 2026), Math.round((100_000 + 50_000 + 200_000 + 30_000 + 12_000 * rapport) * 100) / 100);
    assert.equal(val(pnl, "gross_margin", 2026), -10_000 - 5_000 - 24_000);
    assert.equal(val(pnl, "ebitda", 2026), -2_000 - 3_000 - 60_000);
    assert.equal(val(pnl, "ebitda_solde", 2026), Math.round((val(pnl, "ca", 2026) - 39_000 - 65_000) * 100) / 100);
  });

  test("années suivantes : 100 % Long terme, strictement identiques (valeurs, ratios, détails)", () => {
    const { pnl, base, annees } = contexte();
    for (const a of annees.filter((x) => x !== 2026)) {
      for (const l of base.lignes) {
        const h = pnl.lignes.find((x) => x.cle === l.cle)!;
        assert.equal(h.valeurs[a], l.valeurs[a], `${l.cle} ${a}`);
        if (l.ratios) assert.equal(h.ratios![a], l.ratios[a]);
        for (const d of l.details ?? []) assert.equal(h.details!.find((x) => x.cle === d.cle)?.valeurs[a], d.valeurs[a]);
      }
      assert.equal(pnl.extraPnl.valeurs[a], base.extraPnl.valeurs[a]);
    }
  });

  test("aucune hypothèse Long terme dans l'année en cours (jamais additionnée)", () => {
    const { pnl } = contexte();
    for (const l of pnl.lignes) for (const d of l.details ?? []) if (!d.cle.startsWith("passe:") && !d.cle.startsWith("futur:")) assert.equal(d.valeurs[2026], 0, d.libelle);
  });

  test("dépenses non classées : « À classer », hors EBITDA, jamais effacées", () => {
    const { pnl } = contexte();
    assert.equal(val(pnl, "a_classer", 2026), -7_000);
    assert.equal(pnl.lignes.find((l) => l.cle === "ebitda_solde")!.incomplet![2026], true);
    assert.ok(pnl.aClasser);
  });

  test("hors P&L : financement et TVA constatés/prévus, sans toucher l'EBITDA", () => {
    const { pnl } = contexte();
    assert.equal(pnl.horsPnl.find((h) => h.cle === "financement_constate")!.valeurs[2026], 900_000 - 5_000);
    assert.equal(pnl.horsPnl.find((h) => h.cle === "tva")!.valeurs[2026], -50_000);
  });

  test("double compte : facture de novembre encaissée en décembre comptée une seule fois", () => {
    const { hybride } = contexte();
    const ca = hybride.contributions.filter((c) => c.categorie === "ca");
    assert.equal(ca.filter((c) => c.mois === "2026-11").reduce((s, c) => s + c.montant, 0), 200_000);
    assert.equal(ca.filter((c) => c.mois === "2026-12").reduce((s, c) => s + c.montant, 0), Math.round((30_000 + 10_000) * 100) / 100);
  });

  test("activation des scénarios : change les années Long terme, jamais l'année en cours", () => {
    const avec = contexte(true).pnl;
    const sans = contexte(false).pnl;
    assert.equal(val(avec, "ca", 2026), val(sans, "ca", 2026));
    assert.notEqual(val(avec, "ca", 2027), val(sans, "ca", 2027));
  });

  test("historique incomplet : mois sans données bancaires signalés, jamais présentés comme couverts", () => {
    const h = entreesPnlHybride(calculerConstatPasse(entreesConstat({ derniereDateBanque: "2026-09-30" })), futur(), DEPART)!;
    assert.equal(h.sources["2026-10"], "non_couvert");
    assert.equal(h.sources["2026-11"], "non_couvert");
    assert.ok(h.limites.some((l) => l.includes("Mois non couverts") && l.includes("octobre 2026") && l.includes("novembre 2026")));
    // Une facture émise en novembre reste comptée.
    assert.equal(h.contributions.filter((c) => c.mois === "2026-11" && c.categorie === "ca").reduce((s, c) => s + c.montant, 0), 200_000);
  });

  test("limites : stocks, conventions TVA, CA sans facture, prévisionnelle d'un mois clos, rentrées", () => {
    const { hybride } = contexte();
    const texte = hybride.limites.join("\n");
    assert.match(texte, /Stocks : aucun retraitement en 2026/);
    assert.match(texte, /HT estimé/);
    assert.match(texte, /12 000 € d'encaissements classés en CA sans facture rattachée/);
    assert.match(texte, /prévisionnelle non rapprochée, datée d'un mois clos/);
    assert.match(texte, /Rentrées régulières de Futur \(8 000 €\)/);
    assert.match(texte, /7 000 € de dépenses de Futur sans étage/);
  });

  test("stocks disponibles aux deux bornes : variation dans les coûts directs", () => {
    const { pnl } = contexte(true, { stocks: [{ mois: "2025-12", valeur: 50_000 }, { mois: "2026-11", valeur: 65_000 }] });
    assert.equal(val(pnl, "gross_margin", 2026), -39_000 + 15_000);
  });

  test("aucune facture de vente synchronisée : CA lu sur les encaissements classés CA, jamais un zéro artificiel", () => {
    const c = calculerConstatPasse(entreesConstat({ facturesVente: [] }));
    assert.equal(c.sourceCa, "encaissements");
    // Encaissements classés CA de novembre (120 000 + 12 000 TTC), en HT estimé au taux de la catégorie (20 %).
    assert.equal(mois(c, "2026-11").caEncaissements, 110_000);
    const h = entreesPnlHybride(c, futur(), DEPART)!;
    const caNov = h.contributions.filter((x) => x.mois === "2026-11" && x.categorie === "ca");
    assert.deepEqual(caNov.map((x) => [x.cle, x.montant]), [["passe:encaissements_ca", 110_000]]);
    assert.ok(h.limites.some((l) => l.startsWith("CA lu sur les encaissements classés en CA")));
    assert.ok(!h.limites.some((l) => l.includes("sans facture rattachée")));
    // Avec des factures : la règle par factures reste seule.
    assert.equal(calculerConstatPasse(entreesConstat()).sourceCa, "factures");
  });

  test("sans constat (offre, axe, réseau) : P&L 100 % Long terme, inchangé", () => {
    const { base } = contexte();
    assert.equal(entreesPnlHybride(null, futur(), DEPART), null);
    assert.equal(composerPnlHybride(base, null), base);
  });

  test("mensuel : somme des mois = annuel ; mois Long terme identiques au modèle", () => {
    const { projection, annees, hybride, pnl } = contexte();
    const moisCles = annees.flatMap((a) => Array.from({ length: 12 }, (_, i) => `${a}-${String(i + 1).padStart(2, "0")}`));
    const baseM = pnlLongTermeMensuel(projection.entreprise, moisCles);
    const m = composerPnlHybride(baseM, hybride, true);
    for (const cle of ["ca", "gross_margin", "ebitda", "ebitda_solde"]) {
      for (const a of annees) {
        const somme = Math.round(moisCles.filter((c) => c.startsWith(`${a}-`)).reduce((s, c) => s + m.lignes.find((l) => l.cle === cle)!.valeurs[Number(c.replace("-", ""))], 0) * 100) / 100;
        assert.ok(Math.abs(somme - val(pnl, cle, a)) < 0.011, `${cle} ${a} : ${somme} ≠ ${val(pnl, cle, a)}`);
      }
    }
    assert.equal(m.lignes.find((l) => l.cle === "ca")!.valeurs[202803], baseM.lignes.find((l) => l.cle === "ca")!.valeurs[202803]);
  });
});

describe("Cohérence P&L / graphiques / Excel et invariance du cash", () => {
  test("histogrammes CA et EBITDA = P&L hybride ; Cash = projection inchangée", () => {
    const { projection, pnl, base } = contexte();
    const avec = indicateursAnnuels(projection, pnl);
    const sans = indicateursAnnuels(projection, base);
    for (const i of avec) {
      assert.equal(i.ca, val(pnl, "ca", i.annee));
      assert.equal(i.ebitda, val(pnl, "ebitda_solde", i.annee));
      assert.equal(i.cash, sans.find((x) => x.annee === i.annee)!.cash);
    }
  });

  test("export : P&L annuel = celui de la vue, contrôles à zéro, trésorerie strictement identique", () => {
    const { pnl, hybride, modeles: lesModeles } = contexte();
    const params = { soldeInitial: 200_000, dateDepart: DEPART, horizonMois: 60, fluxTactiques: FLUX_TRESORERIE, modeles: lesModeles, maintenant: new Date("2026-12-09T10:00:00Z") };
    const avec = construireClasseurLongTerme({ ...params, hybride });
    const sans = construireClasseurLongTerme(params);
    assert.deepEqual(avec.donnees.pnlAnnuel, pnl);
    assert.deepEqual(avec.donnees.projection.mois, sans.donnees.projection.mois);
    assert.deepEqual(avec.donnees.projection.kpis, sans.donnees.projection.kpis);
    for (const c of controlesAudit(avec.donnees)) assert.ok(Math.abs(c.ecart) < 0.011, `${c.libelle} ${c.annee} : ${c.ecart}`);
    const noms = avec.classeur.worksheets.map((w) => w.name);
    assert.ok(noms.includes("P&L modèle Long terme"));
    assert.ok(!sans.classeur.worksheets.some((w) => w.name === "P&L modèle Long terme"));
  });

  test("moteur cash et moteur Long terme non modifiés par la couche de restitution", () => {
    const racine = join(__dirname, "..");
    for (const fichier of ["lib/cash-engine.ts", "lib/strategieConsolidation.ts", "lib/strategieMoteur.ts"]) {
      assert.ok(!readFileSync(join(racine, fichier), "utf8").includes("pnlHybride"), fichier);
    }
  });
});
