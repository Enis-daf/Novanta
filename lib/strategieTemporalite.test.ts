import { test, describe } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { calculerEntreprise, projectionStrategique } from "./strategieConsolidation";
import { masquerAvant, moisEffet, niveauBfrResultat, sommeAnnee, type LigneStrategique, type ModeleStrategique, type SelectionSources } from "./strategieMoteur";
import { pnlLongTerme } from "./strategiePnl";
import { validerModele, versDocument, versModele } from "./strategieApi";
import { controlesAudit, donneesAudit, genererExportLongTerme } from "./strategieExport";
import { alerteIntention, conversionEnModification } from "./strategieIntention";

// Long terme — (1) cas réel « Victoire du RN en 2027 » : propagation des modifications de CA vers les
// COGS (suite A–O) ; (2) temporalité des scénarios : date de prise d'effet (suite A–R).
//
// Cause du cas réel (2026-12-15, modèle relu en lecture seule) : la ligne « Baisse du CA France »
// (−10 % du CA supply France) est enregistrée en « Nouvelle source de CA » (target {"kind":"none"}).
// Le moteur la compte dans le CA total mais ne modifie pas le CA supply France : les COGS France,
// calculés sur cette ligne, ne bougent pas. Pas de défaut du moteur — un paramétrage contraire à
// l'intention. Correctif (arbitrage d'Enis, option A) : explication dès la création, garde-fou
// contextuel et conversion explicite (lib/strategieIntention.ts) ; moteur inchangé pour ce cas.

const FIN = "2031-12-31";
let compteur = 0;
const uid = () => `00000000-0000-4000-c000-${String(++compteur).padStart(12, "0")}`;

