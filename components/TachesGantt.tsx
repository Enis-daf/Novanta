"use client";

import { PointerEvent as PointerEventReact, useEffect, useMemo, useRef, useState } from "react";
import { Pastille } from "@/components/TachesPersonnes";
import { nomComplet, type Personne, type Tache } from "@/lib/taches";
import {
  ajouterJours,
  bloquants,
  datesApres,
  bornesGantt,
  dateCourte,
  dateFr,
  debutDeSemaine,
  ecartJours,
  intervalle,
  libelleMois,
  type ModeGlisse,
} from "@/lib/tachesAffichage";

type Echelle = "semaine" | "mois";
const LARGEUR_JOUR: Record<Echelle, number> = { semaine: 32, mois: 11 };
const HAUTEUR_LIGNE = 36;
const LARGEUR_LISTE = 280;
const LETTRES = ["D", "L", "M", "M", "J", "V", "S"];

interface Glisse {
  id: string;
  mode: ModeGlisse;
  x0: number;
  base: { debut: string | null; echeance: string | null };
  ecart: number;
}

/**
 * Gantt : liste des tâches à gauche, frise à droite (échelle semaine ou mois). Une barre va du début
 * à l'échéance ; on la déplace en la glissant, on change le début ou la fin par ses bords. Les flèches
 * relient un prédécesseur à sa tâche (fin → début) ; en rose si la tâche commence avant la fin de
 * celle qu'elle attend. Une tâche sans date se planifie d'un clic sur sa ligne.
 */
