import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { calculerEntreprise, projectionStrategique } from "./strategieConsolidation";
import { niveauBfrResultat, sommeAnnee, type CibleCa, type LigneStrategique, type ModeleStrategique, type SelectionSources } from "./strategieMoteur";
import { pnlLongTerme } from "./strategiePnl";

// Long terme — scénarios : « Nouvelle source de CA » / « Modifier un CA existant », propagation
// des modifications aux dépendances de l'Activité actuelle (tests A à L du brief).

const FIN = "2031-12-31";
let compteur = 0;
const uid = () => `00000000-0000-4000-a000-${String(++compteur).padStart(12, "0")}`;

function ligne(direction: "entree" | "sortie", extra: Partial<LigneStrategique> = {}): LigneStrategique {
  return {
    id: uid(),
    direction,
    libelle: "Ligne",
    mode: "annuel",
    nature: direction === "entree" ? "ca" : null,
    dateDebut: "2027-01-10",
    dateFin: null,
    modeMontants: "saisie",
    montantsAnnuels: {},
    croissance: null,
    ponderations: null,
    repartitionRef: null,
    montant: null,
    sources: null,
    taux: null,
    decalage: "meme_periode",
    repartition: null,
    montantInitial: null,
    etage: null,
    cible: null,
    ...extra,
  };
}

const lignes = (ids: string[], inclureScenarios = true): SelectionSources => ({ type: "lignes", ids, perimetre: "modele", inclureScenarios });
const caTotal: SelectionSources = { type: "ca_total", ids: [], perimetre: "modele", inclureScenarios: false };
const calculee = (direction: "entree" | "sortie", sources: SelectionSources, taux: number, extra: Partial<LigneStrategique> = {}) =>
  ligne(direction, { mode: "calcule", dateDebut: null, montantsAnnuels: null, sources, taux, repartition: "variable", ...extra });

function modele(type: "activite" | "scenario", lignesModele: LigneStrategique[], extra: Partial<ModeleStrategique> = {}): ModeleStrategique {
  return { id: uid(), type, nom: type === "activite" ? "Activité actuelle" : "Scénario", actif: true, statut: "en_execution", lignes: lignesModele, emprunts: [], bfr: null, position: 0, ...extra };
}

/** « Modifier un CA existant » en euros (montants annuels), répartition identique au CA concerné par défaut. */
function modifEuros(ids: string[] | "total", montants: Record<string, number>, profil: CibleCa["profil"] = "cible", extra: Partial<LigneStrategique> = {}): LigneStrategique {
  const cible: CibleCa = ids === "total" ? { type: "ca_total", ids: [], profil } : { type: "lignes", ids, profil };
  return ligne("entree", { libelle: "Modification", montantsAnnuels: montants, dateDebut: "2027-01-01", cible, ...extra });
}

/** « Modifier un CA existant » en pourcentage. */
function modifPct(ids: string[] | "total", taux: number): LigneStrategique {
  const cible: CibleCa = ids === "total" ? { type: "ca_total", ids: [], profil: "cible" } : { type: "lignes", ids, profil: "cible" };
  const sources: SelectionSources = ids === "total" ? { type: "ca_total", ids: [], perimetre: "activite", inclureScenarios: false } : { type: "lignes", ids, perimetre: "activite", inclureScenarios: false };
  return calculee("entree", sources, taux, { libelle: "Modification %", cible });
}

const annuel = (e: ReturnType<typeof calculerEntreprise>, l: LigneStrategique, annee = 2027) => sommeAnnee(e.activite!.propres.get(l.id)!, annee);
const mois = (e: ReturnType<typeof calculerEntreprise>, l: LigneStrategique, annee = 2027) =>
  e.activite!.consolidees.get(l.id)!.points.filter((p) => p.date.startsWith(String(annee))).map((p) => p.montant);
const ligneP = (e: ReturnType<typeof calculerEntreprise>, cle: string, annee = 2027) => pnlLongTerme(e, [annee]).lignes.find((l) => l.cle === cle)!;

