import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  calculerModele,
  croissanceDepuisSaisie,
  cycleDependances,
  fluxDuModele,
  LigneStrategique,
  ModeleStrategique,
  montantsCroissance,
  niveauBfr,
  niveauBfrResultat,
  ResultatModele,
  SelectionSources,
} from "./strategieMoteur";
import { analyserScenario, calculerEntreprise, fluxScenariosCockpit, projectionStrategique } from "./strategieConsolidation";
import { referencesActiviteRompues, validerModele, versDocument, versModele } from "./strategieApi";
import { parseDateISO } from "./dates";

// Itération 2 du moteur stratégique : tests métier A à R du brief (« TEST A » … « TEST R »).

const FIN = "2031-12-31";
const DEPART = "2027-01-01";
let compteur = 0;
const uid = () => `00000000-0000-4000-8000-${String(++compteur).padStart(12, "0")}`;

function ligne(direction: "entree" | "sortie", extra: Partial<LigneStrategique> = {}): LigneStrategique {
  return {
    id: uid(),
    direction,
    libelle: extra.libelle ?? "Ligne",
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
    montantInitial: null,
    ...extra,
  };
}

const parAn = (montant: number, annees = [2027, 2028, 2029, 2030, 2031]) => Object.fromEntries(annees.map((a) => [String(a), montant]));
const lignes = (...ids: string[]): SelectionSources => ({ type: "lignes", ids, perimetre: "modele", inclureScenarios: false });
const caTotal: SelectionSources = { type: "ca_total", ids: [], perimetre: "modele", inclureScenarios: false };
const caTotalActivite: SelectionSources = { type: "ca_total", ids: [], perimetre: "activite", inclureScenarios: false };
const lignesActivite = (...ids: string[]): SelectionSources => ({ type: "lignes", ids, perimetre: "activite", inclureScenarios: false });

function calculee(direction: "entree" | "sortie", sources: SelectionSources, taux: number, extra: Partial<LigneStrategique> = {}): LigneStrategique {
  return ligne(direction, { mode: "calcule", dateDebut: null, montantsAnnuels: null, sources, taux, ...extra });
}

function modele(type: "activite" | "scenario", extra: Partial<ModeleStrategique> = {}): ModeleStrategique {
  return { id: uid(), type, nom: type === "activite" ? "Activité actuelle" : "Scénario", actif: true, statut: "planifie", lignes: [], emprunts: [], bfr: null, position: 0, ...extra };
}

const arrondi = (n: number) => Math.round(n * 100) / 100;

/** Somme annuelle des points d'une série (montant économique). */
function annee(resultat: ResultatModele, id: string, an: number, consolidee = false): number {
  const serie = (consolidee ? resultat.consolidees : resultat.propres).get(id)!;
  return arrondi(serie.points.filter((p) => p.date.startsWith(String(an))).reduce((a, p) => a + p.montant, 0));
}

function seul(m: ModeleStrategique): ResultatModele {
  return calculerModele(m, { fin: parseDateISO(FIN) });
}

describe("TEST A — croissance composée", () => {
  test("1 M€ puis +10 % par an : 1,1 M€, 1,21 M€, 1,331 M€, 1,4641 M€", () => {
    const ca = ligne("entree", { modeMontants: "croissance", croissance: { anneeReference: 2027, montantReference: 1_000_000, mode: "composee", taux: parAn(10, [2028, 2029, 2030, 2031]) } });
    const r = seul(modele("activite", { lignes: [ca] }));
    assert.deepEqual([2027, 2028, 2029, 2030, 2031].map((a) => annee(r, ca.id, a)), [1_000_000, 1_100_000, 1_210_000, 1_331_000, 1_464_100]);
  });

  test("taux différents par année, y compris négatif", () => {
    const m = montantsCroissance({ anneeReference: 2027, montantReference: 1_000_000, mode: "composee", taux: { "2028": 10, "2029": 15, "2030": 5, "2031": -10 } }, 2031);
    assert.deepEqual(Object.values(m), [1_000_000, 1_100_000, 1_265_000, 1_328_250, 1_195_425]);
  });
});

