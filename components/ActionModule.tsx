"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import ActionChantier from "@/components/ActionChantier";
import ActionDecision from "@/components/ActionDecision";
import ActionTaches from "@/components/ActionTaches";
import OffreVerrouillee from "@/components/OffreVerrouillee";
import { DroitsDecision, preparationSuivi, PreparationSuivi } from "@/lib/actionDecision";
import { DepotDecision, depotDecisionSupabase, rattacherDecisionsAuChantier } from "@/lib/actionDecisionRepository";
import { supabase } from "@/lib/supabaseClient";
import type { Offre } from "@/lib/offres";
import { creerAppelTaches } from "@/lib/tachesAffichage";

type Vue = "decision" | "suivi" | "taches";

/**
 * Module Action : trois supra-onglets.
 *  - Décision : pourquoi avons-nous décidé d'agir ? (components/ActionDecision.tsx)
 *  - Suivi : notre action produit-elle les effets attendus ? (components/ActionChantier.tsx, le
 *    module Action d'avant, inchangé dans ses règles).
 *  - Tâches : les actions à mener entre le client et Novanta (components/ActionTaches.tsx), lues et
 *    écrites par /api/taches seulement ; une tâche peut être rattachée au chantier en cours.
 * Aucun blocage : un chantier se lance avec ou sans dossier de décision. L'onglet affiché est gardé
 * dans l'adresse (?vue=decision, ?vue=taches) pour survivre à un rechargement.
 */
export default function ActionModule({
  organizationId,
  organisation,
  utilisateur,
  droits,
  taches,
}: {
  organizationId: string;
  organisation: string;
  utilisateur: { id: string | null; email: string | null };
  droits: DroitsDecision;
  // Onglet Tâches : capacité canViewTasks de l'offre (revérifiée par chaque route) et offre affichée si verrouillé.
  taches: { autorise: boolean; offreActuelle: Offre };
}) {
  const [vue, setVue] = useState<Vue>("suivi");
  const [creationDemandee, setCreationDemandee] = useState(0);
  const depot = useMemo(() => depotDecisionSupabase(supabase!, organizationId), [organizationId]);

  useEffect(() => {
    const demandee = new URLSearchParams(window.location.search).get("vue");
    if (demandee === "decision" || demandee === "taches") setVue(demandee);
  }, []);

  const choisir = (suivante: Vue) => {
    setVue(suivante);
    const url = new URL(window.location.href);
    if (suivante === "suivi") url.searchParams.delete("vue");
    else url.searchParams.set("vue", suivante);
    if (suivante !== "taches") url.searchParams.delete("tache");
    window.history.replaceState(null, "", url.toString());
  };

  // Jeton relu à chaque appel : Supabase le renouvelle en arrière-plan.
  const appelTaches = useMemo(() => creerAppelTaches(async () => (await supabase!.auth.getSession()).data.session?.access_token ?? null), []);

  const preparation = useCallback(() => chargerPreparation(depot), [depot]);
  const apresLancement = useCallback((chantierId: string) => rattacherDecisionsAuChantier(supabase!, organizationId, chantierId), [organizationId]);

  return (
    <>
      <nav className="action-supra" aria-label="Action : Décision, Suivi ou Tâches">
        <div className="selecteur" role="tablist">
          {(
            [
              { cle: "decision", libelle: "Décision" },
              { cle: "suivi", libelle: "Suivi" },
              { cle: "taches", libelle: "Tâches" },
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
        <p className="action-supra__aide">
          {vue === "decision" ? "Pourquoi avons-nous décidé d'agir ?" : vue === "taches" ? "Qui fait quoi, et pour quand ?" : "Notre action produit-elle les effets attendus ?"}
        </p>
      </nav>
      {vue === "taches" ? (
        taches.autorise ? (
          <ActionTaches key={organizationId} appel={appelTaches} />
        ) : (
          <OffreVerrouillee capacite="canViewTasks" fonctionnalite="Le suivi des tâches" offreActuelle={taches.offreActuelle} />
        )
      ) : vue === "decision" ? (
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
