import ExcelJS from "exceljs";
import { todayISO } from "./dates";
import { LIBELLE_A_CLASSER, GROUPES_ETAGE } from "./futurPnl";
import type { SourceFlux } from "./cash-engine";
import {
  analyserScenario,
  dateFrontiere,
  FluxDate,
  fluxModelesRetenus,
  ProjectionStrategique,
  projectionStrategique,
  ResultatEntreprise,
} from "./strategieConsolidation";
import { FluxStrategique, LigneStrategique, ModeleStrategique, moisEffet, montantAnnuelLigne, niveauBfrResultat, ResultatModele, Serie } from "./strategieMoteur";
import { effetsSurActivite, PnlLongTerme, pnlLongTerme, pnlLongTermeMensuel } from "./strategiePnl";
import { anneesProjection, indicateursAnnuels } from "./strategieIndicateurs";
import { composerPnlHybride, LIBELLES_SOURCE_MOIS, PnlHybrideEntrees } from "./pnlHybride";

// Export Excel d'AUDIT du Long terme (vue Évolution). Source unique : les résultats du moteur réel —
// projectionStrategique (trésorerie, frontière J+180), pnlLongTerme / pnlLongTermeMensuel (même
// calcul, par année ou par mois), flux des modèles (FluxStrategique), BFR exposé par le moteur
// (ResultatModele.bfr), analyserScenario / effetsSurActivite (avec / sans). Rien n'est recalculé :
// ce module trie, additionne des flux déjà calculés et les range en onglets. Il ne corrige rien :
// un écart du moteur reste visible (onglet « EBITDA vers cash », ligne « Écart résiduel »).

export interface FluxTactique extends FluxDate {
  source?: SourceFlux | string;
  libelle?: string;
}

export interface ParametresExportLongTerme {
  soldeInitial: number;
  dateDepart: string;
  horizonMois: number;
  fluxTactiques: FluxTactique[];
  modeles: ModeleStrategique[];
  // P&L continu (année en cours : Passé + Futur), exactement celui de la vue ; absent : 100 % Long terme.
  hybride?: PnlHybrideEntrees | null;
  maintenant?: Date;
}

const FMT_EUR = '#,##0.00 "€";-#,##0.00 "€"';
const FMT_PCT = "0.0%";
const FMT_DATE = "dd/mm/yyyy";
const GRIS = "FFF2F2F2";
const GRIS_ANNEE = "FFE8E8E8";
const HACHURE = "FFFAFAFA";
const MOIS_COURTS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

const LIBELLES_SOURCE: Record<string, string> = {
  facture_client: "Facture client",
  facture_previsionnelle: "Facture prévisionnelle",
  facture_fournisseur: "Facture fournisseur",
  financement: "Financement",
  charge_fixe: "Charge fixe",
  autre_depense: "Autre dépense",
  rentree_reguliere: "Rentrée régulière",
};

const arrondir = (n: number) => Math.round(n * 100) / 100;
const nomModele = (m: ModeleStrategique) => (m.type === "activite" ? "Activité actuelle" : `Scénario « ${m.nom.trim() || "sans nom"} »`);
const nomLigne = (l: LigneStrategique) => l.libelle.trim() || "(sans libellé)";
const dateExcel = (iso: string) => new Date(`${iso}T00:00:00Z`);
const libelleMois = (cle: string) => `${MOIS_COURTS[Number(cle.slice(5, 7)) - 1]} ${cle.slice(0, 4)}`;
const jourMois = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

// ------------------------------------------------------------------------------------------------
// Données du moteur
// ------------------------------------------------------------------------------------------------

/** Tout ce que le moteur a calculé pour l'écran, plus les vues mensuelles du même calcul. */
export interface DonneesAudit {
  params: ParametresExportLongTerme;
  projection: ProjectionStrategique; // exactement celle de la vue (mêmes paramètres)
  pnlAnnuel: PnlLongTerme; // exactement celui de la vue (P&L continu)
  pnlMensuel: PnlLongTerme; // même calcul, par mois (clés AAAAMM)
  pnlModeleAnnuel: PnlLongTerme; // hypothèses Long terme seules (sous-jacentes), toutes années
  pnlModeleMensuel: PnlLongTerme;
  hybride: PnlHybrideEntrees | null;
  pnlReferenceMensuel: PnlLongTerme; // Activité actuelle sans aucun scénario (effets indirects)
  annees: number[];
  mois: string[]; // mois civils complets des années du P&L
  moisProjetes: Set<string>; // mois de la grille de trésorerie
  frontiere: string;
  finHorizon: string;
  retenus: FluxStrategique[]; // flux des modèles retenus par la matrice (trésorerie)
  contributeurs: ResultatModele[];
  lignes: Map<string, { ligne: LigneStrategique; modele: ModeleStrategique }>;
}

export function donneesAudit(params: ParametresExportLongTerme): DonneesAudit {
  const projection = projectionStrategique({ soldeInitial: params.soldeInitial, dateDepart: params.dateDepart, horizonMois: params.horizonMois, fluxTactiques: params.fluxTactiques, modeles: params.modeles });
  const annees = anneesProjection(projection);
  const mois = annees.flatMap((a) => Array.from({ length: 12 }, (_, i) => `${a}-${String(i + 1).padStart(2, "0")}`));
  const entreprise = projection.entreprise;
  const reference: ResultatEntreprise = { activite: entreprise.activiteReference, activiteReference: entreprise.activiteReference, scenarios: new Map(), anomalies: [] };
  const finHorizon = projection.mois[projection.mois.length - 1].fin;
  const lignes = new Map<string, { ligne: LigneStrategique; modele: ModeleStrategique }>();
  for (const m of params.modeles) for (const l of m.lignes) lignes.set(l.id, { ligne: l, modele: m });
  const hybride = params.hybride ?? null;
  const pnlModeleAnnuel = pnlLongTerme(entreprise, annees);
  const pnlModeleMensuel = pnlLongTermeMensuel(entreprise, mois);
  return {
    params,
    projection,
    pnlAnnuel: composerPnlHybride(pnlModeleAnnuel, hybride),
    pnlMensuel: composerPnlHybride(pnlModeleMensuel, hybride, true),
    pnlModeleAnnuel,
    pnlModeleMensuel,
    hybride,
    pnlReferenceMensuel: pnlLongTermeMensuel(reference, mois),
    annees,
    mois,
    moisProjetes: new Set(projection.mois.map((m) => m.cle)),
    frontiere: dateFrontiere(params.dateDepart),
    finHorizon,
    retenus: fluxModelesRetenus(params.modeles, params.dateDepart, finHorizon, {}, entreprise),
    contributeurs: [...(entreprise.activite ? [entreprise.activite] : []), ...entreprise.scenarios.values()],
    lignes,
  };
}

const cleAAAAMM = (cle: string) => Number(cle.replace("-", ""));

/** Catégorie d'un flux de modèle pour le pont EBITDA → cash (selon la ligne qui le porte). */
type CategorieFlux = "pnl" | "a_classer" | "extra_pnl" | "financing" | "autres_entrees" | "bfr" | "emprunt_versement" | "emprunt_capital" | "emprunt_interets";

function categorieFlux(f: FluxStrategique, lignes: DonneesAudit["lignes"]): CategorieFlux {
  if (f.nature === "bfr" || f.nature === "emprunt_versement" || f.nature === "emprunt_capital" || f.nature === "emprunt_interets") return f.nature;
  const ligne = lignes.get(f.origineId)?.ligne;
  if (f.nature === "entree") return f.ca ? "pnl" : "autres_entrees";
  const etage = ligne?.etage ?? null;
  if (etage === null) return "a_classer";
  if (etage === "extra_pnl") return "extra_pnl";
  if (etage === "financing") return "financing";
  return "pnl";
}

function parMois<T>(elements: T[], date: (e: T) => string, montant: (e: T) => number, filtre: (e: T) => boolean = () => true): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of elements) {
    if (!filtre(e)) continue;
    const cle = date(e).slice(0, 7);
    m.set(cle, (m.get(cle) ?? 0) + montant(e));
  }
  return m;
}

/** Somme des points d'une série par mois (montant économique). */
function serieParMois(serie: Serie): Map<string, number> {
  return parMois(serie.points, (p) => p.date, (p) => p.montant);
}

// ------------------------------------------------------------------------------------------------
// Feuille mensuelle : colonnes fixes, mois, total annuel intercalé après décembre
// ------------------------------------------------------------------------------------------------

type ModeAnnuel = "somme" | "debut" | "fin" | "aucun";
type Style = "detail" | "sous_total" | "total" | "marge" | "ebitda" | "taux" | "stock" | "info";

interface SpecLigne {
  libelle: string;
  fixes?: (string | null)[];
  mois: (cle: string) => number | null | undefined; // null : donnée indisponible (cellule vide hachurée)
  annee?: (annee: number) => number | null | undefined; // explicite (P&L annuel) ; sinon selon `annuel`
  annuel?: ModeAnnuel;
  format?: "eur" | "pct";
  style?: Style;
  niveau?: number; // retrait du libellé
}

