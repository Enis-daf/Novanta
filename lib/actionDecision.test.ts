import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  ChantierSource,
  debutFenetrePasse,
  decompteStatuts,
  deplacerElement,
  DossierDecision,
  dossierDeRevision,
  dossierVide,
  ElementDossier,
  erreurValidation,
  evaluerCritere,
  formatEvolution,
  formatValeurLecture,
  libelleCritere,
  LectureElement,
  lireDossier,
  lireElement,
  lirePhotographieDecision,
  periodesChoisissables,
  photographierDecision,
  preparationSuivi,
  SourceElement,
  SourcesDecision,
  statutSuggere,
} from "./actionDecision";
import { DonneesPasse, SANS_REFERENCE, suivreKpi } from "./actionChantier";
import type { ResultatProjectionCash } from "./cash-engine";
import { EXERCICE_PAR_DEFAUT } from "./fiscalPeriods";
import { indexerMappings, MappingCategorie } from "./pastCategoryMapping";
import { PastTransactionStockee } from "./pastTransactions";

const AXE = "axe";
const AUJOURDHUI = "2026-12-07";

function mapping(id: string, pnlStage: MappingCategorie["pnlStage"]): MappingCategorie {
  return { sourceCategoryId: id, sourceCategoryName: id, sourceGroupId: AXE, pnlStage, vatRate: 0 };
}

let compteur = 0;
function tx(date: string, amount: number, categorie: string): PastTransactionStockee {
  compteur += 1;
  return {
    id: `t${compteur}`,
    sourceType: "pennylane",
    transactionDate: date,
    label: "",
    amount,
    currency: "EUR",
    affectations: [{ groupId: AXE, categoryId: categorie, categoryName: categorie, weight: 1 }],
  };
}

const mappings = indexerMappings([mapping("ca", "revenue"), mapping("achats", "gross_margin"), mapping("pub", "contribution_margin"), mapping("loyer", "ebitda")]);

// Scénario de recette (valeurs illustratives, uniquement dans ce test) : en novembre 2026, 85 000 €
// d'encaissements, des coûts directs en hausse de 12 % sur octobre, 18 % de marge contributive et
// 42 % de poids des coûts de structure.
function mois(m: string, ca: number, achats: number, pub: number, loyer: number) {
  return [tx(`${m}-05`, ca, "ca"), tx(`${m}-10`, -achats, "achats"), tx(`${m}-15`, -pub, "pub"), tx(`${m}-20`, -loyer, "loyer")];
}
const TRANSACTIONS = [...mois("2026-10", 90_000, 40_000, 20_000, 35_000), ...mois("2026-11", 85_000, 44_800, 24_900, 35_700), tx("2026-12-03", 10_000, "ca")];

function donnees(transactions: PastTransactionStockee[], extra: Partial<DonneesPasse> = {}): DonneesPasse {
  const premiere = transactions.map((t) => t.transactionDate).sort()[0] ?? null;
  return { transactions, axeId: AXE, mappings, ajustements: [], premiereOperation: premiere, situationsBfr: [], ...extra };
}

// Projection : passage sous zéro le 10 février 2027.
function projection(): ResultatProjectionCash {
  const serie = [];
  const debut = new Date(2026, 11, 7);
  for (let i = 0; i <= 90; i++) {
    const d = new Date(debut);
    d.setDate(d.getDate() + i);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    serie.push({ date: iso, solde: iso >= "2027-02-10" ? -12_000 : 40_000 });
  }
  return { serie, soldeJ90: -12_000, pointBas: -12_000, dateDuPointBas: "2027-02-10", datePassageSousZero: "2027-02-10" };
}

function sources(extra: Partial<SourcesDecision> = {}): SourcesDecision {
  return {
    aujourdhui: AUJOURDHUI,
    exercice: EXERCICE_PAR_DEFAUT,
    droits: { passe: true, bfr: true, futur: true, delaiClients: true, delaiFournisseurs: true },
    passe: { donnees: donnees(TRANSACTIONS), axeAConfigurer: false },
    passeErreur: null,
    futur: { resultat: projection(), soldeInitial: 40_000, dateDepart: AUJOURDHUI, horizonJours: 90, lignes: [{ libelle: "Charges fixes", nombre: 4 }], origineSolde: null },
    futurErreur: null,
    chantiers: [],
    ...extra,
  };
}

