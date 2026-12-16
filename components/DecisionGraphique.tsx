"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  EvaluationHistorique,
  formatNombreUnite,
  NOMS_PERIODES,
  OPERATEURS,
  ResultatPeriode,
  SerieLecture,
  UniteSerie,
} from "@/lib/actionDecision";
import { TYPES_PERIODE } from "@/lib/actionChantier";
import { formatKiloEuros } from "@/lib/format";

/**
 * Graphique de l'historique d'un élément (Décision) : une barre par période, la période
 * sélectionnée en dernier et encadrée. Avec un critère, chaque barre prend la couleur de SON
 * résultat (satisfait / non satisfait), jamais celle de son signe ; une période sans valeur est
 * neutre et dite « non évaluable ». Le seuil et, pour « Moyenne des périodes », la moyenne sont
 * tracés. Les valeurs sont celles du moteur d'évaluation : le graphique ne recalcule rien.
 */

const HAUTEUR_TRACE = 120;
const MARGE_GAUCHE = 6;
const MARGE_DROITE = 6;

/** Valeur compacte pour les étiquettes : « 128 k€ », « 68,2 % », « 45 j ». */
export function etiquetteCompacte(v: number, unite: UniteSerie): string {
  if (unite === "eur") return formatKiloEuros(v, Math.abs(v) < 10_000 ? 1 : 0);
  return formatNombreUnite(v, unite, null);
}

export const LIBELLES_RESULTAT_PERIODE: Record<ResultatPeriode, string> = {
  satisfait: "Satisfait",
  non_satisfait: "Non satisfait",
  non_evaluable: "Non évaluable",
};

