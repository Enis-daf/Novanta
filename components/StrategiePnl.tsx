"use client";

import { Fragment, useState } from "react";
import { formatMontantComptable, formatPourcentage } from "@/lib/format";
import type { LignePnl, PnlLongTerme } from "@/lib/strategiePnl";

// P&L annuel du Long terme, présenté comme un reporting financier de direction : chiffre d'affaires et
// coûts sur fond blanc ; niveaux de marge sur fond gris clair, en gras, avec leur % du CA dans le
// même bandeau ; EBITDA, point d'aboutissement, entre deux doubles traits ; Hors P&L neutre, comme
// les coûts. Catégories repliées par défaut, détail des lignes au troisième niveau. Années en
// colonnes. `ecart` : écart avec − sans (fiche scénario). Présentation seulement : aucun calcul ici.

interface Props {
  pnl: PnlLongTerme;
  ecart?: boolean;
  // Années non entièrement construites à partir du modèle Long terme (P&L continu, lib/pnlHybride.ts).
  anneesMarquees?: number[];
  limites?: string[];
}

function formatPoints(fraction: number): string {
  const points = Math.round(fraction * 1000) / 10;
  return `${points > 0 ? "+" : ""}${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 }).format(points)} pt`;
}

export default function StrategiePnl({ pnl, ecart = false, anneesMarquees = [], limites = [] }: Props) {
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
    const classe = l.niveau === "secondaire" ? "strategie-pnl__secondaire" : `strategie-pnl__categorie${l.cle === "ca" ? " strategie-pnl__ca" : ""}`;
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

  // Marges : bandeau gris (agrégat + %). EBITDA : entre deux doubles traits, % discret dans le cadre.
  const ligneSolde = (l: LignePnl) => {
    const ebitda = l.cle === "ebitda_solde";
    return (
    <Fragment key={l.cle}>
      <tr className={ebitda ? `strategie-pnl__ebitda${l.ratios ? "" : " strategie-pnl__ebitda--seul"}` : "strategie-pnl__solde"}>
        <th scope="row">{l.libelle}</th>
        {cellules(l.valeurs, l.incomplet)}
      </tr>
      {l.ratios && (
        <tr className={ebitda ? "strategie-pnl__ratio strategie-pnl__ratio--ebitda" : "strategie-pnl__ratio strategie-pnl__ratio--marge"}>
          <th scope="row">{ebitda ? "Taux d'EBITDA" : "% du CA"}</th>
          {annees.map((a) => {
            const r = l.ratios![a];
            return <td key={a}>{r === null ? "—" : ecart ? formatPoints(r) : formatPourcentage(r)}</td>;
          })}
        </tr>
      )}
    </Fragment>
    );
  };

  // Nota bene : astérisques (année hybride, soldes incomplets) puis sources et limites, repliés.
  const notes = [
    ...(anneesMarquees.some((a) => pnl.annees.includes(a))
      ? ["* Année intégrant des données constatées et/ou des prévisions opérationnelles. Comparabilité limitée avec les années entièrement modélisées."]
      : []),
    ...(pnl.aClasser ? ["* Dépenses sans étage P&L : les soldes marqués peuvent changer une fois classées."] : []),
    ...(anneesMarquees.some((a) => pnl.annees.includes(a)) ? limites : []),
  ];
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
                  {anneesMarquees.includes(a) && "*"}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{pnl.lignes.map((l) => (l.niveau === "solde" ? ligneSolde(l) : ligneCategorie(l)))}</tbody>
          {pnl.horsPnl.length > 0 && (
            <tbody>
              <tr className="strategie-pnl__categorie strategie-pnl__hors">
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
                  <tr key={l.cle} className="strategie-pnl__detail">
                    <th scope="row">{l.libelle}</th>
                    {cellules(l.valeurs)}
                  </tr>
                ))}
            </tbody>
          )}
        </table>
      </div>
      <p className="strategie-pnl__note">
        Hypothèses économiques annuelles, années entières (la frontière des 180 jours ne vaut que pour la trésorerie). Ni emprunts, ni BFR, ni
        amortissements, ni impôts.
      </p>
      {notes.length > 0 && (
        <details className="strategie-pnl__hybride">
          <summary>Nota bene</summary>
          <ul>
            {notes.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
