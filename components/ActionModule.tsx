"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import ActionChantier from "@/components/ActionChantier";
import ActionDecision from "@/components/ActionDecision";
import { DroitsDecision, preparationSuivi, PreparationSuivi } from "@/lib/actionDecision";
import { DepotDecision, depotDecisionSupabase, rattacherDecisionsAuChantier } from "@/lib/actionDecisionRepository";
import { supabase } from "@/lib/supabaseClient";

type Vue = "decision" | "suivi";

/**
 * Module Action : deux supra-onglets sur le MÊME chantier.
 *  - Décision : pourquoi avons-nous décidé d'agir ? (components/ActionDecision.tsx)
 *  - Suivi : notre action produit-elle les effets attendus ? (components/ActionChantier.tsx, le
 *    module Action d'avant, inchangé dans ses règles).
 * Aucun blocage : un chantier se lance avec ou sans dossier de décision. L'onglet affiché est gardé
 * dans l'adresse (?vue=decision) pour survivre à un rechargement.
 */
export default function ActionModule({
  organizationId,
  organisation,
  utilisateur,
  droits,
}: {
  organizationId: string;
  organisation: string;
  utilisateur: { id: string | null; email: string | null };
  droits: DroitsDecision;
}) {
  const [vue, setVue] = useState<Vue>("suivi");
  const [creationDemandee, setCreationDemandee] = useState(0);
  const depot = useMemo(() => depotDecisionSupabase(supabase!, organizationId), [organizationId]);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("vue") === "decision") setVue("decision");
  }, []);

  const choisir = (suivante: Vue) => {
    setVue(suivante);
    const url = new URL(window.location.href);
    if (suivante === "decision") url.searchParams.set("vue", "decision");
    else url.searchParams.delete("vue");
    window.history.replaceState(null, "", url.toString());
  };

  const preparation = useCallback(() => chargerPreparation(depot), [depot]);
  const apresLancement = useCallback((chantierId: string) => rattacherDecisionsAuChantier(supabase!, organizationId, chantierId), [organizationId]);

  return (
    <>
      <nav className="action-supra" aria-label="Action : Décision ou Suivi">
        <div className="selecteur" role="tablist">
          {(
            [
              { cle: "decision", libelle: "Décision" },
              { cle: "suivi", libelle: "Suivi" },
            ] as const
          ).map((o) => (
            <button
              key={o.cle}
              type="button"
              role="tab"
              aria-selected={vue === o.cle}
              className={`btn-secondaire${vue === o.cle ? " btn-module--actif" : ""}`}
              onClick={() => choisir(o.cle)}
            >
              {o.libelle}
            </button>
          ))}
        </div>
        <p className="action-supra__aide">{vue === "decision" ? "Pourquoi avons-nous décidé d'agir ?" : "Notre action produit-elle les effets attendus ?"}</p>
      </nav>
      {vue === "decision" ? (
        <ActionDecision
          key={organizationId}
          organisation={organisation}
          utilisateur={utilisateur}
          droits={droits}
          depot={depot}
          onEngager={() => {
            setCreationDemandee((n) => n + 1);
            choisir("suivi");
          }}
        />
      ) : (
        <ActionChantier
          key={organizationId}
          organizationId={organizationId}
          droits={droits}
          preparation={preparation}
          apresLancement={apresLancement}
          creationDemandee={creationDemandee}
        />
      )}
    </>
  );
}

/**
 * Ce que la définition du chantier peut reprendre : le dossier préparé avant lancement (le plus
 * récent, validé de préférence). null : aucun dossier, ou table absente — rien n'est bloqué.
 */
async function chargerPreparation(depot: DepotDecision): Promise<PreparationSuivi | null> {
  const decisions = await depot.chargerDecisions().catch(() => []);
  const avantLancement = decisions.filter((d) => d.initiativeId === null);
  const validee = avantLancement
    .filter((d) => d.statut === "validated" && d.photographie)
    .sort((a, b) => ((a.valideeLe ?? "") < (b.valideeLe ?? "") ? 1 : -1))[0];
  if (validee?.photographie) return preparationSuivi(validee.photographie, true);
  const brouillon = avantLancement.find((d) => d.statut === "draft");
  return brouillon ? preparationSuivi(brouillon.dossier, false) : null;
}
