"use client";

import { useState } from "react";
import { formatMontant } from "@/lib/format";
import {
  DEVISE_NOVANTA,
  type CompteAffiche,
  type DecisionCompte,
  type LigneSolde,
  type OrigineSolde,
} from "@/lib/soldeBancaire";

export interface EtatSynchroSolde {
  enCours: boolean;
  message: string | null; // échec ou information, affiché sous la ligne
  // Comptes à choisir (nouveau compte, ou modification demandée) : ouvre le panneau de sélection.
  comptesAChoisir: CompteAffiche[] | null;
}

export const ETAT_SYNCHRO_SOLDE_INITIAL: EtatSynchroSolde = {
  enCours: false,
  message: null,
  comptesAChoisir: null,
};

interface Props {
  origine: OrigineSolde;
  etat: EtatSynchroSolde;
  // Enregistre le choix des comptes et recalcule le solde. Absent : Pennylane non connecté, aucune
  // action proposée (la saisie manuelle reste). La synchronisation elle-même passe par le bouton
  // « Synchroniser Pennylane » des tableaux : factures, statuts Payée, puis solde.
  onSynchroniser?: (decisions?: DecisionCompte[]) => void;
  onFermerChoix: () => void;
  // Ouvre le choix des comptes à partir du détail du dernier solde synchronisé.
  onModifierComptes: (comptes: CompteAffiche[]) => void;
}

const formatInstant = (iso: string) =>
  new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
    .format(new Date(iso))
    .replace(" ", " à ");

const montant = (l: { solde: number | null }) =>
  l.solde === null ? "solde illisible" : formatMontant(l.solde);

/**
 * Origine du solde bancaire initial et choix des comptes — en une ligne discrète sous les paramètres
 * du cockpit. Aucun bouton de synchronisation ici : « Synchroniser Pennylane » récupère aussi le
 * solde. Le détail des comptes et le choix ne s'ouvrent qu'à la demande (ou quand un nouveau compte
 * doit être décidé). Saisie manuelle inchangée.
 */
export default function SoldeBancairePennylane({
  origine,
  etat,
  onSynchroniser,
  onFermerChoix,
  onModifierComptes,
}: Props) {
  const [detailOuvert, setDetailOuvert] = useState(false);

  if (
    origine.source === null &&
    !etat.message &&
    !etat.comptesAChoisir &&
    !etat.enCours
  )
    return null;

  const depuisDetail = (d: {
    inclus: LigneSolde[];
    exclus: LigneSolde[];
    autresDevises: LigneSolde[];
  }): CompteAffiche[] => [
    ...d.inclus.map((c) => ({ ...c, inclus: true, present: true })),
    ...d.exclus.map((c) => ({ ...c, inclus: false, present: true })),
    ...d.autresDevises.map((c) => ({ ...c, inclus: false, present: true })),
  ];

  return (
    <div className="solde-source">
      {(origine.source !== null || etat.enCours) && (
        <p className="solde-source__ligne">
          {origine.source === "pennylane" && origine.recupereLe ? (
            <>
              <span>
                Solde Pennylane récupéré le {formatInstant(origine.recupereLe)}
              </span>
              {origine.detail && (
                <button
                  type="button"
                  className="solde-source__lien"
                  aria-expanded={detailOuvert}
                  onClick={() => setDetailOuvert((v) => !v)}
                >
                  {detailOuvert
                    ? "Masquer les comptes"
                    : `${origine.detail.inclus.length} compte${origine.detail.inclus.length > 1 ? "s" : ""} inclus`}
                </button>
              )}
            </>
          ) : origine.source === "manual" ? (
            <span>Solde saisi manuellement</span>
          ) : null}
          {etat.enCours && <span>Récupération du solde chez Pennylane…</span>}
        </p>
      )}

      {etat.message && (
        <p className="solde-source__message" role="status">
          {etat.message}
        </p>
      )}

      {detailOuvert && origine.detail && !etat.comptesAChoisir && (
        <div className="solde-source__detail">
          <ul>
            {origine.detail.inclus.map((c) => (
              <li key={c.pennylaneId}>
                <span>{c.nom}</span>
                <span>{montant(c)}</span>
              </li>
            ))}
          </ul>
          {origine.detail.exclus.length > 0 && (
            <p>Exclus : {origine.detail.exclus.map((c) => c.nom).join(", ")}</p>
          )}
          {origine.detail.autresDevises.length > 0 && (
            <p>
              Non additionnés (autre devise) :{" "}
              {origine.detail.autresDevises
                .map((c) => `${c.nom} (${c.devise})`)
                .join(", ")}
            </p>
          )}
          <p className="solde-source__note">
            Le solde est celui connu de Pennylane au moment de la récupération,
            pas un solde en temps réel.
          </p>
          {onSynchroniser && (
            <button
              type="button"
              className="solde-source__lien"
              onClick={() => onModifierComptes(depuisDetail(origine.detail!))}
            >
              Modifier les comptes inclus
            </button>
          )}
        </div>
      )}

      {etat.comptesAChoisir && onSynchroniser && (
        <ChoixComptes
          comptes={etat.comptesAChoisir}
          enCours={etat.enCours}
          onValider={(decisions) => onSynchroniser(decisions)}
          onAnnuler={onFermerChoix}
        />
      )}
    </div>
  );
}

