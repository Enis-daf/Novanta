import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { appliquerDecisions, consoliderSolde, origineDepuisLigne, ORIGINE_SOLDE_INCONNUE, compteDepuisPennylane, dateParisISO, DEVISE_NOVANTA, type CompteBancaire, type DecisionCompte } from "./soldeBancaire";

// Réponse réelle de GET /api/external/v2/bank_accounts (QANNT, 26/11/2026 17:17 UTC), champs utiles.
const REEL = [
  { id: 15637438464, name: "Compte courant S.A.S. QANNT", currency: "EUR", balance: "258518.95", updated_at: "2026-11-26T15:20:59.895003Z" },
  { id: 12717932544, name: "COMPTE COURANT S.A.S. QANNT", currency: "EUR", balance: "37831.98", updated_at: "2026-11-06T06:04:37.467727Z" },
];
const comptes = (items: unknown[]): CompteBancaire[] => items.map((i) => compteDepuisPennylane(i as never));
const inclus = (...ids: string[]): DecisionCompte[] => ids.map((id) => ({ pennylaneId: id, inclus: true }));
const exclus = (...ids: string[]): DecisionCompte[] => ids.map((id) => ({ pennylaneId: id, inclus: false }));

describe("lecture d'un compte Pennylane", () => {
  test("cas réel : identifiant en texte, solde en nombre, devise", () => {
    assert.deepEqual(comptes(REEL)[0], { pennylaneId: "15637438464", nom: "Compte courant S.A.S. QANNT", devise: "EUR", solde: 258518.95 });
  });

  test("solde nul réel : 0, pas une absence", () => {
    assert.equal(compteDepuisPennylane({ id: 1, name: "A", currency: "EUR", balance: "0.0" }).solde, 0);
    assert.equal(compteDepuisPennylane({ id: 1, name: "A", currency: "EUR", balance: "-1250.40" }).solde, -1250.4);
  });

  test("solde absent ou illisible : null, jamais 0", () => {
    for (const balance of [undefined, null, "", "abc", "12,50", "NaN", "1e3"]) {
      assert.equal(compteDepuisPennylane({ id: 1, name: "A", currency: "EUR", balance } as never).solde, null, String(balance));
    }
  });

  test("devise absente : EUR (valeur par défaut documentée par Pennylane)", () => {
    assert.equal(compteDepuisPennylane({ id: 1, name: "A", balance: "1" } as never).devise, "EUR");
  });
});

describe("consolidation du solde", () => {
  test("cas réel QANNT, deux comptes inclus : 296 350,93 €", () => {
    const r = consoliderSolde(comptes(REEL), inclus("15637438464", "12717932544"));
    assert.equal(r.statut, "ok");
    assert.equal(r.statut === "ok" && r.total, 296350.93);
    assert.deepEqual(r.statut === "ok" && r.inclus.map((c) => c.pennylaneId), ["15637438464", "12717932544"]);
  });

  test("un seul compte", () => {
    const r = consoliderSolde(comptes([REEL[1]]), inclus("12717932544"));
    assert.equal(r.statut === "ok" && r.total, 37831.98);
  });

  test("compte exclu par l'utilisateur : hors total, listé comme exclu", () => {
    const r = consoliderSolde(comptes(REEL), [...inclus("15637438464"), ...exclus("12717932544")]);
    assert.equal(r.statut === "ok" && r.total, 258518.95);
    assert.deepEqual(r.statut === "ok" && r.exclus.map((c) => c.pennylaneId), ["12717932544"]);
  });

  test("solde négatif compté normalement", () => {
    const r = consoliderSolde(
      comptes([...REEL, { id: 3, name: "Découvert", currency: "EUR", balance: "-4000.5" }]),
      inclus("15637438464", "12717932544", "3")
    );
    assert.equal(r.statut === "ok" && r.total, 292350.43);
  });

  test("solde nul réel : total 0 accepté", () => {
    const r = consoliderSolde(comptes([{ id: 9, name: "Vide", currency: "EUR", balance: "0.00" }]), inclus("9"));
    assert.equal(r.statut, "ok");
    assert.equal(r.statut === "ok" && r.total, 0);
  });

  test("addition au centime, sans erreur d'arrondi", () => {
    const r = consoliderSolde(
      comptes([{ id: 1, name: "A", currency: "EUR", balance: "0.1" }, { id: 2, name: "B", currency: "EUR", balance: "0.2" }]),
      inclus("1", "2")
    );
    assert.equal(r.statut === "ok" && r.total, 0.3);
  });

  test("compte dans une autre devise : signalé, jamais additionné", () => {
    const r = consoliderSolde(comptes([...REEL, { id: 5, name: "Compte USD", currency: "USD", balance: "9999" }]), inclus("15637438464", "12717932544"));
    assert.equal(r.statut === "ok" && r.total, 296350.93);
    assert.deepEqual(r.statut === "ok" && r.autresDevises.map((c) => c.pennylaneId), ["5"]);
  });

  test("compte inclus passé dans une autre devise : erreur, pas de total partiel", () => {
    const r = consoliderSolde(comptes([{ ...REEL[0], currency: "USD" }, REEL[1]]), inclus("15637438464", "12717932544"));
    assert.equal(r.statut, "erreur");
    assert.equal(r.statut === "erreur" && r.raison, "compte_autre_devise");
  });

  test("nouveau compte : à décider, aucun total", () => {
    const r = consoliderSolde(comptes([...REEL, { id: 7, name: "Compte bloqué", currency: "EUR", balance: "50000" }]), inclus("15637438464", "12717932544"));
    assert.equal(r.statut, "a_decider");
    assert.deepEqual(r.statut === "a_decider" && r.nouveaux.map((c) => c.pennylaneId), ["7"]);
  });

  test("première synchronisation : tous les comptes sont à décider", () => {
    const r = consoliderSolde(comptes(REEL), []);
    assert.equal(r.statut, "a_decider");
    assert.equal(r.statut === "a_decider" && r.nouveaux.length, 2);
  });

  test("nouveau compte dans une autre devise : signalé, ne bloque pas", () => {
    const r = consoliderSolde(comptes([...REEL, { id: 5, name: "Compte USD", currency: "USD", balance: "1" }]), inclus("15637438464", "12717932544"));
    assert.equal(r.statut, "ok");
  });

  test("compte sélectionné absent de Pennylane : erreur, jamais de total partiel", () => {
    const r = consoliderSolde(comptes([REEL[0]]), inclus("15637438464", "12717932544"));
    assert.equal(r.statut, "erreur");
    assert.equal(r.statut === "erreur" && r.raison, "compte_absent");
    assert.deepEqual(r.statut === "erreur" && r.comptes, ["12717932544"]);
  });

  test("compte exclu absent de Pennylane : sans incidence", () => {
    const r = consoliderSolde(comptes([REEL[0]]), [...inclus("15637438464"), ...exclus("12717932544")]);
    assert.equal(r.statut === "ok" && r.total, 258518.95);
  });

  test("solde illisible sur un compte inclus : erreur, jamais 0", () => {
    const r = consoliderSolde(comptes([REEL[0], { ...REEL[1], balance: null }]), inclus("15637438464", "12717932544"));
    assert.equal(r.statut, "erreur");
    assert.equal(r.statut === "erreur" && r.raison, "solde_illisible");
  });

  test("solde illisible sur un compte exclu : sans incidence", () => {
    const r = consoliderSolde(comptes([REEL[0], { ...REEL[1], balance: null }]), [...inclus("15637438464"), ...exclus("12717932544")]);
    assert.equal(r.statut, "ok");
  });

  test("aucun compte inclus : erreur, pas un solde de 0", () => {
    const r = consoliderSolde(comptes(REEL), exclus("15637438464", "12717932544"));
    assert.equal(r.statut, "erreur");
    assert.equal(r.statut === "erreur" && r.raison, "aucun_compte_inclus");
  });

  test("aucun compte chez Pennylane : erreur, pas un solde de 0", () => {
    const r = consoliderSolde([], []);
    assert.equal(r.statut, "erreur");
    assert.equal(r.statut === "erreur" && r.raison, "aucun_compte_inclus");
  });

  test("la devise de Novanta est l'euro", () => {
    assert.equal(DEVISE_NOVANTA, "EUR");
  });
});

