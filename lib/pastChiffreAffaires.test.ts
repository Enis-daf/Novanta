import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  caCertainExercice,
  caFactureADate,
  FactureVenteCa,
  PrevisionnelleCa,
  previsionnellesDeLExercice,
  rapportHtTtc,
} from "./pastChiffreAffaires";
import { exclusionClient, factureBfrDepuisPennylane } from "./pastBfrPennylane";
import { getFiscalYearRange } from "./fiscalPeriods";
import { libelleExercice } from "./pastPdfPeriodes";
import { estPrevisionnelleActive } from "./facturesPrevisionnelles";

const CIVIL = { debut: "2026-01-01", fin: "2026-12-31" };
const AUJOURDHUI = "2026-12-03";

let n = 0;
function facture(p: Partial<FactureVenteCa> = {}): FactureVenteCa {
  n++;
  return {
    pennylaneId: `f${n}`,
    dateEmission: "2026-03-10",
    montantHt: 10_000,
    montantTtc: 12_000,
    exclusion: null,
    factureAvoireeId: null,
    ...p,
  };
}
const avoir = (credite: string | null, ht: number | null, date = "2026-06-01"): FactureVenteCa =>
  facture({ exclusion: "avoir", factureAvoireeId: credite, montantHt: ht, montantTtc: ht === null ? 0 : ht * 1.2, dateEmission: date });

const prev = (p: Partial<PrevisionnelleCa> = {}): PrevisionnelleCa => ({ montant: 12_000, dateFacturationPrevue: "2026-12-15", rapprochee: false, ...p });

const caFacture = (factures: FactureVenteCa[], periode = CIVIL, aujourdhui = AUJOURDHUI) => caFactureADate(factures, periode, aujourdhui).montant;

