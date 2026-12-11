import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { analyserScenario, calculerEntreprise, projectionStrategique } from "./strategieConsolidation";
import { cycleSociete, sommeAnnee, type CibleCa, type LigneStrategique, type ModeleStrategique, type SelectionSources } from "./strategieMoteur";
import { effetsSurActivite, pnlLongTerme } from "./strategiePnl";
import { validerModele, versDocument, versModele } from "./strategieApi";
import { controlesAudit, donneesAudit } from "./strategieExport";

// Long terme — généralisation des bases de calcul : une ligne de scénario peut se calculer sur
// n'importe quelle ligne de la Situation de base (dépenses comprises) et MODIFIER une dépense
// existante (± %, ± €), avec propagation à ses dépendances. Tests A à Q du brief.

const FIN = "2031-12-31";
let compteur = 0;
const uid = () => `00000000-0000-4000-b000-${String(++compteur).padStart(12, "0")}`;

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

const dansModele = (ids: string[], inclureScenarios = true): SelectionSources => ({ type: "lignes", ids, perimetre: "modele", inclureScenarios });
const dansBase = (ids: string[]): SelectionSources => ({ type: "lignes", ids, perimetre: "activite", inclureScenarios: false });
const calculee = (direction: "entree" | "sortie", sources: SelectionSources, taux: number, extra: Partial<LigneStrategique> = {}) =>
  ligne(direction, { mode: "calcule", dateDebut: null, montantsAnnuels: null, sources, taux, repartition: "variable", ...extra });

function modele(type: "activite" | "scenario", lignesModele: LigneStrategique[], extra: Partial<ModeleStrategique> = {}): ModeleStrategique {
  return { id: uid(), type, nom: type === "activite" ? "Activité actuelle" : "Scénario", actif: true, statut: "en_execution", lignes: lignesModele, emprunts: [], bfr: null, position: 0, ...extra };
}

/** « Modifier une dépense existante » en %. */
function modifDepPct(cibles: LigneStrategique[], taux: number): LigneStrategique {
  const ids = cibles.map((l) => l.id);
  return calculee("sortie", dansBase(ids), taux, { libelle: `Dépense ${taux > 0 ? "+" : ""}${taux} %`, cible: { type: "lignes", ids, profil: "cible" }, etage: cibles[0].etage });
}

/** « Modifier une dépense existante » en euros (répartition identique à la dépense par défaut). */
function modifDepEuros(cibles: LigneStrategique[], montants: Record<string, number>, profil: CibleCa["profil"] = "cible"): LigneStrategique {
  const ids = cibles.map((l) => l.id);
  return ligne("sortie", { libelle: "Dépense ± €", montantsAnnuels: montants, dateDebut: "2027-01-01", cible: { type: "lignes", ids, profil }, etage: cibles[0].etage });
}

type Entreprise = ReturnType<typeof calculerEntreprise>;
const conso = (e: Entreprise, l: LigneStrategique, annee = 2027) => sommeAnnee(e.activite!.consolidees.get(l.id)!, annee);
const propre = (e: Entreprise, l: LigneStrategique, annee = 2027) => sommeAnnee(e.activite!.propres.get(l.id)!, annee);
const pnl = (e: Entreprise, cle: string, annee = 2027) => pnlLongTerme(e, [annee]).lignes.find((l) => l.cle === cle)!;

// Frais RH saisonniers (double paie en décembre).
const SAISON_RH = [7.5, 7.5, 7.5, 7.5, 7.5, 7.5, 7.5, 7.5, 7.5, 7.5, 7.5, 17.5];