describe("TEST B — croissance sur base fixe", () => {
  test("référence 1 M€, +10 % puis +20 % de la référence : 1,1 M€ puis 1,2 M€ (pas 1,32 M€)", () => {
    const m = montantsCroissance({ anneeReference: 2027, montantReference: 1_000_000, mode: "base_fixe", taux: { "2028": 10, "2029": 20 } }, 2029);
    assert.deepEqual(m, { "2027": 1_000_000, "2028": 1_100_000, "2029": 1_200_000 });
  });
});

describe("TEST C — croissance négative", () => {
  test("1 M€ à −10 % : 900 k€", () => {
    assert.equal(montantsCroissance({ anneeReference: 2027, montantReference: 1_000_000, mode: "composee", taux: { "2028": -10 } }, 2028)["2028"], 900_000);
  });

  test("passage saisie → croissance : taux implicites seulement s'ils reproduisent exactement les montants", () => {
    assert.deepEqual(croissanceDepuisSaisie({ "2027": 1_000_000, "2028": 1_100_000, "2029": 1_210_000 }, [2027, 2028, 2029])?.taux, { "2028": 10, "2029": 10 });
    assert.equal(croissanceDepuisSaisie({ "2027": 300_000, "2028": 1_000_000 }, [2027, 2028]), null); // +233,33… % : non reproductible → avertissement
  });
});

describe("TEST D — récurrent décalé et cumulatif", () => {
  const mes = ligne("entree", { libelle: "Mise en service", montantsAnnuels: { "2027": 100_000, "2028": 150_000, "2029": 200_000, "2030": 250_000, "2031": 300_000 } });
  const recurrent = calculee("entree", lignes(mes.id), 50, { libelle: "Récurrent", decalage: "recurrent", dateDebut: "2027-01-10" });
  const suivante = calculee("entree", lignes(mes.id), 50, { libelle: "Année suivante", decalage: "annee_suivante", dateDebut: "2027-01-10" });

  test("Récurrent(n) = Récurrent(n−1) + MES(n−1) × 50 % : 0 / 50k / 125k / 225k / 350k", () => {
    const r = seul(modele("activite", { lignes: [mes, recurrent] }));
    assert.deepEqual([2027, 2028, 2029, 2030, 2031].map((a) => annee(r, recurrent.id, a)), [0, 50_000, 125_000, 225_000, 350_000]);
  });

  test("année suivante uniquement : 0 / 50k / 75k / 100k / 125k", () => {
    const r = seul(modele("activite", { lignes: [mes, suivante] }));
    assert.deepEqual([2027, 2028, 2029, 2030, 2031].map((a) => annee(r, suivante.id, a)), [0, 50_000, 75_000, 100_000, 125_000]);
  });

  test("récurrent initial d'une activité existante : 80k / 130k / 205k …", () => {
    const r = seul(modele("activite", { lignes: [mes, { ...recurrent, montantInitial: 80_000 }] }));
    assert.deepEqual([2027, 2028, 2029].map((a) => annee(r, recurrent.id, a)), [80_000, 130_000, 205_000]);
  });

  test("le récurrent est réparti par mois (uniforme par défaut)", () => {
    const r = seul(modele("activite", { lignes: [mes, recurrent] }));
    const pts2028 = r.propres.get(recurrent.id)!.points.filter((p) => p.date.startsWith("2028"));
    assert.equal(pts2028.length, 12);
    assert.ok(pts2028.every((p) => Math.abs(p.montant - 50_000 / 12) < 0.01));
  });
});

describe("TEST E — saisonnalité partagée (référence dynamique)", () => {
  const poidsA = [20, 20, 5, 5, 5, 5, 5, 5, 5, 5, 10, 10];
  const a = ligne("entree", { libelle: "Produit A", montantsAnnuels: parAn(1_200_000), ponderations: poidsA });
  const b = ligne("entree", { libelle: "Produit B", montantsAnnuels: parAn(600_000), repartitionRef: a.id });

  test("B suit la répartition de A sans changer son montant annuel", () => {
    const r = seul(modele("activite", { lignes: [a, b] }));
    const janvier = r.propres.get(b.id)!.points.find((p) => p.date === "2027-01-10")!;
    assert.equal(janvier.montant, 120_000); // 20 % de 600 k€
    assert.equal(annee(r, b.id, 2027), 600_000);
  });

  test("modifier la répartition de A modifie B (référence, pas copie)", () => {
    const a2 = { ...a, ponderations: [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 25, 25] };
    const r = seul(modele("activite", { lignes: [a2, b] }));
    assert.equal(r.propres.get(b.id)!.points.find((p) => p.date === "2027-12-10")!.montant, 150_000);
    assert.equal(annee(r, b.id, 2027), 600_000);
  });

  test("ligne de référence absente : signalée, jamais remplacée par l'uniforme", () => {
    const r = seul(modele("activite", { lignes: [b] }));
    assert.equal(annee(r, b.id, 2027), 0);
    assert.match(r.anomalies[0].message, /répartition est introuvable/);
  });

  test("validation : suppression de la ligne de référence refusée, référence circulaire refusée", () => {
    const sansA = modele("activite", { lignes: [b] });
    assert.equal(validerModele(sansA).ok, false);
    const boucle = modele("activite", { lignes: [{ ...a, ponderations: null, repartitionRef: b.id }, b] });
    const v = validerModele(boucle);
    assert.equal(v.ok, false);
  });
});