const pnl = (cle: Extract<SourceElement, { type: "passe_pnl" }>["cle"], comparaison: "aucune" | "precedente" | "n_1" = "aucune"): SourceElement => ({
  type: "passe_pnl",
  cle,
  typePeriode: "month",
  periodeDebut: "2026-11-01",
  comparaison,
});

function element(id: string, source: SourceElement, extra: Partial<ElementDossier> = {}): ElementDossier {
  return { id, source, critere: null, reponse: null, statut: "non_evalue", commentaire: "", ...extra };
}

describe("Lecture des éléments — mêmes calculs que Passé et Futur", () => {
  test("chiffres du P&L du mois dernier, à l'euro", () => {
    const s = sources();
    const ca = lireElement(pnl("encaissements"), s);
    assert.equal(ca.valeur, 85_000);
    assert.equal(ca.unite, "eur");
    assert.equal(ca.periode?.libelle, "Novembre 2026");
    assert.equal(ca.provisoire, false);
    assert.equal(formatValeurLecture(ca), "85 000 €");
    assert.equal(lireElement(pnl("taux_marge_contributive"), s).valeur, 18);
    assert.equal(lireElement(pnl("poids_couts_structure"), s).valeur, 42);
    assert.equal(lireElement(pnl("couts_structure"), s).valeur, 35_700);
    assert.equal(lireElement(pnl("marge_contributive"), s).valeur, 15_300);
  });

  test("évolution des coûts directs vs mois précédent : +12 %", () => {
    const cogs = lireElement(pnl("couts_directs", "precedente"), sources());
    assert.equal(cogs.valeur, 44_800);
    assert.equal(cogs.comparaison?.valeur, 40_000);
    assert.equal(cogs.comparaison?.evolution, 12);
    assert.equal(cogs.comparaison?.uniteEvolution, "pct");
    assert.match(cogs.comparaison!.libelle, /Mois précédent \(Octobre 2026\)/);
    assert.equal(formatEvolution(12, "pct"), "+12,0 %");
  });

  test("un taux se compare en points", () => {
    const mc = lireElement(pnl("taux_marge_contributive", "precedente"), sources());
    // Octobre : (90 − 40 − 20) / 90 = 33,33 % ; novembre 18 % → −15,33 pts.
    assert.equal(mc.comparaison?.uniteEvolution, "pts");
    assert.ok(Math.abs((mc.comparaison!.evolution as number) + 15.3333) < 0.001);
  });

  test("période en cours : provisoire et dit comme tel", () => {
    const enCours = lireElement({ ...pnl("encaissements"), periodeDebut: "2026-12-01" } as SourceElement, sources());
    assert.equal(enCours.valeur, 10_000);
    assert.equal(enCours.provisoire, true);
    assert.match(enCours.avertissements[0], /provisoire/);
  });

  test("série des douze derniers mois : un mois sans donnée reste vide, jamais zéro", () => {
    const ca = lireElement(pnl("encaissements"), sources());
    assert.equal(ca.serie?.points.length, 12);
    assert.equal(ca.serie?.points[0].valeur, null);
    assert.equal(ca.serie?.points[11].valeur, 85_000);
  });

  test("données manquantes : valeur absente et raison, jamais 0", () => {
    const sansHistorique = lireElement(pnl("encaissements"), sources({ passe: { donnees: donnees([]), axeAConfigurer: false } }));
    assert.equal(sansHistorique.valeur, null);
    assert.match(sansHistorique.raison!, /Aucune transaction/);

    const avantHistorique = lireElement({ ...pnl("encaissements"), periodeDebut: "2025-06-01" } as SourceElement, sources());
    assert.equal(avantHistorique.valeur, null);
    assert.match(avantHistorique.raison!, /historique commence/);

    const futur = lireElement({ ...pnl("encaissements"), periodeDebut: "2027-01-01" } as SourceElement, sources());
    assert.equal(futur.valeur, null);

    const axe = lireElement(pnl("encaissements"), sources({ passe: { donnees: donnees(TRANSACTIONS), axeAConfigurer: true } }));
    assert.equal(axe.valeur, null);
    assert.match(axe.raison!, /axes analytiques/);

    const comparaisonVide = lireElement({ ...pnl("encaissements", "n_1") }, sources());
    assert.equal(comparaisonVide.comparaison?.valeur, null);
    assert.equal(comparaisonVide.comparaison?.evolution, null);
    assert.ok(comparaisonVide.comparaison?.raison);
  });

  test("droits de l'offre : un élément non inclus n'est jamais lu", () => {
    const s = sources({ droits: { passe: true, bfr: false, futur: false, delaiClients: false, delaiFournisseurs: false } });
    const proj = lireElement({ type: "futur_projection", cle: "rupture" }, s);
    assert.equal(proj.disponible, false);
    assert.equal(proj.valeurTexte, null);
    assert.match(proj.raison!, /offre/);
    assert.equal(lireElement({ type: "passe_bfr", comparaison: "aucune" }, s).disponible, false);
  });

  test("projection : rupture datée, point bas, paramètres et courbe", () => {
    const rupture = lireElement({ type: "futur_projection", cle: "rupture" }, sources());
    assert.equal(rupture.unite, "date");
    assert.equal(rupture.valeurTexte, "10 févr. 2027");
    assert.ok(rupture.parametres.some((p) => p.libelle === "Solde de départ"));
    assert.equal(rupture.serie?.forme, "courbe");
    assert.equal(lireElement({ type: "futur_projection", cle: "point_bas" }, sources()).valeur, -12_000);
    const jamais = lireElement({ type: "futur_projection", cle: "point_bas" }, sources({ futur: null }));
    assert.equal(jamais.disponible, false);
    assert.match(jamais.raison!, /pas encore réalisée/);
  });

  test("BFR : aucune situation validée → pas de valeur", () => {
    const bfr = lireElement({ type: "passe_bfr", comparaison: "precedente" }, sources());
    assert.equal(bfr.valeur, null);
    assert.match(bfr.raison!, /Aucune situation BFR validée/);
    const avec = lireElement(
      { type: "passe_bfr", comparaison: "precedente" },
      sources({ passe: { donnees: donnees(TRANSACTIONS, { situationsBfr: [{ date: "2026-10-31", bfr: 50_000 }, { date: "2026-11-30", bfr: 60_000 }] }), axeAConfigurer: false } })
    );
    assert.equal(avec.valeur, 60_000);
    assert.equal(avec.comparaison?.evolution, 20);
  });

  test("indicateur d'un chantier : lu dans son suivi ; chantier supprimé → indisponible", () => {
    const kpi = { id: "k1", position: 1 as const, cle: "encaissements" as const, nomPersonnalise: null, unitePersonnalisee: null, sens: "up" as const, reference: SANS_REFERENCE, cible: 300_000 };
    const suivi = suivreKpi(kpi, { periode: { debut: "2026-10-01", fin: "2026-12-31" } }, donnees(TRANSACTIONS), [], AUJOURDHUI);
    const chantier: ChantierSource = { id: "c1", titre: "Prix", statut: "active", clotureLe: null, libellePeriode: "T4 2026", suivis: [suivi] };
    const lu = lireElement({ type: "action_chantier", initiativeId: "c1", kpiId: "k1" }, sources({ chantiers: [chantier] }));
    assert.equal(lu.valeur, 185_000);
    assert.equal(lu.provisoire, true);
    const supprime = lireElement({ type: "action_chantier", initiativeId: "c2", kpiId: "k1" }, sources({ chantiers: [chantier] }));
    assert.equal(supprime.disponible, false);
  });

  test("saisie libre : dite comme hors données Novanta", () => {
    const lu = lireElement({ type: "saisie_libre", nature: "risque", intitule: "Départ d'un client clé", valeur: "Probable au T1", origine: "Échange commercial" }, sources());
    assert.equal(lu.valeurTexte, "Probable au T1");
    assert.match(lu.avertissements[0], /ne provient pas des données de Novanta/);
  });
});