export default function TachesGantt({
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
  const [echelle, setEchelle] = useState<Echelle>("semaine");
  const [glisse, setGlisse] = useState<Glisse | null>(null);
  const defilement = useRef<HTMLDivElement>(null);
  const w = LARGEUR_JOUR[echelle];

  const lignes = useMemo(() => {
    const avecDates = taches.filter((t) => intervalle(t)).sort((a, b) => {
      const ia = intervalle(a)!;
      const ib = intervalle(b)!;
      return ia.du < ib.du ? -1 : ia.du > ib.du ? 1 : ia.au < ib.au ? -1 : ia.au > ib.au ? 1 : a.titre.localeCompare(b.titre, "fr");
    });
    return [...avecDates, ...taches.filter((t) => !intervalle(t))];
  }, [taches]);

  const bornes = useMemo(() => bornesGantt(taches, aujourdhui), [taches, aujourdhui]);
  const nbJours = ecartJours(bornes.du, bornes.au) + 1;
  const largeur = nbJours * w;
  const x = (jour: string) => ecartJours(bornes.du, jour) * w;

  // Dates affichées : celles en cours de glissement, sinon celles de la tâche.
  const dates = (t: Tache) => (glisse?.id === t.id ? datesApres(glisse.base, glisse.mode, glisse.ecart) : { debut: t.debut, echeance: t.echeance });

  // À l'ouverture et au changement d'échelle : aujourd'hui vers le premier tiers de l'écran.
  useEffect(() => {
    const el = defilement.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, x(aujourdhui) - (el.clientWidth - LARGEUR_LISTE) / 3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [echelle]);

  const commencer = (t: Tache, mode: ModeGlisse) => (e: PointerEventReact<HTMLElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setGlisse({ id: t.id, mode, x0: e.clientX, base: { debut: t.debut, echeance: t.echeance }, ecart: 0 });
  };
  const bouger = (e: PointerEventReact<HTMLElement>) => {
    if (!glisse) return;
    const ecart = Math.round((e.clientX - glisse.x0) / w);
    if (ecart !== glisse.ecart) setGlisse({ ...glisse, ecart });
  };
  const lacher = () => {
    if (!glisse) return;
    const g = glisse;
    setGlisse(null);
    if (g.ecart === 0) {
      if (g.mode === "deplacer") ouvrir(g.id);
      return;
    }
    changerDates(g.id, datesApres(g.base, g.mode, g.ecart));
  };

  // Mois (en-tête haut) et graduations (en-tête bas).
  const mois = useMemo(() => {
    const segments: { debut: string; jours: number }[] = [];
    for (let j = bornes.du; j <= bornes.au; j = ajouterJours(j, 1)) {
      const dernier = segments[segments.length - 1];
      if (dernier && dernier.debut.slice(0, 7) === j.slice(0, 7)) dernier.jours += 1;
      else segments.push({ debut: j, jours: 1 });
    }
    return segments;
  }, [bornes]);
  const graduations = useMemo(() => {
    const g: string[] = [];
    if (echelle === "semaine") for (let j = bornes.du; j <= bornes.au; j = ajouterJours(j, 1)) g.push(j);
    else for (let j = debutDeSemaine(bornes.du); j <= bornes.au; j = ajouterJours(j, 7)) g.push(j);
    return g;
  }, [bornes, echelle]);

  // Flèches de dépendance entre lignes affichées et datées.
  const rangDe = new Map(lignes.map((t, i) => [t.id, i]));
  const fleches: { cle: string; d: string; conflit: boolean }[] = [];
  for (const t of lignes) {
    const it = intervalle(dates(t));
    if (!it) continue;
    for (const pid of t.predecesseurs) {
      const p = parId.get(pid);
      const ip = p && intervalle(dates(p));
      if (!p || !ip || !rangDe.has(pid)) continue;
      const x1 = x(ip.au) + w;
      const y1 = rangDe.get(pid)! * HAUTEUR_LIGNE + HAUTEUR_LIGNE / 2;
      const x2 = x(it.du);
      const y2 = rangDe.get(t.id)! * HAUTEUR_LIGNE + HAUTEUR_LIGNE / 2;
      const coude = Math.max(x1 + 6, Math.min(x2 - 6, x1 + 12));
      const d =
        x2 - 6 >= x1 + 6
          ? `M ${x1} ${y1} H ${coude} V ${y2} H ${x2 - 2}`
          : `M ${x1} ${y1} H ${x1 + 8} V ${y1 + (y2 > y1 ? HAUTEUR_LIGNE / 2 : -HAUTEUR_LIGNE / 2)} H ${x2 - 10} V ${y2} H ${x2 - 2}`;
      fleches.push({ cle: `${pid}-${t.id}`, d, conflit: it.du <= ip.au });
    }
  }

  const fond = {
    width: largeur,
    backgroundImage:
      echelle === "semaine"
        ? `repeating-linear-gradient(to right, transparent 0 ${5 * w}px, var(--couleur-rail) ${5 * w}px ${7 * w}px), repeating-linear-gradient(to right, var(--couleur-bordure) 0 1px, transparent 1px ${w}px)`
        : `repeating-linear-gradient(to right, var(--couleur-bordure) 0 1px, transparent 1px ${7 * w}px)`,
  };

  return (
    <div className="gantt">
      <div className="gantt__barre">
        <div className="selecteur" role="radiogroup" aria-label="Échelle">
          {(["semaine", "mois"] as const).map((e) => (
            <button key={e} type="button" role="radio" aria-checked={echelle === e} className={`btn-secondaire${echelle === e ? " btn-module--actif" : ""}`} onClick={() => setEchelle(e)}>
              {e === "semaine" ? "Semaine" : "Mois"}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="action-lien-secondaire"
          onClick={() => defilement.current && (defilement.current.scrollLeft = Math.max(0, x(aujourdhui) - (defilement.current.clientWidth - LARGEUR_LISTE) / 3))}
        >
          Aujourd&apos;hui
        </button>
      </div>

      <div className="gantt__defilement" ref={defilement} onPointerMove={bouger} onPointerUp={lacher} onPointerCancel={() => setGlisse(null)}>
        <div className="gantt__contenu" style={{ width: LARGEUR_LISTE + largeur }}>
          {/* En-tête */}
          <div className="gantt__ligne gantt__ligne--entete">
            <div className="gantt__liste gantt__liste--entete" style={{ width: LARGEUR_LISTE }}>
              Tâche
            </div>
            <div className="gantt__frise-entete" style={{ width: largeur }}>
              <div className="gantt__mois">
                {mois.map((m) => (
                  <span key={m.debut} style={{ width: m.jours * w }}>
                    {m.jours * w > 60 ? libelleMois(m.debut, m.jours * w < 120) : ""}
                  </span>
                ))}
              </div>
              <div className="gantt__graduations">
                {graduations.map((j) => (
                  <span
                    key={j}
                    className={j === aujourdhui ? "gantt__graduation--aujourdhui" : undefined}
                    style={echelle === "semaine" ? { width: w } : { position: "absolute", left: x(j), width: 7 * w }}
                  >
                    {echelle === "semaine" ? (
                      <>
                        <small>{LETTRES[new Date(`${j}T00:00:00Z`).getUTCDay()]}</small>
                        {Number(j.slice(8, 10))}
                      </>
                    ) : (
                      dateCourte(j)
                    )}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* Corps */}
          <div className="gantt__corps">
            {lignes.map((t) => {
              const d = dates(t);
              const i = intervalle(d);
              const responsable = t.responsable ? personnes.get(t.responsable) : null;
              const bloquee = bloquants(t, parId).length > 0;
              const jalon = i && !(d.debut && d.echeance);
              return (
                <div key={t.id} className="gantt__ligne" style={{ height: HAUTEUR_LIGNE }}>
                  <div className="gantt__liste" style={{ width: LARGEUR_LISTE }}>
                    <Pastille personne={responsable} taille="petite" />
                    <button type="button" className="gantt__titre" onClick={() => ouvrir(t.id)} title={t.titre}>
                      {t.titre}
                    </button>
                    <span className="gantt__dates">
                      {i ? (i.du === i.au ? dateCourte(i.du) : `${dateCourte(i.du)} → ${dateCourte(i.au)}`) : "Sans date"}
                    </span>
                  </div>
                  <div
                    className={`gantt__piste${i ? "" : " gantt__piste--vide"}`}
                    style={fond}
                    title={i ? undefined : "Cliquer pour planifier ce jour-là"}
                    onClick={(e) => {
                      if (i) return;
                      const jour = ajouterJours(bornes.du, Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left) / w));
                      changerDates(t.id, { debut: jour, echeance: jour });
                    }}
                  >
                    {i &&
                      (jalon ? (
                        <span
                          className={`gantt__jalon${t.statut === "done" ? " gantt__barre-tache--terminee" : ""}`}
                          style={{ left: x(i.du) + w / 2 - 7, background: responsable && !responsable.archivee ? responsable.couleur : undefined }}
                          title={`${t.titre} · ${d.echeance ? "échéance" : "début"} ${dateFr(i.du)} — glisser pour déplacer`}
                          onPointerDown={commencer(t, "deplacer")}
                        />
                      ) : (
                        <span
                          className={[
                            "gantt__barre-tache",
                            t.statut === "done" && "gantt__barre-tache--terminee",
                            bloquee && "gantt__barre-tache--bloquee",
                            glisse?.id === t.id && "gantt__barre-tache--active",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          style={{
                            left: x(i.du),
                            width: (ecartJours(i.du, i.au) + 1) * w,
                            background: responsable && !responsable.archivee && t.statut !== "done" ? responsable.couleur : undefined,
                          }}
                          title={`${t.titre} · du ${dateFr(i.du)} au ${dateFr(i.au)}${responsable ? ` · ${nomComplet(responsable)}` : ""}${bloquee ? " · bloquée" : ""}`}
                          onPointerDown={commencer(t, "deplacer")}
                        >
                          <span className="gantt__poignee gantt__poignee--debut" onPointerDown={commencer(t, "debut")} aria-hidden="true" />
                          {(ecartJours(i.du, i.au) + 1) * w > 70 && <span className="gantt__barre-libelle">{t.titre}</span>}
                          <span className="gantt__poignee gantt__poignee--fin" onPointerDown={commencer(t, "fin")} aria-hidden="true" />
                        </span>
                      ))}
                  </div>
                </div>
              );
            })}
            {lignes.length === 0 && <p className="passe-message gantt__vide">Aucune tâche.</p>}

            <svg className="gantt__fleches" style={{ left: LARGEUR_LISTE, width: largeur, height: lignes.length * HAUTEUR_LIGNE }} aria-hidden="true">
              <defs>
                <marker id="gantt-pointe" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M0,0 L6,3 L0,6 z" fill="var(--couleur-texte-option)" />
                </marker>
                <marker id="gantt-pointe-conflit" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M0,0 L6,3 L0,6 z" fill="var(--couleur-accent-fonce)" />
                </marker>
              </defs>
              {fleches.map((f) => (
                <path key={f.cle} d={f.d} className={f.conflit ? "gantt__fleche gantt__fleche--conflit" : "gantt__fleche"} markerEnd={`url(#${f.conflit ? "gantt-pointe-conflit" : "gantt-pointe"})`} />
              ))}
            </svg>
            {aujourdhui >= bornes.du && aujourdhui <= bornes.au && (
              <div className="gantt__aujourdhui" style={{ left: LARGEUR_LISTE + x(aujourdhui) + w / 2, height: lignes.length * HAUTEUR_LIGNE }} aria-hidden="true" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
