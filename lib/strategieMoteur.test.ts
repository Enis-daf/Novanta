import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { detteRestante, echeancierEmprunt, fluxDuModele, LigneStrategique, ModeleStrategique, niveauBfr, SelectionSources } from "./strategieMoteur";
import {
  analyserScenario,
  dateFrontiere,
  fluxModelesRetenus,
  fluxScenariosCockpit,
  moisHorizon,
  projectionStrategique,
  sourceRetenue,
} from "./strategieConsolidation";
import { parseDateISO } from "./dates";

const FIN = parseDateISO("2032-12-31");

function annuelle(id: string, direction: "entree" | "sortie", montants: Record<string, number>, extra: Partial<LigneStrategique> = {}): LigneStrategique {
  return {
    id, direction, libelle: id, mode: "annuel", nature: direction === "entree" ? "ca" : null, dateDebut: "2027-01-10", dateFin: null,
    modeMontants: "saisie", montantsAnnuels: montants, croissance: null, ponderations: null, repartitionRef: null, montant: null,
    sources: null, taux: null, decalage: "meme_periode", montantInitial: null, ...extra,
  };
}

function sel(...ids: string[]): SelectionSources {
  return { type: "lignes", ids, perimetre: "modele", inclureScenarios: false };
}

function modele(id: string, extra: Partial<ModeleStrategique> = {}): ModeleStrategique {
  return { id, type: "scenario", nom: id, actif: true, statut: "planifie", lignes: [], emprunts: [], bfr: null, position: 0, ...extra };
}

function somme(flux: { montant: number }[]): number {
  return Math.round(flux.reduce((a, f) => a + f.montant, 0) * 100) / 100;
}

describe("A. ligne annuelle uniforme", () => {
  test("1 200 000 € par an → 100 000 € par mois, 12 occurrences au jour de la date de début", () => {
    const flux = fluxDuModele(modele("m", { lignes: [annuelle("ca", "entree", { "2027": 1_200_000 })] }), parseDateISO("2027-12-31"));
    assert.equal(flux.length, 12);
    for (const f of flux) assert.equal(f.montant, 100_000);
    assert.deepEqual(flux.map((f) => f.date.slice(8)), Array(12).fill("10"));
  });
});

describe("B. saisonnalité", () => {
  test("12 poids à 100 % → la somme mensuelle vaut le montant annuel", () => {
    const poids = [0, 0, 2, 4, 6, 8, 10, 12, 13, 14, 15, 16];
    const flux = fluxDuModele(modele("m", { lignes: [annuelle("ca", "entree", { "2027": 300_000 }, { ponderations: poids })] }), parseDateISO("2027-12-31"));
    assert.equal(somme(flux), 300_000);
    assert.equal(flux.find((f) => f.date === "2027-12-10")?.montant, 48_000);
  });
});

describe("C. ligne calculée B = A × x", () => {
  test("CA 100 k€/mois, coûts directs 35 % → sortie de 35 k€/mois aux mêmes dates", () => {
    const m = modele("m", {
      lignes: [
        annuelle("ca", "entree", { "2027": 1_200_000 }),
        { ...annuelle("cd", "sortie", {}), mode: "calcule", dateDebut: null, montantsAnnuels: null, sources: sel("ca"), taux: 35 },
      ],
    });
    const couts = fluxDuModele(m, parseDateISO("2027-12-31")).filter((f) => f.origineId === "cd");
    assert.equal(couts.length, 12);
    for (const f of couts) assert.equal(f.montant, -35_000);
  });

  // Itération 2 : les dépendances forment un graphe sans cycle (plus limité à un niveau).
  test("une source elle-même calculée est calculée d'abord (C = 10 % de B = 10 % du CA)", () => {
    const m = modele("m", {
      lignes: [
        { ...annuelle("c", "sortie", {}), mode: "calcule", dateDebut: null, montantsAnnuels: null, sources: sel("b"), taux: 10 },
        annuelle("ca", "entree", { "2027": 1_200_000 }),
        { ...annuelle("b", "sortie", {}), mode: "calcule", dateDebut: null, montantsAnnuels: null, sources: sel("ca"), taux: 10 },
      ],
    });
    const c = fluxDuModele(m, parseDateISO("2027-12-31")).filter((f) => f.origineId === "c");
    assert.equal(c.length, 12);
    assert.equal(somme(c), -12_000);
  });
});

