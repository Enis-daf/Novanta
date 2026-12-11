import { libelleEtagePnl } from "./pastCategoryMapping";
import { LIBELLE_A_CLASSER } from "./futurPnl";
import type { ResultatEntreprise } from "./strategieConsolidation";
import { cibleDe, estLigneCa, lignesCiblees, niveauBfrResultat, ResultatModele, Serie, sommeAnnee } from "./strategieMoteur";

// Périodes : une année (2027) ou un mois au format AAAAMM (202703, export d'audit). Une date entre
// dans une période quand sa forme compacte (AAAAMMJJ) commence par elle : même règle que
// sommeAnnee pour une année, étendue au mois. UN SEUL calcul pour le P&L annuel et mensuel.
const compacte = (date: string) => date.replace(/-/g, "");

function sommePeriode(serie: Serie, periode: number): number {
  const prefixe = String(periode);
  if (prefixe.length === 4) return sommeAnnee(serie, periode);
  return arrondir(serie.points.reduce((a, p) => (compacte(p.date).startsWith(prefixe) ? a + p.montant : a), 0));
}

// P&L analytique annuel du Long terme. Fonctions pures.
//
// Même lecture économique que Passé : mêmes étages (lib/pastCategoryMapping.ts::ETAGES_PNL, mêmes
// libellés), mêmes soldes et même convention (Marge brute = CA + Coûts directs, Marge contributive =
// Marge brute + Autres coûts variables, EBITDA = Marge contributive + Coûts de structure — la
// définition de lib/pastHtEstime.ts ; coûts négatifs ; ratios rapportés au CA). Seul le premier étage
// change de nom : ici un chiffre d'affaires économique, là-bas des encaissements bancaires.
//
// Trois niveaux : soldes (toujours visibles), catégories (étages), lignes qui les composent (détail).
// L'Extra P&L n'est pas affiché dans cette vue de dirigeant (sous l'EBITDA, il ne change aucun
// solde) ; ses flux restent dans la trésorerie.
//
// Le P&L repose sur les HYPOTHÈSES économiques annuelles (Activité actuelle consolidée + scénarios
// actifs, effets directs et indirects), jamais sur les flux de trésorerie : la frontière J+180 ne
// s'applique qu'à la consolidation de trésorerie, pas ici. N'y entrent pas : autres entrées
// (subventions, apports, cessions), emprunts (versement, capital, intérêts — Novanta n'a pas d'étage
// de charges financières), variation du BFR, dépenses classées Financement. Elles sont montrées à
// part, « hors P&L ». Une dépense sans étage reste comptée dans les dépenses, sous « À classer », et
// rend incomplets les soldes qu'elle pourrait modifier. Ni amortissement, ni impôt.

export const LIBELLE_CA = "Chiffre d'affaires";

export type CleLignePnl = "ca" | "gross_margin" | "marge_brute" | "contribution_margin" | "marge_contributive" | "ebitda" | "ebitda_solde" | "a_classer";

/** Ligne qui compose une catégorie (niveau 3). Clé : modèle et ligne. */
export interface DetailPnl {
  cle: string;
  libelle: string;
  valeurs: Record<number, number>;
}

export interface LignePnl {
  cle: CleLignePnl;
  libelle: string;
  // categorie : étage (CA, coûts), dépliable ; solde : agrégat ; secondaire : information discrète.
  niveau: "categorie" | "solde" | "secondaire";
  valeurs: Record<number, number>;
  ratios?: Record<number, number | null>; // soldes : rapportés au CA
  // Soldes : une dépense « À classer » cette année-là pourrait les modifier.
  incomplet?: Record<number, boolean>;
  details?: DetailPnl[]; // catégories : lignes non nulles qui la composent
}

export type CleHorsPnl = "autres_entrees" | "financement" | "emprunts_versements" | "emprunts_capital" | "emprunts_interets" | "bfr" | "financement_constate" | "tva";

