"use client";

import { useEffect, useRef, useState } from "react";
import { apercuPossible, FORMATS, sousDossiers, tailleLisible, type DocumentBibliotheque, type Dossier, type Extension } from "@/lib/documents";
import { lienDocument, telecharger } from "@/lib/documentsClient";
import type { AppelTaches } from "@/lib/tachesAffichage";

/** Format du fichier, en toutes lettres courtes, dans un petit cadre à l'encre (pas de couleur). */
export function FormatDocument({ extension }: { extension: Extension }) {
  return (
    <span className="doc-format" aria-label={FORMATS[extension].libelle}>
      {extension.toUpperCase()}
    </span>
  );
}

export function dateCourte(iso: string): string {
  return new Date(iso).toLocaleDateString("fr-FR", { day: "2-digit", month: "short", year: "numeric" });
}

export function detailDocument(d: DocumentBibliotheque): string {
  return `${tailleLisible(d.taille)} · ${dateCourte(d.deposeLe)}${d.deposePar === "novanta" ? " · Novanta" : ""}`;
}

/** Options d'un choix de dossier : arborescence indentée, la racine en tête. */
export function OptionsDossiers({ dossiers, exclure }: { dossiers: Dossier[]; exclure?: string | null }) {
  const lignes: { d: Dossier; niveau: number }[] = [];
  const parcourir = (parent: string | null, niveau: number) => {
    for (const d of sousDossiers(dossiers, parent)) {
      lignes.push({ d, niveau });
      parcourir(d.id, niveau + 1);
    }
  };
  parcourir(null, 0);
  return (
    <>
      <option value="">Bibliothèque (sans dossier)</option>
      {lignes.map(({ d, niveau }) => (
        <option key={d.id} value={d.id} disabled={d.id === exclure}>
          {"   ".repeat(niveau + 1)}
          {d.nom}
        </option>
      ))}
    </>
  );
}

/**
 * Aperçu d'un PDF ou d'une image, servi par une URL signée de 60 s sur le domaine du stockage. Les
 * autres formats ne s'affichent pas : seul le téléchargement est proposé.
 */
export function ApercuDocument({ document: doc, appel, fermer }: { document: DocumentBibliotheque; appel: AppelTaches; fermer: () => void }) {
  const [etat, setEtat] = useState<{ url: string } | { erreur: string } | null>(null);
  const [erreurTelechargement, setErreurTelechargement] = useState<string | null>(null);
  const fermerBouton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!apercuPossible(doc.extension)) return;
    let annule = false;
    lienDocument(appel, doc.id, "apercu").then((r) => {
      if (!annule) setEtat(r.ok ? { url: r.url } : { erreur: r.erreur });
    });
    return () => {
      annule = true;
    };
  }, [appel, doc.id, doc.extension]);

  useEffect(() => {
    fermerBouton.current?.focus();
    const surTouche = (e: KeyboardEvent) => e.key === "Escape" && fermer();
    window.document.addEventListener("keydown", surTouche);
    return () => window.document.removeEventListener("keydown", surTouche);
  }, [fermer]);

  return (
    <div className="taches-modale__fond doc-apercu__fond" onMouseDown={(e) => e.target === e.currentTarget && fermer()}>
      <div className="doc-apercu" role="dialog" aria-modal="true" aria-label={doc.nom}>
        <div className="doc-apercu__entete">
          <FormatDocument extension={doc.extension} />
          <h2 className="doc-apercu__titre">{doc.nom}</h2>
          <button
            type="button"
            className="btn-secondaire"
            onClick={async () => setErreurTelechargement(await telecharger(appel, doc.id))}
          >
            Télécharger
          </button>
          <button ref={fermerBouton} type="button" className="action-lien-secondaire" onClick={fermer}>
            Fermer
          </button>
        </div>
        {erreurTelechargement && (
          <p className="login-erreur" role="alert">
            {erreurTelechargement}
          </p>
        )}
        <div className="doc-apercu__corps">
          {!apercuPossible(doc.extension) ? (
            <p className="taches-vide">Aperçu indisponible pour ce format : téléchargez le fichier pour l&apos;ouvrir.</p>
          ) : !etat ? (
            <p className="taches-vide">Chargement…</p>
          ) : "erreur" in etat ? (
            <p className="login-erreur" role="alert">
              {etat.erreur}
            </p>
          ) : doc.extension === "pdf" ? (
            <iframe className="doc-apercu__pdf" src={etat.url} title={doc.nom} />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- URL signée éphémère, hors optimisation d'images
            <img className="doc-apercu__image" src={etat.url} alt={doc.nom} />
          )}
        </div>
      </div>
    </div>
  );
}
