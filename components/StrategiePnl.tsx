"use client";

import { formatMontantComptable, formatPourcentage } from "@/lib/format";
import type { PnlLongTerme } from "@/lib/strategiePnl";

// P&L annuel du Long terme : années en colonnes, mêmes étages et mêmes soldes que Passé
// (lib/strategiePnl.ts). `ecart` : la fiche d'un scénario montre l'écart avec − sans.

interface Props {
  pnl: PnlLongTerme;
  ecart?: boolean;
}

function formatPoints(fraction: number): string {
  const points = Math.round(fraction * 1000) / 10;
  return `${points > 0 ? "+" : ""}${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 }).format(points)} pt`;
}

export default function StrategiePnl({ pnl, ecart = false }: Props) {
  const { annees } = pnl;
  return (
    <div className="strategie-pnl">
      <div className="strategie-impact__defilement">
        <table className="strategie-impact strategie-pnl__table">
          <thead>
            <tr>
              <th scope="col">{ecart ? "Écart avec / sans" : "P&L annuel"}</th>
              {annees.map((a) => (
                <th key={a} scope="col">
                  {a}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pnl.lignes.map((l) => (
              <FragmentLigne key={l.cle} ligne={l} annees={annees} ecart={ecart} />
            ))}
          </tbody>
          {pnl.horsPnl.length > 0 && (
            <tbody className="strategie-pnl__hors">
              <tr>
                <th scope="rowgroup" colSpan={annees.length + 1}>
                  Hors P&amp;L (trésorerie)
                </th>
              </tr>
              {pnl.horsPnl.map((l) => (
                <tr key={l.cle}>
                  <th scope="row">{l.libelle}</th>
                  {annees.map((a) => (
                    <td key={a}>{formatMontantComptable(l.valeurs[a])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          )}
        </table>
      </div>
      {pnl.aClasser && (
        <p className="fiabilite-alerte">
          * Des dépenses n&apos;ont pas d&apos;étage P&amp;L (« À classer ») : elles sont comptées dans les dépenses, mais les marges et l&apos;EBITDA marqués * peuvent
          changer une fois classées. Choisissez leur étage dans l&apos;Activité actuelle ou le scénario.
        </p>
      )}
      <p className="fiabilite-note">
        P&amp;L établi sur les hypothèses économiques annuelles (Activité actuelle et scénarios actifs, effets induits compris), en années entières : la frontière
        des 180 jours ne s&apos;applique qu&apos;à la trésorerie. Ni emprunts, ni BFR, ni apports dans les marges ; ni amortissements, ni impôts.
      </p>
    </div>
  );
}

function FragmentLigne({ ligne, annees, ecart }: { ligne: PnlLongTerme["lignes"][number]; annees: number[]; ecart: boolean }) {
  const solde = ligne.niveau !== "cout";
  return (
    <>
      <tr className={solde ? "strategie-pnl__solde" : undefined}>
        <th scope="row">{ligne.libelle}</th>
        {annees.map((a) => (
          <td key={a}>
            {formatMontantComptable(ligne.valeurs[a])}
            {ligne.incomplet?.[a] && <span className="strategie-pnl__incomplet"> *</span>}
          </td>
        ))}
      </tr>
      {ligne.ratios && (
        <tr className="strategie-pnl__ratio">
          <th scope="row">{ligne.libelle} %</th>
          {annees.map((a) => {
            const r = ligne.ratios![a];
            return <td key={a}>{r === null ? "—" : ecart ? formatPoints(r) : formatPourcentage(r)}</td>;
          })}
        </tr>
      )}
    </>
  );
}