describe("D / E. BFR", () => {
  const m = modele("m", {
    lignes: [annuelle("ca", "entree", { "2027": 1_000_000, "2028": 1_500_000, "2029": 1_000_000 })],
    bfr: { sources: sel("ca"), taux: 10, initial: 0 },
  });
  const bfr = fluxDuModele(m, FIN).filter((f) => f.nature === "bfr");

  test("D. CA 1 M€ à 10 % → BFR 100 k€ fin d'année 1, consommation 100 k€", () => {
    assert.equal(niveauBfr(m, "2027-12-31"), 100_000);
    assert.equal(somme(bfr.filter((f) => f.date.startsWith("2027"))), -100_000);
  });

  test("D. CA 1,5 M€ en année 2 → BFR 150 k€, consommation supplémentaire 50 k€", () => {
    assert.equal(niveauBfr(m, "2028-12-31"), 150_000);
    assert.equal(somme(bfr.filter((f) => f.date.startsWith("2028"))), -50_000);
  });

  test("le BFR monte progressivement dans l'année, pas d'un bloc au 31 décembre", () => {
    assert.equal(niveauBfr(m, "2027-06-30"), 50_000);
  });

  test("E. CA qui redescend à 1 M€ → libération de 50 k€", () => {
    assert.equal(somme(bfr.filter((f) => f.date.startsWith("2029"))), 50_000);
    assert.equal(niveauBfr(m, "2029-12-31"), 100_000);
  });

  test("BFR initial null = constaté au même taux : pas de consommation sans croissance", () => {
    const existant = modele("a", { type: "activite", lignes: [annuelle("ca", "entree", { "2027": 1_000_000 })], bfr: { sources: sel("ca"), taux: 12, initial: null } });
    assert.equal(somme(fluxDuModele(existant, parseDateISO("2027-12-31")).filter((f) => f.nature === "bfr")), 0);
    assert.equal(niveauBfr(existant, "2027-12-31"), 120_000);
  });
});

describe("J. emprunt", () => {
  const emprunt = { id: "e", libelle: "Emprunt", montant: 300_000, dateVersement: "2027-03-10", tauxAnnuel: 4, dureeMois: 60, differeMois: 6 };
  const m = modele("m", { emprunts: [emprunt] });

  test("300 k€ versés au mois prévu, échéances ensuite", () => {
    const flux = fluxDuModele(m, FIN);
    const versement = flux.filter((f) => f.nature === "emprunt_versement");
    assert.deepEqual(versement.map((f) => [f.date, f.montant]), [["2027-03-10", 300_000]]);
    const premiere = flux.filter((f) => f.nature !== "emprunt_versement").map((f) => f.date).sort()[0];
    assert.equal(premiere, "2027-04-10");
  });

  test("différé : intérêts seuls pendant 6 mois, capital intégralement remboursé en 60 échéances", () => {
    const echeances = echeancierEmprunt(emprunt);
    assert.equal(echeances.length, 60);
    for (const e of echeances.slice(0, 6)) {
      assert.equal(e.capital, 0);
      assert.equal(e.interets, 1000);
    }
    assert.equal(Math.round(echeances.reduce((a, e) => a + e.capital, 0) * 100) / 100, 300_000);
    assert.equal(echeances[59].capitalRestant, 0);
  });

  test("dette restante : 0 avant versement, 300 k€ pendant le différé, 0 à l'échéance finale", () => {
    assert.equal(detteRestante(m, "2027-03-09"), 0);
    assert.equal(detteRestante(m, "2027-09-30"), 300_000);
    assert.equal(detteRestante(m, "2032-03-10"), 0);
  });

  test("taux nul : échéances constantes", () => {
    const echeances = echeancierEmprunt({ ...emprunt, tauxAnnuel: 0, differeMois: 0, dureeMois: 12, montant: 12_000 });
    assert.deepEqual([...new Set(echeances.map((e) => e.capital))], [1000]);
  });
});