/** Situation de base : CA 1 M€, COGS 30 %, Frais RH 500 k€ (EBITDA), Matériel informatique = 2 % des Frais RH, Loyer 120 k€. */
function baseline() {
  const ca = ligne("entree", { libelle: "CA France", montantsAnnuels: { "2027": 1_000_000, "2028": 1_000_000 } });
  const cogs = calculee("sortie", dansModele([ca.id]), 30, { libelle: "COGS", etage: "gross_margin" });
  const rh = ligne("sortie", { libelle: "Frais RH", montantsAnnuels: { "2027": 500_000, "2028": 500_000 }, ponderations: SAISON_RH, etage: "ebitda" });
  const materiel = calculee("sortie", dansModele([rh.id]), 2, { libelle: "Matériel informatique", etage: "ebitda" });
  const loyer = ligne("sortie", { libelle: "Loyer", montantsAnnuels: { "2027": 120_000, "2028": 120_000 }, etage: "ebitda" });
  return { ca, cogs, rh, materiel, loyer, activite: modele("activite", [ca, cogs, rh, materiel, loyer]) };
}

describe("A / B. modifier une dépense de la Situation de base", () => {
  test("A. Frais RH +20 % : 600 k€ ; Matériel (2 % des RH) 10 000 → 12 000 ; EBITDA 70 k€ → −32 k€", () => {
    const { rh, materiel, activite } = baseline();
    const sans = calculerEntreprise([activite], FIN);
    assert.equal(pnl(sans, "ebitda_solde").valeurs[2027], 1_000_000 - 300_000 - 500_000 - 10_000 - 120_000);
    const e = calculerEntreprise([activite, modele("scenario", [modifDepPct([rh], 20)])], FIN);
    assert.equal(conso(e, rh), 600_000);
    assert.equal(propre(e, materiel), 12_000);
    assert.equal(pnl(e, "ebitda").valeurs[2027], -(600_000 + 12_000 + 120_000));
    assert.equal(pnl(e, "ebitda_solde").valeurs[2027], 1_000_000 - 300_000 - 600_000 - 12_000 - 120_000);
  });

  test("B. Frais RH −20 % : 400 k€ ; Matériel 8 000", () => {
    const { rh, materiel, activite } = baseline();
    const e = calculerEntreprise([activite, modele("scenario", [modifDepPct([rh], -20)])], FIN);
    assert.equal(conso(e, rh), 400_000);
    assert.equal(propre(e, materiel), 8_000);
  });

  test("A en euros : +100 k€ de Frais RH, répartis comme les Frais RH ; Matériel 12 000", () => {
    const { rh, materiel, activite } = baseline();
    const e = calculerEntreprise([activite, modele("scenario", [modifDepEuros([rh], { "2027": 100_000 })])], FIN);
    assert.equal(conso(e, rh), 600_000);
    assert.equal(propre(e, materiel), 12_000);
    const mois = e.activite!.consolidees.get(rh.id)!.points.filter((p) => p.date.startsWith("2027")).map((p) => p.montant);
    assert.equal(mois[11], 105_000); // décembre : 17,5 % de 600 k€
    assert.equal(mois[0], 45_000);
  });
});

describe("C. plusieurs dépenses de base", () => {
  test("modifier +10 % les Frais RH et le Loyer : 550 k€ et 132 k€, Matériel 11 000", () => {
    const { rh, loyer, materiel, activite } = baseline();
    const e = calculerEntreprise([activite, modele("scenario", [modifDepPct([rh, loyer], 10)])], FIN);
    assert.equal(conso(e, rh), 550_000);
    assert.equal(conso(e, loyer), 132_000);
    assert.equal(propre(e, materiel), 11_000);
  });

  test("nouvelle dépense = 5 % (Frais RH + Loyer) : 31 000 €, sources inchangées", () => {
    const { rh, loyer, activite } = baseline();
    const nouvelle = calculee("sortie", dansBase([rh.id, loyer.id]), 5, { libelle: "Formation", etage: "ebitda", cible: "aucune" });
    const s = modele("scenario", [nouvelle]);
    const e = calculerEntreprise([activite, s], FIN);
    assert.equal(sommeAnnee(e.scenarios.get(s.id)!.propres.get(nouvelle.id)!, 2027), 31_000);
    assert.equal(conso(e, rh), 500_000);
    assert.equal(conso(e, loyer), 120_000);
  });
});

