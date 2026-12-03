"use client";

import { ReactNode, useMemo, useState } from "react";
import DateField from "@/components/DateField";
import StrategieCourbe from "@/components/StrategieCourbe";
import { formatMontant } from "@/lib/format";
import { repartitionUniforme, totalPonderations } from "@/lib/saisonnalite";
import { analyserScenario, FluxDate, projectionStrategique } from "@/lib/strategieConsolidation";
import { validerModele } from "@/lib/strategieApi";
import type { DirectionLigne, EmpruntStrategique, LigneStrategique, ModeleStrategique, ModeLigne } from "@/lib/strategieMoteur";
import { anneesSaisie, AVERTISSEMENT_ACTIVITE, EXPLICATIONS_STATUT, libelleMois, nouvelEmprunt, nouvelleLigne } from "@/lib/strategieEcran";

interface StrategieFicheProps {
  accessToken: string | null;
  initial: ModeleStrategique;
  estNouveau: boolean;
  modeles: ModeleStrategique[];
  soldeInitial: number;
  dateDepart: string;
  fluxTactiques: FluxDate[];
  horizon: number;
  selecteurHorizon: ReactNode;
  onRetour: () => void;
  onEnregistre: () => void;
}

const MOIS_COURTS = ["Janv.", "Févr.", "Mars", "Avr.", "Mai", "Juin", "Juil.", "Août", "Sept.", "Oct.", "Nov.", "Déc."];

