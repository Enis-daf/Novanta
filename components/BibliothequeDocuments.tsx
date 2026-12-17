"use client";

import { DragEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ACCEPT_FICHIERS,
  apercuPossible,
  cheminDossier,
  LIMITES_DOCUMENTS,
  sousDossiers,
  tailleLisible,
  trierDocuments,
  type Bibliotheque,
  type DocumentBibliotheque,
  type Dossier,
  type SensTri,
  type TacheAssociee,
  type TriDocuments,
} from "@/lib/documents";
import { importerFichier, telecharger } from "@/lib/documentsClient";
import type { AppelTaches } from "@/lib/tachesAffichage";
import { ApercuDocument, dateCourte, FormatDocument, OptionsDossiers } from "@/components/DocumentsCommun";

type Vue = "liste" | "grille";
const CLE_VUE = "novanta.documents.vue";
const TYPE_GLISSE = "application/x-novanta-document";

type Dialogue =
  | { type: "nouveau-dossier" }
  | { type: "renommer-dossier"; dossier: Dossier }
  | { type: "supprimer-dossier"; dossier: Dossier }
  | { type: "renommer"; document: DocumentBibliotheque }
  | { type: "deplacer"; document: DocumentBibliotheque }
  | { type: "supprimer"; document: DocumentBibliotheque };

type Envoi = { cle: number; nom: string; etat: "en_cours" | "fait" | "erreur"; erreur?: string };

/**
 * Bibliothèque de documents de la société : arborescence de dossiers à gauche, contenu du dossier
 * ouvert à droite (liste ou grille), recherche par nom dans toute la bibliothèque, tri par nom ou
 * par date, import multiple par bouton ou glisser-déposer, aperçu, téléchargement, renommage,
 * déplacement (menu ou glisser vers un dossier) et suppression.
 */
