"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import FicheTache from "@/components/FicheTache";
import TachesCalendrier from "@/components/TachesCalendrier";
import TachesGantt from "@/components/TachesGantt";
import TachesKanban from "@/components/TachesKanban";
import { Responsable, SelecteurResponsable } from "@/components/TachesPersonnes";
import {
  LIBELLES_PRIORITE,
  LIBELLES_STATUT,
  LIMITES,
  nomComplet,
  PRIORITES_TACHE,
  STATUTS_TACHE,
  type ChantierLie,
  type Personne,
  type PrioriteTache,
  type StatutTache,
  type Tache,
} from "@/lib/taches";
import {
  appliquerDeplacement,
  aujourdhuiParis,
  bloquants,
  dateFr,
  estEnRetard,
  FILTRES_ECRAN_VIDES,
  filtresActifs,
  filtrerParRecherche,
  parametresFiltres,
  trierTaches,
  type AppelTaches,
  type FiltreEcheance,
  type FiltresEcran,
} from "@/lib/tachesAffichage";

export const AFFICHAGES = ["kanban", "liste", "calendrier", "gantt"] as const;
export type Affichage = (typeof AFFICHAGES)[number];
const LIBELLES_AFFICHAGE: Record<Affichage, string> = { kanban: "Kanban", liste: "Liste", calendrier: "Calendrier", gantt: "Gantt" };

type Etat = { etat: "chargement" } | { etat: "erreur"; message: string } | { etat: "pret"; taches: Tache[]; tronquee: boolean };

/**
 * Onglet « Tâches » du module Action. Une seule source de données pour les quatre vues (Kanban par
 * défaut, Liste, Calendrier, Gantt) : toute modification, d'où qu'elle vienne, s'applique tout de
 * suite à l'état commun puis est confirmée par une relecture. Tout passe par /api/taches ; la
 * société vient de la session, côté serveur. Vue et fiche ouvertes sont gardées dans l'adresse.
 */