// CA France saisonnier : 50 k€ en janvier, 100 k€ en février, 200 k€ en mars… (1 M€ sur l'année… ici 1,2 M€).
const SAISON = [50, 100, 200, 100, 100, 100, 100, 50, 100, 100, 100, 100].map((k) => (k / 1200) * 100);

function baseline() {
  const france = ligne("entree", { libelle: "CA France", montantsAnnuels: { "2027": 1_000_000, "2028": 1_000_000 } });
  const cogs = calculee("sortie", lignes([france.id]), 30, { libelle: "COGS", etage: "gross_margin" });
  const ga = calculee("sortie", caTotal, 10, { libelle: "G&A", etage: "ebitda" });
  return { france, cogs, ga, activite: modele("activite", [france, cogs, ga]) };
}

describe("A. modification d'un CA spécifique (cas remonté)", () => {
  test("CA France −100 k€ : CA 900 k€, COGS 270 k€ (sans ligne d'économie à saisir)", () => {
    const { france, cogs, ga, activite } = baseline();
    const e = calculerEntreprise([activite, modele("scenario", [modifEuros([france.id], { "2027": -100_000 })])], FIN);
    assert.equal(annuel(e, cogs), 270_000);
    assert.equal(annuel(e, ga), 90_000);
    assert.equal(ligneP(e, "ca").valeurs[2027], 900_000);
    assert.equal(ligneP(e, "gross_margin").valeurs[2027], -270_000);
    assert.equal(ligneP(e, "marge_brute").valeurs[2027], 630_000);
  });

  test("même cas en % (−10 %) : COGS 270 k€", () => {
    const { france, cogs, activite } = baseline();
    const e = calculerEntreprise([activite, modele("scenario", [modifPct([france.id], -10)])], FIN);
    assert.equal(annuel(e, cogs), 270_000);
  });

  test("exclusion explicitement configurée (option décochée) : conservée, le COGS ne suit pas", () => {
    const { france, cogs, activite } = baseline();
    cogs.sources = lignes([france.id], false);
    const e = calculerEntreprise([activite, modele("scenario", [modifEuros([france.id], { "2027": -100_000 })])], FIN);
    assert.equal(annuel(e, cogs), 300_000);
  });
});

describe("B. nouvelle source de CA", () => {
  test("CA Espagne +200 k€ : COGS France inchangés, G&A (CA total) suivent", () => {
    const { cogs, ga, activite } = baseline();
    const e = calculerEntreprise([activite, modele("scenario", [ligne("entree", { libelle: "CA Espagne", montantsAnnuels: { "2027": 200_000 } })])], FIN);
    assert.equal(annuel(e, cogs), 300_000);
    assert.equal(annuel(e, ga), 120_000);
    assert.equal(ligneP(e, "ca").valeurs[2027], 1_200_000);
  });

  test("une ligne calculée sur le CA France mais déclarée nouvelle source ne modifie pas le CA France", () => {
    const { france, cogs, activite } = baseline();
    const espagne = calculee("entree", { type: "lignes", ids: [france.id], perimetre: "activite", inclureScenarios: false }, 20, { libelle: "Espagne = 20 % de France", cible: "aucune" });
    const e = calculerEntreprise([activite, modele("scenario", [espagne])], FIN);
    assert.equal(annuel(e, cogs), 300_000);
    assert.equal(ligneP(e, "ca").valeurs[2027], 1_200_000);
  });
});

describe("Compatibilité : ligne enregistrée avant le choix explicite", () => {
  test("ancienne ligne −10 % calculée sur le CA France (sans choix) : relue comme « Modifier un CA existant »", () => {
    const { france, cogs, activite } = baseline();
    const ancienne = { ...modifPct([france.id], -10), cible: null };
    const e = calculerEntreprise([activite, modele("scenario", [ancienne])], FIN);
    assert.equal(annuel(e, cogs), 270_000);
    assert.equal(ligneP(e, "ca").valeurs[2027], 900_000);
  });

  test("ancienne ligne annuelle (sans choix) : nouvelle source, comme avant", () => {
    const { cogs, ga, activite } = baseline();
    const e = calculerEntreprise([activite, modele("scenario", [ligne("entree", { montantsAnnuels: { "2027": -100_000 } })])], FIN);
    assert.equal(annuel(e, cogs), 300_000);
    assert.equal(annuel(e, ga), 90_000);
  });
});