export default function BibliothequeDocuments({ appel }: { appel: AppelTaches }) {
  const [bibliotheque, setBibliotheque] = useState<Bibliotheque | null>(null);
  const [erreurChargement, setErreurChargement] = useState<string | null>(null);
  const [courant, setCourant] = useState<string | null>(null);
  const [saisie, setSaisie] = useState("");
  const [recherche, setRecherche] = useState("");
  const [documents, setDocuments] = useState<{ liste: DocumentBibliotheque[]; tronquee: boolean } | null>(null);
  const [tri, setTri] = useState<{ par: TriDocuments; sens: SensTri }>({ par: "nom", sens: "asc" });
  const [vue, setVue] = useState<Vue>("liste");
  const [version, setVersion] = useState(0);
  const [envois, setEnvois] = useState<Envoi[]>([]);
  const [apercu, setApercu] = useState<DocumentBibliotheque | null>(null);
  const [dialogue, setDialogue] = useState<Dialogue | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [survolFichiers, setSurvolFichiers] = useState(false);
  const [cibleGlisse, setCibleGlisse] = useState<string | null>(null);
  const champFichiers = useRef<HTMLInputElement>(null);
  const profondeurSurvol = useRef(0);
  const compteurEnvois = useRef(0);

  const ecriture = bibliotheque?.ecriture ?? false;
  const dossiers = useMemo(() => bibliotheque?.dossiers ?? [], [bibliotheque]);
  const nomsDossiers = useMemo(() => new Map(dossiers.map((d) => [d.id, d.nom])), [dossiers]);
  const rafraichir = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    const enregistree = window.localStorage.getItem(CLE_VUE);
    if (enregistree === "grille" || enregistree === "liste") setVue(enregistree);
  }, []);

  const choisirVue = (v: Vue) => {
    setVue(v);
    window.localStorage.setItem(CLE_VUE, v);
  };

  // Recherche : 250 ms après la dernière frappe.
  useEffect(() => {
    const minuteur = window.setTimeout(() => setRecherche(saisie.trim()), 250);
    return () => window.clearTimeout(minuteur);
  }, [saisie]);

  useEffect(() => {
    let annule = false;
    appel<Bibliotheque>("/bibliotheque").then((r) => {
      if (annule) return;
      if (r.ok) {
        setBibliotheque(r.donnees);
        setErreurChargement(null);
      } else setErreurChargement(r.erreur);
    });
    return () => {
      annule = true;
    };
  }, [appel, version]);

  // Dossier ouvert supprimé entre-temps : retour à la racine.
  useEffect(() => {
    if (courant && bibliotheque && !bibliotheque.dossiers.some((d) => d.id === courant)) setCourant(null);
  }, [bibliotheque, courant]);

  useEffect(() => {
    let annule = false;
    const chemin = recherche ? `?q=${encodeURIComponent(recherche)}` : `?dossier=${courant ?? "racine"}`;
    appel<{ documents: DocumentBibliotheque[]; tronquee: boolean }>(chemin).then((r) => {
      if (annule) return;
      if (r.ok) setDocuments({ liste: r.donnees.documents, tronquee: r.donnees.tronquee });
      else setErreur(r.erreur);
    });
    return () => {
      annule = true;
    };
  }, [appel, courant, recherche, version]);

  const ouvrirDossier = (id: string | null) => {
    setCourant(id);
    setSaisie("");
    setRecherche("");
    setDocuments(null);
    setErreur(null);
  };

  // --- Import ---------------------------------------------------------------------------------

  const importer = async (fichiers: File[], dossier: string | null) => {
    if (!fichiers.length || !ecriture) return;
    setErreur(null);
    const lot = fichiers.map((f) => ({ cle: ++compteurEnvois.current, nom: f.name, etat: "en_cours" as const }));
    setEnvois((e) => [...e.filter((x) => x.etat === "en_cours"), ...lot]);
    // Un fichier après l'autre : l'ordre d'affichage suit l'ordre choisi, aucun envoi ne s'étouffe.
    for (let i = 0; i < fichiers.length; i++) {
      const r = await importerFichier(appel, fichiers[i], dossier);
      setEnvois((e) => e.map((x) => (x.cle === lot[i].cle ? { ...x, etat: r.ok ? "fait" : "erreur", erreur: r.ok ? undefined : r.erreur } : x)));
      if (r.ok) rafraichir();
    }
  };

  const surDepotFichiers = (e: DragEvent, dossier: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    profondeurSurvol.current = 0;
    setSurvolFichiers(false);
    setCibleGlisse(null);
    const id = e.dataTransfer.getData(TYPE_GLISSE);
    if (id) {
      deplacer(id, dossier);
      return;
    }
    importer(Array.from(e.dataTransfer.files), dossier);
  };

  const transporteFichiers = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
  const transporteDocument = (e: DragEvent) => Array.from(e.dataTransfer.types).includes(TYPE_GLISSE);

  const zoneDepot = ecriture
    ? {
        onDragEnter: (e: DragEvent) => {
          if (!transporteFichiers(e)) return;
          e.preventDefault();
          profondeurSurvol.current++;
          setSurvolFichiers(true);
        },
        onDragOver: (e: DragEvent) => {
          if (transporteFichiers(e)) e.preventDefault();
        },
        onDragLeave: (e: DragEvent) => {
          if (!transporteFichiers(e)) return;
          profondeurSurvol.current = Math.max(0, profondeurSurvol.current - 1);
          if (profondeurSurvol.current === 0) setSurvolFichiers(false);
        },
        onDrop: (e: DragEvent) => transporteFichiers(e) && surDepotFichiers(e, courant),
      }
    : {};

  // Dossier cible d'un glisser (document déplacé ou fichiers importés) : `null` = racine.
  const cibleDepot = (dossier: string | null) =>
    ecriture
      ? {
          onDragOver: (e: DragEvent) => {
            if (!transporteDocument(e) && !transporteFichiers(e)) return;
            e.preventDefault();
            e.stopPropagation();
            setCibleGlisse(dossier ?? "racine");
          },
          onDragLeave: () => setCibleGlisse((c) => (c === (dossier ?? "racine") ? null : c)),
          onDrop: (e: DragEvent) => surDepotFichiers(e, dossier),
        }
      : {};

  // --- Écritures --------------------------------------------------------------------------------

  const executer = async (chemin: string, methode: "POST" | "PATCH" | "DELETE", corps?: unknown) => {
    setErreur(null);
    const r = await appel<Record<string, unknown>>(chemin, { methode, corps });
    if (!r.ok) {
      setErreur(r.erreur);
      return null;
    }
    rafraichir();
    return r.donnees;
  };

  const deplacer = async (id: string, dossier: string | null) => {
    await executer(`/${id}`, "PATCH", { dossier });
  };

  // --- Affichage --------------------------------------------------------------------------------

  const enRecherche = recherche.length > 0;
  const chemin = cheminDossier(dossiers, courant);
  const enfants = enRecherche ? [] : sousDossiers(dossiers, courant);
  const liste = documents ? trierDocuments(documents.liste, tri.par, tri.sens) : null;
  const dossierCourant = courant ? dossiers.find((d) => d.id === courant) ?? null : null;
  const recents = !enRecherche && courant === null ? bibliotheque?.recents ?? [] : [];

  const choisirTri = (par: TriDocuments) =>
    setTri((t) => (t.par === par ? { par, sens: t.sens === "asc" ? "desc" : "asc" } : { par, sens: par === "date" ? "desc" : "asc" }));

  if (erreurChargement && !bibliotheque) {
    return (
      <section className="documents">
        <div className="taches-erreur">
          <p className="login-erreur" role="alert">
            {erreurChargement}
          </p>
          <button type="button" className="btn-secondaire" onClick={rafraichir}>
            Réessayer
          </button>
        </div>
      </section>
    );
  }
  if (!bibliotheque) return <section className="documents taches-vide">Chargement…</section>;

  const proprietesDocument = {
    appel,
    ecriture,
    nomsDossiers,
    ouvrir: (d: DocumentBibliotheque) => (apercuPossible(d.extension) ? setApercu(d) : telecharger(appel, d.id).then((e) => e && setErreur(e))),
    telecharger: (d: DocumentBibliotheque) => telecharger(appel, d.id).then((e) => e && setErreur(e)),
    agir: (d: Dialogue) => setDialogue(d),
  };

  return (
    <section className="documents">
      <aside className="documents-arbre" aria-label="Dossiers">
        <button
          type="button"
          className={`documents-arbre__dossier${courant === null && !enRecherche ? " documents-arbre__dossier--actif" : ""}${cibleGlisse === "racine" ? " documents-cible" : ""}`}
          onClick={() => ouvrirDossier(null)}
          {...cibleDepot(null)}
        >
          Bibliothèque
        </button>
        <ArbreDossiers dossiers={dossiers} parent={null} courant={enRecherche ? null : courant} cible={cibleGlisse} ouvrir={ouvrirDossier} cibleDepot={cibleDepot} />
      </aside>

      <div className={`documents-contenu${survolFichiers ? " documents-contenu--survol" : ""}`} {...zoneDepot}>
        <div className="documents-barre">
          <nav className="documents-ariane" aria-label="Emplacement">
            {enRecherche ? (
              <span>Résultats pour « {recherche} »</span>
            ) : (
              <>
                <button type="button" className="documents-ariane__lien" onClick={() => ouvrirDossier(null)} disabled={courant === null}>
                  Bibliothèque
                </button>
                {chemin.map((d) => (
                  <span key={d.id} className="documents-ariane__etape">
                    <span aria-hidden="true">/</span>
                    <button type="button" className="documents-ariane__lien" onClick={() => ouvrirDossier(d.id)} disabled={d.id === courant}>
                      {d.nom}
                    </button>
                  </span>
                ))}
              </>
            )}
            {ecriture && dossierCourant && !enRecherche && (
              <span className="documents-ariane__actions">
                <button type="button" className="action-lien-secondaire" onClick={() => setDialogue({ type: "renommer-dossier", dossier: dossierCourant })}>
                  Renommer
                </button>
                <button type="button" className="action-lien-secondaire" onClick={() => setDialogue({ type: "supprimer-dossier", dossier: dossierCourant })}>
                  Supprimer
                </button>
              </span>
            )}
          </nav>

          <div className="documents-outils">
            <input
              type="search"
              className="documents-recherche"
              aria-label="Rechercher un document"
              placeholder="Rechercher"
              value={saisie}
              maxLength={LIMITES_DOCUMENTS.longueurRecherche}
              onChange={(e) => setSaisie(e.target.value)}
            />
            <div className="selecteur" role="group" aria-label="Trier">
              {(["nom", "date"] as const).map((par) => (
                <button
                  key={par}
                  type="button"
                  className={`btn-secondaire${tri.par === par ? " btn-module--actif" : ""}`}
                  aria-pressed={tri.par === par}
                  onClick={() => choisirTri(par)}
                >
                  {par === "nom" ? "Nom" : "Date"}
                  {tri.par === par && <span aria-label={tri.sens === "asc" ? "croissant" : "décroissant"}>{tri.sens === "asc" ? " ↑" : " ↓"}</span>}
                </button>
              ))}
            </div>
            <div className="selecteur" role="group" aria-label="Affichage">
              {(["liste", "grille"] as const).map((v) => (
                <button key={v} type="button" className={`btn-secondaire${vue === v ? " btn-module--actif" : ""}`} aria-pressed={vue === v} onClick={() => choisirVue(v)}>
                  {v === "liste" ? "Liste" : "Grille"}
                </button>
              ))}
            </div>
            {ecriture && (
              <>
                <button type="button" className="btn-secondaire" onClick={() => setDialogue({ type: "nouveau-dossier" })}>
                  Nouveau dossier
                </button>
                <button type="button" className="btn-add" onClick={() => champFichiers.current?.click()}>
                  Importer
                </button>
                <input
                  ref={champFichiers}
                  type="file"
                  multiple
                  accept={ACCEPT_FICHIERS}
                  hidden
                  onChange={(e) => {
                    importer(Array.from(e.target.files ?? []), courant);
                    e.target.value = "";
                  }}
                />
              </>
            )}
          </div>
        </div>

        {erreur && (
          <p className="login-erreur" role="alert">
            {erreur}
          </p>
        )}

        {envois.length > 0 && (
          <div className="documents-envois" aria-live="polite">
            <ul>
              {envois.map((e) => (
                <li key={e.cle} className={`documents-envois__ligne documents-envois__ligne--${e.etat}`}>
                  <span className="documents-envois__nom">{e.nom}</span>
                  <span className="documents-envois__etat">{e.etat === "en_cours" ? "Envoi…" : e.etat === "fait" ? "Importé" : e.erreur}</span>
                </li>
              ))}
            </ul>
            {envois.every((e) => e.etat !== "en_cours") && (
              <button type="button" className="action-lien-secondaire" onClick={() => setEnvois([])}>
                Masquer
              </button>
            )}
          </div>
        )}

        {survolFichiers && <div className="documents-survol">Déposer dans {dossierCourant?.nom ?? "la bibliothèque"}</div>}

        {recents.length > 0 && (
          <section className="documents-bloc" aria-labelledby="documents-recents">
            <h3 id="documents-recents" className="documents-bloc__titre">
              Ajouts récents
            </h3>
            <ListeDocuments documents={recents} vue={vue} avecDossier {...proprietesDocument} />
          </section>
        )}

        {enfants.length > 0 && (
          <section className="documents-bloc" aria-labelledby="documents-dossiers">
            <h3 id="documents-dossiers" className="documents-bloc__titre">
              Dossiers
            </h3>
            <ul className="documents-dossiers">
              {enfants.map((d) => {
                const sous = sousDossiers(dossiers, d.id).length;
                return (
                  <li key={d.id}>
                    <button
                      type="button"
                      className={`documents-dossier${cibleGlisse === d.id ? " documents-cible" : ""}`}
                      onClick={() => ouvrirDossier(d.id)}
                      {...cibleDepot(d.id)}
                    >
                      <IconeDossier />
                      <span className="documents-dossier__nom">{d.nom}</span>
                      <span className="documents-dossier__compte">
                        {[sous ? `${sous} dossier${sous > 1 ? "s" : ""}` : null, `${d.documents} document${d.documents > 1 ? "s" : ""}`].filter(Boolean).join(" · ")}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section className="documents-bloc" aria-labelledby="documents-liste">
          {(recents.length > 0 || enfants.length > 0) && (
            <h3 id="documents-liste" className="documents-bloc__titre">
              {courant === null && !enRecherche ? "Sans dossier" : "Documents"}
            </h3>
          )}
          {!liste ? (
            <p className="taches-vide">Chargement…</p>
          ) : liste.length === 0 ? (
            <p className="taches-vide">
              {enRecherche ? "Aucun document ne correspond." : ecriture ? "Aucun document. Glissez des fichiers ici ou utilisez Importer." : "Aucun document."}
            </p>
          ) : (
            <>
              <ListeDocuments documents={liste} vue={vue} avecDossier={enRecherche} {...proprietesDocument} />
              {documents?.tronquee && <p className="taches-compte">Affichage limité aux premiers résultats : précisez la recherche.</p>}
            </>
          )}
        </section>
      </div>

      {apercu && <ApercuDocument document={apercu} appel={appel} fermer={() => setApercu(null)} />}
      {dialogue && (
        <DialogueDocuments
          dialogue={dialogue}
          dossiers={dossiers}
          courant={courant}
          appel={appel}
          apresEcriture={rafraichir}
          fermer={() => setDialogue(null)}
          apresSuppressionDossier={(d) => ouvrirDossier(d.parentId)}
        />
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------

function IconeDossier() {
  return (
    <svg className="documents-dossier__icone" viewBox="0 0 20 16" aria-hidden="true">
      <path d="M1 3.5A1.5 1.5 0 0 1 2.5 2h4.4l1.6 1.8h9A1.5 1.5 0 0 1 19 5.3v8.2a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 1 13.5z" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function ArbreDossiers({
  dossiers,
  parent,
  courant,
  cible,
  ouvrir,
  cibleDepot,
}: {
  dossiers: Dossier[];
  parent: string | null;
  courant: string | null;
  cible: string | null;
  ouvrir: (id: string) => void;
  cibleDepot: (dossier: string | null) => object;
}) {
  const enfants = sousDossiers(dossiers, parent);
  if (!enfants.length) return null;
  return (
    <ul className="documents-arbre__liste">
      {enfants.map((d) => (
        <li key={d.id}>
          <button
            type="button"
            className={`documents-arbre__dossier${courant === d.id ? " documents-arbre__dossier--actif" : ""}${cible === d.id ? " documents-cible" : ""}`}
            aria-current={courant === d.id ? "true" : undefined}
            onClick={() => ouvrir(d.id)}
            {...cibleDepot(d.id)}
          >
            <span className="documents-arbre__nom">{d.nom}</span>
            {d.documents > 0 && <span className="documents-arbre__compte">{d.documents}</span>}
          </button>
          <ArbreDossiers dossiers={dossiers} parent={d.id} courant={courant} cible={cible} ouvrir={ouvrir} cibleDepot={cibleDepot} />
        </li>
      ))}
    </ul>
  );
}

interface ProprietesListe {
  documents: DocumentBibliotheque[];
  vue: Vue;
  avecDossier: boolean;
  ecriture: boolean;
  nomsDossiers: Map<string, string>;
  ouvrir: (d: DocumentBibliotheque) => void;
  telecharger: (d: DocumentBibliotheque) => void;
  agir: (d: Dialogue) => void;
}

function ListeDocuments({ documents, vue, avecDossier, ecriture, nomsDossiers, ouvrir, telecharger, agir }: ProprietesListe) {
  const glisser = (d: DocumentBibliotheque) =>
    ecriture
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            e.dataTransfer.setData(TYPE_GLISSE, d.id);
            e.dataTransfer.effectAllowed = "move";
          },
        }
      : {};
  const dossierDe = (d: DocumentBibliotheque) => (d.dossierId ? nomsDossiers.get(d.dossierId) ?? "" : "Sans dossier");

  if (vue === "grille") {
    return (
      <ul className="documents-grille">
        {documents.map((d) => (
          <li key={d.id} className="documents-carte" {...glisser(d)}>
            <button type="button" className="documents-carte__ouvrir" onClick={() => ouvrir(d)} title={d.nom}>
              <FormatDocument extension={d.extension} />
              <span className="documents-carte__nom">{d.nom}</span>
            </button>
            <span className="documents-carte__detail">
              {avecDossier ? `${dossierDe(d)} · ` : ""}
              {tailleLisible(d.taille)} · {dateCourte(d.deposeLe)}
            </span>
            <ActionsDocument document={d} ecriture={ecriture} telecharger={telecharger} agir={agir} />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <table className="documents-table">
      <thead>
        <tr>
          <th scope="col">Nom</th>
          {avecDossier && <th scope="col">Dossier</th>}
          <th scope="col" className="documents-table__nombre">
            Taille
          </th>
          <th scope="col">Ajouté le</th>
          <th scope="col">
            <span className="passe-visuellement-cache">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {documents.map((d) => (
          <tr key={d.id} {...glisser(d)}>
            <td>
              <button type="button" className="documents-table__nom" onClick={() => ouvrir(d)}>
                <FormatDocument extension={d.extension} />
                <span>{d.nom}</span>
              </button>
            </td>
            {avecDossier && <td className="documents-table__secondaire">{dossierDe(d)}</td>}
            <td className="documents-table__nombre documents-table__secondaire">{tailleLisible(d.taille)}</td>
            <td className="documents-table__secondaire">
              {dateCourte(d.deposeLe)}
              {d.deposePar === "novanta" && " · Novanta"}
            </td>
            <td className="documents-table__actions">
              <ActionsDocument document={d} ecriture={ecriture} telecharger={telecharger} agir={agir} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ActionsDocument({
  document: d,
  ecriture,
  telecharger,
  agir,
}: {
  document: DocumentBibliotheque;
  ecriture: boolean;
  telecharger: (d: DocumentBibliotheque) => void;
  agir: (d: Dialogue) => void;
}) {
  const [ouvert, setOuvert] = useState(false);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ouvert) return;
    const dehors = (e: MouseEvent) => !menu.current?.contains(e.target as Node) && setOuvert(false);
    const echap = (e: KeyboardEvent) => e.key === "Escape" && setOuvert(false);
    document.addEventListener("mousedown", dehors);
    document.addEventListener("keydown", echap);
    return () => {
      document.removeEventListener("mousedown", dehors);
      document.removeEventListener("keydown", echap);
    };
  }, [ouvert]);

  const choisir = (dialogue: Dialogue) => {
    setOuvert(false);
    agir(dialogue);
  };

  return (
    <div className="documents-actions" ref={menu}>
      <button type="button" className="action-lien-secondaire" onClick={() => telecharger(d)}>
        Télécharger
      </button>
      {ecriture && (
        <>
          <button type="button" className="documents-actions__plus" aria-label={`Autres actions pour ${d.nom}`} aria-haspopup="menu" aria-expanded={ouvert} onClick={() => setOuvert((o) => !o)}>
            ⋯
          </button>
          {ouvert && (
            <ul className="documents-menu" role="menu">
              <li role="none">
                <button type="button" role="menuitem" onClick={() => choisir({ type: "renommer", document: d })}>
                  Renommer
                </button>
              </li>
              <li role="none">
                <button type="button" role="menuitem" onClick={() => choisir({ type: "deplacer", document: d })}>
                  Déplacer
                </button>
              </li>
              {d.supprimable && (
                <li role="none">
                  <button type="button" role="menuitem" onClick={() => choisir({ type: "supprimer", document: d })}>
                    Supprimer
                  </button>
                </li>
              )}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function DialogueDocuments({
  dialogue,
  dossiers,
  courant,
  appel,
  apresEcriture,
  fermer,
  apresSuppressionDossier,
}: {
  dialogue: Dialogue;
  dossiers: Dossier[];
  courant: string | null;
  appel: AppelTaches;
  apresEcriture: () => void;
  fermer: () => void;
  apresSuppressionDossier: (d: Dossier) => void;
}) {
  const valeurInitiale =
    dialogue.type === "renommer-dossier" ? dialogue.dossier.nom : dialogue.type === "renommer" ? dialogue.document.nom : dialogue.type === "deplacer" ? dialogue.document.dossierId ?? "" : "";
  const [valeur, setValeur] = useState(valeurInitiale);
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [taches, setTaches] = useState<TacheAssociee[] | null>(null);
  const champ = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const echap = (e: KeyboardEvent) => e.key === "Escape" && fermer();
    document.addEventListener("keydown", echap);
    return () => document.removeEventListener("keydown", echap);
  }, [fermer]);

  useEffect(() => {
    if (dialogue.type === "renommer") {
      // Sélectionne le nom sans l'extension, comme un explorateur de fichiers.
      const point = dialogue.document.nom.lastIndexOf(".");
      champ.current?.setSelectionRange(0, point > 0 ? point : dialogue.document.nom.length);
    }
    if (dialogue.type !== "supprimer") return;
    let annule = false;
    appel<{ taches: TacheAssociee[] }>(`/${dialogue.document.id}`).then((r) => !annule && setTaches(r.ok ? r.donnees.taches : []));
    return () => {
      annule = true;
    };
  }, [appel, dialogue]);

  const dossierVide = (d: Dossier) => d.documents === 0 && !dossiers.some((x) => x.parentId === d.id);
  const nomDossier = (id: string | null) => (id ? dossiers.find((d) => d.id === id)?.nom ?? "" : "la bibliothèque");

  const soumettre = async (e: FormEvent) => {
    e.preventDefault();
    setEnvoi(true);
    setErreur(null);
    let ok: Record<string, unknown> | null = null;
    // Les erreurs s'affichent dans la boîte de dialogue, pas derrière elle.
    const tenter = async (chemin: string, methode: "POST" | "PATCH" | "DELETE", corps?: unknown) => {
      const r = await appel<Record<string, unknown>>(chemin, { methode, corps });
      if (!r.ok) {
        setErreur(r.erreur);
        return null;
      }
      return r.donnees;
    };
    switch (dialogue.type) {
      case "nouveau-dossier":
        ok = await tenter("/dossiers", "POST", { nom: valeur.trim(), parent: courant });
        break;
      case "renommer-dossier":
        ok = await tenter(`/dossiers/${dialogue.dossier.id}`, "PATCH", { nom: valeur.trim() });
        break;
      case "supprimer-dossier":
        ok = await tenter(`/dossiers/${dialogue.dossier.id}`, "DELETE");
        if (ok) apresSuppressionDossier(dialogue.dossier);
        break;
      case "renommer":
        ok = await tenter(`/${dialogue.document.id}`, "PATCH", { nom: valeur.trim() });
        break;
      case "deplacer":
        ok = await tenter(`/${dialogue.document.id}`, "PATCH", { dossier: valeur || null });
        break;
      case "supprimer":
        ok = await tenter(`/${dialogue.document.id}`, "DELETE");
        break;
    }
    setEnvoi(false);
    if (ok) {
      apresEcriture();
      fermer();
    }
  };

  const titre = {
    "nouveau-dossier": "Nouveau dossier",
    "renommer-dossier": "Renommer le dossier",
    "supprimer-dossier": "Supprimer le dossier",
    renommer: "Renommer le document",
    deplacer: "Déplacer le document",
    supprimer: "Supprimer le document",
  }[dialogue.type];

  const bloque =
    envoi ||
    ((dialogue.type === "nouveau-dossier" || dialogue.type === "renommer-dossier" || dialogue.type === "renommer") && !valeur.trim()) ||
    (dialogue.type === "supprimer-dossier" && !dossierVide(dialogue.dossier)) ||
    (dialogue.type === "deplacer" && valeur === (dialogue.document.dossierId ?? ""));

  return (
    <div className="taches-modale__fond" onMouseDown={(e) => e.target === e.currentTarget && fermer()}>
      <form className="taches-modale" role="dialog" aria-modal="true" aria-labelledby="documents-dialogue-titre" onSubmit={soumettre}>
        <div className="taches-modale__entete">
          <h2 id="documents-dialogue-titre">{titre}</h2>
        </div>

        {(dialogue.type === "nouveau-dossier" || dialogue.type === "renommer-dossier" || dialogue.type === "renommer") && (
          <>
            {dialogue.type === "nouveau-dossier" && <p className="taches-modale__aide">Dans {nomDossier(courant)}</p>}
            <input
              ref={champ}
              className="documents-champ"
              aria-label="Nom"
              value={valeur}
              autoFocus
              maxLength={dialogue.type === "renommer" ? LIMITES_DOCUMENTS.nomDocument : LIMITES_DOCUMENTS.nomDossier}
              onChange={(e) => setValeur(e.target.value)}
            />
          </>
        )}

        {dialogue.type === "deplacer" && (
          <>
            <p className="taches-modale__aide">{dialogue.document.nom}</p>
            <select className="documents-champ" aria-label="Dossier de destination" value={valeur} autoFocus onChange={(e) => setValeur(e.target.value)}>
              <OptionsDossiers dossiers={dossiers} />
            </select>
          </>
        )}

        {dialogue.type === "supprimer-dossier" &&
          (dossierVide(dialogue.dossier) ? (
            <p>« {dialogue.dossier.nom} » sera supprimé.</p>
          ) : (
            <p>« {dialogue.dossier.nom} » contient des documents ou des dossiers : déplacez-les ou supprimez-les d&apos;abord.</p>
          ))}

        {dialogue.type === "supprimer" && (
          <>
            <p>« {dialogue.document.nom} » sera supprimé de la bibliothèque.</p>
            {taches === null ? (
              <p className="taches-modale__aide">Recherche des tâches associées…</p>
            ) : taches.length > 0 ? (
              <p className="taches-modale__aide">
                Il sera aussi retiré de {taches.length === 1 ? "la tâche" : `${taches.length} tâches`} : {taches.map((t) => `« ${t.titre} »`).join(", ")}.
              </p>
            ) : null}
          </>
        )}

        {erreur && (
          <p className="login-erreur" role="alert">
            {erreur}
          </p>
        )}

        <div className="documents-dialogue__actions">
          <button type="button" className="action-lien-secondaire" onClick={fermer}>
            Annuler
          </button>
          <button type="submit" className={dialogue.type.startsWith("supprimer") ? "btn-secondaire documents-danger" : "btn-secondaire"} disabled={bloque}>
            {dialogue.type === "nouveau-dossier"
              ? "Créer"
              : dialogue.type === "deplacer"
                ? "Déplacer"
                : dialogue.type.startsWith("supprimer")
                  ? "Supprimer"
                  : "Renommer"}
          </button>
        </div>
      </form>
    </div>
  );
}
