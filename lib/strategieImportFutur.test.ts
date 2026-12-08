import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { calculerEntreprise, projectionStrategique } from "./strategieConsolidation";
import { sommeAnnee, type LigneStrategique, type ModeleStrategique } from "./strategieMoteur";
import { pnlLongTerme } from "./strategiePnl";
import { validerModele } from "./strategieApi";
import { capacitesDeLOffre } from "./offres";
import { convertirSources, empreinteSource, etatFutur, modeleLieAFutur, occurrencesAnneePleine, sourcesFutur, type DonneesFutur } from "./strategieImportFutur";
import type { ChargeFixe, RentreeReguliere } from "./types";

// Long terme — reprise des charges fixes et rentrées régulières de Futur dans l'Activité actuelle
// (tests A à P du brief « Récupération automatique »).

const FIN = "2031-12-31";
const DEPART = "2026-12-08";
const ANNEES = [2026, 2027, 2028, 2029, 2030, 2031];
let compteur = 0;
const uid = () => `00000000-0000-4000-b000-${String(++compteur).padStart(12, "0")}`;

function charge(extra: Partial<ChargeFixe> = {}): ChargeFixe {
  return { id: uid(), libelle: "Charge", montant: 0, datePrevue: "2026-12-05", recurrence: "mensuel", dateFin: null, modeMontant: "fixe", tauxCalcul: null, sourceCalculId: null, sourceCalculType: null, aCouper: false, etagePnlManuel: null, ...extra };
}
function rentree(extra: Partial<RentreeReguliere> = {}): RentreeReguliere {
  return { id: uid(), libelle: "Rentrée", montant: 0, dateDebut: "2026-12-10", frequence: "mensuel", dateFin: null, modeMontant: "fixe", profilSaisonnalite: null, ...extra };
}
const donnees = (chargesFixes: ChargeFixe[], rentreesRegulieres: RentreeReguliere[] = []): DonneesFutur => ({ chargesFixes, rentreesRegulieres });
const importer = (d: DonneesFutur, lignesExistantes: LigneStrategique[] = []) => convertirSources(sourcesFutur(d), { dateDepart: DEPART, annees: ANNEES, donnees: d, lignesExistantes, nouvelId: uid });
const activite = (lignes: LigneStrategique[], extra: Partial<ModeleStrategique> = {}): ModeleStrategique => ({ id: uid(), type: "activite", nom: "Activité actuelle", actif: true, statut: "planifie", lignes, emprunts: [], bfr: null, position: 0, ...extra });
const etat = (m: ModeleStrategique, d: DonneesFutur) => etatFutur(m, d, { dateDepart: DEPART, annees: ANNEES, nouvelId: uid });
const parLibelle = (lignes: LigneStrategique[], libelle: string) => lignes.find((l) => l.libelle === libelle)!;
const propre = (m: ModeleStrategique, l: LigneStrategique, annee = 2027) => sommeAnnee(calculerEntreprise([m], FIN).activite!.propres.get(l.id)!, annee);
const ligneP = (m: ModeleStrategique[], cle: string, annee = 2027) => pnlLongTerme(calculerEntreprise(m, FIN), [annee]).lignes.find((l) => l.cle === cle)!.valeurs[annee];