class FeuilleMensuelle {
  readonly feuille: ExcelJS.Worksheet;
  private readonly nbFixes: number;
  private readonly colonnes: ({ type: "mois"; cle: string } | { type: "annee"; annee: number })[] = [];
  private lignesEntete = 0;

  constructor(classeur: ExcelJS.Workbook, nom: string, entetesFixes: string[], mois: string[], couverture?: (cle: string) => string) {
    this.nbFixes = entetesFixes.length;
    for (let i = 0; i < mois.length; i++) {
      this.colonnes.push({ type: "mois", cle: mois[i] });
      if (i === mois.length - 1 || mois[i + 1].slice(0, 4) !== mois[i].slice(0, 4)) this.colonnes.push({ type: "annee", annee: Number(mois[i].slice(0, 4)) });
    }
    this.feuille = classeur.addWorksheet(nom);
    const entete = this.feuille.addRow([...entetesFixes, ...this.colonnes.map((c) => (c.type === "mois" ? libelleMois(c.cle) : `Total ${c.annee}`))]);
    entete.font = { bold: true };
    this.lignesEntete = 1;
    if (couverture) {
      const r = this.feuille.addRow([...entetesFixes.map((_, i) => (i === 0 ? "Couverture" : null)), ...this.colonnes.map((c) => (c.type === "mois" ? couverture(c.cle) : null))]);
      r.font = { italic: true, size: 9, color: { argb: "FF666666" } };
      this.lignesEntete = 2;
    }
    this.colonnes.forEach((c, i) => {
      const col = this.feuille.getColumn(this.nbFixes + 1 + i);
      col.width = c.type === "annee" ? 16 : 14;
      if (c.type === "annee") for (let r = 1; r <= this.lignesEntete; r++) this.feuille.getCell(r, this.nbFixes + 1 + i).fill = remplissage(GRIS_ANNEE);
    });
    this.feuille.getColumn(1).width = 46;
    for (let i = 2; i <= this.nbFixes; i++) this.feuille.getColumn(i).width = 28;
    this.feuille.views = [{ state: "frozen", xSplit: 1, ySplit: this.lignesEntete }];
  }

  vide() {
    this.feuille.addRow([]);
  }

  section(libelle: string) {
    const r = this.feuille.addRow([libelle]);
    r.font = { bold: true, size: 11 };
    return r.number;
  }

  note(texte: string) {
    const r = this.feuille.addRow([texte]);
    r.font = { italic: true, size: 9, color: { argb: "FF666666" } };
  }

  /** Ajoute une ligne et renvoie son numéro. Valeurs numériques natives, précision complète. */
  ligne(spec: SpecLigne): number {
    const fixes = [`${"   ".repeat(spec.niveau ?? 0)}${spec.libelle}`, ...(spec.fixes ?? [])];
    while (fixes.length < this.nbFixes) fixes.push(null);
    const valeursMois = new Map<string, number | null>();
    const cellules = this.colonnes.map((c) => {
      if (c.type === "mois") {
        const v = spec.mois(c.cle);
        const val = v === undefined ? 0 : v;
        valeursMois.set(c.cle, val);
        return val;
      }
      if (spec.annee) {
        const v = spec.annee(c.annee);
        return v === undefined ? 0 : v;
      }
      const duMois = [...valeursMois].filter(([cle, v]) => cle.startsWith(`${c.annee}-`) && v !== null).map(([, v]) => v as number);
      const mode = spec.annuel ?? "somme";
      if (mode === "aucun" || duMois.length === 0) return null;
      if (mode === "debut") return duMois[0];
      if (mode === "fin") return duMois[duMois.length - 1];
      return arrondir(duMois.reduce((a, b) => a + b, 0));
    });
    const r = this.feuille.addRow([...fixes, ...cellules]);
    const fmt = spec.format === "pct" ? FMT_PCT : FMT_EUR;
    this.colonnes.forEach((c, i) => {
      const cell = r.getCell(this.nbFixes + 1 + i);
      cell.numFmt = fmt;
      if (cellules[i] === null && c.type === "mois") cell.fill = remplissage(HACHURE);
      if (c.type === "annee") {
        cell.fill = remplissage(GRIS_ANNEE);
        cell.font = { bold: true };
      }
    });
    const style = spec.style ?? "detail";
    if (style === "marge" || style === "taux" || style === "ebitda") {
      for (let i = 1; i <= this.nbFixes + this.colonnes.length; i++) if (this.colonnes[i - this.nbFixes - 1]?.type !== "annee") r.getCell(i).fill = remplissage(GRIS);
    }
    if (style === "total" || style === "marge" || style === "ebitda" || style === "stock" || style === "sous_total") r.getCell(1).font = { bold: true };
    if (style === "ebitda") {
      r.eachCell((cell) => {
        cell.font = { bold: true };
        cell.border = { top: { style: "thin" }, bottom: { style: "double" } };
      });
    }
    if (style === "taux" || style === "info") r.getCell(1).font = { italic: true };
    return r.number;
  }

  /** Ligne de contrôle : formule Excel simple par colonne (résultat mis en cache). */
  formule(libelle: string, formule: (col: string) => string, resultat: (index: number) => number | null) {
    const r = this.feuille.addRow([libelle]);
    r.getCell(1).font = { italic: true };
    this.colonnes.forEach((_, i) => {
      const colonne = this.feuille.getColumn(this.nbFixes + 1 + i).letter;
      const res = resultat(i);
      const cell = r.getCell(this.nbFixes + 1 + i);
      if (res === null) {
        cell.fill = remplissage(HACHURE);
        return;
      }
      cell.value = { formula: formule(colonne), result: res };
      cell.numFmt = FMT_EUR;
    });
    return r.number;
  }

  valeurColonne(numeroLigne: number, index: number): number | null {
    const v = this.feuille.getRow(numeroLigne).getCell(this.nbFixes + 1 + index).value;
    if (typeof v === "number") return v;
    if (v && typeof v === "object" && "result" in v && typeof v.result === "number") return v.result;
    return null;
  }

  get nombreColonnes() {
    return this.colonnes.length;
  }
}

function remplissage(argb: string): ExcelJS.Fill {
  return { type: "pattern", pattern: "solid", fgColor: { argb } };
}

// ------------------------------------------------------------------------------------------------
// Descriptions (origine, type de calcul, bases)
// ------------------------------------------------------------------------------------------------

function nomReference(id: string, d: DonneesAudit, modeleCourant: string): string {
  const r = d.lignes.get(id);
  if (!r) return `ligne introuvable (${id})`;
  return r.modele.id === modeleCourant ? nomLigne(r.ligne) : `${nomLigne(r.ligne)} [${nomModele(r.modele)}${r.modele.type === "scenario" && !r.modele.actif ? ", inactif" : ""}]`;
}

function descriptionBase(ligne: LigneStrategique, modele: ModeleStrategique, d: DonneesAudit): string {
  const s = ligne.sources;
  if (!s) return "";
  const perimetre = s.perimetre === "activite" ? "Activité actuelle (référence)" : "ce modèle";
  if (s.type === "ca_total") return `CA total — ${perimetre}${s.inclureScenarios ? ", suit les scénarios" : ""}`;
  return `${s.ids.map((id) => nomReference(id, d, modele.id)).join(" ; ")}${s.perimetre === "activite" ? " (Activité actuelle)" : ""}${modele.type === "activite" ? (s.inclureScenarios ? " — suit les scénarios" : " — ne suit pas les scénarios") : ""}`;
}

const LIBELLES_DECALAGE: Record<string, string> = { meme_periode: "même période", annee_suivante: "année suivante", recurrent: "récurrent (cumul)" };

function descriptionCalcul(ligne: LigneStrategique, modele: ModeleStrategique, d: DonneesAudit): string {
  if (ligne.cible && ligne.cible !== "aucune") {
    const c = ligne.cible;
    return `Modifie ${c.type === "ca_total" ? "le CA total de référence" : c.ids.map((id) => nomReference(id, d, modele.id)).join(" ; ")} (${c.profil === "cible" ? (ligne.direction === "sortie" ? "profil de la dépense modifiée" : "profil du CA modifié") : "profil propre"})`;
  }
  if (ligne.mode === "ponctuel") return "Ponctuelle";
  if (ligne.mode === "annuel") return ligne.modeMontants === "croissance" ? "Montants annuels (croissance %)" : "Montants annuels";
  return `Calculée : ${ligne.taux ?? 0} % × ${descriptionBase(ligne, modele, d)} — ${LIBELLES_DECALAGE[ligne.decalage] ?? ligne.decalage}${ligne.repartition ? `, ${ligne.repartition === "lissee" ? "lissée" : "variable"}` : ""}`;
}

