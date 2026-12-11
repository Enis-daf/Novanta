import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calculerModele, LigneStrategique, ModeleStrategique, sommeAnnee, SelectionSources, Serie } from "./strategieMoteur";
import { calculerEntreprise, projectionStrategique } from "./strategieConsolidation";
import { pnlLongTerme, ecartPnl, PnlLongTerme } from "./strategiePnl";
import { validerModele, versDocument, versModele } from "./strategieApi";
import { explicationCalculee } from "./strategieEcran";
import { parseDateISO } from "./dates";

// Long terme — itération 3 : tests métier A à N du brief.

const FIN = "2031-12-31";
let compteur = 0;
const uid = () => `00000000-0000-4000-9000-${String(++compteur).padStart(12, "0")}`;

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

const lignes = (...ids: string[]): SelectionSources => ({ type: "lignes", ids, perimetre: "modele", inclureScenarios: false });
const caTotal: SelectionSources = { type: "ca_total", ids: [], perimetre: "modele", inclureScenarios: false };
const caTotalActivite: SelectionSources = { type: "ca_total", ids: [], perimetre: "activite", inclureScenarios: false };

function calculee(direction: "entree" | "sortie", sources: SelectionSources, taux: number, extra: Partial<LigneStrategique> = {}): LigneStrategique {
  return ligne(direction, { mode: "calcule", dateDebut: null, montantsAnnuels: null, sources, taux, repartition: "variable", ...extra });
}

function modele(type: "activite" | "scenario", extra: Partial<ModeleStrategique> = {}): ModeleStrategique {
  return { id: uid(), type, nom: type === "activite" ? "Activité actuelle" : "Scénario", actif: true, statut: type === "activite" ? "planifie" : "en_execution", lignes: [], emprunts: [], bfr: null, position: 0, ...extra };
}

const parAn = (montant: number, annees = [2027, 2028, 2029, 2030, 2031]) => Object.fromEntries(annees.map((a) => [String(a), montant]));
const calcul = (m: ModeleStrategique) => calculerModele(m, { fin: parseDateISO(FIN) });
const mois = (s: Serie, annee: number) => s.points.filter((p) => p.date.startsWith(String(annee))).map((p) => p.montant);

// CA saisonnier de 1,2 M€ : 50 k€ en janvier, 100 k€ en février, 200 k€ en mars… (poids en %).
const SAISON = [50, 100, 200, 100, 100, 100, 100, 50, 100, 100, 100, 100].map((k) => (k / 1200) * 100);

describe("A. répartition variable", () => {
  test("G&A 8 % du CA saisonnier : suit le CA mois par mois, 96 k€ sur l'année", () => {
    const ca = ligne("entree", { libelle: "CA", montantsAnnuels: { "2027": 1_200_000 }, ponderations: SAISON });
    const ga = calculee("sortie", lignes(ca.id), 8, { libelle: "G&A" });
    const r = calcul(modele("activite", { lignes: [ca, ga] }));
    assert.deepEqual(mois(r.propres.get(ga.id)!, 2027).slice(0, 3), [4_000, 8_000, 16_000]);
    assert.equal(sommeAnnee(r.propres.get(ga.id)!, 2027), 96_000);
  });
});