describe("C. plusieurs sources", () => {
  test("+10 % France et Allemagne : leurs dépendances suivent, celles d'un troisième CA non", () => {
    const fr = ligne("entree", { libelle: "France", montantsAnnuels: { "2027": 1_000_000 } });
    const de = ligne("entree", { libelle: "Allemagne", montantsAnnuels: { "2027": 500_000 } });
    const it = ligne("entree", { libelle: "Italie", montantsAnnuels: { "2027": 200_000 } });
    const cFr = calculee("sortie", lignes([fr.id]), 30, { etage: "gross_margin" });
    const cDe = calculee("sortie", lignes([de.id]), 40, { etage: "gross_margin" });
    const cIt = calculee("sortie", lignes([it.id]), 50, { etage: "gross_margin" });
    const activite = modele("activite", [fr, de, it, cFr, cDe, cIt]);
    const e = calculerEntreprise([activite, modele("scenario", [modifPct([fr.id, de.id], 10)])], FIN);
    assert.equal(annuel(e, cFr), 330_000);
    assert.equal(annuel(e, cDe), 220_000);
    assert.equal(annuel(e, cIt), 100_000);
  });

  test("en euros sur deux CA : réparti au prorata de leurs montants, année par année", () => {
    const fr = ligne("entree", { montantsAnnuels: { "2027": 600_000, "2028": 300_000 } });
    const de = ligne("entree", { montantsAnnuels: { "2027": 400_000, "2028": 700_000 } });
    const cFr = calculee("sortie", lignes([fr.id]), 10, { etage: "gross_margin" });
    const activite = modele("activite", [fr, de, cFr]);
    const e = calculerEntreprise([activite, modele("scenario", [modifEuros([fr.id, de.id], { "2027": -100_000, "2028": -100_000 })])], FIN);
    assert.equal(sommeAnnee(e.activite!.consolidees.get(fr.id)!, 2027), 540_000);
    assert.equal(sommeAnnee(e.activite!.consolidees.get(de.id)!, 2027), 360_000);
    assert.equal(sommeAnnee(e.activite!.consolidees.get(fr.id)!, 2028), 270_000);
    assert.equal(annuel(e, cFr, 2028), 27_000);
  });

  test("base nulle : aucune attribution inventée, anomalie signalée", () => {
    const fr = ligne("entree", { montantsAnnuels: { "2028": 1_000_000 } });
    const activite = modele("activite", [fr]);
    const s = modele("scenario", [modifEuros([fr.id], { "2027": -100_000 })]);
    const e = calculerEntreprise([activite, s], FIN);
    assert.equal(sommeAnnee(e.scenarios.get(s.id)!.propres.get(s.lignes[0].id)!, 2027), 0);
    assert.ok(e.anomalies.some((a) => /2027/.test(a.message) && /répartition/.test(a.message)));
  });
});

