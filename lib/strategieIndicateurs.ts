import type { ProjectionStrategique } from "./strategieConsolidation";
import type { PnlLongTerme } from "./strategiePnl";

// Indicateurs annuels des histogrammes du Long terme (vue Évolution → Graphiques). Rien n'est
// recalculé ici : CA et EBITDA sont LUS sur le P&L annuel (mêmes chiffres, au centime) ; le cash en
// banque est LU sur la projection consolidée (frontière J+180 comprise).

export type CleIndicateur = "ca" | "ebitda" | "cash";

export interface IndicateurAnnuel {
  annee: number;
  ca: number;
  ebitda: number;
  // Trésorerie en fin d'année : un STOCK, le solde du dernier mois projeté de l'année (jamais une
  // somme, une moyenne, un flux ou un point bas).
  cash: number;
  dateCash: string; // date effective de ce solde (fin d'horizon pour une année incomplète)
  anneeComplete: boolean; // le dernier solde est celui du 31 décembre
}

export function indicateursAnnuels(projection: ProjectionStrategique, pnl: PnlLongTerme): IndicateurAnnuel[] {
  const ca = pnl.lignes.find((l) => l.cle === "ca")!.valeurs;
  const ebitda = pnl.lignes.find((l) => l.cle === "ebitda_solde")!.valeurs;
  return pnl.annees.map((annee) => {
    const mois = projection.mois.filter((m) => m.cle.startsWith(`${annee}-`));
    const dernier = mois[mois.length - 1];
    return {
      annee,
      ca: ca[annee] ?? 0,
      ebitda: ebitda[annee] ?? 0,
      cash: dernier?.soldeFin ?? 0,
      dateCash: dernier?.fin ?? `${annee}-12-31`,
      anneeComplete: !!dernier && dernier.fin.endsWith("-12-31"),
    };
  });
}

/** Années du P&L d'une projection (années touchées par l'horizon). */
export function anneesProjection(projection: ProjectionStrategique): number[] {
  return [...new Set(projection.mois.map((m) => Number(m.cle.slice(0, 4))))];
}