describe("B. répartition lissée", () => {
  test("même base : 12 mois à 8 000 €, 96 k€ sur l'année", () => {
    const ca = ligne("entree", { libelle: "CA", montantsAnnuels: { "2027": 1_200_000 }, ponderations: SAISON });
    const ga = calculee("sortie", lignes(ca.id), 8, { libelle: "G&A", repartition: "lissee" });
    const r = calcul(modele("activite", { lignes: [ca, ga] }));
    assert.deepEqual(mois(r.propres.get(ga.id)!, 2027), Array(12).fill(8_000));
    assert.equal(sommeAnnee(r.propres.get(ga.id)!, 2027), 96_000);
  });

  test("variable et lissée : exactement le même montant annuel, chaque année, montants négatifs compris", () => {
    const ca = ligne("entree", { montantsAnnuels: { "2027": 1_234_567.89, "2028": 987_654.32, "2029": 1_000_001 }, ponderations: SAISON });
    for (const taux of [8, 7.3, -12.5]) {
      const v = calculee("sortie", lignes(ca.id), taux);
      const l = calculee("sortie", lignes(ca.id), taux, { repartition: "lissee" });
      const r = calcul(modele("scenario", { lignes: [ca, v, l] }));
      for (const a of [2027, 2028, 2029]) assert.equal(sommeAnnee(r.propres.get(l.id)!, a), sommeAnnee(r.propres.get(v.id)!, a));
    }
  });

  test("base démarrant en juillet : lissée sur juillet → décembre, jamais avant le démarrage", () => {
    const ca = ligne("entree", { montantsAnnuels: { "2027": 1_200_000, "2028": 1_200_000 }, dateDebut: "2027-07-10" });
    const ga = calculee("sortie", lignes(ca.id), 8, { repartition: "lissee" });
    const r = calcul(modele("activite", { lignes: [ca, ga] }));
    const s = r.propres.get(ga.id)!;
    const de2027 = s.points.filter((p) => p.date.startsWith("2027"));
    assert.equal(de2027.length, 6);
    assert.ok(de2027.every((p) => p.date >= "2027-07-01"));
    assert.equal(sommeAnnee(s, 2027), sommeAnnee(r.propres.get(ca.id)!, 2027) * 0.08);
    assert.deepEqual(mois(s, 2028), Array(12).fill(8_000));
  });

  test("fin d'horizon : aucune redistribution de l'année sur les mois restants", () => {
    const ca = ligne("entree", { montantsAnnuels: { "2027": 1_200_000 } });
    const ga = calculee("sortie", lignes(ca.id), 8, { repartition: "lissee" });
    const r = calculerModele(modele("activite", { lignes: [ca, ga] }), { fin: parseDateISO("2027-03-31") });
    // Les séries vont au 31/12 ; les flux de trésorerie s'arrêtent à la fin d'horizon calculée par la
    // consolidation : chaque mois reste à 8 000 €.
    assert.deepEqual(mois(r.propres.get(ga.id)!, 2027), Array(12).fill(8_000));
  });
});

describe("B bis. lissage : la saisonnalité de la base ne réduit pas le nombre de mois (cas réel)", () => {
  // Export du 2026-12-09, « Microsoft serveurs » : 8,5 % du CA récurrent France, lissée, même période,
  // sans dates. La base (récurrent cumulé, saisonnalité 0 / 40 / 0 / 0 / 0 / 0 / 30 / 30 / 0 / 0 / 0 / 0)
  // n'a aucun montant en janvier ni de septembre à décembre : la ligne n'était lissée que de février
  // à décembre 2027 (11 mois) et de janvier à août 2031 (8 mois).
  const POIDS_RECURRENT = [0, 40, 0, 0, 0, 0, 30, 30, 0, 0, 0, 0];
  const cas = () => {
    const supply = ligne("entree", { libelle: "CA supply France", dateDebut: "2027-01-01", montantsAnnuels: { "2027": 2_640_000, "2028": 2_904_000, "2029": 3_194_400, "2030": 3_673_560, "2031": 4_224_594 }, ponderations: [9, 2, 6, 5, 6, 9, 11, 1, 18, 6, 13, 14] });
    const recurrent = calculee("entree", lignes(supply.id), 30, { libelle: "CA récurrent France", decalage: "recurrent", repartition: null, dateDebut: "2027-01-01", montantInitial: 500_000, ponderations: POIDS_RECURRENT });
    const microsoft = calculee("sortie", lignes(recurrent.id), 8.5, { libelle: "Microsoft serveurs", repartition: "lissee" });
    return { supply, recurrent, microsoft, r: calcul(modele("activite", { lignes: [supply, recurrent, microsoft] })) };
  };

  test("douze mois égaux chaque année, montant annuel exact au centime", () => {
    const { recurrent, microsoft, r } = cas();
    const s = r.propres.get(microsoft.id)!;
    for (const annee of [2027, 2028, 2029, 2030, 2031]) {
      const attendu = Math.round(sommeAnnee(r.propres.get(recurrent.id)!, annee) * 8.5) / 100;
      const m = mois(s, annee);
      assert.equal(m.length, 12, `${annee} : 12 mois`);
      assert.equal(sommeAnnee(s, annee), attendu, `${annee} : montant annuel`);
      assert.equal(Math.round(m.reduce((a, x) => a + x, 0) * 100) / 100, attendu);
      assert.ok(Math.max(...m) - Math.min(...m) <= 0.011, `${annee} : parts égales au centime près`);
    }
    assert.equal(sommeAnnee(s, 2027), 42_500);
    assert.equal(mois(s, 2027)[0], 3_541.67);
  });

  test("variable et lissée : même montant annuel", () => {
    const { supply, recurrent } = cas();
    const v = calculee("sortie", lignes(recurrent.id), 8.5);
    const l = calculee("sortie", lignes(recurrent.id), 8.5, { repartition: "lissee" });
    const r = calcul(modele("activite", { lignes: [supply, recurrent, v, l] }));
    for (const a of [2027, 2028, 2029, 2030, 2031]) assert.equal(sommeAnnee(r.propres.get(l.id)!, a), sommeAnnee(r.propres.get(v.id)!, a));
  });

  test("base saisonnière simple : aucun montant en janvier, lissée quand même sur 12 mois", () => {
    const ca = ligne("entree", { montantsAnnuels: { "2027": 1_200_000 }, dateDebut: "2027-01-10", ponderations: [0, 50, 0, 0, 0, 0, 0, 0, 0, 0, 0, 50] });
    const ga = calculee("sortie", lignes(ca.id), 8, { repartition: "lissee" });
    const r = calcul(modele("activite", { lignes: [ca, ga] }));
    assert.deepEqual(mois(r.propres.get(ga.id)!, 2027), Array(12).fill(8_000));
  });

  test("bornes de la base respectées : date de fin en août, lissée de janvier à août", () => {
    const ca = ligne("entree", { montantsAnnuels: { "2027": 1_200_000 }, dateDebut: "2027-01-10", dateFin: "2027-08-31" });
    const ga = calculee("sortie", lignes(ca.id), 8, { repartition: "lissee" });
    const r = calcul(modele("activite", { lignes: [ca, ga] }));
    const m = mois(r.propres.get(ga.id)!, 2027);
    assert.equal(m.length, 8);
    assert.equal(sommeAnnee(r.propres.get(ga.id)!, 2027), sommeAnnee(r.propres.get(ca.id)!, 2027) * 0.08);
  });
});

