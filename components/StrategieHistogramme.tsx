"use client";

import { Bar, BarChart, CartesianGrid, LabelList, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { graduationsAxe, NEUTRES, TEINTE_SERIE_PRINCIPALE } from "@/lib/dataviz";
import { formatKiloEuros, formatMontant } from "@/lib/format";
import { decimalesAxeK, libelleBarreauK } from "@/components/PasseEvolutionChart";

// Histogramme annuel du Long terme : une série, une barre par année, valeurs écrites sur les barres,
// zéro toujours visible (une valeur négative descend sous l'axe). Les valeurs arrivent calculées
// (lib/strategieIndicateurs.ts) : rien n'est recalculé ici.

export interface BarreAnnuelle {
  annee: number;
  valeur: number;
  infobulle: string; // période du montant (« 2031, solde au 30 novembre »…)
}

interface Props {
  barres: BarreAnnuelle[];
  libelle: string; // nom de l'indicateur, pour l'infobulle et la lecture d'écran
}

function InfoBulle({ active, payload, libelle }: { active?: boolean; payload?: { payload: BarreAnnuelle }[]; libelle: string }) {
  if (!active || !payload?.length) return null;
  const { valeur, infobulle } = payload[0].payload;
  return (
    <div className="passe-structure__infobulle">
      <strong>{infobulle}</strong>
      <span>{`${libelle} : ${formatMontant(valeur)}`}</span>
    </div>
  );
}

/** Libellé au-dessus d'une barre positive, au-dessous d'une barre négative (jamais sur l'axe zéro). */
function Etiquette(props: { x?: number | string; y?: number | string; width?: number | string; height?: number | string; value?: unknown }) {
  const x = Number(props.x ?? 0);
  const y = Number(props.y ?? 0);
  const largeur = Number(props.width ?? 0);
  const hauteur = Number(props.height ?? 0);
  const valeur = typeof props.value === "number" ? props.value : 0;
  const texte = libelleBarreauK(valeur);
  if (!texte) return null;
  const haut = Math.min(y, y + hauteur);
  const bas = Math.max(y, y + hauteur);
  return (
    <text x={x + largeur / 2} y={valeur >= 0 ? haut - 5 : bas + 13} textAnchor="middle" fontSize={11} fill={NEUTRES.encre}>
      {texte}
    </text>
  );
}

export default function StrategieHistogramme({ barres, libelle }: Props) {
  const graduations = graduationsAxe(barres.map((b) => b.valeur));
  const decimales = decimalesAxeK(Math.max(...graduations.map(Math.abs)));
  return (
    <div style={{ fontFamily: "var(--font-lexend), sans-serif" }} role="img" aria-label={`${libelle} par année : ${barres.map((b) => `${b.annee} ${formatMontant(b.valeur)}`).join(", ")}`}>
      <ResponsiveContainer width="100%" height={280}>
        <BarChart data={barres} margin={{ top: 22, right: 8, left: 0, bottom: 4 }}>
          <CartesianGrid vertical={false} stroke={NEUTRES.bordure} />
          <XAxis dataKey="annee" fontSize={12} tick={{ fill: NEUTRES.secondaire }} axisLine={false} tickLine={false} />
          <YAxis
            tickFormatter={(v: number) => formatKiloEuros(v, decimales)}
            ticks={graduations}
            domain={[graduations[0], graduations[graduations.length - 1]]}
            width={78}
            fontSize={11}
            tick={{ fill: NEUTRES.secondaire }}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip content={<InfoBulle libelle={libelle} />} cursor={{ fill: NEUTRES.bordure, fillOpacity: 0.5 }} />
          <ReferenceLine y={0} stroke={NEUTRES.encre} />
          <Bar dataKey="valeur" fill={TEINTE_SERIE_PRINCIPALE} maxBarSize={56} isAnimationActive={false}>
            <LabelList dataKey="valeur" content={<Etiquette />} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
