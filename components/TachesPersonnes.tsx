"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { COULEURS_PERSONNE, initialesProposees, LIMITES, nomComplet, type CouleurPersonne, type Personne } from "@/lib/taches";
import type { AppelTaches } from "@/lib/tachesAffichage";

/**
 * Responsables des tâches : une personne est un objet métier de la société (prénom, nom, initiales,
 * couleur), sans compte ni accès au logiciel. Création depuis le sélecteur, modification et
 * archivage depuis « Gérer les personnes ». Une personne archivée reste affichée sur ses tâches.
 */

export function Pastille({ personne, taille = "normale" }: { personne: Personne | null | undefined; taille?: "normale" | "petite" }) {
  if (!personne) return <span className={`taches-pastille taches-pastille--vide taches-pastille--${taille}`} aria-hidden="true" />;
  return (
    <span
      className={`taches-pastille taches-pastille--${taille}${personne.archivee ? " taches-pastille--archivee" : ""}`}
      style={personne.archivee ? undefined : { background: personne.couleur }}
      title={nomComplet(personne) + (personne.archivee ? " (archivée)" : "")}
      aria-hidden="true"
    >
      {personne.initiales}
    </span>
  );
}

/** Pastille + nom, pour les listes et la fiche. */
export function Responsable({ personne }: { personne: Personne | null | undefined }) {
  if (!personne) return <span className="taches-vide">Sans responsable</span>;
  return (
    <span className="taches-responsable">
      <Pastille personne={personne} taille="petite" />
      <span>
        {nomComplet(personne)}
        {personne.archivee && <span className="taches-vide"> (archivée)</span>}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------------------------

/**
 * Sélecteur de responsable : recherche, « Sans responsable », création d'une personne à partir du
 * texte saisi, accès à la gestion des personnes.
 */
export function SelecteurResponsable({
  id,
  valeur,
  personnes,
  appel,
  changer,
  apresChangementPersonnes,
  desactive = false,
}: {
  id: string;
  valeur: string | null;
  personnes: Personne[];
  appel: AppelTaches;
  changer: (personne: string | null) => void;
  apresChangementPersonnes: () => Promise<void> | void;
  desactive?: boolean;
}) {
  const [ouvert, setOuvert] = useState(false);
  const [recherche, setRecherche] = useState("");
  const [creation, setCreation] = useState<{ prenom: string; nom: string } | null>(null);
  const [gestion, setGestion] = useState(false);
  const zone = useRef<HTMLDivElement>(null);
  const champ = useRef<HTMLInputElement>(null);
  const choisie = personnes.find((p) => p.id === valeur) ?? null;

  useEffect(() => {
    if (!ouvert) return;
    champ.current?.focus();
    const dehors = (e: MouseEvent) => {
      if (zone.current && !zone.current.contains(e.target as Node)) fermer();
    };
    document.addEventListener("mousedown", dehors);
    return () => document.removeEventListener("mousedown", dehors);
  }, [ouvert]);

  const fermer = () => {
    setOuvert(false);
    setRecherche("");
    setCreation(null);
  };

  const actives = personnes.filter((p) => !p.archivee);
  const cle = normaliser(recherche);
  const proposees = cle ? actives.filter((p) => normaliser(nomComplet(p)).includes(cle) || normaliser(p.initiales).includes(cle)) : actives;

  const choisir = (personne: string | null) => {
    changer(personne);
    fermer();
  };

  const demarrerCreation = () => {
    const [prenom, ...reste] = recherche.trim().split(/\s+/);
    setCreation({ prenom: prenom ?? "", nom: reste.join(" ") });
  };

  return (
    <div className="taches-selecteur" ref={zone}>
      <button
        id={id}
        type="button"
        className="taches-selecteur__bouton"
        aria-haspopup="listbox"
        aria-expanded={ouvert}
        disabled={desactive}
        onClick={() => (ouvert ? fermer() : setOuvert(true))}
        onKeyDown={(e) => {
          if (e.key === "Escape" && ouvert) {
            e.stopPropagation();
            fermer();
          }
        }}
      >
        <Responsable personne={choisie} />
        <span className="taches-selecteur__fleche" aria-hidden="true">
          ▾
        </span>
      </button>
      {ouvert && (
        <div
          className="taches-selecteur__menu"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              fermer();
            }
          }}
        >
          {creation ? (
            <FormulairePersonne
              initiale={{ prenom: creation.prenom, nom: creation.nom }}
              appel={appel}
              libelleValider="Créer et attribuer"
              annuler={() => setCreation(null)}
              apresEnregistrement={async (nouvelle) => {
                await apresChangementPersonnes();
                if (nouvelle) choisir(nouvelle);
              }}
            />
          ) : (
            <>
              <input
                ref={champ}
                className="taches-selecteur__recherche"
                aria-label="Rechercher ou créer une personne"
                placeholder="Rechercher ou créer…"
                value={recherche}
                onChange={(e) => setRecherche(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (proposees.length === 1) choisir(proposees[0].id);
                    else if (recherche.trim() && proposees.length === 0) demarrerCreation();
                  }
                }}
              />
              <ul className="taches-selecteur__liste" role="listbox" aria-label="Responsable">
                {!cle && (
                  <li>
                    <button type="button" role="option" aria-selected={valeur === null} onClick={() => choisir(null)}>
                      <Pastille personne={null} taille="petite" />
                      Sans responsable
                    </button>
                  </li>
                )}
                {proposees.map((p) => (
                  <li key={p.id}>
                    <button type="button" role="option" aria-selected={valeur === p.id} onClick={() => choisir(p.id)}>
                      <Pastille personne={p} taille="petite" />
                      {nomComplet(p)}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="taches-selecteur__pied">
                <button type="button" className="taches-selecteur__creer" onClick={demarrerCreation}>
                  + {recherche.trim() ? `Créer « ${recherche.trim()} »` : "Nouvelle personne"}
                </button>
                <button
                  type="button"
                  className="action-lien-secondaire"
                  onClick={() => {
                    fermer();
                    setGestion(true);
                  }}
                >
                  Gérer les personnes
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {gestion && <GestionPersonnes personnes={personnes} appel={appel} fermer={() => setGestion(false)} apresChangement={apresChangementPersonnes} />}
    </div>
  );
}

function normaliser(texte: string): string {
  return texte.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

// ---------------------------------------------------------------------------------------------

function FormulairePersonne({
  initiale,
  personne,
  appel,
  libelleValider,
  annuler,
  apresEnregistrement,
}: {
  initiale?: { prenom: string; nom: string };
  personne?: Personne;
  appel: AppelTaches;
  libelleValider: string;
  annuler: () => void;
  apresEnregistrement: (nouvelle: string | null) => Promise<void> | void;
}) {
  const [prenom, setPrenom] = useState(personne?.prenom ?? initiale?.prenom ?? "");
  const [nom, setNom] = useState(personne?.nom ?? initiale?.nom ?? "");
  const [initiales, setInitiales] = useState(personne?.initiales ?? initialesProposees(initiale?.prenom ?? "", initiale?.nom ?? ""));
  const [initialesSaisies, setInitialesSaisies] = useState(Boolean(personne));
  const [couleur, setCouleur] = useState<CouleurPersonne>(personne?.couleur ?? COULEURS_PERSONNE[1]);
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const premier = useRef<HTMLInputElement>(null);

  useEffect(() => premier.current?.focus(), []);
  useEffect(() => {
    if (!initialesSaisies) setInitiales(initialesProposees(prenom, nom));
  }, [prenom, nom, initialesSaisies]);

  // Pas de <form> : ce formulaire s'ouvre aussi dans la fiche, qui en est déjà un.
  const enregistrer = async () => {
    if (!prenom.trim()) return setErreur("Le prénom est obligatoire.");
    if (!initiales.trim()) return setErreur("Les initiales sont obligatoires.");
    setEnvoi(true);
    setErreur(null);
    const corps = { prenom: prenom.trim(), nom: nom.trim(), initiales: initiales.trim().toUpperCase(), couleur };
    const r = personne
      ? await appel(`/personnes/${personne.id}`, { methode: "PATCH", corps })
      : await appel<{ id: string }>("/personnes", { methode: "POST", corps });
    setEnvoi(false);
    if (!r.ok) return setErreur(r.erreur);
    await apresEnregistrement(personne ? null : (r.donnees as { id: string }).id);
  };

  return (
    <div
      className="taches-personne-form"
      role="group"
      aria-label={personne ? "Modifier la personne" : "Nouvelle personne"}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT" && (e.target as HTMLInputElement).type !== "radio") {
          e.preventDefault();
          enregistrer();
        }
      }}
    >
      <div className="taches-personne-form__ligne">
        <label>
          Prénom
          <input ref={premier} value={prenom} maxLength={LIMITES.prenom} onChange={(e) => setPrenom(e.target.value)} />
        </label>
        <label>
          Nom
          <input value={nom} maxLength={LIMITES.nom} onChange={(e) => setNom(e.target.value)} />
        </label>
        <label className="taches-personne-form__initiales">
          Initiales
          <input
            value={initiales}
            maxLength={LIMITES.initiales}
            onChange={(e) => {
              setInitialesSaisies(true);
              setInitiales(e.target.value.toUpperCase());
            }}
          />
        </label>
      </div>
      <fieldset className="taches-couleurs">
        <legend>Couleur</legend>
        {COULEURS_PERSONNE.map((c) => (
          <label key={c} className="taches-couleurs__choix" style={{ background: c }}>
            <input type="radio" name="couleur" value={c} checked={couleur === c} onChange={() => setCouleur(c)} aria-label={`Couleur ${c}`} />
          </label>
        ))}
        <span className="taches-pastille taches-pastille--normale" style={{ background: couleur }} aria-hidden="true">
          {initiales || "?"}
        </span>
      </fieldset>
      {erreur && (
        <p className="login-erreur" role="alert">
          {erreur}
        </p>
      )}
      <div className="taches-personne-form__actions">
        <button type="button" className="btn-add" disabled={envoi} onClick={enregistrer}>
          {envoi ? "Enregistrement…" : libelleValider}
        </button>
        <button type="button" className="btn-secondaire" onClick={annuler} disabled={envoi}>
          Annuler
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

export function GestionPersonnes({
  personnes,
  appel,
  fermer,
  apresChangement,
}: {
  personnes: Personne[];
  appel: AppelTaches;
  fermer: () => void;
  apresChangement: () => Promise<void> | void;
}) {
  const [edition, setEdition] = useState<string | "nouvelle" | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const triees = useMemo(() => [...personnes].sort((a, b) => Number(a.archivee) - Number(b.archivee) || nomComplet(a).localeCompare(nomComplet(b), "fr")), [personnes]);

  useEffect(() => {
    const surTouche = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        fermer();
      }
    };
    document.addEventListener("keydown", surTouche, true);
    return () => document.removeEventListener("keydown", surTouche, true);
  }, [fermer]);

  const archiver = async (p: Personne) => {
    setErreur(null);
    const r = await appel(`/personnes/${p.id}`, { methode: "PATCH", corps: { archiver: !p.archivee } });
    if (!r.ok) return setErreur(r.erreur);
    await apresChangement();
  };

  return (
    <div className="taches-modale__fond" onMouseDown={(e) => e.target === e.currentTarget && fermer()}>
      <div className="taches-modale" role="dialog" aria-modal="true" aria-labelledby="taches-personnes-titre">
        <div className="taches-modale__entete">
          <h2 id="taches-personnes-titre">Personnes</h2>
          <button type="button" className="fiche-tache__fermer" onClick={fermer} aria-label="Fermer">
            ×
          </button>
        </div>
        <p className="taches-modale__aide">Responsables possibles des tâches. Une personne n&apos;a pas d&apos;accès à Novanta.</p>
        <ul className="taches-personnes">
          {triees.map((p) =>
            edition === p.id ? (
              <li key={p.id}>
                <FormulairePersonne
                  personne={p}
                  appel={appel}
                  libelleValider="Enregistrer"
                  annuler={() => setEdition(null)}
                  apresEnregistrement={async () => {
                    await apresChangement();
                    setEdition(null);
                  }}
                />
              </li>
            ) : (
              <li key={p.id} className={p.archivee ? "taches-personnes__archivee" : undefined}>
                <Responsable personne={p} />
                <span className="fiche-tache__ligne-actions">
                  {!p.archivee && (
                    <button type="button" className="action-lien-secondaire" onClick={() => setEdition(p.id)}>
                      Modifier
                    </button>
                  )}
                  <button type="button" className="action-lien-secondaire" onClick={() => archiver(p)}>
                    {p.archivee ? "Réactiver" : "Archiver"}
                  </button>
                </span>
              </li>
            )
          )}
          {triees.length === 0 && edition !== "nouvelle" && <li className="taches-vide">Aucune personne pour l&apos;instant.</li>}
          {edition === "nouvelle" && (
            <li>
              <FormulairePersonne
                appel={appel}
                libelleValider="Créer"
                annuler={() => setEdition(null)}
                apresEnregistrement={async () => {
                  await apresChangement();
                  setEdition(null);
                }}
              />
            </li>
          )}
        </ul>
        {erreur && (
          <p className="login-erreur" role="alert">
            {erreur}
          </p>
        )}
        {edition === null && (
          <div>
            <button type="button" className="btn-secondaire" onClick={() => setEdition("nouvelle")}>
              + Nouvelle personne
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