describe("date du relevé : jour de la récupération, à Paris", () => {
  test("26/11 à 17:17 UTC -> 2026-11-26", () => {
    assert.equal(dateParisISO(new Date("2026-11-26T17:17:10Z")), "2026-11-26");
  });

  test("23:30 UTC est déjà le lendemain à Paris", () => {
    assert.equal(dateParisISO(new Date("2026-11-26T23:30:00Z")), "2026-11-27");
  });

  test("heure d'été : 22:30 UTC le 30/06 est le 01/07 à Paris", () => {
    assert.equal(dateParisISO(new Date("2026-06-30T22:30:00Z")), "2026-07-01");
  });
});

describe("choix de l'utilisateur sur les comptes", () => {
  const connus = new Set(["1", "2", "3"]);

  test("inclure un nouveau compte, exclure un ancien : choix appliqués", () => {
    const r = appliquerDecisions([{ pennylaneId: "1", inclus: true }, { pennylaneId: "2", inclus: true }], [{ pennylaneId: "2", inclus: false }, { pennylaneId: "3", inclus: true }], connus);
    assert.deepEqual(r, [{ pennylaneId: "1", inclus: true }, { pennylaneId: "2", inclus: false }, { pennylaneId: "3", inclus: true }]);
  });

  test("compte inconnu ou choix non booléen : ignoré", () => {
    const r = appliquerDecisions([{ pennylaneId: "1", inclus: true }], [{ pennylaneId: "999", inclus: true }, { pennylaneId: "1", inclus: null }], connus);
    assert.deepEqual(r, [{ pennylaneId: "1", inclus: true }]);
  });

  test("décision mémorisée d'un compte disparu : jamais effacée en silence", () => {
    const r = appliquerDecisions([{ pennylaneId: "ancien", inclus: true }], [], connus);
    assert.deepEqual(r, [{ pennylaneId: "ancien", inclus: true }]);
  });
});

describe("origine du solde affichée", () => {
  test("solde Pennylane : instant de récupération et comptes additionnés", () => {
    const detail = { inclus: [{ pennylaneId: "1", nom: "A", devise: "EUR", solde: 10 }], exclus: [], autresDevises: [] };
    assert.deepEqual(origineDepuisLigne({ balance_source: "pennylane", balance_fetched_at: "2026-11-26T17:17:10Z", balance_accounts: detail }), {
      source: "pennylane",
      recupereLe: "2026-11-26T17:17:10Z",
      detail,
    });
  });

  test("saisie manuelle : ni date de récupération ni détail", () => {
    assert.deepEqual(origineDepuisLigne({ balance_source: "manual", balance_fetched_at: "2026-11-26T17:17:10Z" }), { source: "manual", recupereLe: null, detail: null });
  });

  test("avant cette version (colonnes vides ou absentes) : origine inconnue", () => {
    assert.deepEqual(origineDepuisLigne({}), { source: null, recupereLe: null, detail: null });
    assert.deepEqual(origineDepuisLigne(null), ORIGINE_SOLDE_INCONNUE);
  });
});