export function GraphiqueHistorique({ serie, evaluation = null }: { serie: SerieLecture; evaluation?: EvaluationHistorique | null }) {
  const historique = serie.historique!;
  const conteneur = useRef<HTMLDivElement>(null);
  const [largeur, setLargeur] = useState(480);
  const [valeursVisibles, setValeursVisibles] = useState(false);
  const [survol, setSurvol] = useState<number | null>(null);
  const idCase = useId();

  useEffect(() => {
    const el = conteneur.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver((entrees) => {
      const l = Math.round(entrees[0].contentRect.width);
      if (l > 0) setLargeur(l);
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const points = serie.points;
  const n = points.length;
  const pas = (largeur - MARGE_GAUCHE - MARGE_DROITE) / Math.max(1, n);
  // Étiquettes de valeur verticales quand la place manque : jamais de chevauchement.
  const etiquettesVerticales = pas < 46;
  const margeHaut = valeursVisibles ? (etiquettesVerticales ? 48 : 18) : 8;
  const margeBas = valeursVisibles && etiquettesVerticales ? 48 : 18;
  const hauteurAxe = 18;
  const H = margeHaut + HAUTEUR_TRACE + margeBas + hauteurAxe;

  const valeurs = points.map((p) => p.valeur).filter((v): v is number => v !== null);
  const repere = [0, ...valeurs];
  if (evaluation) repere.push(evaluation.seuil);
  const moyenneTracee = evaluation?.portee === "moyenne" && evaluation.moyenne !== null ? evaluation.moyenne : null;
  if (moyenneTracee !== null) repere.push(moyenneTracee);
  const max = Math.max(...repere);
  const min = Math.min(...repere);
  const etendue = max - min || 1;
  const y = (v: number) => margeHaut + ((max - v) / etendue) * HAUTEUR_TRACE;
  const y0 = y(0);
  const largeurBarre = Math.max(4, Math.min(28, pas * 0.6));
  const xBarre = (i: number) => MARGE_GAUCHE + i * pas + (pas - largeurBarre) / 2;
  const xCentre = (i: number) => MARGE_GAUCHE + i * pas + pas / 2;
  // Libellés d'axe : un sur deux quand la place manque (toujours le premier et la période sélectionnée).
  const libelleAxeVisible = (i: number) => pas >= 44 || i === n - 1 || i % 2 === (n - 1) % 2;

  const unite = serie.unite;
  const resultatDe = (i: number): ResultatPeriode | null => (evaluation ? evaluation.resultats[i] : points[i].valeur === null ? "non_evaluable" : null);
  const classeBarre = (i: number) => {
    const r = resultatDe(i);
    if (r === "satisfait") return "decision-histo__barre decision-histo__barre--satisfait";
    if (r === "non_satisfait") return "decision-histo__barre decision-histo__barre--non-satisfait";
    return "decision-histo__barre decision-histo__barre--neutre";
  };
  const op = evaluation ? OPERATEURS.find((o) => o.cle === evaluation.operateur)!.libelle : "";
  const libelleSeuil = evaluation ? `Seuil ${op} ${formatNombreUnite(evaluation.seuil, unite, null)}` : "";
  const nomGranularite = TYPES_PERIODE.find((t) => t.cle === historique.granularite)?.libelle ?? "";
  const resume = `${historique.profondeur}, ${historique.couverture}. Période sélectionnée : ${historique.selection}.${
    evaluation ? ` ${evaluation.satisfaits} satisfait${evaluation.satisfaits > 1 ? "s" : ""}, ${evaluation.nonSatisfaits} non satisfait${evaluation.nonSatisfaits > 1 ? "s" : ""}, ${evaluation.nonEvaluables} non évaluable${evaluation.nonEvaluables > 1 ? "s" : ""}.` : ""
  }`;

  const infobulle = survol !== null ? points[survol] : null;
  const resultatSurvol = survol !== null ? resultatDe(survol) : null;

  return (
    <figure className="decision-histo">
      <figcaption className="decision-histo__entete">
        <span className="decision-histo__titre">
          {nomGranularite} · {historique.profondeur}
        </span>
        <span>{historique.couverture}</span>
        <span>
          Période sélectionnée : <strong>{historique.selection}</strong> (dernière, encadrée). Ces {n} {NOMS_PERIODES[historique.granularite].pluriel} sont la portée des
          critères sur l'historique ; la comparaison n'en change pas la portée.
        </span>
      </figcaption>
      <div className="decision-histo__outils">
        <label htmlFor={idCase} className="decision-histo__case">
          <input id={idCase} type="checkbox" checked={valeursVisibles} onChange={(e) => setValeursVisibles(e.target.checked)} />
          Afficher les valeurs
        </label>
      </div>
      <div className="decision-histo__trace" ref={conteneur} onMouseLeave={() => setSurvol(null)}>
        <svg width={largeur} height={H} viewBox={`0 0 ${largeur} ${H}`} role="img" aria-label={resume}>
          <line x1={0} x2={largeur} y1={y0} y2={y0} className="decision-graphique__zero" />
          {points.map((p, i) => {
            const r = resultatDe(i);
            const xb = xBarre(i);
            const selection = p.selectionnee === true || (p.selectionnee === undefined && i === n - 1);
            const haut = p.valeur === null ? y0 - 6 : Math.min(y(p.valeur), y0);
            const hauteur = p.valeur === null ? 6 : Math.max(1, Math.abs(y(p.valeur) - y0));
            const libelleAria = `${p.libelle} : ${p.valeur === null ? `non évaluable${p.raison ? ` — ${p.raison}` : ""}` : formatNombreUnite(p.valeur, unite, null)}${r && r !== "non_evaluable" ? ` — ${LIBELLES_RESULTAT_PERIODE[r].toLowerCase()}` : ""}${selection ? " — période sélectionnée" : ""}`;
            return (
              <g
                key={i}
                tabIndex={0}
                role="img"
                aria-label={libelleAria}
                className="decision-histo__periode"
                onMouseEnter={() => setSurvol(i)}
                onFocus={() => setSurvol(i)}
                onBlur={() => setSurvol(null)}
              >
                <rect x={MARGE_GAUCHE + i * pas} y={0} width={pas} height={margeHaut + HAUTEUR_TRACE + margeBas} className="decision-histo__zone" />
                {p.valeur === null ? (
                  <rect x={xb} y={haut} width={largeurBarre} height={hauteur} className="decision-histo__barre decision-histo__barre--vide" />
                ) : (
                  <rect x={xb} y={haut} width={largeurBarre} height={hauteur} className={classeBarre(i)} />
                )}
                {selection && <rect x={xb - 3} y={Math.min(haut, y0) - 3} width={largeurBarre + 6} height={hauteur + 6} className="decision-histo__selection" />}
                {libelleAxeVisible(i) && (
                  <text x={xCentre(i)} y={H - 5} textAnchor="middle" className={`decision-histo__axe${selection ? " decision-histo__axe--selection" : ""}`}>
                    {p.court ?? p.libelle}
                  </text>
                )}
              </g>
            );
          })}
          {evaluation && <line x1={0} x2={largeur} y1={y(evaluation.seuil)} y2={y(evaluation.seuil)} className="decision-histo__seuil" />}
          {moyenneTracee !== null && <line x1={0} x2={largeur} y1={y(moyenneTracee)} y2={y(moyenneTracee)} className="decision-histo__moyenne" />}
          {/* Étiquettes en dernier, détourées sur le fond : seuil et moyenne passent dessous, jamais à travers. */}
          {valeursVisibles &&
            points.map((p, i) => {
              const haut = p.valeur === null ? y0 - 6 : Math.min(y(p.valeur), y0);
              const hauteur = p.valeur === null ? 6 : Math.max(1, Math.abs(y(p.valeur) - y0));
              const etiquette = p.valeur === null ? "n.é." : etiquetteCompacte(p.valeur, unite);
              const negatif = p.valeur !== null && p.valeur < 0;
              const selection = p.selectionnee === true || (p.selectionnee === undefined && i === n - 1);
              // Au-dessus de l'encadré de la période sélectionnée, jamais dedans.
              const ecart = selection ? 8 : 4;
              const yEtiquette = negatif ? haut + hauteur + ecart : haut - ecart;
              return etiquettesVerticales ? (
                <text
                  key={i}
                  x={xCentre(i)}
                  y={yEtiquette}
                  transform={`rotate(-90 ${xCentre(i)} ${yEtiquette})`}
                  textAnchor={negatif ? "end" : "start"}
                  dominantBaseline="central"
                  className="decision-histo__valeur"
                >
                  {etiquette}
                </text>
              ) : (
                <text key={i} x={xCentre(i)} y={negatif ? yEtiquette + 9 : yEtiquette} textAnchor="middle" className="decision-histo__valeur">
                  {etiquette}
                </text>
              );
            })}
        </svg>
        {infobulle && survol !== null && (
          <div
            className="decision-histo__infobulle"
            role="status"
            style={{ left: Math.min(Math.max(0, xCentre(survol) - 90), Math.max(0, largeur - 180)), top: 0 }}
          >
            <strong>{infobulle.libelle}</strong>
            <span>{infobulle.valeur === null ? "Aucune valeur" : `Valeur : ${formatNombreUnite(infobulle.valeur, unite, null)}`}</span>
            {resultatSurvol === "non_evaluable" ? (
              <span>Non évaluable{infobulle.raison ? ` — ${infobulle.raison}` : ""}</span>
            ) : resultatSurvol ? (
              <span>
                {LIBELLES_RESULTAT_PERIODE[resultatSurvol]} ({libelleSeuil.toLowerCase()})
              </span>
            ) : null}
            {infobulle.provisoire && <span>Période en cours : valeur provisoire</span>}
            {(infobulle.selectionnee || (infobulle.selectionnee === undefined && survol === n - 1)) && <span>Période sélectionnée</span>}
          </div>
        )}
      </div>
      <ul className="decision-histo__legende">
        {evaluation ? (
          <>
            <li>
              <span className="decision-histo__puce decision-histo__puce--satisfait" aria-hidden="true" /> Satisfait
            </li>
            <li>
              <span className="decision-histo__puce decision-histo__puce--non-satisfait" aria-hidden="true" /> Non satisfait
            </li>
          </>
        ) : (
          <li>
            <span className="decision-histo__puce decision-histo__puce--neutre" aria-hidden="true" /> Valeur (sans critère)
          </li>
        )}
        <li>
          <span className="decision-histo__puce decision-histo__puce--vide" aria-hidden="true" /> Non évaluable
        </li>
        {evaluation && (
          <li>
            <span className="decision-histo__trait decision-histo__trait--seuil" aria-hidden="true" /> {libelleSeuil}
          </li>
        )}
        {moyenneTracee !== null && (
          <li>
            <span className="decision-histo__trait decision-histo__trait--moyenne" aria-hidden="true" /> Moyenne {formatNombreUnite(moyenneTracee, unite, null)}
          </li>
        )}
        <li>
          <span className="decision-histo__puce decision-histo__puce--selection" aria-hidden="true" /> Période sélectionnée
        </li>
      </ul>
    </figure>
  );
}
