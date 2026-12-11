import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { calculerEntreprise } from "./strategieConsolidation";
import type { LigneStrategique, ModeleStrategique, SelectionSources } from "./strategieMoteur";
import { pnlLongTerme } from "./strategiePnl";
import { convertirSources, etatFutur, sourcesFutur, type DonneesFutur } from "./strategieImportFutur";
import { analyserTransfert, MESSAGE_SCENARIO_INACTIF, selectionInitiale } from "./strategieTransfert";
import type { ChargeFixe } from "./types";

// Long terme — déplacement de lignes entre modèles (tests C à K du brief « Nouvelle itération UX »).

const FIN = "2031-12-31";
const DEPART = "2026-12-08";
const ANNEES = [2026, 2027, 2028, 2029, 2030, 2031];
let compteur = 0;
const uid = () => `00000000-0000-4000-c000-${String(++compteur).padStart(12, "0")}`;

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
    montantsAnnuels: { "2027": 100_000, "2028": 100_000 },
    croissance: null,
    ponderations: null,
    repartitionRef: null,
    montant: null,
    sources: null,
    taux: null,
    decalage: "meme_periode",
    repartition: null,
    montantInitial: null,
    etage: direction === "sortie" ? "ebitda" : null,
    cible: null,
    origine: null,
    ...extra,
  };
}

const surLignes = (ids: string[], perimetre: "modele" | "activite" = "modele"): SelectionSources => ({ type: "lignes", ids, perimetre, inclureScenarios: false });
const calculee = (direction: "entree" | "sortie", sources: SelectionSources, taux: number, extra: Partial<LigneStrategique> = {}) =>
  ligne(direction, { mode: "calcule", dateDebut: null, montantsAnnuels: null, sources, taux, repartition: "variable", ...extra });

function modele(type: "activite" | "scenario", lignes: LigneStrategique[], extra: Partial<ModeleStrategique> = {}): ModeleStrategique {
  return {
    id: uid(),
    type,
    nom: type === "activite" ? "Activité actuelle" : "Espagne",
    actif: true,
    statut: type === "activite" ? "planifie" : "en_execution",
    lignes,
    emprunts: [],
    bfr: null,
    position: 0,
    ...(type === "activite" ? { originesRetirees: [] } : {}),
    ...extra,
  };
}

/** Activité actuelle : CA France, CA Espagne, COGS Espagne = 30 % du CA Espagne ; un scénario Espagne vide. */
function cas() {
  const france = ligne("entree", { libelle: "CA France", montantsAnnuels: { "2027": 1_000_000, "2028": 1_100_000 } });
  const espagne = ligne("entree", { libelle: "CA Espagne", montantsAnnuels: { "2027": 200_000, "2028": 300_000 }, croissance: null, ponderations: [5, 5, 5, 10, 10, 10, 5, 5, 10, 10, 10, 15] });
  const cogs = calculee("sortie", surLignes([espagne.id]), 30, { libelle: "COGS Espagne", etage: "gross_margin" });
  const activite = modele("activite", [france, espagne, cogs]);
  const scenario = modele("scenario", [], { nom: "Espagne" });
  return { france, espagne, cogs, activite, scenario };
}

const pnl = (modeles: ModeleStrategique[], annee = 2028) => {
  const p = pnlLongTerme(calculerEntreprise(modeles, FIN), [annee]);
  const v = (cle: string) => p.lignes.find((l) => l.cle === cle)!.valeurs[annee];
  return { ca: v("ca"), margeBrute: v("marge_brute"), ebitda: v("ebitda_solde") };
};
const appliquer = (modeles: ModeleStrategique[], a: ReturnType<typeof analyserTransfert>) =>
  modeles.map((m) => (m.id === a.resultat!.source.id ? a.resultat!.source : m.id === a.resultat!.destination.id ? a.resultat!.destination : m));

describe("C. Activité actuelle → scénario", () => {
  test("CA Espagne et COGS Espagne proposés ensemble, déplacés (pas copiés), identifiants conservés, comptés une fois", () => {
    const { espagne, cogs, activite, scenario } = cas();
    const modeles = [activite, scenario];
    assert.deepEqual(selectionInitiale(activite, espagne.id), [espagne.id, cogs.id]);
    const a = analyserTransfert(modeles, activite.id, scenario.id, [espagne.id, cogs.id]);
    assert.deepEqual(a.blocages, []);
    const { source, destination } = a.resultat!;
    assert.deepEqual(source.lignes.map((l) => l.libelle), ["CA France"]);
    assert.deepEqual(destination.lignes.map((l) => l.id), [espagne.id, cogs.id]);
    assert.equal(destination.lignes[0].cible, "aucune"); // nouvelle source de CA, montants inchangés
    assert.deepEqual(destination.lignes[1].sources, surLignes([espagne.id])); // la dépendance suit
    // Scénario actif : même CA, même marge, même EBITDA — l'impact direct n'est compté qu'une fois.
    assert.deepEqual(pnl(appliquer(modeles, a)), pnl(modeles));
    assert.equal(pnl(appliquer(modeles, a)).ca, 1_400_000);
  });
});