describe("CA facturé à date", () => {
  test("1-2. facture émise payée ou impayée : incluse (le paiement n'entre pas en jeu)", () => {
    // Le paiement n'est pas une donnée de ce calcul : deux factures émises comptent pour leur HT.
    assert.equal(caFacture([facture(), facture({ montantHt: 5_000 })]), 15_000);
  });

  test("3-4. brouillon, annulée, archivée, hors facture : exclues", () => {
    const exclues = (["brouillon", "annulee", "archivee", "hors_facture"] as const).map((exclusion) => facture({ exclusion }));
    assert.equal(caFacture([facture(), ...exclues]), 10_000);
  });

  test("3-4. statuts Pennylane réels : draft, cancelled, archived, proforma -> exclus ; partially_cancelled -> émise", () => {
    assert.equal(exclusionClient({ id: 1, status: "draft" }, 100), "brouillon");
    assert.equal(exclusionClient({ id: 1, draft: true, status: "upcoming" }, 100), "brouillon");
    assert.equal(exclusionClient({ id: 1, status: "cancelled" }, 100), "annulee");
    assert.equal(exclusionClient({ id: 1, status: "archived" }, 100), "archivee");
    assert.equal(exclusionClient({ id: 1, status: "proforma" }, 100), "hors_facture");
    assert.equal(exclusionClient({ id: 1, status: "estimate_pending" }, 100), "hors_facture");
    assert.equal(exclusionClient({ id: 1, status: "partially_cancelled" }, 100), null);
    assert.equal(exclusionClient({ id: 1, status: "paid" }, 100), null);
    assert.equal(exclusionClient({ id: 1, status: "upcoming" }, 100), null);
  });

  test("5. facture intégralement créditée (avoir lié) : contribution nulle", () => {
    const f = facture();
    assert.equal(caFacture([f, avoir(f.pennylaneId, 10_000)]), 0);
  });

  test("6. facture partiellement créditée : HT diminué de l'avoir, même si l'avoir est daté plus tard", () => {
    const f = facture();
    assert.equal(caFacture([f, avoir(f.pennylaneId, 2_000, "2026-11-30")]), 8_000);
    // Avoir lié daté APRÈS aujourd'hui : déduit quand même, il porte sur une facture de l'exercice.
    const g = facture();
    assert.equal(caFacture([g, avoir(g.pennylaneId, 2_000, "2027-02-01")]), 8_000);
  });

  test("6. plusieurs avoirs sur une facture : cumulés, jamais au-delà de la facture", () => {
    const f = facture();
    assert.equal(caFacture([f, avoir(f.pennylaneId, 3_000), avoir(f.pennylaneId, 4_000)]), 3_000);
    const g = facture();
    assert.equal(caFacture([g, avoir(g.pennylaneId, 12_000)]), 0);
  });

  test("7. facture hors exercice (avant, ou émise après aujourd'hui) : exclue, avec ses avoirs", () => {
    const ancienne = facture({ dateEmission: "2025-12-31" });
    assert.equal(caFacture([ancienne, avoir(ancienne.pennylaneId, 4_000, "2026-02-01"), facture({ dateEmission: "2026-12-04" })]), 0);
  });

  test("8. exercice décalé (01/04 -> 31/03) : bornes réelles de l'organisation", () => {
    const exercice = getFiscalYearRange("2026-12-03", { mois: 4, jour: 1 });
    assert.deepEqual(exercice, { debut: "2026-04-01", fin: "2027-03-31" });
    assert.equal(libelleExercice(exercice), "Exercice 2026/2027");
    const factures = [facture({ dateEmission: "2026-03-31" }), facture({ dateEmission: "2026-04-01", montantHt: 7_000 }), facture({ dateEmission: "2026-12-03", montantHt: 1_000 })];
    assert.equal(caFacture(factures, exercice), 8_000);
    // Début d'exercice en cours d'année : la veille appartient à l'exercice précédent.
    assert.deepEqual(getFiscalYearRange("2026-03-31", { mois: 4, jour: 1 }), { debut: "2025-04-01", fin: "2026-03-31" });
  });

  test("9. facture annulée par un avoir (cancelled) : ni comptée, ni son avoir déduit une seconde fois", () => {
    const annulee = facture({ exclusion: "annulee" });
    const autre = facture({ montantHt: 6_000 });
    assert.equal(caFacture([annulee, avoir(annulee.pennylaneId, 10_000), autre]), 6_000);
  });

  test("avoir sans facture connue : déduit à sa propre date d'émission, s'il est dans la période", () => {
    assert.equal(caFacture([facture(), avoir(null, 1_500, "2026-05-01")]), 8_500);
    assert.equal(caFacture([facture(), avoir("inconnue", 1_500, "2026-05-01")]), 8_500);
    assert.equal(caFacture([facture(), avoir(null, 1_500, "2025-05-01")]), 10_000);
  });

  test("montant HT absent : facture non comptée et dénombrée, jamais devinée", () => {
    const f = facture();
    const resultat = caFactureADate([facture({ montantHt: null }), f, avoir(f.pennylaneId, null), facture({ montantHt: 3_000 })], CIVIL, AUJOURDHUI);
    assert.deepEqual(resultat, { montant: 3_000, facturesSansHt: 2 });
  });

  test("adaptateur Pennylane : un avoir garde le lien vers la facture créditée, montants positifs", () => {
    const brute = { id: 77, status: "credit_note", amount: "-2400.0", currency: "EUR", currency_amount_before_tax: "-2000.0", date: "2026-06-01", credited_invoice: { id: 42 } };
    const f = factureBfrDepuisPennylane("client", brute, null)!;
    assert.equal(f.exclusion, "avoir");
    assert.equal(f.factureAvoireeId, "42");
    assert.equal(f.montantHt, 2_000);
  });
});