describe("Critères et statuts — l'utilisateur garde la main", () => {
  const s = sources();
  const ca = lireElement(pnl("encaissements"), s);
  const cogs = lireElement(pnl("couts_directs", "precedente"), s);

  test("seuils sur la valeur et sur l'évolution", () => {
    assert.equal(evaluerCritere({ type: "seuil", porte: "valeur", operateur: ">=", seuil: 100_000 }, null, ca), "non_satisfait");
    assert.equal(evaluerCritere({ type: "seuil", porte: "valeur", operateur: ">=", seuil: 85_000 }, null, ca), "satisfait");
    assert.equal(evaluerCritere({ type: "seuil", porte: "evolution", operateur: "<=", seuil: 3 }, null, cogs), "non_satisfait");
    assert.equal(evaluerCritere({ type: "seuil", porte: "evolution", operateur: "<=", seuil: 3 }, null, ca), "indetermine");
    assert.equal(libelleCritere({ type: "seuil", porte: "valeur", operateur: ">=", seuil: 100_000 }, ca), "Valeur ≥ 100 000 €");
    assert.equal(libelleCritere({ type: "seuil", porte: "evolution", operateur: "<=", seuil: 3 }, cogs), "Évolution ≤ +3 %");
  });

  test("valeur absente : critère non évaluable, jamais satisfait par défaut", () => {
    const vide: LectureElement = { ...ca, valeur: null };
    assert.equal(evaluerCritere({ type: "seuil", porte: "valeur", operateur: "<=", seuil: 1 }, null, vide), "indetermine");
  });

  test("seuil pas encore saisi : à compléter, jamais 0 par défaut, et bloquant à la validation", () => {
    const sansSeuil = { type: "seuil", porte: "valeur", operateur: ">=", seuil: null } as const;
    assert.equal(evaluerCritere(sansSeuil, null, ca), "a_completer");
    assert.equal(statutSuggere("a_completer"), null);
    assert.equal(libelleCritere(sansSeuil, ca), "Valeur ≥ (seuil à saisir)");
    const relu = lireDossier({ version: 1, elements: [{ id: "e1", source: pnl("encaissements"), critere: sansSeuil, statut: "non_evalue" }] });
    assert.deepEqual(relu.elements[0].critere, sansSeuil);
    const d: DossierDecision = { ...relu, decision: { retenue: "Agir", changement: "", justification: "Parce que.", reserves: "" } };
    assert.match(erreurValidation(d, new Map([["e1", ca]]), false)!, /seuil/);
  });

  test("qualitatif : la réponse de l'utilisateur", () => {
    assert.equal(evaluerCritere({ type: "qualitatif", texte: "Risque maîtrisé" }, "oui", ca), "satisfait");
    assert.equal(evaluerCritere({ type: "qualitatif", texte: "Risque maîtrisé" }, null, ca), "indetermine");
    assert.equal(evaluerCritere(null, null, ca), "sans_critere");
  });

  test("le statut n'est qu'une suggestion ; aucun score", () => {
    assert.equal(statutSuggere("non_satisfait"), "non_valide");
    assert.equal(statutSuggere("sans_critere"), null);
    assert.deepEqual(decompteStatuts(["non_valide", "non_valide", "valide_reserve"]), [
      { statut: "non_valide", libelle: "Non validé", nombre: 2 },
      { statut: "valide_reserve", libelle: "Validé avec réserve", nombre: 1 },
    ]);
  });
});