describe("D. CA total de référence", () => {
  test("−10 % du CA total : chaque CA et ses dépendances baissent de 10 %", () => {
    const fr = ligne("entree", { montantsAnnuels: { "2027": 1_000_000 } });
    const de = ligne("entree", { montantsAnnuels: { "2027": 500_000 } });
    const cFr = calculee("sortie", lignes([fr.id]), 30, { etage: "gross_margin" });
    const cDe = calculee("sortie", lignes([de.id]), 40, { etage: "gross_margin" });
    const activite = modele("activite", [fr, de, cFr, cDe]);
    const e = calculerEntreprise([activite, modele("scenario", [modifPct("total", -10)])], FIN);
    assert.equal(sommeAnnee(e.activite!.consolidees.get(fr.id)!, 2027), 900_000);
    assert.equal(sommeAnnee(e.activite!.consolidees.get(de.id)!, 2027), 450_000);
    assert.equal(annuel(e, cFr), 270_000);
    assert.equal(annuel(e, cDe), 180_000);
    assert.equal(ligneP(e, "ca").valeurs[2027], 1_350_000);
  });

  test("−150 k€ du CA total : réparti au prorata (−100 k€ France, −50 k€ Allemagne)", () => {
    const fr = ligne("entree", { montantsAnnuels: { "2027": 1_000_000 } });
    const de = ligne("entree", { montantsAnnuels: { "2027": 500_000 } });
    const activite = modele("activite", [fr, de]);
    const e = calculerEntreprise([activite, modele("scenario", [modifEuros("total", { "2027": -150_000 })])], FIN);
    assert.equal(sommeAnnee(e.activite!.consolidees.get(fr.id)!, 2027), 900_000);
    assert.equal(sommeAnnee(e.activite!.consolidees.get(de.id)!, 2027), 450_000);
  });

  test("CA dérivé (récurrent sur la mise en service) : suit par propagation, pas de −10 % direct en plus", () => {
    const mes = ligne("entree", { libelle: "MES", montantsAnnuels: { "2027": 100_000, "2028": 100_000 } });
    const rec = calculee("entree", lignes([mes.id]), 50, { libelle: "Récurrent", decalage: "annee_suivante", repartition: "lissee", dateDebut: "2027-01-01" });
    const activite = modele("activite", [mes, rec]);
    const e = calculerEntreprise([activite, modele("scenario", [modifPct("total", -10)])], FIN);
    assert.equal(sommeAnnee(e.activite!.consolidees.get(mes.id)!, 2027), 90_000);
    // 2028 : récurrent = 50 % de la MES 2027 consolidée (90 k€), sans −10 % direct.
    assert.equal(sommeAnnee(e.activite!.consolidees.get(rec.id)!, 2028), 45_000);
    assert.equal(ligneP(e, "ca", 2028).valeurs[2028], 90_000 + 45_000);
  });
});

describe("E / F. saisonnalité", () => {
  test("E. −10 % d'un CA saisonnier : chaque mois reprend −10 % de son mois", () => {
    const fr = ligne("entree", { montantsAnnuels: { "2027": 1_200_000 }, ponderations: SAISON });
    const activite = modele("activite", [fr]);
    const s = modele("scenario", [modifPct([fr.id], -10)]);
    const e = calculerEntreprise([activite, s], FIN);
    const impact = e.scenarios.get(s.id)!.propres.get(s.lignes[0].id)!.points.filter((p) => p.date.startsWith("2027")).map((p) => p.montant);
    assert.deepEqual(impact.slice(0, 3), [-5_000, -10_000, -20_000]);
  });

  test("F. −100 k€ répartis selon la saisonnalité du CA France : somme annuelle −100 k€", () => {
    const fr = ligne("entree", { montantsAnnuels: { "2027": 1_200_000 }, ponderations: SAISON });
    const activite = modele("activite", [fr]);
    const s = modele("scenario", [modifEuros([fr.id], { "2027": -120_000 })]);
    const e = calculerEntreprise([activite, s], FIN);
    const serie = e.scenarios.get(s.id)!.propres.get(s.lignes[0].id)!;
    assert.deepEqual(serie.points.slice(0, 3).map((p) => p.montant), [-5_000, -10_000, -20_000]);
    assert.equal(sommeAnnee(serie, 2027), -120_000);
    assert.deepEqual(mois(e, fr).slice(0, 3), [45_000, 90_000, 180_000]);
  });

  test("F. référence dynamique : si la saisonnalité du CA France change, la variation suit", () => {
    const fr = ligne("entree", { montantsAnnuels: { "2027": 1_200_000 } });
    const activite = modele("activite", [fr]);
    const s = modele("scenario", [modifEuros([fr.id], { "2027": -120_000 })]);
    const avant = calculerEntreprise([activite, s], FIN).scenarios.get(s.id)!.propres.get(s.lignes[0].id)!.points[2].montant;
    fr.ponderations = SAISON;
    const apres = calculerEntreprise([activite, s], FIN).scenarios.get(s.id)!.propres.get(s.lignes[0].id)!.points[2].montant;
    assert.equal(avant, -10_000);
    assert.equal(apres, -20_000);
  });

  test("F. répartition uniforme choisie : 12 × −10 000 €, toujours rattachée au CA France", () => {
    const { france, cogs, activite } = baseline();
    const s = modele("scenario", [modifEuros([france.id], { "2027": -120_000 }, "propre")]);
    const e = calculerEntreprise([activite, s], FIN);
    assert.ok(e.scenarios.get(s.id)!.propres.get(s.lignes[0].id)!.points.filter((p) => p.date.startsWith("2027")).every((p) => p.montant === -10_000));
    assert.equal(annuel(e, cogs), 264_000);
  });

  test("F. plusieurs CA : profil agrégé pondéré par leurs montants", () => {
    const fr = ligne("entree", { montantsAnnuels: { "2027": 1_200_000 }, ponderations: SAISON });
    const de = ligne("entree", { montantsAnnuels: { "2027": 1_200_000 } });
    const activite = modele("activite", [fr, de]);
    const s = modele("scenario", [modifEuros([fr.id, de.id], { "2027": -240_000 })]);
    const serie = calculerEntreprise([activite, s], FIN).scenarios.get(s.id)!.propres.get(s.lignes[0].id)!;
    // Janvier : −10 % × (50 k€ + 100 k€) ; mars : −10 % × (200 k€ + 100 k€).
    assert.deepEqual([serie.points[0].montant, serie.points[2].montant], [-15_000, -30_000]);
    assert.equal(sommeAnnee(serie, 2027), -240_000);
  });
});