describe("A / B. Annualisation", () => {
  test("A. charge mensuelle : 5 000 €/mois → 60 000 €/an, sans croissance", () => {
    const { lignes } = importer(donnees([charge({ libelle: "Loyer", montant: 5000, etagePnlManuel: "ebitda" })]));
    const loyer = lignes[0];
    assert.deepEqual(loyer.montantsAnnuels, { "2026": 60000, "2027": 60000, "2028": 60000, "2029": 60000, "2030": 60000, "2031": 60000 });
    assert.equal(loyer.modeMontants, "saisie");
    assert.equal(loyer.croissance, null);
    assert.equal(loyer.ponderations, null); // uniforme
    assert.equal(loyer.direction, "sortie");
    assert.equal(propre(activite(lignes), loyer, 2028), 60000);
  });

  test("B. hebdomadaire : génération d'occurrences de Futur (52 ou 53 selon l'année), pas 52,14 arbitraire", () => {
    // 2027-01-04 est un lundi : 2027 compte 52 lundis, 2029 (commence un lundi) 53.
    assert.equal(occurrencesAnneePleine("2027-01-04", "hebdomadaire", 2027), 52);
    assert.equal(occurrencesAnneePleine("2027-01-04", "hebdomadaire", 2029), 53);
    assert.equal(occurrencesAnneePleine("2027-01-04", "quotidien", 2028), 366);
    const { lignes } = importer(donnees([charge({ libelle: "Ménage", montant: 100, recurrence: "hebdomadaire", datePrevue: "2027-01-04" })]));
    assert.equal(lignes[0].montantsAnnuels!["2027"], 5200);
    assert.equal(lignes[0].montantsAnnuels!["2029"], 5300);
  });

  test("B. Futur n'a pas de récurrence trimestrielle ni annuelle : seules quotidien / hebdomadaire / mensuel sont annualisées", () => {
    const r = importer(donnees([charge({ libelle: "Assurance", montant: 3000, recurrence: "ponctuel" })]));
    assert.equal(r.lignes.length, 0);
    assert.equal(r.ecartees[0].silencieuse, true); // une ponctuelle ne devient jamais annuelle
  });
});

describe("C. Rentrée saisonnalisée", () => {
  test("montant annuel et coefficients mensuels conservés ; P&L = montant annuel", () => {
    const poids = [5, 5, 5, 10, 10, 10, 5, 5, 10, 10, 10, 15];
    const r = rentree({ libelle: "Ventes", modeMontant: "saisonnalise", dateDebut: "2026-01-15", profilSaisonnalite: { montantAnnuel: 240000, ponderationsMensuelles: poids } });
    const { lignes } = importer(donnees([], [r]));
    const ventes = lignes[0];
    assert.equal(ventes.nature, "ca");
    assert.equal(ventes.montantsAnnuels!["2028"], 240000);
    assert.deepEqual(ventes.ponderations, poids);
    const e = calculerEntreprise([activite(lignes)], FIN);
    const points2028 = e.activite!.propres.get(ventes.id)!.points.filter((p) => p.date.startsWith("2028"));
    assert.equal(points2028[0].montant, 12000); // janvier 5 %
    assert.equal(points2028[11].montant, 36000); // décembre 15 %
    assert.equal(ligneP([activite(lignes)], "ca", 2028), 240000);
  });
});

describe("D. Étage P&L", () => {
  test("étage de la charge conservé ; TVA présentée en Extra P&L comme dans Futur ; sans étage → À classer", () => {
    const { lignes } = importer(
      donnees([
        charge({ libelle: "Loyer", montant: 5000, etagePnlManuel: "ebitda" }),
        charge({ libelle: "Sous-traitance", montant: 1000, etagePnlManuel: "gross_margin" }),
        charge({ libelle: "TVA", montant: 2000, etagePnlManuel: "vat" }),
        charge({ libelle: "Divers", montant: 500 }),
      ])
    );
    assert.equal(parLibelle(lignes, "Loyer").etage, "ebitda");
    assert.equal(parLibelle(lignes, "Sous-traitance").etage, "gross_margin");
    assert.equal(parLibelle(lignes, "TVA").etage, "extra_pnl");
    assert.equal(parLibelle(lignes, "Divers").etage, null);
    const m = [activite(lignes)];
    assert.equal(ligneP(m, "ebitda"), -60000);
    assert.equal(ligneP(m, "gross_margin"), -12000);
    const pnl = pnlLongTerme(calculerEntreprise(m, FIN), [2027]);
    assert.equal(pnl.aClasser, true);
  });
});

