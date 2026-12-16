"use client";

import { useMemo, useState } from "react";
import { Pastille } from "@/components/TachesPersonnes";
import type { Personne, Tache } from "@/lib/taches";
import { bloquants, decaler, ecartJours, estEnRetard, grilleMois, intervalle, libelleMois, moisVoisin } from "@/lib/tachesAffichage";

const JOURS = ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."];
const PAR_JOUR = 4;

/**
 * Calendrier mensuel : une tâche apparaît chaque jour de son intervalle (début → échéance ; une
 * seule date = un jour). Glisser une tâche sur un autre jour décale ses dates, durée conservée.
 */
export default function TachesCalendrier({
  taches,
  personnes,
  parId,
  aujourdhui,
  ouvrir,
  changerDates,
}: {
  taches: Tache[];
  personnes: ReadonlyMap<string, Personne>;
  parId: ReadonlyMap<string, Tache>;
  aujourdhui: string;
  ouvrir: (id: string) => void;
  changerDates: (id: string, dates: { debut: string | null; echeance: string | null }) => void;
}) {
  const [mois, setMois] = useState(`${aujourdhui.slice(0, 7)}-01`);
  const [glisse, setGlisse] = useState<{ id: string; depuis: string } | null>(null);
  const [survole, setSurvole] = useState<string | null>(null);
  const [deplie, setDeplie] = useState<string | null>(null);
  const semaines = useMemo(() => grilleMois(mois), [mois]);

  // Pour chaque jour, ses lignes : une tâche de plusieurs jours garde la même ligne toute la semaine,
  // pour former un bandeau continu. null = ligne vide ce jour-là (occupée plus loin dans la semaine).
  const parJour = useMemo(() => {
    const index = new Map<string, (Tache | null)[]>();
    const datees = taches
      .map((t) => ({ t, i: intervalle(t) }))
      .filter((x): x is { t: Tache; i: { du: string; au: string } } => x.i !== null)
      .sort((a, b) => (a.i.du < b.i.du ? -1 : a.i.du > b.i.du ? 1 : a.i.au > b.i.au ? -1 : a.i.au < b.i.au ? 1 : a.t.titre.localeCompare(b.t.titre, "fr")));
    for (const semaine of semaines) {
      const lignes: string[] = []; // dernier jour occupé par ligne
      const placees: { t: Tache; du: string; au: string; ligne: number }[] = [];
      for (const { t, i } of datees) {
        if (i.au < semaine[0] || i.du > semaine[6]) continue;
        const du = i.du < semaine[0] ? semaine[0] : i.du;
        const au = i.au > semaine[6] ? semaine[6] : i.au;
        let ligne = lignes.findIndex((fin) => fin < du);
        if (ligne < 0) ligne = lignes.length;
        lignes[ligne] = au;
        placees.push({ t, du, au, ligne });
      }
      for (const jour of semaine) {
        const cases: (Tache | null)[] = [];
        for (const p of placees) if (p.du <= jour && jour <= p.au) cases[p.ligne] = p.t;
        index.set(jour, Array.from({ length: cases.length }, (_, k) => cases[k] ?? null));
      }
    }
    return index;
  }, [taches, semaines]);

  const sansDate = taches.filter((t) => !intervalle(t)).length;

  const deposer = (jour: string) => {
    if (!glisse) return;
    const t = parId.get(glisse.id);
    const n = ecartJours(glisse.depuis, jour);
    setGlisse(null);
    setSurvole(null);
    if (!t || n === 0) return;
    changerDates(t.id, decaler(t, n));
  };

  return (
    <div className="calendrier">
      <div className="calendrier__barre">
        <div className="calendrier__navigation">
          <button type="button" className="btn-secondaire" onClick={() => setMois(moisVoisin(mois, -1))} aria-label="Mois précédent">
            ‹
          </button>
          <button type="button" className="btn-secondaire" onClick={() => setMois(moisVoisin(mois, 1))} aria-label="Mois suivant">
            ›
          </button>
          <h3 className="calendrier__mois">{libelleMois(mois)}</h3>
        </div>
        {mois.slice(0, 7) !== aujourdhui.slice(0, 7) && (
          <button type="button" className="action-lien-secondaire" onClick={() => setMois(`${aujourdhui.slice(0, 7)}-01`)}>
            Aujourd&apos;hui
          </button>
        )}
      </div>

      <div className="calendrier__grille" role="grid" aria-label={`Tâches de ${libelleMois(mois)}`}>
        <div className="calendrier__semaine calendrier__semaine--entete" role="row">
          {JOURS.map((j) => (
            <div key={j} className="calendrier__jour-nom" role="columnheader">
              {j}
            </div>
          ))}
        </div>
        {semaines.map((semaine) => (
          <div key={semaine[0]} className="calendrier__semaine" role="row">
            {semaine.map((jour, iJour) => {
              const liste = parJour.get(jour) ?? [];
              const tout = deplie === jour;
              const visibles = tout ? liste : liste.slice(0, PAR_JOUR);
              const masquees = liste.slice(PAR_JOUR).filter(Boolean).length;
              return (
                <div
                  key={jour}
                  role="gridcell"
                  className={[
                    "calendrier__jour",
                    jour.slice(0, 7) !== mois.slice(0, 7) && "calendrier__jour--hors-mois",
                    jour === aujourdhui && "calendrier__jour--aujourdhui",
                    iJour >= 5 && "calendrier__jour--weekend",
                    survole === jour && "calendrier__jour--cible",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onDragOver={(e) => {
                    if (!glisse) return;
                    e.preventDefault();
                    if (survole !== jour) setSurvole(jour);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    deposer(jour);
                  }}
                >
                  <span className="calendrier__numero">{Number(jour.slice(8, 10))}</span>
                  <ul className="calendrier__taches">
                    {visibles.map((t, k) => {
                      if (!t) return <li key={`vide-${k}`} className="calendrier__case-vide" aria-hidden="true" />;
                      const i = intervalle(t)!;
                      const debutVisible = i.du === jour || iJour === 0;
                      const responsable = t.responsable ? personnes.get(t.responsable) : null;
                      return (
                        <li key={t.id}>
                          <button
                            type="button"
                            draggable
                            className={[
                              "calendrier__tache",
                              i.du !== jour && "calendrier__tache--suite",
                              i.au !== jour && "calendrier__tache--continue",
                              t.statut === "done" && "calendrier__tache--terminee",
                              estEnRetard(t, aujourdhui) && "calendrier__tache--retard",
                              bloquants(t, parId).length > 0 && "calendrier__tache--bloquee",
                            ]
                              .filter(Boolean)
                              .join(" ")}
                            title={`${t.titre}${t.debut && t.echeance && t.debut !== t.echeance ? ` · du ${t.debut.split("-").reverse().join("/")} au ${t.echeance.split("-").reverse().join("/")}` : ""}`}
                            onDragStart={(e) => {
                              e.dataTransfer.effectAllowed = "move";
                              e.dataTransfer.setData("text/plain", t.id);
                              setGlisse({ id: t.id, depuis: jour });
                            }}
                            onDragEnd={() => {
                              setGlisse(null);
                              setSurvole(null);
                            }}
                            onClick={() => ouvrir(t.id)}
                          >
                            {debutVisible ? (
                              <>
                                {responsable && <Pastille personne={responsable} taille="petite" />}
                                <span className="calendrier__tache-titre">{t.titre}</span>
                              </>
                            ) : (
                              <span className="calendrier__tache-suite" aria-hidden="true" />
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {masquees > 0 && (
                    <button type="button" className="calendrier__plus" onClick={() => setDeplie(tout ? null : jour)}>
                      {tout ? "Réduire" : `+ ${masquees}`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {sansDate > 0 && (
        <p className="taches-compte">
          {sansDate} tâche{sansDate > 1 ? "s" : ""} sans date : planifiez-les depuis la fiche ou le Gantt.
        </p>
      )}
    </div>
  );
}
