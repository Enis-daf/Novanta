import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { analyserScenario, calculerEntreprise } from "./strategieConsolidation";
import { niveauBfrResultat, sommeAnnee, type LigneStrategique, type ModeleStrategique, type SelectionSources } from "./strategieMoteur";
import { effetsSurActivite, pnlLongTerme } from "./strategiePnl";
import { referencesRompues, validerModele } from "./strategieApi";
import { analyserTransfert } from "./strategieTransfert";

// Long terme — dépendances entre périmètres (Activité actuelle ↔ scénarios, scénario ↔ scénario).
// Cas remonté : déplacer « CA supply Espagne » et « COGS Espagne » vers un scénario alors que des
// lignes restantes (CA récurrent, Cost of sales total, TVA, BFR) s'appuient dessus.

const FIN = "2031-12-31";
let compteur = 0;
const uid = () => `00000000-0000-4000-f000-${String(++compteur).padStart(12, "0")}`;

function ligne(direction: "entree" | "sortie", extra: Partial<LigneStrategique> = {}): LigneStrategique {
  return {
    id: uid(), direction, libelle: "Ligne", mode: "annuel", nature: direction === "entree" ? "ca" : null, dateDebut: "2027-01-10", dateFin: null,
    modeMontants: "saisie", montantsAnnuels: {}, croissance: null, ponderations: null, repartitionRef: null, montant: null, sources: null, taux: null,
    decalage: "meme_periode", repartition: null, montantInitial: null, etage: direction === "sortie" ? "ebitda" : null, cible: null, origine: null, ...extra,
  };
}
const sur = (ids: string[]): SelectionSources => ({ type: "lignes", ids, perimetre: "modele", inclureScenarios: false });
const calculee = (direction: "entree" | "sortie", ids: string[], taux: number, extra: Partial<LigneStrategique> = {}) =>
  ligne(direction, { mode: "calcule", dateDebut: null, montantsAnnuels: null, sources: sur(ids), taux, repartition: "variable", ...extra });
const modele = (type: "activite" | "scenario", lignes: LigneStrategique[], extra: Partial<ModeleStrategique> = {}): ModeleStrategique => ({
  id: uid(), type, nom: type === "activite" ? "Activité actuelle" : "Espagne", actif: true, statut: type === "activite" ? "planifie" : "en_execution",
  lignes, emprunts: [], bfr: null, position: 0, ...(type === "activite" ? { originesRetirees: [] } : {}), ...extra,
});
const ans = (v: number) => Object.fromEntries([2027, 2028, 2029, 2030, 2031].map((a) => [String(a), v]));

/** La Situation de base du cas remonté. */
function cas() {
  const france = ligne("entree", { libelle: "CA France", montantsAnnuels: ans(1_000_000) });
  const supply = ligne("entree", { libelle: "CA supply Espagne", montantsAnnuels: ans(200_000), ponderations: [4, 4, 6, 8, 10, 10, 6, 4, 10, 12, 12, 14] });
  const cogsEsp = calculee("sortie", [supply.id], 40, { libelle: "COGS Espagne", etage: "gross_margin" });
  const recurrent = ligne("entree", { libelle: "CA récurrent Espagne", mode: "calcule", montantsAnnuels: null, dateDebut: "2028-01-10", sources: sur([supply.id]), taux: 10, decalage: "recurrent", repartition: "lissee" });
  const costTotal = calculee("sortie", [france.id, supply.id], 30, { libelle: "Cost of sales total", etage: "gross_margin" });
  const tva = calculee("sortie", [france.id, supply.id], 20, { libelle: "TVA – encaissements", etage: "financing" });
  const saison = ligne("sortie", { libelle: "Commissions saisonnières", montantsAnnuels: ans(12_000), repartitionRef: supply.id });
  const activite = modele("activite", [france, supply, cogsEsp, recurrent, costTotal, tva, saison], { bfr: { sources: sur([france.id, supply.id]), taux: 15, initial: null } });
  const scenario = modele("scenario", [], { nom: "Espagne" });
  return { france, supply, cogsEsp, recurrent, costTotal, tva, saison, activite, scenario };
}