describe("TEST F — sources multiples", () => {
  const A = ligne("entree", { libelle: "A", montantsAnnuels: parAn(1_000_000) });
  const B = ligne("entree", { libelle: "B", montantsAnnuels: parAn(500_000) });
  const C = ligne("entree", { libelle: "C", montantsAnnuels: parAn(200_000) });

  test("8 % de (A + B) = 120 k€ ; 5 % du CA total = 85 k€ ; 35 % de A = 350 k€", () => {
    const commissions = calculee("sortie", lignes(A.id, B.id), 8);
    const marketing = calculee("sortie", caTotal, 5);
    const directs = calculee("sortie", lignes(A.id), 35);
    const r = seul(modele("activite", { lignes: [A, B, C, commissions, marketing, directs] }));
    assert.equal(annee(r, commissions.id, 2027), 120_000);
    assert.equal(annee(r, marketing.id, 2027), 85_000);
    assert.equal(annee(r, directs.id, 2027), 350_000);
  });

  test("le CA total exclut les autres entrées (subvention) et les emprunts", () => {
    const subvention = ligne("entree", { libelle: "Subvention", nature: "autre", montantsAnnuels: parAn(300_000) });
    const marketing = calculee("sortie", caTotal, 5);
    const r = seul(modele("activite", { lignes: [A, B, C, subvention, marketing], emprunts: [{ id: uid(), libelle: "Prêt", montant: 500_000, dateVersement: "2027-02-10", tauxAnnuel: 3, dureeMois: 60, differeMois: 0 }] }));
    assert.equal(annee(r, marketing.id, 2027), 85_000);
  });
});

describe("TEST G — BFR sur le CA total", () => {
  test("CA total 1,7 M€ à 12 % → BFR 204 k€ ; puis CA 1,87 M€ → 224,4 k€, consommation 20,4 k€", () => {
    const A = ligne("entree", { montantsAnnuels: { "2027": 1_000_000, "2028": 1_100_000 } });
    const B = ligne("entree", { montantsAnnuels: { "2027": 500_000, "2028": 550_000 } });
    const C = ligne("entree", { montantsAnnuels: { "2027": 200_000, "2028": 220_000 } });
    const m = modele("activite", { lignes: [A, B, C], bfr: { sources: caTotal, taux: 12, initial: 0 } });
    assert.equal(niveauBfr(m, "2027-12-31"), 204_000);
    assert.equal(niveauBfr(m, "2028-12-31"), 224_400);
    const bfr2028 = fluxDuModele(m, parseDateISO("2028-12-31")).filter((f) => f.nature === "bfr" && f.date.startsWith("2028"));
    assert.equal(arrondi(bfr2028.reduce((a, f) => a + f.montant, 0)), -20_400); // seule la variation
  });

  test("12 % de (A + B) = 180 k€", () => {
    const A = ligne("entree", { montantsAnnuels: parAn(1_000_000) });
    const B = ligne("entree", { montantsAnnuels: parAn(500_000) });
    const C = ligne("entree", { montantsAnnuels: parAn(200_000) });
    assert.equal(niveauBfr(modele("activite", { lignes: [A, B, C], bfr: { sources: lignes(A.id, B.id), taux: 12, initial: 0 } }), "2027-12-31"), 180_000);
  });

  // Défaut corrigé (reproduit avant correction) : une base qui démarre en cours d'année n'atteint
  // qu'une partie de sa cible ; l'année suivante repartait de la cible théorique, et l'écart n'était
  // jamais décaissé. Avant : 1 000 € consommés pour un BFR affiché de 12 000 €.
  test("base démarrant en décembre : tout le BFR finit par être décaissé (aucun écart perdu)", () => {
    const ca = ligne("entree", { dateDebut: "2027-12-10", montantsAnnuels: { "2027": 120_000, "2028": 120_000 } });
    const m = modele("activite", { lignes: [ca], bfr: { sources: lignes(ca.id), taux: 10, initial: 0 } });
    const consomme = -fluxDuModele(m, parseDateISO("2028-12-31")).filter((f) => f.nature === "bfr").reduce((a, f) => a + f.montant, 0);
    assert.equal(arrondi(consomme), 12_000);
    assert.equal(niveauBfr(m, "2028-12-31"), 12_000);
  });
});