describe("matrice canonique", () => {
  test("chaque case de la matrice", () => {
    assert.equal(sourceRetenue({ type: "activite" }, "tactique"), "tactique");
    assert.equal(sourceRetenue({ type: "activite" }, "strategique"), "modele");
    assert.equal(sourceRetenue({ type: "scenario", actif: true, statut: "planifie" }, "tactique"), "modele");
    assert.equal(sourceRetenue({ type: "scenario", actif: true, statut: "planifie" }, "strategique"), "modele");
    assert.equal(sourceRetenue({ type: "scenario", actif: true, statut: "en_execution" }, "tactique"), "tactique");
    assert.equal(sourceRetenue({ type: "scenario", actif: true, statut: "en_execution" }, "strategique"), "modele");
    assert.equal(sourceRetenue({ type: "scenario", actif: false, statut: "planifie" }, "tactique"), "aucune");
    assert.equal(sourceRetenue({ type: "scenario", actif: false, statut: "en_execution" }, "strategique"), "aucune");
  });
});

const DEPART = "2027-01-01";
const fluxMensuel = (id: string, montant: number) => annuelle(id, "sortie", { "2027": montant * 12, "2028": montant * 12, "2029": montant * 12, "2030": montant * 12, "2031": montant * 12 }, { dateDebut: "2027-01-05" });

describe("F / G / H. scénarios actifs et inactifs", () => {
  const A = modele("A", { lignes: [fluxMensuel("a", 1000)] });
  const B = modele("B", { lignes: [fluxMensuel("b", 2000)] });
  const C = modele("C", { actif: false, lignes: [fluxMensuel("c", 4000)] });
  const base = { soldeInitial: 100_000, dateDepart: DEPART, horizonMois: 12, fluxTactiques: [] };

  test("F. scénario inactif → impact consolidé nul", () => {
    const sans = projectionStrategique({ ...base, modeles: [] });
    const avecInactif = projectionStrategique({ ...base, modeles: [C] });
    assert.deepEqual(avecInactif.mois.map((m) => m.soldeFin), sans.mois.map((m) => m.soldeFin));
  });

  test("G. scénario actif → tous ses flux intégrés", () => {
    assert.equal(projectionStrategique({ ...base, modeles: [A] }).kpis.tresorerieFin, 100_000 - 12_000);
  });

  test("H. A et B actifs, C inactif → base + A + B", () => {
    assert.equal(projectionStrategique({ ...base, modeles: [A, B, C] }).kpis.tresorerieFin, 100_000 - 12_000 - 24_000);
  });

  test("I. fiche A : sans A = base + B, avec A = base + A + B", () => {
    const analyse = analyserScenario({ ...base, modeles: [A, B, C] }, "A");
    assert.equal(analyse.sans.kpis.tresorerieFin, 100_000 - 24_000);
    assert.equal(analyse.avec.kpis.tresorerieFin, 100_000 - 12_000 - 24_000);
    assert.equal(analyse.kpis.cashCumule, -12_000);
    assert.equal(analyse.kpis.besoinCashMax, -12_000);
    assert.equal(analyse.kpis.moisBesoinMax, "2027-12");
  });

  test("I. fiche d'un scénario inactif : « avec » le compte quand même sur son modèle complet", () => {
    const analyse = analyserScenario({ ...base, modeles: [A, B, C] }, "C");
    assert.equal(analyse.kpis.cashCumule, -48_000);
  });
});

describe("K. horizon", () => {
  test("5 ans → 60 mois exactement, du mois de départ inclus", () => {
    const mois = moisHorizon("2026-11-23", 60);
    assert.equal(mois.length, 60);
    assert.equal(mois[0].cle, "2026-11");
    assert.equal(mois[59].cle, "2031-10");
    assert.equal(projectionStrategique({ soldeInitial: 0, dateDepart: "2026-11-23", horizonMois: 60, fluxTactiques: [], modeles: [] }).mois.length, 60);
  });
});

