"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import FicheTache from "@/components/FicheTache";
import {
  ATTRIBUTIONS,
  LIBELLES_ATTRIBUTION,
  LIBELLES_PRIORITE,
  LIBELLES_STATUT,
  LIMITES,
  PRIORITES_TACHE,
  STATUTS_TACHE,
  type Attribution,
  type ChantierLie,
  type PrioriteTache,
  type Tache,
} from "@/lib/taches";
import {
  aujourdhuiParis,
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

type Liste =
  | { etat: "chargement" }
  | { etat: "erreur"; message: string }
  | { etat: "pret"; taches: Tache[]; tronquee: boolean };

/**
 * Onglet « Tâches » du module Action : liste filtrable et création ; la fiche s'ouvre en panneau
 * latéral (components/FicheTache.tsx). Tout passe par /api/taches : le navigateur n'a aucun accès
 * direct aux tables, et la société vient toujours de la session, côté serveur.
 * La tâche ouverte est gardée dans l'adresse (?vue=taches&tache=…) pour survivre à un rechargement.
 */
export default function ActionTaches({ appel }: { appel: AppelTaches }) {
  const aujourdhui = useMemo(() => aujourdhuiParis(), []);
  const [filtres, setFiltres] = useState<FiltresEcran>(FILTRES_ECRAN_VIDES);
  const [liste, setListe] = useState<Liste>({ etat: "chargement" });
  const [chantiers, setChantiers] = useState<ChantierLie[]>([]);
  const [rechargement, setRechargement] = useState(0);
  const [ouverte, setOuverte] = useState<string | null>(null);
  const [creation, setCreation] = useState(false);
  const [annonce, setAnnonce] = useState<string | null>(null);

  const requete = parametresFiltres(filtres, aujourdhui);

  useEffect(() => {
    let annule = false;
    setListe((l) => (l.etat === "pret" ? l : { etat: "chargement" }));
    appel<{ taches: Tache[]; tronquee: boolean }>(requete ? `?${requete}` : "").then((r) => {
      if (annule) return;
      setListe(r.ok ? { etat: "pret", taches: r.donnees.taches, tronquee: r.donnees.tronquee } : { etat: "erreur", message: r.erreur });
    });
    return () => {
      annule = true;
    };
  }, [appel, requete, rechargement]);

  useEffect(() => {
    let annule = false;
    appel<{ chantiers: ChantierLie[] }>("/chantiers").then((r) => {
      if (!annule && r.ok) setChantiers(r.donnees.chantiers);
    });
    return () => {
      annule = true;
    };
  }, [appel, rechargement]);

  // Tâche ouverte depuis l'adresse (lien direct, rechargement).
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("tache");
    if (id && /^[0-9a-f-]{36}$/.test(id)) setOuverte(id);
  }, []);

  const ouvrir = useCallback((id: string | null) => {
    setOuverte(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("tache", id);
    else url.searchParams.delete("tache");
    window.history.replaceState(null, "", url.toString());
  }, []);

  const recharger = useCallback(() => setRechargement((n) => n + 1), []);

  const visibles = useMemo(() => (liste.etat === "pret" ? trierTaches(filtrerParRecherche(liste.taches, filtres.recherche)) : []), [liste, filtres.recherche]);
  const actifs = filtresActifs(filtres);

  return (
    <section className="passe action taches">
      <header className="taches-entete">
        <div>
          <h2 className="taches-entete__titre">Tâches</h2>
          <p className="taches-entete__aide">Les actions à mener, entre vous et Novanta. Rattachez-les au chantier en cours si besoin.</p>
        </div>
        {!creation && !filtres.archivees && (
          <button type="button" className="btn-add" onClick={() => setCreation(true)}>
            Nouvelle tâche
          </button>
        )}
      </header>

      {annonce && (
        <p className="action-annonce" role="status">
          {annonce}
        </p>
      )}

      {creation && (
        <CreationTache
          appel={appel}
          chantiers={chantiers}
          annuler={() => setCreation(false)}
          apresCreation={(id) => {
            setCreation(false);
            setAnnonce("Tâche créée.");
            recharger();
            ouvrir(id);
          }}
        />
      )}

      <Filtres filtres={filtres} chantiers={chantiers} changer={setFiltres} actifs={actifs} />

      {liste.etat === "chargement" ? (
        <p className="passe-message">Chargement des tâches…</p>
      ) : liste.etat === "erreur" ? (
        <div className="taches-erreur" role="alert">
          <p className="login-erreur">{liste.message}</p>
          <button type="button" className="btn-secondaire" onClick={recharger}>
            Réessayer
          </button>
        </div>
      ) : visibles.length === 0 ? (
        <div className="action-vide">
          <h3 className="action-vide__titre">{actifs ? "Aucune tâche ne correspond" : filtres.archivees ? "Aucune tâche archivée" : "Aucune tâche pour l'instant"}</h3>
          <p className="action-vide__texte">
            {actifs
              ? "Modifiez ou effacez les filtres pour voir d'autres tâches."
              : "Créez la première : une relance, un document à transmettre, une vérification à faire. Chaque tâche a un statut, une échéance et un historique."}
          </p>
        </div>
      ) : (
        <>
          <TableTaches taches={visibles} aujourdhui={aujourdhui} ouvrir={ouvrir} ouverte={ouverte} />
          <p className="taches-compte">
            {visibles.length} tâche{visibles.length > 1 ? "s" : ""}
            {liste.tronquee && ` — seules les ${LIMITES.liste} premières sont affichées : affinez les filtres.`}
          </p>
        </>
      )}

      {ouverte && (
        <FicheTache
          key={ouverte}
          id={ouverte}
          appel={appel}
          chantiers={chantiers}
          aujourdhui={aujourdhui}
          fermer={() => {
            ouvrir(null);
            setAnnonce(null);
          }}
          apresModification={recharger}
        />
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------

function Filtres({ filtres, chantiers, changer, actifs }: { filtres: FiltresEcran; chantiers: ChantierLie[]; changer: (f: FiltresEcran) => void; actifs: boolean }) {
  const maj = <K extends keyof FiltresEcran>(cle: K, valeur: FiltresEcran[K]) => changer({ ...filtres, [cle]: valeur });
  return (
    <div className="taches-filtres" role="search" aria-label="Filtrer les tâches">
      <div className="action-champ taches-filtres__recherche">
        <label htmlFor="taches-recherche">Rechercher</label>
        <input id="taches-recherche" type="search" value={filtres.recherche} placeholder="Titre ou description" onChange={(e) => maj("recherche", e.target.value)} />
      </div>
      <div className="action-champ">
        <label htmlFor="taches-f-statut">Statut</label>
        <select id="taches-f-statut" value={filtres.statut} onChange={(e) => maj("statut", e.target.value as FiltresEcran["statut"])}>
          <option value="">Tous</option>
          {STATUTS_TACHE.map((s) => (
            <option key={s} value={s}>
              {LIBELLES_STATUT[s]}
            </option>
          ))}
        </select>
      </div>
      <div className="action-champ">
        <label htmlFor="taches-f-attribution">Attribuée à</label>
        <select id="taches-f-attribution" value={filtres.attribution} onChange={(e) => maj("attribution", e.target.value as FiltresEcran["attribution"])}>
          <option value="">Tous</option>
          {ATTRIBUTIONS.map((a) => (
            <option key={a} value={a}>
              {LIBELLES_ATTRIBUTION[a]}
            </option>
          ))}
          <option value="aucune">{LIBELLES_ATTRIBUTION.aucune}</option>
        </select>
      </div>
      <div className="action-champ">
        <label htmlFor="taches-f-priorite">Priorité</label>
        <select id="taches-f-priorite" value={filtres.priorite} onChange={(e) => maj("priorite", e.target.value as FiltresEcran["priorite"])}>
          <option value="">Toutes</option>
          {PRIORITES_TACHE.map((p) => (
            <option key={p} value={p}>
              {LIBELLES_PRIORITE[p]}
            </option>
          ))}
        </select>
      </div>
      <div className="action-champ">
        <label htmlFor="taches-f-echeance">Échéance</label>
        <select id="taches-f-echeance" value={filtres.echeance} onChange={(e) => maj("echeance", e.target.value as FiltreEcheance)}>
          <option value="">Toutes</option>
          <option value="retard">En retard</option>
          <option value="semaine">D'ici la fin de la semaine</option>
          <option value="mois">D'ici la fin du mois</option>
          <option value="sans">Sans échéance</option>
        </select>
      </div>
      <div className="action-champ">
        <label htmlFor="taches-f-chantier">Chantier</label>
        <select id="taches-f-chantier" value={filtres.chantier} onChange={(e) => maj("chantier", e.target.value)}>
          <option value="">Tous</option>
          <option value="aucun">Sans chantier</option>
          {chantiers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.titre}
              {c.statut === "completed" ? " (clôturé)" : ""}
            </option>
          ))}
        </select>
      </div>
      <div className="taches-filtres__fin">
        <label className="taches-case">
          <input type="checkbox" checked={filtres.archivees} onChange={(e) => maj("archivees", e.target.checked)} />
          Archivées
        </label>
        {actifs && (
          <button type="button" className="action-lien-secondaire" onClick={() => changer(FILTRES_ECRAN_VIDES)}>
            Effacer les filtres
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function TableTaches({ taches, aujourdhui, ouvrir, ouverte }: { taches: Tache[]; aujourdhui: string; ouvrir: (id: string) => void; ouverte: string | null }) {
  return (
    <div className="taches-table__defilement">
      <table className="taches-table">
        <thead>
          <tr>
            <th scope="col">Tâche</th>
            <th scope="col">Statut</th>
            <th scope="col">Priorité</th>
            <th scope="col">Attribuée à</th>
            <th scope="col">Échéance</th>
            <th scope="col">Chantier</th>
          </tr>
        </thead>
        <tbody>
          {taches.map((t) => {
            const retard = estEnRetard(t, aujourdhui);
            return (
              <tr key={t.id} className={t.id === ouverte ? "taches-table__ligne--ouverte" : undefined}>
                <td className="taches-table__titre">
                  <button type="button" className="taches-table__ouvrir" onClick={() => ouvrir(t.id)}>
                    {t.titre}
                  </button>
                </td>
                <td>
                  <span className={`taches-statut taches-statut--${t.statut}`}>{LIBELLES_STATUT[t.statut]}</span>
                </td>
                <td>{t.priorite === "high" ? <strong>{LIBELLES_PRIORITE.high}</strong> : LIBELLES_PRIORITE[t.priorite]}</td>
                <td>{LIBELLES_ATTRIBUTION[t.attribution ?? "aucune"]}</td>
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
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function CreationTache({
  appel,
  chantiers,
  annuler,
  apresCreation,
}: {
  appel: AppelTaches;
  chantiers: ChantierLie[];
  annuler: () => void;
  apresCreation: (id: string) => void;
}) {
  const [titre, setTitre] = useState("");
  const [attribution, setAttribution] = useState<Attribution | "">("");
  const [priorite, setPriorite] = useState<PrioriteTache>("normal");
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
      champTitre.current?.focus();
      return;
    }
    setEnvoi(true);
    setErreur(null);
    const r = await appel<{ id: string }>("", {
      methode: "POST",
      corps: {
        titre: titre.trim(),
        priorite,
        attribution: attribution || null,
        echeance: echeance || null,
        chantier: chantier || null,
      },
    });
    setEnvoi(false);
    if (r.ok) apresCreation(r.donnees.id);
    else setErreur(r.erreur);
  };

  return (
    <form className="taches-creation" onSubmit={soumettre} aria-label="Nouvelle tâche">
      <div className="action-champ taches-creation__titre">
        <label htmlFor="taches-nouveau-titre">Titre</label>
        <input
          id="taches-nouveau-titre"
          ref={champTitre}
          value={titre}
          maxLength={LIMITES.titre}
          placeholder="Ex. : transmettre les relevés bancaires de novembre"
          aria-invalid={erreur === "Le titre est obligatoire." || undefined}
          onChange={(e) => setTitre(e.target.value)}
        />
      </div>
      <div className="taches-creation__ligne">
        <div className="action-champ">
          <label htmlFor="taches-nouveau-attribution">Attribuée à</label>
          <select id="taches-nouveau-attribution" value={attribution} onChange={(e) => setAttribution(e.target.value as Attribution | "")}>
            <option value="">{LIBELLES_ATTRIBUTION.aucune}</option>
            {ATTRIBUTIONS.map((a) => (
              <option key={a} value={a}>
                {LIBELLES_ATTRIBUTION[a]}
              </option>
            ))}
          </select>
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
          {envoi ? "Création…" : "Créer la tâche"}
        </button>
        <button type="button" className="btn-secondaire" onClick={annuler} disabled={envoi}>
          Annuler
        </button>
      </div>
    </form>
  );
}
