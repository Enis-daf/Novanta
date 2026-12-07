import { libelleEtagePnl } from "./pastCategoryMapping";
import { LIBELLE_A_CLASSER } from "./futurPnl";
import type { ResultatEntreprise } from "./strategieConsolidation";
import { estLigneCa, ResultatModele, sommeAnnee } from "./strategieMoteur";

// P&L analytique annuel du Long terme. Fonctions pures.
//
// Même lecture économique que Passé : mêmes étages (lib/pastCategoryMapping.ts::ETAGES_PNL, mêmes
// libellés), mêmes soldes et même convention (Marge brute = CA + Coûts directs, Marge contributive =
// Marge brute + Autres coûts variables, EBITDA = Marge contributive + Coûts de structure ; coûts
// négatifs ; ratios rapportés au CA). Seul le premier étage change de nom : ici un chiffre
// d'affaires économique, là-bas des encaissements bancaires.
//
// Le P&L repose sur les HYPOTHÈSES économiques annuelles (Activité actuelle consolidée + scénarios
// actifs, effets directs et indirects), jamais sur les flux de trésorerie : la frontière J+180 ne
// s'applique qu'à la consolidation de trésorerie, pas ici. N'y entrent pas : autres entrées
// (subventions, apports, cessions), emprunts (versement, capital, intérêts — Novanta n'a pas d'étage
// de charges financières), variation du BFR, dépenses classées Financement. Elles sont montrées à
// part, « hors P&L ». Une dépense sans étage reste comptée dans les dépenses, sous « À classer », et
// rend incomplets les soldes qu'elle pourrait modifier. Ni amortissement, ni impôt.

export const LIBELLE_CA = "Chiffre d'affaires";

export type CleLignePnl =
  | "ca"
  | "gross_margin"
  | "marge_brute"
  | "contribution_margin"
  | "marge_contributive"
  | "ebitda"
  | "ebitda_solde"
  | "extra_pnl"
  | "a_classer";

export interface LignePnl {
  cle: CleLignePnl;
  libelle: string;
  niveau: "titre" | "cout" | "solde";
  valeurs: Record<number, number>;
  ratios?: Record<number, number | null>; // soldes : rapportés au CA
  // Soldes : une dépense « À classer » cette année-là pourrait les modifier.
  incomplet?: Record<number, boolean>;
}

export type CleHorsPnl = "autres_entrees" | "financement" | "emprunts_versements" | "emprunts_capital" | "emprunts_interets" | "bfr";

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
}

const arrondir = (n: number) => Math.round(n * 100) / 100;

function zeros(annees: number[]): Record<number, number> {
  return Object.fromEntries(annees.map((a) => [a, 0]));
}

/** Contributeurs du P&L : Activité actuelle consolidée et scénarios du calcul (actifs). */
function contributeurs(entreprise: ResultatEntreprise): ResultatModele[] {
  return [...(entreprise.activite ? [entreprise.activite] : []), ...entreprise.scenarios.values()];
}