function libelleEtage(ligne: LigneStrategique): string {
  if (ligne.direction === "entree") return ligne.nature === "autre" ? "Autre entrée (hors P&L)" : "Chiffre d'affaires";
  if (!ligne.etage) return LIBELLE_A_CLASSER;
  return GROUPES_ETAGE.find((g) => g.cle === ligne.etage)?.libelle ?? ligne.etage;
}

/** Colonnes fixes d'une ligne de détail du P&L (clé « modèle:ligne »). */
function fixesDetail(cle: string, d: DonneesAudit): string[] {
  if (cle.startsWith("passe:")) return ["Passé (constaté)", "Transactions bancaires par étage, factures de vente Pennylane, ajustements de gestion", cle];
  if (cle.startsWith("futur:")) return ["Futur (prévu)", "Flux de la projection de Futur classés par étage ; prévisionnelles à leur date de facturation", cle];
  const id = cle.split(":")[1];
  const r = d.lignes.get(id);
  if (!r) return ["", id];
  return [nomModele(r.modele), descriptionCalcul(r.ligne, r.modele, d), id];
}

// ------------------------------------------------------------------------------------------------
// Onglet P&L mensuel
// ------------------------------------------------------------------------------------------------

function couvertureTresorerie(d: DonneesAudit) {
  return (cle: string) => {
    if (!d.moisProjetes.has(cle)) return "Hors projection";
    const debut = `${cle}-01`;
    if (d.frontiere.slice(0, 7) === cle) return `Relais : Futur → ${jourMois(d.frontiere)}, puis Long terme`;
    if (d.params.dateDepart.slice(0, 7) === cle) return `Futur (dès le ${jourMois(d.params.dateDepart)})`;
    return debut <= d.frontiere ? "Futur (tactique)" : "Long terme";
  };
}

function couverturePnl(d: DonneesAudit) {
  const tresorerie = couvertureTresorerie(d);
  return (cle: string) => `P&L : ${d.hybride?.sources[cle] ? LIBELLES_SOURCE_MOIS[d.hybride.sources[cle]] : "Long terme"} · Trésorerie : ${tresorerie(cle)}`;
}

function feuillePnl(classeur: ExcelJS.Workbook, d: DonneesAudit, modele = false) {
  const pnlAnnuel = modele ? d.pnlModeleAnnuel : d.pnlAnnuel;
  const pnlMensuel = modele ? d.pnlModeleMensuel : d.pnlMensuel;
  const f = new FeuilleMensuelle(classeur, modele ? "P&L modèle Long terme" : "P&L mensuel", ["Poste", "Origine", "Calcul", "Identifiant"], d.mois, modele ? couvertureTresorerie(d) : couverturePnl(d));
  const mensuel = (cle: string) => cleAAAAMM(cle);
  const ligneMensuelle = (k: string) => pnlMensuel.lignes.find((l) => l.cle === k)!;
  const ligneAnnuelle = (k: string) => pnlAnnuel.lignes.find((l) => l.cle === k)!;
  const reference = new Map((d.pnlReferenceMensuel.lignes.flatMap((l) => l.details ?? [])).map((x) => [x.cle, x]));

  const details = (k: string, niveau = 1) => {
    const m = ligneMensuelle(k);
    const a = ligneAnnuelle(k);
    const cles = [...new Set([...(a.details ?? []).map((x) => x.cle), ...(m.details ?? []).map((x) => x.cle)])];
    for (const cle of cles) {
      const dm = m.details?.find((x) => x.cle === cle);
      const da = a.details?.find((x) => x.cle === cle);
      f.ligne({ libelle: (da ?? dm)!.libelle, fixes: fixesDetail(cle, d), mois: (c) => dm?.valeurs[mensuel(c)] ?? 0, annee: (an) => da?.valeurs[an] ?? 0, niveau });
      // Effet indirect des scénarios actifs sur une ligne de l'Activité actuelle (consolidée − référence).
      const id = cle.split(":")[1];
      const ref = reference.get(cle);
      if (d.lignes.get(id)?.modele.type === "activite" && d.contributeurs.length > 1) {
        const effet = (c: string) => arrondir((dm?.valeurs[mensuel(c)] ?? 0) - (ref?.valeurs[mensuel(c)] ?? 0));
        if (d.mois.some((c) => effet(c) !== 0)) f.ligne({ libelle: "dont effet des scénarios actifs", fixes: ["Effet indirect des scénarios", "Consolidé − Activité actuelle seule", id], mois: effet, niveau: niveau + 1, style: "info" });
      }
    }
  };
  const total = (k: string, libelle: string, style: Style = "total") =>
    f.ligne({ libelle, mois: (c) => ligneMensuelle(k).valeurs[mensuel(c)] ?? 0, annee: (an) => ligneAnnuelle(k).valeurs[an] ?? 0, style });
  const taux = (k: string, libelle: string) =>
    f.ligne({ libelle, mois: (c) => ligneMensuelle(k).ratios?.[mensuel(c)] ?? null, annee: (an) => ligneAnnuelle(k).ratios?.[an] ?? null, format: "pct", style: "taux" });

  f.section("Chiffre d'affaires");
  details("ca");
  total("ca", "Chiffre d'affaires total");
  f.section("Coûts directs");
  details("gross_margin");
  total("gross_margin", "Total coûts directs", "sous_total");
  total("marge_brute", "Marge brute", "marge");
  taux("marge_brute", "Taux de marge brute");
  f.section("Autres coûts variables");
  details("contribution_margin");
  total("contribution_margin", "Total autres coûts variables", "sous_total");
  total("marge_contributive", "Marge contributive", "marge");
  taux("marge_contributive", "Taux de marge contributive");
  f.section("Coûts de structure");
  details("ebitda");
  total("ebitda", "Total coûts de structure", "sous_total");
  total("ebitda_solde", "EBITDA", "ebitda");
  taux("ebitda_solde", "Taux d'EBITDA");

  f.vide();
  f.section("Autres étages (hors EBITDA)");
  if (pnlAnnuel.aClasser) {
    details("a_classer");
    total("a_classer", `Dépenses ${LIBELLE_A_CLASSER.toLowerCase()} (non comptées dans les soldes)`, "sous_total");
  }
  for (const det of pnlAnnuel.extraPnl.details) {
    const dm = pnlMensuel.extraPnl.details.find((x) => x.cle === det.cle);
    f.ligne({ libelle: det.libelle, fixes: fixesDetail(det.cle, d), mois: (c) => dm?.valeurs[mensuel(c)] ?? 0, annee: (an) => det.valeurs[an] ?? 0, niveau: 1 });
  }
  f.ligne({ libelle: "Extra P&L", mois: (c) => pnlMensuel.extraPnl.valeurs[mensuel(c)] ?? 0, annee: (an) => pnlAnnuel.extraPnl.valeurs[an] ?? 0, style: "sous_total" });
  for (const h of pnlAnnuel.horsPnl) {
    const hm = pnlMensuel.horsPnl.find((x) => x.cle === h.cle);
    f.ligne({ libelle: `${h.libelle} (trésorerie, hors P&L)`, mois: (c) => hm?.valeurs[mensuel(c)] ?? 0, annee: (an) => h.valeurs[an] ?? 0, style: "info" });
  }
  f.vide();
  if (modele) {
    f.note("Hypothèses Long terme seules (Activité actuelle et scénarios actifs), toutes années comprises : base sous-jacente du P&L affiché.");
    f.note(`Montants économiques (hypothèses annuelles réparties par mois), en euros, tels que saisis : coûts négatifs.${d.hybride ? ` Pour ${d.hybride.annee}, le P&L affiché remplace ces hypothèses par le constaté et Futur (onglet « P&L mensuel »).` : ""}`);
    return;
  }
  if (d.hybride) {
    f.note(`* ${d.hybride.annee} : année intégrant des données constatées et/ou des prévisions opérationnelles. Comparabilité limitée avec les années entièrement modélisées.`);
    f.note(`Frontière économique : ${jourMois(d.hybride.frontiereEconomique)} (mois clos → Passé, mois restant à courir → Futur, puis Long terme intégral). Frontière de trésorerie : ${jourMois(d.hybride.frontiereTresorerie)} (J+180, inchangée).`);
    for (const l of d.hybride.limites) f.note(l);
    f.note("Colonne « Origine » : provenance de chaque montant (Passé, Futur ou modèle Long terme). Hypothèses Long terme sous-jacentes : onglet « P&L modèle Long terme ».");
  }
  f.note("Montants économiques, en euros : coûts négatifs. Totaux annuels = P&L annuel affiché dans Novanta (années civiles complètes).");
  f.note("Le P&L ne connaît pas la frontière J+180 : il couvre aussi les mois hors projection de trésorerie (ligne « Couverture »).");
}

// ------------------------------------------------------------------------------------------------
// Onglet Trésorerie mensuelle
// ------------------------------------------------------------------------------------------------

interface GroupeFlux {
  cle: string;
  libelle: string;
  origine: string;
  detail: string;
  valeurs: Map<string, number>;
}