describe("Dossier et photographie", () => {
  function dossierScenario(): DossierDecision {
    return {
      ...dossierVide(),
      elements: [
        element("e1", pnl("encaissements"), { critere: { type: "seuil", porte: "valeur", operateur: ">=", seuil: 100_000 }, statut: "non_valide", commentaire: "Activité insuffisante." }),
        element("e2", pnl("couts_directs", "precedente"), { critere: { type: "seuil", porte: "evolution", operateur: "<=", seuil: 3 }, statut: "non_valide" }),
        element("e3", pnl("taux_marge_contributive"), { critere: { type: "seuil", porte: "valeur", operateur: ">=", seuil: 25 }, statut: "non_valide" }),
        element("e4", pnl("poids_couts_structure"), { critere: { type: "seuil", porte: "valeur", operateur: "<=", seuil: 35 }, statut: "valide_reserve", commentaire: "Loyer renégociable." }),
        element("e5", { type: "futur_projection", cle: "rupture" }, { critere: { type: "qualitatif", texte: "Aucune rupture sur l'horizon" }, reponse: "non", statut: "non_valide" }),
      ],
      decision: { retenue: "Restaurer la rentabilité", changement: "Hausse de prix de 6 % et renégociation fournisseurs", justification: "Réduire le risque de rupture en février.", reserves: "Revoir si le CA de janvier < 80 k€." },
    };
  }

  const lire = (dossier: DossierDecision, s: SourcesDecision) => new Map(dossier.elements.map((e) => [e.id, lireElement(e.source, s)]));
  const contexte = { organisation: "Société test", donneesLuesLe: "2026-12-07T10:00:00.000Z", decideur: { id: "u1", email: "dirigeant@test.local" }, chantier: null, revisesId: null, numero: 1 };

  test("plus de trois éléments, validation, et rien ne bouge quand les données sources changent", () => {
    const dossier = dossierScenario();
    const photo = photographierDecision(dossier, lire(dossier, sources()), contexte);
    assert.equal(photo.elements.length, 5);
    assert.equal(photo.elements[0].lecture.valeur, 85_000);
    assert.equal(photo.elements[0].resultat, "non_satisfait");
    assert.equal(photo.elements[4].lecture.valeurTexte, "10 févr. 2027");
    const stockee = JSON.parse(JSON.stringify(photo));

    // Les données évoluent : import d'une écriture rétroactive, nouvelle hypothèse de projection.
    const corrigees = [...TRANSACTIONS, tx("2026-11-28", 30_000, "ca")];
    const futurModifie = { ...sources().futur!, resultat: { ...projection(), datePassageSousZero: null, pointBas: 5_000 } };
    const nouvelles = sources({ passe: { donnees: donnees(corrigees), axeAConfigurer: false }, futur: futurModifie });
    assert.equal(lireElement(dossier.elements[0].source, nouvelles).valeur, 115_000);
    assert.match(lireElement(dossier.elements[4].source, nouvelles).valeurTexte!, /Aucune/);

    // La décision validée, relue, est inchangée.
    const relue = lirePhotographieDecision(stockee)!;
    assert.deepEqual(relue, photo);
    assert.equal(relue.elements[0].lecture.valeur, 85_000);
    assert.equal(relue.elements[4].lecture.valeurTexte, "10 févr. 2027");
    assert.equal(relue.decision.reserves, "Revoir si le CA de janvier < 80 k€.");
  });

  test("la photographie ne partage rien avec l'état de l'écran", () => {
    const dossier = dossierScenario();
    const lectures = lire(dossier, sources());
    const photo = photographierDecision(dossier, lectures, contexte);
    lectures.get("e1")!.valeur = 1;
    dossier.elements[0].commentaire = "modifié après coup";
    assert.equal(photo.elements[0].lecture.valeur, 85_000);
    assert.equal(photo.elements[0].commentaire, "Activité insuffisante.");
  });

  test("chantier lancé : la décision retenue est celle du chantier, jamais ressaisie", () => {
    const dossier = dossierScenario();
    const photo = photographierDecision(dossier, lire(dossier, sources()), {
      ...contexte,
      chantier: { id: "c1", titre: "Restaurer la marge", changement: "Tarifs +6 %", libellePeriode: "T1 2027", periode: { debut: "2027-01-01", fin: "2027-03-31" } },
    });
    assert.equal(photo.decision.retenue, "Restaurer la marge");
    assert.equal(photo.decision.changement, "Tarifs +6 %");
  });

  test("validation refusée tant que le dossier est incomplet", () => {
    const vide = dossierVide();
    assert.match(erreurValidation(vide, new Map(), false)!, /au moins un élément/);
    const d = dossierScenario();
    assert.equal(erreurValidation(d, lire(d, sources()), false), null);
    assert.match(erreurValidation(d, new Map(), false)!, /cours de lecture/);
    assert.match(erreurValidation({ ...d, decision: { ...d.decision, justification: " " } }, lire(d, sources()), false)!, /justification/);
    assert.throws(() => photographierDecision(vide, new Map(), contexte));
  });

  test("photographie illisible : jamais reconstituée", () => {
    assert.equal(lirePhotographieDecision(null), null);
    assert.equal(lirePhotographieDecision({ version: 2 }), null);
  });

  test("révision : nouvelle version reprenant éléments et évaluations", () => {
    const dossier = dossierScenario();
    const photo = photographierDecision(dossier, lire(dossier, sources()), contexte);
    const revision = dossierDeRevision(photo);
    assert.equal(revision.elements.length, 5);
    assert.equal(revision.elements[3].statut, "valide_reserve");
    assert.equal(revision.decision.justification, dossier.decision.justification);
  });

  test("dossier relu : champs illisibles ignorés, jamais inventés", () => {
    const d = lireDossier({ elements: [{ id: "a", source: { type: "inconnu" } }, { id: "b", source: pnl("encaissements"), statut: "bizarre", critere: { type: "seuil", seuil: "x" } }], decision: null });
    assert.equal(d.elements.length, 1);
    assert.equal(d.elements[0].statut, "non_evalue");
    assert.equal(d.elements[0].critere, null);
    assert.equal(d.decision.retenue, "");
  });

  test("réorganisation", () => {
    const els = dossierScenario().elements;
    assert.deepEqual(deplacerElement(els, "e2", -1).map((e) => e.id), ["e2", "e1", "e3", "e4", "e5"]);
    assert.equal(deplacerElement(els, "e1", -1), els);
  });
});

