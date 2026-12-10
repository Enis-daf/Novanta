"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

// Protection des modifications non enregistrées d'une fiche stratégique. Aucune sauvegarde
// automatique : l'utilisateur choisit (enregistrer et quitter, quitter sans enregistrer, continuer).
// Couvre le bouton Retour de la fiche (demanderSortie), les liens internes (Passé, Action,
// Abonnement…), le retour navigateur, l'actualisation et la fermeture (protection native du
// navigateur, seul comportement autorisé). Les onglets de Futur restent montés : en changer ne perd
// rien, la saisie est retrouvée telle quelle.

const MARQUE = "__strategieGarde";

interface Options {
  modifie: boolean;
  // Enregistre ; true si l'enregistrement a réussi (sinon la fiche reste ouverte, saisies conservées).
  enregistrer: () => Promise<boolean>;
}

export function useGardeModifications({ modifie, enregistrer }: Options) {
  const router = useRouter();
  const [action, setAction] = useState<(() => void) | null>(null);
  const [enCours, setEnCours] = useState(false);
  const modifieRef = useRef(modifie);
  modifieRef.current = modifie;
  const armee = useRef(false);

  /** Exécute `sortir` tout de suite si rien n'est modifié, sinon demande d'abord. */
  const demanderSortie = useCallback((sortir: () => void) => {
    if (!modifieRef.current) sortir();
    else setAction(() => sortir);
  }, []);

  // Fermeture / actualisation : protection native (le navigateur impose son propre message).
  useEffect(() => {
    if (!modifie) return;
    const avantDechargement = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", avantDechargement);
    return () => window.removeEventListener("beforeunload", avantDechargement);
  }, [modifie]);

  // Liens internes : interceptés avant le routeur, puis suivis après le choix.
  useEffect(() => {
    if (!modifie) return;
    const clic = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const lien = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!lien || lien.target === "_blank" || lien.hasAttribute("download")) return;
      const url = new URL(lien.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search && url.hash) return;
      e.preventDefault();
      e.stopPropagation();
      setAction(() => () => router.push(`${url.pathname}${url.search}${url.hash}`));
    };
    document.addEventListener("click", clic, true);
    return () => document.removeEventListener("click", clic, true);
  }, [modifie, router]);

  // Retour navigateur : une entrée d'historique identique (même état, même URL) est ajoutée dès la
  // première modification ; un « retour » la consomme sans quitter la page et ouvre la question.
  useEffect(() => {
    if (!modifie) return;
    if (!armee.current) {
      window.history.pushState({ ...(window.history.state ?? {}), [MARQUE]: true }, "", window.location.href);
      armee.current = true;
    }
    const retour = () => {
      if (!modifieRef.current) return;
      window.history.pushState({ ...(window.history.state ?? {}), [MARQUE]: true }, "", window.location.href);
      setAction(() => () => {
        armee.current = false;
        window.history.go(-2);
      });
    };
    window.addEventListener("popstate", retour);
    return () => window.removeEventListener("popstate", retour);
  }, [modifie]);

  /** Sortie normale de la fiche (retour à la liste) : l'entrée ajoutée est retirée. */
  const libererHistorique = useCallback(() => {
    if (armee.current && (window.history.state as Record<string, unknown> | null)?.[MARQUE]) {
      armee.current = false;
      window.history.back();
    }
  }, []);

  const quitter = (avecEnregistrement: boolean) => async () => {
    const sortir = action;
    if (!sortir) return;
    if (avecEnregistrement) {
      setEnCours(true);
      const ok = await enregistrer();
      setEnCours(false);
      if (!ok) {
        setAction(null);
        return;
      }
    }
    modifieRef.current = false;
    setAction(null);
    sortir();
  };

  const dialogue = action ? (
    <div className="strategie-garde" role="presentation">
      <div className="strategie-garde__boite" role="alertdialog" aria-modal="true" aria-labelledby="strategie-garde-titre">
        <p id="strategie-garde-titre" className="strategie-garde__titre">
          Vous avez des modifications non enregistrées.
        </p>
        <div className="strategie-garde__boutons">
          <button type="button" className="btn-add" onClick={quitter(true)} disabled={enCours}>
            {enCours ? "Enregistrement…" : "Enregistrer et quitter"}
          </button>
          <button type="button" className="btn-secondaire" onClick={quitter(false)} disabled={enCours}>
            Quitter sans enregistrer
          </button>
          <button type="button" className="btn-secondaire" onClick={() => setAction(null)} disabled={enCours} autoFocus>
            Continuer la modification
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return { demanderSortie, libererHistorique, dialogue };
}