function grouper(groupes: Map<string, GroupeFlux>, cle: string, init: () => Omit<GroupeFlux, "valeurs" | "cle">, date: string, montant: number) {
  let g = groupes.get(cle);
  if (!g) {
    g = { cle, ...init(), valeurs: new Map() };
    groupes.set(cle, g);
  }
  const m = date.slice(0, 7);
  g.valeurs.set(m, (g.valeurs.get(m) ?? 0) + montant);
}

function fluxTactiquesRetenus(d: DonneesAudit): FluxTactique[] {
  // Même filtre que projectionStrategique (lib/strategieConsolidation.ts) : départ → frontière, dans l'horizon.
  return d.params.fluxTactiques.filter((f) => f.date >= d.params.dateDepart && f.date <= d.frontiere && f.date <= d.finHorizon);
}

/** Lignes de la trésorerie : chaque flux dans exactement une ligne. */
function blocsTresorerie(d: DonneesAudit) {
  const blocs = {
    encaissements: new Map<string, GroupeFlux>(),
    decaissements: new Map<string, GroupeFlux>(),
    bfr: new Map<string, GroupeFlux>(),
    financements: new Map<string, GroupeFlux>(),
    capital: new Map<string, GroupeFlux>(),
    interets: new Map<string, GroupeFlux>(),
    horsPnl: new Map<string, GroupeFlux>(),
  };
  for (const f of fluxTactiquesRetenus(d)) {
    const source = f.source ?? "futur";
    const libelleSource = LIBELLES_SOURCE[source] ?? "Futur";
    const bloc = source === "financement" ? blocs.financements : f.montant >= 0 ? blocs.encaissements : blocs.decaissements;
    grouper(bloc, `futur:${source}:${f.libelle ?? ""}:${f.montant >= 0}`, () => ({ libelle: `${libelleSource}${f.libelle ? ` — ${f.libelle}` : ""}`, origine: "Futur (moteur tactique)", detail: libelleSource }), f.date, f.montant);
  }
  const modeles = new Map(d.params.modeles.map((m) => [m.id, m]));
  for (const f of d.retenus) {
    const modele = modeles.get(f.modeleId)!;
    const origine = nomModele(modele);
    const cat = categorieFlux(f, d.lignes);
    const ligne = d.lignes.get(f.origineId)?.ligne;
    const detail = ligne ? libelleEtage(ligne) : f.libelle;
    const bloc =
      cat === "bfr" ? blocs.bfr
      : cat === "emprunt_versement" ? blocs.financements
      : cat === "emprunt_capital" ? blocs.capital
      : cat === "emprunt_interets" ? blocs.interets
      : cat === "extra_pnl" || cat === "financing" || cat === "autres_entrees" ? blocs.horsPnl
      : f.montant >= 0 ? blocs.encaissements : blocs.decaissements;
    grouper(bloc, `${f.modeleId}:${f.origineId}:${f.nature}:${f.montant >= 0}`, () => ({ libelle: f.libelle.trim() || "(sans libellé)", origine, detail }), f.date, f.montant);
  }
  return blocs;
}

interface LignesTresorerie {
  initiale: number;
  finale: number;
  variation: number;
}

function feuilleTresorerie(classeur: ExcelJS.Workbook, d: DonneesAudit): LignesTresorerie {
  const f = new FeuilleMensuelle(classeur, "Trésorerie mensuelle", ["Poste", "Origine", "Nature / étage"], d.mois, couvertureTresorerie(d));
  const moisProj = new Map(d.projection.mois.map((m, i) => [m.cle, { m, debut: i === 0 ? d.params.soldeInitial : d.projection.mois[i - 1].soldeFin }]));
  const dispo = (cle: string, v: () => number) => (moisProj.has(cle) ? v() : null);
  const blocs = blocsTresorerie(d);

  const initiale = f.ligne({ libelle: "Trésorerie initiale", mois: (c) => dispo(c, () => moisProj.get(c)!.debut), annuel: "debut", style: "stock" });
  const bloc = (titre: string, groupes: Map<string, GroupeFlux>, total: string | null) => {
    f.section(titre);
    const lignes: number[] = [];
    for (const g of groupes.values()) lignes.push(f.ligne({ libelle: g.libelle, fixes: [g.origine, g.detail], mois: (c) => dispo(c, () => arrondir(g.valeurs.get(c) ?? 0)), niveau: 1 }));
    if (groupes.size === 0) f.note("Aucun flux.");
    const somme = (c: string) => dispo(c, () => arrondir([...groupes.values()].reduce((a, g) => a + (g.valeurs.get(c) ?? 0), 0)));
    if (total) lignes.push(f.ligne({ libelle: total, mois: somme, style: "sous_total" }));
    return somme;
  };
  const enc = bloc("Encaissements", blocs.encaissements, "Total des encaissements");
  const dec = bloc("Décaissements", blocs.decaissements, "Total des décaissements");
  const bfr = bloc("Variation du BFR (impact cash injecté)", blocs.bfr, null);
  const fin = bloc("Financements reçus", blocs.financements, null);
  const cap = bloc("Remboursements de capital", blocs.capital, null);
  const int = bloc("Intérêts", blocs.interets, null);
  const hors = bloc("Autres flux hors P&L (Extra P&L dont TVA reprise de Futur, Financement, autres entrées)", blocs.horsPnl, null);
  f.note("TVA, investissements et impôts n'ont pas de poste dédié dans le moteur : ils figurent dans les lignes ci-dessus selon leur étage.");
  f.vide();
  const variation = f.ligne({ libelle: "Variation nette de trésorerie", mois: (c) => dispo(c, () => arrondir([enc, dec, bfr, fin, cap, int, hors].reduce((a, s) => a + (s(c) ?? 0), 0))), style: "total" });
  const finale = f.ligne({ libelle: "Trésorerie finale (moteur)", mois: (c) => dispo(c, () => moisProj.get(c)!.m.soldeFin), annuel: "fin", style: "stock" });
  f.ligne({ libelle: "dont flux Futur (fenêtre tactique), total moteur", mois: (c) => dispo(c, () => moisProj.get(c)!.m.tactique), style: "info" });
  f.ligne({ libelle: "dont flux des modèles retenus, total moteur", mois: (c) => dispo(c, () => moisProj.get(c)!.m.modeles), style: "info" });
  f.formule("Contrôle : initiale + variation − finale (doit valoir 0)", (col) => `${col}${initiale}+${col}${variation}-${col}${finale}`, (i) => {
    const a = f.valeurColonne(initiale, i);
    const b = f.valeurColonne(variation, i);
    const c = f.valeurColonne(finale, i);
    return a === null || b === null || c === null ? null : arrondir(a + b - c);
  });
  f.vide();
  f.note(`Relais tactique / Long terme : jusqu'au ${jourMois(d.frontiere)} inclus, les flux de Futur font foi ; à partir du lendemain, l'Activité actuelle et les scénarios actifs. Trésorerie = stock : le total annuel montre le solde de début et de fin d'année, jamais une somme.`);
  return { initiale, finale, variation };
}

// ------------------------------------------------------------------------------------------------
// Onglet EBITDA vers cash
// ------------------------------------------------------------------------------------------------