describe("Articulation avec le Suivi", () => {
  test("indicateurs réutilisables : catalogue commun (coûts compris), sans doublon ; un seuil n'est pas un objectif", () => {
    const prep = preparationSuivi(
      {
        elements: [
          element("a", pnl("couts_directs", "precedente"), { critere: { type: "seuil", porte: "evolution", operateur: "<=", seuil: 3 } }),
          element("b", pnl("taux_marge_contributive"), { critere: { type: "seuil", porte: "valeur", operateur: ">=", seuil: 25 } }),
          element("c", pnl("encaissements", "n_1"), { critere: { type: "seuil", porte: "evolution", operateur: ">=", seuil: 0 } }),
          element("d", { type: "passe_bfr", comparaison: "aucune" }),
          element("e", pnl("taux_marge_contributive")),
        ],
        decision: { retenue: " Restaurer ", changement: "Prix", justification: "", reserves: "" },
      },
      true
    );
    assert.deepEqual(prep.indicateurs, ["couts_directs", "taux_marge_contributive", "encaissements", "bfr"]);
    assert.deepEqual(prep.seuils, { taux_marge_contributive: { operateur: ">=", seuil: 25 } });
    assert.equal(prep.titre, "Restaurer");
  });
});

describe("Périodes et fenêtre de lecture", () => {
  test("périodes proposées : l'en cours puis les précédentes", () => {
    const mois = periodesChoisissables("month", AUJOURDHUI, EXERCICE_PAR_DEFAUT);
    assert.equal(mois[0].debut, "2026-12-01");
    assert.equal(mois[0].enCours, true);
    assert.equal(mois[1].debut, "2026-11-01");
    assert.equal(periodesChoisissables("quarter", AUJOURDHUI, EXERCICE_PAR_DEFAUT)[1].libelle, "T3 2026");
  });

  test("fenêtre : période, comparaison et douze mois de série", () => {
    assert.equal(debutFenetrePasse([element("a", pnl("encaissements", "n_1"))], EXERCICE_PAR_DEFAUT, AUJOURDHUI), "2025-11-01");
    assert.equal(debutFenetrePasse([element("a", { type: "futur_projection", cle: "rupture" })], EXERCICE_PAR_DEFAUT, AUJOURDHUI), null);
  });
});
