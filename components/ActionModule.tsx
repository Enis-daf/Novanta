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
import { adressePourVue, ONGLETS_ACTION, vueDepuisAdresse, type VueAction as Vue } from "@/lib/actionNavigation";

/**
 * Module Action : trois supra-onglets, dans cet ordre.
 *  - Tâches : les actions à mener entre le client et Novanta (components/ActionTaches.tsx), lues et
 *    écrites par /api/taches seulement ; une tâche peut être rattachée au chantier en cours, mais
 *    l'onglet ne dépend d'aucun chantier. Onglet d'arrivée quand l'offre l'inclut.
 *  - Décision : pourquoi avons-nous décidé d'agir ? (components/ActionDecision.tsx)
 *  - Suivi : notre action produit-elle les effets attendus ? (components/ActionChantier.tsx, le
 *    module Action d'avant, inchangé dans ses règles). Onglet d'arrivée sinon.
 * Aucun blocage : un chantier se lance avec ou sans dossier de décision. L'onglet affiché est gardé
 * dans l'adresse (?vue=, voir lib/actionNavigation.ts) : rechargement, lien direct et boutons
 * précédent / suivant du navigateur retrouvent le même onglet.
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
  const tachesAutorisees = taches.autorise;
  // Monté après la vérification d'accès (côté navigateur) : l'adresse est lue dès le premier rendu,
  // sans afficher d'abord un autre onglet.
  const [vue, setVue] = useState<Vue>(() => vueDepuisAdresse(window.location.search, tachesAutorisees));
  const [creationDemandee, setCreationDemandee] = useState(0);
  const depot = useMemo(() => depotDecisionSupabase(supabase!, organizationId), [organizationId]);

  // Précédent / suivant du navigateur : l'onglet suit l'adresse.
  useEffect(() => {
    const surRetour = () => setVue(vueDepuisAdresse(window.location.search, tachesAutorisees));
    window.addEventListener("popstate", surRetour);
    return () => window.removeEventListener("popstate", surRetour);
  }, [tachesAutorisees]);

  // Un changement d'onglet est une entrée d'historique ; un clic sur l'onglet déjà affiché, non.
  const choisir = (suivante: Vue) => {
    setVue(suivante);
    const adresse = adressePourVue(window.location.href, suivante, tachesAutorisees);
    if (adresse !== window.location.href) window.history.pushState(null, "", adresse);
  };

  // Jeton relu à chaque appel : Supabase le renouvelle en arrière-plan.
  const appelTaches = useMemo(() => creerAppelTaches(async () => (await supabase!.auth.getSession()).data.session?.access_token ?? null), []);

  const preparation = useCallback(() => chargerPreparation(depot), [depot]);
  const apresLancement = useCallback((chantierId: string) => rattacherDecisionsAuChantier(supabase!, organizationId, chantierId), [organizationId]);

  return (
    <>
      <nav className="action-supra" aria-label="Action : Tâches, Décision ou Suivi">
        <div className="selecteur" role="tablist">
          {ONGLETS_ACTION.map((o) => (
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
        {vue !== "taches" && (
          <p className="action-supra__aide">{vue === "decision" ? "Pourquoi avons-nous décidé d'agir ?" : "Notre action produit-elle les effets attendus ?"}</p>
        )}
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
