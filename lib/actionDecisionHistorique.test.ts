import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  causeDominante,
  besoinsDuDossier,
  CLES_LIGNES_PNL,
  Critere,
  definitionLigne,
  DossierDecision,
  ElementDossier,
  erreurValidation,
  evaluationFigee,
  evaluerElement,
  evaluerHistorique,
  formatDecompte,
  indicateurAutorise,
  libelleCritere,
  lignesDecompte,
  lireDossier,
  lireElement,
  lirePhotographieDecision,
  mesurerLigne,
  periodesHistorique,
  photographierDecision,
  preparationSuivi,
  reevaluationNecessaire,
  respecteSeuil,
  signatureEvaluation,
  SourceElement,
  SourcesDecision,
  statutSuggere,
} from "./actionDecision";
import {
  besoinsDonnees,
  calculerAtteinte,
  CATALOGUE_KPI,
  CLES_KPI_AUTO,
  DonneesPasse,
  erreurCible,
  libelleAtteinte,
  libellePeriode,
  mesurerSurPeriode,
} from "./actionChantier";
import type { FactureBfr } from "./pastBfr";
import { EXERCICE_PAR_DEFAUT } from "./fiscalPeriods";
import { indexerMappings, MappingCategorie } from "./pastCategoryMapping";
import { PastTransactionStockee } from "./pastTransactions";

/**
 * Historique, objectifs et causes d'indisponibilité du module Décision — tests 1 à 10 du cahier
 * « Corrections et améliorations du module Action / Décision ». Données fictives, propres à ce test.
 */

const AXE = "axe";
const AUJOURDHUI = "2026-12-11";

function mapping(id: string, pnlStage: MappingCategorie["pnlStage"]): MappingCategorie {
  return { sourceCategoryId: id, sourceCategoryName: id, sourceGroupId: AXE, pnlStage, vatRate: 0 };
}
const mappings = indexerMappings([mapping("ca", "revenue"), mapping("achats", "gross_margin"), mapping("pub", "contribution_margin"), mapping("loyer", "ebitda")]);

let compteur = 0;
function tx(date: string, amount: number, categorie: string): PastTransactionStockee {
  compteur += 1;
  return {
    id: `t${compteur}`,
    sourceType: "pennylane",
    transactionDate: date,
    label: "",
    amount,
    currency: "EUR",
    affectations: [{ groupId: AXE, categoryId: categorie, categoryName: categorie, weight: 1 }],
  };
}

/** Un mois d'activité : encaissements et coûts directs (marge brute = ca − achats). */
function mois(m: string, ca: number, achats: number): PastTransactionStockee[] {
  return [tx(`${m}-05`, ca, "ca"), tx(`${m}-10`, -achats, "achats")];
}

function donnees(transactions: PastTransactionStockee[], extra: Partial<DonneesPasse> = {}): DonneesPasse {
  const premiere = transactions.map((t) => t.transactionDate).sort()[0] ?? null;
  return { transactions, axeId: AXE, mappings, ajustements: [], premiereOperation: premiere, situationsBfr: [], ...extra };
}

function sources(d: DonneesPasse, extra: Partial<SourcesDecision> = {}): SourcesDecision {
  return {
    aujourdhui: AUJOURDHUI,
    exercice: EXERCICE_PAR_DEFAUT,
    droits: { passe: true, bfr: true, futur: true, delaiClients: true, delaiFournisseurs: true },
    passe: { donnees: d, axeAConfigurer: false },
    passeErreur: null,
    futur: undefined,
    futurErreur: null,
    chantiers: [],
    ...extra,
  };
}

const pnl = (cle: Extract<SourceElement, { type: "passe_pnl" }>["cle"], periodeDebut = "2026-11-01", typePeriode: "month" | "quarter" | "semester" | "year" = "month"): SourceElement => ({
  type: "passe_pnl",
  cle,
  typePeriode,
  periodeDebut,
  comparaison: "aucune",
});

const seuil = (operateur: ">=" | "<=" | ">" | "<", valeur: number | null, portee?: "moyenne" | "chaque" | "frequence", frequence?: number | null): Critere => ({
  type: "seuil",
  porte: "valeur",
  operateur,
  seuil: valeur,
  ...(portee ? { portee } : {}),
  ...(portee === "frequence" ? { frequence: frequence ?? null } : {}),
});

function element(id: string, source: SourceElement, extra: Partial<ElementDossier> = {}): ElementDossier {
  return { id, source, critere: null, reponse: null, statut: "non_evalue", commentaire: "", ...extra };
}