describe("D / E. nouvelle dépense calculée et propagation", () => {
  test("D. nouvelle dépense = 2 % des Frais RH : 10 000 € sous le scénario, Frais RH inchangés", () => {
    const { rh, activite } = baseline();
    const nouvelle = calculee("sortie", dansBase([rh.id]), 2, { libelle: "Mutuelle", etage: "ebitda", cible: "aucune" });
    const s = modele("scenario", [nouvelle], { nom: "Mutuelle" });
    const e = calculerEntreprise([activite, s], FIN);
    assert.equal(conso(e, rh), 500_000);
    const detail = pnl(e, "ebitda").details!.find((d) => d.cle === `${s.id}:${nouvelle.id}`)!;
    assert.equal(detail.valeurs[2027], -10_000);
    assert.equal(detail.libelle, "Mutuelle — Mutuelle");
  });

  test("E. chaîne de dépendances : Assurance = 50 % du Matériel suit aussi (6 000 €)", () => {
    const { rh, materiel, activite } = baseline();
    const assurance = calculee("sortie", dansModele([materiel.id]), 50, { libelle: "Assurance", etage: "ebitda" });
    activite.lignes.push(assurance);
    const e = calculerEntreprise([activite, modele("scenario", [modifDepPct([rh], 20)])], FIN);
    assert.equal(propre(e, assurance), 6_000);
  });

  test("E. dépendance qui a décoché le suivi des scénarios : ne bouge pas, signalée", () => {
    const { rh, materiel, activite } = baseline();
    materiel.sources = dansModele([rh.id], false);
    const s = modele("scenario", [modifDepPct([rh], 20)]);
    const avec = calculerEntreprise([activite, s], FIN);
    assert.equal(propre(avec, materiel), 10_000);
    const effets = effetsSurActivite(avec, calculerEntreprise([activite], FIN), s.id, [2027]);
    assert.deepEqual(effets.nonRepercutes, ["Matériel informatique"]);
  });
});

describe("F / G / H. source calculée, croissance, saisonnalité", () => {
  test("F. Frais RH eux-mêmes calculés (50 % du CA) : +20 % → 600 k€ ; une baisse de CA d'un autre scénario se cumule", () => {
    const ca = ligne("entree", { libelle: "CA", montantsAnnuels: { "2027": 1_000_000 } });
    const rh = calculee("sortie", dansModele([ca.id]), 50, { libelle: "Frais RH", etage: "ebitda" });
    const materiel = calculee("sortie", dansModele([rh.id]), 2, { libelle: "Matériel", etage: "ebitda" });
    const activite = modele("activite", [ca, rh, materiel]);
    const e = calculerEntreprise([activite, modele("scenario", [modifDepPct([rh], 20)])], FIN);
    assert.equal(conso(e, rh), 600_000);
    assert.equal(propre(e, materiel), 12_000);
    // Le % s'applique à la RÉFÉRENCE (indépendant des autres scénarios) : CA −10 % → RH propres 450 k€ + 20 % de 500 k€.
    const baisse = calculee("entree", dansBase([ca.id]), -10, { libelle: "CA −10 %", cible: { type: "lignes", ids: [ca.id], profil: "cible" } });
    const deux = calculerEntreprise([activite, modele("scenario", [modifDepPct([rh], 20)]), modele("scenario", [baisse])], FIN);
    assert.equal(conso(deux, rh), 550_000);
  });

  test("G. croissance annuelle de la source : +20 % suit 500 k€ → 600 k€, puis 600 k€ → 720 k€", () => {
    const { rh, activite } = baseline();
    rh.montantsAnnuels = { "2027": 500_000, "2028": 600_000 };
    const e = calculerEntreprise([activite, modele("scenario", [modifDepPct([rh], 20)])], FIN);
    assert.equal(conso(e, rh, 2027), 600_000);
    assert.equal(conso(e, rh, 2028), 720_000);
  });

  test("H. même saisonnalité que la source : chaque mois = 1,1 × le mois de base", () => {
    const { rh, activite } = baseline();
    const sans = calculerEntreprise([activite], FIN).activite!.propres.get(rh.id)!.points.filter((p) => p.date.startsWith("2027"));
    const e = calculerEntreprise([activite, modele("scenario", [modifDepPct([rh], 10)])], FIN);
    const avec = e.activite!.consolidees.get(rh.id)!.points.filter((p) => p.date.startsWith("2027"));
    assert.deepEqual(avec.map((p) => p.date), sans.map((p) => p.date));
    avec.forEach((p, i) => assert.equal(p.montant, Math.round(sans[i].montant * 1.1 * 100) / 100));
  });

  test("H. nouvelle dépense lissée sur les Frais RH saisonniers : 12 × 833,33 €, total 10 000 €", () => {
    const { rh, activite } = baseline();
    const lissee = calculee("sortie", dansBase([rh.id]), 2, { libelle: "Lissée", etage: "ebitda", cible: "aucune", repartition: "lissee" });
    const s = modele("scenario", [lissee]);
    const serie = calculerEntreprise([activite, s], FIN).scenarios.get(s.id)!.propres.get(lissee.id)!;
    assert.equal(sommeAnnee(serie, 2027), 10_000);
    assert.equal(serie.points.filter((p) => p.date.startsWith("2027")).length, 12);
  });

  test("H. décalage : nouvelle dépense « à partir de l'année suivante » sur les Frais RH 2027", () => {
    const { rh, activite } = baseline();
    rh.montantsAnnuels = { "2027": 500_000 };
    const suivante = calculee("sortie", dansBase([rh.id]), 2, { libelle: "N+1", etage: "ebitda", cible: "aucune", decalage: "annee_suivante" });
    const s = modele("scenario", [suivante]);
    const serie = calculerEntreprise([activite, s], FIN).scenarios.get(s.id)!.propres.get(suivante.id)!;
    assert.equal(sommeAnnee(serie, 2027), 0);
    assert.equal(sommeAnnee(serie, 2028), 10_000);
  });
});

