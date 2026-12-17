"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ACCEPT_FICHIERS, apercuPossible, LIMITES_DOCUMENTS, trierDocuments, type Bibliotheque, type DocumentBibliotheque } from "@/lib/documents";
import { creerAppelDocuments, importerFichier, telecharger } from "@/lib/documentsClient";
import type { AppelTaches } from "@/lib/tachesAffichage";
import { ApercuDocument, detailDocument, FormatDocument, OptionsDossiers } from "@/components/DocumentsCommun";

/**
 * Documents d'une tâche, dans sa fiche : consultation, téléchargement, retrait (le document reste
 * dans la bibliothèque), association d'un document existant ou import d'un nouveau fichier — rangé
 * dans la bibliothèque puis associé. Un fichier n'est stocké qu'une fois, quel que soit le nombre de
 * tâches auxquelles il est associé.
 */
export default function DocumentsTache({
  tacheId,
  appel,
  lectureSeule,
  relire,
}: {
  tacheId: string;
  appel: AppelTaches;
  lectureSeule: boolean;
  relire: () => void;
}) {
  const appelDocuments = useMemo(() => creerAppelDocuments(), []);
  const [documents, setDocuments] = useState<DocumentBibliotheque[] | null>(null);
  const [version, setVersion] = useState(0);
  const [erreur, setErreur] = useState<string | null>(null);
  const [choix, setChoix] = useState(false);
  const [apercu, setApercu] = useState<DocumentBibliotheque | null>(null);
  const [envoi, setEnvoi] = useState(false);

  useEffect(() => {
    let annule = false;
    appel<{ documents: DocumentBibliotheque[] }>(`/${tacheId}/documents`).then((r) => {
      if (annule) return;
      if (r.ok) setDocuments(r.donnees.documents);
      else setErreur(r.erreur);
    });
    return () => {
      annule = true;
    };
  }, [appel, tacheId, version]);

  const apresChangement = () => {
    setVersion((v) => v + 1);
    relire();
  };

  const retirer = async (d: DocumentBibliotheque) => {
    setEnvoi(true);
    setErreur(null);
    const r = await appel(`/${tacheId}/documents/${d.id}`, { methode: "DELETE" });
    setEnvoi(false);
    if (!r.ok) setErreur(r.erreur);
    else apresChangement();
  };

  const ouvrir = async (d: DocumentBibliotheque) => {
    if (apercuPossible(d.extension)) setApercu(d);
    else setErreur(await telecharger(appelDocuments, d.id));
  };

  return (
    <section className="fiche-tache__section" aria-labelledby="fiche-tache-documents">
      <h3 id="fiche-tache-documents" className="fiche-tache__section-titre">
        Documents{documents && documents.length > 0 && <span className="fiche-tache__compteur">{documents.length}</span>}
      </h3>
      {documents && documents.length > 0 && (
        <ul className="documents-tache">
          {documents.map((d) => (
            <li key={d.id}>
              <button type="button" className="documents-tache__nom" onClick={() => ouvrir(d)} title={d.nom}>
                <FormatDocument extension={d.extension} />
                <span>{d.nom}</span>
              </button>
              <span className="fiche-tache__ligne-actions">
                <button type="button" className="action-lien-secondaire" onClick={async () => setErreur(await telecharger(appelDocuments, d.id))}>
                  Télécharger
                </button>
                {!lectureSeule && (
                  <button type="button" className="action-lien-secondaire" onClick={() => retirer(d)} disabled={envoi}>
                    Retirer
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!lectureSeule && (
        <div className="fiche-tache__ajout">
          <button type="button" className="btn-secondaire" onClick={() => setChoix(true)}>
            Ajouter un document
          </button>
        </div>
      )}
      {erreur && (
        <p className="login-erreur" role="alert">
          {erreur}
        </p>
      )}
      {apercu && <ApercuDocument document={apercu} appel={appelDocuments} fermer={() => setApercu(null)} />}
      {choix && (
        <ChoixDocument
          tacheId={tacheId}
          appel={appel}
          appelDocuments={appelDocuments}
          dejaLies={new Set((documents ?? []).map((d) => d.id))}
          apresAssociation={apresChangement}
          fermer={() => setChoix(false)}
        />
      )}
    </section>
  );
}

function ChoixDocument({
  tacheId,
  appel,
  appelDocuments,
  dejaLies,
  apresAssociation,
  fermer,
}: {
  tacheId: string;
  appel: AppelTaches;
  appelDocuments: AppelTaches;
  dejaLies: Set<string>;
  apresAssociation: () => void;
  fermer: () => void;
}) {
  const [bibliotheque, setBibliotheque] = useState<Bibliotheque | null>(null);
  const [dossier, setDossier] = useState("");
  const [saisie, setSaisie] = useState("");
  const [recherche, setRecherche] = useState("");
  const [liste, setListe] = useState<DocumentBibliotheque[] | null>(null);
  const [lies, setLies] = useState(dejaLies);
  const [envoi, setEnvoi] = useState<string | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const champFichiers = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const echap = (e: KeyboardEvent) => e.key === "Escape" && fermer();
    document.addEventListener("keydown", echap);
    return () => document.removeEventListener("keydown", echap);
  }, [fermer]);

  useEffect(() => {
    appelDocuments<Bibliotheque>("/bibliotheque").then((r) => (r.ok ? setBibliotheque(r.donnees) : setErreur(r.erreur)));
  }, [appelDocuments]);

  useEffect(() => {
    const minuteur = window.setTimeout(() => setRecherche(saisie.trim()), 250);
    return () => window.clearTimeout(minuteur);
  }, [saisie]);

  useEffect(() => {
    let annule = false;
    setListe(null);
    const chemin = recherche ? `?q=${encodeURIComponent(recherche)}` : `?dossier=${dossier || "racine"}`;
    appelDocuments<{ documents: DocumentBibliotheque[] }>(chemin).then((r) => {
      if (annule) return;
      if (r.ok) setListe(trierDocuments(r.donnees.documents, "nom", "asc"));
      else setErreur(r.erreur);
    });
    return () => {
      annule = true;
    };
  }, [appelDocuments, dossier, recherche]);

  const associer = async (id: string) => {
    const r = await appel(`/${tacheId}/documents`, { methode: "POST", corps: { document: id } });
    if (!r.ok) {
      setErreur(r.erreur);
      return false;
    }
    setLies((s) => new Set(s).add(id));
    apresAssociation();
    return true;
  };

  const importer = async (fichiers: File[]) => {
    setErreur(null);
    const erreurs: string[] = [];
    for (const f of fichiers) {
      setEnvoi(`Envoi de ${f.name}…`);
      const r = await importerFichier(appelDocuments, f, dossier || null);
      if (!r.ok) erreurs.push(`${r.nom} : ${r.erreur}`);
      else if (!(await associer(r.document.id))) erreurs.push(`${f.name} : importé, mais non associé.`);
    }
    setEnvoi(null);
    if (erreurs.length) setErreur(erreurs.join(" "));
    else fermer();
  };

  return (
    <div className="taches-modale__fond" onMouseDown={(e) => e.target === e.currentTarget && fermer()}>
      <div className="taches-modale documents-choix" role="dialog" aria-modal="true" aria-labelledby="documents-choix-titre">
        <div className="taches-modale__entete">
          <h2 id="documents-choix-titre">Ajouter un document</h2>
          <button type="button" className="action-lien-secondaire" onClick={fermer}>
            Fermer
          </button>
        </div>
        <div className="documents-choix__filtres">
          <input
            type="search"
            className="documents-champ"
            aria-label="Rechercher dans la bibliothèque"
            placeholder="Rechercher"
            value={saisie}
            maxLength={LIMITES_DOCUMENTS.longueurRecherche}
            autoFocus
            onChange={(e) => setSaisie(e.target.value)}
          />
          <select className="documents-champ" aria-label="Dossier" value={dossier} onChange={(e) => setDossier(e.target.value)} disabled={recherche.length > 0}>
            <OptionsDossiers dossiers={bibliotheque?.dossiers ?? []} />
          </select>
        </div>
        {!liste ? (
          <p className="taches-vide">Chargement…</p>
        ) : liste.length === 0 ? (
          <p className="taches-vide">{recherche ? "Aucun document ne correspond." : "Aucun document dans ce dossier."}</p>
        ) : (
          <ul className="documents-choix__liste">
            {liste.map((d) => (
              <li key={d.id}>
                <span className="documents-choix__nom">
                  <FormatDocument extension={d.extension} />
                  <span>
                    {d.nom}
                    <span className="documents-choix__detail">{detailDocument(d)}</span>
                  </span>
                </span>
                {lies.has(d.id) ? (
                  <span className="documents-choix__detail">Associé</span>
                ) : (
                  <button type="button" className="btn-secondaire" onClick={() => associer(d.id)} disabled={envoi !== null}>
                    Associer
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="documents-dialogue__actions documents-choix__import">
          {envoi && <span className="taches-modale__aide">{envoi}</span>}
          <button type="button" className="btn-add" onClick={() => champFichiers.current?.click()} disabled={envoi !== null || bibliotheque?.ecriture === false}>
            Importer un fichier
          </button>
          <input
            ref={champFichiers}
            type="file"
            multiple
            accept={ACCEPT_FICHIERS}
            hidden
            onChange={(e) => {
              importer(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
        </div>
        {erreur && (
          <p className="login-erreur" role="alert">
            {erreur}
          </p>
        )}
      </div>
    </div>
  );
}