function feuillePont(classeur: ExcelJS.Workbook, d: DonneesAudit) {
  const f = new FeuilleMensuelle(classeur, "EBITDA vers cash", ["Poste", "Justification"], d.mois, couvertureTresorerie(d));
  const moisProj = new Map(d.projection.mois.map((m, i) => [m.cle, { m, debut: i === 0 ? d.params.soldeInitial : d.projection.mois[i - 1].soldeFin }]));
  const dispo = (cle: string, v: () => number) => (moisProj.has(cle) ? v() : null);
  const tousFlux = d.contributeurs.flatMap((r) => r.flux);
  const retenus = new Set(d.retenus);
  const parCategorie = (cat: CategorieFlux, seulementNonRetenus = false) =>
    parMois(tousFlux, (x) => x.date, (x) => x.montant, (x) => categorieFlux(x, d.lignes) === cat && (!seulementNonRetenus || !retenus.has(x)));
  const nonRetenus = parMois(tousFlux, (x) => x.date, (x) => x.montant, (x) => !retenus.has(x));
  const futur = parMois(fluxTactiquesRetenus(d), (x) => x.date, (x) => x.montant);
  // Le pont rapproche les FLUX du modèle de son propre EBITDA : P&L modèle (hypothèses), jamais un
  // ajustement artificiel. L'EBITDA affiché de l'année en cours (constaté + Futur) est comparé à part.
  const ebitda = d.pnlModeleMensuel.lignes.find((l) => l.cle === "ebitda_solde")!;
  const ebitdaAffiche = d.pnlMensuel.lignes.find((l) => l.cle === "ebitda_solde")!;

  const composantes: number[] = [];
  const initiale = f.ligne({ libelle: "Trésorerie initiale", fixes: ["Moteur : solde de fin du mois précédent"], mois: (c) => dispo(c, () => moisProj.get(c)!.debut), annuel: "debut", style: "stock" });
  const composante = (libelle: string, justification: string, valeurs: (c: string) => number) => {
    const n = f.ligne({ libelle, fixes: [justification], mois: (c) => dispo(c, () => arrondir(valeurs(c))), niveau: 1 });
    composantes.push(n);
    return n;
  };
  composante("+ EBITDA", "P&L modèle Long terme (hypothèses du mois entier)", (c) => ebitda.valeurs[cleAAAAMM(c)] ?? 0);
  const categories: [CategorieFlux, string, string][] = [
    ["a_classer", "− Dépenses à classer (hors EBITDA)", "Flux des lignes sans étage"],
    ["bfr", "+/− Variation du BFR", "Flux « Variation du BFR » du moteur"],
    ["extra_pnl", "+/− Extra P&L (dont TVA reprise de Futur)", "Flux des lignes Extra P&L"],
    ["financing", "+/− Dépenses classées Financement", "Flux des lignes Financement"],
    ["emprunt_versement", "+ Nouveaux financements (emprunts)", "Versements d'emprunts du moteur"],
    ["emprunt_capital", "− Remboursements de capital", "Échéancier des emprunts"],
    ["emprunt_interets", "− Intérêts", "Échéancier des emprunts"],
    ["autres_entrees", "+ Autres entrées hors P&L", "Flux des lignes « Autre entrée »"],
  ];
  for (const [cat, libelle, justification] of categories) {
    const m = parCategorie(cat);
    composante(libelle, `${justification} (mois entier, toutes dates)`, (c) => m.get(c) ?? 0);
  }
  f.note("Investissements et impôts : pas de poste dédié dans le moteur (ils figurent dans les lignes selon leur étage).");
  composante(
    "+/− Ajustement du relais tactique / Long terme",
    "Flux de Futur retenus − flux des modèles qu'ils remplacent (dates ≤ relais ou avant la date de départ)",
    (c) => (futur.get(c) ?? 0) - (nonRetenus.get(c) ?? 0)
  );
  const reconstituee = f.formule(
    "= Trésorerie finale reconstituée",
    (col) => `${col}${initiale}+${composantes.map((n) => `${col}${n}`).join("+")}`,
    (i) => {
      const valeurs = [initiale, ...composantes].map((n) => f.valeurColonne(n, i));
      return valeurs.some((v) => v === null) ? null : arrondir(valeurs.reduce((a, b) => a! + b!, 0)!);
    }
  );
  f.feuille.getRow(reconstituee).getCell(1).font = { bold: true };
  const moteur = f.ligne({ libelle: "Trésorerie finale calculée par le moteur", mois: (c) => dispo(c, () => moisProj.get(c)!.m.soldeFin), annuel: "fin", style: "stock" });
  const ecart = f.formule("Écart résiduel inexpliqué (moteur − reconstituée)", (col) => `${col}${moteur}-${col}${reconstituee}`, (i) => {
    const a = f.valeurColonne(moteur, i);
    const b = f.valeurColonne(reconstituee, i);
    return a === null || b === null ? null : arrondir(a - b);
  });
  f.feuille.getRow(ecart).font = { bold: true, color: { argb: "FFB00020" } };

  f.vide();
  f.section("Lecture de l'écart et du relais");
  const fluxPnl = parCategorie("pnl");
  const fluxPnlNonRetenus = parCategorie("pnl", true);
  f.ligne({ libelle: "Encaissements − décaissements des lignes du P&L (flux du moteur)", fixes: ["CA et coûts directs / variables / de structure"], mois: (c) => dispo(c, () => arrondir(fluxPnl.get(c) ?? 0)), style: "info" });
  f.ligne({ libelle: "EBITDA du P&L", fixes: ["Pour comparaison"], mois: (c) => dispo(c, () => ebitda.valeurs[cleAAAAMM(c)] ?? 0), style: "info" });
  f.ligne({ libelle: "dont flux du P&L remplacés par Futur (non retenus)", fixes: ["Inclus dans l'ajustement du relais"], mois: (c) => dispo(c, () => arrondir(fluxPnlNonRetenus.get(c) ?? 0)), style: "info" });
  f.ligne({ libelle: "Flux de Futur retenus", fixes: ["Fenêtre tactique"], mois: (c) => dispo(c, () => arrondir(futur.get(c) ?? 0)), style: "info" });
  f.ligne({ libelle: "Flux des modèles non retenus (toutes natures)", fixes: ["Fenêtre tactique et avant la date de départ"], mois: (c) => dispo(c, () => arrondir(nonRetenus.get(c) ?? 0)), style: "info" });
  f.ligne({ libelle: "EBITDA du P&L annuel (année civile complète)", fixes: ["Comparaison : le total annuel ci-dessus ne couvre que les mois projetés"], mois: () => null, annee: (an) => d.pnlModeleAnnuel.lignes.find((l) => l.cle === "ebitda_solde")!.valeurs[an] ?? 0, style: "info" });
  if (d.hybride) {
    f.ligne({ libelle: "EBITDA du P&L affiché (constaté + Futur pour l'année en cours)", fixes: ["Frontière économique, distincte de la trésorerie"], mois: (c) => ebitdaAffiche.valeurs[cleAAAAMM(c)] ?? 0, annee: (an) => d.pnlAnnuel.lignes.find((l) => l.cle === "ebitda_solde")!.valeurs[an] ?? 0, style: "info" });
    f.ligne({ libelle: "Écart P&L affiché − P&L modèle", fixes: ["Non réconcilié : sources différentes (constaté, Futur, hypothèses)"], mois: (c) => arrondir((ebitdaAffiche.valeurs[cleAAAAMM(c)] ?? 0) - (ebitda.valeurs[cleAAAAMM(c)] ?? 0)), annee: (an) => arrondir((d.pnlAnnuel.lignes.find((l) => l.cle === "ebitda_solde")!.valeurs[an] ?? 0) - (d.pnlModeleAnnuel.lignes.find((l) => l.cle === "ebitda_solde")!.valeurs[an] ?? 0)), style: "info" });
  }
  f.note("Chaque composante est lue sur des flux identifiables du moteur ; aucune ligne d'équilibrage. L'écart résiduel est la différence entre les flux des lignes du P&L et l'EBITDA du P&L, s'il en existe une.");
}

// ------------------------------------------------------------------------------------------------
// Onglet BFR
// ------------------------------------------------------------------------------------------------

function libelleMoisLong(date: string): string {
  return new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric" }).format(new Date(`${date.slice(0, 7)}-01T00:00:00`));
}

function niveauFinMois(resultat: ResultatModele, cle: string): number {
  const [a, m] = cle.split("-").map(Number);
  const fin = new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
  return niveauBfrResultat(resultat, fin);
}