/** Libellés (et ordre) des lignes hors P&L. Les deux dernières ne viennent que du P&L hybride (lib/pnlHybride.ts). */
export const LIBELLES_HORS_PNL: Record<CleHorsPnl, string> = {
  autres_entrees: "Autres entrées (subventions, apports, cessions…)",
  financement: "Dépenses classées Financement",
  emprunts_versements: "Emprunts : versements reçus",
  emprunts_capital: "Emprunts : remboursement du capital",
  emprunts_interets: "Emprunts : intérêts",
  bfr: "Variation du BFR",
  financement_constate: "Financement et virements (constatés ou prévus dans Futur)",
  tva: "TVA payée ou remboursée (constatée ou prévue dans Futur)",
};

export interface LigneHorsPnl {
  cle: CleHorsPnl;
  libelle: string;
  valeurs: Record<number, number>; // signe de trésorerie : + entrée, − sortie
}

export interface PnlLongTerme {
  annees: number[];
  lignes: LignePnl[];
  horsPnl: LigneHorsPnl[]; // lignes non nulles seulement
  aClasser: boolean; // au moins une dépense sans étage, une année affichée
  // Extra P&L (sous l'EBITDA, non affiché dans la vue de dirigeant) : exposé pour l'export d'audit.
  extraPnl: { valeurs: Record<number, number>; details: DetailPnl[] };
}

const arrondir = (n: number) => Math.round(n * 100) / 100;

function zeros(annees: number[]): Record<number, number> {
  return Object.fromEntries(annees.map((a) => [a, 0]));
}

/** Contributeurs du P&L : Activité actuelle consolidée et scénarios du calcul (actifs). */
function contributeurs(entreprise: ResultatEntreprise): ResultatModele[] {
  return [...(entreprise.activite ? [entreprise.activite] : []), ...entreprise.scenarios.values()];
}

type Categorie = "ca" | "gross_margin" | "contribution_margin" | "ebitda" | "extra_pnl" | "a_classer";

/**
 * Série d'une ligne pour le P&L. Activité actuelle : série CONSOLIDÉE (ligne + modifications des
 * scénarios actifs qui la visent, CA comme dépense) ; sans modification, elle est égale à la série
 * propre. Scénario : série propre (la part rattachée à l'Activité actuelle est retirée plus bas).
 */
function seriePnl(resultat: ResultatModele, ligneId: string): Serie | null {
  if (resultat.modele.type === "activite") return resultat.consolidees.get(ligneId) ?? resultat.propres.get(ligneId) ?? null;
  return resultat.propres.get(ligneId) ?? null;
}

export function pnlLongTerme(entreprise: ResultatEntreprise, annees: number[]): PnlLongTerme {
  return pnlParPeriodes(entreprise, annees);
}

/**
 * P&L mensuel (export d'audit) : MÊME calcul que pnlLongTerme, par mois. Clés AAAAMM ; `annees` du
 * résultat contient ces clés. Ratios rapportés au CA du mois.
 */
export function pnlLongTermeMensuel(entreprise: ResultatEntreprise, mois: string[]): PnlLongTerme {
  return pnlParPeriodes(entreprise, mois.map((m) => Number(compacte(m))));
}