describe("I / J. activation, plusieurs scénarios", () => {
  test("I. scénario désactivé : Frais RH 500 k€, Matériel 10 000 ; réactivé : 600 k€ et 12 000", () => {
    const { rh, materiel, activite } = baseline();
    const s = modele("scenario", [modifDepPct([rh], 20)]);
    const off = calculerEntreprise([activite, { ...s, actif: false }], FIN);
    assert.equal(conso(off, rh), 500_000);
    assert.equal(propre(off, materiel), 10_000);
    const on = calculerEntreprise([activite, s], FIN);
    assert.equal(conso(on, rh), 600_000);
  });

  test("J. A +20 % et B −10 % sur la même dépense : 550 000 €, quel que soit l'ordre", () => {
    const { rh, materiel, activite } = baseline();
    const a = modele("scenario", [modifDepPct([rh], 20)]);
    const b = modele("scenario", [modifDepPct([rh], -10)]);
    const ab = calculerEntreprise([activite, a, b], FIN);
    const ba = calculerEntreprise([activite, b, a], FIN);
    assert.equal(conso(ab, rh), 550_000);
    assert.equal(conso(ba, rh), 550_000);
    assert.equal(propre(ab, materiel), 11_000);
    assert.equal(pnl(ab, "ebitda_solde").valeurs[2027], pnl(ba, "ebitda_solde").valeurs[2027]);
  });
});

