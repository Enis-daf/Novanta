"use client";

import { Fragment, useState } from "react";
import { formatMontantComptable, formatPourcentage } from "@/lib/format";
import type { LignePnl, PnlLongTerme } from "@/lib/strategiePnl";

// P&L annuel du Long terme, lecture de dirigeant : soldes toujours visibles (marge brute, marge
// contributive, EBITDA mis en avant), catégories repliées par défaut et dépliables une à une, détail
// des lignes au troisième niveau. Années en colonnes. `ecart` : écart avec − sans (fiche scénario).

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
  const [ouvertes, setOuvertes] = useState<Set<string>>(new Set());
  const basculer = (cle: string) =>
    setOuvertes((o) => {
      const n = new Set(o);
      if (n.has(cle)) n.delete(cle);
      else n.add(cle);
      return n;
    });

  const cellules = (valeurs: Record<number, number>, incomplet?: Record<number, boolean>) =>
    annees.map((a) => (
      <td key={a}>
        {formatMontantComptable(valeurs[a])}
        {incomplet?.[a] && <span className="strategie-pnl__marque">*</span>}
      </td>
    ));

  const ligneCategorie = (l: LignePnl) => {
    const details = l.details ?? [];
    // Une seule ligne : le détail répéterait la catégorie.
    const depliable = details.length > 1;
    const ouverte = depliable && ouvertes.has(l.cle);
    const classe = l.niveau === "secondaire" ? "strategie-pnl__secondaire" : "strategie-pnl__categorie";
    return (
      <Fragment key={l.cle}>
        <tr className={classe}>
          <th scope="row">
            {depliable ? (
              <button type="button" className="strategie-pnl__chevron" aria-expanded={ouverte} onClick={() => basculer(l.cle)}>
                <span aria-hidden="true">{ouverte ? "▾" : "▸"}</span> {l.libelle}
              </button>
            ) : (
              <span className="strategie-pnl__sans-chevron">{l.libelle}</span>
            )}
          </th>
          {cellules(l.valeurs)}
        </tr>
        {ouverte &&
          details.map((d) => (
            <tr key={d.cle} className="strategie-pnl__detail">
              <th scope="row">{d.libelle}</th>
              {cellules(d.valeurs)}
            </tr>
          ))}
      </Fragment>
    );
  };

  const ligneSolde = (l: LignePnl) => (
    <Fragment key={l.cle}>
      <tr className={`strategie-pnl__solde${l.cle === "ebitda_solde" ? " strategie-pnl__ebitda" : ""}`}>
        <th scope="row">{l.libelle}</th>
        {cellules(l.valeurs, l.incomplet)}
      </tr>
      {l.ratios && (
        <tr className={`strategie-pnl__ratio${l.cle === "ebitda_solde" ? " strategie-pnl__ratio--ebitda" : ""}`}>
          <th scope="row">% du CA</th>
          {annees.map((a) => {
            const r = l.ratios![a];
            return <td key={a}>{r === null ? "—" : ecart ? formatPoints(r) : formatPourcentage(r)}</td>;
          })}
        </tr>
      )}
    </Fragment>
  );

  const horsOuvert = ouvertes.has("__hors");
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
          <tbody>{pnl.lignes.map((l) => (l.niveau === "solde" ? ligneSolde(l) : ligneCategorie(l)))}</tbody>
          {pnl.horsPnl.length > 0 && (
            <tbody>
              <tr className="strategie-pnl__secondaire">
                <th scope="row">
                  <button type="button" className="strategie-pnl__chevron" aria-expanded={horsOuvert} onClick={() => basculer("__hors")}>
                    <span aria-hidden="true">{horsOuvert ? "▾" : "▸"}</span> Hors P&amp;L (trésorerie)
                  </button>
                </th>
                {annees.map((a) => (
                  <td key={a} />
                ))}
              </tr>
              {horsOuvert &&
                pnl.horsPnl.map((l) => (
                  <tr key={l.cle} className="strategie-pnl__detail strategie-pnl__secondaire">
                    <th scope="row">{l.libelle}</th>
                    {cellules(l.valeurs)}
                  </tr>
                ))}
            </tbody>
          )}
        </table>
      </div>
      <p className="strategie-pnl__note">
        {pnl.aClasser && "* Dépenses sans étage P&L : les soldes marqués peuvent changer une fois classées. "}
        Hypothèses économiques annuelles, années entières (la frontière des 180 jours ne vaut que pour la trésorerie). Ni emprunts, ni BFR, ni
        amortissements, ni impôts.
      </p>
    </div>
  );
}