describe("D. Scénario → Activité actuelle", () => {
  test("charge annuelle et ligne calculée sur un CA de l'Activité actuelle : même base, mêmes montants", () => {
    const { france, activite } = cas();
    const equipe = ligne("sortie", { libelle: "Équipe Espagne", montantsAnnuels: { "2027": 80_000, "2028": 90_000 } });
    const royalties = calculee("sortie", surLignes([france.id], "activite"), 5, { libelle: "Royalties France" });
    const scenario = modele("scenario", [equipe, royalties]);
    const modeles = [activite, scenario];
    const a = analyserTransfert(modeles, scenario.id, activite.id, [equipe.id, royalties.id]);
    assert.deepEqual(a.blocages, []);
    const arrivee = a.resultat!.destination.lignes.find((l) => l.id === royalties.id)!;
    assert.deepEqual(arrivee.sources, { type: "lignes", ids: [france.id], perimetre: "modele", inclureScenarios: false });
    assert.equal(a.resultat!.source.lignes.length, 0);
    assert.deepEqual(pnl(appliquer(modeles, a)), pnl(modeles));
  });
});

describe("E. Scénario → scénario", () => {
  test("une modification de CA garde sa cible ; résultat identique si les deux scénarios sont actifs", () => {
    const { france, activite } = cas();
    const hausse = ligne("entree", { libelle: "Hausse France", montantsAnnuels: { "2028": 50_000 }, dateDebut: "2027-01-01", cible: { type: "lignes", ids: [france.id], profil: "cible" } });
    const s1 = modele("scenario", [hausse], { nom: "Prix" });
    const s2 = modele("scenario", [], { nom: "Nouveau produit" });
    const modeles = [activite, s1, s2];
    const a = analyserTransfert(modeles, s1.id, s2.id, [hausse.id]);
    assert.deepEqual(a.blocages, []);
    assert.deepEqual(a.resultat!.destination.lignes[0].cible, hausse.cible);
    assert.deepEqual(pnl(appliquer(modeles, a)), pnl(modeles));
  });
});

describe("F. Vers un scénario inactif", () => {
  test("avertissement explicite ; la ligne cesse d'être projetée (c'est attendu)", () => {
    const { espagne, cogs, activite } = cas();
    const inactif = modele("scenario", [], { nom: "Espagne", actif: false });
    const modeles = [activite, inactif];
    const a = analyserTransfert(modeles, activite.id, inactif.id, [espagne.id, cogs.id]);
    assert.ok(a.avertissements.includes(MESSAGE_SCENARIO_INACTIF));
    const apres = pnl(appliquer(modeles, a));
    assert.equal(apres.ca, 1_100_000);
    assert.equal(apres.margeBrute, 1_100_000); // COGS Espagne parti avec son CA
  });
});

describe("G. Conservation des paramètres", () => {
  test("libellé, montants, croissance, saisonnalité, étage, dates, référence Futur : intacts", () => {
    const origine = { type: "charge_fixe" as const, id: "11111111-1111-4111-8111-111111111111", empreinte: '{"m":1}' };
    const loyer = ligne("sortie", {
      libelle: "Loyer Madrid",
      modeMontants: "croissance",
      croissance: { anneeReference: 2027, montantReference: 60_000, mode: "composee", taux: { "2028": 2, "2029": 3 } },
      montantsAnnuels: { "2027": 60_000, "2028": 61_200, "2029": 63_036 },
      ponderations: [10, 10, 10, 5, 5, 5, 10, 10, 10, 5, 10, 10],
      dateDebut: "2027-03-15",
      dateFin: "2030-06-15",
      etage: "contribution_margin",
      origine,
    });
    const activite = modele("activite", [loyer]);
    const scenario = modele("scenario", []);
    const a = analyserTransfert([activite, scenario], activite.id, scenario.id, [loyer.id]);
    const arrivee = a.resultat!.destination.lignes[0];
    for (const cle of ["id", "libelle", "direction", "mode", "modeMontants", "croissance", "ponderations", "dateDebut", "dateFin", "etage", "origine"] as const) {
      assert.deepEqual(arrivee[cle], loyer[cle], cle);
    }
  });
});