export function pnlLongTerme(entreprise: ResultatEntreprise, annees: number[]): PnlLongTerme {
  const ca = zeros(annees);
  const couts: Record<"gross_margin" | "contribution_margin" | "ebitda" | "extra_pnl" | "a_classer", Record<number, number>> = {
    gross_margin: zeros(annees),
    contribution_margin: zeros(annees),
    ebitda: zeros(annees),
    extra_pnl: zeros(annees),
    a_classer: zeros(annees),
  };
  const hors: Record<CleHorsPnl, Record<number, number>> = {
    autres_entrees: zeros(annees),
    financement: zeros(annees),
    emprunts_versements: zeros(annees),
    emprunts_capital: zeros(annees),
    emprunts_interets: zeros(annees),
    bfr: zeros(annees),
  };

  for (const resultat of contributeurs(entreprise)) {
    for (const ligne of resultat.modele.lignes) {
      const serie = resultat.propres.get(ligne.id);
      if (!serie) continue;
      for (const annee of annees) {
        const montant = sommeAnnee(serie, annee);
        if (montant === 0) continue;
        if (ligne.direction === "entree") {
          if (estLigneCa(ligne)) ca[annee] += montant;
          else hors.autres_entrees[annee] += montant;
        } else if (ligne.etage === "financing") hors.financement[annee] -= montant;
        else couts[ligne.etage ?? "a_classer"][annee] -= montant;
      }
    }
    // Trésorerie hors P&L : BFR et emprunts, tels que le moteur les date (dans l'horizon calculé).
    for (const f of resultat.flux) {
      const annee = Number(f.date.slice(0, 4));
      if (!(annee in ca)) continue;
      if (f.nature === "bfr") hors.bfr[annee] += f.montant;
      else if (f.nature === "emprunt_versement") hors.emprunts_versements[annee] += f.montant;
      else if (f.nature === "emprunt_capital") hors.emprunts_capital[annee] += f.montant;
      else if (f.nature === "emprunt_interets") hors.emprunts_interets[annee] += f.montant;
    }
  }

  const ratio = (v: Record<number, number>) => Object.fromEntries(annees.map((a) => [a, ca[a] === 0 ? null : arrondir(v[a]) / arrondir(ca[a])]));
  const somme = (...parts: Record<number, number>[]) => Object.fromEntries(annees.map((a) => [a, arrondir(parts.reduce((t, p) => t + p[a], 0))]));
  const arrondis = (v: Record<number, number>) => Object.fromEntries(annees.map((a) => [a, arrondir(v[a])]));
  const incomplet = Object.fromEntries(annees.map((a) => [a, arrondir(couts.a_classer[a]) !== 0]));

  const margeBrute = somme(ca, couts.gross_margin);
  const margeContributive = somme(margeBrute, couts.contribution_margin);
  const ebitda = somme(margeContributive, couts.ebitda);

  const lignes: LignePnl[] = [
    { cle: "ca", libelle: LIBELLE_CA, niveau: "titre", valeurs: arrondis(ca) },
    { cle: "gross_margin", libelle: libelleEtagePnl("gross_margin"), niveau: "cout", valeurs: arrondis(couts.gross_margin) },
    { cle: "marge_brute", libelle: "Marge brute", niveau: "solde", valeurs: margeBrute, ratios: ratio(margeBrute), incomplet },
    { cle: "contribution_margin", libelle: libelleEtagePnl("contribution_margin"), niveau: "cout", valeurs: arrondis(couts.contribution_margin) },
    { cle: "marge_contributive", libelle: "Marge contributive", niveau: "solde", valeurs: margeContributive, ratios: ratio(margeContributive), incomplet },
    { cle: "ebitda", libelle: libelleEtagePnl("ebitda"), niveau: "cout", valeurs: arrondis(couts.ebitda) },
    { cle: "ebitda_solde", libelle: "EBITDA", niveau: "solde", valeurs: ebitda, ratios: ratio(ebitda), incomplet },
    { cle: "extra_pnl", libelle: libelleEtagePnl("extra_pnl"), niveau: "cout", valeurs: arrondis(couts.extra_pnl) },
  ];
  const aClasser = annees.some((a) => incomplet[a]);
  if (aClasser) lignes.push({ cle: "a_classer", libelle: `Dépenses ${LIBELLE_A_CLASSER.toLowerCase()}`, niveau: "cout", valeurs: arrondis(couts.a_classer) });

  const LIBELLES_HORS: Record<CleHorsPnl, string> = {
    autres_entrees: "Autres entrées (subventions, apports, cessions…)",
    financement: "Dépenses classées Financement",
    emprunts_versements: "Emprunts : versements reçus",
    emprunts_capital: "Emprunts : remboursement du capital",
    emprunts_interets: "Emprunts : intérêts",
    bfr: "Variation du BFR",
  };
  const horsPnl = (Object.keys(LIBELLES_HORS) as CleHorsPnl[])
    .map((cle) => ({ cle, libelle: LIBELLES_HORS[cle], valeurs: arrondis(hors[cle]) }))
    .filter((l) => annees.some((a) => l.valeurs[a] !== 0));

  return { annees, lignes, horsPnl, aClasser };
}

/** Écart avec − sans, ligne à ligne (ratios : écart en points de CA). Fiche d'un scénario. */
export function ecartPnl(avec: PnlLongTerme, sans: PnlLongTerme): PnlLongTerme {
  const annees = avec.annees;
  const parCle = new Map(sans.lignes.map((l) => [l.cle, l]));
  const lignes = avec.lignes.map((l) => {
    const s = parCle.get(l.cle);
    const valeurs = Object.fromEntries(annees.map((a) => [a, arrondir(l.valeurs[a] - (s?.valeurs[a] ?? 0))]));
    const ratios = l.ratios
      ? Object.fromEntries(annees.map((a) => [a, l.ratios![a] === null || s?.ratios?.[a] === null || s?.ratios?.[a] === undefined ? null : l.ratios![a]! - s.ratios[a]!]))
      : undefined;
    return { ...l, valeurs, ...(ratios ? { ratios } : {}) };
  });
  const horsSans = new Map(sans.horsPnl.map((l) => [l.cle, l]));
  const cles = [...new Set([...avec.horsPnl.map((l) => l.cle), ...sans.horsPnl.map((l) => l.cle)])];
  const horsPnl = cles
    .map((cle) => {
      const a = avec.horsPnl.find((l) => l.cle === cle);
      const s = horsSans.get(cle);
      return { cle, libelle: (a ?? s)!.libelle, valeurs: Object.fromEntries(annees.map((an) => [an, arrondir((a?.valeurs[an] ?? 0) - (s?.valeurs[an] ?? 0))])) };
    })
    .filter((l) => annees.some((an) => l.valeurs[an] !== 0));
  return { annees, lignes, horsPnl, aClasser: avec.aClasser || sans.aClasser };
}