// Activité de référence : CA 1 M€, coûts directs 35 % du CA total, BFR 12 % du CA total (constaté).
function entreprise() {
  const ca = ligne("entree", { libelle: "CA", montantsAnnuels: parAn(1_000_000) });
  const couts = calculee("sortie", caTotal, 35, { libelle: "Coûts directs" });
  const activite = modele("activite", { lignes: [ca, couts], bfr: { sources: caTotal, taux: 12, initial: null } });
  return { ca, couts, activite };
}

function hausse(taux: number, sources: SelectionSources = caTotalActivite, extra: Partial<ModeleStrategique> = {}) {
  const delta = calculee("entree", sources, taux, { libelle: `Hausse ${taux} %` });
  return { delta, scenario: modele("scenario", { nom: `+${taux} %`, lignes: [delta], ...extra }) };
}

const caConsolide = (e: ReturnType<typeof calculerEntreprise>, an = 2027) =>
  arrondi(
    [e.activite!, ...e.scenarios.values()].flatMap((r) => r.flux).filter((f) => f.ca && f.date.startsWith(String(an))).reduce((a, f) => a + f.montant, 0)
  );

describe("TEST H — propagation d'un scénario", () => {
  test("+10 % du CA total : CA 1,1 M€, coûts directs 385 k€, BFR 132 k€", () => {
    const { couts, activite } = entreprise();
    const { scenario } = hausse(10);
    const e = calculerEntreprise([activite, scenario], FIN);
    assert.equal(caConsolide(e), 1_100_000);
    assert.equal(annee(e.activite!, couts.id, 2027), 385_000);
    assert.equal(niveauBfrResultat(e.activite!, "2027-12-31"), 132_000);
    // Sans scénario : 1 M€, 350 k€, 120 k€ — le modèle de référence est intact.
    assert.equal(annee(e.activiteReference!, couts.id, 2027), 350_000);
    assert.equal(niveauBfrResultat(e.activiteReference!, "2027-12-31"), 120_000);
  });

  test("fiche : +100 k€ de CA, −35 k€ de charges existantes, −12 k€ de BFR", () => {
    const { activite } = entreprise();
    const { scenario } = hausse(10);
    // Départ 2026-01-01 : 2027 est entièrement au-delà de J+180 (effets indirects comptés).
    const analyse = analyserScenario({ soldeInitial: 0, dateDepart: "2026-01-01", horizonMois: 24, fluxTactiques: [], modeles: [activite, scenario] }, scenario.id);
    const r = analyse.impactEconomique.rubriques;
    assert.equal(r.caAdditionnel["2027"], 100_000);
    assert.equal(r.chargesExistantes["2027"], -35_000);
    assert.equal(r.bfr["2027"], -12_000);
    assert.equal(r.chargesSpecifiques["2027"], 0);
    assert.equal(analyse.impactEconomique.totaux["2027"], 53_000);
  });
});