// Douze mois (déc. 2025 → nov. 2026) : taux de marge brute de 75 % sauf trois mois à 60 %.
const TAUX = [75, 75, 60, 75, 75, 75, 60, 75, 75, 75, 60, 75];
const MOIS_12 = ["2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
const DOUZE_MOIS = MOIS_12.flatMap((m, i) => mois(m, 100_000, 100_000 * (1 - TAUX[i] / 100)));

// --- 1. Granularité ----------------------------------------------------------------------------

describe("1. Granularité : l'historique suit la granularité, la période sélectionnée en dernier", () => {
  test("profondeurs 12 mois / 4 trimestres / 4 semestres / 5 exercices", () => {
    const ex = EXERCICE_PAR_DEFAUT;
    const mois12 = periodesHistorique("month", { debut: "2026-11-01", fin: "2026-11-30" }, ex);
    assert.equal(mois12.length, 12);
    assert.equal(mois12[0].debut, "2025-12-01");
    assert.equal(mois12[11].debut, "2026-11-01");
    // T2 2026 → T3 2025 … T2 2026.
    const trim = periodesHistorique("quarter", { debut: "2026-04-01", fin: "2026-06-30" }, ex);
    assert.deepEqual(
      trim.map((p) => libellePeriode("quarter", p, ex)),
      ["T3 2025", "T4 2025", "T1 2026", "T2 2026"]
    );
    const sem = periodesHistorique("semester", { debut: "2026-07-01", fin: "2026-12-31" }, ex);
    assert.deepEqual(
      sem.map((p) => libellePeriode("semester", p, ex)),
      ["S1 2025", "S2 2025", "S1 2026", "S2 2026"]
    );
    const ans = periodesHistorique("year", { debut: "2026-01-01", fin: "2026-12-31" }, ex);
    assert.equal(ans.length, 5);
    assert.equal(ans[0].debut, "2022-01-01");
  });

  test("exercice décalé (1er avril) : trimestres de l'exercice, jamais civils", () => {
    const ex = { mois: 4, jour: 1 };
    const trim = periodesHistorique("quarter", { debut: "2026-04-01", fin: "2026-06-30" }, ex);
    assert.deepEqual(
      trim.map((p) => [p.debut, p.fin]),
      [
        ["2025-07-01", "2025-09-30"],
        ["2025-10-01", "2025-12-31"],
        ["2026-01-01", "2026-03-31"],
        ["2026-04-01", "2026-06-30"],
      ]
    );
  });

  test("la série affiche granularité, couverture, sélection ; sa dernière valeur est celle de l'élément", () => {
    const l = lireElement(pnl("taux_marge_brute"), sources(donnees(DOUZE_MOIS)));
    assert.ok(l.serie?.historique);
    assert.equal(l.serie.historique.granularite, "month");
    assert.equal(l.serie.historique.profondeur, "12 derniers mois");
    assert.equal(l.serie.historique.selection, "Novembre 2026");
    assert.match(l.serie.historique.couverture, /^De Décembre 2025 à Novembre 2026/);
    assert.equal(l.serie.points.length, 12);
    assert.equal(l.serie.points[11].selectionnee, true);
    assert.equal(l.serie.points.filter((p) => p.selectionnee).length, 1);
    assert.equal(l.serie.points[11].valeur, l.valeur);
    assert.deepEqual(
      l.serie.points.map((p) => p.valeur),
      TAUX
    );
  });

  test("trimestre : jamais une somme de taux — le ratio est recalculé sur les montants du trimestre", () => {
    const l = lireElement(pnl("taux_marge_brute", "2026-07-01", "quarter"), sources(donnees(DOUZE_MOIS)));
    assert.equal(l.serie?.points.length, 4);
    // T3 2026 = juil. 75 %, août 75 %, sept. 75 % → 75 % (pas 225 %).
    assert.equal(l.valeur, 75);
    // T2 2026 = avr. 75, mai 75, juin 60 → (300 000 − 95 000) / 300 000 = 70 %.
    assert.equal(l.serie?.points[2].valeur, 70);
  });

  test("la comparaison ne change pas l'historique (portée des critères)", () => {
    const d = donnees(DOUZE_MOIS);
    const sans = lireElement(pnl("taux_marge_brute"), sources(d));
    const avec = lireElement({ ...(pnl("taux_marge_brute") as Extract<SourceElement, { type: "passe_pnl" }>), comparaison: "n_1" }, sources(d));
    assert.deepEqual(avec.serie?.points, sans.serie?.points);
  });
});

// --- 2. Moyenne -------------------------------------------------------------------------------

describe("2. Moyenne des périodes", () => {
  test("moyenne simple des périodes, comparée au seuil, avec son décompte", () => {
    const h = evaluerHistorique([10, 20, 30], ">=", 20, "moyenne", null, "month");
    assert.equal(h.moyenne, 20);
    assert.equal(h.resultat, "satisfait");
    assert.equal(h.satisfaits, 2);
    assert.equal(h.nonSatisfaits, 1);
    assert.equal(evaluerHistorique([10, 20, 29], ">=", 20, "moyenne", null, "month").resultat, "non_satisfait");
  });

  test("moyenne des taux mensuels ≠ taux de l'historique : les deux sont distingués", () => {
    // Deux mois : 90 % sur 10 000 €, 50 % sur 90 000 €. Moyenne simple 70 %, taux agrégé 54 %.
    const d = donnees([...mois("2026-10", 10_000, 1_000), ...mois("2026-11", 90_000, 45_000)]);
    const l = lireElement(pnl("taux_marge_brute"), sources(d));
    const ev = evaluerElement(seuil(">=", 70, "moyenne"), null, l);
    assert.equal(ev.historique?.moyenne, 70);
    assert.equal(l.historiqueAgrege?.valeur, 54);
    // Dix mois sans données : la moyenne est partielle, le résultat global non concluant.
    assert.equal(ev.resultat, "indetermine");
    assert.equal(ev.historique?.evaluables, 2);
    assert.equal(ev.historique?.nonEvaluables, 10);
  });

  test("une période manquante : moyenne partielle affichée, résultat non concluant", () => {
    const h = evaluerHistorique([80, null, 90], ">=", 70, "moyenne", null, "quarter");
    assert.equal(h.moyenne, 85);
    assert.equal(h.resultat, "indetermine");
    assert.match(h.raison!, /1 trimestre non évaluable sur 3/);
  });
});

// --- 3. Chaque période -------------------------------------------------------------------------

describe("3. Chaque période", () => {
  test("satisfait seulement si toutes les périodes le sont ; les décomptes restent affichés", () => {
    const tous = evaluerHistorique([75, 76, 80, 70], ">=", 70, "chaque", null, "quarter");
    assert.equal(tous.resultat, "satisfait");
    const un = evaluerHistorique([75, 69.9, 80, 70], ">=", 70, "chaque", null, "quarter");
    assert.equal(un.resultat, "non_satisfait");
    assert.equal(un.satisfaits, 3);
    assert.equal(un.nonSatisfaits, 1);
    assert.equal(un.tauxSatisfaction, 75);
    assert.deepEqual(
      lignesDecompte(un).map((l) => l.texte),
      ["3 trimestres sur 4 évaluables — 75\u00a0%", "1 trimestre sur 4 évaluables — 25\u00a0%", "0 trimestre sur 4"]
    );
  });

  test("sur le P&L : 9 mois sur 12 à 75 %, 3 à 60 % → « chaque » non satisfait, 75 % de satisfaction", () => {
    const l = lireElement(pnl("taux_marge_brute"), sources(donnees(DOUZE_MOIS)));
    const ev = evaluerElement(seuil(">=", 70, "chaque"), null, l);
    assert.equal(ev.resultat, "non_satisfait");
    assert.equal(ev.historique?.satisfaits, 9);
    assert.equal(ev.historique?.tauxSatisfaction, 75);
    assert.equal(formatDecompte(9, 12, "month"), "9 mois sur 12");
  });
});

// --- 4. Fréquence minimale -----------------------------------------------------------------------

describe("4. Fréquence minimale", () => {
  const dixSurDouze = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0];
  test("10 mois sur 12 (83,3 %) : 80 % satisfait, 90 % non satisfait", () => {
    assert.equal(evaluerHistorique(dixSurDouze, ">=", 1, "frequence", 80, "month").resultat, "satisfait");
    assert.equal(evaluerHistorique(dixSurDouze, ">=", 1, "frequence", 90, "month").resultat, "non_satisfait");
  });
  test("comparaison sans arrondi : 83,33… % < 83,34 % ; 80 % pile = satisfait", () => {
    assert.equal(evaluerHistorique(dixSurDouze, ">=", 1, "frequence", 83.34, "month").resultat, "non_satisfait");
    assert.equal(evaluerHistorique(dixSurDouze, ">=", 1, "frequence", 83.33, "month").resultat, "satisfait");
    assert.equal(evaluerHistorique([1, 1, 1, 1, 0], ">=", 1, "frequence", 80, "year").resultat, "satisfait");
  });
  test("0 % et 100 % ; fréquence absente = critère incomplet, jamais 0", () => {
    assert.equal(evaluerHistorique([0, 0], ">=", 1, "frequence", 0, "month").resultat, "satisfait");
    assert.equal(evaluerHistorique([1, 0], ">=", 1, "frequence", 100, "month").resultat, "non_satisfait");
    assert.equal(evaluerHistorique([1, 1], ">=", 1, "frequence", null, "month").resultat, "a_completer");
    const dossier: DossierDecision = {
      version: 1,
      elements: [element("e", pnl("taux_marge_brute"), { critere: seuil(">=", 70, "frequence", null) })],
      decision: { retenue: "D", changement: "", justification: "J", reserves: "" },
    };
    const lectures = new Map([["e", lireElement(pnl("taux_marge_brute"), sources(donnees(DOUZE_MOIS)))]]);
    assert.match(erreurValidation(dossier, lectures, false)!, /fréquence minimale/);
  });
  test("le seuil et la fréquence se disent distinctement", () => {
    const l = lireElement(pnl("taux_marge_brute"), sources(donnees(DOUZE_MOIS)));
    assert.equal(libelleCritere(seuil(">=", 70, "frequence", 80), l), "Au moins 80 % des périodes ≥ 70 %");
  });
});