const apres = (modeles: ModeleStrategique[], a: ReturnType<typeof analyserTransfert>) =>
  modeles.map((m) => (m.id === a.resultat!.source.id ? a.resultat!.source : m.id === a.resultat!.destination.id ? a.resultat!.destination : m));
const actif = (modeles: ModeleStrategique[], id: string, on: boolean) => modeles.map((m) => (m.id === id ? { ...m, actif: on } : m));
const serieActivite = (modeles: ModeleStrategique[], l: LigneStrategique, annee = 2028) => sommeAnnee(calculerEntreprise(modeles, FIN).activite!.consolidees.get(l.id)!, annee);
const pnl = (modeles: ModeleStrategique[], annee = 2028) => {
  const p = pnlLongTerme(calculerEntreprise(modeles, FIN), [annee]);
  return Object.fromEntries(p.lignes.map((l) => [l.cle, l.valeurs[annee]]));
};

describe("Cas remonté : CA supply Espagne + COGS Espagne vers un scénario", () => {
  test("le déplacement n'est plus bloqué par les lignes qui restent", () => {
    const { supply, cogsEsp, activite, scenario } = cas();
    const a = analyserTransfert([activite, scenario], activite.id, scenario.id, [supply.id, cogsEsp.id]);
    assert.deepEqual(a.blocages, []);
    assert.ok(a.resultat);
    // Références conservées telles quelles : les lignes restantes pointent toujours sur CA supply Espagne.
    const restantes = a.resultat!.source;
    assert.deepEqual(restantes.lignes.find((l) => l.libelle === "Cost of sales total")!.sources!.ids.length, 2);
    assert.deepEqual(restantes.bfr!.sources.ids.length, 2);
    assert.ok(a.avertissements.some((t) => /recalculées selon les scénarios actifs/.test(t)));
  });

  test("scénario actif : résultats identiques à avant le déplacement (aucun double comptage)", () => {
    const { supply, cogsEsp, activite, scenario } = cas();
    const avant = [activite, scenario];
    const a = analyserTransfert(avant, activite.id, scenario.id, [supply.id, cogsEsp.id]);
    const deplace = apres(avant, a);
    assert.deepEqual(pnl(deplace), pnl(avant));
    for (const annee of [2028, 2030]) assert.deepEqual(pnl(deplace, annee), pnl(avant, annee));
    const e1 = calculerEntreprise(avant, FIN);
    const e2 = calculerEntreprise(deplace, FIN);
    for (const d of ["2028-12-31", "2030-12-31"]) assert.equal(niveauBfrResultat(e2.activite!, d), niveauBfrResultat(e1.activite!, d));
    assert.deepEqual(calculerEntreprise(deplace, FIN).anomalies, []);
  });

  test("activation / désactivation : COGS 360 k€ / 300 k€, TVA, CA récurrent, BFR suivent", () => {
    const { supply, cogsEsp, recurrent, costTotal, tva, saison, activite, scenario } = cas();
    const a = analyserTransfert([activite, scenario], activite.id, scenario.id, [supply.id, cogsEsp.id]);
    const on = apres([activite, scenario], a);
    const off = actif(on, scenario.id, false);
    assert.equal(serieActivite(on, costTotal), 360_000);
    assert.equal(serieActivite(off, costTotal), 300_000);
    assert.equal(serieActivite(on, tva), 240_000);
    assert.equal(serieActivite(off, tva), 200_000);
    assert.equal(serieActivite(on, recurrent, 2029), 40_000); // 10 % × 200 k cumulé : 2028 + 2029
    assert.equal(serieActivite(off, recurrent, 2029), 0);
    const bfr = (m: ModeleStrategique[]) => niveauBfrResultat(calculerEntreprise(m, FIN).activite!, "2029-12-31");
    assert.equal(bfr(on), 180_000);
    assert.equal(bfr(off), 150_000);
    // Inactif : contribution nulle, mais PAS une référence introuvable.
    assert.deepEqual(calculerEntreprise(off, FIN).anomalies, []);
    // Saisonnalité : le profil reste celui de CA supply Espagne, actif ou non (profil ≠ contribution).
    const mois = (m: ModeleStrategique[]) => calculerEntreprise(m, FIN).activite!.consolidees.get(saison.id)!.points.filter((p) => p.date.startsWith("2028")).map((p) => p.montant);
    assert.deepEqual(mois(off), mois(on));
    assert.equal(mois(on)[11], 1680); // 14 % de 12 000
  });

  test("analyse marginale : effets indirects du scénario sur la Situation de base", () => {
    const { supply, cogsEsp, costTotal, tva, activite, scenario } = cas();
    const a = analyserTransfert([activite, scenario], activite.id, scenario.id, [supply.id, cogsEsp.id]);
    const modeles = actif(apres([activite, scenario], a), scenario.id, false);
    const analyse = analyserScenario({ soldeInitial: 0, dateDepart: "2026-12-08", horizonMois: 60, fluxTactiques: [], modeles }, scenario.id);
    const effets = effetsSurActivite(analyse.avec.entreprise, analyse.sans.entreprise, scenario.id, [2028]);
    const effet = (l: LigneStrategique) => effets.lignes.find((x) => x.id === l.id)?.valeurs[2028];
    assert.equal(effet(costTotal), 60_000);
    assert.equal(effet(tva), 40_000);
    assert.ok(effets.bfr && effets.bfr[2028] === 30_000);
    // Écart de P&L : CA +200 k (supply) + 20 k (CA récurrent de la base, effet indirect),
    // coûts directs −80 k (COGS Espagne) −60 k (Cost of sales total) → marge brute +80 k.
    const avec = pnlLongTerme(analyse.avec.entreprise, [2028]);
    const sans = pnlLongTerme(analyse.sans.entreprise, [2028]);
    const v = (p: typeof avec, cle: string) => p.lignes.find((l) => l.cle === cle)!.valeurs[2028];
    assert.equal(v(avec, "ca") - v(sans, "ca"), 220_000);
    assert.equal(v(avec, "marge_brute") - v(sans, "marge_brute"), 80_000);
  });
});