describe("L. coordination tactique / stratégique (frontière J+180)", () => {
  // Départ 2027-01-01 → frontière 2027-06-30.
  const activite = modele("act", { type: "activite", lignes: [fluxMensuel("charges", 10_000)] });
  const fluxTactiques = [
    { date: "2027-02-01", montant: -7_000 },
    { date: "2027-06-30", montant: -1_000 }, // dernier jour tactique : compté
    { date: "2027-07-01", montant: -99_999 }, // au-delà de la frontière : ignoré
  ];

  test("la frontière est J+180", () => {
    assert.equal(dateFrontiere(DEPART), "2027-06-30");
  });

  test("Activité actuelle : Futur jusqu'à J+180, modèle ensuite, jamais les deux", () => {
    const p = projectionStrategique({ soldeInitial: 0, dateDepart: DEPART, horizonMois: 12, fluxTactiques, modeles: [activite] });
    const parMois = Object.fromEntries(p.mois.map((m) => [m.cle, m]));
    assert.equal(parMois["2027-02"].tactique, -7_000);
    assert.equal(parMois["2027-02"].modeles, 0); // modèle neutralisé dans la fenêtre tactique
    assert.equal(parMois["2027-06"].tactique, -1_000);
    assert.equal(parMois["2027-07"].tactique, 0); // flux tactique au-delà de la frontière ignoré
    assert.equal(parMois["2027-07"].modeles, -10_000); // le modèle prend le relais
    assert.equal(p.kpis.tresorerieFin, -8_000 - 6 * 10_000);
  });

  test("scénario Planifié : son modèle compte dès J0, y compris dans la fenêtre tactique", () => {
    const s = modele("s", { lignes: [{ ...fluxMensuel("x", 0), mode: "ponctuel", dateDebut: "2027-03-01", montant: 100_000, montantsAnnuels: null }] });
    assert.equal(somme(fluxModelesRetenus([s], DEPART, "2027-12-31")), -100_000);
    assert.equal(somme(fluxScenariosCockpit([s], DEPART, 180)), -100_000);
  });

  test("scénario En exécution : neutralisé jusqu'à J+180, son modèle reprend ensuite", () => {
    const s = modele("s", { statut: "en_execution", lignes: [fluxMensuel("x", 1_000)] });
    const retenus = fluxModelesRetenus([s], DEPART, "2027-12-31");
    assert.ok(retenus.every((f) => f.date > "2027-06-30"));
    assert.equal(somme(retenus), -6_000);
    assert.equal(fluxScenariosCockpit([s], DEPART, 180).length, 0);
  });

  test("cockpit tactique : jamais de flux de l'Activité actuelle (Futur fait foi)", () => {
    assert.equal(fluxScenariosCockpit([activite], DEPART, 180).length, 0);
  });

  test("cockpit 90 jours : seuls les flux planifiés de la fenêtre", () => {
    const s = modele("s", { lignes: [fluxMensuel("x", 1_000)] });
    assert.ok(fluxScenariosCockpit([s], DEPART, 90).every((f) => f.date <= "2027-04-01"));
    assert.equal(fluxScenariosCockpit([s], DEPART, 90).length, 3);
  });

  test("avertissement : Activité actuelle non renseignée", () => {
    assert.equal(projectionStrategique({ soldeInitial: 0, dateDepart: DEPART, horizonMois: 12, fluxTactiques: [], modeles: [] }).activiteRenseignee, false);
    assert.equal(projectionStrategique({ soldeInitial: 0, dateDepart: DEPART, horizonMois: 12, fluxTactiques: [], modeles: [activite] }).activiteRenseignee, true);
  });
});

describe("KPIs consolidés", () => {
  test("point bas, besoin de financement, CA final, BFR et dette", () => {
    const m = modele("m", {
      lignes: [annuelle("ca", "entree", { "2027": 1_200_000 }), fluxMensuel("charges", 150_000)],
      bfr: { sources: sel("ca"), taux: 10, initial: 0 },
      emprunts: [{ id: "e", libelle: "E", montant: 100_000, dateVersement: "2027-01-10", tauxAnnuel: 0, dureeMois: 10, differeMois: 0 }],
    });
    const p = projectionStrategique({ soldeInitial: 0, dateDepart: DEPART, horizonMois: 12, fluxTactiques: [], modeles: [m] });
    assert.equal(p.kpis.caAnnuelFinal, 1_200_000);
    assert.equal(p.kpis.bfrFinal, 120_000);
    assert.equal(p.kpis.detteRestante, 0);
    // 1,2 M€ − 1,8 M€ − 120 k€ de BFR (+100 k€ versés, −100 k€ remboursés) = −720 k€
    assert.equal(p.kpis.tresorerieFin, -720_000);
    assert.equal(p.kpis.besoinFinancementMax, 720_000);
    assert.equal(p.kpis.moisPointBas, "2027-12");
  });
});