function ligne(direction: "entree" | "sortie", extra: Partial<LigneStrategique> = {}): LigneStrategique {
  return {
    id: uid(),
    direction,
    libelle: "Ligne",
    mode: "annuel",
    nature: direction === "entree" ? "ca" : null,
    dateDebut: "2026-01-01",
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
/** « Modifier un CA existant » en %. */
const modifCa = (cibles: LigneStrategique[], taux: number, extra: Partial<LigneStrategique> = {}) =>
  calculee("entree", dansBase(cibles.map((l) => l.id)), taux, { libelle: `CA ${taux} %`, cible: { type: "lignes", ids: cibles.map((l) => l.id), profil: "cible" }, ...extra });

type Entreprise = ReturnType<typeof calculerEntreprise>;
const conso = (e: Entreprise, l: LigneStrategique, annee = 2027) => sommeAnnee(e.activite!.consolidees.get(l.id)!, annee);
const mois = (e: Entreprise, l: LigneStrategique, cle: string) => e.activite!.consolidees.get(l.id)!.points.filter((p) => p.date.startsWith(cle)).reduce((a, p) => a + p.montant, 0);
const pnl = (e: Entreprise, cle: string, annee = 2027) => pnlLongTerme(e, [annee]).lignes.find((l) => l.cle === cle)!.valeurs[annee];
const MOIS_2027 = Array.from({ length: 12 }, (_, i) => `2027-${String(i + 1).padStart(2, "0")}`);

// ------------------------------------------------------------------------------------------------
// Modèle réel (paramètres relus le 2026-12-15, identifiants remplacés)
// ------------------------------------------------------------------------------------------------

const SAISON = [9, 2, 6, 5, 6, 9, 11, 1, 18, 6, 13, 14];

function modeleReel() {
  const caFr = ligne("entree", { libelle: "CA supply France", ponderations: SAISON, montantsAnnuels: { 2026: 2_400_000, 2027: 2_520_000, 2028: 2_394_000, 2029: 2_274_300, 2030: 2_160_585, 2031: 2_052_555.75 } });
  const recFr = calculee("entree", dansModele([caFr.id], true), 30, { libelle: "CA récurrent France", decalage: "recurrent", repartition: null, montantInitial: 500_000, dateDebut: "2026-01-01", ponderations: [0, 40, 0, 0, 0, 0, 30, 30, 0, 0, 0, 0] });
  const cogsFr = calculee("sortie", dansModele([caFr.id], true), 50, { libelle: "COGS France", repartition: null, etage: "gross_margin" });
  const omFr = calculee("sortie", dansModele([recFr.id], false), 4, { libelle: "COGS O&M France", repartition: null, etage: "gross_margin" });
  const cos = calculee("sortie", dansModele([caFr.id], false), 5, { libelle: "Cost of sales total", repartition: null, etage: "contribution_margin" });
  const heberg = calculee("sortie", { type: "ca_total", ids: [], perimetre: "modele", inclureScenarios: false }, 1, { libelle: "Hébergement & déplacements", decalage: "annee_suivante", dateDebut: "2026-01-01", etage: "contribution_margin" });
  const salaires = ligne("sortie", { libelle: "Salaires", montantsAnnuels: { 2026: 600_000, 2027: 720_000, 2028: 864_000, 2029: 1_036_800 }, etage: "ebitda" });
  const patronales = calculee("sortie", dansModele([salaires.id], true), 75, { libelle: "Charges patronales", decalage: "annee_suivante", repartition: "lissee", dateDebut: "2026-01-01", etage: "ebitda" });
  const bureau = calculee("sortie", dansModele([patronales.id], true), 2, { libelle: "Matériel de bureau", etage: "ebitda" });
  const serveurs = calculee("sortie", dansModele([recFr.id], true), 8.5, { libelle: "Microsoft serveurs", repartition: "lissee", etage: "ebitda" });
  const tva = calculee("entree", dansModele([cogsFr.id, omFr.id], true), 20, { libelle: "TVA - encaissements", nature: "autre" });
  const activite = modele("activite", [caFr, recFr, cogsFr, omFr, cos, heberg, salaires, patronales, bureau, serveurs, tva], {
    bfr: { sources: dansModele([caFr.id], true), taux: 20, initial: 375_000 },
  });
  // Ligne telle qu'enregistrée : calculée −10 % du CA supply France (Situation de base), « Nouvelle source ».
  const baisse = calculee("entree", dansBase([caFr.id]), -10, { libelle: "Baisse du CA France", cible: "aucune" });
  const rn = modele("scenario", [baisse], { nom: "Victoire du RN en 2027" });
  return { caFr, recFr, cogsFr, omFr, cos, heberg, salaires, patronales, bureau, serveurs, tva, activite, baisse, rn };
}

/** Conversion explicite (bouton « Convertir en Modifier un CA existant »). */
function convertir(m: ModeleStrategique, activite: ModeleStrategique, ligneId: string): ModeleStrategique {
  const l = m.lignes.find((x) => x.id === ligneId)!;
  const c = conversionEnModification(l, activite);
  assert.ok(c.ok);
  return { ...m, lignes: m.lignes.map((x) => (x.id === ligneId ? c.ligne : x)) };
}

describe("Cas réel « Victoire du RN en 2027 » — propagation (A à O)", () => {
  test("A. reproduction : tel qu'enregistré, CA total −252 000 mais CA supply France et COGS France inchangés ; après conversion, COGS −126 000", () => {
    const r = modeleReel();
    const sans = calculerEntreprise([r.activite], FIN);
    const tel = calculerEntreprise([r.activite, r.rn], FIN);
    // Bug constaté : les COGS ne suivent pas.
    assert.equal(conso(tel, r.caFr), 2_520_000);
    assert.equal(conso(tel, r.cogsFr), conso(sans, r.cogsFr));
    assert.equal(pnl(tel, "ca") - pnl(sans, "ca"), -252_000);
    // Cause : la ligne n'a pas de cible (nouvelle source) — le garde-fou la signale.
    const alerte = alerteIntention(r.baisse, r.activite)!;
    assert.ok(alerte);
    assert.deepEqual(alerte.visees.map((l) => l.id), [r.caFr.id]);
    assert.deepEqual(new Set(alerte.suivent.map((l) => l.libelle)), new Set(["CA récurrent France", "COGS France"]));
    assert.deepEqual(alerte.nonSuivies.map((l) => l.libelle), ["Cost of sales total"]);
    assert.equal(alerte.bfrSuit, true);
    assert.deepEqual(alerte.surCaTotal.map((l) => l.libelle), ["Hébergement & déplacements"]);
    // Après conversion explicite : COGS = 50 % du CA consolidé, taux inchangé.
    const e = calculerEntreprise([r.activite, convertir(r.rn, r.activite, r.baisse.id)], FIN);
    assert.equal(conso(e, r.caFr), 2_268_000);
    assert.equal(conso(e, r.cogsFr), 1_134_000);
    assert.equal(conso(e, r.cogsFr) - conso(sans, r.cogsFr), -126_000);
    // CA total : −252 000 (CA France) − 72 000 (CA récurrent France, qui suit) — la baisse n'est plus
    // comptée « hors ligne » en plus de la ligne modifiée.
    assert.equal(pnl(e, "ca") - pnl(sans, "ca"), -252_000 - 72_000);
  });

  test("B. hausse de CA (+5 % en modification) : COGS +5 %", () => {
    const r = modeleReel();
    const e = calculerEntreprise([r.activite, modele("scenario", [modifCa([r.caFr], 5)])], FIN);
    assert.equal(conso(e, r.caFr), 2_646_000);
    assert.equal(conso(e, r.cogsFr), 1_323_000);
  });

  test("C. suivi désactivé respecté : Cost of sales total et COGS O&M inchangés", () => {
    const r = modeleReel();
    const sans = calculerEntreprise([r.activite], FIN);
    const e = calculerEntreprise([r.activite, convertir(r.rn, r.activite, r.baisse.id)], FIN);
    for (const annee of [2027, 2028, 2029]) {
      assert.equal(conso(e, r.cos, annee), conso(sans, r.cos, annee));
      assert.equal(conso(e, r.omFr, annee), conso(sans, r.omFr, annee));
    }
  });

  test("D. multi-CA : une baisse du CA France ne touche pas une dépense calculée sur le seul CA Espagne", () => {
    const r = modeleReel();
    const caEs = ligne("entree", { libelle: "CA supply Espagne", montantsAnnuels: { 2027: 100_000 } });
    const cogsEs = calculee("sortie", dansModele([caEs.id], true), 50, { libelle: "COGS Espagne", etage: "gross_margin" });
    const mixte = calculee("sortie", dansModele([r.caFr.id, caEs.id], true), 10, { libelle: "Commissions FR + ES", etage: "contribution_margin" });
    const activite = { ...r.activite, lignes: [...r.activite.lignes, caEs, cogsEs, mixte] };
    const e = calculerEntreprise([activite, modele("scenario", [modifCa([r.caFr], -10)])], FIN);
    assert.equal(conso(e, cogsEs), 50_000);
    assert.equal(conso(e, mixte), 10_000 + 226_800);
  });

  test("E. CA total : une modification du CA total suit chaque CA, sans double compte du CA récurrent", () => {
    const r = modeleReel();
    const total = calculee("entree", { type: "ca_total", ids: [], perimetre: "activite", inclureScenarios: false }, -10, { cible: { type: "ca_total", ids: [], profil: "cible" } });
    const sans = calculerEntreprise([r.activite], FIN);
    const e = calculerEntreprise([r.activite, modele("scenario", [total])], FIN);
    assert.equal(conso(e, r.caFr), 2_268_000);
    assert.equal(conso(e, r.cogsFr), 1_134_000);
    // Le CA récurrent suit le CA France (propagation), il ne reçoit pas −10 % en direct en plus.
    assert.equal(conso(e, r.recFr, 2027) - conso(sans, r.recFr, 2027), -72_000);
  });

  test("F. dépendance indirecte : CA récurrent (suivi) → Microsoft serveurs (suivi) bougent ; COGS O&M (non suivi) non", () => {
    const r = modeleReel();
    const sans = calculerEntreprise([r.activite], FIN);
    const e = calculerEntreprise([r.activite, convertir(r.rn, r.activite, r.baisse.id)], FIN);
    assert.ok(conso(e, r.recFr, 2028) < conso(sans, r.recFr, 2028));
    assert.ok(conso(e, r.serveurs, 2028) < conso(sans, r.serveurs, 2028));
    assert.equal(conso(e, r.omFr, 2028), conso(sans, r.omFr, 2028));
  });

  test("G. récurrent cumulé : −30 % de la baisse de l'année précédente, cumulé d'année en année", () => {
    const r = modeleReel();
    const sans = calculerEntreprise([r.activite], FIN);
    const e = calculerEntreprise([r.activite, convertir(r.rn, r.activite, r.baisse.id)], FIN);
    // Sans date : effet dès 2026 (début de la période) → 2027 : −72 000 ; 2028 : −72 000 − 75 600.
    assert.equal(conso(e, r.recFr, 2027) - conso(sans, r.recFr, 2027), -72_000);
    assert.equal(conso(e, r.recFr, 2028) - conso(sans, r.recFr, 2028), -147_600);
  });

  test("H. dépense → dépense (hausse RH) : même garde-fou ; après conversion, charges patronales et matériel suivent", () => {
    const r = modeleReel();
    const hausse = calculee("sortie", dansBase([r.salaires.id]), 10, { libelle: "Hausse RH", cible: "aucune", etage: "ebitda" });
    const s = modele("scenario", [hausse]);
    const alerte = alerteIntention(hausse, r.activite)!;
    assert.ok(alerte?.depense);
    assert.deepEqual(alerte.suivent.map((l) => l.libelle), ["Charges patronales"]);
    const sans = calculerEntreprise([r.activite], FIN);
    const tel = calculerEntreprise([r.activite, s], FIN);
    assert.equal(conso(tel, r.patronales, 2028), conso(sans, r.patronales, 2028), "nouvelle dépense : charges patronales inchangées");
    const e = calculerEntreprise([r.activite, convertir(s, r.activite, hausse.id)], FIN);
    assert.equal(conso(e, r.salaires), 792_000);
    assert.equal(conso(e, r.patronales, 2028) - conso(sans, r.patronales, 2028), 54_000);
    assert.equal(conso(e, r.bureau, 2028) - conso(sans, r.bureau, 2028), 1_080);
  });

  test("I. inter-scénarios : une ligne d'un autre scénario calculée sur la baisse convertie la suit", () => {
    const r = modeleReel();
    const rn = convertir(r.rn, r.activite, r.baisse.id);
    const indemnite = calculee("sortie", dansModele([r.baisse.id], true), 10, { libelle: "Provision", etage: "ebitda" });
    const autre = modele("scenario", [indemnite]);
    const e = calculerEntreprise([r.activite, rn, autre], FIN);
    assert.equal(sommeAnnee(e.scenarios.get(autre.id)!.propres.get(indemnite.id)!, 2027), -25_200);
    const sansRn = calculerEntreprise([r.activite, { ...rn, actif: false }, autre], FIN);
    assert.equal(sommeAnnee(sansRn.scenarios.get(autre.id)!.propres.get(indemnite.id)!, 2027), 0);
  });

  test("J / L. plusieurs scénarios sur le même CA : effets additionnés, indépendants de l'ordre", () => {
    const r = modeleReel();
    const a = modele("scenario", [modifCa([r.caFr], -10)]);
    const b = modele("scenario", [modifCa([r.caFr], 5)]);
    const ab = calculerEntreprise([r.activite, a, b], FIN);
    const ba = calculerEntreprise([r.activite, b, a], FIN);
    assert.equal(conso(ab, r.caFr), 2_394_000);
    assert.equal(conso(ab, r.cogsFr), 1_197_000);
    for (const annee of [2027, 2028, 2029]) for (const l of r.activite.lignes) assert.equal(conso(ab, l, annee), conso(ba, l, annee));
  });

  test("K. activation : scénario converti mais inactif → aucun effet", () => {
    const r = modeleReel();
    const sans = calculerEntreprise([r.activite], FIN);
    const e = calculerEntreprise([r.activite, { ...convertir(r.rn, r.activite, r.baisse.id), actif: false }], FIN);
    for (const l of r.activite.lignes) assert.equal(conso(e, l), conso(sans, l));
  });

  test("M. Situation de base préservée : séries de référence identiques avec ou sans scénario", () => {
    const r = modeleReel();
    const sans = calculerEntreprise([r.activite], FIN);
    const e = calculerEntreprise([r.activite, convertir(r.rn, r.activite, r.baisse.id)], FIN);
    for (const l of r.activite.lignes) assert.deepEqual(e.activiteReference!.propres.get(l.id), sans.activiteReference!.propres.get(l.id));
  });

  test("N. pas de double comptage : après conversion, plus de CA « hors ligne » ; CA total = CA consolidés", () => {
    const r = modeleReel();
    const e = calculerEntreprise([r.activite, convertir(r.rn, r.activite, r.baisse.id)], FIN);
    assert.equal(sommeAnnee(e.scenarios.get(r.rn.id)!.horsLigne, 2027), 0);
    const caLignes = [r.caFr, r.recFr].reduce((a, l) => a + conso(e, l), 0);
    assert.equal(pnl(e, "ca"), caLignes);
  });

  test("O. aucune circularité : le scénario converti est accepté à l'enregistrement, sans anomalie", () => {
    const r = modeleReel();
    const rn = convertir(r.rn, r.activite, r.baisse.id);
    const v = validerModele(rn, r.activite, [r.activite, rn]);
    assert.ok(v.ok, v.ok ? "" : v.erreur);
    assert.deepEqual(calculerEntreprise([r.activite, rn], FIN).anomalies, []);
  });
});

describe("Garde-fou et conversion (lib/strategieIntention.ts)", () => {
  test("conversion : même identifiant, libellé, coefficient, base, date de prise d'effet ; aucun doublon", () => {
    const r = modeleReel();
    const datee = { ...r.baisse, dateEffet: "2027-09-01" };
    const c = conversionEnModification(datee, r.activite);
    assert.ok(c.ok);
    assert.equal(c.ligne.id, datee.id);
    assert.equal(c.ligne.libelle, "Baisse du CA France");
    assert.equal(c.ligne.taux, -10);
    assert.equal(c.ligne.dateEffet, "2027-09-01");
    assert.equal(c.ligne.repartition, "variable");
    assert.deepEqual(c.ligne.cible, { type: "lignes", ids: [r.caFr.id], profil: "cible" });
    assert.deepEqual(c.abandonnes, []);
    assert.equal(convertir(r.rn, r.activite, r.baisse.id).lignes.length, 1);
  });

  test("paramètres incompatibles listés avant conversion (lissée, récurrent, base « Scénario actuel », base non CA)", () => {
    const r = modeleReel();
    const l = calculee("entree", { type: "lignes", ids: [r.caFr.id, r.salaires.id], perimetre: "activite", inclureScenarios: false }, -10, { cible: "aucune", decalage: "recurrent", repartition: "lissee", montantInitial: 1000, dateDebut: "2027-01-01" });
    const c = conversionEnModification(l, r.activite);
    assert.ok(c.ok);
    assert.equal(c.abandonnes.length, 4);
    assert.ok(c.abandonnes.some((a) => a.includes("Salaires")));
    assert.deepEqual(c.ligne.cible, { type: "lignes", ids: [r.caFr.id], profil: "cible" });
  });

  test("pas d'alerte : hausse de CA en nouvelle source, ligne déjà en modification, dépense sans dépendance suivie", () => {
    const r = modeleReel();
    assert.equal(alerteIntention({ ...r.baisse, taux: 10 }, r.activite), null);
    assert.equal(alerteIntention(modifCa([r.caFr], -10), r.activite), null);
    assert.equal(alerteIntention(calculee("sortie", dansBase([r.bureau.id]), 10, { cible: "aucune" }), r.activite), null);
  });

  test("rien n'est modifié sans action : l'alerte ne change ni la ligne ni le résultat", () => {
    const r = modeleReel();
    const avant = JSON.stringify(r.rn);
    alerteIntention(r.baisse, r.activite);
    conversionEnModification(r.baisse, r.activite);
    assert.equal(JSON.stringify(r.rn), avant);
  });
});

// ------------------------------------------------------------------------------------------------
// Temporalité
// ------------------------------------------------------------------------------------------------

/** CA France 2,4 M€ uniformes par an, COGS 50 %, CA récurrent 30 % cumulé (suivi), BFR 20 % du CA France. */
function baseTemporalite(ponderations: number[] | null = null) {
  const caFr = ligne("entree", { libelle: "CA France", ponderations, montantsAnnuels: { 2026: 2_400_000, 2027: 2_400_000, 2028: 2_400_000, 2029: 2_400_000, 2030: 2_400_000, 2031: 2_400_000 } });
  const cogs = calculee("sortie", dansModele([caFr.id], true), 50, { libelle: "COGS", etage: "gross_margin" });
  const recurrent = calculee("entree", dansModele([caFr.id], true), 30, { libelle: "CA récurrent", decalage: "recurrent", repartition: "lissee", montantInitial: 0, dateDebut: "2027-01-01" });
  const activite = modele("activite", [caFr, cogs, recurrent], { bfr: { sources: dansModele([caFr.id], true), taux: 20, initial: null } });
  return { caFr, cogs, recurrent, activite };
}
const datee = (cibles: LigneStrategique[], taux: number, dateEffet: string | null, extra: Partial<ModeleStrategique> = {}) =>
  modele("scenario", [modifCa(cibles, taux)], { dateEffet, ...extra });

describe("Temporalité des scénarios (A à R)", () => {
  test("A. prise d'effet au 01/01/2028 : 2027 inchangé, 2028 −240 000", () => {
    const t = baseTemporalite();
    const e = calculerEntreprise([t.activite, datee([t.caFr], -10, "2028-01-01")], FIN);
    assert.equal(conso(e, t.caFr, 2027), 2_400_000);
    assert.equal(conso(e, t.caFr, 2028), 2_160_000);
  });

  test("B. prise d'effet au 01/09/2027 : −20 000 par mois de septembre à décembre, 2027 = 2 320 000, 2028 −240 000", () => {
    const t = baseTemporalite();
    const e = calculerEntreprise([t.activite, datee([t.caFr], -10, "2027-09-01")], FIN);
    for (const c of MOIS_2027) assert.equal(mois(e, t.caFr, c), c >= "2027-09" ? 180_000 : 200_000, c);
    assert.equal(conso(e, t.caFr, 2027), 2_320_000);
    assert.equal(conso(e, t.caFr, 2028), 2_160_000);
  });

  test("C. CA saisonnier : l'effet porte sur les montants mensuels réellement projetés (pas un prorata 4/12)", () => {
    const t = baseTemporalite(SAISON);
    const e = calculerEntreprise([t.activite, datee([t.caFr], -10, "2027-09-01")], FIN);
    // Septembre à décembre = 18 + 6 + 13 + 14 = 51 % de l'année → −122 400 (un prorata 4/12 donnerait −80 000).
    assert.equal(conso(e, t.caFr, 2027), 2_400_000 - 122_400);
    assert.equal(mois(e, t.caFr, "2027-09"), 432_000 * 0.9);
  });

  test("D. aucun impact avant la date : CA, COGS, récurrent, P&L et trésorerie identiques de janvier à août", () => {
    const t = baseTemporalite();
    const sans = calculerEntreprise([t.activite], FIN);
    const e = calculerEntreprise([t.activite, datee([t.caFr], -10, "2027-09-01")], FIN);
    for (const c of MOIS_2027.filter((x) => x < "2027-09")) for (const l of t.activite.lignes) assert.equal(mois(e, l, c), mois(sans, l, c), `${l.libelle} ${c}`);
    const fluxAvant = (x: Entreprise) => x.activite!.flux.concat(...[...x.scenarios.values()].map((s) => s.flux)).filter((f) => f.date < "2027-09-01").reduce((a, f) => a + f.montant, 0);
    assert.equal(fluxAvant(e), fluxAvant(sans));
  });

  test("E. COGS : 2027 = 1 160 000, impact sur la marge brute −40 000, taux toujours 50 %", () => {
    const t = baseTemporalite();
    const sans = calculerEntreprise([t.activite], FIN);
    const e = calculerEntreprise([t.activite, datee([t.caFr], -10, "2027-09-01")], FIN);
    assert.equal(conso(e, t.cogs), 1_160_000);
    assert.equal(conso(e, t.cogs) / conso(e, t.caFr), 0.5);
    const marge = (x: Entreprise) => conso(x, t.caFr) - conso(x, t.cogs);
    assert.equal(marge(e) - marge(sans), -40_000);
  });

  test("F. récurrent cumulé à partir de l'année suivante : 2027 inchangé, 2028 −24 000, 2029 −96 000", () => {
    const t = baseTemporalite();
    const sans = calculerEntreprise([t.activite], FIN);
    const e = calculerEntreprise([t.activite, datee([t.caFr], -10, "2027-09-01")], FIN);
    assert.equal(conso(e, t.recurrent, 2027) - conso(sans, t.recurrent, 2027), 0);
    assert.equal(conso(e, t.recurrent, 2028) - conso(sans, t.recurrent, 2028), -24_000);
    assert.equal(conso(e, t.recurrent, 2029) - conso(sans, t.recurrent, 2029), -96_000);
  });

  test("G. BFR : cible 2027 480 000 → 464 000, sans aucun effet avant septembre", () => {
    const t = baseTemporalite();
    const sans = calculerEntreprise([t.activite], FIN);
    const e = calculerEntreprise([t.activite, datee([t.caFr], -10, "2027-09-01")], FIN);
    for (const c of ["2027-01-31", "2027-05-31", "2027-08-31"]) assert.equal(niveauBfrResultat(e.activite!, c), niveauBfrResultat(sans.activite!, c), c);
    assert.equal(niveauBfrResultat(sans.activite!, "2027-12-31"), 480_000);
    assert.equal(niveauBfrResultat(e.activite!, "2027-12-31"), 464_000);
    assert.equal(niveauBfrResultat(e.activite!, "2028-12-31"), 432_000);
    // Variation du stock (jamais injecté) : le BFR libère 16 000 € entre septembre et décembre.
    const liberes = e.activite!.flux.filter((f) => f.nature === "bfr" && f.date >= "2027-09-01" && f.date <= "2027-12-31").reduce((a, f) => a + f.montant, 0);
    const liberesSans = sans.activite!.flux.filter((f) => f.nature === "bfr" && f.date >= "2027-09-01" && f.date <= "2027-12-31").reduce((a, f) => a + f.montant, 0);
    assert.equal(Math.round(liberes - liberesSans), 16_000);
  });

  test("H. date globale : s'applique à toutes les lignes du scénario (CA et dépense nouvelle)", () => {
    const t = baseTemporalite();
    const frais = ligne("sortie", { libelle: "Frais", montantsAnnuels: { 2027: 120_000 }, dateDebut: "2027-01-01", etage: "ebitda" });
    const s = modele("scenario", [modifCa([t.caFr], -10), frais], { dateEffet: "2027-09-01" });
    const e = calculerEntreprise([t.activite, s], FIN);
    assert.equal(sommeAnnee(e.scenarios.get(s.id)!.propres.get(frais.id)!, 2027), 40_000);
    assert.equal(conso(e, t.caFr), 2_320_000);
  });

  test("I. date propre à une ligne : ne peut que retarder ; antérieure refusée ; égale = héritée", () => {
    const t = baseTemporalite();
    const tard = modifCa([t.caFr], -10, { dateEffet: "2027-11-01" });
    const s = modele("scenario", [tard], { dateEffet: "2027-09-01" });
    assert.equal(moisEffet(s, tard), "2027-11");
    assert.equal(conso(calculerEntreprise([t.activite, s], FIN), t.caFr), 2_360_000);
    const avant = validerModele({ ...s, lignes: [{ ...tard, dateEffet: "2027-06-01" }] }, t.activite, [t.activite]);
    assert.ok(!avant.ok && avant.erreur.includes("ne peut pas précéder"));
    const egale = validerModele({ ...s, lignes: [{ ...tard, dateEffet: "2027-09-01" }] }, t.activite, [t.activite]);
    assert.ok(egale.ok && egale.valeur.lignes[0].dateEffet === null);
    assert.ok(!validerModele({ ...s, dateEffet: "2027-09-15" }, t.activite, [t.activite]).ok, "1er du mois seulement");
  });

  test("J. nouvelle activité : sa date de lancement réelle est respectée (après la prise d'effet)", () => {
    const t = baseTemporalite();
    const lancement = ligne("entree", { libelle: "CA Espagne", montantsAnnuels: { 2028: 1_200_000 }, dateDebut: "2028-03-01", cible: "aucune" });
    const s = modele("scenario", [lancement], { dateEffet: "2027-09-01" });
    const e = calculerEntreprise([t.activite, s], FIN);
    const serie = e.scenarios.get(s.id)!.propres.get(lancement.id)!;
    assert.equal(serie.points[0].date.slice(0, 7), "2028-03");
    assert.equal(sommeAnnee(serie, 2028), 1_000_000);
  });

  test("K. actif avec une date future : aucun effet avant elle", () => {
    const t = baseTemporalite();
    const e = calculerEntreprise([t.activite, datee([t.caFr], -10, "2030-01-01")], FIN);
    for (const annee of [2027, 2028, 2029]) assert.equal(conso(e, t.caFr, annee), 2_400_000);
    assert.equal(conso(e, t.caFr, 2030), 2_160_000);
  });

  test("L. inactif avec une date passée : aucun effet (l'activation reste indépendante de la date)", () => {
    const t = baseTemporalite();
    const e = calculerEntreprise([t.activite, datee([t.caFr], -10, "2026-01-01", { actif: false })], FIN);
    for (const annee of [2026, 2027, 2028]) assert.equal(conso(e, t.caFr, annee), 2_400_000);
  });

  test("M / N. date modifiée puis enregistrée : persistée (aller-retour base) et recalculée", () => {
    const t = baseTemporalite();
    const s = datee([t.caFr], -10, "2027-09-01");
    s.lignes[0].dateEffet = "2027-11-01";
    const doc = versDocument(s);
    assert.equal(doc.effective_date, "2027-09-01");
    assert.equal((doc.lines as Record<string, unknown>[])[0].effective_date, "2027-11-01");
    const relu = versModele(doc, (doc.lines as Record<string, unknown>[]).map((l) => ({ ...l, model_id: s.id })), []);
    assert.equal(relu!.dateEffet, "2027-09-01");
    assert.equal(relu!.lignes[0].dateEffet, "2027-11-01");
    const deplacee = { ...relu!, dateEffet: "2028-01-01", lignes: relu!.lignes.map((l) => ({ ...l, dateEffet: null })) };
    assert.equal(conso(calculerEntreprise([t.activite, deplacee], FIN), t.caFr, 2027), 2_400_000);
    // Situation de base : jamais datée, même si une date lui est envoyée.
    assert.equal(versDocument({ ...t.activite, dateEffet: "2027-09-01" }).effective_date, null);
  });

  test("O. scénarios existants (sans date) : résultats strictement identiques à avant", () => {
    const r = modeleReel();
    const rn = convertir(r.rn, r.activite, r.baisse.id);
    const ancien = calculerEntreprise([r.activite, rn], FIN);
    const avecNull = calculerEntreprise([r.activite, { ...rn, dateEffet: null }], FIN);
    for (const l of r.activite.lignes) assert.deepEqual(avecNull.activite!.consolidees.get(l.id), ancien.activite!.consolidees.get(l.id));
    assert.deepEqual(avecNull.activite!.bfr!.variations, ancien.activite!.bfr!.variations);
    assert.equal(ancien.activite!.bfr!.paliers, undefined, "aucun palier : calcul du BFR inchangé");
    // Lecture d'une ligne sans colonne effective_date : pas de date (comportement inchangé).
    assert.equal(versModele({ id: rn.id, kind: "project", name: "RN", active: true }, [], [])!.dateEffet, undefined);
    assert.equal(masquerAvant(ancien.activite!.consolidees.get(r.caFr.id)!, null), ancien.activite!.consolidees.get(r.caFr.id));
  });

  test("Plusieurs scénarios datés : A −10 % dès septembre, B +5 % dès novembre → 200 k / 180 k / 190 k, ordre indifférent", () => {
    const t = baseTemporalite();
    const a = datee([t.caFr], -10, "2027-09-01");
    const b = datee([t.caFr], 5, "2027-11-01");
    const ab = calculerEntreprise([t.activite, a, b], FIN);
    const ba = calculerEntreprise([t.activite, b, a], FIN);
    assert.deepEqual(["2027-08", "2027-09", "2027-10", "2027-11", "2027-12"].map((c) => mois(ab, t.caFr, c)), [200_000, 180_000, 180_000, 190_000, 190_000]);
    for (const c of MOIS_2027) assert.equal(mois(ab, t.caFr, c), mois(ba, t.caFr, c));
    assert.equal(niveauBfrResultat(ab.activite!, "2027-12-31"), niveauBfrResultat(ba.activite!, "2027-12-31"));
    assert.equal(niveauBfrResultat(ab.activite!, "2027-12-31"), 0.2 * (2_400_000 - 80_000 + 20_000));
    for (const c of ["2027-03-31", "2027-08-31"]) assert.equal(niveauBfrResultat(ab.activite!, c), niveauBfrResultat(calculerEntreprise([t.activite], FIN).activite!, c));
  });

  test("P. P&L, graphiques et Excel : mêmes valeurs que le moteur, contrôles sans écart, dates exportées", async () => {
    const t = baseTemporalite();
    const s = datee([t.caFr], -10, "2027-09-01", { nom: "RN daté" });
    const params = { soldeInitial: 0, dateDepart: "2027-01-01", horizonMois: 36, fluxTactiques: [], modeles: [t.activite, s] };
    const audit = donneesAudit(params);
    assert.ok(controlesAudit(audit).every((c) => c.ecart === 0));
    assert.equal(audit.pnlAnnuel.lignes.find((l) => l.cle === "ca")!.valeurs[2027], pnl(calculerEntreprise([t.activite, s], audit.finHorizon), "ca"));
    const classeur = new ExcelJS.Workbook();
    await classeur.xlsx.load(await (await genererExportLongTerme(params)).arrayBuffer());
    const textes = (nom: string) => {
      const v: string[] = [];
      classeur.getWorksheet(nom)!.eachRow((r) => r.eachCell((c) => v.push(c.value instanceof Date ? c.value.toISOString().slice(0, 10) : String(c.value))));
      return v;
    };
    const hyp = textes("Hypothèses");
    assert.ok(hyp.includes("Date de prise d'effet") && hyp.includes("2027-09-01"));
    const scen = textes("Scénarios");
    assert.ok(scen.some((x) => x.includes("Prise d'effet : septembre 2027")));
    assert.ok(scen.some((x) => x.includes("CA modifiés — consolidés avec ce scénario")));
    assert.ok(scen.some((x) => x.includes("COGS — avec ce scénario")));
  });

  test("Q / R. frontière J+180 : Futur seul jusqu'au relais, date jamais déplacée ; moteur tactique inchangé", () => {
    const t = baseTemporalite();
    const s = datee([t.caFr], -10, "2027-09-01");
    const base = { soldeInitial: 100_000, dateDepart: "2027-06-01", horizonMois: 24, fluxTactiques: [{ date: "2027-07-15", montant: -5_000 }] };
    const sans = projectionStrategique({ ...base, modeles: [t.activite] });
    const avec = projectionStrategique({ ...base, modeles: [t.activite, s] });
    const m = (p: typeof sans, cle: string) => p.mois.find((x) => x.cle === cle)!;
    // Relais au 28/11/2027 : septembre à novembre restent à Futur (identiques), l'effet apparaît en décembre.
    for (const cle of ["2027-06", "2027-07", "2027-08", "2027-09", "2027-10"]) {
      assert.equal(m(avec, cle).modeles, m(sans, cle).modeles, cle);
      assert.equal(m(avec, cle).tactique, m(sans, cle).tactique, cle);
    }
    assert.ok(m(avec, "2027-12").modeles < m(sans, "2027-12").modeles);
    // L'effet de septembre à novembre existe dans le modèle (P&L) : il n'est pas reporté au relais.
    assert.equal(mois(avec.entreprise, t.caFr, "2027-09"), 180_000);
    assert.equal(mois(avec.entreprise, t.caFr, "2027-12"), 180_000);
  });
});