function pnlParPeriodes(entreprise: ResultatEntreprise, annees: number[]): PnlLongTerme {
  const totaux: Record<Categorie, Record<number, number>> = {
    ca: zeros(annees),
    gross_margin: zeros(annees),
    contribution_margin: zeros(annees),
    ebitda: zeros(annees),
    extra_pnl: zeros(annees),
    a_classer: zeros(annees),
  };
  const details: Record<Categorie, DetailPnl[]> = { ca: [], gross_margin: [], contribution_margin: [], ebitda: [], extra_pnl: [], a_classer: [] };
  const hors: Record<Exclude<CleHorsPnl, "financement_constate" | "tva">, Record<number, number>> = {
    autres_entrees: zeros(annees),
    financement: zeros(annees),
    emprunts_versements: zeros(annees),
    emprunts_capital: zeros(annees),
    emprunts_interets: zeros(annees),
    bfr: zeros(annees),
  };

  for (const resultat of contributeurs(entreprise)) {
    const scenario = resultat.modele.type === "scenario";
    for (const ligne of resultat.modele.lignes) {
      const ca = estLigneCa(ligne);
      const serie = seriePnl(resultat, ligne.id);
      if (!serie) continue;
      // Scénario : la part d'une modification rattachée à une ligne de l'Activité actuelle (CA ou
      // dépense) est déjà dans cette ligne (détail, même étage) ; seule la part non rattachée
      // (nouvelle source, nouvelle dépense) apparaît sous le scénario.
      const rattachee = scenario ? resultat.attribuees.get(ligne.id) : undefined;
      const categorie: Categorie | null =
        ligne.direction === "entree" ? (ca ? "ca" : null) : ligne.etage === "financing" ? null : ((ligne.etage ?? "a_classer") as Categorie);
      const valeurs = zeros(annees);
      for (const annee of annees) {
        const montant = sommePeriode(serie, annee);
        if (montant === 0) continue;
        if (ligne.direction === "entree") {
          if (ca) {
            const net = arrondir(montant - (rattachee ? sommePeriode(rattachee, annee) : 0));
            totaux.ca[annee] += net;
            valeurs[annee] = net;
          } else hors.autres_entrees[annee] += montant;
        } else if (ligne.etage === "financing") hors.financement[annee] -= arrondir(montant - (rattachee ? sommePeriode(rattachee, annee) : 0));
        else {
          const net = arrondir(montant - (rattachee ? sommePeriode(rattachee, annee) : 0));
          totaux[categorie!][annee] -= net;
          valeurs[annee] = arrondir(-net);
        }
      }
      if (categorie && annees.some((a) => valeurs[a] !== 0)) {
        const nom = ligne.libelle.trim() || "(sans libellé)";
        details[categorie].push({ cle: `${resultat.modele.id}:${ligne.id}`, libelle: scenario ? `${nom} — ${resultat.modele.nom.trim() || "scénario"}` : nom, valeurs });
      }
    }
    // Trésorerie hors P&L : BFR et emprunts, tels que le moteur les date (dans l'horizon calculé).
    for (const f of resultat.flux) {
      const annee = Number(compacte(f.date).slice(0, String(annees[0] ?? "").length));
      if (!(annee in totaux.ca)) continue;
      if (f.nature === "bfr") hors.bfr[annee] += f.montant;
      else if (f.nature === "emprunt_versement") hors.emprunts_versements[annee] += f.montant;
      else if (f.nature === "emprunt_capital") hors.emprunts_capital[annee] += f.montant;
      else if (f.nature === "emprunt_interets") hors.emprunts_interets[annee] += f.montant;
    }
  }

  const ca = totaux.ca;
  const ratio = (v: Record<number, number>) => Object.fromEntries(annees.map((a) => [a, ca[a] === 0 ? null : arrondir(v[a]) / arrondir(ca[a])]));
  const somme = (...parts: Record<number, number>[]) => Object.fromEntries(annees.map((a) => [a, arrondir(parts.reduce((t, p) => t + p[a], 0))]));
  const arrondis = (v: Record<number, number>) => Object.fromEntries(annees.map((a) => [a, arrondir(v[a])]));
  const incomplet = Object.fromEntries(annees.map((a) => [a, arrondir(totaux.a_classer[a]) !== 0]));

  const margeBrute = somme(ca, totaux.gross_margin);
  const margeContributive = somme(margeBrute, totaux.contribution_margin);
  const ebitda = somme(margeContributive, totaux.ebitda);
  const categorie = (cle: Exclude<Categorie, "extra_pnl">, libelle: string, niveau: LignePnl["niveau"] = "categorie"): LignePnl => ({
    cle,
    libelle,
    niveau,
    valeurs: arrondis(totaux[cle]),
    details: details[cle],
  });

  const lignes: LignePnl[] = [
    categorie("ca", LIBELLE_CA),
    categorie("gross_margin", libelleEtagePnl("gross_margin")),
    { cle: "marge_brute", libelle: "Marge brute", niveau: "solde", valeurs: margeBrute, ratios: ratio(margeBrute), incomplet },
    categorie("contribution_margin", libelleEtagePnl("contribution_margin")),
    { cle: "marge_contributive", libelle: "Marge contributive", niveau: "solde", valeurs: margeContributive, ratios: ratio(margeContributive), incomplet },
    categorie("ebitda", libelleEtagePnl("ebitda")),
    { cle: "ebitda_solde", libelle: "EBITDA", niveau: "solde", valeurs: ebitda, ratios: ratio(ebitda), incomplet },
  ];
  const aClasser = annees.some((a) => incomplet[a]);
  if (aClasser) lignes.push(categorie("a_classer", `Dépenses ${LIBELLE_A_CLASSER.toLowerCase()}`, "secondaire"));

  const horsPnl = (Object.keys(hors) as (keyof typeof hors)[])
    .map((cle) => ({ cle, libelle: LIBELLES_HORS_PNL[cle], valeurs: arrondis(hors[cle]) }))
    .filter((l) => annees.some((a) => l.valeurs[a] !== 0));

  return { annees, lignes, horsPnl, aClasser, extraPnl: { valeurs: arrondis(totaux.extra_pnl), details: details.extra_pnl } };
}

