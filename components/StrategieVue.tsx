"use client";

import { useEffect, useMemo, useState } from "react";
import { formatMontant } from "@/lib/format";
import { FluxDate, HORIZONS_STRATEGIQUES, HorizonStrategique, projectionStrategique } from "@/lib/strategieConsolidation";
import type { ModeleStrategique } from "@/lib/strategieMoteur";
import type { DonneesFutur } from "@/lib/strategieImportFutur";
import { AVERTISSEMENT_ACTIVITE, LIBELLES_HORIZON, libelleMois, nouveauModele } from "@/lib/strategieEcran";
import IconTelechargement from "@/components/IconTelechargement";
import StrategieCourbe from "@/components/StrategieCourbe";
import StrategieFiche from "@/components/StrategieFiche";
import StrategieHistogramme from "@/components/StrategieHistogramme";
import StrategiePnl from "@/components/StrategiePnl";
import { pnlLongTerme } from "@/lib/strategiePnl";
import { alerteIntention } from "@/lib/strategieIntention";
import { composerPnlHybride, ConstatPasse, DonneesFuturPnl, entreesPnlHybride, ReponsePnlConstate } from "@/lib/pnlHybride";
import { anneesProjection, CleIndicateur, indicateursAnnuels } from "@/lib/strategieIndicateurs";

const LIBELLES_INDICATEUR: Record<CleIndicateur, string> = { ca: "CA", ebitda: "EBITDA", cash: "Cash en banque" };
const FORMAT_JOUR_MOIS = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long" });

interface StrategieVueProps {
  accessToken: string | null;
  soldeInitial: number;
  dateDepart: string;
  fluxTactiques: FluxDate[];
  modeles: ModeleStrategique[];
  futur: DonneesFutur;
  futurPnl?: DonneesFuturPnl | null;
  onModelesModifies: () => void;
}