describe("K. étage P&L", () => {
  test("une modification va dans l'étage de la dépense visée, sans ligne doublée sous le scénario", () => {
    const { rh, activite } = baseline();
    const modif = modifDepPct([rh], 20);
    const s = modele("scenario", [modif]);
    const e = calculerEntreprise([activite, s], FIN);
    const ebitda = pnl(e, "ebitda");
    assert.equal(ebitda.details!.find((d) => d.cle === `${activite.id}:${rh.id}`)!.valeurs[2027], -600_000);
    assert.equal(ebitda.details!.some((d) => d.cle.startsWith(`${s.id}:`)), false);
    assert.equal(pnlLongTerme(e, [2027]).aClasser, false);
  });

  test("API : l'étage est repris de la dépense modifiée, même si la saisie en envoie un autre", () => {
    const { rh, activite } = baseline();
    const s = modele("scenario", [{ ...modifDepPct([rh], 20), etage: "gross_margin" }], { nom: "Hausse RH", statut: "planifie" });
    const v = validerModele(s, activite, [activite, s]);
    assert.ok(v.ok, v.ok ? "" : v.erreur);
    if (v.ok) assert.equal(v.valeur.lignes[0].etage, "ebitda");
  });

  test("API : dépenses d'étages différents refusées ; CA visé par une sortie refusé ; CA total refusé", () => {
    const { ca, cogs, rh, activite } = baseline();
    const etages = modele("scenario", [modifDepPct([rh, cogs], 10)], { nom: "Mixte", statut: "planifie" });
    assert.match((validerModele(etages, activite, [activite, etages]) as { erreur: string }).erreur, /même étage/);
    const surCa = modele("scenario", [{ ...modifDepPct([rh], 10), cible: { type: "lignes", ids: [ca.id], profil: "cible" } as CibleCa, sources: dansBase([ca.id]) }], { nom: "Sur CA", statut: "planifie" });
    assert.match((validerModele(surCa, activite, [activite, surCa]) as { erreur: string }).erreur, /seules des dépenses/);
    const total = modele("scenario", [{ ...modifDepPct([rh], 10), cible: { type: "ca_total", ids: [], profil: "cible" } as CibleCa }], { nom: "Total", statut: "planifie" });
    assert.equal(validerModele(total, activite, [activite, total]).ok, false);
  });

  test("persistance : la cible d'une sortie s'écrit et se relit (target), « Nouvelle dépense » comprise", () => {
    const { rh } = baseline();
    const modif = modifDepEuros([rh], { "2027": 50_000 }, "propre");
    const nouvelle = calculee("sortie", dansBase([rh.id]), 2, { etage: "ebitda", cible: "aucune" });
    const s = modele("scenario", [modif, nouvelle], { nom: "Persistance" });
    const doc = versDocument(s);
    const lignesDoc = doc.lines as Record<string, unknown>[];
    assert.deepEqual(lignesDoc[0].target, { kind: "lines", ids: [rh.id], profile: "own" });
    assert.deepEqual(lignesDoc[1].target, { kind: "none" });
    const relu = versModele({ ...doc, kind: "project" }, lignesDoc.map((l) => ({ ...l, model_id: s.id })), [])!;
    assert.deepEqual(relu.lignes[0].cible, { type: "lignes", ids: [rh.id], profil: "propre" });
    assert.equal(relu.lignes[1].cible, "aucune");
  });
});

describe("L / M. analyse marginale et cohérence", () => {
  test("L. effets du scénario : Frais RH +100 k€ (modifiés), Matériel +2 k€ (induit)", () => {
    const { rh, materiel, activite } = baseline();
    const s = modele("scenario", [modifDepPct([rh], 20)]);
    const effets = effetsSurActivite(calculerEntreprise([activite, s], FIN), calculerEntreprise([activite], FIN), s.id, [2027]);
    const parId = new Map(effets.lignes.map((l) => [l.id, l]));
    assert.deepEqual({ ...parId.get(rh.id)!, valeurs: parId.get(rh.id)!.valeurs[2027] }, { id: rh.id, libelle: "Frais RH", nature: "charge", modifiee: true, valeurs: 100_000 });
    assert.equal(parId.get(materiel.id)!.valeurs[2027], 2_000);
    assert.equal(parId.get(materiel.id)!.modifiee, false);
  });

  test("M. trésorerie = P&L au-delà de J+180 (−102 k€ en 2028) ; BFR sur le CA inchangé ; export sans écart", () => {
    const { ca, rh, activite } = baseline();
    activite.bfr = { sources: { type: "lignes", ids: [ca.id], perimetre: "modele", inclureScenarios: true }, taux: 10, initial: null };
    const s = modele("scenario", [modifDepPct([rh], 20)]);
    const base = { soldeInitial: 0, dateDepart: "2027-01-01", horizonMois: 24, fluxTactiques: [] };
    const sans = projectionStrategique({ ...base, modeles: [activite] });
    const avec = projectionStrategique({ ...base, modeles: [activite, s] });
    const annee = (p: typeof sans) => p.mois.filter((m) => m.cle.startsWith("2028")).reduce((a, m) => a + m.modeles, 0);
    assert.equal(Math.round(annee(avec) - annee(sans)), -102_000);
    const ebitda = (p: typeof sans) => pnlLongTerme(p.entreprise, [2028]).lignes.find((l) => l.cle === "ebitda_solde")!.valeurs[2028];
    assert.equal(ebitda(avec) - ebitda(sans), -102_000);
    assert.equal(pnlLongTerme(avec.entreprise, [2028]).horsPnl.find((l) => l.cle === "bfr")?.valeurs[2028], pnlLongTerme(sans.entreprise, [2028]).horsPnl.find((l) => l.cle === "bfr")?.valeurs[2028]);
    const audit = donneesAudit({ ...base, modeles: [activite, s] });
    assert.ok(controlesAudit(audit).every((c) => c.ecart === 0));
    assert.equal(audit.pnlAnnuel.lignes.find((l) => l.cle === "ebitda_solde")!.valeurs[2028], ebitda(avec));
  });
});