function ChoixComptes({
  comptes,
  enCours,
  onValider,
  onAnnuler,
}: {
  comptes: CompteAffiche[];
  enCours: boolean;
  onValider: (decisions: DecisionCompte[]) => void;
  onAnnuler: () => void;
}) {
  // Un nouveau compte en euros est proposé coché : l'utilisateur décide en validant.
  const [coches, setCoches] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      comptes.map((c) => [
        c.pennylaneId,
        c.inclus ?? (c.devise === DEVISE_NOVANTA && c.present),
      ]),
    ),
  );
  const nouveaux = comptes.filter(
    (c) => c.inclus === null && c.devise === DEVISE_NOVANTA && c.present,
  ).length;

  return (
    <fieldset className="solde-comptes">
      <legend>Comptes inclus dans le solde bancaire initial</legend>
      {nouveaux > 0 && (
        <p className="solde-source__message">
          {nouveaux > 1
            ? `${nouveaux} nouveaux comptes sont apparus`
            : "Un nouveau compte est apparu"}{" "}
          chez Pennylane : choisissez de l&apos;inclure ou non.
        </p>
      )}
      <ul>
        {comptes.map((c) => {
          const autreDevise = c.devise !== DEVISE_NOVANTA;
          return (
            <li key={c.pennylaneId}>
              <label>
                <input
                  type="checkbox"
                  checked={!autreDevise && !!coches[c.pennylaneId]}
                  disabled={autreDevise || enCours}
                  onChange={(e) =>
                    setCoches((prev) => ({
                      ...prev,
                      [c.pennylaneId]: e.target.checked,
                    }))
                  }
                />
                <span>{c.nom}</span>
                {c.inclus === null && c.present && !autreDevise && (
                  <span className="solde-comptes__badge">Nouveau</span>
                )}
              </label>
              <span className="solde-comptes__montant">
                {autreDevise
                  ? `${c.devise} — non additionné`
                  : !c.present
                    ? "Absent de Pennylane"
                    : montant(c)}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="solde-comptes__actions">
        <button
          type="button"
          className="btn-secondaire"
          disabled={enCours}
          onClick={() =>
            onValider(
              comptes
                .filter((c) => c.devise === DEVISE_NOVANTA)
                .map((c) => ({
                  pennylaneId: c.pennylaneId,
                  inclus: !!coches[c.pennylaneId],
                })),
            )
          }
        >
          {enCours ? "Enregistrement…" : "Enregistrer"}
        </button>
        <button
          type="button"
          className="solde-source__lien"
          disabled={enCours}
          onClick={onAnnuler}
        >
          Annuler
        </button>
      </div>
    </fieldset>
  );
}