// --- 5. Opérateurs et unités -----------------------------------------------------------------------

describe("5. Opérateurs, valeurs limites et unités", () => {
  test("≥ / > / ≤ / < sur l'égalité, zéro, négatifs et décimales", () => {
    assert.equal(respecteSeuil(70, ">=", 70), true);
    assert.equal(respecteSeuil(70, ">", 70), false);
    assert.equal(respecteSeuil(70, "<=", 70), true);
    assert.equal(respecteSeuil(70, "<", 70), false);
    assert.equal(respecteSeuil(0, ">=", 0), true);
    assert.equal(respecteSeuil(0, ">", 0), false);
    assert.equal(respecteSeuil(-5, "<=", -3), true);
    assert.equal(respecteSeuil(-2, "<", -3), false);
    // Bruit flottant écarté : 0,1 + 0,2 vaut bien 0,3.
    assert.equal(respecteSeuil(0.1 + 0.2, "<=", 0.3), true);
    assert.equal(respecteSeuil(12.35, ">", 12.34), true);
  });
  test("unités €, %, jours dans l'énoncé du critère", () => {
    const eur = lireElement(pnl("encaissements"), sources(donnees(DOUZE_MOIS)));
    const pct = lireElement(pnl("taux_marge_brute"), sources(donnees(DOUZE_MOIS)));
    assert.match(libelleCritere(seuil(">=", 100_000), eur), /^Valeur ≥ 100\s000\s€$/);
    assert.equal(libelleCritere(seuil("<=", 3.5, "chaque"), pct), "Chaque période ≤ 3,5 %");
    assert.equal(libelleCritere(seuil("<=", 45, "moyenne"), { unite: "jours", uniteLibre: null }), "Moyenne des périodes ≤ 45 j");
  });
});