describe("L. décomposition de l'impact trésorerie", () => {
  test("une hausse de dépense existante va dans « charges existantes », une nouvelle dépense dans « charges spécifiques »", () => {
    const { rh, activite } = baseline();
    const nouvelle = calculee("sortie", dansBase([rh.id]), 2, { etage: "ebitda", cible: "aucune" });
    const s = modele("scenario", [modifDepPct([rh], 20), nouvelle]);
    const a = analyserScenario({ soldeInitial: 0, dateDepart: "2027-01-01", horizonMois: 24, fluxTactiques: [], modeles: [activite, s] }, s.id);
    const r = a.impactEconomique.rubriques;
    // 2028 entier : RH +100 k€ et Matériel +2 k€ (induit) → existantes ; nouvelle dépense 10 k€ → spécifiques.
    assert.equal(Math.round(r.chargesExistantes["2028"]), -102_000);
    assert.equal(Math.round(r.chargesSpecifiques["2028"]), -10_000);
  });
});

describe("N / O. cycles et Situation de base intacte", () => {
  test("N. Matériel de base calculé sur une ligne de scénario qui modifie le Matériel : cycle détecté, jamais d'exception", () => {
    const { materiel, activite } = baseline();
    const modif = modifDepPct([materiel], 10);
    materiel.sources = dansModele([modif.id]);
    const s = modele("scenario", [modif]);
    assert.ok(cycleSociete([activite, s]));
    assert.doesNotThrow(() => calculerEntreprise([activite, s], FIN));
  });

  test("O. hypothèses de base jamais modifiées par le calcul", () => {
    const { rh, activite } = baseline();
    const s = modele("scenario", [modifDepPct([rh], 20), modifDepEuros([rh], { "2027": 10_000 })]);
    const avant = JSON.stringify(activite);
    calculerEntreprise([activite, s], FIN);
    projectionStrategique({ soldeInitial: 0, dateDepart: "2027-01-01", horizonMois: 24, fluxTactiques: [], modeles: [activite, s] });
    assert.equal(JSON.stringify(activite), avant);
  });
});

describe("P. non-régression des scénarios de CA", () => {
  test("modifier le CA −10 % : COGS 270 k€, Frais RH (non liés au CA) inchangés", () => {
    const { ca, cogs, rh, activite } = baseline();
    const baisse = calculee("entree", dansBase([ca.id]), -10, { cible: { type: "lignes", ids: [ca.id], profil: "cible" } });
    const e = calculerEntreprise([activite, modele("scenario", [baisse])], FIN);
    assert.equal(propre(e, cogs), 270_000);
    assert.equal(conso(e, rh), 500_000);
    assert.equal(pnl(e, "ca").valeurs[2027], 900_000);
  });
});