function feuilleBfr(classeur: ExcelJS.Workbook, d: DonneesAudit) {
  const f = new FeuilleMensuelle(classeur, "BFR", ["Poste", "Origine", "Détail", "Identifiant"], d.mois, couvertureTresorerie(d));
  const avecBfr = d.contributeurs.filter((r) => r.bfr);
  const retenusBfr = (modeleId: string) => parMois(d.retenus, (x) => x.date, (x) => x.montant, (x) => x.nature === "bfr" && x.modeleId === modeleId);
  if (avecBfr.length === 0) f.note("Aucun BFR renseigné (Activité actuelle et scénarios actifs).");
  const debutMois = (r: ResultatModele, cle: string) => {
    const [a, m] = cle.split("-").map(Number);
    const veille = new Date(Date.UTC(a, m - 1, 0)).toISOString().slice(0, 10);
    return niveauBfrResultat(r, veille);
  };

  for (const r of avecBfr) {
    const modele = r.modele;
    const hyp = modele.bfr!;
    const bfr = r.bfr!;
    f.section(`BFR — ${nomModele(modele)}${modele.type === "activite" ? " (consolidée : scénarios actifs compris)" : ""}`);
    const s = hyp.sources;
    if (s.type === "lignes") {
      for (const id of s.ids) {
        const ref = d.lignes.get(id);
        const serie = r.consolidees.get(id) ?? r.propres.get(id);
        const m = serie ? serieParMois(serie) : new Map<string, number>();
        f.ligne({ libelle: ref ? nomLigne(ref.ligne) : `Ligne introuvable`, fixes: [ref ? nomModele(ref.modele) : "", "Ligne de CA sélectionnée (série de la ligne)", id], mois: (c) => arrondir(m.get(c) ?? 0), niveau: 1 });
      }
    } else f.note(`Base : CA total du modèle${s.inclureScenarios ? " (suit les scénarios)" : ""}.`);
    const base = serieParMois(bfr.base);
    f.ligne({ libelle: "Base de CA effectivement utilisée par le moteur", fixes: ["", "Série de base du BFR (mois)", ""], mois: (c) => arrondir(base.get(c) ?? 0), style: "sous_total" });
    f.ligne({ libelle: "Base annuelle retenue pour la cible", fixes: ["", "Montant annuel théorique de la base (année)", ""], mois: () => null, annee: (an) => bfr.base.annuel.get(an) ?? 0, style: "info" });
    f.ligne({ libelle: "Coefficient de BFR", fixes: ["", `${bfr.taux} % de la base annuelle`, ""], mois: () => bfr.taux / 100, annee: () => bfr.taux / 100, format: "pct", style: "info" });
    f.ligne({ libelle: "BFR initial renseigné", fixes: ["", hyp.initial === null ? "Vide : constaté (taux × base de la première année, ou BFR de référence)" : "Saisi", ""], mois: () => hyp.initial, annee: () => hyp.initial, style: "info" });
    f.ligne({ libelle: "BFR de départ retenu par le moteur", fixes: ["", "Niveau avant la première date de la base", ""], mois: () => bfr.depart, annee: () => bfr.depart, style: "info" });
    f.ligne({ libelle: "BFR précédent (début de mois)", mois: (c) => debutMois(r, c), annuel: "debut", style: "stock" });
    // Scénarios datés : la cible d'un mois ne compte que les effets déjà en vigueur (paliers du moteur).
    const annuelCible = (c: string) => [...(bfr.paliers ?? [])].reverse().find((p) => p.mois <= c.slice(0, 7))?.base.annuel ?? bfr.base.annuel;
    f.ligne({ libelle: "BFR cible de l'année (taux × base annuelle)", fixes: ["", bfr.paliers ? "Effets de scénario déjà en vigueur ce mois-là" : "", ""], mois: (c) => arrondir((bfr.taux / 100) * (annuelCible(c).get(Number(c.slice(0, 4))) ?? 0)), annuel: "fin", style: "info" });
    f.ligne({ libelle: "BFR fin de mois", mois: (c) => niveauFinMois(r, c), annuel: "fin", style: "stock" });
    f.ligne({ libelle: "Variation du BFR (Δ)", mois: (c) => arrondir(niveauFinMois(r, c) - debutMois(r, c)) });
    const theorique = parMois(bfr.variations, (v) => v.date, (v) => v.montant);
    f.ligne({ libelle: "Impact cash théorique (−ΔBFR)", fixes: ["", "Toutes les variations calculées", ""], mois: (c) => arrondir(theorique.get(c) ?? 0) });
    const injecte = retenusBfr(modele.id);
    f.ligne({ libelle: "Impact cash réellement injecté dans la projection", fixes: ["", "Variations retenues (après le relais J+180)", ""], mois: (c) => (d.moisProjetes.has(c) ? arrondir(injecte.get(c) ?? 0) : null), style: "total" });
    f.ligne({ libelle: "Variation calculée mais non injectée", fixes: ["", "Avant la date de départ, fenêtre tactique ou hors horizon", ""], mois: (c) => arrondir((theorique.get(c) ?? 0) - (injecte.get(c) ?? 0)), style: "info" });
    f.vide();
  }
  if (avecBfr.length > 1) {
    f.section("BFR consolidé (Activité actuelle et scénarios actifs)");
    f.ligne({ libelle: "BFR fin de mois consolidé", mois: (c) => arrondir(avecBfr.reduce((a, r) => a + niveauFinMois(r, c), 0)), annuel: "fin", style: "stock" });
    const injecte = parMois(d.retenus, (x) => x.date, (x) => x.montant, (x) => x.nature === "bfr");
    f.ligne({ libelle: "Impact cash injecté consolidé", mois: (c) => (d.moisProjetes.has(c) ? arrondir(injecte.get(c) ?? 0) : null), style: "total" });
  }
  if (avecBfr.some((r) => r.bfr?.paliers)) f.note("Scénarios datés : avant chaque date de prise d'effet, le BFR suit la trajectoire sans les effets pas encore en vigueur ; à partir du mois d'effet, il glisse depuis le niveau atteint vers la nouvelle cible de fin d'année. Aucun effet avant la date.");
  f.note(`Le BFR est un stock : il glisse dans l'année vers la cible (taux × base annuelle) au rythme de la base. Seules les variations datées après le relais du ${jourMois(d.frontiere)} sont injectées dans la trésorerie.`);
}

// ------------------------------------------------------------------------------------------------
// Onglet Hypothèses
// ------------------------------------------------------------------------------------------------

function feuilleHypotheses(classeur: ExcelJS.Workbook, d: DonneesAudit, maintenant: Date) {
  const f = classeur.addWorksheet("Hypothèses");
  f.getColumn(1).width = 44;
  f.getColumn(2).width = 30;
  const titre = (t: string) => (f.addRow([t]).font = { bold: true, size: 11 });
  const paire = (libelle: string, valeur: ExcelJS.CellValue, fmt?: string) => {
    const r = f.addRow([libelle, valeur]);
    if (fmt) r.getCell(2).numFmt = fmt;
  };
  titre("Paramètres de la projection");
  paire("Date et heure de l'export", maintenant, "dd/mm/yyyy hh:mm");
  paire("Date de départ", dateExcel(d.params.dateDepart), FMT_DATE);
  paire("Horizon (mois)", d.params.horizonMois);
  paire("Fin d'horizon de trésorerie", dateExcel(d.finHorizon), FMT_DATE);
  paire("Solde bancaire initial", d.params.soldeInitial, FMT_EUR);
  paire("Relais tactique / Long terme (dernier jour de Futur)", dateExcel(d.frontiere), FMT_DATE);
  paire("Convention HT / TTC", "Montants tels que saisis. Lignes reprises de Futur : montants de trésorerie (TTC quand la dépense porte de la TVA) ; aucun taux de TVA appliqué.");
  f.addRow([]);
  titre("Modèles");
  f.addRow(["Modèle", "État", "BFR : base", "BFR : coefficient", "BFR initial", "Emprunts", "Date de prise d'effet"]).font = { bold: true };
  for (const m of d.params.modeles) {
    const r = f.addRow([
      nomModele(m),
      m.type === "activite" ? "Toujours incluse" : m.actif ? "Actif" : "Inactif",
      m.bfr ? (m.bfr.sources.type === "ca_total" ? "CA total du modèle" : m.bfr.sources.ids.map((id) => nomReference(id, d, m.id)).join(" ; ")) : "Aucun BFR",
      m.bfr ? m.bfr.taux / 100 : null,
      m.bfr ? m.bfr.initial : null,
      m.emprunts.map((e) => `${e.libelle} : ${e.montant} € le ${jourMois(e.dateVersement)}, ${e.tauxAnnuel} %, ${e.dureeMois} mois (différé ${e.differeMois})`).join(" ; ") || "Aucun",
      m.type === "activite" ? "Sans objet (jamais datée)" : m.dateEffet ? dateExcel(m.dateEffet) : "Dès le début de la période",
    ]);
    r.getCell(4).numFmt = FMT_PCT;
    r.getCell(5).numFmt = FMT_EUR;
    r.getCell(7).numFmt = FMT_DATE;
  }
  f.addRow([]);
  titre("Lignes");
  const entetes = [
    "Identifiant",
    "Libellé",
    "Origine",
    "Scénario",
    "État du modèle",
    "Entrée / sortie",
    "Étage P&L",
    "Type de calcul",
    ...d.annees.map((a) => `Montant annuel ${a}`),
    "Montant ponctuel",
    "Croissance",
    "Coefficient (%)",
    "Bases de calcul (identifiants)",
    "Saisonnalité",
    "Répartition",
    "Début de l'impact",
    "Fin",
    "Règle de récurrence",
    "Récurrent initial",
    "Référence Futur",
    "Prise d'effet propre à la ligne",
    "Prise d'effet appliquée",
  ];
  const ligneEntete = f.addRow(entetes);
  ligneEntete.font = { bold: true };
  const premiere = ligneEntete.number;
  for (const m of d.params.modeles) {
    for (const l of m.lignes) {
      const saison = l.repartitionRef ? `Identique à ${nomReference(l.repartitionRef, d, m.id)} (${l.repartitionRef})` : l.ponderations ? l.ponderations.map((p) => `${p} %`).join(" / ") : l.mode === "calcule" ? "Celle de la base" : "Uniforme";
      const r = f.addRow([
        l.id,
        nomLigne(l),
        m.type === "activite" ? "Activité actuelle" : "Scénario",
        m.type === "scenario" ? m.nom : "",
        m.type === "activite" ? "Toujours incluse" : m.actif ? "Actif" : "Inactif",
        l.direction === "entree" ? "Entrée" : "Sortie",
        libelleEtage(l),
        descriptionCalcul(l, m, d),
        ...d.annees.map((a) => (l.mode === "annuel" ? montantAnnuelLigne(l, a) : null)),
        l.mode === "ponctuel" ? l.montant : null,
        l.croissance ? `Réf. ${l.croissance.anneeReference} : ${l.croissance.montantReference} € ; ${Object.entries(l.croissance.taux).map(([a, t]) => `${a} ${t} %`).join(", ")} (${l.croissance.mode === "composee" ? "composée" : "base fixe"})` : "",
        l.mode === "calcule" ? l.taux : null,
        l.sources?.type === "lignes" ? l.sources.ids.join(" ; ") : l.sources?.type === "ca_total" ? "CA total" : l.cible && l.cible !== "aucune" ? `cible : ${l.cible.ids.join(" ; ") || "CA total"}` : "",
        saison,
        l.repartition ? (l.repartition === "lissee" ? "Lissée" : "Variable") : "",
        l.dateDebut ? dateExcel(l.dateDebut) : null,
        l.dateFin ? dateExcel(l.dateFin) : null,
        l.mode === "calcule" ? LIBELLES_DECALAGE[l.decalage] ?? l.decalage : "",
        l.mode === "calcule" && l.decalage === "recurrent" ? l.montantInitial : null,
        l.origine ? `${l.origine.type === "charge_fixe" ? "Charge fixe" : "Rentrée régulière"} ${l.origine.id}` : "",
        m.type === "scenario" && l.dateEffet ? dateExcel(l.dateEffet) : null,
        m.type === "activite" ? "Sans objet" : moisEffet(m, l) ? dateExcel(`${moisEffet(m, l)}-01`) : "Dès le début de la période",
      ]);
      const col = (entete: string) => r.getCell(entetes.indexOf(entete) + 1);
      for (const a of d.annees) col(`Montant annuel ${a}`).numFmt = FMT_EUR;
      col("Montant ponctuel").numFmt = FMT_EUR;
      col("Début de l'impact").numFmt = FMT_DATE;
      col("Fin").numFmt = FMT_DATE;
      col("Récurrent initial").numFmt = FMT_EUR;
      col("Prise d'effet propre à la ligne").numFmt = FMT_DATE;
      col("Prise d'effet appliquée").numFmt = FMT_DATE;
    }
  }
  entetes.forEach((_, i) => {
    if (i >= 2) f.getColumn(i + 1).width = Math.max(f.getColumn(i + 1).width ?? 0, 18);
  });
  f.getColumn(8).width = 60;
  f.views = [{ state: "frozen", xSplit: 2, ySplit: premiere }];
}