function nombreSaisi(valeur: string): number | null {
  if (valeur.trim() === "") return null;
  const n = Number(valeur.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

// Fiche d'un scénario (ou de l'Activité actuelle) : hypothèses, entrées, sorties, BFR,
// financement — puis, pour un scénario seulement, ses résultats propres (avec / sans ce scénario,
// les autres scénarios actifs restant inclus).
export default function StrategieFiche(props: StrategieFicheProps) {
  const { accessToken, initial, estNouveau, modeles, soldeInitial, dateDepart, fluxTactiques, horizon, selecteurHorizon, onRetour, onEnregistre } = props;
  const [modele, setModele] = useState<ModeleStrategique>(initial);
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, setEnCours] = useState(false);
  const annees = useMemo(() => anneesSaisie(dateDepart), [dateDepart]);
  const estScenario = modele.type === "scenario";

  // Résultats calculés sur la saisie en cours (non encore enregistrée), avec les autres modèles tels
  // qu'enregistrés.
  const modelesCalcul = useMemo(() => [...modeles.filter((m) => m.id !== modele.id), modele], [modeles, modele]);
  const analyse = useMemo(
    () => (estScenario ? analyserScenario({ soldeInitial, dateDepart, horizonMois: horizon, fluxTactiques, modeles: modelesCalcul }, modele.id) : null),
    [estScenario, soldeInitial, dateDepart, horizon, fluxTactiques, modelesCalcul, modele.id]
  );
  const projectionActivite = useMemo(
    () => (estScenario ? null : projectionStrategique({ soldeInitial, dateDepart, horizonMois: horizon, fluxTactiques, modeles: modelesCalcul })),
    [estScenario, soldeInitial, dateDepart, horizon, fluxTactiques, modelesCalcul]
  );

  const majLigne = (id: string, maj: Partial<LigneStrategique>) =>
    setModele((m) => ({ ...m, lignes: m.lignes.map((l) => (l.id === id ? { ...l, ...maj } : l)) }));
  const majEmprunt = (id: string, maj: Partial<EmpruntStrategique>) =>
    setModele((m) => ({ ...m, emprunts: m.emprunts.map((e) => (e.id === id ? { ...e, ...maj } : e)) }));

  const supprimerLigne = (id: string) =>
    setModele((m) => ({
      ...m,
      lignes: m.lignes.filter((l) => l.id !== id).map((l) => (l.sourceId === id ? { ...l, sourceId: null } : l)),
      bfr: m.bfr?.sourceId === id ? null : m.bfr,
    }));

  const changerMode = (ligne: LigneStrategique, mode: ModeLigne) => {
    if (mode === "calcule" && modele.lignes.some((l) => l.sourceId === ligne.id)) {
      setErreur(`« ${ligne.libelle || "Cette ligne"} » sert de base à une ligne calculée : elle ne peut pas devenir calculée.`);
      return;
    }
    setErreur(null);
    majLigne(ligne.id, {
      mode,
      dateDebut: mode === "calcule" ? null : ligne.dateDebut ?? nouvelleLigne(ligne.direction, dateDepart).dateDebut,
      montantsAnnuels: mode === "annuel" ? ligne.montantsAnnuels ?? {} : null,
      ponderations: mode === "annuel" ? ligne.ponderations : null,
      montant: mode === "ponctuel" ? ligne.montant ?? 0 : null,
      sourceId: mode === "calcule" ? ligne.sourceId : null,
      taux: mode === "calcule" ? ligne.taux ?? 0 : null,
      dateFin: mode === "annuel" ? ligne.dateFin : null,
    });
    if (mode !== "annuel" && modele.bfr?.sourceId === ligne.id) setModele((m) => ({ ...m, bfr: null }));
  };

  const enregistrer = async () => {
    const validation = validerModele(modele);
    if (!validation.ok) {
      setErreur(validation.erreur);
      return;
    }
    if (!accessToken) return;
    setErreur(null);
    setEnCours(true);
    try {
      const reponse = await fetch("/api/strategique", {
        method: "PUT",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(validation.valeur),
      });
      if (!reponse.ok) throw new Error(((await reponse.json().catch(() => ({}))) as { error?: string }).error ?? "Le modèle n'a pas pu être enregistré.");
      onEnregistre();
    } catch (e) {
      setErreur((e as Error).message);
    } finally {
      setEnCours(false);
    }
  };

  const supprimer = async () => {
    if (!accessToken || !window.confirm(`Supprimer le scénario « ${modele.nom} » et toutes ses hypothèses ? Cette action est définitive.`)) return;
    setEnCours(true);
    try {
      const reponse = await fetch(`/api/strategique/${modele.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${accessToken}` } });
      if (!reponse.ok) throw new Error(((await reponse.json().catch(() => ({}))) as { error?: string }).error ?? "Le scénario n'a pas pu être supprimé.");
      onEnregistre();
    } catch (e) {
      setErreur((e as Error).message);
      setEnCours(false);
    }
  };

  const sourcesPossibles = (ligne: LigneStrategique) => modele.lignes.filter((l) => l.id !== ligne.id && l.mode !== "calcule");

  const editeurLigne = (ligne: LigneStrategique) => {
    const total = ligne.ponderations ? totalPonderations(ligne.ponderations) : 100;
    return (
      <div key={ligne.id} className="strategie-ligne">
        <div className="strategie-ligne__tete">
          <input
            type="text"
            className="strategie-ligne__libelle"
            placeholder={ligne.direction === "entree" ? "Ex. CA Espagne" : "Ex. Équipe Espagne"}
            value={ligne.libelle}
            maxLength={120}
            aria-label="Libellé"
            onChange={(e) => majLigne(ligne.id, { libelle: e.target.value })}
          />
          <select value={ligne.mode} aria-label="Type de ligne" onChange={(e) => changerMode(ligne, e.target.value as ModeLigne)}>
            <option value="annuel">Montants annuels</option>
            <option value="calcule">Calculée (base × %)</option>
            <option value="ponctuel">Ponctuelle</option>
          </select>
          <button type="button" className="btn-remove" onClick={() => supprimerLigne(ligne.id)} aria-label={`Supprimer ${ligne.libelle || "la ligne"}`}>
            ×
          </button>
        </div>

        {ligne.mode === "annuel" && (
          <>
            <div className="strategie-annees">
              {annees.map((annee) => (
                <label key={annee} className="strategie-champ">
                  <span>{annee}</span>
                  <input
                    type="number"
                    min={0}
                    step={1000}
                    value={ligne.montantsAnnuels?.[String(annee)] ?? ""}
                    onChange={(e) => {
                      const montants = { ...(ligne.montantsAnnuels ?? {}) };
                      const n = nombreSaisi(e.target.value);
                      if (n === null) delete montants[String(annee)];
                      else montants[String(annee)] = n;
                      majLigne(ligne.id, { montantsAnnuels: montants });
                    }}
                  />
                </label>
              ))}
            </div>
            <div className="strategie-ligne__options">
              <label className="strategie-champ">
                <span>Première occurrence</span>
                <DateField value={ligne.dateDebut ?? ""} onChange={(v) => majLigne(ligne.id, { dateDebut: v || null })} effacable={false} />
              </label>
              <label className="strategie-champ">
                <span>Répartition</span>
                <select
                  value={ligne.ponderations ? "saison" : "uniforme"}
                  onChange={(e) => majLigne(ligne.id, { ponderations: e.target.value === "saison" ? repartitionUniforme().map((p) => Math.round(p * 100) / 100) : null })}
                >
                  <option value="uniforme">Uniforme (1/12 par mois)</option>
                  <option value="saison">Saisonnalité</option>
                </select>
              </label>
            </div>
            {ligne.ponderations && (
              <div className="strategie-saison">
                {ligne.ponderations.map((p, i) => (
                  <label key={i} className="strategie-champ">
                    <span>{MOIS_COURTS[i]}</span>
                    <input
                      type="number"
                      min={0}
                      step={0.5}
                      value={p}
                      onChange={(e) => {
                        const poids = [...(ligne.ponderations ?? [])];
                        poids[i] = nombreSaisi(e.target.value) ?? 0;
                        majLigne(ligne.id, { ponderations: poids });
                      }}
                    />
                  </label>
                ))}
                <p className={`strategie-saison__total${Math.abs(total - 100) > 0.1 ? " strategie-saison__total--ko" : ""}`}>
                  Total : {Math.round(total * 100) / 100} % {Math.abs(total - 100) > 0.1 ? "— doit faire 100 %" : ""}
                </p>
              </div>
            )}
            <p className="fiabilite-note">Chaque montant annuel est réparti sur les mois de son année, au jour de la première occurrence (jour 1 à 28). Les mois antérieurs à la première occurrence ne sont pas comptés.</p>
          </>
        )}

        {ligne.mode === "calcule" && (
          <div className="strategie-ligne__options">
            <label className="strategie-champ">
              <span>Base</span>
              <select value={ligne.sourceId ?? ""} onChange={(e) => majLigne(ligne.id, { sourceId: e.target.value || null })}>
                <option value="">Choisir une ligne</option>
                {sourcesPossibles(ligne).map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.libelle || "(sans libellé)"}
                  </option>
                ))}
              </select>
            </label>
            <label className="strategie-champ">
              <span>Coefficient (%)</span>
              <input type="number" min={0} step={0.5} value={ligne.taux ?? ""} onChange={(e) => majLigne(ligne.id, { taux: nombreSaisi(e.target.value) })} />
            </label>
          </div>
        )}

        {ligne.mode === "ponctuel" && (
          <div className="strategie-ligne__options">
            <label className="strategie-champ">
              <span>Date</span>
              <DateField value={ligne.dateDebut ?? ""} onChange={(v) => majLigne(ligne.id, { dateDebut: v || null })} effacable={false} />
            </label>
            <label className="strategie-champ">
              <span>Montant</span>
              <input type="number" min={0} step={1000} value={ligne.montant ?? ""} onChange={(e) => majLigne(ligne.id, { montant: nombreSaisi(e.target.value) })} />
            </label>
          </div>
        )}
      </div>
    );
  };

  const section = (direction: DirectionLigne, titre: string) => (
    <section className="strategie-bloc" aria-label={titre}>
      <div className="strategie-bloc__entete">
        <h4>{titre}</h4>
        <button type="button" className="btn-secondaire" onClick={() => setModele((m) => ({ ...m, lignes: [...m.lignes, nouvelleLigne(direction, dateDepart)] }))}>
          + Ajouter une ligne
        </button>
      </div>
      {modele.lignes.filter((l) => l.direction === direction).map(editeurLigne)}
    </section>
  );

  const basesBfr = modele.lignes.filter((l) => l.direction === "entree" && l.mode === "annuel");
  const kpi = (libelle: string, valeur: string, danger = false) => (
    <div className="strategie-kpi">
      <p className="strategie-kpi__libelle">{libelle}</p>
      <p className={`strategie-kpi__valeur${danger ? " strategie-kpi__valeur--danger" : ""}`}>{valeur}</p>
    </div>
  );

  return (
    <div className="strategie">
      <div className="strategie-entete">
        <button type="button" className="btn-secondaire" onClick={onRetour}>
          ← Retour
        </button>
        {selecteurHorizon}
      </div>

      <section className="strategie-bloc" aria-label="Hypothèses">
        {estScenario ? (
          <input
            type="text"
            className="strategie-titre"
            placeholder="Nom du scénario (ex. Ouverture Espagne)"
            value={modele.nom}
            maxLength={120}
            aria-label="Nom du scénario"
            onChange={(e) => setModele((m) => ({ ...m, nom: e.target.value }))}
          />
        ) : (
          <h3>Activité actuelle</h3>
        )}
        {estScenario ? (
          <>
            <div className="strategie-ligne__options">
              <label className="strategie-scenario__coche">
                <input type="checkbox" checked={modele.actif} onChange={(e) => setModele((m) => ({ ...m, actif: e.target.checked }))} /> Inclus dans la projection
              </label>
              <div className="selecteur" role="radiogroup" aria-label="Statut du scénario">
                {(["planifie", "en_execution"] as const).map((statut) => (
                  <button
                    key={statut}
                    type="button"
                    role="radio"
                    aria-checked={modele.statut === statut}
                    className={`btn-secondaire${modele.statut === statut ? " btn-module--actif" : ""}`}
                    onClick={() => setModele((m) => ({ ...m, statut }))}
                  >
                    {statut === "planifie" ? "Planifié" : "En exécution"}
                  </button>
                ))}
              </div>
            </div>
            <p className="fiabilite-note">{EXPLICATIONS_STATUT[modele.statut]}</p>
          </>
        ) : (
          <p className="fiabilite-note">
            Représentation économique globale de l&apos;entreprise telle qu&apos;elle est aujourd&apos;hui. Jusqu&apos;à 180 jours, Futur fait foi ;
            au-delà, ces hypothèses prennent le relais. Elle est toujours incluse.
          </p>
        )}
      </section>

      {section("entree", "Entrées")}
      {section("sortie", "Sorties")}

      <section className="strategie-bloc" aria-label="BFR">
        <h4>BFR</h4>
        <div className="strategie-ligne__options">
          <label className="strategie-champ">
            <span>Base</span>
            <select
              value={modele.bfr?.sourceId ?? ""}
              onChange={(e) =>
                setModele((m) => ({
                  ...m,
                  bfr: e.target.value ? { sourceId: e.target.value, taux: m.bfr?.taux ?? 0, initial: m.bfr ? m.bfr.initial : estScenario ? 0 : null } : null,
                }))
              }
            >
              <option value="">Pas de BFR</option>
              {basesBfr.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.libelle || "(sans libellé)"}
                </option>
              ))}
            </select>
          </label>
          {modele.bfr && (
            <>
              <label className="strategie-champ">
                <span>BFR / CA (%)</span>
                <input type="number" min={0} max={100} step={0.5} value={modele.bfr.taux} onChange={(e) => setModele((m) => ({ ...m, bfr: m.bfr && { ...m.bfr, taux: nombreSaisi(e.target.value) ?? 0 } }))} />
              </label>
              <label className="strategie-champ">
                <span>BFR initial (€)</span>
                <input
                  type="number"
                  min={0}
                  step={1000}
                  placeholder="Constaté au même taux"
                  value={modele.bfr.initial ?? ""}
                  onChange={(e) => setModele((m) => ({ ...m, bfr: m.bfr && { ...m.bfr, initial: nombreSaisi(e.target.value) } }))}
                />
              </label>
            </>
          )}
        </div>
        <p className="fiabilite-note">
          Seule la variation du BFR touche la trésorerie : un CA qui monte consomme du cash, un CA qui baisse en libère. Laissez le BFR initial vide
          pour une activité existante (constaté au même taux), 0 pour une activité nouvelle.
        </p>
      </section>

      <section className="strategie-bloc" aria-label="Financement">
        <div className="strategie-bloc__entete">
          <h4>Financement</h4>
          <button type="button" className="btn-secondaire" onClick={() => setModele((m) => ({ ...m, emprunts: [...m.emprunts, nouvelEmprunt(dateDepart)] }))}>
            + Ajouter un emprunt
          </button>
        </div>
        {modele.emprunts.map((e) => (
          <div key={e.id} className="strategie-ligne">
            <div className="strategie-ligne__tete">
              <input type="text" className="strategie-ligne__libelle" placeholder="Ex. Emprunt implantation" value={e.libelle} maxLength={120} aria-label="Libellé de l'emprunt" onChange={(ev) => majEmprunt(e.id, { libelle: ev.target.value })} />
              <button type="button" className="btn-remove" aria-label={`Supprimer ${e.libelle || "l'emprunt"}`} onClick={() => setModele((m) => ({ ...m, emprunts: m.emprunts.filter((x) => x.id !== e.id) }))}>
                ×
              </button>
            </div>
            <div className="strategie-ligne__options">
              <label className="strategie-champ">
                <span>Montant (€)</span>
                <input type="number" min={0} step={1000} value={e.montant || ""} onChange={(ev) => majEmprunt(e.id, { montant: nombreSaisi(ev.target.value) ?? 0 })} />
              </label>
              <label className="strategie-champ">
                <span>Versement</span>
                <DateField value={e.dateVersement} onChange={(v) => majEmprunt(e.id, { dateVersement: v })} effacable={false} />
              </label>
              <label className="strategie-champ">
                <span>Taux annuel (%)</span>
                <input type="number" min={0} step={0.1} value={e.tauxAnnuel} onChange={(ev) => majEmprunt(e.id, { tauxAnnuel: nombreSaisi(ev.target.value) ?? 0 })} />
              </label>
              <label className="strategie-champ">
                <span>Durée (mois)</span>
                <input type="number" min={1} max={360} step={1} value={e.dureeMois} onChange={(ev) => majEmprunt(e.id, { dureeMois: Math.round(nombreSaisi(ev.target.value) ?? 0) })} />
              </label>
              <label className="strategie-champ">
                <span>Différé (mois)</span>
                <input type="number" min={0} step={1} value={e.differeMois} onChange={(ev) => majEmprunt(e.id, { differeMois: Math.round(nombreSaisi(ev.target.value) ?? 0) })} />
              </label>
            </div>
          </div>
        ))}
        <p className="fiabilite-note">Taux fixe, échéances mensuelles constantes après le différé (intérêts seuls pendant le différé). Durée différé compris.</p>
      </section>

      {erreur && <p className="fiabilite-alerte">{erreur}</p>}
      <div className="strategie-actions">
        <button type="button" className="btn-add" onClick={enregistrer} disabled={enCours || !accessToken}>
          {enCours ? "Enregistrement…" : "Enregistrer"}
        </button>
        {estScenario && !estNouveau && (
          <button type="button" className="btn-secondaire" onClick={supprimer} disabled={enCours}>
            Supprimer le scénario
          </button>
        )}
      </div>

      {analyse && (
        <section className="strategie-bloc" aria-label="Résultats du scénario">
          <h4>Résultats du scénario</h4>
          <p className="fiabilite-note">
            Comparaison avec l&apos;entreprise sans ce scénario (Activité actuelle et autres scénarios actifs inclus), sur le modèle complet du scénario.
          </p>
          <div className="strategie-kpis">
            {kpi("Besoin cash maximal du projet", formatMontant(analyse.kpis.besoinCashMax), analyse.kpis.besoinCashMax < 0)}
            {kpi("Mois de besoin maximal", libelleMois(analyse.kpis.moisBesoinMax))}
            {kpi("Impact sur le point bas", formatMontant(analyse.kpis.impactPointBas), analyse.kpis.impactPointBas < 0)}
            {kpi("Cash cumulé généré", formatMontant(analyse.kpis.cashCumule), analyse.kpis.cashCumule < 0)}
            {kpi("Dette restante liée au scénario", formatMontant(analyse.kpis.detteRestante))}
            {kpi("Retour au niveau sans projet", analyse.kpis.moisBesoinMax ? libelleMois(analyse.kpis.moisRetour) : "—")}
          </div>
          <StrategieCourbe
            series={[
              { cle: "sans", libelle: "Entreprise sans ce scénario", couleur: "#030a16", pointillee: true, valeurs: analyse.sans.mois },
              { cle: "avec", libelle: "Entreprise avec ce scénario", couleur: "#f02894", valeurs: analyse.avec.mois },
            ]}
          />
        </section>
      )}

      {projectionActivite && !projectionActivite.activiteRenseignee && <p className="fiabilite-alerte strategie-alerte">{AVERTISSEMENT_ACTIVITE}</p>}
    </div>
  );
}