describe("G / H / I. propagation aux charges lissées, au récurrent et au BFR", () => {
  test("G. G&A lissées sur le CA France : nouveau total annuel, toujours à parts égales", () => {
    const fr = ligne("entree", { montantsAnnuels: { "2027": 1_200_000 }, ponderations: SAISON });
    const ga = calculee("sortie", lignes([fr.id]), 10, { repartition: "lissee", etage: "ebitda" });
    const activite = modele("activite", [fr, ga]);
    const e = calculerEntreprise([activite, modele("scenario", [modifPct([fr.id], -10)])], FIN);
    const m = e.activite!.propres.get(ga.id)!.points.filter((p) => p.date.startsWith("2027")).map((p) => p.montant);
    assert.deepEqual(m, Array(12).fill(9_000));
  });

  test("H. MES −20 k€ en 2027 : le récurrent cumulé suit l'année suivante, sans double comptage", () => {
    const mes = ligne("entree", { libelle: "MES", montantsAnnuels: { "2027": 100_000, "2028": 150_000 } });
    const rec = calculee("entree", lignes([mes.id]), 50, { libelle: "Récurrent", decalage: "recurrent", repartition: "lissee", dateDebut: "2027-01-01", montantInitial: 0 });
    const activite = modele("activite", [mes, rec]);
    const s = modele("scenario", [modifEuros([mes.id], { "2027": -20_000 })]);
    const e = calculerEntreprise([activite, s], FIN);
    const recur = e.activite!.consolidees.get(rec.id)!;
    // Référence : 0 / 50 / 125 ; avec MES 2027 = 80 k€ : 0 / 40 / 115.
    assert.deepEqual([2027, 2028, 2029].map((a) => sommeAnnee(recur, a)), [0, 40_000, 115_000]);
    const pnl = pnlLongTerme(e, [2027, 2028, 2029]).lignes.find((l) => l.cle === "ca")!;
    assert.deepEqual([2027, 2028, 2029].map((a) => pnl.valeurs[a]), [80_000, 190_000, 115_000]);
  });

  test("I. BFR 12 % du CA France : cible −12 k€, la trésorerie ne voit que la variation", () => {
    const { france, activite } = baseline();
    activite.bfr = { sources: lignes([france.id]), taux: 12, initial: null };
    const sans = calculerEntreprise([activite], FIN);
    const avec = calculerEntreprise([activite, modele("scenario", [modifEuros([france.id], { "2027": -100_000, "2028": -100_000 })])], FIN);
    assert.equal(niveauBfrResultat(avec.activite!, "2027-12-31") - niveauBfrResultat(sans.activite!, "2027-12-31"), -12_000);
    assert.equal(niveauBfrResultat(avec.activite!, "2028-12-31") - niveauBfrResultat(sans.activite!, "2028-12-31"), -12_000);
    const flux = (r: typeof avec) => r.activite!.flux.filter((f) => f.nature === "bfr" && f.date.startsWith("2028")).reduce((a, f) => a + f.montant, 0);
    assert.equal(Math.round(flux(avec) - flux(sans)), 0); // 2028 : même cible réduite qu'en 2027, pas de nouvelle variation
  });

  test("commissions et COGS ensemble : −30 k€ et −5 k€", () => {
    const { france, cogs, activite } = baseline();
    const commissions = calculee("sortie", lignes([france.id]), 5, { etage: "contribution_margin" });
    activite.lignes.push(commissions);
    const e = calculerEntreprise([activite, modele("scenario", [modifEuros([france.id], { "2027": -100_000 })])], FIN);
    assert.equal(annuel(e, cogs), 270_000);
    assert.equal(annuel(e, commissions), 45_000);
  });
});

