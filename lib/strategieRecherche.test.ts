import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { join } from "node:path";
import { filtrerLignes, libelleCorrespond, libelleResultats, lignesMaintenues, normaliserRecherche, rubriqueRepliee } from "./strategieRecherche";
import { construireClasseurLongTerme } from "./strategieExport";
import { projectionStrategique } from "./strategieConsolidation";
import { calculerModele, type DirectionLigne, type LigneStrategique, type ModeleStrategique } from "./strategieMoteur";
import { parseDateISO } from "./dates";

// Recherche dans les hypothèses du Long terme (brief « Diagnostic après export et recherche », tests A à Q).
// Règle absolue : filtre strictement visuel — aucun effet sur le calcul, l'enregistrement ou l'export.

let compteur = 0;
const uid = () => `00000000-0000-4000-f000-${String(++compteur).padStart(12, "0")}`;
const ans = (v: number) => Object.fromEntries([2026, 2027, 2028, 2029, 2030, 2031].map((a) => [String(a), v]));
const sur = (ids: string[]) => ({ type: "lignes" as const, ids, perimetre: "modele" as const, inclureScenarios: true });

function ligne(direction: DirectionLigne, libelle: string, extra: Partial<LigneStrategique> = {}): LigneStrategique {
  return {
    id: uid(),
    direction,
    libelle,
    mode: "annuel",
    nature: direction === "entree" ? "ca" : null,
    dateDebut: "2027-01-01",
    dateFin: null,
    modeMontants: "saisie",
    montantsAnnuels: ans(120_000),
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

/** Situation de base proche du réel (8 entrées, 9 sorties) et un scénario. */
function cas() {
  const supplyFr = ligne("entree", "CA supply France", { montantsAnnuels: ans(2_400_000) });
  const supplyEs = ligne("entree", "CA supply Espagne", { montantsAnnuels: ans(300_000) });
  const recFr = ligne("entree", "CA récurrent France", { mode: "calcule", montantsAnnuels: null, sources: sur([supplyFr.id]), taux: 30, decalage: "recurrent", repartition: "lissee", montantInitial: 500_000 });
  const recEs = ligne("entree", "CA Récurrent Espagne", { mode: "calcule", montantsAnnuels: null, sources: sur([supplyEs.id]), taux: 30, decalage: "recurrent", repartition: "lissee", montantInitial: 0 });
  const salaires = ligne("sortie", "Salaires (personnel à OCTOBRE 2026)", { montantsAnnuels: ans(600_000), dateDebut: "2026-01-01" });
  const entrees = [
    supplyFr,
    supplyEs,
    recFr,
    recEs,
    ligne("entree", "Subvention BPI", { nature: "autre" }),
    ligne("entree", "Crédit d'impôt recherche", { nature: "autre" }),
    ligne("entree", "Licences", {}),
  ];
  const sorties = [
    ligne("sortie", "COGS France", { mode: "calcule", montantsAnnuels: null, sources: sur([supplyFr.id]), taux: 50, repartition: "variable" }),
    ligne("sortie", "COGS Espagne", { mode: "calcule", montantsAnnuels: null, sources: sur([supplyEs.id]), taux: 50, repartition: "variable" }),
    salaires,
    ligne("sortie", "Salaires Espagne", { montantsAnnuels: ans(90_000) }),
    ligne("sortie", "Charges patronales", { mode: "calcule", montantsAnnuels: null, sources: sur([salaires.id]), taux: 75, decalage: "annee_suivante", repartition: "lissee", dateDebut: "2026-01-01" }),
    ligne("sortie", "TVA - décaissements", { mode: "calcule", montantsAnnuels: null, dateDebut: "2026-01-01", sources: { type: "ca_total", ids: [], perimetre: "modele", inclureScenarios: true }, taux: 20, decalage: "annee_suivante", repartition: "variable", etage: "extra_pnl" }),
    ligne("sortie", "Loyers et bureaux", { montantsAnnuels: ans(24_000) }),
    ligne("sortie", "Microsoft serveurs", { mode: "calcule", montantsAnnuels: null, sources: sur([recFr.id]), taux: 8.5, repartition: "lissee" }),
  ];
  const tvaEnc = ligne("entree", "TVA - encaissements", { nature: "autre", mode: "calcule", montantsAnnuels: null, sources: sur([sorties[0].id, sorties[6].id]), taux: 20, repartition: "variable" });
  const activite: ModeleStrategique = { id: uid(), type: "activite", nom: "Activité actuelle", actif: true, statut: "planifie", lignes: [...entrees, tvaEnc, ...sorties], emprunts: [], bfr: { sources: sur([supplyFr.id, supplyEs.id]), taux: 20, initial: 375_000 }, position: 0, originesRetirees: [] };
  const scenario: ModeleStrategique = {
    id: uid(),
    type: "scenario",
    nom: "Développement Espagne",
    actif: true,
    statut: "planifie",
    lignes: [ligne("entree", "CA additionnel Espagne", { cible: "aucune" }), ligne("sortie", "Équipe commerciale Espagne", { montantsAnnuels: ans(80_000) }), ligne("sortie", "Marketing", { montantsAnnuels: ans(30_000) })],
    emprunts: [],
    bfr: null,
    position: 1,
  };
  return { activite, scenario, modeles: [activite, scenario] };
}

const visibles = (lignes: LigneStrategique[], requete: string, direction: DirectionLigne) => {
  const r = filtrerLignes(lignes, requete).rubriques[direction];
  return lignes.filter((l) => r.visibles.has(l.id)).map((l) => l.libelle);
};

const source = (chemin: string) => readFileSync(join(__dirname, "..", chemin), "utf8");

describe("Recherche dans les hypothèses du Long terme", () => {
  const { activite, scenario, modeles } = cas();

  test("A. recherche d'une entrée", () => {
    assert.deepEqual(visibles(activite.lignes, "supply france", "entree"), ["CA supply France"]);
    assert.deepEqual(visibles(activite.lignes, "supply france", "sortie"), []);
  });

  test("B. recherche d'une sortie", () => {
    assert.deepEqual(visibles(activite.lignes, "loyers", "sortie"), ["Loyers et bureaux"]);
    assert.deepEqual(visibles(activite.lignes, "loyers", "entree"), []);
  });

  test("C. une requête retrouve à la fois des entrées et des sorties, chacune dans sa rubrique", () => {
    assert.deepEqual(visibles(activite.lignes, "espagne", "entree"), ["CA supply Espagne", "CA Récurrent Espagne"]);
    assert.deepEqual(visibles(activite.lignes, "espagne", "sortie"), ["COGS Espagne", "Salaires Espagne"]);
    assert.deepEqual(visibles(activite.lignes, "TVA", "entree"), ["TVA - encaissements"]);
    assert.deepEqual(visibles(activite.lignes, "TVA", "sortie"), ["TVA - décaissements"]);
    const etat = filtrerLignes(activite.lignes, "espagne");
    assert.equal(libelleResultats(etat.rubriques.entree), "2 résultats sur 8");
    assert.equal(libelleResultats(etat.rubriques.sortie), "2 résultats sur 8");
  });

  test("D. recherche partielle (début, milieu de mot)", () => {
    assert.deepEqual(visibles(activite.lignes, "patro", "sortie"), ["Charges patronales"]);
    assert.deepEqual(visibles(activite.lignes, "ervSUR", "sortie"), []);
    assert.deepEqual(visibles(activite.lignes, "erveur", "sortie"), ["Microsoft serveurs"]);
  });

  test("E. insensible à la casse ; espaces superflus tolérés", () => {
    assert.deepEqual(visibles(activite.lignes, "MICROSOFT", "sortie"), ["Microsoft serveurs"]);
    assert.deepEqual(visibles(activite.lignes, "  ca   supply  ", "entree"), ["CA supply France", "CA supply Espagne"]);
    assert.equal(normaliserRecherche("  Loyers\t et   bureaux "), "loyers et bureaux");
  });

  test("F. insensible aux accents (« recurrent » retrouve « Récurrent », « decaissements » « décaissements »)", () => {
    assert.deepEqual(visibles(activite.lignes, "recurrent", "entree"), ["CA récurrent France", "CA Récurrent Espagne"]);
    assert.deepEqual(visibles(activite.lignes, "decaissements", "sortie"), ["TVA - décaissements"]);
    assert.ok(libelleCorrespond("Équipe commerciale Espagne", "equipe"));
    assert.ok(libelleCorrespond("Credit", "crédit"));
  });

  test("G. recherche sans résultat : signalée, rubriques à zéro ; requête vide = tout afficher", () => {
    const etat = filtrerLignes(activite.lignes, "zzz introuvable");
    assert.equal(etat.aucunResultat, true);
    assert.equal(etat.rubriques.entree.resultats, 0);
    assert.equal(etat.rubriques.sortie.resultats, 0);
    const vide = filtrerLignes(activite.lignes, "   ");
    assert.equal(vide.active, false);
    assert.equal(vide.aucunResultat, false);
    assert.equal(vide.rubriques.entree.resultats + vide.rubriques.sortie.resultats, activite.lignes.length);
  });

  test("H. dépliage automatique des rubriques qui contiennent des résultats (même repliées avant)", () => {
    const replies = new Set<DirectionLigne>(["entree", "sortie"]);
    const etat = filtrerLignes(activite.lignes, "loyers");
    assert.equal(rubriqueRepliee("sortie", etat, replies, new Set()), false, "résultats : dépliée");
    assert.equal(rubriqueRepliee("entree", etat, replies, new Set()), true, "aucun résultat : reste fermée");
    // Repli demandé pendant la recherche : respecté, sans toucher à la préférence.
    assert.equal(rubriqueRepliee("sortie", etat, replies, new Set(["sortie"])), true);
  });

  test("I. effacer la recherche restaure l'état de repliement d'avant (préférence jamais modifiée)", () => {
    const replies = new Set<DirectionLigne>(["entree"]);
    const avant = [...replies];
    const pendant = filtrerLignes(activite.lignes, "espagne");
    assert.equal(rubriqueRepliee("entree", pendant, replies, new Set()), false);
    const apres = filtrerLignes(activite.lignes, "");
    assert.equal(rubriqueRepliee("entree", apres, replies, new Set(["sortie"])), true, "Entrées repliée comme avant");
    assert.equal(rubriqueRepliee("sortie", apres, replies, new Set(["sortie"])), false, "Sorties dépliée comme avant");
    assert.deepEqual([...replies], avant);
    // Fiche : le repli pendant la recherche vit dans un état distinct, remis à zéro à chaque requête.
    const fiche = source("components/StrategieFiche.tsx");
    assert.match(fiche, /filtre\.active \? setRepliesRecherche\(basculer\) : setReplies\(basculer\)/);
    assert.match(fiche, /setRecherche\(valeur\);\s*setRepliesRecherche\(new Set\(\)\)/);
  });

  test("J. une ligne filtrée modifiée (libellé compris) reste affichée jusqu'à la prochaine requête", () => {
    const lignes = activite.lignes;
    let etat = lignesMaintenues({ requete: "", lignes: [], ids: new Set() }, "loyers", lignes);
    const loyers = lignes.find((l) => l.libelle === "Loyers et bureaux")!;
    // L'utilisateur renomme la ligne : elle ne correspond plus à « loyers ».
    const renommees = lignes.map((l) => (l.id === loyers.id ? { ...l, libelle: "Bureaux Paris" } : l));
    etat = lignesMaintenues(etat, "loyers", renommees);
    const r = filtrerLignes(renommees, "loyers", etat.ids).rubriques.sortie;
    assert.ok(r.visibles.has(loyers.id), "toujours visible pendant la saisie");
    // Nouvelle requête : la ligne suit la règle normale.
    etat = lignesMaintenues(etat, "loyer", renommees);
    assert.equal(filtrerLignes(renommees, "loyer", etat.ids).rubriques.sortie.visibles.has(loyers.id), false);
    // Une ligne ajoutée pendant la recherche (libellé vide) est visible.
    const ajout = ligne("sortie", "");
    etat = lignesMaintenues(etat, "loyer", [...renommees, ajout]);
    assert.ok(filtrerLignes([...renommees, ajout], "loyer", etat.ids).rubriques.sortie.visibles.has(ajout.id));
  });

  test("K. modifications non enregistrées conservées : lignes masquées toujours montées, garde sur le modèle complet", () => {
    const fiche = source("components/StrategieFiche.tsx");
    // Toutes les lignes de la rubrique sont rendues ; la recherche ne fait que les masquer (hidden).
    assert.match(fiche, /lignesRubrique\.map\(\(l\) => editeurLigne\(l, !resultat\.visibles\.has\(l\.id\)\)\)/);
    assert.match(fiche, /className="strategie-ligne" hidden=\{masquee\}/);
    assert.match(source("app/globals.css"), /\.strategie-ligne\[hidden\] \{\s*display: none;/);
    // La protection compare le modèle complet ; la recherche n'écrit jamais dans le modèle.
    assert.match(fiche, /const modifie = useMemo\(\(\) => JSON\.stringify\(modele\) !== JSON\.stringify\(initial\)/);
    assert.doesNotMatch(fiche, /setModele\([^)]*filtre/);
    assert.doesNotMatch(fiche, /filtre\.rubriques\[[^\]]+\]\.visibles[^\n]*setModele/);
  });

  test("L. déplacement depuis les résultats : l'action reste dans la ligne, sur le modèle complet", () => {
    const fiche = source("components/StrategieFiche.tsx");
    const editeur = fiche.slice(fiche.indexOf("const editeurLigne = "), fiche.indexOf("// Recherche : lignes affichées par rubrique"));
    assert.match(editeur, /Déplacer vers/);
    assert.match(fiche, /analyserTransfert\([^)]*modele/);
    assert.doesNotMatch(fiche, /analyserTransfert\([^)]*filtre/);
  });

  test("M / N. même barre, même filtre dans la Situation de base et dans un scénario", () => {
    assert.deepEqual(visibles(scenario.lignes, "espagne", "entree"), ["CA additionnel Espagne"]);
    assert.deepEqual(visibles(scenario.lignes, "espagne", "sortie"), ["Équipe commerciale Espagne"]);
    const fiche = source("components/StrategieFiche.tsx");
    const barre = fiche.indexOf('placeholder="Rechercher une entrée ou une sortie..."');
    assert.ok(barre > 0);
    // Placée au-dessus des rubriques, hors de tout bloc réservé à un type de modèle ou repliable.
    assert.ok(barre < fiche.indexOf('{section("entree", "Entrées"'));
    const avant = fiche.slice(fiche.lastIndexOf("</section>", barre), barre);
    assert.doesNotMatch(avant, /estScenario \?|hidden=/);
    assert.equal((fiche.match(/<BarreRecherche /g) ?? []).length, 1, "une seule barre pour Entrées et Sorties");
  });

  test("O. recherche réinitialisée au changement de modèle (fiche remontée : clé = identifiant)", () => {
    assert.match(source("components/StrategieVue.tsx"), /<StrategieFiche\s+key=\{ouvert\.id\}/);
    assert.match(source("components/StrategieFiche.tsx"), /const \[recherche, setRecherche\] = useState\(""\)/);
  });

  test("P. invariance absolue du moteur avant, pendant et après une recherche", () => {
    const geler = <T,>(o: T): T => {
      if (o && typeof o === "object") {
        Object.values(o as object).forEach(geler);
        Object.freeze(o);
      }
      return o;
    };
    const fin = parseDateISO("2031-12-31");
    const params = { soldeInitial: 194_824, dateDepart: "2026-12-09", horizonMois: 60, fluxTactiques: [] };
    const avant = JSON.stringify({ a: calculerModele(activite, { fin }), p: projectionStrategique({ ...params, modeles } as never) });
    geler(modeles);
    for (const requete of ["espagne", "TVA", "zzz introuvable", "", "  "]) {
      for (const m of modeles) {
        let etat = lignesMaintenues({ requete: "", lignes: [], ids: new Set() }, requete, m.lignes);
        etat = lignesMaintenues(etat, requete, m.lignes);
        filtrerLignes(m.lignes, requete, etat.ids);
      }
      const pendant = JSON.stringify({ a: calculerModele(activite, { fin }), p: projectionStrategique({ ...params, modeles } as never) });
      assert.equal(pendant, avant, `requête « ${requete} »`);
    }
    // La fiche calcule toujours sur `modele` complet, jamais sur un résultat de filtre.
    const fiche = source("components/StrategieFiche.tsx");
    assert.doesNotMatch(fiche, /(projectionStrategique|analyserScenario|pnlLongTerme|validerModele|calculerModele)\([^)]*filtre/);
  });

  test("Q. export Excel identique avec ou sans recherche active (hors horodatage)", async () => {
    const params = { soldeInitial: 194_824, dateDepart: "2026-12-09", horizonMois: 60, fluxTactiques: [], modeles, maintenant: new Date("2026-12-09T10:00:00Z") };
    const exporter = async () => {
      const { classeur } = construireClasseurLongTerme(params);
      classeur.created = classeur.modified = new Date("2026-12-09T10:00:00Z");
      return Buffer.from((await classeur.xlsx.writeBuffer()) as ArrayBuffer);
    };
    const sans = await exporter();
    filtrerLignes(activite.lignes, "zzz introuvable");
    filtrerLignes(scenario.lignes, "espagne");
    const avec = await exporter();
    // Contenu relu feuille par feuille : valeurs, formules, formats (le fichier, pas les données).
    const contenu = async (b: Buffer) => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(b as unknown as ArrayBuffer);
      const feuilles: unknown[] = [];
      wb.eachSheet((ws) => {
        const cellules: unknown[] = [];
        ws.eachRow({ includeEmpty: true }, (r, n) => r.eachCell({ includeEmpty: true }, (c, k) => cellules.push([n, k, c.value, c.numFmt ?? null])));
        feuilles.push([ws.name, ws.rowCount, ws.columnCount, cellules]);
      });
      return JSON.stringify(feuilles);
    };
    assert.ok((await contenu(sans)).length > 10_000, "export non vide");
    assert.deepEqual(await contenu(avec), await contenu(sans));
    // L'export part des modèles enregistrés (vue), jamais de la fiche filtrée.
    const vue = source("components/StrategieVue.tsx");
    // P&L continu : le P&L hybride affiché (hybride) est exporté ; jamais l'état de la recherche.
    assert.match(vue, /genererExportLongTerme\(\{ soldeInitial, dateDepart, horizonMois: horizon, fluxTactiques, modeles, hybride \}\)/);
    assert.doesNotMatch(vue, /strategieRecherche/);
  });
});