describe("TEST I — propagation sélective", () => {
  const A = ligne("entree", { libelle: "A", montantsAnnuels: parAn(1_000_000) });
  const B = ligne("entree", { libelle: "B", montantsAnnuels: parAn(500_000) });
  const C = ligne("entree", { libelle: "C", montantsAnnuels: parAn(200_000) });
  const surC = calculee("sortie", lignes(C.id), 10, { libelle: "Coût de C" });
  const surABAvec = calculee("sortie", { ...lignes(A.id, B.id), inclureScenarios: true }, 8, { libelle: "Commissions (avec scénarios)" });
  const surABSans = calculee("sortie", lignes(A.id, B.id), 8, { libelle: "Commissions (référence)" });
  const activite = modele("activite", { lignes: [A, B, C, surC, surABAvec, surABSans] });
  const { scenario } = hausse(10, lignesActivite(A.id, B.id));
  const e = calculerEntreprise([activite, scenario], FIN);

  test("hausse attribuée à A et B au prorata exact : +100 k€ sur A, +50 k€ sur B, rien sur C", () => {
    assert.equal(annee(e.activite!, A.id, 2027, true), 1_100_000);
    assert.equal(annee(e.activite!, B.id, 2027, true), 550_000);
    assert.equal(annee(e.activite!, C.id, 2027, true), 200_000);
  });

  test("charge sur C : inchangée", () => {
    assert.equal(annee(e.activite!, surC.id, 2027), 20_000);
  });

  test("charge sur A + B : +12 k€ si l'option est cochée, inchangée sinon", () => {
    assert.equal(annee(e.activite!, surABAvec.id, 2027), 132_000);
    assert.equal(annee(e.activite!, surABSans.id, 2027), 120_000);
  });

  test("nouveau produit d'un scénario : compte dans le CA total, jamais attribué à une ligne existante", () => {
    const produit = ligne("entree", { libelle: "Nouveau produit", montantsAnnuels: parAn(300_000) });
    const s = modele("scenario", { lignes: [produit] });
    const marketing = calculee("sortie", caTotal, 5, { libelle: "Marketing" });
    const e2 = calculerEntreprise([{ ...activite, lignes: [...activite.lignes, marketing] }, s], FIN);
    assert.equal(annee(e2.activite!, A.id, 2027, true), 1_000_000);
    assert.equal(annee(e2.activite!, surABAvec.id, 2027), 120_000);
    assert.equal(annee(e2.activite!, marketing.id, 2027), 100_000); // 5 % de 2 M€
  });
});

describe("TEST J — scénarios indépendants", () => {
  test("+5 % et +10 % du CA de référence → 115 %, quel que soit l'ordre", () => {
    const { activite } = entreprise();
    const s1 = hausse(5).scenario;
    const s2 = hausse(10).scenario;
    assert.equal(caConsolide(calculerEntreprise([activite, s1, s2], FIN)), 1_150_000);
    assert.equal(caConsolide(calculerEntreprise([s2, activite, s1], FIN)), 1_150_000);
  });
});

describe("TEST K — baisse du CA", () => {
  test("−20 % : CA 800 k€, coûts 280 k€, BFR 96 k€, libération de 24 k€ par rapport à la référence", () => {
    const { couts, activite } = entreprise();
    const { scenario } = hausse(-20);
    const e = calculerEntreprise([activite, scenario], FIN);
    assert.equal(caConsolide(e), 800_000);
    assert.equal(annee(e.activite!, couts.id, 2027), 280_000);
    assert.equal(niveauBfrResultat(e.activite!, "2027-12-31"), 96_000);
    const bfr2027 = e.activite!.flux.filter((f) => f.nature === "bfr" && f.date.startsWith("2027")).reduce((a, f) => a + f.montant, 0);
    assert.equal(arrondi(bfr2027), 24_000);
  });

  test("validation : coefficient négatif accepté dans un scénario, refusé dans l'Activité actuelle", () => {
    const { activite } = entreprise();
    const { scenario } = hausse(-20);
    assert.equal(validerModele(scenario, activite).ok, true);
    const negatif = { ...activite, lignes: [activite.lignes[0], { ...activite.lignes[1], taux: -35 }] };
    assert.equal(validerModele(negatif).ok, false);
  });
});

