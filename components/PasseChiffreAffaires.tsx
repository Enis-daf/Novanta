"use client";

import { useEffect, useState } from "react";
import { todayISO } from "@/lib/dates";
import { formatMontant } from "@/lib/format";
import {
  LIBELLE_CA_CERTAIN,
  LIBELLE_CA_FACTURE,
  ReponseChiffreAffaires,
  SOURCE_CA_CERTAIN,
  SOURCE_CA_FACTURE,
} from "@/lib/pastChiffreAffaires";

// Passé → Général : chiffre d'affaires de l'EXERCICE EN COURS, d'après les factures (voir
// lib/pastChiffreAffaires.ts). Indépendant de la période choisie pour le reporting : seuls un
// changement d'exercice ou une synchronisation le relisent. Lecture seule, sans appel Pennylane.
// Le second indicateur n'existe que si la route le renvoie (offre incluant Futur).

type Etat = { statut: "chargement" } | { statut: "erreur" } | { statut: "pret"; donnees: ReponseChiffreAffaires };

function Montant({ valeur, absent }: { valeur: number | null; absent: string }) {
  if (valeur === null) return <p className="passe-kpi__montant passe-kpi__montant--incomplet">{absent}</p>;
  return (
    <p className="passe-kpi__montant">
      {formatMontant(valeur)}
      <span className="mention-ttc">HT</span>
    </p>
  );
}

export default function PasseChiffreAffaires({
  accessToken,
  rechargement,
  exercice,
}: {
  accessToken: string;
  // Incrémenté après une synchronisation Pennylane : relit le chiffre.
  rechargement: number;
  // Début d'exercice de l'organisation (« mois-jour ») : un changement relit le chiffre.
  exercice: string;
}) {
  const [etat, setEtat] = useState<Etat>({ statut: "chargement" });

  useEffect(() => {
    let annule = false;
    fetch(`/api/passe/chiffre-affaires?aujourdhui=${todayISO()}`, { headers: { Authorization: `Bearer ${accessToken}` } })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const donnees = (await res.json()) as ReponseChiffreAffaires;
        if (!annule) setEtat({ statut: "pret", donnees });
      })
      .catch((erreur) => {
        console.error("[passe/chiffre-affaires] lecture échouée", erreur);
        if (!annule) setEtat({ statut: "erreur" });
      });
    return () => {
      annule = true;
    };
  }, [accessToken, rechargement, exercice]);

  if (etat.statut === "chargement") return <section className="passe-ca" aria-busy="true" aria-label="Chiffre d'affaires" />;
  if (etat.statut === "erreur") {
    return (
      <section className="passe-ca" aria-label="Chiffre d'affaires">
        <p className="passe-ca__indisponible">Chiffre d&apos;affaires indisponible pour le moment.</p>
      </section>
    );
  }

  const { donnees } = etat;
  const sansHt = donnees.facture?.facturesSansHt ?? 0;
  return (
    <section className="passe-ca" aria-label={`Chiffre d'affaires — ${donnees.libelleExercice}`}>
      <p className="eyebrow eyebrow--encre passe-ca__titre">Chiffre d&apos;affaires — {donnees.libelleExercice}</p>
      <div className="passe-ca__kpis">
        <div className="passe-ca__kpi">
          <p className="passe-ca__libelle">{LIBELLE_CA_FACTURE}</p>
          <Montant valeur={donnees.facture?.montant ?? null} absent="Aucune facture synchronisée" />
          <p className="passe-kpi__ratio">{SOURCE_CA_FACTURE}</p>
          {sansHt > 0 && (
            <p className="passe-kpi__ratio">
              Hors {sansHt} {sansHt > 1 ? "factures" : "facture"} sans montant HT
            </p>
          )}
        </div>
        {donnees.certain !== undefined && (
          <div className="passe-ca__kpi">
            <p className="passe-ca__libelle">{LIBELLE_CA_CERTAIN}</p>
            <Montant valeur={donnees.certain} absent="Indisponible" />
            <p className="passe-kpi__ratio">{SOURCE_CA_CERTAIN}</p>
          </div>
        )}
      </div>
    </section>
  );
}