describe("H. Dépendances entre périmètres (conservées)", () => {
  test("COGS seul : déplacé, sa base est seulement proposée ; il suit le CA Espagne resté dans l'Activité actuelle", () => {
    const { espagne, cogs, activite, scenario } = cas();
    const avant = pnl([activite, scenario]);
    const seul = analyserTransfert([activite, scenario], activite.id, scenario.id, [cogs.id]);
    assert.ok(seul.resultat);
    assert.deepEqual(seul.proposees.map((p) => p.id), [espagne.id]);
    assert.match(seul.avertissements.join(" "), /recalculées selon les scénarios actifs/);
    assert.deepEqual(pnl(appliquer([activite, scenario], seul)), avant);
  });

  test("CA Espagne seul : COGS Espagne proposé (jamais ajouté en silence) ; s'il reste, il suit l'activation", () => {
    const { espagne, cogs, activite, scenario } = cas();
    const a = analyserTransfert([activite, scenario], activite.id, scenario.id, [espagne.id]);
    assert.ok(a.resultat);
    assert.deepEqual(a.proposees.map((p) => p.id), [cogs.id]);
    const apres = appliquer([activite, scenario], a);
    assert.deepEqual(pnl(apres), pnl([activite, scenario]));
    const inactif = apres.map((m) => (m.id === scenario.id ? { ...m, actif: false } : m));
    assert.equal(pnl(inactif).ca, 1_100_000);
    assert.equal(pnl(inactif).margeBrute, 1_100_000); // COGS Espagne retombe à zéro avec sa base
  });

  test("répartition identique à une autre ligne : la référence suit", () => {
    const { espagne, activite, scenario } = cas();
    const commissions = ligne("sortie", { libelle: "Commissions", repartitionRef: espagne.id });
    activite.lignes.push(commissions);
    assert.ok(selectionInitiale(activite, commissions.id).includes(espagne.id));
  });

  test("charge partagée entre deux CA : jamais déplacée d'office, elle reste et suit les deux bases", () => {
    const { france, espagne, cogs, activite, scenario } = cas();
    const logistique = calculee("sortie", surLignes([france.id, espagne.id]), 5, { libelle: "Logistique" });
    activite.lignes.push(logistique);
    assert.ok(!selectionInitiale(activite, espagne.id).includes(logistique.id));
    const a = analyserTransfert([activite, scenario], activite.id, scenario.id, [espagne.id, cogs.id]);
    assert.ok(a.resultat);
    assert.ok(a.resultat.source.lignes.some((l) => l.id === logistique.id));
    assert.ok(!a.proposees.some((p) => p.id === logistique.id));
    assert.deepEqual(pnl(appliquer([activite, scenario], a)), pnl([activite, scenario]));
  });

  test("BFR global calculé sur la ligne : il reste et la suit", () => {
    const { espagne, cogs, activite, scenario } = cas();
    activite.bfr = { sources: surLignes([espagne.id]), taux: 15, initial: null };
    const a = analyserTransfert([activite, scenario], activite.id, scenario.id, [espagne.id, cogs.id]);
    assert.ok(a.resultat);
    assert.deepEqual(a.resultat.source.bfr?.sources, surLignes([espagne.id]));
    assert.match(a.avertissements.join(" "), /recalculées/);
  });
});

describe("I. Blocages (incompatibilités réelles)", () => {
  test("ligne modifiée par un autre scénario : bloqué (pas de référence orpheline)", () => {
    const { espagne, cogs, activite, scenario } = cas();
    const prix = modele("scenario", [ligne("entree", { libelle: "Prix Espagne", montantsAnnuels: { "2028": 10_000 }, cible: { type: "lignes", ids: [espagne.id], profil: "cible" } })], { nom: "Prix" });
    const a = analyserTransfert([activite, scenario, prix], activite.id, scenario.id, [espagne.id, cogs.id]);
    assert.equal(a.resultat, null);
    assert.match(a.blocages[0], /Prix Espagne/);
  });

  test("variation de CA de scénario vers l'Activité actuelle : jamais convertie en montant", () => {
    const { france, activite } = cas();
    const hausse = ligne("entree", { libelle: "Hausse", montantsAnnuels: { "2028": 50_000 }, cible: { type: "lignes", ids: [france.id], profil: "cible" } });
    const s = modele("scenario", [hausse]);
    const a = analyserTransfert([activite, s], s.id, activite.id, [hausse.id]);
    assert.equal(a.resultat, null);
    assert.match(a.blocages[0], /variation/);
  });

  test("ligne calculée sur le CA total du modèle : sa base changerait, bloqué", () => {
    const { activite, scenario } = cas();
    const ga = calculee("sortie", { type: "ca_total", ids: [], perimetre: "modele", inclureScenarios: false }, 10, { libelle: "G&A" });
    activite.lignes.push(ga);
    const a = analyserTransfert([activite, scenario], activite.id, scenario.id, [ga.id]);
    assert.equal(a.resultat, null);
    assert.match(a.blocages[0], /CA total/);
  });

  test("économie négative de scénario vers l'Activité actuelle : refusée par la validation", () => {
    const { activite } = cas();
    const economie = ligne("sortie", { libelle: "Suppression poste", montantsAnnuels: { "2028": -40_000 } });
    const s = modele("scenario", [economie]);
    const a = analyserTransfert([activite, s], s.id, activite.id, [economie.id]);
    assert.equal(a.resultat, null);
    assert.match(a.blocages[0], /montant 2028 invalide/);
  });

  test("même modèle, ligne inconnue : refusé", () => {
    const { espagne, activite, scenario } = cas();
    assert.equal(analyserTransfert([activite, scenario], activite.id, activite.id, [espagne.id]).resultat, null);
    assert.equal(analyserTransfert([activite, scenario], activite.id, scenario.id, [uid()]).resultat, null);
  });
});