// Vue Long terme (offre Pilotage) : trésorerie TOTALE de l'entreprise à 1 / 3 / 5 ans — Futur
// jusqu'à J+180, puis l'Activité actuelle, plus les scénarios actifs. Pas d'« avec / sans » ici :
// c'est le rôle de la fiche scénario.
export default function StrategieVue({ accessToken, soldeInitial, dateDepart, fluxTactiques, modeles, futur, futurPnl = null, onModelesModifies }: StrategieVueProps) {
  const [horizon, setHorizon] = useState<HorizonStrategique>(60);
  const [ouvert, setOuvert] = useState<ModeleStrategique | null>(null);
  const [courbeVisible, setCourbeVisible] = useState(false);
  const [vueEvolution, setVueEvolution] = useState<"pnl" | "graphiques">("pnl");
  const [indicateur, setIndicateur] = useState<CleIndicateur>("ca");
  const [courbeMensuelle, setCourbeMensuelle] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, setEnCours] = useState<string | null>(null);
  const [exportEnCours, setExportEnCours] = useState(false);
  const [erreurExport, setErreurExport] = useState<string | null>(null);

  // Le message d'un déplacement ne vaut que pour le retour qui le suit.
  useEffect(() => {
    if (ouvert) setMessage(null);
  }, [ouvert]);

  const activite = modeles.find((m) => m.type === "activite");
  const scenarios = modeles.filter((m) => m.type === "scenario");

  const projection = useMemo(
    () => projectionStrategique({ soldeInitial, dateDepart, horizonMois: horizon, fluxTactiques, modeles }),
    [soldeInitial, dateDepart, horizon, fluxTactiques, modeles]
  );
  // Constat du Passé (lecture seule) pour l'année en cours du P&L. Indisponible (offre, axe, réseau) :
  // le P&L reste 100 % Long terme, comme avant.
  const [constat, setConstat] = useState<ConstatPasse | null>(null);
  useEffect(() => {
    setConstat(null);
    if (!accessToken) return;
    let annule = false;
    fetch(`/api/strategique/pnl-constate?dateDepart=${encodeURIComponent(dateDepart)}`, { headers: { Authorization: `Bearer ${accessToken}` } })
      .then((r) => (r.ok ? (r.json() as Promise<ReponsePnlConstate>) : null))
      .then((reponse) => {
        if (!annule && reponse?.disponible) setConstat(reponse.constat);
      })
      .catch((e) => console.error("[strategique] constat du Passé illisible", e));
    return () => {
      annule = true;
    };
  }, [accessToken, dateDepart]);
  const hybride = useMemo(() => entreesPnlHybride(constat, futurPnl, dateDepart), [constat, futurPnl, dateDepart]);

  // P&L : années de l'horizon. Année en cours : mois clos constatés (Passé) + mois restant à courir
  // (Futur) ; années suivantes : hypothèses économiques Long terme intégrales (lib/pnlHybride.ts).
  const pnl = useMemo(() => composerPnlHybride(pnlLongTerme(projection.entreprise, anneesProjection(projection)), hybride), [projection, hybride]);
  // Histogrammes : valeurs LUES sur le P&L (CA, EBITDA) et la projection consolidée (cash).
  const indicateurs = useMemo(() => indicateursAnnuels(projection, pnl), [projection, pnl]);
  const barres = indicateurs.map((i) => ({
    annee: i.annee,
    valeur: i[indicateur],
    infobulle:
      indicateur === "cash"
        ? `${i.annee}, solde au ${FORMAT_JOUR_MOIS.format(new Date(`${i.dateCash}T00:00:00`))}`
        : String(i.annee),
  }));
  const derniere = indicateurs[indicateurs.length - 1];

  // Export Excel d'audit : état AFFICHÉ (modèles enregistrés, scénarios actifs, horizon choisi), calculé
  // par le même moteur (lib/strategieExport.ts). Rien n'est enregistré ni modifié. Librairie Excel
  // chargée au clic seulement, comme l'export de Futur.
  const exporterExcel = async () => {
    setExportEnCours(true);
    setErreurExport(null);
    try {
      const { genererExportLongTerme, nomFichierExportLongTerme } = await import("@/lib/strategieExport");
      const blob = await genererExportLongTerme({ soldeInitial, dateDepart, horizonMois: horizon, fluxTactiques, modeles, hybride });
      const url = URL.createObjectURL(blob);
      const lien = document.createElement("a");
      lien.href = url;
      lien.download = nomFichierExportLongTerme();
      lien.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error("[strategique] export Excel échoué", e);
      setErreurExport("L'export Excel n'a pas pu être généré.");
    } finally {
      setExportEnCours(false);
    }
  };

  const basculer = async (scenario: ModeleStrategique) => {
    if (!accessToken) return;
    setErreur(null);
    setEnCours(scenario.id);
    try {
      const reponse = await fetch(`/api/strategique/${scenario.id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ actif: !scenario.actif }),
      });
      if (!reponse.ok) throw new Error(((await reponse.json().catch(() => ({}))) as { error?: string }).error ?? "Le scénario n'a pas pu être modifié.");
      onModelesModifies();
    } catch (e) {
      setErreur((e as Error).message);
    } finally {
      setEnCours(null);
    }
  };

  const selecteurHorizon = (
    <div className="selecteur" role="radiogroup" aria-label="Horizon">
      {HORIZONS_STRATEGIQUES.map((h) => (
        <button
          key={h}
          type="button"
          role="radio"
          aria-checked={horizon === h}
          className={`btn-secondaire${horizon === h ? " btn-module--actif" : ""}`}
          onClick={() => setHorizon(h)}
        >
          {LIBELLES_HORIZON[h]}
        </button>
      ))}
    </div>
  );

  if (ouvert) {
    return (
      <StrategieFiche
        key={ouvert.id}
        accessToken={accessToken}
        initial={ouvert}
        estNouveau={!modeles.some((m) => m.id === ouvert.id)}
        modeles={modeles}
        soldeInitial={soldeInitial}
        dateDepart={dateDepart}
        fluxTactiques={fluxTactiques}
        horizon={horizon}
        selecteurHorizon={selecteurHorizon}
        futur={ouvert.type === "activite" ? futur : null}
        onRetour={() => setOuvert(null)}
        onEnregistre={() => {
          onModelesModifies();
          setOuvert(null);
        }}
        onDeplace={(texte) => {
          onModelesModifies();
          setOuvert(null);
          setMessage(texte);
        }}
      />
    );
  }

  const { kpis } = projection;
  const kpi = (libelle: string, valeur: string, danger = false, sousValeur?: string) => (
    <div className="strategie-kpi">
      <p className="strategie-kpi__libelle">{libelle}</p>
      <p className={`strategie-kpi__valeur${danger ? " strategie-kpi__valeur--danger" : ""}`}>{valeur}</p>
      {sousValeur && <p className="strategie-kpi__sous">{sousValeur}</p>}
    </div>
  );

  return (
    <div className="strategie">
      <div className="strategie-entete">
        <div>
          <h3>Trésorerie de l&apos;entreprise à {LIBELLES_HORIZON[horizon]}</h3>
          <p className="fiabilite-note">
            Futur jusqu&apos;au {libelleJour(projection.frontiere)}, puis l&apos;Activité actuelle — plus les scénarios cochés.
          </p>
        </div>
        {/* Export d'audit dans l'en-tête : visible même quand l'évolution est repliée (un seul bouton). */}
        <div className="strategie-entete__actions">
          {selecteurHorizon}
          <button type="button" className="btn-secondaire btn-export" onClick={exporterExcel} disabled={exportEnCours}>
            {exportEnCours ? "Export…" : "Exporter Excel"} <IconTelechargement />
          </button>
        </div>
      </div>
      {erreurExport && <p className="fiabilite-alerte">{erreurExport}</p>}

      {!projection.activiteRenseignee && <p className="fiabilite-alerte strategie-alerte">{AVERTISSEMENT_ACTIVITE}</p>}
      {projection.anomalies.length > 0 && (
        <div className="fiabilite-alerte" role="status">
          {projection.anomalies.map((a, i) => (
            <p key={i}>
              {modeles.find((m) => m.id === a.modeleId)?.nom ?? "Modèle"} — {a.message}
            </p>
          ))}
        </div>
      )}

      <div className="strategie-kpis">
        {kpi("Trésorerie minimale projetée", formatMontant(kpis.tresorerieMin), kpis.tresorerieMin < 0, `fin ${libelleMois(kpis.moisPointBas)}`)}
        {kpi("Besoin de financement maximal", formatMontant(kpis.besoinFinancementMax), kpis.besoinFinancementMax > 0)}
        {kpi("Trésorerie en fin d'horizon", formatMontant(kpis.tresorerieFin), kpis.tresorerieFin < 0)}
        {kpi("CA des 12 derniers mois", formatMontant(kpis.caAnnuelFinal))}
        {kpi("BFR projeté", formatMontant(kpis.bfrFinal))}
        {kpi("Dette restante", formatMontant(kpis.detteRestante))}
      </div>

      <div>
        <button type="button" className="btn-secondaire" onClick={() => setCourbeVisible((v) => !v)} aria-expanded={courbeVisible}>
          {courbeVisible ? "Masquer l'évolution" : "Voir l'évolution"}
        </button>
        {courbeVisible && (
          <div className="strategie-evolution">
            <div className="selecteur" role="radiogroup" aria-label="Vue de l'évolution">
                {(
                  [
                    ["pnl", "P&L annuel"],
                    ["graphiques", "Graphiques"],
                  ] as const
                ).map(([cle, texte]) => (
                  <button key={cle} type="button" role="radio" aria-checked={vueEvolution === cle} className={`btn-secondaire${vueEvolution === cle ? " btn-module--actif" : ""}`} onClick={() => setVueEvolution(cle)}>
                    {texte}
                  </button>
                ))}
            </div>
            {vueEvolution === "pnl" ? (
              <StrategiePnl pnl={pnl} anneesMarquees={hybride ? [hybride.annee] : []} limites={hybride?.limites ?? []} />
            ) : (
              <div className="strategie-graphiques">
                <div className="selecteur" role="radiogroup" aria-label="Indicateur">
                  {(Object.keys(LIBELLES_INDICATEUR) as CleIndicateur[]).map((cle) => (
                    <button key={cle} type="button" role="radio" aria-checked={indicateur === cle} className={`btn-secondaire${indicateur === cle ? " btn-module--actif" : ""}`} onClick={() => setIndicateur(cle)}>
                      {LIBELLES_INDICATEUR[cle]}
                    </button>
                  ))}
                </div>
                <StrategieHistogramme barres={barres} libelle={LIBELLES_INDICATEUR[indicateur]} />
                <p className="strategie-pnl__note">
                  {indicateur === "cash"
                    ? `Trésorerie projetée en fin d'année (Futur jusqu'à J+180, puis les hypothèses).${derniere && !derniere.anneeComplete ? ` ${derniere.annee} : dernier solde disponible, au ${FORMAT_JOUR_MOIS.format(new Date(`${derniere.dateCash}T00:00:00`))} ${derniere.annee}.` : ""}`
                    : "Mêmes chiffres que le P&L annuel : Activité actuelle et scénarios actifs."}
                </p>
                <div>
                  <button type="button" className="strategie-lien" aria-expanded={courbeMensuelle} onClick={() => setCourbeMensuelle((v) => !v)}>
                    {courbeMensuelle ? "Masquer la courbe mensuelle de trésorerie" : "Voir la courbe mensuelle de trésorerie"}
                  </button>
                  {courbeMensuelle && (
                    <div className="strategie-courbe">
                      <StrategieCourbe series={[{ cle: "total", libelle: "Trésorerie", couleur: "#f02894", valeurs: projection.mois }]} />
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <section className="strategie-bloc" aria-label="Activité actuelle">
        <div className="strategie-bloc__entete">
          <h4>Activité actuelle</h4>
          <button type="button" className="btn-secondaire" onClick={() => setOuvert(activite ?? nouveauModele("activite", 0))}>
            {activite ? "Modifier" : "Renseigner"}
          </button>
        </div>
        <p className="fiabilite-note">
          Socle permanent, toujours inclus : il prend le relais de Futur au-delà de 180 jours.
          {activite ? ` ${activite.lignes.length} ligne${activite.lignes.length > 1 ? "s" : ""}.` : " Pas encore renseignée."}
        </p>
      </section>

      <section className="strategie-bloc" aria-label="Scénarios">
        <div className="strategie-bloc__entete">
          <h4>Scénarios</h4>
          <button type="button" className="btn-secondaire" onClick={() => setOuvert(nouveauModele("scenario", scenarios.length + 1))}>
            + Nouveau scénario
          </button>
        </div>
        {erreur && <p className="fiabilite-alerte">{erreur}</p>}
        {message && (
          <p className="fiabilite-note" role="status">
            {message}
          </p>
        )}
        {scenarios.length === 0 ? (
          <p className="fiabilite-note">Aucun scénario. Un scénario représente un projet ou une décision : ouverture d&apos;un pays, nouveau produit, recrutement…</p>
        ) : (
          <ul className="strategie-scenarios">
            {scenarios.map((s) => (
              <li key={s.id} className="strategie-scenario">
                <label className="strategie-scenario__coche">
                  <input type="checkbox" checked={s.actif} disabled={enCours === s.id || !accessToken} onChange={() => basculer(s)} />
                  <span className="visuellement-masque">{s.actif ? "Retirer de la projection" : "Ajouter à la projection"}</span>
                </label>
                <button type="button" className="strategie-scenario__nom" onClick={() => setOuvert(s)}>
                  {s.nom}
                </button>
                <span className="strategie-scenario__statut">
                  {s.actif ? "Actif" : "Inactif"}
                  {s.dateEffet && ` · effet ${libelleMois(s.dateEffet.slice(0, 7))}`}
                  {activite && s.lignes.some((l) => alerteIntention(l, activite)) && " · ligne à vérifier"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function libelleJour(date: string): string {
  return new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric" }).format(new Date(`${date}T00:00:00`));
}