describe("TEST L — économie de dépense", () => {
  test("sortie de −30 k€ : impact cash marginal +30 k€ (signe appliqué une seule fois)", () => {
    const economie = ligne("sortie", { libelle: "Marketing", montantsAnnuels: { "2027": -30_000 } });
    const s = modele("scenario", { lignes: [economie] });
    assert.equal(validerModele(s).ok, true);
    const analyse = analyserScenario({ soldeInitial: 0, dateDepart: DEPART, horizonMois: 12, fluxTactiques: [], modeles: [s] }, s.id);
    assert.equal(analyse.kpis.cashCumule, 30_000);
    assert.equal(analyse.impactEconomique.rubriques.chargesSpecifiques["2027"], 30_000);
  });

  test("perte d'un client : entrée ponctuelle de −150 k€ → −150 k€ de trésorerie", () => {
    const perte = ligne("entree", { libelle: "Perte client", mode: "ponctuel", montantsAnnuels: null, montant: -150_000, dateDebut: "2027-03-15" });
    const s = modele("scenario", { lignes: [perte] });
    assert.equal(validerModele(s).ok, true);
    assert.equal(projectionStrategique({ soldeInitial: 0, dateDepart: DEPART, horizonMois: 12, fluxTactiques: [], modeles: [s] }).kpis.tresorerieFin, -150_000);
  });

  test("Activité actuelle : montant négatif refusé avec un message explicite ; principal d'emprunt toujours > 0", () => {
    const a = modele("activite", { lignes: [ligne("entree", { libelle: "CA", montantsAnnuels: { "2027": -1 } })] });
    const v = validerModele(a);
    assert.equal(v.ok, false);
    if (!v.ok) assert.match(v.erreur, /une baisse se simule dans un scénario/);
    const s = modele("scenario", { emprunts: [{ id: uid(), libelle: "Prêt", montant: -1, dateVersement: "2027-02-10", tauxAnnuel: 3, dureeMois: 12, differeMois: 0 }] });
    assert.equal(validerModele(s).ok, false);
  });
});

describe("TEST M — dépendances circulaires", () => {
  test("A sur B, B sur A : refus clair, aucun crash, aucun NaN, aucun calcul infini", () => {
    const a = calculee("sortie", lignes("x"), 10, { libelle: "A" });
    const b = calculee("sortie", lignes(a.id), 10, { libelle: "B" });
    a.sources = lignes(b.id);
    const m = modele("activite", { lignes: [ligne("entree", { libelle: "CA", montantsAnnuels: parAn(1_000) }), a, b] });
    assert.deepEqual(cycleDependances(m), ["A", "B", "A"]);
    const v = validerModele(m);
    assert.equal(v.ok, false);
    if (!v.ok) assert.match(v.erreur, /Dépendance circulaire : A → B → A/);
    const r = seul(m);
    assert.ok(r.flux.every((f) => Number.isFinite(f.montant)));
    assert.equal(r.anomalies.filter((x) => /circulaire/.test(x.message)).length, 2);
  });

  test("ligne de CA calculée sur le CA total qui la contient : refusée", () => {
    const ca = ligne("entree", { libelle: "CA", montantsAnnuels: parAn(1_000) });
    const bonus = calculee("entree", caTotal, 10, { libelle: "Bonus" });
    const m = modele("activite", { lignes: [ca, bonus] });
    assert.ok(cycleDependances(m));
    const v = validerModele(m);
    assert.equal(v.ok, false);
    if (!v.ok) assert.match(v.erreur, /total qui la contient/);
    assert.ok(seul(m).flux.every((f) => Number.isFinite(f.montant)));
    // Une autre entrée (non CA) peut, elle, se calculer sur le CA total.
    assert.equal(validerModele(modele("activite", { lignes: [ca, { ...bonus, nature: "autre" }] })).ok, true);
  });
});

describe("TEST O — activation / désactivation", () => {
  test("les impacts directs ET indirects disparaissent, la référence reste intacte", () => {
    const { couts, activite } = entreprise();
    const { scenario } = hausse(10);
    const actif = calculerEntreprise([activite, scenario], FIN);
    const inactif = calculerEntreprise([activite, { ...scenario, actif: false }], FIN);
    assert.equal(annee(actif.activite!, couts.id, 2027), 385_000);
    assert.equal(annee(inactif.activite!, couts.id, 2027), 350_000);
    assert.equal(caConsolide(inactif), 1_000_000);
    assert.equal(inactif.scenarios.size, 0);
    assert.deepEqual(inactif.activite!.flux, inactif.activiteReference!.flux);
  });
});

