"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SelecteurResponsable } from "@/components/TachesPersonnes";
import DocumentsTache from "@/components/DocumentsTache";
import {
  LIBELLES_COMPTE,
  LIBELLES_PRIORITE,
  LIBELLES_STATUT,
  LIMITES,
  PRIORITES_TACHE,
  STATUTS_TACHE,
  type ChantierLie,
  type Commentaire,
  type ElementChecklist,
  type FicheTache as Fiche,
  type Personne,
  type PrioriteTache,
  type StatutTache,
  type Tache,
  type TacheLiee,
} from "@/lib/taches";
import {
  differences,
  estEnRetard,
  horodatageFr,
  libelleEvenement,
  LIBELLES_ACTEUR,
  valeursDeTache,
  type AppelTaches,
  type ValeursFiche,
} from "@/lib/tachesAffichage";

type Etat = { etat: "chargement" } | { etat: "erreur"; message: string } | { etat: "pret"; fiche: Fiche };

/**
 * Fiche d'une tâche, en panneau latéral : champs, checklist, commentaires, historique, archivage.
 * Chaque écriture passe par /api/taches puis relit la fiche (l'historique est écrit par la base).
 * Une tâche archivée se lit sans se modifier : seul « Désarchiver » reste possible.
 */
export default function FicheTache({
  id,
  appel,
  chantiers,
  personnes,
  chargerPersonnes,
  aujourdhui,
  ouvrir,
  fermer,
  apresModification,
}: {
  id: string;
  appel: AppelTaches;
  chantiers: ChantierLie[];
  personnes: Personne[];
  chargerPersonnes: () => Promise<void>;
  aujourdhui: string;
  ouvrir: (id: string) => void;
  fermer: () => void;
  apresModification: () => void;
}) {
  const [etat, setEtat] = useState<Etat>({ etat: "chargement" });
  const [rechargement, setRechargement] = useState(0);
  const [enAttente, setEnAttente] = useState(false);
  const panneau = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let annule = false;
    appel<{ tache: Fiche }>(`/${id}`).then((r) => {
      if (annule) return;
      setEtat(r.ok ? { etat: "pret", fiche: r.donnees.tache } : { etat: "erreur", message: r.erreur });
    });
    return () => {
      annule = true;
    };
  }, [appel, id, rechargement]);

  // Après une écriture : relire la fiche et l'état commun des vues.
  const relire = useCallback(() => {
    setRechargement((n) => n + 1);
    apresModification();
  }, [apresModification]);

  const demanderFermeture = useCallback(() => {
    if (enAttente && !window.confirm("Le titre ou la description n'est pas enregistré. Fermer quand même ?")) return;
    fermer();
  }, [enAttente, fermer]);

  useEffect(() => {
    const surTouche = (e: KeyboardEvent) => {
      if (e.key === "Escape") demanderFermeture();
    };
    document.addEventListener("keydown", surTouche);
    return () => document.removeEventListener("keydown", surTouche);
  }, [demanderFermeture]);

  useEffect(() => {
    panneau.current?.focus();
  }, []);

  return (
    <div className="fiche-tache__fond" onMouseDown={(e) => e.target === e.currentTarget && demanderFermeture()}>
      <div className="fiche-tache" role="dialog" aria-modal="true" aria-label="Fiche de la tâche" tabIndex={-1} ref={panneau}>
        <div className="fiche-tache__barre">
          <p className="fiche-tache__surtitre">Tâche</p>
          <button type="button" className="fiche-tache__fermer" onClick={demanderFermeture} aria-label="Fermer la fiche">
            ×
          </button>
        </div>
        {etat.etat === "chargement" ? (
          <p className="passe-message">Chargement de la tâche…</p>
        ) : etat.etat === "erreur" ? (
          <div className="taches-erreur" role="alert">
            <h2 className="fiche-tache__titre">Tâche indisponible</h2>
            <p className="login-erreur">{etat.message}</p>
          </div>
        ) : (
          <Contenu
            key={etat.fiche.id}
            fiche={etat.fiche}
            appel={appel}
            chantiers={chantiers}
            personnes={personnes}
            chargerPersonnes={chargerPersonnes}
            aujourdhui={aujourdhui}
            ouvrir={ouvrir}
            relire={relire}
            signalerAttente={setEnAttente}
          />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

/**
 * Contenu de la fiche. Chaque champ s'enregistre seul : listes et dates dès qu'elles changent, titre
 * et description quand on quitte le champ (ou Entrée pour le titre). Pas de bouton « Enregistrer ».
 */
function Contenu({
  fiche,
  appel,
  chantiers,
  personnes,
  chargerPersonnes,
  aujourdhui,
  ouvrir,
  relire,
  signalerAttente,
}: {
  fiche: Fiche;
  appel: AppelTaches;
  chantiers: ChantierLie[];
  personnes: Personne[];
  chargerPersonnes: () => Promise<void>;
  aujourdhui: string;
  ouvrir: (id: string) => void;
  relire: () => void;
  signalerAttente: (enAttente: boolean) => void;
}) {
  const enregistrees = useMemo(() => valeursDeTache(fiche), [fiche]);
  const [valeurs, setValeurs] = useState<ValeursFiche>(enregistrees);
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const archivee = fiche.archiveeLe !== null;
  const parPersonne = useMemo(() => new Map(personnes.map((p) => [p.id, p])), [personnes]);

  // Après relecture : les valeurs enregistrées remplacent l'affichage, sauf un texte en cours de saisie.
  const derniere = useRef(enregistrees);
  useEffect(() => {
    const avant = derniere.current;
    derniere.current = enregistrees;
    setValeurs((v) => ({
      ...enregistrees,
      titre: v.titre !== avant.titre ? v.titre : enregistrees.titre,
      description: v.description !== avant.description ? v.description : enregistrees.description,
    }));
  }, [enregistrees]);

  const textesEnAttente = valeurs.titre.trim() !== enregistrees.titre || valeurs.description !== enregistrees.description;
  useEffect(() => signalerAttente(textesEnAttente), [textesEnAttente, signalerAttente]);
  useEffect(() => () => signalerAttente(false), [signalerAttente]);

  const sauver = async (champs: Partial<ValeursFiche>) => {
    const modifs = differences(enregistrees, { ...enregistrees, ...champs });
    if (Object.keys(modifs).length === 0) return;
    if ("titre" in modifs && !String(modifs.titre).trim()) {
      setValeurs((v) => ({ ...v, titre: enregistrees.titre }));
      return setErreur("Le titre est obligatoire.");
    }
    const debut = "debut" in modifs ? modifs.debut : enregistrees.debut;
    const echeance = "echeance" in modifs ? modifs.echeance : enregistrees.echeance;
    if (debut && echeance && debut > echeance) {
      setValeurs((v) => ({ ...v, debut: enregistrees.debut, echeance: enregistrees.echeance }));
      return setErreur("Le début doit précéder l'échéance.");
    }
    setValeurs((v) => ({ ...v, ...champs }));
    setEnvoi(true);
    setErreur(null);
    const r = await appel(`/${fiche.id}`, { methode: "PATCH", corps: modifs });
    setEnvoi(false);
    if (!r.ok) {
      setErreur(r.erreur);
      setValeurs((v) => ({ ...v, ...Object.fromEntries(Object.keys(modifs).map((k) => [k, enregistrees[k as keyof ValeursFiche]])) }));
      return;
    }
    relire();
  };

  // Chantiers proposés : ceux en cours, plus le chantier actuel s'il est clôturé (conservé tel quel).
  const options = chantiers.filter((c) => c.statut === "active" || c.id === fiche.chantier?.id);
  if (fiche.chantier && !options.some((c) => c.id === fiche.chantier!.id)) options.push(fiche.chantier);

  const archiver = async (archiver: boolean) => {
    setEnvoi(true);
    setErreur(null);
    const r = await appel(`/${fiche.id}/archiver`, { methode: "POST", corps: { archiver } });
    setEnvoi(false);
    if (r.ok) relire();
    else setErreur(r.erreur);
  };

  const retard = estEnRetard(fiche, aujourdhui);
  const attend = fiche.statut === "done" ? [] : fiche.dependDe.filter((t) => t.statut !== "done" && !t.archivee);

  return (
    <div className="fiche-tache__contenu">
      {archivee && (
        <div className="fiche-tache__archivee" role="status">
          <p>Tâche archivée le {horodatageFr(fiche.archiveeLe!)}. Désarchivez-la pour la modifier.</p>
          <button type="button" className="btn-secondaire" onClick={() => archiver(false)} disabled={envoi}>
            Désarchiver
          </button>
        </div>
      )}
      {attend.length > 0 && (
        <p className="fiche-tache__bloquee" role="status">
          Bloquée : attend {attend.map((t) => `« ${t.titre} »`).join(", ")}.
        </p>
      )}

      <div className="fiche-tache__formulaire">
        <textarea
          aria-label="Titre"
          className="fiche-tache__titre-champ"
          rows={1}
          value={valeurs.titre}
          maxLength={LIMITES.titre}
          disabled={archivee}
          onChange={(e) => setValeurs((v) => ({ ...v, titre: e.target.value.replace(/\n/g, " ") }))}
          onBlur={() => sauver({ titre: valeurs.titre })}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              (e.target as HTMLTextAreaElement).blur();
            }
          }}
        />

        <dl className="fiche-tache__proprietes">
          <dt>
            <label htmlFor="fiche-tache-statut">Statut</label>
          </dt>
          <dd>
            <select id="fiche-tache-statut" value={valeurs.statut} disabled={archivee} onChange={(e) => sauver({ statut: e.target.value as StatutTache })}>
              {STATUTS_TACHE.map((s) => (
                <option key={s} value={s}>
                  {LIBELLES_STATUT[s]}
                </option>
              ))}
            </select>
          </dd>
          <dt>
            <label htmlFor="fiche-tache-responsable">Responsable</label>
          </dt>
          <dd>
            <SelecteurResponsable
              id="fiche-tache-responsable"
              valeur={valeurs.responsable}
              personnes={personnes}
              appel={appel}
              desactive={archivee}
              changer={(p) => sauver({ responsable: p })}
              apresChangementPersonnes={chargerPersonnes}
            />
          </dd>
          <dt>
            <label htmlFor="fiche-tache-priorite">Priorité</label>
          </dt>
          <dd>
            <select id="fiche-tache-priorite" value={valeurs.priorite} disabled={archivee} onChange={(e) => sauver({ priorite: e.target.value as PrioriteTache })}>
              {PRIORITES_TACHE.map((p) => (
                <option key={p} value={p}>
                  {LIBELLES_PRIORITE[p]}
                </option>
              ))}
            </select>
          </dd>
          <dt>
            <label htmlFor="fiche-tache-debut">Début</label>
          </dt>
          <dd>
            <input id="fiche-tache-debut" type="date" value={valeurs.debut ?? ""} disabled={archivee} onChange={(e) => sauver({ debut: e.target.value || null })} />
          </dd>
          <dt>
            <label htmlFor="fiche-tache-echeance">Échéance</label>
          </dt>
          <dd>
            <input id="fiche-tache-echeance" type="date" value={valeurs.echeance ?? ""} disabled={archivee} onChange={(e) => sauver({ echeance: e.target.value || null })} />
            {retard && <span className="action-badge">En retard</span>}
          </dd>
          <dt>
            <label htmlFor="fiche-tache-chantier">Chantier</label>
          </dt>
          <dd>
            <select id="fiche-tache-chantier" value={valeurs.chantier ?? ""} disabled={archivee} onChange={(e) => sauver({ chantier: e.target.value || null })}>
              <option value="">Aucun</option>
              {options.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.titre}
                  {c.statut === "completed" ? " (clôturé)" : ""}
                </option>
              ))}
            </select>
          </dd>
        </dl>

        <textarea
          aria-label="Description"
          className="fiche-tache__description"
          rows={4}
          value={valeurs.description}
          maxLength={LIMITES.description}
          disabled={archivee}
          placeholder="Description"
          onChange={(e) => setValeurs((v) => ({ ...v, description: e.target.value }))}
          onBlur={() => sauver({ description: valeurs.description })}
        />

        {erreur && (
          <p className="login-erreur" role="alert">
            {erreur}
          </p>
        )}
        <p className="fiche-tache__meta">
          {envoi ? "Enregistrement…" : `Créée par ${LIBELLES_COMPTE[fiche.creePar]} le ${horodatageFr(fiche.creeLe)}`}
          {!envoi && fiche.termineeLe && ` · terminée le ${horodatageFr(fiche.termineeLe)}`}
        </p>
      </div>

      <Dependances fiche={fiche} appel={appel} lectureSeule={archivee} relire={relire} ouvrir={ouvrir} />
      <Checklist tacheId={fiche.id} elements={fiche.checklist} appel={appel} lectureSeule={archivee} relire={relire} />
      <DocumentsTache tacheId={fiche.id} appel={appel} lectureSeule={archivee} relire={relire} />
      <Commentaires tacheId={fiche.id} commentaires={fiche.commentaires} appel={appel} lectureSeule={archivee} relire={relire} />

      <section className="fiche-tache__section" aria-labelledby="fiche-tache-historique">
        <h3 id="fiche-tache-historique" className="fiche-tache__section-titre">
          Historique
        </h3>
        <ol className="fiche-tache__historique">
          {[...fiche.historique].reverse().map((e) => (
            <li key={e.id}>
              <span className="fiche-tache__historique-texte">{libelleEvenement(e, parPersonne)}</span>
              <span className="fiche-tache__historique-meta">
                {LIBELLES_ACTEUR[e.acteur]} · {horodatageFr(e.le)}
              </span>
            </li>
          ))}
        </ol>
      </section>

      {!archivee && (
        <div className="fiche-tache__zone-archivage">
          <button type="button" className="action-lien-secondaire" onClick={() => archiver(true)} disabled={envoi}>
            Archiver la tâche
          </button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

/**
 * Dépendances fin-début : « Dépend de » (prédécesseurs, modifiables) et « Bloque » (successeurs,
 * en lecture). Le serveur refuse les cycles et les tâches d'une autre société.
 */
function Dependances({
  fiche,
  appel,
  lectureSeule,
  relire,
  ouvrir,
}: {
  fiche: Fiche;
  appel: AppelTaches;
  lectureSeule: boolean;
  relire: () => void;
  ouvrir: (id: string) => void;
}) {
  const [candidates, setCandidates] = useState<Tache[] | null>(null);
  const [choix, setChoix] = useState("");
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);

  useEffect(() => {
    if (lectureSeule) return;
    let actif = true;
    appel<{ taches: Tache[] }>("").then((r) => {
      if (!actif) return;
      if (r.ok) setCandidates(r.donnees.taches);
      else setErreur(r.erreur);
    });
    return () => {
      actif = false;
    };
  }, [appel, fiche.id, lectureSeule]);

  // Les tâches qui dépendent déjà directement de celle-ci formeraient un cycle : non proposées.
  const exclues = new Set([fiche.id, ...fiche.dependDe.map((t) => t.id), ...fiche.bloque.map((t) => t.id)]);
  const proposees = (candidates ?? []).filter((t) => !exclues.has(t.id)).sort((a, b) => a.titre.localeCompare(b.titre, "fr"));

  const executer = async (chemin: string, methode: "POST" | "DELETE", corps?: unknown) => {
    setEnvoi(true);
    setErreur(null);
    const r = await appel(chemin, { methode, corps });
    setEnvoi(false);
    if (!r.ok) return setErreur(r.erreur);
    setChoix("");
    relire();
  };

  const ligne = (t: TacheLiee, retirer?: () => void) => (
    <li key={t.id}>
      <span className={`taches-statut taches-statut--${t.statut}`} aria-label={LIBELLES_STATUT[t.statut]} />
      <button type="button" className="taches-table__ouvrir" onClick={() => ouvrir(t.id)}>
        {t.titre}
      </button>
      {t.archivee && <span className="taches-vide"> (archivée)</span>}
      {retirer && !lectureSeule && (
        <button type="button" className="action-lien-secondaire" onClick={retirer} disabled={envoi}>
          Retirer
        </button>
      )}
    </li>
  );

  return (
    <section className="fiche-tache__section" aria-labelledby="fiche-tache-dependances">
      <h3 id="fiche-tache-dependances" className="fiche-tache__section-titre">
        Dépendances
      </h3>
      <p className="fiche-tache__sous-titre">Dépend de</p>
      {fiche.dependDe.length > 0 ? (
        <ul className="fiche-tache__liens">{fiche.dependDe.map((t) => ligne(t, () => executer(`/${fiche.id}/dependances/${t.id}`, "DELETE")))}</ul>
      ) : (
        <p className="taches-vide fiche-tache__aucun">Aucune tâche.</p>
      )}
      {!lectureSeule && (
        <div className="fiche-tache__ajout">
          <select
            aria-label="Ajouter une tâche dont celle-ci dépend"
            value={choix}
            onChange={(e) => {
              setChoix(e.target.value);
              setErreur(null);
            }}
          >
            <option value="">{candidates ? "Choisir une tâche…" : "Chargement…"}</option>
            {proposees.map((t) => (
              <option key={t.id} value={t.id}>
                {t.titre}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn-secondaire"
            disabled={!choix || envoi}
            onClick={() => executer(`/${fiche.id}/dependances`, "POST", { predecesseur: choix })}
          >
            Ajouter
          </button>
        </div>
      )}
      {fiche.bloque.length > 0 && (
        <>
          <p className="fiche-tache__sous-titre">Bloque</p>
          <ul className="fiche-tache__liens">{fiche.bloque.map((t) => ligne(t))}</ul>
        </>
      )}
      {erreur && (
        <p className="login-erreur" role="alert">
          {erreur}
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------

function Checklist({
  tacheId,
  elements,
  appel,
  lectureSeule,
  relire,
}: {
  tacheId: string;
  elements: ElementChecklist[];
  appel: AppelTaches;
  lectureSeule: boolean;
  relire: () => void;
}) {
  const [nouveau, setNouveau] = useState("");
  const [enEdition, setEnEdition] = useState<{ id: string; libelle: string } | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const faits = elements.filter((e) => e.fait).length;

  const executer = async (chemin: string, methode: "POST" | "PATCH" | "DELETE", corps?: unknown) => {
    setEnvoi(true);
    setErreur(null);
    const r = await appel(chemin, { methode, corps });
    setEnvoi(false);
    if (!r.ok) {
      setErreur(r.erreur);
      return false;
    }
    relire();
    return true;
  };

  const ajouter = async (e: FormEvent) => {
    e.preventDefault();
    if (!nouveau.trim()) return;
    if (await executer(`/${tacheId}/checklist`, "POST", { libelle: nouveau.trim() })) setNouveau("");
  };

  const renommer = async (e: FormEvent) => {
    e.preventDefault();
    if (!enEdition || !enEdition.libelle.trim()) return;
    if (await executer(`/checklist/${enEdition.id}`, "PATCH", { libelle: enEdition.libelle.trim() })) setEnEdition(null);
  };

  return (
    <section className="fiche-tache__section" aria-labelledby="fiche-tache-checklist">
      <h3 id="fiche-tache-checklist" className="fiche-tache__section-titre">
        Checklist{elements.length > 0 && <span className="fiche-tache__compteur">{faits}/{elements.length}</span>}
      </h3>
      {elements.length > 0 && (
        <ul className="fiche-tache__checklist">
          {elements.map((el) =>
            enEdition?.id === el.id ? (
              <li key={el.id}>
                <form className="fiche-tache__ligne-edition" onSubmit={renommer}>
                  <input
                    aria-label="Libellé de l'élément"
                    value={enEdition.libelle}
                    maxLength={LIMITES.libelle}
                    autoFocus
                    onChange={(e) => setEnEdition({ id: el.id, libelle: e.target.value })}
                  />
                  <button type="submit" className="btn-secondaire" disabled={envoi}>
                    OK
                  </button>
                  <button type="button" className="action-lien-secondaire" onClick={() => setEnEdition(null)}>
                    Annuler
                  </button>
                </form>
              </li>
            ) : (
              <li key={el.id} className={el.fait ? "fiche-tache__element--fait" : undefined}>
                <label className="taches-case">
                  <input
                    type="checkbox"
                    checked={el.fait}
                    disabled={lectureSeule || envoi}
                    onChange={(e) => executer(`/checklist/${el.id}`, "PATCH", { fait: e.target.checked })}
                  />
                  <span>{el.libelle}</span>
                </label>
                {!lectureSeule && (
                  <span className="fiche-tache__ligne-actions">
                    <button type="button" className="action-lien-secondaire" onClick={() => setEnEdition({ id: el.id, libelle: el.libelle })} disabled={envoi}>
                      Modifier
                    </button>
                    <button type="button" className="action-lien-secondaire" onClick={() => executer(`/checklist/${el.id}`, "DELETE")} disabled={envoi}>
                      Supprimer
                    </button>
                  </span>
                )}
              </li>
            )
          )}
        </ul>
      )}
      {!lectureSeule && (
        <form className="fiche-tache__ajout" onSubmit={ajouter}>
          <input aria-label="Nouvel élément de checklist" value={nouveau} maxLength={LIMITES.libelle} placeholder="Ajouter un élément" onChange={(e) => setNouveau(e.target.value)} />
          <button type="submit" className="btn-secondaire" disabled={!nouveau.trim() || envoi}>
            Ajouter
          </button>
        </form>
      )}
      {erreur && (
        <p className="login-erreur" role="alert">
          {erreur}
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------

function Commentaires({
  tacheId,
  commentaires,
  appel,
  lectureSeule,
  relire,
}: {
  tacheId: string;
  commentaires: Commentaire[];
  appel: AppelTaches;
  lectureSeule: boolean;
  relire: () => void;
}) {
  const [nouveau, setNouveau] = useState("");
  const [enEdition, setEnEdition] = useState<{ id: string; texte: string } | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);

  const executer = async (chemin: string, methode: "POST" | "PATCH" | "DELETE", corps?: unknown) => {
    setEnvoi(true);
    setErreur(null);
    const r = await appel(chemin, { methode, corps });
    setEnvoi(false);
    if (!r.ok) {
      setErreur(r.erreur);
      return false;
    }
    relire();
    return true;
  };

  const publier = async (e: FormEvent) => {
    e.preventDefault();
    if (!nouveau.trim()) return;
    if (await executer(`/${tacheId}/commentaires`, "POST", { texte: nouveau.trim() })) setNouveau("");
  };

  const modifier = async (e: FormEvent) => {
    e.preventDefault();
    if (!enEdition || !enEdition.texte.trim()) return;
    if (await executer(`/commentaires/${enEdition.id}`, "PATCH", { texte: enEdition.texte.trim() })) setEnEdition(null);
  };

  const supprimer = (id: string) => {
    if (window.confirm("Supprimer ce commentaire ?")) executer(`/commentaires/${id}`, "DELETE");
  };

  return (
    <section className="fiche-tache__section" aria-labelledby="fiche-tache-commentaires">
      <h3 id="fiche-tache-commentaires" className="fiche-tache__section-titre">
        Commentaires{commentaires.length > 0 && <span className="fiche-tache__compteur">{commentaires.length}</span>}
      </h3>
      {commentaires.length > 0 && (
        <ul className="fiche-tache__commentaires">
          {commentaires.map((c) => (
            <li key={c.id} className="fiche-tache__commentaire">
              <p className="fiche-tache__commentaire-meta">
                <strong>{LIBELLES_COMPTE[c.auteur]}</strong> · {horodatageFr(c.creeLe)}
                {c.modifieLe && " · modifié"}
              </p>
              {enEdition?.id === c.id ? (
                <form className="fiche-tache__edition-commentaire" onSubmit={modifier}>
                  <textarea
                    aria-label="Modifier le commentaire"
                    rows={3}
                    value={enEdition.texte}
                    maxLength={LIMITES.commentaire}
                    autoFocus
                    onChange={(e) => setEnEdition({ id: c.id, texte: e.target.value })}
                  />
                  <div className="fiche-tache__ligne-actions">
                    <button type="submit" className="btn-secondaire" disabled={envoi || !enEdition.texte.trim()}>
                      Enregistrer
                    </button>
                    <button type="button" className="action-lien-secondaire" onClick={() => setEnEdition(null)}>
                      Annuler
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <p className="fiche-tache__commentaire-texte">{c.texte}</p>
                  {c.estAuteur && !lectureSeule && (
                    <span className="fiche-tache__ligne-actions">
                      <button type="button" className="action-lien-secondaire" onClick={() => setEnEdition({ id: c.id, texte: c.texte })} disabled={envoi}>
                        Modifier
                      </button>
                      <button type="button" className="action-lien-secondaire" onClick={() => supprimer(c.id)} disabled={envoi}>
                        Supprimer
                      </button>
                    </span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {!lectureSeule && (
        <form className="fiche-tache__nouveau-commentaire" onSubmit={publier}>
          <textarea
            aria-label="Nouveau commentaire"
            rows={3}
            value={nouveau}
            maxLength={LIMITES.commentaire}
            placeholder="Écrire un commentaire"
            onChange={(e) => setNouveau(e.target.value)}
          />
          <div>
            <button type="submit" className="btn-secondaire" disabled={!nouveau.trim() || envoi}>
              Publier
            </button>
          </div>
        </form>
      )}
      {erreur && (
        <p className="login-erreur" role="alert">
          {erreur}
        </p>
      )}
    </section>
  );
}