describe("CA certain — exercice", () => {
  // Rapport HT / TTC des factures de référence : 10 000 / 12 000.
  const base = () => [facture()];

  test("10. prévisionnelle à émettre dans l'exercice : ajoutée, ramenée en HT au rapport réel", () => {
    const factures = base();
    const ca = caFactureADate(factures, CIVIL, AUJOURDHUI);
    assert.equal(caCertainExercice(ca, [prev()], factures, CIVIL, AUJOURDHUI), 20_000);
  });

  test("10. prévisionnelle passée mais toujours « À facturer » : comptée (pas encore émise)", () => {
    const factures = base();
    const ca = caFactureADate(factures, CIVIL, AUJOURDHUI);
    assert.equal(caCertainExercice(ca, [prev({ dateFacturationPrevue: "2026-05-01" })], factures, CIVIL, AUJOURDHUI), 20_000);
  });

  test("11. prévisionnelle hors exercice, ou sans date de facturation : exclue", () => {
    const factures = base();
    const ca = caFactureADate(factures, CIVIL, AUJOURDHUI);
    const hors = [prev({ dateFacturationPrevue: "2027-01-01" }), prev({ dateFacturationPrevue: "2025-12-31" }), prev({ dateFacturationPrevue: "" })];
    assert.equal(caCertainExercice(ca, hors, factures, CIVIL, AUJOURDHUI), 10_000);
  });

  test("12. paiement prévu dans l'exercice mais facturation hors exercice : exclue (seule la date de facturation compte)", () => {
    // Le modèle ne porte que la date de facturation : la date d'encaissement n'est même pas lue.
    const p = { ...prev({ dateFacturationPrevue: "2027-01-15" }), dateEncaissementPrevue: "2026-12-20" };
    assert.deepEqual(previsionnellesDeLExercice([p], CIVIL), []);
  });

  test("13. prévisionnelle rapprochée d'une facture Pennylane : comptée une seule fois", () => {
    // Avant : prévisionnelle seule. Après émission et rapprochement : la vraie facture seule.
    const avant = caCertainExercice({ montant: 0, facturesSansHt: 0 }, [prev()], base(), CIVIL, AUJOURDHUI);
    const factures = [...base(), facture({ dateEmission: "2026-11-20" })];
    const ca = caFactureADate(factures, CIVIL, AUJOURDHUI);
    const apres = caCertainExercice(ca, [prev({ rapprochee: true })], factures, CIVIL, AUJOURDHUI);
    assert.equal(avant, 10_000);
    assert.equal(apres, 20_000);
    // Même règle que Futur, et elle seule.
    assert.equal(estPrevisionnelleActive({ rapprochement: null }), true);
  });

  test("14. facture et prévisionnelle ressemblantes sans rapprochement confirmé : aucune fusion", () => {
    const factures = [facture({ dateEmission: "2026-12-01" })];
    const ca = caFactureADate(factures, CIVIL, AUJOURDHUI);
    assert.equal(caCertainExercice(ca, [prev({ dateFacturationPrevue: "2026-12-01" })], factures, CIVIL, AUJOURDHUI), 20_000);
  });

  test("15. prévisionnelle supprimée (absente) ou de montant nul : contribution retirée", () => {
    const factures = base();
    const ca = caFactureADate(factures, CIVIL, AUJOURDHUI);
    assert.equal(caCertainExercice(ca, [], factures, CIVIL, AUJOURDHUI), 10_000);
    assert.equal(caCertainExercice(ca, [prev({ montant: 0 })], factures, CIVIL, AUJOURDHUI), 10_000);
  });

  test("aucune facture de référence pour le rapport HT / TTC : indisponible, jamais un taux supposé", () => {
    assert.equal(caCertainExercice({ montant: 0, facturesSansHt: 0 }, [prev()], [], CIVIL, AUJOURDHUI), null);
    // Sans prévisionnelle à convertir, le rapport n'est pas nécessaire.
    assert.equal(caCertainExercice({ montant: 0, facturesSansHt: 0 }, [], [], CIVIL, AUJOURDHUI), 0);
  });

  test("rapport HT / TTC : factures de l'exercice à date, sinon toutes les factures émises", () => {
    const factures = [facture({ dateEmission: "2025-06-01", montantHt: 100, montantTtc: 110 }), facture({ montantHt: 100, montantTtc: 120 })];
    assert.equal(rapportHtTtc(factures, CIVIL, AUJOURDHUI), 100 / 120);
    assert.equal(rapportHtTtc(factures.slice(0, 1), CIVIL, AUJOURDHUI), 100 / 110);
    assert.equal(rapportHtTtc([facture({ exclusion: "annulee" })], CIVIL, AUJOURDHUI), null);
  });
});
