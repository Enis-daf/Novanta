import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { projectionStrategique } from "./strategieConsolidation";
import type { LigneStrategique, ModeleStrategique } from "./strategieMoteur";
import { pnlLongTerme } from "./strategiePnl";
import { anneesProjection, indicateursAnnuels } from "./strategieIndicateurs";

// Long terme — histogrammes annuels CA / EBITDA / Cash en banque (tests L à P du brief).

const DEPART = "2026-12-08";
let compteur = 0;
const uid = () => `00000000-0000-4000-e000-${String(++compteur).padStart(12, "0")}`;
const ligne = (direction: "entree" | "sortie", montants: Record<string, number>, extra: Partial<LigneStrategique> = {}): LigneStrategique => ({
  id: uid(), direction, libelle: direction === "entree" ? "CA" : "Charges", mode: "annuel", nature: direction === "entree" ? "ca" : null, dateDebut: "2027-01-10", dateFin: null,
  modeMontants: "saisie", montantsAnnuels: montants, croissance: null, ponderations: null, repartitionRef: null, montant: null, sources: null, taux: null,
  decalage: "meme_periode", repartition: null, montantInitial: null, etage: direction === "sortie" ? "ebitda" : null, cible: null, ...extra,
});
const modele = (type: "activite" | "scenario", lignes: LigneStrategique[], actif = true): ModeleStrategique => ({ id: uid(), type, nom: type, actif, statut: "planifie", lignes, emprunts: [], bfr: null, position: 0 });
const ans = (v: number) => Object.fromEntries([2027, 2028, 2029, 2030, 2031].map((a) => [String(a), v]));

function calcul(modeles: ModeleStrategique[], soldeInitial = 100_000) {
  const projection = projectionStrategique({ soldeInitial, dateDepart: DEPART, horizonMois: 60, fluxTactiques: [{ date: "2027-01-15", montant: -20_000 }], modeles });
  const pnl = pnlLongTerme(projection.entreprise, anneesProjection(projection));
  return { projection, pnl, indicateurs: indicateursAnnuels(projection, pnl) };
}
const valeurP = (pnl: ReturnType<typeof pnlLongTerme>, cle: string, annee: number) => pnl.lignes.find((l) => l.cle === cle)!.valeurs[annee];

const activite = modele("activite", [ligne("entree", ans(1_200_000)), ligne("sortie", ans(900_000))]);

describe("L / M. CA et EBITDA : exactement les valeurs du P&L annuel", () => {
  test("une barre par année, mêmes valeurs au centime", () => {
    const { pnl, indicateurs } = calcul([activite]);
    assert.deepEqual(indicateurs.map((i) => i.annee), [2026, 2027, 2028, 2029, 2030, 2031]);
    for (const i of indicateurs) {
      assert.equal(i.ca, valeurP(pnl, "ca", i.annee));
      assert.equal(i.ebitda, valeurP(pnl, "ebitda_solde", i.annee));
    }
    assert.equal(indicateurs.find((i) => i.annee === 2028)!.ca, 1_200_000);
    assert.equal(indicateurs.find((i) => i.annee === 2028)!.ebitda, 300_000);
  });
});

describe("N. Cash en banque : dernier solde de chaque année (stock)", () => {
  test("solde de fin décembre ; année incomplète : date effective du dernier solde", () => {
    const { projection, indicateurs } = calcul([activite]);
    for (const i of indicateurs.filter((x) => x.anneeComplete)) {
      const dec = projection.mois.find((m) => m.cle === `${i.annee}-12`)!;
      assert.equal(i.cash, dec.soldeFin);
      assert.equal(i.dateCash, `${i.annee}-12-31`);
    }
    const derniere = indicateurs[indicateurs.length - 1];
    assert.equal(derniere.anneeComplete, false);
    assert.equal(derniere.dateCash, "2031-11-30"); // horizon de 60 mois depuis décembre 2026
    assert.equal(derniere.cash, projection.mois[projection.mois.length - 1].soldeFin);
    // Pas une somme ni une moyenne des soldes mensuels, ni un flux annuel.
    const mois2028 = projection.mois.filter((m) => m.cle.startsWith("2028-"));
    const c2028 = indicateurs.find((i) => i.annee === 2028)!.cash;
    assert.notEqual(c2028, mois2028.reduce((t, m) => t + m.soldeFin, 0));
    assert.notEqual(c2028, mois2028.reduce((t, m) => t + m.tactique + m.modeles, 0));
  });
});

describe("O. Valeurs négatives", () => {
  test("EBITDA et trésorerie négatifs conservés avec leur signe", () => {
    const perte = modele("activite", [ligne("entree", ans(500_000)), ligne("sortie", ans(800_000))]);
    const { indicateurs } = calcul([perte], 0);
    const i = indicateurs.find((x) => x.annee === 2029)!;
    assert.equal(i.ebitda, -300_000);
    assert.ok(i.cash < 0);
  });
});

describe("P. Activation / désactivation d'un scénario", () => {
  test("les trois indicateurs suivent ; désactivé = retour exact à la référence", () => {
    const projet = ligne("entree", ans(300_000), { libelle: "CA Espagne", cible: "aucune" });
    const equipe = ligne("sortie", ans(100_000), { libelle: "Équipe Espagne" });
    const actif = modele("scenario", [projet, equipe]);
    const reference = calcul([activite]).indicateurs;
    const avec = calcul([activite, actif]);
    const sans = calcul([activite, { ...actif, actif: false }]).indicateurs;
    const a2029 = avec.indicateurs.find((i) => i.annee === 2029)!;
    const r2029 = reference.find((i) => i.annee === 2029)!;
    assert.equal(a2029.ca - r2029.ca, 300_000);
    assert.equal(a2029.ebitda - r2029.ebitda, 200_000);
    assert.ok(a2029.cash > r2029.cash);
    for (const i of avec.indicateurs) assert.equal(i.ebitda, valeurP(avec.pnl, "ebitda_solde", i.annee));
    assert.deepEqual(sans, reference);
  });
});