describe("C. sources multiples", () => {
  test("dépense lissée sur deux CA : 8 % de (600 k€ saisonnier + 600 k€ uniforme) = 96 k€, 8 000 € par mois", () => {
    const a = ligne("entree", { libelle: "A", montantsAnnuels: { "2027": 600_000 }, ponderations: SAISON });
    const b = ligne("entree", { libelle: "B", montantsAnnuels: { "2027": 600_000 } });
    const ga = calculee("sortie", lignes(a.id, b.id), 8, { repartition: "lissee" });
    const r = calcul(modele("activite", { lignes: [a, b, ga] }));
    assert.deepEqual(mois(r.propres.get(ga.id)!, 2027), Array(12).fill(8_000));
  });

  test("lissée sur le CA total d'un scénario, avec une baisse (impact négatif)", () => {
    const ca = ligne("entree", { montantsAnnuels: { "2027": -120_000 } });
    const ga = calculee("sortie", caTotal, 10, { repartition: "lissee" });
    const r = calcul(modele("scenario", { lignes: [ca, ga] }));
    assert.deepEqual(mois(r.propres.get(ga.id)!, 2027), Array(12).fill(-1_000));
  });
});

describe("D. récurrent généré (conservé)", () => {
  const mes = () => ligne("entree", { libelle: "Mise en service", montantsAnnuels: { "2027": 100_000, "2028": 150_000, "2029": 200_000 } });

  test("1 € de mise en service → 0,50 € de récurrent annuel dès l'année suivante, cumulé : 0 / 50k / 125k / 225k", () => {
    const m = mes();
    const rec = calculee("entree", lignes(m.id), 50, { decalage: "recurrent", repartition: "lissee", dateDebut: "2027-01-01", montantInitial: 0 });
    const s = calcul(modele("activite", { lignes: [m, rec] })).propres.get(rec.id)!;
    assert.deepEqual([2027, 2028, 2029, 2030].map((a) => sommeAnnee(s, a)), [0, 50_000, 125_000, 225_000]);
    const m2028 = mois(s, 2028);
    assert.equal(m2028.length, 12);
    assert.ok(m2028.every((v) => Math.abs(v - 50_000 / 12) < 0.011));
  });

  test("année suivante simple (non cumulée) : 0 / 50k / 75k / 100k", () => {
    const m = mes();
    const rec = calculee("entree", lignes(m.id), 50, { decalage: "annee_suivante", repartition: "lissee", dateDebut: "2027-01-01" });
    const s = calcul(modele("activite", { lignes: [m, rec] })).propres.get(rec.id)!;
    assert.deepEqual([2027, 2028, 2029, 2030].map((a) => sommeAnnee(s, a)), [0, 50_000, 75_000, 100_000]);
  });

  test("variable + année suivante : mars N = coefficient × base de mars N−1", () => {
    const ca = ligne("entree", { montantsAnnuels: { "2027": 1_200_000 }, ponderations: SAISON });
    const ga = calculee("sortie", lignes(ca.id), 8, { decalage: "annee_suivante", dateDebut: "2027-01-01" });
    const s = calcul(modele("activite", { lignes: [ca, ga] })).propres.get(ga.id)!;
    assert.deepEqual(mois(s, 2027), []);
    assert.deepEqual(mois(s, 2028).slice(0, 3), [4_000, 8_000, 16_000]);
    assert.equal(sommeAnnee(s, 2028), 96_000);
  });

  test("le cumul n'est jamais implicite : la phrase le dit, et un récurrent cumulé est toujours lissé", () => {
    const m = mes();
    const rec = calculee("entree", lignes(m.id), 50, { libelle: "Récurrent", decalage: "recurrent", repartition: "lissee", dateDebut: "2027-01-01", montantInitial: 0 });
    assert.match(explicationCalculee(rec, "de « Mise en service »"), /Chaque euro de « Mise en service » génère 0,50 € de revenu récurrent annuel à partir de l'année suivante/);
    const variable = { ...rec, repartition: "variable" as const };
    const v = validerModele(modele("activite", { lignes: [m, variable] }));
    assert.equal(v.ok, false);
    if (!v.ok) assert.match(v.erreur, /récurrent cumulé est toujours lissé/);
  });
});

describe("E. compatibilité : aucune hypothèse perdue, aucune conversion silencieuse", () => {
  test("ligne décalée enregistrée avant l'itération 3 (sans répartition) : calcul d'origine inchangé", () => {
    const m = ligne("entree", { montantsAnnuels: { "2027": 100_000, "2028": 150_000, "2029": 200_000 } });
    const ancienne = calculee("entree", lignes(m.id), 50, { decalage: "recurrent", repartition: null, dateDebut: "2027-01-10", montantInitial: 0 });
    const s = calcul(modele("activite", { lignes: [m, ancienne] })).propres.get(ancienne.id)!;
    assert.deepEqual([2027, 2028, 2029, 2030].map((a) => sommeAnnee(s, a)), [0, 50_000, 125_000, 225_000]);
  });

  test("ligne immédiate sans répartition = variable (même calcul, pas de conversion)", () => {
    const ca = ligne("entree", { montantsAnnuels: { "2027": 1_200_000 }, ponderations: SAISON });
    const ancienne = calculee("sortie", lignes(ca.id), 8, { repartition: null });
    const nouvelle = calculee("sortie", lignes(ca.id), 8, { repartition: "variable" });
    const r = calcul(modele("activite", { lignes: [ca, ancienne, nouvelle] }));
    assert.deepEqual(r.propres.get(ancienne.id)!.points, r.propres.get(nouvelle.id)!.points);
  });

  test("aller-retour base : répartition absente reste absente ; étage et répartition conservés", () => {
    const ca = ligne("entree", { montantsAnnuels: parAn(1_000_000) });
    const ancienne = calculee("sortie", lignes(ca.id), 50, { decalage: "annee_suivante", repartition: null, dateDebut: "2027-01-10", ponderations: SAISON.map((p) => Math.round(p * 100) / 100) });
    const lissee = calculee("sortie", caTotal, 8, { repartition: "lissee", etage: "ebitda" });
    const m = modele("activite", { lignes: [ca, ancienne, lissee] });
    const doc = versDocument(m) as Record<string, unknown>;
    const docLignes = (doc.lines as Record<string, unknown>[]).map((l) => ({ ...l, model_id: m.id }) as Record<string, unknown>);
    assert.equal(docLignes[1].spread, null);
    assert.equal(docLignes[2].spread, "smoothed");
    assert.equal(docLignes[2].pnl_stage, "ebitda");
    const relu = versModele({ ...doc, kind: "base", active: true, status: "planned" }, docLignes, []);
    assert.deepEqual(relu?.lignes[1].repartition, null);
    assert.deepEqual(relu?.lignes[1].ponderations, ancienne.ponderations);
    assert.equal(relu?.lignes[2].repartition, "lissee");
    assert.equal(relu?.lignes[2].etage, "ebitda");
  });

  test("statut enregistré conservé (sans effet) à l'enregistrement", () => {
    const s = modele("scenario", { statut: "planifie", lignes: [ligne("entree", { montantsAnnuels: parAn(1) })] });
    assert.equal((versDocument(s) as Record<string, unknown>).status, "planned");
  });
});

// Activité actuelle de référence : CA 1 M€ (uniforme), coûts directs 35 % du CA total.
function entreprise(extra: Partial<ModeleStrategique> = {}) {
  const ca = ligne("entree", { libelle: "CA", montantsAnnuels: parAn(1_000_000) });
  const couts = calculee("sortie", caTotal, 35, { libelle: "Coûts directs", etage: "gross_margin" });
  const activite = modele("activite", { lignes: [ca, couts], bfr: { sources: caTotal, taux: 12, initial: null }, ...extra });
  return { ca, couts, activite };
}
const hausse = (taux: number, extra: Partial<ModeleStrategique> = {}) => modele("scenario", { lignes: [calculee("entree", caTotalActivite, taux, { libelle: `CA ${taux} %` })], ...extra });
const ANNEES = [2027, 2028];
const ligneP = (pnl: PnlLongTerme, cle: string) => pnl.lignes.find((l) => l.cle === cle)!;

describe("F. scénarios : plus de Planifié / En exécution", () => {
  test("ancien Planifié et En exécution : même résultat ; inactif : aucun effet", () => {
    const { activite } = entreprise();
    const base = { soldeInitial: 0, dateDepart: "2027-01-01", horizonMois: 24, fluxTactiques: [] };
    const planifie = projectionStrategique({ ...base, modeles: [activite, hausse(10, { statut: "planifie" })] });
    const enCours = projectionStrategique({ ...base, modeles: [activite, hausse(10, { statut: "en_execution" })] });
    assert.deepEqual(planifie.mois.map((m) => m.soldeFin), enCours.mois.map((m) => m.soldeFin));
    const inactif = projectionStrategique({ ...base, modeles: [activite, hausse(10, { actif: false })] });
    const seule = projectionStrategique({ ...base, modeles: [activite] });
    assert.deepEqual(inactif.mois.map((m) => m.soldeFin), seule.mois.map((m) => m.soldeFin));
  });

  test("l'écran ne propose plus de statut", () => {
    const fiche = readFileSync(new URL("../components/StrategieFiche.tsx", import.meta.url), "utf8");
    const vue = readFileSync(new URL("../components/StrategieVue.tsx", import.meta.url), "utf8");
    for (const source of [fiche, vue]) {
      assert.doesNotMatch(source, />\s*Planifié\s*</);
      assert.doesNotMatch(source, /"Planifié"/);
      assert.doesNotMatch(source, /"En exécution"/);
    }
  });
});

describe("G. tactique : rien de dupliqué, rien de modifié", () => {
  test("les flux de Futur restent tels quels jusqu'à J+180, quel que soit le scénario", () => {
    const { activite } = entreprise();
    const fluxTactiques = [
      { date: "2027-02-01", montant: -7_000 },
      { date: "2027-05-15", montant: 12_000 },
    ];
    const base = { soldeInitial: 10_000, dateDepart: "2027-01-01", horizonMois: 12, fluxTactiques };
    const sans = projectionStrategique({ ...base, modeles: [activite] });
    const avec = projectionStrategique({ ...base, modeles: [activite, hausse(10), hausse(-20)] });
    const tactiques = (p: typeof sans) => p.mois.filter((m) => m.cle <= "2027-06").map((m) => [m.tactique, m.modeles, m.soldeFin]);
    assert.deepEqual(tactiques(avec), tactiques(sans));
    assert.deepEqual(tactiques(avec).map((t) => t[1]), [0, 0, 0, 0, 0, 0]);
    assert.deepEqual(fluxTactiques, [
      { date: "2027-02-01", montant: -7_000 },
      { date: "2027-05-15", montant: 12_000 },
    ]);
  });

  test("le cockpit ne reçoit plus aucun flux du Long terme (branchement retiré)", () => {
    const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(page, /fluxScenariosCockpit|fluxComplementaires|fluxScenarios/);
  });
});

describe("H / I. P&L analytique et propagation", () => {
  test("Activité seule : CA 1 M€, coûts directs 350 k€, marge brute 650 k€ (65 %)", () => {
    const { activite } = entreprise();
    const pnl = pnlLongTerme(calculerEntreprise([activite], FIN), ANNEES);
    assert.equal(ligneP(pnl, "ca").valeurs[2027], 1_000_000);
    assert.equal(ligneP(pnl, "gross_margin").valeurs[2027], -350_000);
    assert.equal(ligneP(pnl, "marge_brute").valeurs[2027], 650_000);
    assert.equal(ligneP(pnl, "marge_brute").ratios![2027], 0.65);
  });

  test("+10 % de CA : CA 1,1 M€, coûts directs 385 k€, marge brute 715 k€ — sans frontière J+180", () => {
    const { activite } = entreprise();
    const pnl = pnlLongTerme(calculerEntreprise([activite, hausse(10)], FIN), ANNEES);
    assert.equal(ligneP(pnl, "ca").valeurs[2027], 1_100_000);
    assert.equal(ligneP(pnl, "gross_margin").valeurs[2027], -385_000);
    assert.equal(ligneP(pnl, "marge_brute").valeurs[2027], 715_000);
  });

  test("baisse de 20 % et économie de charges : chaque effet dans son étage", () => {
    const { activite } = entreprise();
    const economie = ligne("sortie", { libelle: "Loyer", montantsAnnuels: { "2027": -30_000 }, etage: "ebitda" });
    const baisse = hausse(-20, { lignes: [calculee("entree", caTotalActivite, -20), economie] });
    const pnl = pnlLongTerme(calculerEntreprise([activite, baisse], FIN), ANNEES);
    assert.equal(ligneP(pnl, "ca").valeurs[2027], 800_000);
    assert.equal(ligneP(pnl, "gross_margin").valeurs[2027], -280_000);
    assert.equal(ligneP(pnl, "ebitda").valeurs[2027], 30_000);
    assert.equal(ligneP(pnl, "ebitda_solde").valeurs[2027], 550_000);
  });

  test("étages successifs : marge contributive et EBITDA comme dans Passé", () => {
    const { activite } = entreprise();
    activite.lignes.push(calculee("sortie", caTotal, 10, { etage: "contribution_margin" }), ligne("sortie", { montantsAnnuels: parAn(200_000), etage: "ebitda" }), ligne("sortie", { montantsAnnuels: parAn(5_000), etage: "extra_pnl" }));
    const pnl = pnlLongTerme(calculerEntreprise([activite], FIN), ANNEES);
    assert.equal(ligneP(pnl, "marge_contributive").valeurs[2027], 550_000);
    assert.equal(ligneP(pnl, "ebitda_solde").valeurs[2027], 350_000);
    assert.equal(ligneP(pnl, "ebitda_solde").ratios![2027], 0.35);
    // Extra P&L : retiré de la vue (sous l'EBITDA, il ne change aucun solde) ; ses flux restent en trésorerie.
    assert.deepEqual(pnl.lignes.map((l) => l.libelle), ["Chiffre d'affaires", "Coûts directs", "Marge brute", "Autres coûts variables", "Marge contributive", "Coûts de structure", "EBITDA"]);
    const extra = calculerEntreprise([activite], FIN).activite!.flux.filter((f) => f.date.startsWith("2027") && f.montant < 0);
    assert.ok(extra.some((f) => f.libelle === "Ligne" && Math.round(extra.filter((x) => x.origineId === f.origineId).reduce((a, x) => a + x.montant, 0)) === -5_000));
  });

  test("fiche : écart avec / sans = +100 k€ de CA, −35 k€ de coûts directs, +65 k€ de marge brute", () => {
    const { activite } = entreprise();
    const s = hausse(10);
    const avec = pnlLongTerme(calculerEntreprise([activite, s], FIN), ANNEES);
    const sans = pnlLongTerme(calculerEntreprise([activite], FIN), ANNEES);
    const e = ecartPnl(avec, sans);
    assert.equal(ligneP(e, "ca").valeurs[2027], 100_000);
    assert.equal(ligneP(e, "gross_margin").valeurs[2027], -35_000);
    assert.equal(ligneP(e, "marge_brute").valeurs[2027], 65_000);
  });
});

describe("J. BFR et financements hors marges", () => {
  test("emprunt, remboursement, BFR, autres entrées et dépenses Financement : hors P&L", () => {
    const { activite, ca } = entreprise();
    ca.montantsAnnuels = { ...parAn(1_000_000), "2028": 1_200_000 };
    activite.lignes.push(
      ligne("entree", { nature: "autre", libelle: "Subvention", montantsAnnuels: { "2027": 50_000 } }),
      ligne("sortie", { libelle: "Remboursement compte courant", montantsAnnuels: { "2027": 20_000 }, etage: "financing" })
    );
    activite.emprunts.push({ id: uid(), libelle: "Prêt", montant: 120_000, dateVersement: "2027-01-10", tauxAnnuel: 4, dureeMois: 12, differeMois: 0 });
    const pnl = pnlLongTerme(calculerEntreprise([activite], FIN), ANNEES);
    assert.equal(ligneP(pnl, "ca").valeurs[2027], 1_000_000);
    assert.equal(ligneP(pnl, "ebitda_solde").valeurs[2027], 650_000);
    const hors = Object.fromEntries(pnl.horsPnl.map((l) => [l.cle, l.valeurs[2027]]));
    assert.equal(hors.autres_entrees, 50_000);
    assert.equal(hors.financement, -20_000);
    assert.equal(hors.emprunts_versements, 120_000);
    assert.ok(hors.emprunts_capital < 0 && hors.emprunts_interets < 0);
    // BFR 12 % du CA : +200 k€ de CA en 2028 → 24 k€ de trésorerie immobilisée, hors marges.
    assert.equal(pnl.horsPnl.find((l) => l.cle === "bfr")!.valeurs[2028], -24_000);
    assert.equal(ligneP(pnl, "marge_brute").valeurs[2028], 780_000);
  });
});

describe("K. dépense non classée", () => {
  test("comptée dans « À classer », marges signalées incomplètes ; jamais affectée d'office", () => {
    const { activite } = entreprise();
    activite.lignes.push(ligne("sortie", { libelle: "Divers", montantsAnnuels: { "2027": 40_000 } }));
    const pnl = pnlLongTerme(calculerEntreprise([activite], FIN), ANNEES);
    assert.equal(pnl.aClasser, true);
    assert.equal(ligneP(pnl, "a_classer").valeurs[2027], -40_000);
    assert.equal(ligneP(pnl, "marge_brute").incomplet![2027], true);
    assert.equal(ligneP(pnl, "ebitda_solde").incomplet![2027], true);
    assert.equal(ligneP(pnl, "marge_brute").incomplet![2028], false);
    // Les soldes ne l'absorbent dans aucun étage : EBITDA hors « À classer ».
    assert.equal(ligneP(pnl, "ebitda_solde").valeurs[2027], 650_000);
  });

  test("validation : étage inconnu refusé ; étage seulement sur une sortie", () => {
    const a = modele("activite", { lignes: [ligne("sortie", { montantsAnnuels: parAn(1), etage: "revenue" as never })] });
    assert.equal(validerModele(a).ok, false);
    const e = modele("activite", { lignes: [ligne("entree", { montantsAnnuels: parAn(1), etage: "ebitda" })] });
    const v = validerModele(e);
    assert.equal(v.ok && v.valeur.lignes[0].etage, null);
  });
});

describe("L. renommage Long terme", () => {
  test("plus de libellé utilisateur « Stratégique »", () => {
    const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
    assert.match(page, /libelle: "Long terme"/);
    for (const fichier of ["../app/page.tsx", "../components/StrategieVue.tsx", "../components/StrategieFiche.tsx", "../components/StrategieSources.tsx", "../components/StrategiePnl.tsx", "../components/StrategieGarde.tsx"]) {
      const sansCommentaires = readFileSync(new URL(fichier, import.meta.url), "utf8")
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l))
        .join("\n");
      assert.doesNotMatch(sansCommentaires, /[Ss]tratégique/, fichier);
    }
  });
});