describe("J. Atomicité", () => {
  test("transfert bloqué : aucun modèle produit, entrées non modifiées", () => {
    const { espagne, activite, scenario } = cas();
    const prix = modele("scenario", [ligne("entree", { libelle: "Prix Espagne", montantsAnnuels: { "2028": 10_000 }, cible: { type: "lignes", ids: [espagne.id], profil: "cible" } })], { nom: "Prix" });
    const avant = JSON.stringify([activite, scenario, prix]);
    const a = analyserTransfert([activite, scenario, prix], activite.id, scenario.id, [espagne.id]);
    assert.equal(a.resultat, null);
    assert.equal(JSON.stringify([activite, scenario, prix]), avant);
  });

  test("transfert réussi : les entrées ne sont pas modifiées non plus (deux nouveaux modèles)", () => {
    const { espagne, cogs, activite, scenario } = cas();
    const avant = JSON.stringify([activite, scenario]);
    assert.ok(analyserTransfert([activite, scenario], activite.id, scenario.id, [espagne.id, cogs.id]).resultat);
    assert.equal(JSON.stringify([activite, scenario]), avant);
  });
});

describe("K. Ligne issue de Futur déplacée", () => {
  const charge = (extra: Partial<ChargeFixe>): ChargeFixe => ({ id: uid(), libelle: "Charge", montant: 0, datePrevue: "2026-12-05", recurrence: "mensuel", dateFin: null, modeMontant: "fixe", tauxCalcul: null, sourceCalculId: null, sourceCalculType: null, aCouper: false, etagePnlManuel: null, ...extra });
  const donnees: DonneesFutur = { chargesFixes: [charge({ libelle: "Loyer", montant: 5000 }), charge({ libelle: "Logiciels", montant: 800 })], rentreesRegulieres: [] };
  const options = { dateDepart: DEPART, annees: ANNEES, nouvelId: uid };

  test("vers un scénario : jamais recréée dans l'Activité actuelle à l'actualisation ; retour possible sans doublon", () => {
    const { lignes } = convertirSources(sourcesFutur(donnees), { ...options, donnees, lignesExistantes: [] });
    const activite = modele("activite", lignes);
    const scenario = modele("scenario", []);
    const loyer = lignes.find((l) => l.libelle === "Loyer")!;
    const aller = analyserTransfert([activite, scenario], activite.id, scenario.id, [loyer.id]);
    const activiteApres = aller.resultat!.source;
    assert.deepEqual(aller.resultat!.destination.lignes[0].origine, loyer.origine);
    assert.deepEqual(etatFutur(activiteApres, donnees, options).nouvelles, []); // pas de recréation
    // Retour : la ligne revient avec sa référence, plus de retrait, aucune nouveauté ni doublon.
    const retour = analyserTransfert([activiteApres, aller.resultat!.destination], scenario.id, activite.id, [loyer.id]);
    const activiteRetour = retour.resultat!.destination;
    assert.deepEqual(activiteRetour.originesRetirees, []);
    assert.equal(activiteRetour.lignes.filter((l) => l.origine?.id === loyer.origine!.id).length, 1);
    assert.deepEqual(etatFutur(activiteRetour, donnees, options).nouvelles, []);
  });

  test("retour bloqué si la source a été reprise entre-temps dans l'Activité actuelle", () => {
    const { lignes } = convertirSources(sourcesFutur(donnees), { ...options, donnees, lignesExistantes: [] });
    const loyer = lignes.find((l) => l.libelle === "Loyer")!;
    const activite = modele("activite", lignes);
    const scenario = modele("scenario", [{ ...loyer, id: uid() }]);
    const a = analyserTransfert([activite, scenario], scenario.id, activite.id, [scenario.lignes[0].id]);
    assert.equal(a.resultat, null);
    assert.match(a.blocages[0], /déjà reprise/);
  });
});