describe("Dépendances entre deux scénarios", () => {
  test("une ligne d'un scénario calculée sur une ligne d'un autre : suit son activation, indépendante de l'ordre", () => {
    const base = modele("activite", [ligne("entree", { libelle: "CA France", montantsAnnuels: ans(1_000_000) })]);
    const caEsp = ligne("entree", { libelle: "CA Espagne", montantsAnnuels: ans(200_000), cible: "aucune" });
    const s1 = modele("scenario", [caEsp], { nom: "Espagne" });
    const logistique = calculee("sortie", [caEsp.id], 5, { libelle: "Logistique Espagne" });
    const s2 = modele("scenario", [logistique], { nom: "Logistique" });
    const val = (m: ModeleStrategique[]) => sommeAnnee(calculerEntreprise(m, FIN).scenarios.get(s2.id)!.propres.get(logistique.id)!, 2028);
    assert.equal(val([base, s1, s2]), 10_000);
    assert.equal(val([base, s2, s1]), 10_000); // ordre indifférent
    assert.equal(val([base, { ...s1, actif: false }, s2]), 0);
    assert.deepEqual(calculerEntreprise([base, { ...s1, actif: false }, s2], FIN).anomalies, []);
    assert.ok(validerModele(s2, base, [base, s1, s2]).ok);
  });

  test("transfert scénario → scénario d'une base utilisée par l'autre : autorisé, références intactes", () => {
    const base = modele("activite", [ligne("entree", { libelle: "CA France", montantsAnnuels: ans(1_000_000) })]);
    const caEsp = ligne("entree", { libelle: "CA Espagne", montantsAnnuels: ans(200_000), cible: "aucune" });
    const cogs = calculee("sortie", [caEsp.id], 30, { libelle: "COGS Espagne" });
    const s1 = modele("scenario", [caEsp, cogs], { nom: "Espagne" });
    const s2 = modele("scenario", [], { nom: "Espagne bis" });
    const a = analyserTransfert([base, s1, s2], s1.id, s2.id, [caEsp.id]);
    assert.deepEqual(a.blocages, []);
    const m = apres([base, s1, s2], a);
    assert.equal(sommeAnnee(calculerEntreprise(m, FIN).scenarios.get(s1.id)!.propres.get(cogs.id)!, 2028), 60_000);
  });
});