export default function ActionTaches({ appel }: { appel: AppelTaches }) {
  const aujourdhui = useMemo(() => aujourdhuiParis(), []);
  const [affichage, setAffichage] = useState<Affichage>("kanban");
  const [filtres, setFiltres] = useState<FiltresEcran>(FILTRES_ECRAN_VIDES);
  const [etat, setEtat] = useState<Etat>({ etat: "chargement" });
  const [personnes, setPersonnes] = useState<Personne[]>([]);
  const [chantiers, setChantiers] = useState<ChantierLie[]>([]);
  const [rechargement, setRechargement] = useState(0);
  const [ouverte, setOuverte] = useState<string | null>(null);
  const [creation, setCreation] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);

  // Le statut est porté par les colonnes du Kanban ; les archivées ne se voient qu'en Liste.
  const filtresServeur = useMemo<FiltresEcran>(
    () => ({ ...filtres, statut: affichage === "kanban" ? "" : filtres.statut, archivees: affichage === "liste" && filtres.archivees }),
    [filtres, affichage]
  );
  const requete = parametresFiltres(filtresServeur, aujourdhui);

  useEffect(() => {
    let annule = false;
    appel<{ taches: Tache[]; tronquee: boolean }>(requete ? `?${requete}` : "").then((r) => {
      if (annule) return;
      setEtat(r.ok ? { etat: "pret", taches: r.donnees.taches, tronquee: r.donnees.tronquee } : { etat: "erreur", message: r.erreur });
    });
    return () => {
      annule = true;
    };
  }, [appel, requete, rechargement]);

  const chargerPersonnes = useCallback(async () => {
    const r = await appel<{ personnes: Personne[] }>("/personnes");
    if (r.ok) setPersonnes(r.donnees.personnes);
  }, [appel]);

  useEffect(() => {
    chargerPersonnes();
    appel<{ chantiers: ChantierLie[] }>("/chantiers").then((r) => r.ok && setChantiers(r.donnees.chantiers));
  }, [appel, chargerPersonnes]);

  // Vue et fiche depuis l'adresse (lien direct, rechargement).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const a = params.get("affichage");
    if ((AFFICHAGES as readonly string[]).includes(a ?? "")) setAffichage(a as Affichage);
    const id = params.get("tache");
    if (id && /^[0-9a-f-]{36}$/.test(id)) setOuverte(id);
  }, []);

  const majAdresse = (cle: string, valeur: string | null) => {
    const url = new URL(window.location.href);
    if (valeur) url.searchParams.set(cle, valeur);
    else url.searchParams.delete(cle);
    window.history.replaceState(null, "", url.toString());
  };

  const choisirAffichage = (a: Affichage) => {
    setAffichage(a);
    majAdresse("affichage", a === "kanban" ? null : a);
  };

  const ouvrir = useCallback((id: string | null) => {
    setOuverte(id);
    majAdresse("tache", id);
  }, []);

  const recharger = useCallback(() => setRechargement((n) => n + 1), []);

  const modifierLocalement = (f: (taches: Tache[]) => Tache[]) => setEtat((e) => (e.etat === "pret" ? { ...e, taches: f(e.taches) } : e));

  const deplacer = useCallback(
    async (id: string, statut: StatutTache, rang: number) => {
      setErreur(null);
      modifierLocalement((taches) => appliquerDeplacement(taches, id, statut, rang));
      const r = await appel(`/${id}/deplacer`, { methode: "POST", corps: { statut, rang } });
      if (!r.ok) setErreur(r.erreur);
      recharger();
    },
    [appel, recharger]
  );

  const changerDates = useCallback(
    async (id: string, dates: { debut: string | null; echeance: string | null }) => {
      setErreur(null);
      modifierLocalement((taches) => taches.map((t) => (t.id === id ? { ...t, ...dates } : t)));
      const r = await appel(`/${id}`, { methode: "PATCH", corps: dates });
      if (!r.ok) setErreur(r.erreur);
      recharger();
    },
    [appel, recharger]
  );

  const creer = useCallback(
    async (corps: Record<string, unknown>): Promise<boolean> => {
      setErreur(null);
      const r = await appel<{ id: string }>("", { methode: "POST", corps });
      if (!r.ok) {
        setErreur(r.erreur);
        return false;
      }
      recharger();
      return true;
    },
    [appel, recharger]
  );

  const parPersonne = useMemo(() => new Map(personnes.map((p) => [p.id, p])), [personnes]);
  const toutes = etat.etat === "pret" ? etat.taches : [];
  const parId = useMemo(() => new Map(toutes.map((t) => [t.id, t])), [toutes]);
  const visibles = useMemo(() => filtrerParRecherche(toutes, filtres.recherche), [toutes, filtres.recherche]);
  const actifs = filtresActifs(filtresServeur) || filtres.recherche.trim() !== "";

  return (
    <section className="passe action taches">
      <header className="taches-entete">
        <h2 className="taches-entete__titre">Tâches</h2>
        <div className="taches-entete__actions">
          <div className="selecteur" role="tablist" aria-label="Vue">
            {AFFICHAGES.map((a) => (
              <button
                key={a}
                type="button"
                role="tab"
                aria-selected={affichage === a}
                className={`btn-secondaire${affichage === a ? " btn-module--actif" : ""}`}
                onClick={() => choisirAffichage(a)}
              >
                {LIBELLES_AFFICHAGE[a]}
              </button>
            ))}
          </div>
          <button type="button" className="btn-add" onClick={() => setCreation((c) => !c)} aria-expanded={creation}>
            Nouvelle tâche
          </button>
        </div>
      </header>

      {creation && (
        <CreationTache
          appel={appel}
          personnes={personnes}
          chantiers={chantiers}
          chargerPersonnes={chargerPersonnes}
          creer={creer}
          fermer={() => setCreation(false)}
        />
      )}

      <Filtres
        filtres={filtres}
        affichage={affichage}
        personnes={personnes}
        chantiers={chantiers}
        changer={setFiltres}
        actifs={actifs}
      />

      {erreur && (
        <p className="login-erreur" role="alert">
          {erreur}
        </p>
      )}

      {etat.etat === "chargement" ? (
        <p className="passe-message">Chargement des tâches…</p>
      ) : etat.etat === "erreur" ? (
        <div className="taches-erreur" role="alert">
          <p className="login-erreur">{etat.message}</p>
          <button type="button" className="btn-secondaire" onClick={recharger}>
            Réessayer
          </button>
        </div>
      ) : (
        <>
          {affichage === "kanban" && (
            <TachesKanban
              taches={visibles}
              personnes={parPersonne}
              parId={parId}
              aujourdhui={aujourdhui}
              ouvrir={ouvrir}
              deplacer={deplacer}
              creerRapide={(titre, statut) =>
                // Reprend le responsable, le chantier et la priorité filtrés : la carte reste visible.
                creer({
                  titre,
                  statut,
                  ...(filtres.responsable && filtres.responsable !== "aucun" ? { responsable: filtres.responsable } : {}),
                  ...(filtres.chantier && filtres.chantier !== "aucun" ? { chantier: filtres.chantier } : {}),
                  ...(filtres.priorite ? { priorite: filtres.priorite } : {}),
                })
              }
            />
          )}
          {affichage === "liste" &&
            (visibles.length === 0 ? (
              <p className="passe-message">{actifs ? "Aucune tâche ne correspond aux filtres." : filtres.archivees ? "Aucune tâche archivée." : "Aucune tâche."}</p>
            ) : (
              <TableTaches taches={visibles} personnes={parPersonne} parId={parId} aujourdhui={aujourdhui} ouvrir={ouvrir} ouverte={ouverte} />
            ))}
          {affichage === "calendrier" && (
            <TachesCalendrier taches={visibles} personnes={parPersonne} parId={parId} aujourdhui={aujourdhui} ouvrir={ouvrir} changerDates={changerDates} />
          )}
          {affichage === "gantt" && (
            <TachesGantt taches={visibles} personnes={parPersonne} parId={parId} aujourdhui={aujourdhui} ouvrir={ouvrir} changerDates={changerDates} />
          )}
          {etat.tronquee && <p className="taches-compte">Seules les {LIMITES.liste} premières tâches sont affichées : affinez les filtres.</p>}
        </>
      )}

      {ouverte && (
        <FicheTache
          key={ouverte}
          id={ouverte}
          appel={appel}
          chantiers={chantiers}
          personnes={personnes}
          chargerPersonnes={chargerPersonnes}
          aujourdhui={aujourdhui}
          ouvrir={ouvrir}
          fermer={() => ouvrir(null)}
          apresModification={recharger}
        />
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------

function Filtres({
  filtres,
  affichage,
  personnes,
  chantiers,
  changer,
  actifs,
}: {
  filtres: FiltresEcran;
  affichage: Affichage;
  personnes: Personne[];
  chantiers: ChantierLie[];
  changer: (f: FiltresEcran) => void;
  actifs: boolean;
}) {
  const maj = <K extends keyof FiltresEcran>(cle: K, valeur: FiltresEcran[K]) => changer({ ...filtres, [cle]: valeur });
  const triees = [...personnes].sort((a, b) => Number(a.archivee) - Number(b.archivee) || nomComplet(a).localeCompare(nomComplet(b), "fr"));
  return (
    <div className="taches-filtres" role="search" aria-label="Filtrer les tâches">
      <input
        className="taches-filtres__recherche"
        type="search"
        aria-label="Rechercher"
        value={filtres.recherche}
        placeholder="Rechercher"
        onChange={(e) => maj("recherche", e.target.value)}
      />
      <select aria-label="Responsable" value={filtres.responsable} onChange={(e) => maj("responsable", e.target.value)}>
        <option value="">Tous les responsables</option>
        <option value="aucun">Sans responsable</option>
        {triees.map((p) => (
          <option key={p.id} value={p.id}>
            {nomComplet(p)}
            {p.archivee ? " (archivée)" : ""}
          </option>
        ))}
      </select>
      {affichage !== "kanban" && (
        <select aria-label="Statut" value={filtres.statut} onChange={(e) => maj("statut", e.target.value as FiltresEcran["statut"])}>
          <option value="">Tous les statuts</option>
          {STATUTS_TACHE.map((s) => (
            <option key={s} value={s}>
              {LIBELLES_STATUT[s]}
            </option>
          ))}
        </select>
      )}
      <select aria-label="Priorité" value={filtres.priorite} onChange={(e) => maj("priorite", e.target.value as FiltresEcran["priorite"])}>
        <option value="">Toutes priorités</option>
        {PRIORITES_TACHE.map((p) => (
          <option key={p} value={p}>
            {LIBELLES_PRIORITE[p]}
          </option>
        ))}
      </select>
      <select aria-label="Échéance" value={filtres.echeance} onChange={(e) => maj("echeance", e.target.value as FiltreEcheance)}>
        <option value="">Toutes échéances</option>
        <option value="retard">En retard</option>
        <option value="semaine">Cette semaine</option>
        <option value="mois">Ce mois-ci</option>
        <option value="sans">Sans échéance</option>
      </select>
      {chantiers.length > 0 && (
        <select aria-label="Chantier" value={filtres.chantier} onChange={(e) => maj("chantier", e.target.value)}>
          <option value="">Tous les chantiers</option>
          <option value="aucun">Sans chantier</option>
          {chantiers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.titre}
              {c.statut === "completed" ? " (clôturé)" : ""}
            </option>
          ))}
        </select>
      )}
      {affichage === "liste" && (
        <label className="taches-case">
          <input type="checkbox" checked={filtres.archivees} onChange={(e) => maj("archivees", e.target.checked)} />
          Archivées
        </label>
      )}
      {actifs && (
        <button type="button" className="action-lien-secondaire" onClick={() => changer(FILTRES_ECRAN_VIDES)}>
          Effacer
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function TableTaches({
  taches,
  personnes,
  parId,
  aujourdhui,
  ouvrir,
  ouverte,
}: {
  taches: Tache[];
  personnes: ReadonlyMap<string, Personne>;
  parId: ReadonlyMap<string, Tache>;
  aujourdhui: string;
  ouvrir: (id: string) => void;
  ouverte: string | null;
}) {
  const triees = useMemo(() => trierTaches(taches), [taches]);
  return (
    <div className="taches-table__defilement">
      <table className="taches-table">
        <thead>
          <tr>
            <th scope="col">Tâche</th>
            <th scope="col">Statut</th>
            <th scope="col">Responsable</th>
            <th scope="col">Priorité</th>
            <th scope="col">Début</th>
            <th scope="col">Échéance</th>
            <th scope="col">Chantier</th>
          </tr>
        </thead>
        <tbody>
          {triees.map((t) => {
            const retard = estEnRetard(t, aujourdhui);
            const bloquee = bloquants(t, parId);
            return (
              <tr key={t.id} className={t.id === ouverte ? "taches-table__ligne--ouverte" : undefined}>
                <td className="taches-table__titre">
                  <button type="button" className="taches-table__ouvrir" onClick={() => ouvrir(t.id)}>
                    {t.titre}
                  </button>
                  {bloquee.length > 0 && (
                    <span className="kanban__bloquee" title={`Attend : ${bloquee.map((b) => b.titre).join(", ")}`}>
                      Bloquée
                    </span>
                  )}
                </td>
                <td>
                  <span className={`taches-statut taches-statut--${t.statut}`}>{LIBELLES_STATUT[t.statut]}</span>
                </td>
                <td>
                  <Responsable personne={t.responsable ? personnes.get(t.responsable) : null} />
                </td>
                <td>{t.priorite === "high" ? <strong>{LIBELLES_PRIORITE.high}</strong> : LIBELLES_PRIORITE[t.priorite]}</td>
                <td className="taches-table__date">{t.debut ? dateFr(t.debut) : <span className="taches-vide">—</span>}</td>
                <td className="taches-table__date">
                  {t.echeance ? dateFr(t.echeance) : <span className="taches-vide">—</span>}
                  {retard && <span className="action-badge">En retard</span>}
                </td>
                <td className="taches-table__chantier">{t.chantier ? t.chantier.titre : <span className="taches-vide">—</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="taches-compte">
        {triees.length} tâche{triees.length > 1 ? "s" : ""}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function CreationTache({
  appel,
  personnes,
  chantiers,
  chargerPersonnes,
  creer,
  fermer,
}: {
  appel: AppelTaches;
  personnes: Personne[];
  chantiers: ChantierLie[];
  chargerPersonnes: () => Promise<void>;
  creer: (corps: Record<string, unknown>) => Promise<boolean>;
  fermer: () => void;
}) {
  const [titre, setTitre] = useState("");
  const [responsable, setResponsable] = useState<string | null>(null);
  const [priorite, setPriorite] = useState<PrioriteTache>("normal");
  const [debut, setDebut] = useState("");
  const [echeance, setEcheance] = useState("");
  const [chantier, setChantier] = useState("");
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const champTitre = useRef<HTMLInputElement>(null);

  useEffect(() => champTitre.current?.focus(), []);
  const enCours = chantiers.filter((c) => c.statut === "active");

  const soumettre = async (e: FormEvent) => {
    e.preventDefault();
    if (!titre.trim()) {
      setErreur("Le titre est obligatoire.");
      return champTitre.current?.focus();
    }
    if (debut && echeance && debut > echeance) return setErreur("Le début doit précéder l'échéance.");
    setEnvoi(true);
    setErreur(null);
    const ok = await creer({
      titre: titre.trim(),
      priorite,
      responsable,
      debut: debut || null,
      echeance: echeance || null,
      chantier: chantier || null,
    });
    setEnvoi(false);
    if (ok) {
      // Le formulaire reste ouvert pour enchaîner ; le responsable et les dates sont gardés.
      setTitre("");
      champTitre.current?.focus();
    }
  };

  return (
    <form className="taches-creation" onSubmit={soumettre} aria-label="Nouvelle tâche" onKeyDown={(e) => e.key === "Escape" && fermer()}>
      <input
        ref={champTitre}
        className="taches-creation__titre"
        aria-label="Titre"
        value={titre}
        maxLength={LIMITES.titre}
        placeholder="Titre de la tâche"
        onChange={(e) => setTitre(e.target.value)}
      />
      <div className="taches-creation__ligne">
        <div className="action-champ">
          <label htmlFor="taches-nouveau-responsable">Responsable</label>
          <SelecteurResponsable
            id="taches-nouveau-responsable"
            valeur={responsable}
            personnes={personnes}
            appel={appel}
            changer={setResponsable}
            apresChangementPersonnes={chargerPersonnes}
          />
        </div>
        <div className="action-champ">
          <label htmlFor="taches-nouveau-priorite">Priorité</label>
          <select id="taches-nouveau-priorite" value={priorite} onChange={(e) => setPriorite(e.target.value as PrioriteTache)}>
            {PRIORITES_TACHE.map((p) => (
              <option key={p} value={p}>
                {LIBELLES_PRIORITE[p]}
              </option>
            ))}
          </select>
        </div>
        <div className="action-champ">
          <label htmlFor="taches-nouveau-debut">Début</label>
          <input id="taches-nouveau-debut" type="date" value={debut} onChange={(e) => setDebut(e.target.value)} />
        </div>
        <div className="action-champ">
          <label htmlFor="taches-nouveau-echeance">Échéance</label>
          <input id="taches-nouveau-echeance" type="date" value={echeance} onChange={(e) => setEcheance(e.target.value)} />
        </div>
        {enCours.length > 0 && (
          <div className="action-champ">
            <label htmlFor="taches-nouveau-chantier">Chantier</label>
            <select id="taches-nouveau-chantier" value={chantier} onChange={(e) => setChantier(e.target.value)}>
              <option value="">Aucun</option>
              {enCours.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.titre}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {erreur && (
        <p className="login-erreur" role="alert">
          {erreur}
        </p>
      )}
      <div className="taches-creation__actions">
        <button type="submit" className="btn-add" disabled={envoi}>
          {envoi ? "Création…" : "Créer"}
        </button>
        <button type="button" className="btn-secondaire" onClick={fermer} disabled={envoi}>
          Fermer
        </button>
      </div>
    </form>
  );
}

