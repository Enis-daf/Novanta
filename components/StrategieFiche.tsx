"use client";

import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import BarreRecherche from "@/components/BarreRecherche";
import DateField from "@/components/DateField";
import StrategieCourbe from "@/components/StrategieCourbe";
import StrategiePnl from "@/components/StrategiePnl";
import StrategieSources, { FormeSelection, formeDe } from "@/components/StrategieSources";
import { useGardeModifications } from "@/components/StrategieGarde";
import { formatMontant } from "@/lib/format";
import { repartitionUniforme, totalPonderations } from "@/lib/saisonnalite";
import { analyserScenario, FluxDate, projectionStrategique, RubriqueImpact } from "@/lib/strategieConsolidation";
import { validerModele } from "@/lib/strategieApi";
import { ecartPnl, effetsSurActivite, pnlLongTerme } from "@/lib/strategiePnl";
import { GROUPES_ETAGE, LIBELLE_A_CLASSER } from "@/lib/futurPnl";
import {
  aRepartition,
  CibleCa,
  cibleDe,
  croissanceDepuisSaisie,
  estLigneCa,
  DirectionLigne,
  EtageLongTerme,
  EmpruntStrategique,
  LigneStrategique,
  ModeleStrategique,
  ModeLigne,
  montantsCroissance,
} from "@/lib/strategieMoteur";
import {
  convertirSources,
  empreinteSource,
  etatFutur,
  memeOrigine,
  modeleLieAFutur,
  resumeSource,
  sourcesFutur,
  type CleOrigine,
  type DonneesFutur,
} from "@/lib/strategieImportFutur";
import { analyserTransfert, selectionInitiale } from "@/lib/strategieTransfert";
import { alerteIntention, conversionEnModification } from "@/lib/strategieIntention";
import { filtrerLignes, libelleResultats, lignesMaintenues, rubriqueRepliee } from "@/lib/strategieRecherche";
import { anneesSaisie, AVERTISSEMENT_ACTIVITE, EXPLICATION_SCENARIO, explicationCalculee, explicationDateEffet, explicationIntention, libelleMois, nouvelEmprunt, nouvelleLigne } from "@/lib/strategieEcran";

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
  // Lignes déplacées vers un autre modèle (déjà enregistré) : message de confirmation.
  onDeplace: (message: string) => void;
  // Charges fixes et rentrées régulières de Futur : point de départ de l'Activité actuelle.
  futur?: DonneesFutur | null;
}

const MOIS_COURTS = ["Janv.", "Févr.", "Mars", "Avr.", "Mai", "Juin", "Juil.", "Août", "Sept.", "Oct.", "Nov.", "Déc."];

const LIBELLES_RUBRIQUES: Record<RubriqueImpact, string> = {
  caAdditionnel: "CA additionnel",
  autresEntrees: "Autres entrées du scénario",
  entreesExistantes: "Effet induit sur les entrées existantes",
  chargesExistantes: "Impact sur les charges existantes",
  chargesSpecifiques: "Charges spécifiques au scénario",
  bfr: "Variation de BFR",
  financement: "Financement du scénario",
};

