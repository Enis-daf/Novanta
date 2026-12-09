import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { construireClasseurLongTerme, controlesAudit, nomFichierExportLongTerme, type FluxTactique } from "./strategieExport";
import { projectionStrategique } from "./strategieConsolidation";
import { pnlLongTerme } from "./strategiePnl";
import { anneesProjection, indicateursAnnuels } from "./strategieIndicateurs";
import type { LigneStrategique, ModeleStrategique } from "./strategieMoteur";

// Export Excel d'audit du Long terme (brief « Export Excel d'audit et harmonisation UX », tests A à P).
// Les vérifications portent sur le FICHIER relu (writeBuffer → load), pas seulement sur les données.

let compteur = 0;
const uid = () => `00000000-0000-4000-e000-${String(++compteur).padStart(12, "0")}`;
const ans = (v: number) => Object.fromEntries([2026, 2027, 2028, 2029, 2030, 2031].map((a) => [String(a), v]));
const sur = (ids: string[]) => ({ type: "lignes" as const, ids, perimetre: "modele" as const, inclureScenarios: true });

function ligne(direction: "entree" | "sortie", extra: Partial<LigneStrategique> = {}): LigneStrategique {
  return {
    id: uid(),
    direction,
    libelle: "Ligne",
    mode: "annuel",
    nature: direction === "entree" ? "ca" : null,
    dateDebut: "2026-01-10",
    dateFin: null,
    modeMontants: "saisie",
    montantsAnnuels: ans(100_000),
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

/** Cas proche du réel : BFR initial 375 000 €, cible 20 % du CA supply ; un scénario actif avec emprunt, un inactif. */
function cas() {
  const france = ligne("entree", { libelle: "CA France", montantsAnnuels: ans(1_200_000) });
  const supply = ligne("entree", { libelle: "CA supply", montantsAnnuels: ans(600_000) });
  const cogs = ligne("sortie", { libelle: "COGS supply", mode: "calcule", montantsAnnuels: null, dateDebut: null, sources: sur([supply.id]), taux: 40, repartition: "variable", etage: "gross_margin" });
  const salaires = ligne("sortie", { libelle: "Salaires", montantsAnnuels: ans(700_000) });
  const tva = ligne("sortie", { libelle: "TVA décaissée", mode: "calcule", montantsAnnuels: null, dateDebut: null, sources: sur([france.id, supply.id]), taux: 5, repartition: "variable", etage: "extra_pnl" });
  const activite: ModeleStrategique = { id: uid(), type: "activite", nom: "Activité actuelle", actif: true, statut: "planifie", lignes: [france, supply, cogs, salaires, tva], emprunts: [], bfr: { sources: sur([supply.id]), taux: 20, initial: 375_000 }, position: 0, originesRetirees: [] };
  const espagne = ligne("entree", { libelle: "CA Espagne", montantsAnnuels: ans(200_000), dateDebut: "2027-09-10" });
  const equipe = ligne("sortie", { libelle: "Équipe Espagne", montantsAnnuels: ans(80_000), dateDebut: "2027-09-10" });
  const scenario: ModeleStrategique = { id: uid(), type: "scenario", nom: "Espagne", actif: true, statut: "en_execution", lignes: [espagne, equipe], emprunts: [{ id: uid(), libelle: "Prêt BPI", montant: 150_000, dateVersement: "2027-10-01", tauxAnnuel: 4, dureeMois: 36, differeMois: 6 }], bfr: null, position: 1 };
  const inactif: ModeleStrategique = { id: uid(), type: "scenario", nom: "Allemagne", actif: false, statut: "en_execution", lignes: [ligne("entree", { libelle: "CA Allemagne" })], emprunts: [], bfr: null, position: 2 };
  const flux: FluxTactique[] = [
    { date: "2026-12-15", montant: 90_000, source: "facture_client", libelle: "FC-101" },
    { date: "2027-01-05", montant: -60_000, source: "charge_fixe", libelle: "Salaires" },
    { date: "2027-02-05", montant: -60_000, source: "charge_fixe", libelle: "Salaires" },
    { date: "2027-03-20", montant: 120_000, source: "rentree_reguliere", libelle: "Abonnements" },
    { date: "2027-04-02", montant: 50_000, source: "financement", libelle: "Prêt rebond" },
    { date: "2027-06-06", montant: -15_000, source: "autre_depense", libelle: "Salon" },
    { date: "2027-06-20", montant: 999_999, source: "facture_client", libelle: "Après le relais (ignorée)" },
  ];
  return { france, supply, cogs, salaires, tva, espagne, equipe, activite, scenario, inactif, modeles: [activite, scenario, inactif], flux };
}

const PARAMS = { soldeInitial: 200_000, dateDepart: "2026-12-09", horizonMois: 60, maintenant: new Date("2026-12-09T10:00:00Z") };

async function fichier(modeles: ModeleStrategique[], flux: FluxTactique[]) {
  const { classeur, donnees } = construireClasseurLongTerme({ ...PARAMS, fluxTactiques: flux, modeles });
  const buffer = await classeur.xlsx.writeBuffer();
  const relu = new ExcelJS.Workbook();
  await relu.xlsx.load(buffer as ArrayBuffer);
  return { relu, donnees, taille: (buffer as ArrayBuffer).byteLength };
}

const texte = (v: ExcelJS.CellValue) => String(v ?? "").trim();
const valeur = (v: ExcelJS.CellValue): number | null => {
  if (typeof v === "number") return v;
  if (v && typeof v === "object" && "formula" in v) return typeof v.result === "number" ? v.result : 0;
  return null;
};
function ligneDe(ws: ExcelJS.Worksheet, libelle: string, occurrence = 0): ExcelJS.Row {
  const trouvees: ExcelJS.Row[] = [];
  ws.eachRow((r) => {
    if (texte(r.getCell(1).value) === libelle) trouvees.push(r);
  });
  assert.ok(trouvees[occurrence], `ligne « ${libelle} » absente de « ${ws.name} »`);
  return trouvees[occurrence];
}
function colonne(ws: ExcelJS.Worksheet, entete: string): number {
  const valeurs = ws.getRow(1).values as ExcelJS.CellValue[];
  const i = valeurs.findIndex((v) => texte(v) === entete);
  assert.ok(i > 0, `colonne « ${entete} » absente de « ${ws.name} »`);
  return i;
}
const cellule = (ws: ExcelJS.Worksheet, libelle: string, entete: string, occurrence = 0) => valeur(ligneDe(ws, libelle, occurrence).getCell(colonne(ws, entete)).value);

describe("Export Excel d'audit du Long terme", () => {
  test("A. fichier .xlsx valide, relu sans erreur, sept onglets, nom de fichier", async () => {
    const c = cas();
    const { relu, taille } = await fichier(c.modeles, c.flux);
    assert.ok(taille > 5_000);
    assert.deepEqual(relu.worksheets.map((w) => w.name), ["P&L mensuel", "Trésorerie mensuelle", "EBITDA vers cash", "BFR", "Hypothèses", "Scénarios", "Contrôles"]);
    assert.equal(nomFichierExportLongTerme("2026-12-09"), "Novanta_Long_terme_2026-12-09.xlsx");
    const pnl = relu.getWorksheet("P&L mensuel")!;
    assert.equal(pnl.views[0].state, "frozen");
  });

  test("B / J. tous les mois de l'horizon ; mois et années partiels explicites", async () => {
    const c = cas();
    const { relu, donnees } = await fichier(c.modeles, c.flux);
    const ws = relu.getWorksheet("Trésorerie mensuelle")!;
    // 72 mois civils (2026 → 2031) + 6 totaux annuels.
    assert.equal(donnees.mois.length, 72);
    for (const m of donnees.projection.mois) assert.notEqual(cellule(ws, "Trésorerie finale (moteur)", `${["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."][Number(m.cle.slice(5)) - 1]} ${m.cle.slice(0, 4)}`), null);
    assert.equal(donnees.projection.mois.length, 60);
    // Avant la date de départ et après la fin d'horizon : indisponible (cellule vide), jamais inventé.
    assert.equal(cellule(ws, "Trésorerie finale (moteur)", "nov. 2026"), null);
    assert.equal(cellule(ws, "Trésorerie finale (moteur)", "déc. 2031"), null);
    assert.equal(texte(ligneDe(ws, "Couverture").getCell(colonne(ws, "nov. 2026")).value), "Hors projection");
  });

  test("C / D. CA et EBITDA annuels = P&L affiché, au centime ; somme des mois = total annuel", async () => {
    const c = cas();
    const { relu, donnees } = await fichier(c.modeles, c.flux);
    const projection = projectionStrategique({ ...PARAMS, fluxTactiques: c.flux, modeles: c.modeles });
    const affiche = pnlLongTerme(projection.entreprise, anneesProjection(projection));
    const ws = relu.getWorksheet("P&L mensuel")!;
    for (const annee of affiche.annees) {
      assert.equal(cellule(ws, "Chiffre d'affaires total", `Total ${annee}`), affiche.lignes.find((l) => l.cle === "ca")!.valeurs[annee]);
      assert.equal(cellule(ws, "EBITDA", `Total ${annee}`), affiche.lignes.find((l) => l.cle === "ebitda_solde")!.valeurs[annee]);
    }
    assert.equal(cellule(ws, "Chiffre d'affaires total", "Total 2028"), 2_000_000);
    assert.ok(controlesAudit(donnees).every((x) => x.ecart === 0));
    // Taux annuel = agrégats annuels (jamais une moyenne des taux mensuels).
    assert.equal(cellule(ws, "Taux d'EBITDA", "Total 2027"), affiche.lignes.find((l) => l.cle === "ebitda_solde")!.ratios![2027]);
  });

  test("E. trésorerie de fin d'année = histogramme Cash en banque ; jamais une somme de soldes", async () => {
    const c = cas();
    const { relu } = await fichier(c.modeles, c.flux);
    const projection = projectionStrategique({ ...PARAMS, fluxTactiques: c.flux, modeles: c.modeles });
    const indicateurs = indicateursAnnuels(projection, pnlLongTerme(projection.entreprise, anneesProjection(projection)));
    const ws = relu.getWorksheet("Trésorerie mensuelle")!;
    for (const i of indicateurs) assert.equal(cellule(ws, "Trésorerie finale (moteur)", `Total ${i.annee}`), i.cash);
    assert.equal(cellule(ws, "Trésorerie finale (moteur)", "Total 2027"), cellule(ws, "Trésorerie finale (moteur)", "déc. 2027"));
  });

  test("F / G. montants négatifs conservés (nombres natifs) ; lignes calculées et dépendances identifiables", async () => {
    const c = cas();
    const { relu } = await fichier(c.modeles, c.flux);
    const ws = relu.getWorksheet("P&L mensuel")!;
    assert.equal(cellule(ws, "COGS supply", "mars 2028"), -20_000);
    const r = ligneDe(ws, "COGS supply");
    assert.equal(texte(r.getCell(colonne(ws, "Origine")).value), "Activité actuelle");
    assert.match(texte(r.getCell(colonne(ws, "Calcul")).value), /Calculée : 40 % × CA supply/);
    assert.equal(texte(r.getCell(colonne(ws, "Identifiant")).value), c.cogs.id);
    assert.equal(texte(ligneDe(ws, "CA Espagne — Espagne").getCell(colonne(ws, "Origine")).value), "Scénario « Espagne »");
    // Aucun montant en texte (« 425 k€ ») dans les colonnes de mois.
    ws.eachRow((row, n) => {
      if (n <= 2) return;
      row.eachCell((cell, i) => {
        if (i > 4 && typeof cell.value === "string") assert.fail(`texte en colonne de montants : ${cell.value}`);
      });
    });
  });

  test("H. BFR exhaustif : 375 000 € de départ, cible 20 % du CA supply, théorique / injecté", async () => {
    const c = cas();
    const { relu } = await fichier(c.modeles, c.flux);
    const ws = relu.getWorksheet("BFR")!;
    assert.equal(cellule(ws, "BFR initial renseigné", "janv. 2027"), 375_000);
    assert.equal(cellule(ws, "Base de CA effectivement utilisée par le moteur", "mars 2027"), 50_000);
    assert.equal(cellule(ws, "Base annuelle retenue pour la cible", "Total 2027"), 600_000);
    assert.equal(cellule(ws, "BFR cible de l'année (taux × base annuelle)", "Total 2027"), 120_000);
    assert.equal(cellule(ws, "Coefficient de BFR", "Total 2027"), 0.2);
    // Libération de 255 000 € calculée en 2026, jamais injectée (avant le départ, puis fenêtre tactique).
    assert.equal(cellule(ws, "Impact cash théorique (−ΔBFR)", "Total 2026"), 255_000);
    assert.equal(cellule(ws, "Impact cash réellement injecté dans la projection", "Total 2026"), 0);
    assert.equal(cellule(ws, "Variation calculée mais non injectée", "Total 2026"), 255_000);
    assert.equal(cellule(ws, "BFR fin de mois", "Total 2026"), 120_000);
  });

  test("I. relais J+180 identifiable : date exacte, mois de relais à deux composantes", async () => {
    const c = cas();
    const { relu } = await fichier(c.modeles, c.flux);
    const ws = relu.getWorksheet("Trésorerie mensuelle")!;
    assert.match(texte(ligneDe(ws, "Couverture").getCell(colonne(ws, "juin 2027")).value), /Relais : Futur → 07\/06\/2027, puis Long terme/);
    assert.equal(cellule(ws, "Autre dépense — Salon", "juin 2027"), -15_000); // Futur, avant le relais
    assert.equal(cellule(ws, "CA France", "juin 2027"), 100_000); // Long terme, après le relais
    assert.equal(cellule(ws, "dont flux Futur (fenêtre tactique), total moteur", "juin 2027"), -15_000);
    // Le flux de Futur daté après le relais n'est pas compté.
    let ignore = false;
    ws.eachRow((r) => {
      if (texte(r.getCell(1).value).includes("Après le relais")) ignore = true;
    });
    assert.equal(ignore, false);
    const hyp = relu.getWorksheet("Hypothèses")!;
    assert.equal((ligneDe(hyp, "Relais tactique / Long terme (dernier jour de Futur)").getCell(2).value as Date).toISOString().slice(0, 10), "2027-06-07");
  });

  test("K. EBITDA vers cash : composantes justifiées, relais calculé (pas un résidu), écart visible", async () => {
    const c = cas();
    const { relu, donnees } = await fichier(c.modeles, c.flux);
    const ws = relu.getWorksheet("EBITDA vers cash")!;
    // Décembre 2026 : Futur 90 000 − hypothèses remplacées (EBITDA 71 666,67 + BFR 21 250 − TVA 7 500).
    assert.equal(cellule(ws, "+/− Ajustement du relais tactique / Long terme", "déc. 2026"), 4_583.33);
    assert.equal(cellule(ws, "+ EBITDA", "déc. 2026"), 71_666.67);
    assert.equal(cellule(ws, "+/− Variation du BFR", "déc. 2026"), 21_250);
    const reconstituee = ligneDe(ws, "= Trésorerie finale reconstituée").getCell(colonne(ws, "juil. 2027")).value as ExcelJS.CellFormulaValue;
    assert.match(reconstituee.formula, /^[A-Z]+\d+\+/);
    const ecart = ligneDe(ws, "Écart résiduel inexpliqué (moteur − reconstituée)").getCell(colonne(ws, "juil. 2027")).value as ExcelJS.CellFormulaValue;
    assert.ok(ecart.formula, "l'écart est une formule vérifiable");
    // Écart résiduel = flux des lignes du P&L − EBITDA (rien n'est forcé à zéro) : ici, 0 au centime.
    const MOIS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
    for (const m of donnees.projection.mois) {
      const col = `${MOIS[Number(m.cle.slice(5)) - 1]} ${m.cle.slice(0, 4)}`;
      const flux = cellule(ws, "Encaissements − décaissements des lignes du P&L (flux du moteur)", col)!;
      const ebitda = cellule(ws, "EBITDA du P&L", col)!;
      const residuel = cellule(ws, "Écart résiduel inexpliqué (moteur − reconstituée)", col)!;
      assert.equal(Math.round((flux - ebitda) * 100) / 100, residuel, col);
    }
    assert.equal(cellule(ws, "+/− Ajustement du relais tactique / Long terme", "Total 2027"), -285_833.33);
  });

  test("K bis. anomalie moteur rendue visible, sans correction : variation de CA (%) datée, rattachée avant ses bornes", async () => {
    // lib/strategieMoteur.ts::calculerModele → calculeeRepartie : borner(attribuer(...)). La hausse de
    // 10 % du CA France « à partir de 2028 » est rattachée à l'Activité actuelle AVANT l'application
    // de sa date de début : le P&L la compte dès 2026, la trésorerie seulement à partir de 2028.
    // À mettre à jour quand le moteur sera corrigé (décision métier en attente).
    const c = cas();
    const hausse = ligne("entree", { libelle: "Hausse prix France", mode: "calcule", montantsAnnuels: null, dateDebut: "2028-01-10", sources: { type: "lignes", ids: [c.france.id], perimetre: "activite", inclureScenarios: false }, taux: 10, repartition: "variable", cible: { type: "lignes", ids: [c.france.id], profil: "cible" } });
    const prix: ModeleStrategique = { ...c.scenario, id: uid(), nom: "Prix", lignes: [hausse], emprunts: [] };
    const { relu } = await fichier([c.activite, prix], c.flux);
    const pnl = relu.getWorksheet("P&L mensuel")!;
    assert.equal(cellule(pnl, "CA France", "mars 2027"), 110_000);
    const pont = relu.getWorksheet("EBITDA vers cash")!;
    assert.equal(cellule(pont, "Écart résiduel inexpliqué (moteur − reconstituée)", "juil. 2027"), -10_000);
    assert.equal(cellule(pont, "Écart résiduel inexpliqué (moteur − reconstituée)", "mars 2028"), 0);
  });

  test("L. activer / désactiver un scénario modifie l'export ; inactif identifié", async () => {
    const c = cas();
    const avec = await fichier(c.modeles, c.flux);
    const sans = await fichier([c.activite, { ...c.scenario, actif: false }, c.inactif], c.flux);
    const pnlAvec = avec.relu.getWorksheet("P&L mensuel")!;
    const pnlSans = sans.relu.getWorksheet("P&L mensuel")!;
    assert.equal(cellule(pnlAvec, "Chiffre d'affaires total", "Total 2028"), 2_000_000);
    assert.equal(cellule(pnlSans, "Chiffre d'affaires total", "Total 2028"), 1_800_000);
    const sc = avec.relu.getWorksheet("Scénarios")!;
    let inactif = false;
    sc.eachRow((r) => {
      if (/Allemagne.*INACTIF/.test(texte(r.getCell(1).value))) inactif = true;
    });
    assert.ok(inactif);
    assert.equal(cellule(sc, "Impact sur l'EBITDA", "Total 2028"), 120_000);
    assert.equal(cellule(sc, "Nouvelles lignes de CA du scénario", "Total 2028"), 200_000);
  });

  test("M / N. aucune donnée modifiée ; seules les lignes fournies (société courante) figurent", async () => {
    const c = cas();
    const avant = JSON.stringify(c.modeles);
    const { relu } = await fichier(c.modeles, c.flux);
    assert.equal(JSON.stringify(c.modeles), avant);
    const ids = new Set(c.modeles.flatMap((m) => m.lignes.map((l) => l.id)));
    const hyp = relu.getWorksheet("Hypothèses")!;
    hyp.eachRow((r) => {
      const v = texte(r.getCell(1).value);
      if (/^[0-9a-f-]{36}$/.test(v)) assert.ok(ids.has(v));
    });
  });

  test("O. accès : export généré dans la vue Long terme seulement, rendue sous l'offre Pilotage", () => {
    const page = readFileSync(join(process.cwd(), "app/page.tsx"), "utf8");
    assert.match(page, /droitsStrategie\?\.autorise \? \(\s*<StrategieVue/);
    const vue = readFileSync(join(process.cwd(), "components/StrategieVue.tsx"), "utf8");
    assert.ok(vue.includes('await import("@/lib/strategieExport")'));
    assert.equal(vue.split("Exporter Excel").length - 1, 1, "un seul bouton d'export");
    // Dans l'en-tête du module, hors du bloc Évolution : visible même quand l'évolution est repliée.
    const entete = vue.slice(vue.indexOf('<div className="strategie-entete">'), vue.indexOf('<div className="strategie-kpis">'));
    assert.ok(entete.includes("Exporter Excel"));
  });

  test("P. ordre identique des sélecteurs : libellé, étage P&L, type de calcul, déplacer, supprimer", () => {
    const fiche = readFileSync(join(process.cwd(), "components/StrategieFiche.tsx"), "utf8");
    const tete = fiche.slice(fiche.indexOf('<div className="strategie-ligne__tete">'), fiche.indexOf("{deplacement?.ligneId === ligne.id && panneauDeplacement(ligne)}"));
    const position = (motif: string) => {
      const i = tete.indexOf(motif);
      assert.ok(i >= 0, motif);
      return i;
    };
    const libelle = position('aria-label="Libellé"');
    const nature = position("aria-label=\"Nature de l'entrée\"");
    const etage = position('aria-label="Étage P&L"');
    const type = position('aria-label="Type de ligne"');
    const deplacer = position("Déplacer vers…");
    const supprimer = position('className="btn-remove"');
    assert.ok(libelle < nature && libelle < etage);
    assert.ok(nature < type && etage < type);
    assert.ok(type < deplacer && deplacer < supprimer);
  });
});