// ------------------------------------------------------------------------------------------------
// Onglet Scénarios (analyse marginale avec / sans, autres scénarios actifs maintenus)
// ------------------------------------------------------------------------------------------------

function feuilleScenarios(classeur: ExcelJS.Workbook, d: DonneesAudit) {
  const f = new FeuilleMensuelle(classeur, "Scénarios", ["Poste", "Lecture"], d.mois, couvertureTresorerie(d));
  const scenarios = d.params.modeles.filter((m) => m.type === "scenario");
  const actifs = scenarios.filter((s) => s.actif);
  for (const s of scenarios.filter((x) => !x.actif)) f.note(`${nomModele(s)} — INACTIF : exclu de la projection et de cet export (aucun impact).`);
  if (actifs.length === 0) f.note("Aucun scénario actif.");
  const params = { soldeInitial: d.params.soldeInitial, dateDepart: d.params.dateDepart, horizonMois: d.params.horizonMois, fluxTactiques: d.params.fluxTactiques, modeles: d.params.modeles };
  const sommeImpactEbitda = new Map<string, number>();
  const sommeImpactCash = new Map<string, number>();

  for (const s of actifs) {
    const analyse = analyserScenario(params, s.id);
    const avec = pnlLongTermeMensuel(analyse.avec.entreprise, d.mois);
    const sans = pnlLongTermeMensuel(analyse.sans.entreprise, d.mois);
    const effets = effetsSurActivite(analyse.avec.entreprise, analyse.sans.entreprise, s.id, d.annees);
    const modifiees = new Set(effets.lignes.filter((l) => l.modifiee).map((l) => l.id));
    const detailsDe = (p: PnlLongTerme) => new Map(p.lignes.flatMap((l) => (l.details ?? []).map((x) => [x.cle, { ...x, categorie: l.cle }] as const)));
    const da = detailsDe(avec);
    const ds = detailsDe(sans);
    const cles = [...new Set([...da.keys(), ...ds.keys()])];
    const ecart = (filtre: (cle: string, categorie: string) => boolean) => (c: string) =>
      arrondir(cles.filter((cle) => filtre(cle, (da.get(cle) ?? ds.get(cle))!.categorie)).reduce((a, cle) => a + (da.get(cle)?.valeurs[cleAAAAMM(c)] ?? 0) - (ds.get(cle)?.valeurs[cleAAAAMM(c)] ?? 0), 0));
    const modeleDe = (cle: string) => cle.split(":")[0];
    const ligneDe = (cle: string) => cle.split(":")[1];
    const activiteId = d.params.modeles.find((m) => m.type === "activite")?.id;

    f.section(`${nomModele(s)} — actif (avec − sans ; autres scénarios actifs maintenus)`);
    f.note(`Prise d'effet : ${s.dateEffet ? `${libelleMoisLong(s.dateEffet)} — aucun effet du scénario avant ce mois` : "dès le début de la période modélisée"}${s.lignes.some((l) => l.dateEffet) ? ` ; dates propres : ${s.lignes.filter((l) => l.dateEffet).map((l) => `${nomLigne(l)} ${libelleMoisLong(l.dateEffet!)}`).join(", ")}` : ""}.`);
    const valeur = (p: Map<string, { valeurs: Record<string, number> }>, cle: string, c: string) => p.get(cle)?.valeurs[cleAAAAMM(c)] ?? 0;
    const caModifies = cles.filter((cle) => (da.get(cle) ?? ds.get(cle))!.categorie === "ca" && modeleDe(cle) === activiteId && modifiees.has(ligneDe(cle)));
    if (caModifies.length > 0) {
      f.ligne({ libelle: "CA modifiés — sans ce scénario (référence)", fixes: ["Lignes de CA visées, CA mensuel sans le scénario"], mois: (c) => arrondir(caModifies.reduce((a, cle) => a + valeur(ds, cle, c), 0)), style: "info" });
      f.ligne({ libelle: "CA modifiés — consolidés avec ce scénario", fixes: ["Même lignes, avec le scénario"], mois: (c) => arrondir(caModifies.reduce((a, cle) => a + valeur(da, cle, c), 0)), style: "info" });
    }
    f.ligne({ libelle: "Variation directe du CA (CA de l'Activité actuelle modifiés)", fixes: ["« Modifier un CA existant »"], mois: ecart((cle, cat) => cat === "ca" && modeleDe(cle) === activiteId && modifiees.has(ligneDe(cle))), niveau: 1 });
    f.ligne({ libelle: "Nouvelles lignes de CA du scénario", fixes: ["Lignes de CA propres"], mois: ecart((cle, cat) => cat === "ca" && modeleDe(cle) === s.id), niveau: 1 });
    f.ligne({ libelle: "Impact sur les autres CA dépendants (Activité actuelle)", fixes: ["CA calculés qui suivent"], mois: ecart((cle, cat) => cat === "ca" && modeleDe(cle) === activiteId && !modifiees.has(ligneDe(cle))), niveau: 1 });
    f.ligne({ libelle: "Dépenses propres au scénario", fixes: ["Coûts du scénario (P&L)"], mois: ecart((cle, cat) => cat !== "ca" && modeleDe(cle) === s.id), niveau: 1 });
    f.ligne({ libelle: "Variation directe des dépenses (dépenses de l'Activité actuelle modifiées)", fixes: ["« Modifier une dépense existante »"], mois: ecart((cle, cat) => cat !== "ca" && modeleDe(cle) === activiteId && modifiees.has(ligneDe(cle))), niveau: 1 });
    f.ligne({ libelle: "Impact sur les autres charges de l'Activité actuelle", fixes: ["Effets indirects (charges calculées qui suivent)"], mois: ecart((cle, cat) => cat !== "ca" && modeleDe(cle) === activiteId && !modifiees.has(ligneDe(cle))), niveau: 1 });
    f.ligne({ libelle: "Impact sur les lignes des autres scénarios actifs", fixes: ["Dépendances entre scénarios"], mois: ecart((cle) => modeleDe(cle) !== s.id && modeleDe(cle) !== activiteId), niveau: 1 });
    // Lignes de l'Activité actuelle touchées (CA visés, COGS, récurrent, charges…) : sans / avec, mois par mois.
    const touchees = cles.filter((cle) => modeleDe(cle) === activiteId && d.mois.some((c) => Math.abs(valeur(da, cle, c) - valeur(ds, cle, c)) >= 0.005));
    for (const cle of touchees) {
      const ref = d.lignes.get(ligneDe(cle));
      const nom = ref ? nomLigne(ref.ligne) : ligneDe(cle);
      const lecture = modifiees.has(ligneDe(cle)) ? "Ligne modifiée" : "Ligne qui suit (base de calcul)";
      f.ligne({ libelle: `${nom} — sans ce scénario`, fixes: [lecture], mois: (c) => arrondir(valeur(ds, cle, c)), niveau: 2, style: "info" });
      f.ligne({ libelle: `${nom} — avec ce scénario`, fixes: [lecture], mois: (c) => arrondir(valeur(da, cle, c)), niveau: 2, style: "info" });
    }
    const ebitda = (p: PnlLongTerme, c: string) => p.lignes.find((l) => l.cle === "ebitda_solde")!.valeurs[cleAAAAMM(c)] ?? 0;
    f.ligne({ libelle: "Impact sur l'EBITDA", fixes: ["EBITDA avec − sans"], mois: (c) => {
      const v = arrondir(ebitda(avec, c) - ebitda(sans, c));
      sommeImpactEbitda.set(c, (sommeImpactEbitda.get(c) ?? 0) + v);
      return v;
    }, style: "ebitda" });
    const niveauBfr = (e: ResultatEntreprise, c: string) => [...(e.activite ? [e.activite] : []), ...e.scenarios.values()].reduce((a, r) => a + niveauFinMois(r, c), 0);
    f.ligne({ libelle: "Impact sur le BFR (niveau fin de mois)", fixes: ["BFR consolidé avec − sans"], mois: (c) => arrondir(niveauBfr(analyse.avec.entreprise, c) - niveauBfr(analyse.sans.entreprise, c)), annuel: "fin", niveau: 1 });
    const parMoisSolde = (p: ProjectionStrategique) => new Map(p.mois.map((m, i) => [m.cle, m.soldeFin - (i === 0 ? d.params.soldeInitial : p.mois[i - 1].soldeFin)]));
    const va = parMoisSolde(analyse.avec);
    const vs = parMoisSolde(analyse.sans);
    f.ligne({ libelle: "Impact sur la trésorerie du mois", fixes: ["Variation de trésorerie avec − sans"], mois: (c) => {
      if (!d.moisProjetes.has(c)) return null;
      const v = arrondir((va.get(c) ?? 0) - (vs.get(c) ?? 0));
      sommeImpactCash.set(c, (sommeImpactCash.get(c) ?? 0) + v);
      return v;
    }, style: "total" });
    const cumul = new Map(analyse.impactParMois.map((m) => [m.cle, m.impact]));
    f.ligne({ libelle: "Impact cumulé sur la trésorerie", fixes: ["Solde avec − sans"], mois: (c) => (d.moisProjetes.has(c) ? cumul.get(c) ?? 0 : null), annuel: "fin", style: "stock" });
    f.vide();
  }

  if (actifs.length > 0) {
    // Tous les scénarios actifs ensemble : projection actuelle − Activité actuelle seule.
    const seule = projectionStrategique({ ...params, modeles: d.params.modeles.filter((m) => m.type === "activite") });
    const pnlSeule = pnlLongTermeMensuel(seule.entreprise, d.mois);
    const ebitda = (p: PnlLongTerme, c: string) => p.lignes.find((l) => l.cle === "ebitda_solde")!.valeurs[cleAAAAMM(c)] ?? 0;
    const variation = (p: ProjectionStrategique) => new Map(p.mois.map((m, i) => [m.cle, m.soldeFin - (i === 0 ? d.params.soldeInitial : p.mois[i - 1].soldeFin)]));
    const vAvec = variation(d.projection);
    const vSans = variation(seule);
    f.section("Tous les scénarios actifs ensemble (projection affichée − Activité actuelle seule)");
    f.ligne({ libelle: "Impact global sur l'EBITDA", mois: (c) => arrondir(ebitda(d.pnlMensuel, c) - ebitda(pnlSeule, c)), style: "ebitda" });
    f.ligne({ libelle: "Somme des impacts individuels sur l'EBITDA", mois: (c) => arrondir(sommeImpactEbitda.get(c) ?? 0), style: "info" });
    f.ligne({ libelle: "Impact global sur la trésorerie du mois", mois: (c) => (d.moisProjetes.has(c) ? arrondir((vAvec.get(c) ?? 0) - (vSans.get(c) ?? 0)) : null), style: "total" });
    f.ligne({ libelle: "Somme des impacts individuels sur la trésorerie", mois: (c) => (d.moisProjetes.has(c) ? arrondir(sommeImpactCash.get(c) ?? 0) : null), style: "info" });
    f.note("La somme des impacts individuels n'est pas forcément égale à l'impact global (dépendances entre scénarios) : les deux sont montrées, sans ajustement.");
  }
}

