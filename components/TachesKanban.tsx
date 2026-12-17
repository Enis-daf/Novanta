"use client";

import { DragEvent, KeyboardEvent, useMemo, useRef, useState } from "react";
import { Pastille } from "@/components/TachesPersonnes";
import { LIBELLES_PRIORITE, LIBELLES_STATUT, LIMITES, nomComplet, STATUTS_TACHE, type Personne, type StatutTache, type Tache } from "@/lib/taches";
import { bloquants, colonnesKanban, dateCourte, estEnRetard, rangDepot } from "@/lib/tachesAffichage";

/**
 * Kanban : une colonne par statut. Glisser une carte change son statut et/ou son rang (persisté par
 * POST /api/taches/[id]/deplacer). Au clavier, sur une carte : Entrée ouvre la fiche, Alt + ←/→
 * change de colonne, Alt + ↑/↓ réordonne.
 */
export default function TachesKanban({
  taches,
  personnes,
  parId,
  aujourdhui,
  ouvrir,
  deplacer,
  creerRapide,
}: {
  taches: Tache[];
  personnes: ReadonlyMap<string, Personne>;
  parId: ReadonlyMap<string, Tache>;
  aujourdhui: string;
  ouvrir: (id: string) => void;
  deplacer: (id: string, statut: StatutTache, rang: number) => void;
  creerRapide: (titre: string, statut: StatutTache) => Promise<boolean>;
}) {
  const colonnes = useMemo(() => colonnesKanban(taches), [taches]);
  const [glissee, setGlissee] = useState<string | null>(null);
  const [cible, setCible] = useState<{ statut: StatutTache; avant: string | null } | null>(null);
  const cartes = useRef(new Map<string, HTMLElement>());

  const finGlisser = () => {
    setGlissee(null);
    setCible(null);
  };

  const survol = (statut: StatutTache) => (e: DragEvent<HTMLElement>) => {
    if (!glissee) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    // Carte devant laquelle déposer : la première dont le milieu est sous le pointeur.
    const ids = colonnes[statut].map((t) => t.id);
    let avant: string | null = null;
    for (const id of ids) {
      const el = cartes.current.get(id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) {
        avant = id;
        break;
      }
    }
    if (cible?.statut !== statut || cible.avant !== avant) setCible({ statut, avant });
  };

  const deposer = (statut: StatutTache) => (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    const id = glissee ?? e.dataTransfer.getData("text/plain");
    const avant = cible?.statut === statut ? cible.avant : null;
    finGlisser();
    if (!id) return;
    const tache = parId.get(id);
    const ids = colonnes[statut].map((t) => t.id);
    const rang = rangDepot(ids, id, avant);
    // Déposée à sa place actuelle : rien à enregistrer.
    if (tache?.statut === statut && ids.indexOf(id) === rang) return;
    deplacer(id, statut, rang);
  };

  const clavier = (t: Tache) => (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      ouvrir(t.id);
      return;
    }
    if (!e.altKey) return;
    const iCol = STATUTS_TACHE.indexOf(t.statut);
    const ids = colonnes[t.statut].map((x) => x.id);
    const iCarte = ids.indexOf(t.id);
    let suite: { statut: StatutTache; rang: number } | null = null;
    if (e.key === "ArrowLeft" && iCol > 0) suite = { statut: STATUTS_TACHE[iCol - 1], rang: colonnes[STATUTS_TACHE[iCol - 1]].length };
    if (e.key === "ArrowRight" && iCol < STATUTS_TACHE.length - 1) suite = { statut: STATUTS_TACHE[iCol + 1], rang: colonnes[STATUTS_TACHE[iCol + 1]].length };
    if (e.key === "ArrowUp" && iCarte > 0) suite = { statut: t.statut, rang: iCarte - 1 };
    if (e.key === "ArrowDown" && iCarte < ids.length - 1) suite = { statut: t.statut, rang: iCarte + 1 };
    if (!suite) return;
    e.preventDefault();
    deplacer(t.id, suite.statut, suite.rang);
    // La carte garde le focus après le nouveau rendu.
    requestAnimationFrame(() => cartes.current.get(t.id)?.focus());
  };

  return (
    <div className="kanban" aria-label="Tâches par statut">
      {STATUTS_TACHE.map((statut) => {
        const liste = colonnes[statut];
        const survolee = cible?.statut === statut;
        return (
          <section
            key={statut}
            className={`kanban__colonne${survolee ? " kanban__colonne--cible" : ""}`}
            aria-labelledby={`kanban-${statut}`}
            onDragOver={survol(statut)}
            onDrop={deposer(statut)}
          >
            <h3 id={`kanban-${statut}`} className="kanban__titre">
              <span className={`taches-statut taches-statut--${statut}`}>{LIBELLES_STATUT[statut]}</span>
              <span className="kanban__compte">{liste.length}</span>
            </h3>
            <ol className="kanban__cartes">
              {liste.map((t) => {
                const bloquee = bloquants(t, parId);
                const retard = estEnRetard(t, aujourdhui);
                const responsable = t.responsable ? personnes.get(t.responsable) : null;
                return (
                  <li key={t.id}>
                    {survolee && cible.avant === t.id && glissee !== t.id && <div className="kanban__repere" aria-hidden="true" />}
                    <article
                      ref={(el) => {
                        if (el) cartes.current.set(t.id, el);
                        else cartes.current.delete(t.id);
                      }}
                      className={`kanban__carte${glissee === t.id ? " kanban__carte--glissee" : ""}${t.statut === "done" ? " kanban__carte--terminee" : ""}`}
                      draggable
                      tabIndex={0}
                      aria-label={`${t.titre}. Entrée pour ouvrir ; Alt et flèches pour déplacer.`}
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", t.id);
                        setGlissee(t.id);
                      }}
                      onDragEnd={finGlisser}
                      onClick={() => ouvrir(t.id)}
                      onKeyDown={clavier(t)}
                    >
                      <p className="kanban__carte-titre">{t.titre}</p>
                      <div className="kanban__carte-meta">
                        {t.priorite === "high" && <span className="kanban__priorite kanban__priorite--haute">↑ {LIBELLES_PRIORITE.high}</span>}
                        {t.priorite === "low" && <span className="kanban__priorite">↓ {LIBELLES_PRIORITE.low}</span>}
                        {t.echeance && (
                          <span className={`kanban__echeance${retard ? " kanban__echeance--retard" : ""}`} title={retard ? "En retard" : "Échéance"}>
                            {dateCourte(t.echeance)}
                          </span>
                        )}
                        {bloquee.length > 0 && (
                          <span className="kanban__bloquee" title={`Attend : ${bloquee.map((b) => b.titre).join(", ")}`}>
                            Bloquée
                          </span>
                        )}
                        <span className="kanban__carte-responsable" title={responsable ? nomComplet(responsable) : "Sans responsable"}>
                          {responsable && <Pastille personne={responsable} taille="petite" />}
                        </span>
                      </div>
                    </article>
                  </li>
                );
              })}
              {survolee && cible.avant === null && <li className="kanban__repere" aria-hidden="true" />}
            </ol>
            <AjoutRapide statut={statut} creer={creerRapide} />
          </section>
        );
      })}
    </div>
  );
}