describe("TEST P — analyse marginale", () => {
  test("fiche de S1 : les autres scénarios actifs restent, charges et BFR recalculés des deux côtés", () => {
    const { activite } = entreprise();
    const s1 = hausse(10).scenario;
    const s2 = hausse(5).scenario;
    const params = { soldeInitial: 0, dateDepart: "2026-01-01", horizonMois: 24, fluxTactiques: [], modeles: [activite, s1, s2] };
    const analyse = analyserScenario(params, s1.id);
    const r = analyse.impactEconomique.rubriques;
    assert.equal(r.caAdditionnel["2027"], 100_000);
    assert.equal(r.chargesExistantes["2027"], -35_000); // 385+17,5 − (350+17,5)
    assert.equal(r.bfr["2027"], -12_000);
    // L'impact cumulé de la courbe est exactement la somme des rubriques.
    assert.equal(analyse.kpis.cashCumule, analyse.impactEconomique.totaux["2026"] + analyse.impactEconomique.totaux["2027"]);
    // « Sans » garde S2 : CA consolidé 2027 de la projection sans = 1,05 M€.
    assert.equal(caConsolide(analyse.sans.entreprise), 1_050_000);
  });
});

describe("TEST Q — compatibilité des modèles existants", () => {
  // Lignes telles qu'enregistrées par 20261124 (colonnes nouvelles absentes).
  const ID = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
  const ancien = {
    modele: { id: ID(1), kind: "project", name: "Ancien", active: true, status: "planned", position: 0, bfr_source_line_id: ID(2), bfr_rate: 10, bfr_initial: 0 },
    lignes: [
      { id: ID(2), model_id: ID(1), direction: "in", label: "CA", mode: "annual", start_date: "2027-01-10", end_date: null, annual_amounts: { "2027": 1_200_000, "2028": 1_500_000 }, weights: null, amount: null, source_line_id: null, rate: null, position: 0 },
      { id: ID(3), model_id: ID(1), direction: "out", label: "Coûts", mode: "calculated", start_date: null, end_date: null, annual_amounts: null, weights: null, amount: null, source_line_id: ID(2), rate: 35, position: 1 },
    ],
  };

  test("ancienne source unique et ancien BFR lus comme une sélection d'une ligne", () => {
    const m = versModele(ancien.modele, ancien.lignes, [])!;
    assert.deepEqual(m.lignes[1].sources, { type: "lignes", ids: [ID(2)], perimetre: "modele", inclureScenarios: false });
    assert.deepEqual(m.bfr?.sources, { type: "lignes", ids: [ID(2)], perimetre: "modele", inclureScenarios: false });
    assert.equal(m.lignes[0].nature, null); // non convertie
  });

  test("mêmes résultats qu'avant : 35 k€/mois de coûts, BFR 120 k€ puis 150 k€", () => {
    const m = versModele(ancien.modele, ancien.lignes, [])!;
    const flux = fluxDuModele(m, parseDateISO("2028-12-31"));
    assert.ok(flux.filter((f) => f.origineId === ID(3) && f.date.startsWith("2027")).every((f) => f.montant === -35_000));
    assert.equal(niveauBfr(m, "2027-12-31"), 120_000);
    assert.equal(niveauBfr(m, "2028-12-31"), 150_000);
    assert.equal(niveauBfr(m, "2027-06-30"), 60_000);
  });

  test("ré-enregistrement : document valide, aller-retour sans perte", () => {
    const m = versModele(ancien.modele, ancien.lignes, [])!;
    const v = validerModele(m);
    assert.equal(v.ok, true);
    if (!v.ok) return;
    const doc = versDocument(v.valeur) as Record<string, unknown>;
    const relu = versModele(doc, (doc.lines as Record<string, unknown>[]).map((l) => ({ ...l, model_id: ID(1) })), [])!;
    assert.deepEqual(fluxDuModele(relu, parseDateISO("2028-12-31")), fluxDuModele(m, parseDateISO("2028-12-31")));
  });

  test("Activité actuelle : ligne encore utilisée par un scénario → enregistrement refusé", () => {
    const { ca, activite } = entreprise();
    const { scenario } = hausse(10, lignesActivite(ca.id));
    assert.match(referencesActiviteRompues({ ...activite, lignes: activite.lignes.filter((l) => l.id !== ca.id) }, [scenario]) ?? "", /sert de base au scénario/);
    assert.equal(referencesActiviteRompues(activite, [scenario]), null);
  });
});