describe("E. Charge calculée", () => {
  test("B = 10 % de A conservée quand A est reprise ; A modifiée dans le Long terme → B suit", () => {
    const abo = rentree({ libelle: "Abonnements", montant: 20000 });
    const com = charge({ libelle: "Commissions", modeMontant: "calcule", tauxCalcul: 10, sourceCalculId: abo.id, sourceCalculType: "rentree_reguliere", etagePnlManuel: "gross_margin" });
    const { lignes, ecartees } = importer(donnees([com], [abo]));
    assert.equal(ecartees.length, 0);
    const a = parLibelle(lignes, "Abonnements");
    const b = parLibelle(lignes, "Commissions");
    assert.equal(b.mode, "calcule");
    assert.deepEqual(b.sources, { type: "lignes", ids: [a.id], perimetre: "modele", inclureScenarios: true });
    assert.equal(propre(activite(lignes), b), 24000);
    const modifiee = lignes.map((l) => (l.id === a.id ? { ...l, montantsAnnuels: { ...l.montantsAnnuels, "2027": 300000 } } : l));
    assert.equal(propre(activite(modifiee), b), 30000);
  });

  test("charge calculée sur une charge fixe reprise : relation conservée", () => {
    const salaires = charge({ libelle: "Salaires", montant: 30000, etagePnlManuel: "ebitda" });
    const charges = charge({ libelle: "Charges sociales", modeMontant: "calcule", tauxCalcul: 45, sourceCalculId: salaires.id, sourceCalculType: "charge_fixe", etagePnlManuel: "ebitda" });
    const { lignes } = importer(donnees([charges, salaires]));
    assert.equal(propre(activite(lignes), parLibelle(lignes, "Charges sociales")), 162000);
  });

  test("relation non transposable (démarre après J+180 et après sa source) : signalée, rien d'inventé", () => {
    const abo = rentree({ libelle: "Abonnements", montant: 20000 });
    const com = charge({ libelle: "Bonus", modeMontant: "calcule", tauxCalcul: 5, sourceCalculId: abo.id, sourceCalculType: "rentree_reguliere", datePrevue: "2028-03-01" });
    const { lignes, ecartees } = importer(donnees([com], [abo]));
    assert.equal(lignes.length, 1);
    assert.match(ecartees[0].raison, /démarre le 2028-03-01/);
    assert.equal(ecartees[0].silencieuse, false);
  });

  test("relation non transposable (s'arrête avant sa source) : signalée", () => {
    const abo = rentree({ libelle: "Abonnements", montant: 20000 });
    const com = charge({ libelle: "Prime", modeMontant: "calcule", tauxCalcul: 5, sourceCalculId: abo.id, sourceCalculType: "rentree_reguliere", dateFin: "2027-06-30" });
    const { ecartees } = importer(donnees([com], [abo]));
    assert.match(ecartees[0].raison, /s'arrête le 2027-06-30/);
  });
});

describe("F. Charges « À couper »", () => {
  test("une charge coupée n'est pas reprise ; une charge calculée sur une source coupée non plus ; Futur intact", () => {
    const sal = charge({ libelle: "Salaires", montant: 30000, aCouper: true });
    const cs = charge({ libelle: "Charges sociales", modeMontant: "calcule", tauxCalcul: 45, sourceCalculId: sal.id, sourceCalculType: "charge_fixe" });
    const avant = JSON.stringify([sal, cs]);
    const { lignes, ecartees } = importer(donnees([sal, cs]));
    assert.equal(lignes.length, 0);
    assert.equal(ecartees.length, 2);
    assert.ok(ecartees.every((e) => e.silencieuse));
    assert.equal(JSON.stringify([sal, cs]), avant);
  });
});

describe("G. Indépendance", () => {
  test("croissance de 2 % sur le loyer repris : 60 000 / 61 200 / 62 424 / 63 672,48 / 64 945,93 — Futur inchangé", () => {
    const loyer = charge({ libelle: "Loyer", montant: 5000, etagePnlManuel: "ebitda" });
    const futur = JSON.stringify(loyer);
    const { lignes } = importer(donnees([loyer]));
    const l = lignes[0];
    const m = activite([{ ...l, modeMontants: "croissance", croissance: { anneeReference: 2027, montantReference: 60000, mode: "composee", taux: { "2028": 2, "2029": 2, "2030": 2, "2031": 2 } } }]);
    assert.deepEqual(ANNEES.slice(1).map((a) => propre(m, m.lignes[0], a)), [60000, 61200, 62424, 63672.48, 64945.93]);
    assert.equal(JSON.stringify(loyer), futur);
  });
});

describe("H / I / J / K. Actualisation", () => {
  const base = () => {
    const loyer = charge({ libelle: "Loyer", montant: 5000, etagePnlManuel: "ebitda" });
    const abo = rentree({ libelle: "Abonnements", montant: 20000 });
    const d = donnees([loyer], [abo]);
    return { loyer, abo, d, m: activite(importer(d).lignes) };
  };

  test("H. loyer modifié dans Futur : écart signalé avec une proposition, hypothèse Long terme intacte", () => {
    const { loyer, d, m } = base();
    const l = m.lignes.find((x) => x.origine?.id === loyer.id)!;
    const avecCroissance = activite(m.lignes.map((x) => (x.id === l.id ? { ...x, montantsAnnuels: { ...x.montantsAnnuels, "2028": 70000 } } : x)), { id: m.id });
    const d2 = donnees([{ ...loyer, montant: 5500 }], d.rentreesRegulieres);
    const e = etat(avecCroissance, d2);
    assert.equal(e.ecarts.length, 1);
    assert.equal(e.ecarts[0].ligneId, l.id);
    assert.equal(e.ecarts[0].proposee!.montantsAnnuels!["2028"], 66000);
    assert.equal(e.ecarts[0].proposee!.id, l.id); // remplacement possible sans casser les références
    assert.equal(avecCroissance.lignes.find((x) => x.id === l.id)!.montantsAnnuels!["2028"], 70000);
    assert.equal(e.nouvelles.length, 0);
  });

  test("I. idempotence : un modèle repris n'a ni nouveauté ni écart ; deux reprises successives → aucun doublon", () => {
    const { d, m } = base();
    const e = etat(m, d);
    assert.deepEqual([e.nouvelles.length, e.ecarts.length, e.supprimees.length, e.correspondances.length], [0, 0, 0, 0]);
    const v = validerModele({ ...m, lignes: [...m.lignes, ...importer(d).lignes] });
    assert.equal(v.ok, false); // une source ne peut pas être reprise deux fois (et la base le refuse aussi)
  });

  test("J. nouvelle charge fixe dans Futur : proposée comme nouvelle ligne", () => {
    const { d, m } = base();
    const nouvelle = charge({ libelle: "Logiciels", montant: 800, etagePnlManuel: "ebitda" });
    const e = etat(m, donnees([...d.chargesFixes, nouvelle], d.rentreesRegulieres));
    assert.equal(e.nouvelles.length, 1);
    assert.equal(e.nouvelles[0].origine!.id, nouvelle.id);
    assert.equal(e.nouvelles[0].montantsAnnuels!["2027"], 9600);
  });

  test("J. nouvelle charge calculée sur une source déjà reprise : rattachée à la ligne existante", () => {
    const { abo, d, m } = base();
    const com = charge({ libelle: "Commissions", modeMontant: "calcule", tauxCalcul: 10, sourceCalculId: abo.id, sourceCalculType: "rentree_reguliere" });
    const e = etat(m, donnees([...d.chargesFixes, com], d.rentreesRegulieres));
    const ligneAbo = m.lignes.find((x) => x.origine?.id === abo.id)!;
    assert.deepEqual(e.nouvelles[0].sources!.ids, [ligneAbo.id]);
  });

  test("K. ligne retirée volontairement : jamais reproposée ; source supprimée dans Futur : hypothèse conservée", () => {
    const { loyer, abo, d, m } = base();
    const retire = activite(m.lignes.filter((x) => x.origine?.id !== loyer.id), { id: m.id, originesRetirees: [{ type: "charge_fixe", id: loyer.id }] });
    assert.equal(etat(retire, d).nouvelles.length, 0);
    const e = etat(m, donnees(d.chargesFixes, []));
    assert.deepEqual(e.supprimees.map((s) => s.libelle), ["Abonnements"]);
    assert.equal(m.lignes.some((x) => x.origine?.id === abo.id), true);
  });
});

describe("L. Activité déjà configurée à la main", () => {
  test("pas de reprise d'office ; correspondance proposée seulement si libellé ET montant concordent", () => {
    const loyer = charge({ libelle: "Loyer", montant: 5000 });
    const logiciel = charge({ libelle: "Logiciels", montant: 800 });
    const manuelle: LigneStrategique = { ...importer(donnees([loyer])).lignes[0], id: uid(), libelle: "loyer ", origine: null };
    const autre: LigneStrategique = { ...importer(donnees([logiciel])).lignes[0], id: uid(), origine: null, montantsAnnuels: { "2026": 12000, "2027": 12000 } };
    const m = activite([manuelle, autre]);
    assert.equal(modeleLieAFutur(m), false);
    const e = etat(m, donnees([loyer, logiciel]));
    assert.deepEqual(e.correspondances.map((c) => c.ligneId), [manuelle.id]); // Logiciels : montant différent → rien
    assert.equal(e.nouvelles.length, 2); // proposées, jamais ajoutées d'office à un modèle saisi à la main
    assert.equal(m.lignes.length, 2);
  });
});

describe("M. Dates de début et de fin", () => {
  test("une charge qui s'arrête en juin 2028 n'est pas prolongée ; une ligne terminée n'est pas reprise", () => {
    const { lignes, ecartees } = importer(
      donnees([charge({ libelle: "Bail", montant: 5000, dateFin: "2028-06-30" }), charge({ libelle: "Ancien", montant: 100, datePrevue: "2025-01-05", dateFin: "2026-06-30" })])
    );
    assert.equal(lignes.length, 1);
    assert.equal(ecartees[0].raison, "terminée avant aujourd'hui.");
    const m = activite(lignes);
    assert.equal(propre(m, lignes[0], 2028), 30000);
    assert.equal(propre(m, lignes[0], 2029), 0);
  });

  test("une charge qui démarre en septembre 2027 ne compte que de septembre à décembre", () => {
    const { lignes } = importer(donnees([charge({ libelle: "Bureau 2", montant: 3000, datePrevue: "2027-09-15" })]));
    assert.equal(lignes[0].montantsAnnuels!["2027"], 36000); // montant année pleine
    assert.equal(propre(activite(lignes), lignes[0], 2027), 12000);
    assert.equal(lignes[0].dateDebut, "2027-09-15");
  });

  test("jour 29 à 31 : ancré au 28 (jour 1 à 28 du Long terme), aucun mois perdu", () => {
    const { lignes } = importer(donnees([charge({ libelle: "Fin de mois", montant: 1000, datePrevue: "2026-12-31" })]));
    assert.equal(lignes[0].dateDebut, "2026-12-28");
    assert.equal(propre(activite(lignes), lignes[0], 2027), 12000);
  });
});

describe("N. Coordination J+180", () => {
  test("les lignes reprises ne comptent jamais dans la fenêtre de Futur : pas de double compte", () => {
    const { lignes } = importer(donnees([charge({ libelle: "Loyer", montant: 5000, etagePnlManuel: "ebitda" })]));
    const fluxTactiques = [{ date: "2027-01-05", montant: -5000 }];
    const p = projectionStrategique({ soldeInitial: 100000, dateDepart: DEPART, horizonMois: 12, fluxTactiques, modeles: [activite(lignes)] });
    const frontiere = p.frontiere.slice(0, 7);
    assert.ok(p.mois.filter((m) => m.cle < frontiere).every((m) => m.modeles === 0));
    assert.ok(p.mois.filter((m) => m.cle > frontiere).every((m) => m.modeles === -5000));
    // Le P&L garde ses hypothèses annuelles complètes.
    assert.equal(ligneP([activite(lignes)], "ebitda"), -60000);
  });
});

describe("O. Scénarios", () => {
  test("lignes reprises utilisables : −10 % sur les salaires repris, +15 % sur un revenu récurrent (la commission suit)", () => {
    const sal = charge({ libelle: "Salaires", montant: 30000, etagePnlManuel: "ebitda" });
    const abo = rentree({ libelle: "Abonnements", montant: 20000 });
    const com = charge({ libelle: "Commissions", modeMontant: "calcule", tauxCalcul: 10, sourceCalculId: abo.id, sourceCalculType: "rentree_reguliere", etagePnlManuel: "gross_margin" });
    const { lignes } = importer(donnees([sal, com], [abo]));
    const act = activite(lignes);
    const idSal = parLibelle(lignes, "Salaires").id;
    const idAbo = parLibelle(lignes, "Abonnements").id;
    const scenario = (l: Partial<LigneStrategique>): ModeleStrategique => ({
      id: uid(), type: "scenario", nom: "S", actif: true, statut: "planifie", emprunts: [], bfr: null, position: 1,
      lignes: [{ ...lignes[0], id: uid(), origine: null, libelle: "Variation", montantsAnnuels: null, ponderations: null, dateDebut: null, dateFin: null, mode: "calcule", decalage: "meme_periode", repartition: "variable", ...l } as LigneStrategique],
    });
    const baisse = scenario({ direction: "sortie", nature: null, etage: "ebitda", taux: -10, sources: { type: "lignes", ids: [idSal], perimetre: "activite", inclureScenarios: false }, cible: null });
    assert.equal(validerModele(baisse, act).ok, true);
    assert.equal(ligneP([act, baisse], "ebitda"), -324000);
    const hausse = scenario({ direction: "entree", nature: "ca", taux: 15, sources: { type: "lignes", ids: [idAbo], perimetre: "activite", inclureScenarios: false }, cible: { type: "lignes", ids: [idAbo], profil: "cible" } });
    assert.equal(validerModele(hausse, act).ok, true);
    assert.equal(ligneP([act, hausse], "ca"), 276000);
    assert.equal(ligneP([act, hausse], "gross_margin"), -27600);
  });
});

describe("P. Pilotage", () => {
  test("le Long terme reste réservé à l'offre Pilotage", () => {
    assert.equal(capacitesDeLOffre("steering").canViewStrategicScenarios, true);
    assert.equal(capacitesDeLOffre("forecast").canViewStrategicScenarios, false);
    assert.equal(capacitesDeLOffre("essential").canViewStrategicScenarios, false);
  });
});

describe("Persistance", () => {
  test("validation : origine conservée sur l'Activité, ignorée sur un scénario ; retraits dédoublonnés", () => {
    const loyer = charge({ libelle: "Loyer", montant: 5000 });
    const { lignes } = importer(donnees([loyer]));
    const v = validerModele(activite(lignes, { originesRetirees: [{ type: "charge_fixe", id: uid() }, { type: "charge_fixe", id: "00000000-0000-4000-b000-000000000001" }, { type: "charge_fixe", id: "00000000-0000-4000-b000-000000000001" }] }));
    assert.ok(v.ok);
    if (v.ok) {
      assert.equal(v.valeur.lignes[0].origine!.empreinte, empreinteSource({ type: "charge_fixe", source: loyer }));
      assert.equal(v.valeur.originesRetirees!.length, 2);
    }
  });
});