describe("J / K. activation, baseline intacte, ordre indifférent", () => {
  test("J. désactivé : tous les effets disparaissent ; la baseline n'est jamais modifiée", () => {
    const { france, cogs, activite } = baseline();
    const s = modele("scenario", [modifEuros([france.id], { "2027": -100_000 })]);
    const avant = JSON.stringify(activite);
    calculerEntreprise([activite, s], FIN);
    assert.equal(JSON.stringify(activite), avant);
    const off = calculerEntreprise([activite, { ...s, actif: false }], FIN);
    assert.equal(annuel(off, cogs), 300_000);
    assert.equal(ligneP(off, "ca").valeurs[2027], 1_000_000);
  });

  test("K. A −10 % et B +5 % : 950 k€, quel que soit l'ordre", () => {
    const { france, cogs, activite } = baseline();
    const a = modele("scenario", [modifPct([france.id], -10)]);
    const b = modele("scenario", [modifPct([france.id], 5)]);
    const ab = calculerEntreprise([activite, a, b], FIN);
    const ba = calculerEntreprise([activite, b, a], FIN);
    assert.equal(sommeAnnee(ab.activite!.consolidees.get(france.id)!, 2027), 950_000);
    assert.equal(annuel(ab, cogs), 285_000);
    assert.equal(annuel(ba, cogs), 285_000);
    assert.equal(ligneP(ab, "ca").valeurs[2027], ligneP(ba, "ca").valeurs[2027]);
  });
});

describe("L. P&L et trésorerie", () => {
  test("marges et EBITDA recalculés ; trésorerie cohérente avec le P&L au-delà de J+180", () => {
    const { france, activite } = baseline();
    const s = modele("scenario", [modifEuros([france.id], { "2027": -100_000, "2028": -100_000 })]);
    const e = calculerEntreprise([activite, s], FIN);
    assert.equal(ligneP(e, "marge_brute").valeurs[2027], 630_000);
    assert.equal(ligneP(e, "ebitda_solde").valeurs[2027], 540_000);
    const base = { soldeInitial: 0, dateDepart: "2027-01-01", horizonMois: 24, fluxTactiques: [] };
    const sans = projectionStrategique({ ...base, modeles: [activite] });
    const avec = projectionStrategique({ ...base, modeles: [activite, s] });
    // 2028 entier (après J+180) : −100 k€ de CA, +30 k€ de COGS, +10 k€ de G&A = −60 k€.
    const tresorerie2028 = (p: typeof sans) => p.mois.filter((m) => m.cle.startsWith("2028")).reduce((a, m) => a + m.modeles, 0);
    assert.equal(Math.round(tresorerie2028(avec) - tresorerie2028(sans)), -60_000);
  });
});