// ------------------------------------------------------------------------------------------------
// Onglet Contrôles
// ------------------------------------------------------------------------------------------------

export interface ControleAudit {
  libelle: string;
  annee: number | null;
  exporte: number;
  application: number;
  ecart: number;
}

/** Contrôles de cohérence de l'export avec l'écran (P&L annuel, histogrammes). */
export function controlesAudit(d: DonneesAudit): ControleAudit[] {
  const controles: ControleAudit[] = [];
  const indicateurs = indicateursAnnuels(d.projection, d.pnlAnnuel);
  for (const [cle, libelle] of [["ca", "CA annuel : somme des mois = P&L annuel"], ["ebitda_solde", "EBITDA annuel : somme des mois = P&L annuel"]] as const) {
    const m = d.pnlMensuel.lignes.find((l) => l.cle === cle)!;
    const a = d.pnlAnnuel.lignes.find((l) => l.cle === cle)!;
    for (const annee of d.annees) {
      const exporte = arrondir(d.mois.filter((c) => c.startsWith(`${annee}-`)).reduce((t, c) => t + (m.valeurs[cleAAAAMM(c)] ?? 0), 0));
      controles.push({ libelle, annee, exporte, application: a.valeurs[annee] ?? 0, ecart: arrondir(exporte - (a.valeurs[annee] ?? 0)) });
    }
  }
  for (const i of indicateurs) {
    const dernier = d.projection.mois.filter((m) => m.cle.startsWith(`${i.annee}-`)).pop();
    const exporte = dernier?.soldeFin ?? 0;
    controles.push({ libelle: "Cash fin d'année = histogramme Cash en banque", annee: i.annee, exporte, application: i.cash, ecart: arrondir(exporte - i.cash) });
  }
  return controles;
}

function feuilleControles(classeur: ExcelJS.Workbook, d: DonneesAudit) {
  const f = classeur.addWorksheet("Contrôles");
  f.columns = [
    { header: "Contrôle", key: "libelle", width: 52 },
    { header: "Année", key: "annee", width: 10 },
    { header: "Valeur de l'export", key: "exporte", width: 20, style: { numFmt: FMT_EUR } },
    { header: "Valeur de l'application", key: "application", width: 22, style: { numFmt: FMT_EUR } },
    { header: "Écart", key: "ecart", width: 14, style: { numFmt: FMT_EUR } },
  ];
  f.getRow(1).font = { bold: true };
  for (const c of controlesAudit(d)) {
    const r = f.addRow(c);
    r.getCell(5).value = { formula: `C${r.number}-D${r.number}`, result: c.ecart };
  }
  f.addRow([]);
  f.addRow(["Anomalies signalées par le moteur"]).font = { bold: true };
  if (d.projection.anomalies.length === 0) f.addRow(["Aucune."]);
  for (const a of d.projection.anomalies) {
    const m = d.params.modeles.find((x) => x.id === a.modeleId);
    f.addRow([`${m ? nomModele(m) : "Modèle"} — ${a.message}`]);
  }
  f.views = [{ state: "frozen", xSplit: 1, ySplit: 1 }];
}

// ------------------------------------------------------------------------------------------------
// Classeur
// ------------------------------------------------------------------------------------------------

export function construireClasseurLongTerme(params: ParametresExportLongTerme): { classeur: ExcelJS.Workbook; donnees: DonneesAudit } {
  const maintenant = params.maintenant ?? new Date();
  const d = donneesAudit(params);
  const classeur = new ExcelJS.Workbook();
  classeur.creator = "Novanta";
  classeur.created = maintenant;
  // Les contrôles sont des formules simples : Excel les recalcule à l'ouverture (valeurs en cache
  // aussi écrites ; un résultat nul n'est pas conservé par ExcelJS).
  classeur.calcProperties.fullCalcOnLoad = true;
  feuillePnl(classeur, d);
  if (d.hybride) feuillePnl(classeur, d, true);
  feuilleTresorerie(classeur, d);
  feuillePont(classeur, d);
  feuilleBfr(classeur, d);
  feuilleHypotheses(classeur, d, maintenant);
  feuilleScenarios(classeur, d);
  feuilleControles(classeur, d);
  return { classeur, donnees: d };
}

export async function genererExportLongTerme(params: ParametresExportLongTerme): Promise<Blob> {
  const { classeur } = construireClasseurLongTerme(params);
  const buffer = await classeur.xlsx.writeBuffer();
  return new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

export function nomFichierExportLongTerme(jour: string = todayISO()): string {
  return `Novanta_Long_terme_${jour}.xlsx`;
}