function AjoutRapide({ statut, creer }: { statut: StatutTache; creer: (titre: string, statut: StatutTache) => Promise<boolean> }) {
  const [ouvert, setOuvert] = useState(false);
  const [titre, setTitre] = useState("");
  const [envoi, setEnvoi] = useState(false);

  if (!ouvert) {
    return (
      <button type="button" className="kanban__ajouter" onClick={() => setOuvert(true)}>
        + Ajouter
      </button>
    );
  }
  const valider = async () => {
    if (!titre.trim() || envoi) return;
    setEnvoi(true);
    const ok = await creer(titre.trim(), statut);
    setEnvoi(false);
    if (ok) setTitre("");
  };
  return (
    <div className="kanban__ajout">
      <textarea
        autoFocus
        rows={2}
        value={titre}
        maxLength={LIMITES.titre}
        aria-label={`Nouvelle tâche « ${LIBELLES_STATUT[statut]} »`}
        placeholder="Titre de la tâche"
        readOnly={envoi}
        aria-busy={envoi}
        onChange={(e) => setTitre(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            valider();
          }
          if (e.key === "Escape") {
            setOuvert(false);
            setTitre("");
          }
        }}
        onBlur={() => {
          if (!titre.trim()) setOuvert(false);
        }}
      />
      <div className="kanban__ajout-actions">
        <button type="button" className="btn-add" onMouseDown={(e) => e.preventDefault()} onClick={valider} disabled={!titre.trim() || envoi}>
          Ajouter
        </button>
        <button
          type="button"
          className="action-lien-secondaire"
          onClick={() => {
            setOuvert(false);
            setTitre("");
          }}
        >
          Annuler
        </button>
      </div>
    </div>
  );
}
