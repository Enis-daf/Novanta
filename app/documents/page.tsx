"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import LoginForm from "@/components/LoginForm";
import EnTeteCockpit from "@/components/EnTeteCockpit";
import BibliothequeDocuments from "@/components/BibliothequeDocuments";
import OffreVerrouillee from "@/components/OffreVerrouillee";
import { supabase, supabaseConfigured } from "@/lib/supabaseClient";
import { getOrCreateCompanyForBilling } from "@/lib/billing";
import { moduleActifPourOrganisation, ROUTE_FUTUR } from "@/lib/organizationModules";
import { chargerDroitsOrganisation, DroitsOrganisation } from "@/lib/offres";
import { creerAppelDocuments } from "@/lib/documentsClient";

// Bibliothèque de documents de la société, ouverte depuis la tuile « Documents » de l'en-tête.
// L'offre décide de l'affichage ici ; chaque route /api/documents revérifie l'accès côté serveur.
export default function DocumentsPage() {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [sessionChargee, setSessionChargee] = useState(false);
  const [acces, setAcces] = useState<{ organizationId: string; droits: DroitsOrganisation; passe: boolean } | null>(null);
  const [echec, setEchec] = useState(false);
  const appel = useMemo(() => creerAppelDocuments(), []);

  useEffect(() => {
    if (!supabaseConfigured) {
      router.replace(ROUTE_FUTUR);
      return;
    }
    supabase!.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setSessionChargee(true);
    });
    const {
      data: { subscription },
    } = supabase!.auth.onAuthStateChange((_event, nouvelle) => setSession(nouvelle));
    return () => subscription.unsubscribe();
  }, [router]);

  // Revérifié quand l'utilisateur change, pas à chaque réémission de la session (voir app/action).
  const userId = session?.user.id ?? null;

  useEffect(() => {
    setAcces(null);
    setEchec(false);
    if (!supabaseConfigured || !userId) return;
    let annule = false;
    (async () => {
      const { data, error } = await supabase!.auth.getUser();
      if (annule) return;
      if (error || !data.user) {
        await supabase!.auth.signOut();
        return;
      }
      const company = await getOrCreateCompanyForBilling(supabase!, data.user);
      const [droits, passe] = await Promise.all([
        chargerDroitsOrganisation(supabase!, company.id),
        moduleActifPourOrganisation(supabase!, company.id, "past"),
      ]);
      if (!annule) setAcces({ organizationId: company.id, droits, passe });
    })().catch((e) => {
      if (annule) return;
      console.error("Échec de la vérification d'accès aux documents :", e);
      setEchec(true);
    });
    return () => {
      annule = true;
    };
  }, [userId]);

  if (supabaseConfigured && sessionChargee && !session) return <LoginForm />;
  if (echec) {
    return (
      <main className="cockpit-chargement">
        <p className="login-erreur" role="alert">
          Votre accès n&apos;a pas pu être vérifié. Rechargez la page.
        </p>
      </main>
    );
  }
  if (!session || !acces) return <main className="cockpit-chargement">Vérification de votre accès…</main>;

  return (
    <main className="cockpit cockpit--documents">
      <EnTeteCockpit
        moduleActif="documents"
        compte={{ email: session.user.email, passeDisponible: acces.passe, onDeconnexion: () => supabase!.auth.signOut() }}
      />
      {acces.droits.capacites.canViewDocuments ? (
        <BibliothequeDocuments key={acces.organizationId} appel={appel} />
      ) : (
        <OffreVerrouillee capacite="canViewDocuments" fonctionnalite="La bibliothèque de documents" offreActuelle={acces.droits.offreEffective} />
      )}
    </main>
  );
}
