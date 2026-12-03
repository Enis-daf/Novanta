"use client";

import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatMontant, formatMontantK } from "@/lib/format";
import { NEUTRES } from "@/lib/dataviz";
import { libelleMois } from "@/lib/strategieEcran";

interface Serie {
  cle: string;
  libelle: string;
  couleur: string;
  pointillee?: boolean;
  valeurs: { cle: string; soldeFin: number }[];
}

interface StrategieCourbeProps {
  series: Serie[];
}

// Courbe mensuelle de trésorerie fin de mois : consolidée (vue Stratégique, sur demande) ou
// comparative sans / avec le scénario (fiche scénario).
export default function StrategieCourbe({ series }: StrategieCourbeProps) {
  const donnees = (series[0]?.valeurs ?? []).map((point, index) => {
    const ligne: Record<string, string | number> = { mois: point.cle };
    for (const serie of series) ligne[serie.cle] = serie.valeurs[index]?.soldeFin ?? 0;
    return ligne;
  });

  return (
    <div style={{ fontFamily: "var(--font-lexend), sans-serif" }}>
      <ResponsiveContainer width="100%" height={300}>
        <LineChart data={donnees} margin={{ top: 10, right: 20, left: 10, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={NEUTRES.bordure} />
          <XAxis
            dataKey="mois"
            tickFormatter={(cle: string) => libelleMois(cle)}
            minTickGap={24}
            fontSize={11}
            tick={{ fill: NEUTRES.secondaire }}
            axisLine={{ stroke: NEUTRES.bordure }}
            tickLine={{ stroke: NEUTRES.bordure }}
          />
          <YAxis
            tickFormatter={(v: number) => formatMontantK(v)}
            width={72}
            fontSize={11}
            tick={{ fill: NEUTRES.secondaire }}
            axisLine={{ stroke: NEUTRES.bordure }}
            tickLine={{ stroke: NEUTRES.bordure }}
          />
          <Tooltip
            formatter={(valeur: number, nom: string) => [formatMontant(valeur), series.find((s) => s.cle === nom)?.libelle ?? nom]}
            labelFormatter={(cle: string) => `Fin ${libelleMois(cle)}`}
          />
          {series.length > 1 && <Legend formatter={(nom: string) => series.find((s) => s.cle === nom)?.libelle ?? nom} />}
          <ReferenceLine y={0} stroke="#c10068" strokeDasharray="4 4" />
          {series.map((serie) => (
            <Line
              key={serie.cle}
              type="linear"
              dataKey={serie.cle}
              stroke={serie.couleur}
              strokeWidth={2}
              strokeDasharray={serie.pointillee ? "5 4" : undefined}
              dot={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