// --- 6. Données manquantes ----------------------------------------------------------------------------

describe("6. Données manquantes : la vraie cause, jamais 0", () => {
  test("cause principale : celle de la période sélectionnée quand elle manque, sinon la plus fréquente (la plus récente à égalité)", () => {
    const pt = (valeur: number | null, cause?: "aucune_donnee" | "denominateur_nul", selectionnee?: boolean) => ({ libelle: "p", valeur, cause, selectionnee });
    assert.equal(causeDominante([pt(1), pt(null, "denominateur_nul"), pt(null, "aucune_donnee", true)]), "aucune_donnee");
    assert.equal(causeDominante([pt(null, "aucune_donnee"), pt(null, "denominateur_nul"), pt(1, undefined, true)]), "denominateur_nul");
    assert.equal(causeDominante([pt(null, "aucune_donnee"), pt(null, "aucune_donnee"), pt(null, "denominateur_nul"), pt(1, undefined, true)]), "aucune_donnee");
    assert.equal(causeDominante([pt(1), pt(2, undefined, true)]), null);
  });

  test("cas « marge brute ≥ 70 % non évaluable » : mois sans transaction = aucune donnée, pas un dénominateur nul", () => {
    // Données jusqu'en septembre seulement ; novembre (mois sélectionné) n'a aucune transaction.
    const d = donnees(DOUZE_MOIS.filter((t) => t.transactionDate < "2026-10-01"));
    const l = lireElement(pnl("taux_marge_brute"), sources(d));
    assert.equal(l.valeur, null);
    assert.equal(l.cause, "aucune_donnee");
    assert.match(l.raison!, /Aucune transaction synchronisée sur la période \(dernière opération lue : 10 sept\. 2026\)/);
    const ev = evaluerElement(seuil(">=", 70), null, l);
    assert.equal(ev.resultat, "indetermine");
    assert.equal(ev.cause, "aucune_donnee");
    // L'historique, lui, reste évaluable sur les mois qui ont des données.
    assert.equal(ev.historique?.evaluables, 10);
    assert.equal(ev.historique?.nonEvaluables, 2);
    assert.equal(statutSuggere(ev.resultat), "non_concluant");
  });

  test("dénominateur nul : un mois avec des coûts mais sans encaissement", () => {
    const d = donnees([...mois("2026-10", 50_000, 10_000), tx("2026-11-12", -5_000, "achats")]);
    const l = lireElement(pnl("taux_marge_brute"), sources(d));
    assert.equal(l.valeur, null);
    assert.equal(l.cause, "denominateur_nul");
    // Un montant, lui, vaut réellement zéro : ce n'est pas une donnée manquante.
    const ca = lireElement(pnl("encaissements"), sources(d));
    assert.equal(ca.valeur, 0);
    assert.equal(ca.cause, null);
  });

  test("période antérieure à l'historique, axe manquant, hors offre", () => {
    const d = donnees(mois("2026-11", 10_000, 1_000));
    const l = lireElement(pnl("taux_marge_brute"), sources(d));
    assert.equal(l.serie?.points[0].cause, "aucune_donnee");
    assert.match(l.serie!.points[0].raison!, /l'historique commence le/);
    assert.equal(lireElement(pnl("taux_marge_brute"), { ...sources(d), passe: { donnees: d, axeAConfigurer: true } }).cause, "parametre_manquant");
    assert.equal(
      lireElement(pnl("delai_clients"), sources(d, { droits: { passe: true, bfr: true, futur: true, delaiClients: false, delaiFournisseurs: true } })).cause,
      "hors_offre"
    );
    assert.equal(lireElement(pnl("taux_marge_brute"), { ...sources(d), passe: null, passeErreur: "Lecture impossible." }).cause, "erreur");
  });

  test("tout manquant : aucun taux, résultat non concluant", () => {
    const h = evaluerHistorique([null, null, null, null], ">=", 70, "frequence", 80, "semester");
    assert.equal(h.tauxSatisfaction, null);
    assert.equal(h.moyenne, null);
    assert.equal(h.resultat, "indetermine");
    assert.match(h.raison!, /Aucun semestre évaluable/);
    assert.equal(lignesDecompte(h)[0].texte, "0 semestre sur 0 — aucun taux");
    assert.equal(lignesDecompte(h)[2].texte, "4 semestres sur 4");
  });

  test("non évaluable : ni 0, ni satisfait, ni non satisfait ; taux sur les évaluables", () => {
    const h = evaluerHistorique([75, null, 60, 75, 75, 75, 75, 75, 75, null, 60, 75], ">=", 70, "frequence", 50, "month");
    assert.deepEqual([h.satisfaits, h.nonSatisfaits, h.nonEvaluables, h.evaluables, h.total], [8, 2, 2, 10, 12]);
    assert.equal(h.tauxSatisfaction, 80);
    assert.equal(h.resultat, "indetermine");
    assert.equal(lignesDecompte(h)[0].texte, "8 mois sur 10 évaluables — 80 %");
    assert.equal(lignesDecompte(h)[2].texte, "2 mois sur 12");
  });
});

// --- 7. Graphique et évaluation : mêmes données ---------------------------------------------------------

describe("7. Le graphique relit l'évaluation", () => {
  test("un résultat par point, dans l'ordre de la série ; couleur = résultat, pas signe", () => {
    const l = lireElement(pnl("taux_marge_brute"), sources(donnees(DOUZE_MOIS)));
    const ev = evaluerElement(seuil(">=", 70, "frequence", 80), null, l);
    assert.equal(ev.historique?.resultats.length, l.serie?.points.length);
    l.serie!.points.forEach((p, i) => assert.equal(ev.historique!.resultats[i], p.valeur! >= 70 ? "satisfait" : "non_satisfait"));
    // ≤ : les mêmes valeurs positives deviennent satisfaites (couleur par résultat, jamais par signe).
    const inverse = evaluerElement(seuil("<=", 70, "chaque"), null, l);
    assert.equal(inverse.historique?.resultats[2], "satisfait");
  });
  test("période sélectionnée seule : le résultat porte sur elle, le décompte reste fourni", () => {
    const l = lireElement(pnl("taux_marge_brute"), sources(donnees(DOUZE_MOIS)));
    const ev = evaluerElement(seuil(">=", 70), null, l);
    assert.equal(ev.resultat, "satisfait");
    assert.equal(ev.historique?.portee, "periode");
    assert.equal(ev.historique?.satisfaits, 9);
  });
});

// --- 8. Catalogue commun Décision / Suivi ------------------------------------------------------------

function facture(cote: "client" | "fournisseur", emise: string, reglee: string | null, ht = 1_000, id = `${cote}-${emise}-${reglee}`): FactureBfr {
  return {
    pennylaneId: id,
    type: cote,
    numero: id,
    tiers: "Tiers",
    dateEmission: emise,
    echeance: null,
    devise: "EUR",
    montantTtc: ht * 1.2,
    montantHt: ht,
    resteTtc: reglee === null ? ht * 1.2 : 0,
    resteHt: reglee === null ? ht : 0,
    exclusion: null,
    factureAvoireeId: null,
    reglements: reglee === null ? null : [{ date: reglee, montant: ht * 1.2 }],
  };
}

describe("8. Un seul catalogue d'indicateurs", () => {
  test("EBITDA, coûts, créances, dettes et délais sont dans le catalogue commun", () => {
    for (const cle of ["ebitda", "taux_ebitda", "couts_directs", "couts_structure", "poids_couts_structure", "creances_clients", "dettes_fournisseurs", "delai_clients", "delai_fournisseurs"]) {
      assert.ok(CLES_KPI_AUTO.includes(cle as never), cle);
    }
    // Décision ne définit rien elle-même : libellé, unité, sens viennent du catalogue.
    for (const cle of CLES_LIGNES_PNL) {
      assert.equal(definitionLigne(cle).libelle, CATALOGUE_KPI[cle].libelle);
      assert.equal(definitionLigne(cle).unite, CATALOGUE_KPI[cle].unite);
    }
    // Terminologie de l'onglet BFR, jamais « DSO » / « DPO ».
    assert.equal(CATALOGUE_KPI.delai_clients.libelle, "Délai clients");
    assert.equal(CATALOGUE_KPI.delai_fournisseurs.unite, "jours");
    assert.ok(!CLES_KPI_AUTO.some((c) => /dso|dpo/i.test(c) || /DSO|DPO/.test(CATALOGUE_KPI[c].libelle)));
  });

  test("même calcul : Décision lit mesurerSurPeriode (pas de second moteur)", () => {
    const d = donnees(DOUZE_MOIS);
    const p = { debut: "2026-02-01", fin: "2026-02-28" };
    for (const cle of ["taux_marge_brute", "couts_directs", "ebitda"] as const) {
      assert.equal(mesurerLigne(cle, d, p).valeur, mesurerSurPeriode(cle, d, p).valeur);
    }
  });

  test("délai clients : cohorte des factures émises, pondérée HT, comme l'onglet BFR", () => {
    const factures = [facture("client", "2026-11-03", "2026-11-23", 1_000), facture("client", "2026-11-10", "2026-12-10", 3_000), facture("client", "2026-10-01", "2026-10-11")];
    const d = donnees(DOUZE_MOIS, { factures });
    const l = lireElement(pnl("delai_clients"), sources(d));
    // (20 j × 1 000 + 30 j × 3 000) / 4 000 = 27,5 j.
    assert.equal(l.valeur, 27.5);
    assert.equal(l.unite, "jours");
    assert.equal(l.serie?.points[10].valeur, 10);
    // Mois sans facture : aucune donnée, pas un délai nul.
    assert.equal(l.serie?.points[0].cause, "aucune_donnee");
    const ouverte = lireElement(pnl("delai_clients", "2026-12-01"), sources(donnees(DOUZE_MOIS, { factures: [facture("client", "2026-12-02", null)] })));
    assert.equal(ouverte.cause, "donnees_manquantes");
  });

  test("créances et dettes : situations validées, jamais additionnées ; composante absente = sans valeur", () => {
    const d = donnees(DOUZE_MOIS, {
      situationsBfr: [
        { date: "2026-10-31", bfr: 50_000, creances: 80_000, dettes: 40_000 },
        { date: "2026-11-30", bfr: 55_000, creances: 85_000, dettes: 42_000 },
      ],
    });
    const l = lireElement({ type: "passe_bfr", cle: "creances_clients", comparaison: "precedente" }, sources(d));
    assert.equal(l.valeur, 85_000);
    assert.equal(l.comparaison?.valeur, 80_000);
    assert.equal(l.serie?.points.length, 12);
    assert.equal(l.serie?.points[11].valeur, 85_000);
    assert.equal(l.serie?.points[9].valeur, null);
    assert.equal(l.serie?.points[9].cause, "aucune_donnee");
  });

  test("le Suivi reprend les indicateurs du dossier sans doublon ; l'offre s'applique partout", () => {
    const prep = preparationSuivi(
      {
        elements: [
          element("a", pnl("ebitda")),
          element("b", { type: "passe_bfr", cle: "dettes_fournisseurs", comparaison: "aucune" }),
          element("c", pnl("delai_clients")),
          element("d", pnl("ebitda")),
        ],
        decision: { retenue: "R", changement: "", justification: "", reserves: "" },
      },
      true
    );
    assert.deepEqual(prep.indicateurs, ["ebitda", "dettes_fournisseurs", "delai_clients"]);
    const sansDelais = { passe: true, bfr: true, futur: true, delaiClients: false, delaiFournisseurs: false };
    assert.equal(indicateurAutorise("delai_clients", sansDelais), false);
    assert.equal(indicateurAutorise("creances_clients", sansDelais), true);
    assert.equal(indicateurAutorise("creances_clients", { ...sansDelais, bfr: false }), false);
    assert.deepEqual(besoinsDonnees(["delai_fournisseurs", "ebitda"]), { bfr: false, factures: true });
    assert.deepEqual(besoinsDuDossier([element("x", { type: "passe_bfr", comparaison: "aucune" })]), { bfr: true, factures: false });
  });

  test("Suivi : un coût cumulé se lit contre un plafond ; un délai s'exprime en jours positifs", () => {
    const a = calculerAtteinte(0, 100_000, 62_000, "down", true);
    assert.equal(a.etat, "plafond");
    assert.equal(libelleAtteinte(a, "ok").texte, "62 % du plafond consommé");
    const depasse = calculerAtteinte(0, 100_000, 110_000, "down", true);
    assert.equal(libelleAtteinte(depasse, "ok").texte, "Plafond dépassé de 10 %");
    assert.match(erreurCible(-5, "down", 40, "taux", "jours")!, /jours positifs/);
    assert.equal(erreurCible(150, "up", 40, "taux", "jours"), null);
    assert.match(erreurCible(0, "down", null, "cumulatif", "eur")!, /plafond/);
  });
});

// --- 9. Persistance et historique des décisions --------------------------------------------------------------

describe("9. Gel à la validation, décisions antérieures intactes", () => {
  const lecture = () => lireElement(pnl("taux_marge_brute"), sources(donnees(DOUZE_MOIS)));
  const dossier = (critere: Critere, extra: Partial<ElementDossier> = {}): DossierDecision => ({
    version: 1,
    elements: [element("e", pnl("taux_marge_brute"), { critere, statut: "valide", commentaire: " ok ", ...extra })],
    decision: { retenue: "Décider", changement: "", justification: "Parce que", reserves: "" },
  });
  const contexte = { organisation: "Org", donneesLuesLe: "2026-12-11T10:00:00.000Z", decideur: { id: null, email: null }, chantier: null, revisesId: null, numero: 1 };

  test("tout est figé : historique, causes, type d'objectif, seuils, décompte, taux, moyenne, statut, commentaire", () => {
    const photo = photographierDecision(dossier(seuil(">=", 70, "frequence", 80)), new Map([["e", lecture()]]), contexte);
    assert.equal(photo.version, 2);
    const e = photo.elements[0];
    assert.equal(e.evaluation?.historique?.portee, "frequence");
    assert.equal(e.evaluation?.historique?.frequence, 80);
    assert.equal(e.evaluation?.historique?.tauxSatisfaction, 75);
    assert.equal(e.evaluation?.resultat, "non_satisfait");
    assert.equal(e.resultat, "non_satisfait");
    assert.equal(e.lecture.serie?.points.length, 12);
    assert.equal(e.commentaire, "ok");
    // Relue de la base : identique, jamais recalculée.
    const relue = lirePhotographieDecision(JSON.parse(JSON.stringify(photo)));
    assert.deepEqual(relue, photo);
    assert.deepEqual(evaluationFigee(relue!.elements[0]), e.evaluation);
  });

  test("une décision validée avant cette version reste lisible, avec son seul résultat d'origine", () => {
    const ancienne = {
      version: 1,
      organisation: "Org",
      donneesLuesLe: "2026-12-01T10:00:00.000Z",
      decideur: { id: null, email: null },
      chantier: null,
      decision: { retenue: "Ancienne", changement: "", justification: "J", reserves: "" },
      elements: [
        {
          id: "e",
          source: pnl("taux_marge_brute"),
          lecture: { ...lecture(), serie: { titre: "Douze derniers mois, mois par mois", forme: "barres", unite: "pct", points: [{ libelle: "Novembre 2026", valeur: 71 }] }, cause: undefined },
          critere: { type: "seuil", porte: "valeur", operateur: ">=", seuil: 70 },
          reponse: null,
          resultat: "satisfait",
          statut: "valide",
          commentaire: "",
        },
      ],
      revision: { revisesId: null, numero: 1 },
    };
    const photo = lirePhotographieDecision(ancienne);
    assert.ok(photo);
    const ev = evaluationFigee(photo.elements[0]);
    assert.equal(ev.resultat, "satisfait");
    assert.equal(ev.historique, null);
  });

  test("critère : portée et fréquence relues ; un critère antérieur reste « période sélectionnée »", () => {
    const relu = lireDossier(JSON.parse(JSON.stringify(dossier(seuil("<", 3.5, "frequence", 90)))));
    assert.deepEqual(relu.elements[0].critere, { type: "seuil", porte: "valeur", operateur: "<", seuil: 3.5, portee: "frequence", frequence: 90 });
    const ancien = lireDossier({ elements: [{ id: "e", source: pnl("ebitda"), critere: { type: "seuil", porte: "valeur", operateur: ">=", seuil: 1 } }] });
    assert.deepEqual(ancien.elements[0].critere, { type: "seuil", porte: "valeur", operateur: ">=", seuil: 1 });
    // Fréquence hors 0–100 : relue comme à saisir, jamais bornée en silence.
    const hors = lireDossier({ elements: [{ id: "e", source: pnl("ebitda"), critere: { type: "seuil", porte: "valeur", operateur: ">=", seuil: 1, portee: "frequence", frequence: 120 } }] });
    assert.equal((hors.elements[0].critere as { frequence: number | null }).frequence, null);
  });

  test("statut conservé mais réévaluation signalée quand le calcul change", () => {
    const l = lecture();
    const ev = evaluerElement(seuil(">=", 70, "chaque"), null, l);
    const sig = signatureEvaluation(ev, l);
    const el = element("e", pnl("taux_marge_brute"), { statut: "non_valide", signature: sig });
    assert.equal(reevaluationNecessaire(el, sig), false);
    const autre = evaluerElement(seuil(">=", 60, "chaque"), null, l);
    assert.equal(reevaluationNecessaire(el, signatureEvaluation(autre, l)), true);
    // Aucun statut posé : rien à signaler.
    assert.equal(reevaluationNecessaire({ statut: "non_evalue", signature: sig }, "x"), false);
    // La photographie garde le signal.
    const photo = photographierDecision(
      { ...dossier(seuil(">=", 60, "chaque")), elements: [{ ...el, critere: seuil(">=", 60, "chaque") }] },
      new Map([["e", l]]),
      contexte
    );
    assert.equal(photo.elements[0].reevaluationNecessaire, true);
    assert.equal(photo.elements[0].statut, "non_valide");
  });
});

// --- 10. Restitution PDF et non-régression -----------------------------------------------------------------

describe("10. PDF : historique, objectifs et décomptes figés, lisibles sans interaction", () => {
  test("le PDF se compose depuis la photographie version 2", async () => {
    const { readFile, writeFile } = await import("node:fs/promises");
    const path = await import("node:path");
    const { genererPdfDecision } = await import("./actionDecisionPdf");
    // Un mois d'EBITDA négatif (mai) : son étiquette s'écrit sous la barre, jamais sur l'axe.
    const d = donnees([...DOUZE_MOIS.filter((t) => t.transactionDate < "2026-10-01"), ...mois("2026-05", 0, 120_000)]);
    const s = sources(d);
    const elements: ElementDossier[] = [
      element("a", pnl("taux_marge_brute"), { critere: seuil(">=", 70, "frequence", 80), statut: "non_concluant", commentaire: "Deux mois sans données." }),
      element("b", pnl("taux_marge_brute", "2026-07-01", "quarter"), { critere: seuil(">=", 70, "moyenne"), statut: "valide" }),
      element("c", pnl("encaissements"), { critere: seuil(">=", 90_000, "chaque") }),
      element("d", pnl("ebitda"), { critere: seuil(">", 0, "frequence", 75) }),
    ];
    const photo = photographierDecision(
      { version: 1, elements, decision: { retenue: "Relever les prix", changement: "", justification: "Marge sous tension.", reserves: "" } },
      new Map(elements.map((e) => [e.id, lireElement(e.source, s)] as const)),
      { organisation: "Société test", donneesLuesLe: "2026-12-11T10:00:00.000Z", decideur: { id: null, email: null }, chantier: null, revisesId: null, numero: 1 }
    );
    const police = (f: string) => readFile(path.join(import.meta.dirname, "../public/fonts", f)).then((b) => new Uint8Array(b));
    const octets = (await genererPdfDecision(photo, { valideeLe: "2026-12-11T10:05:00.000Z" }, police)) as ArrayBuffer;
    if (process.env.PDF_DECISION_HISTORIQUE_SORTIE) await writeFile(process.env.PDF_DECISION_HISTORIQUE_SORTIE, Buffer.from(octets));
    assert.ok(Buffer.from(octets).toString("latin1").startsWith("%PDF-"));
    assert.ok(octets.byteLength > 10_000);
  });
});