function nombreSaisi(valeur: string): number | null {
  if (valeur.trim() === "") return null;
  const n = Number(valeur.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function ajouterRetrait(retirees: CleOrigine[] | undefined, cle: CleOrigine): CleOrigine[] {
  const liste = retirees ?? [];
  return liste.some((r) => memeOrigine(r, cle)) ? liste : [...liste, { type: cle.type, id: cle.id }];
}

function libelleLigne(l: LigneStrategique): string {
  return l.libelle.trim() || "(sans libellé)";
}

// Fiche d'un scénario (ou de l'Activité actuelle) : hypothèses, entrées, sorties, BFR,
// financement — puis, pour un scénario seulement, ses résultats propres (avec / sans ce scénario,
// les autres scénarios actifs restant inclus) et la décomposition de son impact économique.
export default function StrategieFiche(props: StrategieFicheProps) {
  const { accessToken, estNouveau, modeles, soldeInitial, dateDepart, fluxTactiques, horizon, selecteurHorizon, onRetour, onEnregistre, onDeplace } = props;
  // Scénario : chaque ligne de CA dit explicitement si elle est une nouvelle source ou modifie un CA
  // existant. Une ligne enregistrée avant ce choix est présentée telle que le moteur la calcule déjà
  // (lib/strategieMoteur.ts::cibleDe) — rien ne change tant qu'on ne la modifie pas.
  const initial = useMemo<ModeleStrategique>(() => {
    if (props.initial.type !== "scenario") return props.initial;
    const lignesActivite = modeles.find((m) => m.type === "activite")?.lignes ?? [];
    return {
      ...props.initial,
      lignes: props.initial.lignes.map((l) => (estLigneCa(l) && l.mode !== "ponctuel" && l.cible === null ? { ...l, cible: cibleDe(l, lignesActivite) ?? "aucune" } : l)),
    };
  }, [props.initial, modeles]);
  const anneesImport = useMemo(() => anneesSaisie(dateDepart), [dateDepart]);
  // Activité actuelle : reprise des charges fixes et rentrées régulières de Futur
  // (lib/strategieImportFutur.ts). Modèle vide → prérempli ; modèle déjà repris → les nouveautés de
  // Futur sont ajoutées d'office (à enregistrer ou à retirer). Modèle saisi à la main avant la
  // reprise : rien d'office, « Actualiser depuis Futur » propose (jamais de doublon silencieux).
  const [modele, setModele] = useState<ModeleStrategique>(() => {
    const futur = props.futur;
    if (initial.type !== "activite" || !futur) return initial;
    const options = { dateDepart, annees: anneesImport, nouvelId: () => crypto.randomUUID() };
    if (initial.lignes.length === 0 && !modeleLieAFutur(initial)) {
      return { ...initial, lignes: convertirSources(sourcesFutur(futur), { ...options, donnees: futur, lignesExistantes: [] }).lignes };
    }
    if (modeleLieAFutur(initial)) return { ...initial, lignes: [...initial.lignes, ...etatFutur(initial, futur, options).nouvelles] };
    return initial;
  });
  const [actualisation, setActualisation] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, setEnCours] = useState(false);
  const [formes, setFormes] = useState<Record<string, FormeSelection>>({});
  const [aFocaliser, setAFocaliser] = useState<string | null>(null);
  const [remplacement, setRemplacement] = useState<{ ligneId: string; message: string; appliquer: () => void } | null>(null);
  // Rubriques Entrées / Sorties repliées : purement visuel (le contenu reste monté, rien ne change).
  const [replies, setReplies] = useState<Set<DirectionLigne>>(new Set());
  const [dateLigneOuverte, setDateLigneOuverte] = useState<Set<string>>(new Set());
  // Recherche dans les Entrées et Sorties : filtre STRICTEMENT visuel (lib/strategieRecherche.ts).
  // Le modèle complet reste la seule source du calcul, de l'enregistrement et de l'export ; les
  // lignes masquées restent montées (aucune saisie perdue). Pendant une recherche, le repliement
  // vit dans `repliesRecherche` : la préférence `replies` n'est jamais touchée et revient intacte.
  // Réinitialisée au changement de modèle (la fiche est remontée : clé = identifiant du modèle).
  const [recherche, setRecherche] = useState("");
  const [repliesRecherche, setRepliesRecherche] = useState<Set<DirectionLigne>>(new Set());
  const maintenuesRef = useRef<ReturnType<typeof lignesMaintenues>>({ requete: "", lignes: [], ids: new Set() });
  // « Déplacer vers… » : ligne d'origine, destination choisie, lignes cochées.
  const [deplacement, setDeplacement] = useState<{ ligneId: string; destination: string | null; selection: string[] } | null>(null);
  const [enDeplacement, setEnDeplacement] = useState(false);
  const [erreurDeplacement, setErreurDeplacement] = useState<string | null>(null);
  const annees = useMemo(() => anneesSaisie(dateDepart), [dateDepart]);
  const estScenario = modele.type === "scenario";
  // Lignes des autres modèles (bases conservées après un déplacement) : libellé + provenance.
  const lignesAilleurs = useMemo(() => {
    const m = new Map<string, string>();
    for (const autre of modeles) {
      if (autre.id === modele.id) continue;
      const ou = autre.type === "activite" ? "Activité actuelle" : `scénario « ${autre.nom.trim() || "sans nom"} »${autre.actif ? "" : " (inactif)"}`;
      for (const l of autre.lignes) m.set(l.id, `${libelleLigne(l)} — ${ou}`);
    }
    return m;
  }, [modeles, modele.id]);
  const activite = useMemo(() => modeles.find((m) => m.type === "activite" && m.id !== modele.id) ?? null, [modeles, modele.id]);

  const modifie = useMemo(() => JSON.stringify(modele) !== JSON.stringify(initial), [modele, initial]);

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
  // P&L avec / sans ce scénario, en années entières (hypothèses économiques, sans frontière).
  const pnlEcart = useMemo(() => {
    if (!analyse) return null;
    const annees = [...new Set(analyse.avec.mois.map((m) => Number(m.cle.slice(0, 4))))];
    return ecartPnl(pnlLongTerme(analyse.avec.entreprise, annees), pnlLongTerme(analyse.sans.entreprise, annees));
  }, [analyse]);
  // Effets du scénario sur l'Activité actuelle, recalculés avec / sans (années entières).
  const effets = useMemo(() => (analyse && pnlEcart ? effetsSurActivite(analyse.avec.entreprise, analyse.sans.entreprise, modele.id, pnlEcart.annees) : null), [analyse, pnlEcart, modele.id]);
  const anomalies = (analyse?.avec.anomalies ?? projectionActivite?.anomalies ?? []).filter((a) => a.modeleId === modele.id);

  const sauvegarder = async (): Promise<boolean> => {
    const validation = validerModele(modele, activite, modeles);
    if (!validation.ok) {
      setErreur(validation.erreur);
      return false;
    }
    if (!accessToken) return false;
    setErreur(null);
    setEnCours(true);
    try {
      const reponse = await fetch("/api/strategique", {
        method: "PUT",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(validation.valeur),
      });
      if (!reponse.ok) throw new Error(((await reponse.json().catch(() => ({}))) as { error?: string }).error ?? "Le modèle n'a pas pu être enregistré.");
      return true;
    } catch (e) {
      setErreur((e as Error).message);
      return false;
    } finally {
      setEnCours(false);
    }
  };

  const { demanderSortie, libererHistorique, dialogue } = useGardeModifications({
    modifie,
    enregistrer: async () => {
      const ok = await sauvegarder();
      if (ok) onEnregistre();
      return ok;
    },
  });

  const enregistrer = async () => {
    if (await sauvegarder()) {
      libererHistorique();
      onEnregistre();
    }
  };

  // Nouvelle ligne : focus sur son libellé, défilement jusqu'à elle.
  useEffect(() => {
    if (!aFocaliser) return;
    const champ = document.getElementById(`ligne-${aFocaliser}`);
    if (champ) {
      champ.scrollIntoView({ block: "center", behavior: "smooth" });
      (champ as HTMLInputElement).focus({ preventScroll: true });
    }
    setAFocaliser(null);
  }, [aFocaliser]);

  const majLigne = (id: string, maj: Partial<LigneStrategique>) =>
    setModele((m) => ({ ...m, lignes: m.lignes.map((l) => (l.id === id ? { ...l, ...maj } : l)) }));
  const majEmprunt = (id: string, maj: Partial<EmpruntStrategique>) =>
    setModele((m) => ({ ...m, emprunts: m.emprunts.map((e) => (e.id === id ? { ...e, ...maj } : e)) }));

  /** Ce qui empêche de supprimer une ligne (jamais de bascule silencieuse d'une référence). */
  const usagesLigne = (id: string): string[] => {
    const usages: string[] = [];
    for (const l of modele.lignes) {
      if (l.id === id) continue;
      if (l.repartitionRef === id) usages.push(`répartition de « ${libelleLigne(l)} »`);
      if (l.sources?.perimetre === "modele" && l.sources.type === "lignes" && l.sources.ids.includes(id)) usages.push(`base de « ${libelleLigne(l)} »`);
    }
    if (modele.bfr?.sources.type === "lignes" && modele.bfr.sources.ids.includes(id)) usages.push("base du BFR");
    // Autres modèles de la société (Activité actuelle ou scénarios, actifs ou non) qui s'appuient sur elle.
    for (const s of modeles) {
      if (s.id === modele.id) continue;
      const utilise =
        s.lignes.some(
          (l) =>
            l.repartitionRef === id ||
            (l.sources?.type === "lignes" && l.sources.ids.includes(id)) ||
            (l.cible && l.cible !== "aucune" && l.cible.type === "lignes" && l.cible.ids.includes(id))
        ) ||
        (s.bfr?.sources.type === "lignes" && s.bfr.sources.ids.includes(id));
      if (utilise) usages.push(s.type === "activite" ? "base dans l'Activité actuelle" : `base dans le scénario « ${s.nom} »`);
    }
    return usages;
  };

  const supprimerLigne = (ligne: LigneStrategique) => {
    const usages = usagesLigne(ligne.id);
    if (usages.length > 0) {
      setErreur(`« ${libelleLigne(ligne)} » ne peut pas être supprimée : elle sert de ${usages.join(", ")}. Modifiez d'abord ${usages.length > 1 ? "ces lignes" : "cette ligne"}.`);
      return;
    }
    setErreur(null);
    setModele((m) => ({
      ...m,
      lignes: m.lignes.filter((l) => l.id !== ligne.id),
      // Retirée du Long terme : jamais recréée d'office depuis Futur.
      ...(ligne.origine ? { originesRetirees: ajouterRetrait(m.originesRetirees, ligne.origine) } : {}),
    }));
  };

  const ajouterLigne = (direction: DirectionLigne) => {
    setReplies((r) => {
      const n = new Set(r);
      n.delete(direction);
      return n;
    });
    const ligne = { ...nouvelleLigne(direction, dateDepart), ...(estScenario ? { cible: "aucune" as const } : {}) };
    setModele((m) => ({ ...m, lignes: [...m.lignes, ligne] }));
    setAFocaliser(ligne.id);
  };

  const ajouterEmprunt = () => {
    const emprunt = nouvelEmprunt(dateDepart);
    setModele((m) => ({ ...m, emprunts: [...m.emprunts, emprunt] }));
    setAFocaliser(emprunt.id);
  };

  const changerMode = (ligne: LigneStrategique, mode: ModeLigne) => {
    const usages = usagesLigne(ligne.id).filter((u) => u.startsWith("répartition"));
    if (mode === "ponctuel" && usages.length > 0) {
      setErreur(`« ${libelleLigne(ligne)} » sert de ${usages.join(", ")} : elle doit garder une répartition mensuelle.`);
      return;
    }
    setErreur(null);
    const reparti = mode === "annuel";
    majLigne(ligne.id, {
      mode,
      dateDebut: mode === "calcule" ? null : ligne.dateDebut ?? nouvelleLigne(ligne.direction, dateDepart).dateDebut,
      dateFin: reparti ? ligne.dateFin : null,
      modeMontants: reparti ? ligne.modeMontants : "saisie",
      montantsAnnuels: reparti ? ligne.montantsAnnuels ?? {} : null,
      croissance: reparti ? ligne.croissance : null,
      ponderations: reparti ? ligne.ponderations : null,
      repartitionRef: reparti ? ligne.repartitionRef : null,
      montant: mode === "ponctuel" ? ligne.montant ?? 0 : null,
      sources: mode === "calcule" ? ligne.sources : null,
      taux: mode === "calcule" ? ligne.taux ?? 0 : null,
      decalage: "meme_periode",
      repartition: mode === "calcule" ? "variable" : null,
      montantInitial: null,
      ...(mode === "ponctuel" && ligne.cible !== null ? { cible: "aucune" as const } : {}),
    });
  };

  const changerModeMontants = (ligne: LigneStrategique, cible: "saisie" | "croissance") => {
    if (cible === ligne.modeMontants) return;
    if (cible === "saisie") {
      // Croissance → saisie : les montants calculés deviennent les montants saisis (aucune perte).
      const calcules = ligne.croissance ? montantsCroissance(ligne.croissance, annees[annees.length - 1]) : {};
      const montants = Object.fromEntries(annees.filter((a) => String(a) in calcules).map((a) => [String(a), calcules[String(a)]]));
      majLigne(ligne.id, { modeMontants: "saisie", montantsAnnuels: montants });
      return;
    }
    const saisis = ligne.montantsAnnuels ?? {};
    const implicite = croissanceDepuisSaisie(saisis, annees);
    if (implicite) {
      majLigne(ligne.id, { modeMontants: "croissance", croissance: implicite });
      return;
    }
    const reference = annees.find((a) => typeof saisis[String(a)] === "number") ?? annees[0];
    const croissance = { anneeReference: reference, montantReference: saisis[String(reference)] ?? 0, mode: "composee" as const, taux: Object.fromEntries(annees.filter((a) => a > reference).map((a) => [String(a), 0])) };
    const appliquer = () => majLigne(ligne.id, { modeMontants: "croissance", croissance });
    if (Object.keys(saisis).length === 0) appliquer();
    else
      setRemplacement({
        ligneId: ligne.id,
        message: `Les montants saisis ne suivent pas une croissance régulière : ils seront remplacés par ${formatMontant(croissance.montantReference)} en ${reference}, puis une croissance de 0 % à ajuster.`,
        appliquer,
      });
  };

  const changerRepartition = (ligne: LigneStrategique, choix: string) => {
    if (choix === "uniforme") majLigne(ligne.id, { ponderations: null, repartitionRef: null });
    else if (choix === "personnalisee") {
      // Depuis une référence : on part de ses poids actuels, jamais d'un uniforme silencieux.
      const ref = ligne.repartitionRef ? modele.lignes.find((l) => l.id === ligne.repartitionRef) : null;
      const depart = ref?.ponderations ?? ligne.ponderations ?? repartitionUniforme().map((p) => Math.round(p * 100) / 100);
      majLigne(ligne.id, { ponderations: [...depart], repartitionRef: null });
    } else majLigne(ligne.id, { ponderations: null, repartitionRef: choix });
  };

  const editeurRepartition = (ligne: LigneStrategique) => {
    const total = ligne.ponderations ? totalPonderations(ligne.ponderations) : 100;
    const references = modele.lignes.filter((l) => l.id !== ligne.id && aRepartition(l));
    const valeur = ligne.repartitionRef ?? (ligne.ponderations ? "personnalisee" : "uniforme");
    return (
      <>
        <div className="strategie-ligne__options">
          <label className="strategie-champ">
            <span>Première occurrence</span>
            <DateField value={ligne.dateDebut ?? ""} onChange={(v) => majLigne(ligne.id, { dateDebut: v || null })} effacable={false} />
          </label>
          <label className="strategie-champ">
            <span>Jusqu&apos;au</span>
            <DateField value={ligne.dateFin ?? ""} onChange={(v) => majLigne(ligne.id, { dateFin: v || null })} />
          </label>
          <label className="strategie-champ">
            <span>Répartition mensuelle</span>
            <select value={valeur} onChange={(e) => changerRepartition(ligne, e.target.value)}>
              <option value="uniforme">Uniforme (1/12 par mois)</option>
              <option value="personnalisee">Personnalisée</option>
              {ligne.repartitionRef && !references.some((l) => l.id === ligne.repartitionRef) && (
                <option value={ligne.repartitionRef}>{`Identique à ${lignesAilleurs.get(ligne.repartitionRef) ?? "une ligne introuvable"}`}</option>
              )}
              {references.length > 0 && (
                <optgroup label="Identique à">
                  {references.map((l) => (
                    <option key={l.id} value={l.id}>
                      {libelleLigne(l)}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
        </div>
        {ligne.repartitionRef && (
          <p className="fiabilite-note">Suit la répartition de « {(() => { const r = modele.lignes.find((l) => l.id === ligne.repartitionRef); return r ? libelleLigne(r) : lignesAilleurs.get(ligne.repartitionRef) ?? "ligne introuvable"; })()} » : si elle change, celle-ci change aussi. Le montant annuel ne change pas.</p>
        )}
        {ligne.ponderations && !ligne.repartitionRef && (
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
      </>
    );
  };

  const editeurMontants = (ligne: LigneStrategique) => {
    const signe = estScenario ? undefined : 0;
    if (ligne.modeMontants === "croissance" && ligne.croissance) {
      const c = ligne.croissance;
      const calcules = montantsCroissance(c, annees[annees.length - 1]);
      const majCroissance = (maj: Partial<typeof c>) => majLigne(ligne.id, { croissance: { ...c, ...maj } });
      const suivantes = annees.filter((a) => a > c.anneeReference);
      return (
        <>
          <div className="strategie-ligne__options">
            <label className="strategie-champ">
              <span>Année de référence</span>
              <select value={c.anneeReference} onChange={(e) => majCroissance({ anneeReference: Number(e.target.value) })}>
                {annees.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>
            <label className="strategie-champ">
              <span>Montant de référence (€)</span>
              <input type="number" min={signe} step={1000} value={c.montantReference} onChange={(e) => majCroissance({ montantReference: nombreSaisi(e.target.value) ?? 0 })} />
            </label>
            <label className="strategie-champ">
              <span>Croissance</span>
              <select value={c.mode} onChange={(e) => majCroissance({ mode: e.target.value as typeof c.mode })}>
                <option value="composee">Par rapport à l&apos;année précédente</option>
                <option value="base_fixe">Par rapport à l&apos;année de référence</option>
              </select>
            </label>
            <label className="strategie-champ">
              <span>Même taux chaque année (%)</span>
              <input
                type="number"
                step={0.5}
                placeholder="Ex. 10"
                onChange={(e) => {
                  const t = nombreSaisi(e.target.value);
                  if (t !== null) majCroissance({ taux: Object.fromEntries(suivantes.map((a) => [String(a), t])) });
                }}
              />
            </label>
          </div>
          <div className="strategie-annees">
            {annees.map((annee) => (
              <div key={annee} className="strategie-champ">
                <span>{annee}</span>
                {annee > c.anneeReference ? (
                  <input
                    type="number"
                    step={0.5}
                    aria-label={`Croissance ${annee} (%)`}
                    value={c.taux[String(annee)] ?? ""}
                    placeholder="0 %"
                    onChange={(e) => {
                      const taux = { ...c.taux };
                      const n = nombreSaisi(e.target.value);
                      if (n === null) delete taux[String(annee)];
                      else taux[String(annee)] = n;
                      majCroissance({ taux });
                    }}
                  />
                ) : (
                  <span className="strategie-annees__repere">{annee === c.anneeReference ? "Référence" : "—"}</span>
                )}
                <span className="strategie-annees__calcule">{annee >= c.anneeReference ? formatMontant(calcules[String(annee)] ?? 0) : "0 €"}</span>
              </div>
            ))}
          </div>
          <p className="fiabilite-note">
            {c.mode === "composee"
              ? "Chaque taux s'applique au montant de l'année précédente (croissance composée)."
              : "Chaque taux s'applique au montant de l'année de référence (base fixe) : +10 % puis +20 % donnent 110 % puis 120 % de la référence."}{" "}
            Les taux négatifs sont acceptés.
          </p>
        </>
      );
    }
    return (
      <div className="strategie-annees">
        {annees.map((annee) => (
          <label key={annee} className="strategie-champ">
            <span>{annee}</span>
            <input
              type="number"
              min={signe}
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
    );
  };

  // Ligne calculée : deux paramètres indépendants (répartition, début de l'impact) et, en année
  // suivante, le récurrent cumulé, toujours explicite. Une ligne enregistrée avant ce choix garde son
  // calcul d'origine tant que l'utilisateur ne choisit pas une répartition.
  const majCalcul = (ligne: LigneStrategique, choix: { repartition?: "variable" | "lissee"; debut?: "immediat" | "annee_suivante"; cumul?: boolean }) => {
    const debut = choix.debut ?? (ligne.decalage === "meme_periode" ? "immediat" : "annee_suivante");
    const cumul = debut === "annee_suivante" && (choix.cumul ?? ligne.decalage === "recurrent");
    const decalage = debut === "immediat" ? "meme_periode" : cumul ? "recurrent" : "annee_suivante";
    const repartition = cumul ? "lissee" : choix.repartition ?? ligne.repartition ?? (ligne.decalage === "meme_periode" ? "variable" : "lissee");
    const anneeDefaut = `${dateDepart.slice(0, 4)}-01-01`;
    majLigne(ligne.id, {
      decalage,
      repartition,
      dateDebut: decalage === "meme_periode" ? null : ligne.repartition !== null && ligne.dateDebut ? ligne.dateDebut : anneeDefaut,
      dateFin: decalage === "meme_periode" ? null : ligne.dateFin,
      ponderations: null,
      repartitionRef: null,
      montantInitial: decalage === "recurrent" ? ligne.montantInitial ?? 0 : null,
    });
  };

  const libelleBase = (ligne: LigneStrategique): string => {
    const sel = ligne.sources;
    if (!sel) return "de la base";
    if (sel.type === "ca_total") return sel.perimetre === "activite" ? "du CA total de référence" : "du CA total";
    const lignes = sel.perimetre === "activite" ? activite?.lignes ?? [] : modele.lignes;
    if (sel.ids.length === 1) return `de « ${libelleLigne(lignes.find((l) => l.id === sel.ids[0]) ?? ligne)} »`;
    return "des lignes de base";
  };

  const editeurCalcule = (ligne: LigneStrategique) => {
    const forme = formes[ligne.id] ?? formeDe(ligne.sources);
    const ancienne = ligne.repartition === null && ligne.decalage !== "meme_periode";
    const repartition = ligne.repartition ?? (ligne.decalage === "meme_periode" ? "variable" : null);
    const debut = ligne.decalage === "meme_periode" ? "immediat" : "annee_suivante";
    const cumul = ligne.decalage === "recurrent";
    const choix = <T extends string>(groupe: string, valeur: T | null, options: readonly (readonly [T, string, boolean?])[], changer: (v: T) => void) => (
      <div className="selecteur" role="radiogroup" aria-label={groupe}>
        {options.map(([cle, texte, desactive]) => (
          <button key={cle} type="button" role="radio" aria-checked={valeur === cle} disabled={desactive} className={`btn-secondaire${valeur === cle ? " btn-module--actif" : ""}`} onClick={() => changer(cle)}>
            {texte}
          </button>
        ))}
      </div>
    );
    return (
      <>
        <StrategieSources
          id={`sources-${ligne.id}`}
          selection={ligne.sources}
          forme={forme}
          onForme={(f) => setFormes((x) => ({ ...x, [ligne.id]: f }))}
          onChange={(sources) => majLigne(ligne.id, { sources })}
          lignesModele={modele.lignes.filter((l) => l.id !== ligne.id)}
          lignesActivite={estScenario ? activite?.lignes ?? [] : null}
          estActivite={!estScenario}
          externes={lignesAilleurs}
        />
        <div className="strategie-ligne__options">
          <label className="strategie-champ">
            <span>Coefficient (%)</span>
            <input type="number" min={estScenario ? undefined : 0} step={0.5} value={ligne.taux ?? ""} onChange={(e) => majLigne(ligne.id, { taux: nombreSaisi(e.target.value) })} />
          </label>
          <div className="strategie-champ">
            <span>Répartition</span>
            {choix(
              "Répartition",
              repartition,
              [
                ["variable", "Variable", cumul],
                ["lissee", "Lissée"],
              ] as const,
              (v) => majCalcul(ligne, { repartition: v })
            )}
          </div>
          <div className="strategie-champ">
            <span>Début de l&apos;impact</span>
            {choix(
              "Début de l'impact",
              debut,
              [
                ["immediat", "Immédiat"],
                ["annee_suivante", "À partir de l'année suivante"],
              ] as const,
              (v) => majCalcul(ligne, { debut: v })
            )}
          </div>
        </div>
        {debut === "annee_suivante" && (
          <div className="strategie-ligne__options">
            <label className="strategie-sources__case">
              <input type="checkbox" checked={cumul} onChange={(e) => majCalcul(ligne, { cumul: e.target.checked })} />
              Le montant s&apos;ajoute chaque année (récurrent acquis)
            </label>
            {cumul && (
              <>
                <label className="strategie-champ">
                  <span>Récurrent déjà acquis (€/an)</span>
                  <input type="number" min={estScenario ? undefined : 0} step={1000} value={ligne.montantInitial ?? ""} onChange={(e) => majLigne(ligne.id, { montantInitial: nombreSaisi(e.target.value) })} />
                </label>
                <label className="strategie-champ">
                  <span>À partir de</span>
                  <select value={ligne.dateDebut?.slice(0, 4) ?? ""} onChange={(e) => majLigne(ligne.id, { dateDebut: `${e.target.value}-01-01` })}>
                    {annees.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </div>
        )}
        {ancienne ? (
          <>
            <p className="fiabilite-note">
              Ligne enregistrée avec l&apos;ancien paramétrage : son calcul est conservé tel quel (répartition propre, à partir du {ligne.dateDebut ?? "—"}). Choisissez
              « Variable » ou « Lissée » pour passer au nouveau calcul.
            </p>
            {editeurRepartition(ligne)}
          </>
        ) : (
          <p className="fiabilite-note">{explicationCalculee({ ...ligne, repartition }, libelleBase(ligne))}</p>
        )}
      </>
    );
  };

  // « Modifier un CA existant » : CA concerné (lignes de CA de l'Activité actuelle ou CA total de
  // référence), variation en euros (montants annuels, répartition du CA concerné par défaut) ou en %.
  // « Modifier une dépense existante » : même mécanisme sur les dépenses (sorties) de l'Activité
  // actuelle ; l'étage P&L est celui de la dépense modifiée (repris, jamais ressaisi).
  const casActivite = useMemo(() => (activite?.lignes ?? []).filter(estLigneCa), [activite]);
  const depensesActivite = useMemo(() => (activite?.lignes ?? []).filter((l) => l.direction === "sortie"), [activite]);
  const ciblesPossibles = (ligne: LigneStrategique) => (ligne.direction === "sortie" ? depensesActivite : casActivite);
  const etageDesCibles = (ids: string[]): EtageLongTerme | null => depensesActivite.find((l) => l.id === ids[0])?.etage ?? null;
  const cibleDeLigne = (ligne: LigneStrategique): CibleCa | null => (ligne.cible && ligne.cible !== "aucune" ? ligne.cible : null);
  const majCible = (ligne: LigneStrategique, cible: CibleCa) =>
    majLigne(ligne.id, {
      cible,
      ...(ligne.direction === "sortie" ? { etage: etageDesCibles(cible.ids) } : {}),
      ...(ligne.mode === "calcule" ? { sources: { type: cible.type, ids: cible.ids, perimetre: "activite" as const, inclureScenarios: false } } : {}),
    });
  const changerIntention = (ligne: LigneStrategique, modifier: boolean) => {
    if (!modifier) {
      majLigne(ligne.id, { cible: "aucune" });
      return;
    }
    const possibles = ciblesPossibles(ligne);
    const cible: CibleCa = { type: "lignes", ids: possibles.length === 1 ? [possibles[0].id] : [], profil: "cible" };
    const nature = ligne.direction === "sortie" ? { nature: null, etage: etageDesCibles(cible.ids) } : { nature: "ca" as const };
    if (ligne.mode === "calcule") {
      majLigne(ligne.id, {
        ...nature,
        cible,
        sources: { type: cible.type, ids: cible.ids, perimetre: "activite", inclureScenarios: false },
        decalage: "meme_periode",
        repartition: "variable",
        dateDebut: null,
        dateFin: null,
        montantInitial: null,
      });
    } else {
      majLigne(ligne.id, {
        ...nature,
        cible,
        mode: "annuel",
        dateDebut: ligne.dateDebut ?? `${dateDepart.slice(0, 4)}-01-01`,
        montantsAnnuels: ligne.montantsAnnuels ?? {},
        montant: null,
        ponderations: null,
        repartitionRef: null,
      });
    }
  };
  const changerVariation = (ligne: LigneStrategique, cible: CibleCa, enPourcentage: boolean) => {
    if (enPourcentage === (ligne.mode === "calcule")) return;
    if (enPourcentage)
      majLigne(ligne.id, {
        mode: "calcule",
        cible: { ...cible, profil: "cible" },
        sources: { type: cible.type, ids: cible.ids, perimetre: "activite", inclureScenarios: false },
        taux: ligne.taux ?? 0,
        decalage: "meme_periode",
        repartition: "variable",
        dateDebut: null,
        dateFin: null,
        montantsAnnuels: null,
        croissance: null,
        modeMontants: "saisie",
        ponderations: null,
        repartitionRef: null,
      });
    else
      majLigne(ligne.id, {
        mode: "annuel",
        cible: { ...cible, profil: "cible" },
        sources: null,
        taux: null,
        repartition: null,
        dateDebut: `${dateDepart.slice(0, 4)}-01-01`,
        montantsAnnuels: {},
        ponderations: null,
        repartitionRef: null,
      });
  };

  const editeurModification = (ligne: LigneStrategique, cible: CibleCa) => {
    const forme = formes[`cible-${ligne.id}`] ?? (cible.type === "ca_total" ? "ca_total" : cible.ids.length > 1 ? "plusieurs" : "une");
    const enPourcentage = ligne.mode === "calcule";
    const depense = ligne.direction === "sortie";
    const possibles = ciblesPossibles(ligne);
    const nomCible =
      cible.type === "ca_total"
        ? "du CA total de référence"
        : cible.ids.length === 1
          ? `de « ${libelleLigne(possibles.find((l) => l.id === cible.ids[0]) ?? ligne)} »`
          : depense
            ? "des dépenses concernées"
            : "des CA concernés";
    const concerne = depense ? "Dépense concernée" : "CA concerné";
    const valeurRepartition = cible.profil === "cible" ? "cible" : ligne.ponderations ? "personnalisee" : "uniforme";
    return (
      <>
        <div className="strategie-ligne__options">
          <div className="strategie-champ">
            <span>{concerne}</span>
            <div className="selecteur" role="radiogroup" aria-label={concerne}>
              {(
                [
                  ["une", "Une ligne"],
                  ["plusieurs", "Plusieurs lignes"],
                  ...(depense ? [] : ([["ca_total", "CA total de référence"]] as const)),
                ] as const
              ).map(([cle, texte]) => (
                <button
                  key={cle}
                  type="button"
                  role="radio"
                  aria-checked={forme === cle}
                  className={`btn-secondaire${forme === cle ? " btn-module--actif" : ""}`}
                  onClick={() => {
                    setFormes((x) => ({ ...x, [`cible-${ligne.id}`]: cle }));
                    majCible(ligne, cle === "ca_total" ? { ...cible, type: "ca_total", ids: [] } : { ...cible, type: "lignes", ids: cle === "une" ? cible.ids.slice(0, 1) : cible.ids });
                  }}
                >
                  {texte}
                </button>
              ))}
            </div>
          </div>
          {forme === "une" && (
            <label className="strategie-champ">
              <span>{depense ? "Dépense" : "Ligne de CA"}</span>
              <select value={cible.ids[0] ?? ""} onChange={(e) => majCible(ligne, { ...cible, type: "lignes", ids: e.target.value ? [e.target.value] : [] })}>
                <option value="">{depense ? "Choisir une dépense" : "Choisir un CA"}</option>
                {possibles.map((l) => (
                  <option key={l.id} value={l.id}>
                    {libelleLigne(l)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {forme === "plusieurs" && (
          <fieldset className="strategie-sources__liste">
            <legend className="visuellement-masque">{depense ? "Dépenses concernées" : "CA concernés"}</legend>
            {possibles.map((l) => (
              <label key={l.id} className="strategie-sources__case">
                <input
                  type="checkbox"
                  checked={cible.ids.includes(l.id)}
                  onChange={(e) => majCible(ligne, { ...cible, type: "lignes", ids: e.target.checked ? [...cible.ids, l.id] : cible.ids.filter((x) => x !== l.id) })}
                />
                {libelleLigne(l)}
              </label>
            ))}
          </fieldset>
        )}
        <div className="strategie-ligne__options">
          <div className="strategie-champ">
            <span>Variation</span>
            <div className="selecteur" role="radiogroup" aria-label="Variation">
              {(
                [
                  [false, "En euros"],
                  [true, "En %"],
                ] as const
              ).map(([pct, texte]) => (
                <button
                  key={texte}
                  type="button"
                  role="radio"
                  aria-checked={enPourcentage === pct}
                  className={`btn-secondaire${enPourcentage === pct ? " btn-module--actif" : ""}`}
                  onClick={() => changerVariation(ligne, cible, pct)}
                >
                  {texte}
                </button>
              ))}
            </div>
          </div>
          {enPourcentage && (
            <label className="strategie-champ">
              <span>Variation (%)</span>
              <input type="number" step={0.5} value={ligne.taux ?? ""} onChange={(e) => majLigne(ligne.id, { taux: nombreSaisi(e.target.value) })} />
            </label>
          )}
          {!enPourcentage && (
            <>
              <label className="strategie-champ">
                <span>À partir du</span>
                <DateField value={ligne.dateDebut ?? ""} onChange={(v) => majLigne(ligne.id, { dateDebut: v || null })} effacable={false} />
              </label>
              <label className="strategie-champ">
                <span>Répartition mensuelle</span>
                <select
                  value={valeurRepartition}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === "cible") majLigne(ligne.id, { cible: { ...cible, profil: "cible" }, ponderations: null, repartitionRef: null });
                    else if (v === "uniforme") majLigne(ligne.id, { cible: { ...cible, profil: "propre" }, ponderations: null, repartitionRef: null });
                    else majLigne(ligne.id, { cible: { ...cible, profil: "propre" }, ponderations: repartitionUniforme().map((p) => Math.round(p * 100) / 100), repartitionRef: null });
                  }}
                >
                  <option value="cible">{depense ? "Identique à la dépense concernée" : "Identique au CA concerné"}</option>
                  <option value="uniforme">Uniforme (1/12 par mois)</option>
                  <option value="personnalisee">Personnalisée</option>
                </select>
              </label>
            </>
          )}
        </div>
        {!enPourcentage && editeurMontants(ligne)}
        {!enPourcentage && cible.profil === "propre" && ligne.ponderations && editeurRepartition(ligne)}
        <p className="fiabilite-note">
          {enPourcentage
            ? `Chaque mois : ${ligne.taux ?? 0} % ${nomCible} du même mois (même saisonnalité).`
            : cible.profil === "cible"
              ? `Chaque montant annuel suit la répartition mensuelle ${nomCible}${cible.type === "lignes" && cible.ids.length === 1 ? "" : ", au prorata de leurs montants"}.`
              : `Chaque montant annuel est réparti selon la répartition choisie${cible.type === "lignes" && cible.ids.length === 1 ? "" : `, puis rattaché ${depense ? "aux dépenses concernées" : "aux CA concernés"} au prorata de leurs montants`}.`}{" "}
          {depense
            ? `Montant positif = hausse de la dépense, négatif = économie. Étage P&L : celui de la dépense modifiée${ligne.etage ? ` (${GROUPES_ETAGE.find((g) => g.cle === ligne.etage)?.libelle ?? ligne.etage})` : ""}. Les lignes calculées sur cette dépense suivent automatiquement.`
            : "Les charges, le BFR et les CA calculés sur ce CA suivent automatiquement : ne les ressaisissez pas."}
        </p>
      </>
    );
  };

  // --- Déplacement d'une ligne vers un autre modèle --------------------------------------------
  // Porte sur les modèles ENREGISTRÉS (l'API refait l'analyse et écrit les deux modèles ensemble) :
  // possible pour une ligne déjà enregistrée, quand le modèle n'a pas de modification en cours.
  const enregistre = useMemo(() => modeles.find((m) => m.id === modele.id) ?? null, [modeles, modele.id]);
  const destinations = modeles.filter((m) => m.id !== modele.id);
  const deplacable = (ligne: LigneStrategique) => !estNouveau && destinations.length > 0 && !!enregistre?.lignes.some((l) => l.id === ligne.id);
  const nomDestination = (m: ModeleStrategique) => (m.type === "activite" ? "Activité actuelle" : `Scénario ${m.nom.trim() || "sans nom"}${m.actif ? "" : " (inactif)"}`);
  const ouvrirDeplacement = (ligne: LigneStrategique) => {
    setErreurDeplacement(null);
    setDeplacement((d) => (d?.ligneId === ligne.id ? null : { ligneId: ligne.id, destination: null, selection: enregistre ? selectionInitiale(enregistre, ligne.id) : [ligne.id] }));
  };
  const analyseDeplacement = useMemo(
    () => (deplacement?.destination && enregistre ? analyserTransfert(modeles, enregistre.id, deplacement.destination, deplacement.selection) : null),
    [deplacement, enregistre, modeles]
  );
  const confirmerDeplacement = async () => {
    if (!deplacement?.destination || !analyseDeplacement?.resultat || !accessToken) return;
    setErreurDeplacement(null);
    setEnDeplacement(true);
    try {
      const reponse = await fetch("/api/strategique/transfert", {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ source: modele.id, destination: deplacement.destination, lignes: deplacement.selection }),
      });
      if (!reponse.ok) throw new Error(((await reponse.json().catch(() => ({}))) as { error?: string }).error ?? "La ligne n'a pas pu être déplacée. Rien n'a été modifié.");
      const dest = modeles.find((m) => m.id === deplacement.destination)!;
      const noms = deplacement.selection.map((id) => `« ${libelleLigne(enregistre!.lignes.find((l) => l.id === id)!)} »`);
      libererHistorique();
      onDeplace(`${noms.join(", ")} ${noms.length > 1 ? "déplacées" : "déplacée"} vers ${dest.type === "activite" ? "l'Activité actuelle" : `le scénario « ${dest.nom} »`}.`);
    } catch (e) {
      setErreurDeplacement((e as Error).message);
    } finally {
      setEnDeplacement(false);
    }
  };
  const panneauDeplacement = (ligne: LigneStrategique) => {
    if (!deplacement || !enregistre) return null;
    const a = analyseDeplacement;
    const cochables = [...deplacement.selection, ...(a?.proposees.map((p) => p.id) ?? []).filter((id) => !deplacement.selection.includes(id))];
    const raison = (id: string) => a?.proposees.find((p) => p.id === id)?.raison;
    return (
      <div className="strategie-deplacement" role="group" aria-label={`Déplacer ${libelleLigne(ligne)}`}>
        {modifie ? (
          <p className="fiabilite-note">Enregistrez d&apos;abord vos modifications : le déplacement s&apos;applique aux hypothèses enregistrées.</p>
        ) : (
          <>
            <div className="selecteur" role="radiogroup" aria-label="Destination">
              {destinations.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={deplacement.destination === m.id}
                  className={`btn-secondaire${deplacement.destination === m.id ? " btn-module--actif" : ""}`}
                  onClick={() => setDeplacement({ ...deplacement, destination: m.id })}
                >
                  {nomDestination(m)}
                </button>
              ))}
            </div>
            {a && (
              <>
                <fieldset className="strategie-deplacement__lignes">
                  <legend>Lignes déplacées</legend>
                  {cochables.map((id) => {
                    const l = enregistre.lignes.find((x) => x.id === id);
                    if (!l) return null;
                    const coche = deplacement.selection.includes(id);
                    return (
                      <label key={id} className="strategie-scenario__coche">
                        <input
                          type="checkbox"
                          checked={coche}
                          disabled={id === ligne.id}
                          onChange={() =>
                            setDeplacement({
                              ...deplacement,
                              selection: coche ? deplacement.selection.filter((x) => x !== id) : enregistre.lignes.filter((x) => x.id === id || deplacement.selection.includes(x.id)).map((x) => x.id),
                            })
                          }
                        />{" "}
                        {libelleLigne(l)}
                        {raison(id) && <span className="strategie-deplacement__raison"> — {raison(id)}</span>}
                      </label>
                    );
                  })}
                </fieldset>
                {a.blocages.length > 0 && (
                  <div className="fiabilite-alerte" role="status">
                    {a.blocages.map((b, i) => (
                      <p key={i}>{b}</p>
                    ))}
                  </div>
                )}
                {a.avertissements.map((t, i) => (
                  <p key={i} className="fiabilite-note">
                    {t}
                  </p>
                ))}
              </>
            )}
            {erreurDeplacement && <p className="fiabilite-alerte">{erreurDeplacement}</p>}
          </>
        )}
        <div className="action-confirmation__boutons strategie-deplacement__boutons">
          <button type="button" className="btn-secondaire" onClick={() => setDeplacement(null)}>
            Annuler
          </button>
          {!modifie && (
            <button type="button" className="btn-add" disabled={!a?.resultat || enDeplacement || !accessToken} onClick={confirmerDeplacement}>
              {enDeplacement ? "Déplacement…" : "Déplacer"}
            </button>
          )}
        </div>
      </div>
    );
  };

  // Date de prise d'effet (mois) : deux sélecteurs, même gabarit que les autres champs. null = dès le
  // début de la période modélisée. `min` : prise d'effet du scénario (une ligne ne peut que retarder).
  const champMoisEffet = (libelle: string, valeur: string | null, min: string | null, onChange: (v: string | null) => void) => {
    const annee = valeur?.slice(0, 4) ?? "";
    const mois = valeur?.slice(5, 7) ?? "";
    // Avec `min` (ligne) : seule une date STRICTEMENT postérieure a un sens (égale = héritée).
    const moisApres = (d: string) => {
      const [a, m] = d.split("-").map(Number);
      return m === 12 ? `${a + 1}-01-01` : `${a}-${String(m + 1).padStart(2, "0")}-01`;
    };
    const plancher = min ? moisApres(min) : null;
    const anneesPossibles = annees.filter((a) => !plancher || a >= Number(plancher.slice(0, 4)));
    const changer = (a: string, m: string) => {
      if (!a) return onChange(null);
      let date = `${a}-${m || "01"}-01`;
      if (plancher && date < plancher) date = plancher.startsWith(a) ? plancher : `${a}-01-01`;
      onChange(date);
    };
    return (
      <div className="strategie-champ strategie-effet">
        <span>{libelle}</span>
        <div className="strategie-effet__choix">
          <select value={annee} aria-label={`${libelle} : année`} onChange={(e) => changer(e.target.value, mois)}>
            <option value="">{min ? "Celle du scénario" : "Dès le début de la période"}</option>
            {anneesPossibles.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
          {annee && (
            <select value={mois} aria-label={`${libelle} : mois`} onChange={(e) => changer(annee, e.target.value)}>
              {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0")).map((m) => (
                <option key={m} value={m} disabled={!!plancher && `${annee}-${m}-01` < plancher}>
                  {libelleMois(`${annee}-${m}`).replace(/ \d{4}$/, "")}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
    );
  };

  // Garde-fou « Nouvelle source / Nouvelle dépense » calculée sur une ligne existante de la Situation
  // de base (lib/strategieIntention.ts). Rien n'est converti sans clic ; rien d'office à l'enregistrement.
  const gardeFouIntention = (ligne: LigneStrategique) => {
    const alerte = alerteIntention(ligne, activite);
    if (!alerte) return null;
    const conversion = conversionEnModification(ligne, activite);
    const noms = (lignes: LigneStrategique[]) => lignes.map((l) => `« ${libelleLigne(l)} »`).join(", ");
    const visees = alerte.caTotal ? "le CA total de référence" : noms(alerte.visees);
    const dependantes = [...alerte.suivent, ...alerte.nonSuivies];
    const action = alerte.depense ? "Modifier une dépense existante" : "Modifier un CA existant";
    return (
      <div className="fiabilite-alerte strategie-intention" role="status">
        <p>
          <strong>Cette ligne ne modifie pas {visees}.</strong>{" "}
          {alerte.depense
            ? `En « Nouvelle dépense », elle s'ajoute comme une charge distincte, calculée sur ${visees} : la dépense existante elle-même reste inchangée.`
            : `En « Nouvelle source de CA », elle s'ajoute au CA total comme un CA distinct (ici négatif) : ${visees} ${alerte.caTotal || alerte.visees.length === 1 ? "reste" : "restent"} inchangé${alerte.caTotal || alerte.visees.length === 1 ? "" : "s"}.`}{" "}
          {dependantes.length > 0 || alerte.bfrSuit
            ? `Les lignes calculées sur ${alerte.caTotal ? "les lignes de CA" : visees} lisent ${alerte.caTotal || alerte.visees.length === 1 ? "cette ligne" : "ces lignes"}, pas la vôtre : ${[dependantes.length > 0 ? noms(dependantes) : "", alerte.bfrSuit ? "le BFR" : ""].filter(Boolean).join(", ")} ne ${alerte.depense ? "suivent" : "baissent"} donc pas.`
            : ""}
          {alerte.surCaTotal.length > 0 && ` Seules les lignes calculées sur le CA total la prennent en compte (${noms(alerte.surCaTotal)}).`}
        </p>
        <p>
          {`Si elle traduit une ${alerte.depense ? "variation" : "baisse"} de ${visees}, convertissez-la en « ${action} » : la variation sera rattachée à ${alerte.caTotal || alerte.visees.length === 1 ? "cette ligne" : "ces lignes"}`}
          {alerte.suivent.length > 0 || alerte.bfrSuit
            ? ` et suivie par les lignes qui suivent les modifications des scénarios (${[alerte.suivent.length > 0 ? noms(alerte.suivent) : "", alerte.bfrSuit ? "le BFR" : ""].filter(Boolean).join(", ")}).`
            : "."}
          {alerte.nonSuivies.length > 0 && ` Suivi des scénarios désactivé, inchangées dans tous les cas : ${noms(alerte.nonSuivies)}.`}
        </p>
        {conversion.ok ? (
          <>
            {conversion.abandonnes.length > 0 && (
              <>
                <p>Non repris à la conversion :</p>
                <ul>
                  {conversion.abandonnes.map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ul>
              </>
            )}
            <p className="fiabilite-note">Conservés : libellé, base, coefficient{ligne.dateEffet ? ", date de prise d'effet" : ""}, répartition variable, références. Rien n&apos;est enregistré avant « Enregistrer ».</p>
            <button type="button" className="btn-secondaire" onClick={() => majLigne(ligne.id, conversion.ligne)}>
              Convertir en « {action} »
            </button>
          </>
        ) : (
          <p>Conversion impossible : {conversion.raison}</p>
        )}
      </div>
    );
  };

  // `masquee` : hors des résultats d'une recherche — la ligne reste montée (saisie conservée).
  const editeurLigne = (ligne: LigneStrategique, masquee = false) => {
    const intentionVisible = estScenario && (ligne.direction === "sortie" || ligne.nature !== "autre");
    const cible = cibleDeLigne(ligne);
    return (
    <div key={ligne.id} className="strategie-ligne" hidden={masquee}>
      {intentionVisible && (
        <div className="selecteur" role="radiogroup" aria-label={ligne.direction === "sortie" ? "Impact sur les dépenses" : "Impact sur le CA"}>
          {(
            ligne.direction === "sortie"
              ? ([
                  [false, "Nouvelle dépense"],
                  [true, "Modifier une dépense existante"],
                ] as const)
              : ([
                  [false, "Nouvelle source de CA"],
                  [true, "Modifier un CA existant"],
                ] as const)
          ).map(([modifier, texte]) => (
            <button
              key={texte}
              type="button"
              role="radio"
              aria-checked={!!cible === modifier}
              disabled={modifier && ciblesPossibles(ligne).length === 0}
              className={`btn-secondaire${!!cible === modifier ? " btn-module--actif" : ""}`}
              onClick={() => changerIntention(ligne, modifier)}
            >
              {texte}
            </button>
          ))}
        </div>
      )}
      {intentionVisible && <p className="fiabilite-note">{explicationIntention(ligne.direction === "sortie", !!cible)}</p>}
      {estScenario && !cible && gardeFouIntention(ligne)}
      <div className="strategie-ligne__tete">
        <input
          id={`ligne-${ligne.id}`}
          type="text"
          className="strategie-ligne__libelle"
          placeholder={ligne.direction === "entree" ? "Ex. CA Espagne" : "Ex. Équipe Espagne"}
          value={ligne.libelle}
          maxLength={120}
          aria-label="Libellé"
          onChange={(e) => majLigne(ligne.id, { libelle: e.target.value })}
        />
        {ligne.origine && (
          <span className="strategie-ligne__origine" title="Issue de Futur — hypothèse indépendante : modifier Futur ne la change pas.">
            Futur
          </span>
        )}
        {/* Ordre identique pour les entrées et les sorties : libellé, étage P&L (nature pour une entrée),
            type de calcul, déplacer, supprimer. Même gabarit pour les deux sélecteurs. */}
        {ligne.direction === "entree" && !cible && (
          <select className="strategie-ligne__choix" value={ligne.nature ?? "ca"} aria-label="Nature de l'entrée" onChange={(e) => majLigne(ligne.id, { nature: e.target.value as "ca" | "autre" })}>
            <option value="ca">Chiffre d&apos;affaires</option>
            <option value="autre">Autre entrée (subvention, apport…)</option>
          </select>
        )}
        {ligne.direction === "sortie" && !cible && (
          <select
            value={ligne.etage ?? ""}
            aria-label="Étage P&L"
            className={`strategie-ligne__choix${ligne.etage ? "" : " strategie-etage--a-classer"}`}
            onChange={(e) => majLigne(ligne.id, { etage: (e.target.value || null) as EtageLongTerme | null })}
          >
            <option value="">{LIBELLE_A_CLASSER}</option>
            {GROUPES_ETAGE.map((g) => (
              <option key={g.cle} value={g.cle}>
                {g.libelle}
              </option>
            ))}
          </select>
        )}
        {!cible && (
          <select className="strategie-ligne__choix" value={ligne.mode} aria-label="Type de ligne" onChange={(e) => changerMode(ligne, e.target.value as ModeLigne)}>
            <option value="annuel">Montants annuels</option>
            <option value="calcule">Calculée (base × %)</option>
            <option value="ponctuel">Ponctuelle</option>
          </select>
        )}
        {estScenario && !ligne.dateEffet && !dateLigneOuverte.has(ligne.id) && (
          <button type="button" className="strategie-lien" onClick={() => setDateLigneOuverte((x) => new Set(x).add(ligne.id))}>
            Date propre…
          </button>
        )}
        {deplacable(ligne) && (
          <button type="button" className="strategie-lien" aria-expanded={deplacement?.ligneId === ligne.id} onClick={() => ouvrirDeplacement(ligne)}>
            Déplacer vers…
          </button>
        )}
        <button type="button" className="btn-remove" onClick={() => supprimerLigne(ligne)} aria-label={`Supprimer ${ligne.libelle || "la ligne"}`}>
          ×
        </button>
      </div>
      {deplacement?.ligneId === ligne.id && panneauDeplacement(ligne)}
      {estScenario && (ligne.dateEffet || dateLigneOuverte.has(ligne.id)) && (
        <div className="strategie-ligne__options">
          {champMoisEffet("Prise d'effet de la ligne", ligne.dateEffet ?? null, modele.dateEffet ?? null, (dateEffet) => {
            majLigne(ligne.id, { dateEffet: dateEffet && modele.dateEffet && dateEffet <= modele.dateEffet ? null : dateEffet });
            if (!dateEffet)
              setDateLigneOuverte((x) => {
                const n = new Set(x);
                n.delete(ligne.id);
                return n;
              });
          })}
          <p className="fiabilite-note">Retarde la prise d&apos;effet du scénario pour cette ligne seulement ; jamais avant elle.</p>
        </div>
      )}

      {cible && editeurModification(ligne, cible)}

      {!cible && ligne.mode === "annuel" && (
        <>
          <div className="selecteur" role="radiogroup" aria-label="Saisie des montants">
            {(
              [
                ["saisie", "Saisie annuelle"],
                ["croissance", "Croissance en %"],
              ] as const
            ).map(([cle, texte]) => (
              <button key={cle} type="button" role="radio" aria-checked={ligne.modeMontants === cle} className={`btn-secondaire${ligne.modeMontants === cle ? " btn-module--actif" : ""}`} onClick={() => changerModeMontants(ligne, cle)}>
                {texte}
              </button>
            ))}
          </div>
          {remplacement?.ligneId === ligne.id && (
            <div className="action-confirmation strategie-remplacement" role="alertdialog" aria-labelledby={`remplacement-${ligne.id}`}>
              <p id={`remplacement-${ligne.id}`}>{remplacement.message}</p>
              <div className="action-confirmation__boutons">
                <button type="button" className="btn-secondaire" onClick={() => setRemplacement(null)}>
                  Garder la saisie annuelle
                </button>
                <button
                  type="button"
                  className="btn-add"
                  onClick={() => {
                    remplacement.appliquer();
                    setRemplacement(null);
                  }}
                >
                  Remplacer
                </button>
              </div>
            </div>
          )}
          {editeurMontants(ligne)}
          {editeurRepartition(ligne)}
          <p className="fiabilite-note">Chaque montant annuel est réparti sur les mois de son année, au jour de la première occurrence (jour 1 à 28). Les mois antérieurs à la première occurrence ne sont pas comptés.</p>
        </>
      )}

      {!cible && ligne.mode === "calcule" && editeurCalcule(ligne)}

      {!cible && ligne.mode === "ponctuel" && (
        <div className="strategie-ligne__options">
          <label className="strategie-champ">
            <span>Date</span>
            <DateField value={ligne.dateDebut ?? ""} onChange={(v) => majLigne(ligne.id, { dateDebut: v || null })} effacable={false} />
          </label>
          <label className="strategie-champ">
            <span>Montant</span>
            <input type="number" min={estScenario ? undefined : 0} step={1000} value={ligne.montant ?? ""} onChange={(e) => majLigne(ligne.id, { montant: nombreSaisi(e.target.value) })} />
          </label>
        </div>
      )}
    </div>
    );
  };

  // « Actualiser depuis Futur » : nouveautés, écarts, sources supprimées, correspondances possibles.
  // Rien n'est écrit sans un clic ; rien n'est écrasé sans « Reprendre Futur ».
  const futur = props.futur ?? null;
  const etatActuel = useMemo(
    () => (futur && !estScenario && actualisation ? etatFutur(modele, futur, { dateDepart, annees: anneesImport, nouvelId: () => crypto.randomUUID() }) : null),
    [futur, estScenario, actualisation, modele, dateDepart, anneesImport]
  );
  const sourceDe = (cle: CleOrigine) => sourcesFutur(futur ?? { chargesFixes: [], rentreesRegulieres: [] }).find((x) => x.type === cle.type && x.source.id === cle.id) ?? null;
  const resume = (cle: CleOrigine) => {
    const src = sourceDe(cle);
    return src ? resumeSource(src, formatMontant) : "";
  };
  const ajouterDepuisFutur = (ligne: LigneStrategique) => {
    // Une charge calculée arrive avec sa base si celle-ci n'est pas encore dans le modèle.
    const bases = ligne.mode === "calcule" && etatActuel ? etatActuel.nouvelles.filter((n) => ligne.sources?.ids.includes(n.id)) : [];
    setModele((m) => ({ ...m, lignes: [...m.lignes, ...bases.filter((b) => !m.lignes.some((l) => l.id === b.id)), ligne] }));
  };
  const panneauFutur = () => {
    if (!etatActuel) return null;
    const { nouvelles, ecarts, supprimees, correspondances } = etatActuel;
    const signalees = etatActuel.ecartees.filter((e) => !e.silencieuse);
    const rien = nouvelles.length + ecarts.length + supprimees.length + signalees.length === 0;
    return (
      <div className="strategie-futur" aria-label="Actualiser depuis Futur">
        {rien && <p className="fiabilite-note">Tout est à jour avec Futur.</p>}
        {nouvelles.length > 0 && (
          <ul className="strategie-futur__liste">
            {nouvelles.map((n) => {
              const correspondance = correspondances.find((c) => memeOrigine(c.origine, n.origine!));
              const existante = correspondance ? modele.lignes.find((l) => l.id === correspondance.ligneId) : null;
              return (
                <li key={`${n.origine!.type}:${n.origine!.id}`}>
                  <span>
                    <strong>{n.libelle}</strong> — nouveau dans Futur ({resume(n.origine!)})
                    {existante && <span className="strategie-futur__detail"> · semble déjà saisi : « {libelleLigne(existante)} », même montant</span>}
                  </span>
                  <span className="strategie-futur__actions">
                    {existante && (
                      <button type="button" className="btn-secondaire" onClick={() => majLigne(existante.id, { origine: n.origine })}>
                        C&apos;est la même
                      </button>
                    )}
                    <button type="button" className="btn-secondaire" onClick={() => ajouterDepuisFutur(n)}>
                      Ajouter
                    </button>
                    <button type="button" className="btn-secondaire" onClick={() => setModele((m) => ({ ...m, originesRetirees: ajouterRetrait(m.originesRetirees, n.origine!) }))}>
                      Ignorer
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {ecarts.length > 0 && (
          <ul className="strategie-futur__liste">
            {ecarts.map((e) => {
              const ligne = modele.lignes.find((l) => l.id === e.ligneId)!;
              return (
                <li key={e.ligneId}>
                  <span>
                    <strong>{e.libelle}</strong> — modifiée dans Futur ({resume(ligne.origine!) || e.raison}). Vos hypothèses sont conservées.
                  </span>
                  <span className="strategie-futur__actions">
                    {e.proposee && (
                      <button type="button" className="btn-secondaire" onClick={() => setModele((m) => ({ ...m, lignes: m.lignes.map((l) => (l.id === e.ligneId ? e.proposee! : l)) }))}>
                        Reprendre Futur
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-secondaire"
                      onClick={() => {
                        const src = sourceDe(ligne.origine!);
                        if (src) majLigne(ligne.id, { origine: { ...ligne.origine!, empreinte: empreinteSource(src) } });
                      }}
                    >
                      Garder mes hypothèses
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {supprimees.length > 0 && (
          <p className="fiabilite-note">Supprimées dans Futur, conservées ici : {supprimees.map((x) => `« ${x.libelle} »`).join(", ")}.</p>
        )}
        {signalees.length > 0 && (
          <p className="fiabilite-note">Non reprises : {signalees.map((x) => `« ${x.libelle} » (${x.raison.replace(/\.$/, "")})`).join(" ; ")}.</p>
        )}
      </div>
    );
  };

  // Recherche : lignes affichées par rubrique. Les lignes modifiées ou ajoutées pendant la recherche
  // restent visibles jusqu'au prochain changement de requête, même si leur libellé ne correspond
  // plus. Calculé au rendu (jamais un rendu de retard : une ligne en cours de saisie ne clignote pas).
  maintenuesRef.current = lignesMaintenues(maintenuesRef.current, recherche, modele.lignes);
  const filtre = filtrerLignes(modele.lignes, recherche, maintenuesRef.current.ids);
  const changerRecherche = (valeur: string) => {
    setRecherche(valeur);
    setRepliesRecherche(new Set()); // nouvelle requête : rubriques avec résultats dépliées
  };

  // Rubrique repliable : titre et nombre de lignes toujours visibles ; contenu masqué, jamais démonté
  // (aucune saisie perdue, aucun calcul touché).
  const section = (direction: DirectionLigne, titre: string, bouton: string) => {
    const lignesRubrique = modele.lignes.filter((l) => l.direction === direction);
    const resultat = filtre.rubriques[direction];
    const sansResultat = filtre.active && resultat.resultats === 0;
    const replie = rubriqueRepliee(direction, filtre, replies, repliesRecherche);
    const idContenu = `rubrique-${direction}`;
    const basculer = (r: Set<DirectionLigne>) => {
      const n = new Set(r);
      if (n.has(direction)) n.delete(direction);
      else n.add(direction);
      return n;
    };
    return (
      <section className="strategie-bloc" aria-label={titre}>
        <h4 className="strategie-rubrique__titre">
          <button
            type="button"
            className="strategie-pnl__chevron"
            aria-expanded={!replie}
            aria-controls={idContenu}
            disabled={sansResultat}
            onClick={() => (filtre.active ? setRepliesRecherche(basculer) : setReplies(basculer))}
          >
            <span aria-hidden="true">{replie ? "▸" : "▾"}</span> {titre}{" "}
            <span className="strategie-rubrique__compte">
              {filtre.active ? `— ${libelleResultats(resultat)}` : `(${lignesRubrique.length} ligne${lignesRubrique.length > 1 ? "s" : ""})`}
            </span>
          </button>
        </h4>
        {sansResultat && !filtre.aucunResultat && <p className="strategie-recherche__vide">Aucune {direction === "entree" ? "entrée" : "sortie"} correspondante.</p>}
        <div id={idContenu} className="strategie-rubrique__contenu" hidden={replie}>
          {estScenario && (
            <p className="fiabilite-note">
              {direction === "entree" ? "Montant négatif = baisse des encaissements (ex. perte d'un client)." : "Montant négatif = économie de dépense (ex. suppression d'un poste)."}
            </p>
          )}
          {lignesRubrique.map((l) => editeurLigne(l, !resultat.visibles.has(l.id)))}
          <button type="button" className="btn-secondaire strategie-ajout" onClick={() => ajouterLigne(direction)}>
            {bouton}
          </button>
        </div>
      </section>
    );
  };

  const formeBfr = formes.__bfr ?? formeDe(modele.bfr?.sources ?? null);
  const kpi = (libelle: string, valeur: string, danger = false) => (
    <div className="strategie-kpi">
      <p className="strategie-kpi__libelle">{libelle}</p>
      <p className={`strategie-kpi__valeur${danger ? " strategie-kpi__valeur--danger" : ""}`}>{valeur}</p>
    </div>
  );

  const retour = () =>
    demanderSortie(() => {
      libererHistorique();
      onRetour();
    });

  return (
    <div className="strategie">
      {dialogue}
      <div className="strategie-entete">
        <button type="button" className="btn-secondaire" onClick={retour}>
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
                <input type="checkbox" checked={modele.actif} onChange={(e) => setModele((m) => ({ ...m, actif: e.target.checked }))} /> Actif (inclus dans la projection Long terme)
              </label>
              {champMoisEffet("Date de prise d'effet", modele.dateEffet ?? null, null, (dateEffet) =>
                setModele((m) => ({
                  ...m,
                  dateEffet,
                  // Une date de ligne ne peut que retarder celle du scénario : devenue égale ou antérieure, elle est héritée.
                  lignes: m.lignes.map((l) => (l.dateEffet && dateEffet && l.dateEffet <= dateEffet ? { ...l, dateEffet: null } : l)),
                }))
              )}
            </div>
            <p className="fiabilite-note">{EXPLICATION_SCENARIO}</p>
            <p className="fiabilite-note">{explicationDateEffet(modele.dateEffet ?? null)}</p>
          </>
        ) : (
          <>
            <p className="fiabilite-note">
              Représentation économique globale de l&apos;entreprise telle qu&apos;elle est aujourd&apos;hui. Jusqu&apos;à 180 jours, Futur fait foi ;
              au-delà, ces hypothèses prennent le relais. Elle est toujours incluse.
              {modele.lignes.some((l) => l.origine) && " Charges fixes et rentrées régulières reprises de Futur, montants tels quels (TTC si soumis à TVA) : ajustez-les en HT si besoin."}
            </p>
            {futur && (
              <button type="button" className="btn-secondaire strategie-futur__bouton" aria-expanded={actualisation} onClick={() => setActualisation((a) => !a)}>
                Actualiser depuis Futur
              </button>
            )}
            {panneauFutur()}
          </>
        )}
      </section>

      <div className="strategie-recherche" role="search">
        <BarreRecherche valeur={recherche} onChange={changerRecherche} placeholder="Rechercher une entrée ou une sortie..." icone />
        {filtre.aucunResultat && <p className="strategie-recherche__vide">Aucune ligne correspondante</p>}
      </div>
      {section("entree", "Entrées", "+ Ajouter une entrée")}
      {section("sortie", "Sorties", "+ Ajouter une sortie")}

      <section className="strategie-bloc" aria-label="BFR">
        <h4>BFR</h4>
        <label className="strategie-scenario__coche">
          <input
            type="checkbox"
            checked={!!modele.bfr}
            onChange={(e) =>
              setModele((m) => ({
                ...m,
                bfr: e.target.checked ? { sources: { type: "ca_total", ids: [], perimetre: "modele", inclureScenarios: !estScenario }, taux: 0, initial: estScenario ? 0 : null } : null,
              }))
            }
          />{" "}
          Calculer un BFR
        </label>
        {modele.bfr && (
          <>
            <StrategieSources
              id="sources-bfr"
              selection={modele.bfr.sources}
              forme={formeBfr}
              onForme={(f) => setFormes((x) => ({ ...x, __bfr: f }))}
              onChange={(sources) => setModele((m) => ({ ...m, bfr: m.bfr && { ...m.bfr, sources } }))}
              lignesModele={modele.lignes.filter((l) => l.direction === "entree")}
              lignesActivite={null}
              estActivite={!estScenario}
              externes={lignesAilleurs}
            />
            <div className="strategie-ligne__options">
              <label className="strategie-champ">
                <span>BFR / base (%)</span>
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
            </div>
          </>
        )}
        <p className="fiabilite-note">
          Le BFR est un stock : seule sa variation touche la trésorerie (un CA qui monte consomme du cash, un CA qui baisse en libère). Laissez le BFR initial vide
          pour une activité existante (constaté au même taux), 0 pour une activité nouvelle.
          {estScenario && activite?.bfr ? " Le BFR de l'Activité actuelle calculé sur le CA total suit déjà les hausses de CA de ce scénario : n'ajoutez ici qu'un BFR propre au scénario." : ""}
        </p>
      </section>

      <section className="strategie-bloc" aria-label="Financements">
        <h4>Financements</h4>
        {modele.emprunts.map((e) => (
          <div key={e.id} className="strategie-ligne">
            <div className="strategie-ligne__tete">
              <input
                id={`ligne-${e.id}`}
                type="text"
                className="strategie-ligne__libelle"
                placeholder="Ex. Emprunt implantation"
                value={e.libelle}
                maxLength={120}
                aria-label="Libellé du financement"
                onChange={(ev) => majEmprunt(e.id, { libelle: ev.target.value })}
              />
              <button type="button" className="btn-remove" aria-label={`Supprimer ${e.libelle || "le financement"}`} onClick={() => setModele((m) => ({ ...m, emprunts: m.emprunts.filter((x) => x.id !== e.id) }))}>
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
        <p className="fiabilite-note">Emprunt à taux fixe, échéances mensuelles constantes après le différé (intérêts seuls pendant le différé). Durée différé compris.</p>
        <button type="button" className="btn-secondaire strategie-ajout" onClick={ajouterEmprunt}>
          + Ajouter un financement
        </button>
      </section>

      {anomalies.length > 0 && (
        <div className="fiabilite-alerte" role="status">
          {anomalies.map((a, i) => (
            <p key={i}>{a.message}</p>
          ))}
        </div>
      )}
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
            Comparaison avec l&apos;entreprise sans ce scénario (Activité actuelle et autres scénarios actifs inclus), même règle que la projection : Futur fait foi jusqu&apos;à J+180, le scénario compte au-delà.
          </p>
          <div className="strategie-kpis">
            {kpi("Besoin cash maximal du projet", formatMontant(analyse.kpis.besoinCashMax), analyse.kpis.besoinCashMax < 0)}
            {kpi("Mois de besoin maximal", libelleMois(analyse.kpis.moisBesoinMax))}
            {kpi("Impact sur le point bas", formatMontant(analyse.kpis.impactPointBas), analyse.kpis.impactPointBas < 0)}
            {kpi("Cash cumulé généré", formatMontant(analyse.kpis.cashCumule), analyse.kpis.cashCumule < 0)}
            {kpi("Dette restante liée au scénario", formatMontant(analyse.kpis.detteRestante))}
            {kpi("Retour au niveau sans projet", analyse.kpis.moisBesoinMax ? libelleMois(analyse.kpis.moisRetour) : "—")}
          </div>

          <h4>Impact économique du scénario</h4>
          <div className="strategie-impact__defilement">
            <table className="strategie-impact">
              <thead>
                <tr>
                  <th scope="col">Trésorerie</th>
                  {analyse.impactEconomique.annees.map((a) => (
                    <th key={a} scope="col">
                      {a}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(Object.keys(LIBELLES_RUBRIQUES) as RubriqueImpact[])
                  .filter((r) => analyse.impactEconomique.annees.some((a) => analyse.impactEconomique.rubriques[r][a] !== 0) || r === "caAdditionnel" || r === "chargesExistantes")
                  .map((r) => (
                    <tr key={r}>
                      <th scope="row">{LIBELLES_RUBRIQUES[r]}</th>
                      {analyse.impactEconomique.annees.map((a) => (
                        <td key={a}>{formatMontant(analyse.impactEconomique.rubriques[r][a])}</td>
                      ))}
                    </tr>
                  ))}
                <tr className="strategie-impact__total">
                  <th scope="row">Impact total</th>
                  {analyse.impactEconomique.annees.map((a) => (
                    <td key={a}>{formatMontant(analyse.impactEconomique.totaux[a])}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          <p className="fiabilite-note">
            « Impact sur les charges existantes » et « Variation de BFR » incluent les effets induits automatiquement sur l&apos;Activité actuelle (charges et BFR calculés
            sur le CA) : ne les ressaisissez pas en charges spécifiques. Comme toute la trésorerie Long terme, ils comptent au-delà de 180 jours.
          </p>

          {effets && (effets.lignes.length > 0 || effets.bfr) && (
            <>
              <h4>Effets sur l&apos;Activité actuelle</h4>
              <div className="strategie-impact__defilement">
                <table className="strategie-impact strategie-effets">
                  <thead>
                    <tr>
                      <th scope="col">Avec − sans</th>
                      {pnlEcart!.annees.map((a) => (
                        <th key={a} scope="col">
                          {a}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {effets.lignes.map((l) => (
                      <tr key={l.id} className={l.modifiee ? undefined : "strategie-effets__induit"}>
                        <th scope="row">
                          {l.libelle}
                          <span className="strategie-effets__nature">{l.modifiee ? " — modifié" : l.nature === "charge" ? " — charge induite" : " — induit"}</span>
                        </th>
                        {pnlEcart!.annees.map((a) => (
                          <td key={a}>{formatMontant(l.valeurs[a])}</td>
                        ))}
                      </tr>
                    ))}
                    {effets.bfr && (
                      <tr className="strategie-effets__induit">
                        <th scope="row">
                          BFR cible (fin d&apos;année)<span className="strategie-effets__nature"> — induit</span>
                        </th>
                        {pnlEcart!.annees.map((a) => (
                          <td key={a}>{formatMontant(effets.bfr![a])}</td>
                        ))}
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <p className="strategie-pnl__note">
                Calculés automatiquement à partir des lignes modifiées, CA ou dépenses (charge négative = économie). La trésorerie ne voit que la variation du BFR.
                {effets.nonRepercutes.length > 0 && ` Non répercuté (suivi des scénarios décoché dans l'Activité actuelle) : ${effets.nonRepercutes.join(", ")}.`}
              </p>
            </>
          )}

          {pnlEcart && (
            <>
              <h4>P&amp;L : écart avec / sans ce scénario</h4>
              <StrategiePnl pnl={pnlEcart} ecart />
            </>
          )}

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

  async function supprimer() {
    if (!accessToken || !window.confirm(`Supprimer le scénario « ${modele.nom} » et toutes ses hypothèses ? Cette action est définitive.`)) return;
    setEnCours(true);
    try {
      const reponse = await fetch(`/api/strategique/${modele.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${accessToken}` } });
      if (!reponse.ok) throw new Error(((await reponse.json().catch(() => ({}))) as { error?: string }).error ?? "Le scénario n'a pas pu être supprimé.");
      libererHistorique();
      onEnregistre();
    } catch (e) {
      setErreur((e as Error).message);
      setEnCours(false);
    }
  }
}