describe("Garde-fous", () => {
  test("dépendance circulaire entre périmètres : refusée", () => {
    const caEsp = ligne("entree", { libelle: "CA Espagne", montantsAnnuels: ans(200_000), cible: "aucune" });
    const a1 = ligne("sortie", { libelle: "A", mode: "calcule", montantsAnnuels: null, dateDebut: null, sources: sur([]), taux: 10, repartition: "variable" });
    const s = modele("scenario", [caEsp], { nom: "Espagne" });
    const x = calculee("sortie", [a1.id], 50, { libelle: "X" });
    s.lignes.push(x);
    a1.sources = sur([x.id]);
    const base = modele("activite", [ligne("entree", { libelle: "CA France", montantsAnnuels: ans(1_000_000) }), a1]);
    const v = validerModele(base, base, [base, s]);
    assert.equal(v.ok, false);
    assert.match((v as { erreur: string }).erreur, /circulaire/);
  });

  test("deux scénarios qui s'appuient l'un sur l'autre : refusé (ordre de calcul impossible)", () => {
    const base = modele("activite", [ligne("entree", { libelle: "CA France", montantsAnnuels: ans(1_000_000) })]);
    const a = ligne("entree", { libelle: "A", montantsAnnuels: ans(100), cible: "aucune" });
    const b = ligne("entree", { libelle: "B", montantsAnnuels: ans(100), cible: "aucune" });
    const s1 = modele("scenario", [a], { nom: "S1" });
    const s2 = modele("scenario", [b], { nom: "S2" });
    s1.lignes.push(calculee("sortie", [b.id], 10, { libelle: "sur B" }));
    s2.lignes.push(calculee("sortie", [a.id], 10, { libelle: "sur A" }));
    const v = validerModele(s2, base, [base, s1, s2]);
    assert.equal(v.ok, false);
    assert.match((v as { erreur: string }).erreur, /l'un sur l'autre/);
  });

  test("référence orpheline : supprimer une ligne utilisée par un autre modèle est refusé", () => {
    const { supply, cogsEsp, activite, scenario } = cas();
    const a = analyserTransfert([activite, scenario], activite.id, scenario.id, [supply.id, cogsEsp.id]);
    const m = apres([activite, scenario], a);
    const scenarioVide = { ...m.find((x) => x.id === scenario.id)!, lignes: [] };
    assert.match(referencesRompues(scenarioVide, m) ?? "", /CA récurrent|Cost of sales total|TVA|BFR/);
    assert.equal(referencesRompues(m.find((x) => x.id === scenario.id)!, m), null);
  });

  test("ligne inconnue de la société : toujours une anomalie (pas confondue avec une ligne inactive)", () => {
    const fantome = calculee("sortie", [uid()], 10, { libelle: "Fantôme" });
    const base = modele("activite", [ligne("entree", { libelle: "CA", montantsAnnuels: ans(100) }), fantome]);
    assert.ok(calculerEntreprise([base], FIN).anomalies.some((x) => /introuvable/.test(x.message)));
    assert.equal(validerModele(base, base, [base]).ok, false);
  });

  test("modifier un CA (cible) qui quitterait l'Activité actuelle : toujours bloqué", () => {
    const { supply, cogsEsp, activite, scenario } = cas();
    const prix = modele("scenario", [ligne("entree", { libelle: "Prix Espagne", montantsAnnuels: { "2028": 10_000 }, cible: { type: "lignes", ids: [supply.id], profil: "cible" } })], { nom: "Prix" });
    const a = analyserTransfert([activite, scenario, prix], activite.id, scenario.id, [supply.id, cogsEsp.id]);
    assert.equal(a.resultat, null);
    assert.match(a.blocages[0], /Prix Espagne/);
  });
});