function ecartValeurs(annees: number[], a?: Record<number, number>, b?: Record<number, number>): Record<number, number> {
  return Object.fromEntries(annees.map((an) => [an, arrondir((a?.[an] ?? 0) - (b?.[an] ?? 0))]));
}

/** Écart avec − sans, ligne à ligne et détail compris (ratios : écart en points de CA). Fiche d'un scénario. */
export function ecartPnl(avec: PnlLongTerme, sans: PnlLongTerme): PnlLongTerme {
  const annees = avec.annees;
  const parCle = new Map(sans.lignes.map((l) => [l.cle, l]));
  const lignes = avec.lignes.map((l) => {
    const s = parCle.get(l.cle);
    const valeurs = ecartValeurs(annees, l.valeurs, s?.valeurs);
    const ratios = l.ratios
      ? Object.fromEntries(annees.map((a) => [a, l.ratios![a] === null || s?.ratios?.[a] === null || s?.ratios?.[a] === undefined ? null : l.ratios![a]! - s.ratios[a]!]))
      : undefined;
    let details: DetailPnl[] | undefined;
    if (l.details) {
      const sansDetails = new Map((s?.details ?? []).map((d) => [d.cle, d]));
      const cles = [...new Set([...l.details.map((d) => d.cle), ...sansDetails.keys()])];
      details = cles
        .map((cle) => {
          const a = l.details!.find((d) => d.cle === cle);
          const b = sansDetails.get(cle);
          return { cle, libelle: (a ?? b)!.libelle, valeurs: ecartValeurs(annees, a?.valeurs, b?.valeurs) };
        })
        .filter((d) => annees.some((an) => d.valeurs[an] !== 0));
    }
    return { ...l, valeurs, ...(ratios ? { ratios } : {}), ...(details ? { details } : {}) };
  });
  const horsSans = new Map(sans.horsPnl.map((l) => [l.cle, l]));
  const cles = [...new Set([...avec.horsPnl.map((l) => l.cle), ...sans.horsPnl.map((l) => l.cle)])];
  const horsPnl = cles
    .map((cle) => {
      const a = avec.horsPnl.find((l) => l.cle === cle);
      const s = horsSans.get(cle);
      return { cle, libelle: (a ?? s)!.libelle, valeurs: ecartValeurs(annees, a?.valeurs, s?.valeurs) };
    })
    .filter((l) => annees.some((an) => l.valeurs[an] !== 0));
  return { annees, lignes, horsPnl, aClasser: avec.aClasser || sans.aClasser, extraPnl: { valeurs: ecartValeurs(annees, avec.extraPnl.valeurs, sans.extraPnl.valeurs), details: [] } };
}

