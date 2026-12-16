"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  type Commentaire,
  type ElementChecklist,
  type FicheTache as Fiche,
  type PrioriteTache,
  type StatutTache,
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
  aujourdhui,
  fermer,
  apresModification,
}: {
  id: string;
  appel: AppelTaches;
  chantiers: ChantierLie[];
  aujourdhui: string;
  fermer: () => void;
  apresModification: () => void;
}) {
  const [etat, setEtat] = useState<Etat>({ etat: "chargement" });
  const [rechargement, setRechargement] = useState(0);
  const [modifiee, setModifiee] = useState(false);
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

  // Après une écriture : relire la fiche et la liste.
  const relire = useCallback(() => {
    setRechargement((n) => n + 1);
    apresModification();
  }, [apresModification]);

  const demanderFermeture = useCallback(() => {
    if (modifiee && !window.confirm("Fermer sans enregistrer vos modifications ?")) return;
    fermer();
  }, [modifiee, fermer]);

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
      <div className="fiche-tache" role="dialog" aria-modal="true" aria-labelledby="fiche-tache-titre" tabIndex={-1} ref={panneau}>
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
            <h2 id="fiche-tache-titre" className="fiche-tache__titre">
              Tâche indisponible
            </h2>
            <p className="login-erreur">{etat.message}</p>
          </div>
        ) : (
          <Contenu
            key={etat.fiche.modifieeLe}
            fiche={etat.fiche}
            appel={appel}
            chantiers={chantiers}
            aujourdhui={aujourdhui}
            relire={relire}
            signalerModification={setModifiee}
          />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function Contenu({
  fiche,
  appel,
  chantiers,
  aujourdhui,
  relire,
  signalerModification,
}: {
  fiche: Fiche;
  appel: AppelTaches;
  chantiers: ChantierLie[];
  aujourdhui: string;
  relire: () => void;
  signalerModification: (modifiee: boolean) => void;
}) {
  const initiales = useMemo(() => valeursDeTache(fiche), [fiche]);
  const [valeurs, setValeurs] = useState<ValeursFiche>(initiales);
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const archivee = fiche.archiveeLe !== null;
  const changements = differences(initiales, valeurs);
  const modifiee = Object.keys(changements).length > 0;

  useEffect(() => signalerModification(modifiee), [modifiee, signalerModification]);
  useEffect(() => () => signalerModification(false), [signalerModification]);

  const maj = <K extends keyof ValeursFiche>(cle: K, valeur: ValeursFiche[K]) => setValeurs((v) => ({ ...v, [cle]: valeur }));

  // Chantiers proposés : ceux en cours, plus le chantier actuel s'il est clôturé (conservé tel quel).
  const options = chantiers.filter((c) => c.statut === "active" || c.id === fiche.chantier?.id);
  if (fiche.chantier && !options.some((c) => c.id === fiche.chantier!.id)) options.push(fiche.chantier);

  const enregistrer = async (e: FormEvent) => {
    e.preventDefault();
    if (!valeurs.titre.trim()) return setErreur("Le titre est obligatoire.");
    if (valeurs.debut && valeurs.echeance && valeurs.debut > valeurs.echeance) return setErreur("Le début doit précéder l'échéance.");
    setEnvoi(true);
    setErreur(null);
    const r = await appel(`/${fiche.id}`, { methode: "PATCH", corps: changements });
    setEnvoi(false);
    if (r.ok) relire();
    else setErreur(r.erreur);
  };

  const archiver = async (archiver: boolean) => {
    setEnvoi(true);
    setErreur(null);
    const r = await appel(`/${fiche.id}/archiver`, { methode: "POST", corps: { archiver } });
    setEnvoi(false);
    if (r.ok) relire();
    else setErreur(r.erreur);
  };

  const retard = estEnRetard(fiche, aujourdhui);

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

      <form className="fiche-tache__formulaire" onSubmit={enregistrer}>
        <div className="action-champ">
          <label htmlFor="fiche-tache-titre">Titre</label>
          <input
            id="fiche-tache-titre"
            className="fiche-tache__titre-champ"
            value={valeurs.titre}
            maxLength={LIMITES.titre}
            disabled={archivee}
            onChange={(e) => maj("titre", e.target.value)}
          />
        </div>

        <div className="fiche-tache__grille">
          <div className="action-champ">
            <label htmlFor="fiche-tache-statut">Statut</label>
            <select id="fiche-tache-statut" value={valeurs.statut} disabled={archivee} onChange={(e) => maj("statut", e.target.value as StatutTache)}>
              {STATUTS_TACHE.map((s) => (
                <option key={s} value={s}>
                  {LIBELLES_STATUT[s]}
                </option>
              ))}
            </select>
          </div>
          <div className="action-champ">
            <label htmlFor="fiche-tache-priorite">Priorité</label>
            <select id="fiche-tache-priorite" value={valeurs.priorite} disabled={archivee} onChange={(e) => maj("priorite", e.target.value as PrioriteTache)}>
              {PRIORITES_TACHE.map((p) => (
                <option key={p} value={p}>
                  {LIBELLES_PRIORITE[p]}
                </option>
              ))}
            </select>
          </div>
          <div className="action-champ">
            <label htmlFor="fiche-tache-attribution">Attribuée à</label>
            <select
              id="fiche-tache-attribution"
              value={valeurs.attribution ?? ""}
              disabled={archivee}
              onChange={(e) => maj("attribution", (e.target.value || null) as Attribution | null)}
            >
              <option value="">{LIBELLES_ATTRIBUTION.aucune}</option>
              {ATTRIBUTIONS.map((a) => (
                <option key={a} value={a}>
                  {LIBELLES_ATTRIBUTION[a]}
                </option>
              ))}
            </select>
          </div>
          <div className="action-champ">
            <label htmlFor="fiche-tache-chantier">Chantier</label>
            <select id="fiche-tache-chantier" value={valeurs.chantier ?? ""} disabled={archivee} onChange={(e) => maj("chantier", e.target.value || null)}>
              <option value="">Aucun</option>
              {options.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.titre}
                  {c.statut === "completed" ? " (clôturé)" : ""}
                </option>
              ))}
            </select>
          </div>
          <div className="action-champ">
            <label htmlFor="fiche-tache-debut">Début</label>
            <input id="fiche-tache-debut" type="date" value={valeurs.debut ?? ""} disabled={archivee} onChange={(e) => maj("debut", e.target.value || null)} />
          </div>
          <div className="action-champ">
            <label htmlFor="fiche-tache-echeance">
              Échéance {retard && !modifiee && <span className="action-badge">En retard</span>}
            </label>
            <input id="fiche-tache-echeance" type="date" value={valeurs.echeance ?? ""} disabled={archivee} onChange={(e) => maj("echeance", e.target.value || null)} />
          </div>
        </div>

        <div className="action-champ">
          <label htmlFor="fiche-tache-description">Description</label>
          <textarea
            id="fiche-tache-description"
            rows={5}
            value={valeurs.description}
            maxLength={LIMITES.description}
            disabled={archivee}
            placeholder="Contexte, liens, ce qui est attendu…"
            onChange={(e) => maj("description", e.target.value)}
          />
        </div>

        {erreur && (
          <p className="login-erreur" role="alert">
            {erreur}
          </p>
        )}

        {!archivee && (
          <div className="fiche-tache__actions">
            <button type="submit" className="btn-add" disabled={!modifiee || envoi}>
              {envoi ? "Enregistrement…" : "Enregistrer"}
            </button>
            {modifiee && (
              <button type="button" className="btn-secondaire" onClick={() => setValeurs(initiales)} disabled={envoi}>
                Annuler les modifications
              </button>
            )}
          </div>
        )}
        <p className="fiche-tache__meta">
          Créée par {LIBELLES_ATTRIBUTION[fiche.creePar]} le {horodatageFr(fiche.creeLe)}
          {fiche.termineeLe && ` · terminée le ${horodatageFr(fiche.termineeLe)}`}
        </p>
      </form>

      <Checklist tacheId={fiche.id} elements={fiche.checklist} appel={appel} lectureSeule={archivee} relire={relire} />
      <Commentaires tacheId={fiche.id} commentaires={fiche.commentaires} appel={appel} lectureSeule={archivee} relire={relire} />

      <section className="fiche-tache__section" aria-labelledby="fiche-tache-historique">
        <h3 id="fiche-tache-historique" className="fiche-tache__section-titre">
          Historique
        </h3>
        <ol className="fiche-tache__historique">
          {[...fiche.historique].reverse().map((e) => (
            <li key={e.id}>
              <span className="fiche-tache__historique-texte">{libelleEvenement(e)}</span>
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
          <span>Elle disparaît de la liste mais reste consultable dans « Archivées », avec son historique.</span>
        </div>
      )}
    </div>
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
                <strong>{LIBELLES_ATTRIBUTION[c.auteur]}</strong> · {horodatageFr(c.creeLe)}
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