describe("TEST R — coordination tactique : aucun double compte", () => {
  // Décision d'Enis (2026-12-07) : un scénario Planifié n'est pas dans Futur — ni son CA, ni les
  // charges et le BFR qu'il induit sur l'Activité actuelle. Ses effets induits comptent donc dès le
  // départ. Un scénario En exécution est déjà dans Futur : avant J+180, Futur fait foi pour tout.
  const somme = (flux: { montant: number }[]) => arrondi(flux.reduce((a, f) => a + f.montant, 0));

  test("cockpit 180 jours, scénario planifié : la hausse ET ses effets induits sur l'Activité actuelle", () => {
    const { activite, couts } = entreprise();
    const { delta, scenario } = hausse(10);
    const flux = fluxScenariosCockpit([activite, scenario], DEPART, 180);
    // 10 % du CA de référence, janvier → juin : 50 000 € exactement (arrondi sur le cumul).
    assert.equal(somme(flux.filter((f) => f.origineId === delta.id)), 50_000);
    // Charges induites : 35 % de la hausse, soit 17 500 € sur janvier → juin.
    assert.equal(somme(flux.filter((f) => f.origineId === couts.id)), -17_500);
    // BFR induit : 12 % de la hausse annuelle (12 000 €), consommé au rythme du CA : 6 000 € à fin juin.
    assert.equal(somme(flux.filter((f) => f.nature === "bfr")), -6_000);
    // Rien d'autre de l'Activité actuelle : son niveau de référence reste dans Futur.
    assert.ok(flux.every((f) => f.modeleId === scenario.id || f.origineId === couts.id || f.nature === "bfr"));
  });

  test("cockpit 180 jours, scénario en exécution : rien (Futur fait foi)", () => {
    const { activite } = entreprise();
    const { scenario } = hausse(10, caTotalActivite, { statut: "en_execution" });
    assert.equal(fluxScenariosCockpit([activite, scenario], DEPART, 180).length, 0);
  });

  test("planifié et en exécution ensemble : seuls les effets induits du planifié avant J+180", () => {
    const { activite, couts } = entreprise();
    const planifie = hausse(10);
    const enCours = hausse(20, caTotalActivite, { statut: "en_execution" });
    const flux = fluxScenariosCockpit([activite, planifie.scenario, enCours.scenario], DEPART, 180);
    assert.equal(somme(flux.filter((f) => f.origineId === planifie.delta.id)), 50_000);
    assert.equal(somme(flux.filter((f) => f.origineId === enCours.delta.id)), 0);
    assert.equal(somme(flux.filter((f) => f.origineId === couts.id)), -17_500);
  });

  test("fiche d'un scénario planifié démarrant avant J+180 : CA et effets induits sur la même période", () => {
    const { activite } = entreprise();
    const { scenario } = hausse(10);
    const analyse = analyserScenario({ soldeInitial: 0, dateDepart: DEPART, horizonMois: 12, fluxTactiques: [], modeles: [activite, scenario] }, scenario.id);
    const r = analyse.impactEconomique.rubriques;
    assert.equal(r.caAdditionnel["2027"], 100_000);
    assert.equal(r.chargesExistantes["2027"], -35_000);
    assert.equal(r.bfr["2027"], -12_000);
    assert.equal(analyse.impactEconomique.totaux["2027"], 53_000);
  });

  test("au-delà de J+180 : effets indirects comptés (Activité actuelle en modèle)", () => {
    const { activite } = entreprise();
    const { scenario } = hausse(10);
    const p = projectionStrategique({ soldeInitial: 0, dateDepart: DEPART, horizonMois: 12, fluxTactiques: [], modeles: [activite, scenario] });
    const juillet = p.mois.find((m) => m.cle === "2027-07")!;
    // Juillet : CA 83 333,33 + hausse 8 333,33 − coûts 35 % × 91 666,67 − BFR (12 % × 1,1 M€ − niveau de juin) / 6 mois restants.
    assert.ok(juillet.modeles < 83_333.33 + 8_333.33 - 32_083.33);
  });

  test("projection : avant J+180, l'Activité actuelle ne compte que pour les effets induits du planifié", () => {
    const { activite } = entreprise();
    const sans = projectionStrategique({ soldeInitial: 0, dateDepart: DEPART, horizonMois: 6, fluxTactiques: [], modeles: [activite] });
    assert.ok(sans.mois.every((m) => m.modeles === 0));
    const { scenario } = hausse(10);
    const avec = projectionStrategique({ soldeInitial: 0, dateDepart: DEPART, horizonMois: 6, fluxTactiques: [], modeles: [activite, scenario] });
    // 50 000 − 17 500 − 6 000 sur janvier → juin.
    assert.equal(arrondi(avec.mois.reduce((a, m) => a + m.modeles, 0)), 26_500);
  });
});