// ------------------------------------------------------------------------------------------------
// Effets d'un scénario sur l'Activité actuelle (fiche du scénario)
// ------------------------------------------------------------------------------------------------

export interface EffetLigne {
  id: string;
  libelle: string;
  nature: "ca" | "entree" | "charge";
  modifiee: boolean; // CA modifié directement par le scénario (sinon : effet induit, calculé)
  valeurs: Record<number, number>; // avec − sans, montant économique de l'année (charge : + = hausse)
}

export interface EffetsScenario {
  lignes: EffetLigne[];
  bfr: Record<number, number> | null; // BFR cible en fin d'année, avec − sans
  nonRepercutes: string[]; // dépendances des CA modifiés dont le suivi des scénarios est décoché
}

/**
 * Effets du scénario sur chaque ligne de l'Activité actuelle (avec − sans, tout recalculé dans les
 * deux configurations), en années entières : les CA qu'il modifie et ce que le moteur en déduit
 * (charges, CA calculés, BFR). Rien à ressaisir dans le scénario.
 */
export function effetsSurActivite(avec: ResultatEntreprise, sans: ResultatEntreprise, scenarioId: string, annees: number[]): EffetsScenario {
  const a = avec.activite;
  const s = sans.activite;
  const scenario = avec.scenarios.get(scenarioId)?.modele;
  if (!a || !s || !scenario) return { lignes: [], bfr: null, nonRepercutes: [] };
  const modifiees = new Set(
    scenario.lignes.flatMap((l) => {
      const cible = cibleDe(l, a.modele.lignes);
      return cible ? lignesCiblees(cible, a.modele.lignes) : [];
    })
  );
  const lignes: EffetLigne[] = [];
  for (const ligne of a.modele.lignes) {
    // Série consolidée : CA ou dépense modifiés par le scénario compris (égale à la propre sinon).
    const avecSerie = a.consolidees.get(ligne.id) ?? a.propres.get(ligne.id);
    const sansSerie = s.consolidees.get(ligne.id) ?? s.propres.get(ligne.id);
    const valeurs = Object.fromEntries(annees.map((an) => [an, arrondir((avecSerie ? sommeAnnee(avecSerie, an) : 0) - (sansSerie ? sommeAnnee(sansSerie, an) : 0))]));
    if (!annees.some((an) => valeurs[an] !== 0)) continue;
    lignes.push({
      id: ligne.id,
      libelle: ligne.libelle.trim() || "(sans libellé)",
      nature: ligne.direction === "sortie" ? "charge" : estLigneCa(ligne) ? "ca" : "entree",
      modifiee: modifiees.has(ligne.id),
      valeurs,
    });
  }
  lignes.sort((x, y) => Number(y.modifiee) - Number(x.modifiee));
  const bfr = a.bfr ? Object.fromEntries(annees.map((an) => [an, arrondir(niveauBfrResultat(a, `${an}-12-31`) - niveauBfrResultat(s, `${an}-12-31`))])) : null;
  const nonRepercutes = a.modele.lignes
    .filter((l) => l.mode === "calcule" && l.sources?.perimetre === "modele" && l.sources.type === "lignes" && !l.sources.inclureScenarios && l.sources.ids.some((id) => modifiees.has(id)))
    .map((l) => l.libelle.trim() || "(sans libellé)");
  if (a.modele.bfr?.sources.type === "lignes" && !a.modele.bfr.sources.inclureScenarios && a.modele.bfr.sources.ids.some((id) => modifiees.has(id))) nonRepercutes.push("BFR");
  return { lignes, bfr: bfr && annees.some((an) => bfr[an] !== 0) ? bfr : null, nonRepercutes };
}
