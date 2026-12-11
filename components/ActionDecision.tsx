"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  besoinsDuDossier,
  ChantierSource,
  CLES_LIGNES_PNL,
  Comparaison,
  Critere,
  debutFenetrePasse,
  decompteStatuts,
  definitionLigne,
  deplacerElement,
  dernierePeriodeClose,
  DossierDecision,
  dossierDeRevision,
  dossierVide,
  DroitsDecision,
  ElementDossier,
  erreurValidation,
  evaluationFigee,
  EvaluationElement,
  evaluerElement,
  formatDecompte,
  formatEvolution,
  formatTauxPct,
  historiquePossible,
  indicateurAutorise,
  LIBELLES_CAUSE,
  libellePortee,
  lignesDecompte,
  porteeDuCritere,
  PorteeCritere,
  PORTEES,
  reevaluationNecessaire,
  signatureEvaluation,
  formatNombreUnite,
  formatValeurLecture,
  libelleCritere,
  LIBELLES_COMPARAISON,
  LIBELLES_RESULTAT,
  libelleStatut,
  LectureElement,
  lireElement,
  NATURES_SAISIE,
  NatureSaisie,
  OPERATEURS,
  Operateur,
  periodesChoisissables,
  PhotographieDecision,
  photographierDecision,
  PROJECTIONS,
  CleProjection,
  ReponseCritere,
  seuilPossible,
  SerieLecture,
  SourceElement,
  SourcesDecision,
  STATUTS_EVALUATION,
  StatutEvaluation,
  statutSuggere,
  TexteDecision,
  texteCause,
  uniteDuSeuil,
} from "@/lib/actionDecision";
import { GraphiqueHistorique } from "@/components/DecisionGraphique";
import { besoinsDonnees, CATALOGUE_KPI, CleKpiSituation, formatJourLong, libellePeriode, suivreKpi, TYPES_PERIODE, TypePeriode } from "@/lib/actionChantier";
import type { ChantierCharge, ChantierCloture, DonneesPasseChargees } from "@/lib/actionRepository";
import type { DepotDecision, LigneDecision } from "@/lib/actionDecisionRepository";
import { estTableDecisionsAbsente } from "@/lib/actionDecisionRepository";
import { todayISO } from "@/lib/dates";
import { ConfigExercice } from "@/lib/fiscalPeriods";
import { formatKiloEuros } from "@/lib/format";

/**
 * Module Action › DÉCISION : le dossier qui justifie l'engagement du chantier. Un seul écran, sans
 * parcours imposé : on choisit ses éléments (dans tout Novanta), on lit leurs valeurs, on les évalue,
 * on formule la décision, on valide. Pendant la préparation, les valeurs sont relues dans les
 * données actuelles ; à la validation, elles sont figées (lib/actionDecision.ts) et ne seront plus
 * jamais recalculées — l'écran comme le PDF relisent alors la photographie.
 */

export interface ActionDecisionProps {
  organisation: string;
  utilisateur: { id: string | null; email: string | null };
  droits: DroitsDecision;
  depot: DepotDecision;
  // Aller définir le chantier dans Suivi (le dossier y est repris).
  onEngager?: () => void;
  // Date du jour (injectable pour les tests).
  aujourdhui?: string;
}

type Contexte =
  | { etat: "chargement" }
  | { etat: "erreur"; message: string }
  | { etat: "pret"; exercice: ConfigExercice; chantierActif: ChantierCharge | null; clotures: ChantierCloture[]; decisions: LigneDecision[] };

type Vue = { type: "courant" } | { type: "consultation"; id: string };

export default function ActionDecision(props: ActionDecisionProps) {
  const { depot } = props;
  const aujourdhui = props.aujourdhui ?? todayISO();
  const [contexte, setContexte] = useState<Contexte>({ etat: "chargement" });
  const [rechargement, setRechargement] = useState(0);
  const [vue, setVue] = useState<Vue>({ type: "courant" });
  const [annonce, setAnnonce] = useState<string | null>(null);

  useEffect(() => {
    let annule = false;
    Promise.all([depot.chargerExercice(), depot.chargerChantierActif(), depot.chargerChantiersClotures(), depot.chargerDecisions()])
      .then(([exercice, chantierActif, clotures, decisions]) => {
        if (!annule) setContexte({ etat: "pret", exercice, chantierActif, clotures, decisions });
      })
      .catch((error) => {
        if (annule) return;
        console.error("[action/decision] échec du chargement :", error);
        setContexte({
          etat: "erreur",
          message: estTableDecisionsAbsente(error)
            ? "Le dossier de décision n'est pas encore activé sur votre espace (migration à exécuter)."
            : "Impossible de charger le dossier de décision pour le moment.",
        });
      });
    return () => {
      annule = true;
    };
  }, [depot, rechargement]);

  const recharger = useCallback((message: string | null = null) => {
    setAnnonce(message);
    setRechargement((n) => n + 1);
  }, []);

  if (contexte.etat === "chargement") {
    return (
      <section className="passe action decision">
        <p className="passe-message">Chargement du dossier de décision…</p>
      </section>
    );
  }
  if (contexte.etat === "erreur") {
    return (
      <section className="passe action decision">
        <p className="login-erreur">{contexte.message}</p>
        <div>
          <button type="button" className="btn-secondaire" onClick={() => recharger()}>
            Réessayer
          </button>
        </div>
      </section>
    );
  }

  const { exercice, chantierActif, clotures, decisions } = contexte;
  // Dossier courant : celui du chantier en cours, ou celui préparé avant tout lancement.
  const cible = chantierActif?.chantier.id ?? null;
  const duDossier = decisions.filter((d) => d.initiativeId === cible);
  const brouillon = duDossier.find((d) => d.statut === "draft") ?? null;
  const validees = decisions.filter((d) => d.statut === "validated").sort((a, b) => ((a.valideeLe ?? "") < (b.valideeLe ?? "") ? 1 : -1));
  const valideesDuDossier = validees.filter((d) => d.initiativeId === cible);
  const derniere = valideesDuDossier[0] ?? null;
  const consultee = vue.type === "consultation" ? (validees.find((d) => d.id === vue.id) ?? null) : null;
  const revisees = new Set(validees.map((d) => d.revisesId).filter((id): id is string => id !== null));

  const reviser = async (ligne: LigneDecision) => {
    if (!ligne.photographie) return;
    try {
      await depot.creerBrouillon(cible, dossierDeRevision(ligne.photographie), ligne.id);
      setVue({ type: "courant" });
      recharger("Nouvelle version ouverte : la décision validée reste conservée telle quelle.");
    } catch (error) {
      console.error("[action/decision] révision impossible :", error);
      setAnnonce("Impossible d'ouvrir une révision pour le moment.");
    }
  };

  let corps;
  if (consultee) {
    corps = (
      <DecisionValidee
        ligne={consultee}
        organisation={props.organisation}
        revisee={revisees.has(consultee.id)}
        retour={() => setVue({ type: "courant" })}
      />
    );
  } else if (brouillon) {
    corps = (
      <DossierEnPreparation
        key={brouillon.id}
        brouillon={brouillon}
        props={props}
        aujourdhui={aujourdhui}
        exercice={exercice}
        chantierActif={chantierActif}
        clotures={clotures}
        numero={valideesDuDossier.length + 1}
        onValide={() => recharger("Décision validée : ses éléments sont figés. Vous pouvez télécharger le PDF de justification.")}
        onAbandon={() => recharger("Préparation abandonnée. Les décisions déjà validées sont conservées.")}
      />
    );
  } else if (derniere) {
    corps = (
      <DecisionValidee
        ligne={derniere}
        organisation={props.organisation}
        revisee={false}
        reviser={() => void reviser(derniere)}
        engager={!chantierActif ? props.onEngager : undefined}
      />
    );
  } else {
    corps = (
      <DossierVide
        chantier={chantierActif?.chantier.titre ?? null}
        demarrer={async () => {
          try {
            await depot.creerBrouillon(cible, dossierVide(), null);
            recharger();
          } catch (error) {
            console.error("[action/decision] création impossible :", error);
            setAnnonce("Impossible de créer le dossier pour le moment.");
          }
        }}
      />
    );
  }

  return (
    <section className="passe action decision">
      {annonce && (
        <p className="action-annonce" role="status">
          {annonce}
        </p>
      )}
      {corps}
      {validees.length > 0 && (
        <HistoriqueDecisions
          validees={validees}
          revisees={revisees}
          exercice={exercice}
          active={consultee?.id ?? (brouillon ? null : derniere?.id ?? null)}
          ouvrir={(id) => {
            setAnnonce(null);
            setVue(derniere && id === derniere.id && !brouillon ? { type: "courant" } : { type: "consultation", id });
          }}
        />
      )}
    </section>
  );
}

// --- Dossier vide --------------------------------------------------------------------------------

function DossierVide({ chantier, demarrer }: { chantier: string | null; demarrer: () => Promise<void> }) {
  const [enCours, setEnCours] = useState(false);
  return (
    <div className="action-vide">
      <p className="eyebrow">Signal → Compréhension → Décision</p>
      <h3 className="action-vide__titre">{chantier ? "Ce chantier n'a pas de dossier de décision" : "Pourquoi agir ?"}</h3>
      <p className="action-vide__texte">
        {chantier
          ? `Le chantier « ${chantier} » a été lancé sans justification enregistrée. Vous pouvez constituer son dossier maintenant : il sera daté d'aujourd'hui, pas du lancement.`
          : "Réunissez les éléments de Novanta qui justifient d'engager un chantier — indicateurs, évolutions, projections, constats —, évaluez-les, puis formulez votre décision. À la validation, tout est figé et conservé, avec son PDF."}
      </p>
      <div>
        <button
          type="button"
          className="btn-add"
          disabled={enCours}
          onClick={async () => {
            setEnCours(true);
            await demarrer();
            setEnCours(false);
          }}
        >
          {enCours ? "Création…" : "Prendre une décision"}
        </button>
      </div>
    </div>
  );
}

// --- Dossier en préparation ----------------------------------------------------------------------

type EtatPasse =
  | { etat: "inutile" }
  | { etat: "chargement" }
  | { etat: "erreur"; message: string }
  | { etat: "pret"; debut: string; avecBfr: boolean; avecFactures: boolean; actualisation: number; resultat: DonneesPasseChargees };
type EtatFutur = { etat: "inutile" } | { etat: "chargement" } | { etat: "erreur"; message: string } | { etat: "pret"; resultat: Awaited<ReturnType<DepotDecision["chargerProjection"]>> };
type EtatSauvegarde = "enregistre" | "en_attente" | "enregistrement" | "echec";

function DossierEnPreparation({
  brouillon,
  props,
  aujourdhui,
  exercice,
  chantierActif,
  clotures,
  numero,
  onValide,
  onAbandon,
}: {
  brouillon: LigneDecision;
  props: ActionDecisionProps;
  aujourdhui: string;
  exercice: ConfigExercice;
  chantierActif: ChantierCharge | null;
  clotures: ChantierCloture[];
  numero: number;
  onValide: () => void;
  onAbandon: () => void;
}) {
  const { depot, droits } = props;
  const [dossier, setDossier] = useState<DossierDecision>(brouillon.dossier);
  const [sauvegarde, setSauvegarde] = useState<EtatSauvegarde>("enregistre");
  const [actualisation, setActualisation] = useState(0);
  const [passe, setPasse] = useState<EtatPasse>({ etat: "inutile" });
  const [futur, setFutur] = useState<EtatFutur>({ etat: "inutile" });
  const [luesLe, setLuesLe] = useState<string>(new Date().toISOString());
  const minuteur = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aEnregistrer = useRef<DossierDecision | null>(null);

  // --- Enregistrement du dossier (différé, jamais perdu) ---
  const enregistrerMaintenant = useCallback(async () => {
    if (minuteur.current) clearTimeout(minuteur.current);
    minuteur.current = null;
    const contenu = aEnregistrer.current;
    if (!contenu) return;
    aEnregistrer.current = null;
    setSauvegarde("enregistrement");
    try {
      await depot.enregistrerBrouillon(brouillon.id, contenu);
      setSauvegarde(aEnregistrer.current ? "en_attente" : "enregistre");
    } catch (error) {
      console.error("[action/decision] enregistrement impossible :", error);
      aEnregistrer.current = aEnregistrer.current ?? contenu;
      setSauvegarde("echec");
      throw error;
    }
  }, [depot, brouillon.id]);

  const modifier = (suivant: DossierDecision) => {
    setDossier(suivant);
    aEnregistrer.current = suivant;
    setSauvegarde("en_attente");
    if (minuteur.current) clearTimeout(minuteur.current);
    minuteur.current = setTimeout(() => void enregistrerMaintenant().catch(() => {}), 700);
  };

  useEffect(
    () => () => {
      // Quitter l'écran n'abandonne jamais une saisie en attente.
      if (minuteur.current) clearTimeout(minuteur.current);
      if (aEnregistrer.current) void depot.enregistrerBrouillon(brouillon.id, aEnregistrer.current).catch(() => {});
    },
    [depot, brouillon.id]
  );

  // --- Données sources : lues à la demande, relues à chaque actualisation ---
  const elements = dossier.elements;
  const debutPnl = debutFenetrePasse(elements, exercice, aujourdhui);
  const avecChantierActif = chantierActif !== null && elements.some((e) => e.source.type === "action_chantier" && e.source.initiativeId === chantierActif.chantier.id);
  const debutChantier = avecChantierActif && chantierActif!.chantier.periode.debut <= aujourdhui ? chantierActif!.chantier.periode.debut : null;
  const debutRequis = [debutPnl, debutChantier].filter((d): d is string => d !== null).sort()[0] ?? null;
  const besoinsElements = besoinsDuDossier(elements);
  const besoinsChantier = avecChantierActif ? besoinsDonnees(chantierActif!.chantier.kpis.map((k) => k.cle)) : { bfr: false, factures: false };
  const avecBfr = besoinsElements.bfr || besoinsChantier.bfr;
  const avecFactures = besoinsElements.factures || besoinsChantier.factures;
  const besoinPasse = debutRequis !== null || avecBfr;
  const besoinFutur = elements.some((e) => e.source.type === "futur_projection");
  // Fenêtre déjà lue suffisante (même actualisation, période couverte, BFR lu) ? Sinon : relecture.
  const passeRef = useRef(passe);
  passeRef.current = passe;
  useEffect(() => {
    if (!besoinPasse) return;
    const courant = passeRef.current;
    const couvre =
      courant.etat === "pret" &&
      courant.actualisation === actualisation &&
      (debutRequis === null || courant.debut <= debutRequis) &&
      (!avecBfr || courant.avecBfr) &&
      (!avecFactures || courant.avecFactures);
    if (couvre) return;
    let annule = false;
    const debut = debutRequis ?? aujourdhui;
    setPasse({ etat: "chargement" });
    depot
      .chargerPasse({ debut, fin: aujourdhui }, { bfr: avecBfr, factures: avecFactures })
      .then((resultat) => {
        if (annule) return;
        setPasse({ etat: "pret", debut, avecBfr, avecFactures, actualisation, resultat });
        setLuesLe(new Date().toISOString());
      })
      .catch((error) => {
        if (annule) return;
        console.error("[action/decision] lecture du module Passé impossible :", error);
        setPasse({ etat: "erreur", message: "Données du module Passé illisibles pour le moment : réessayez l'actualisation." });
      });
    return () => {
      annule = true;
    };
  }, [besoinPasse, debutRequis, avecBfr, avecFactures, actualisation, aujourdhui, depot]);

  useEffect(() => {
    if (!besoinFutur) return;
    let annule = false;
    setFutur({ etat: "chargement" });
    depot
      .chargerProjection()
      .then((resultat) => {
        if (annule) return;
        setFutur({ etat: "pret", resultat });
        setLuesLe(new Date().toISOString());
      })
      .catch((error) => {
        if (annule) return;
        console.error("[action/decision] lecture de la projection impossible :", error);
        setFutur({ etat: "erreur", message: "Projection du module Futur illisible pour le moment : réessayez l'actualisation." });
      });
    return () => {
      annule = true;
    };
  }, [besoinFutur, actualisation, depot]);

  // --- Chantiers lisibles (Action) : le suivi en cours, les photographies des clôturés ---
  const chantiers: ChantierSource[] = useMemo(() => {
    const liste: ChantierSource[] = [];
    if (chantierActif) {
      const { chantier, valeursManuelles } = chantierActif;
      const pret = passe.etat === "pret" && (!debutChantier || passe.debut <= debutChantier);
      liste.push({
        id: chantier.id,
        titre: chantier.titre,
        statut: "active",
        clotureLe: null,
        libellePeriode: libellePeriode(chantier.typePeriode, chantier.periode, exercice),
        suivis: chantier.periode.debut > aujourdhui
          ? chantier.kpis.map((k) => suivreKpi(k, chantier, { transactions: [], axeId: null, mappings: new Map(), ajustements: [], premiereOperation: null, situationsBfr: [] }, valeursManuelles, aujourdhui))
          : pret && passe.etat === "pret"
            ? chantier.kpis.map((k) => suivreKpi(k, chantier, passe.resultat.donnees, valeursManuelles, aujourdhui))
            : null,
      });
    }
    for (const c of clotures) {
      if (!c.photographie) continue;
      liste.push({ id: c.id, titre: c.titre, statut: "completed", clotureLe: c.clotureLe, libellePeriode: c.photographie.libellePeriode, suivis: c.photographie.cartes.map((carte) => carte.suivi) });
    }
    return liste;
  }, [chantierActif, clotures, passe, exercice, aujourdhui, debutChantier]);

  const sources: SourcesDecision = {
    aujourdhui,
    exercice,
    droits,
    passe: passe.etat === "pret" ? passe.resultat : null,
    passeErreur: passe.etat === "erreur" ? passe.message : null,
    futur: futur.etat === "pret" ? futur.resultat : undefined,
    futurErreur: futur.etat === "erreur" ? futur.message : null,
    chantiers,
  };
  const lectures = useMemo(
    () => new Map(elements.map((e) => [e.id, lireElement(e.source, sources)] as const)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [elements, passe, futur, chantiers, droits, exercice, aujourdhui]
  );
  const lectureEnCours = (besoinPasse && passe.etat === "chargement") || (besoinFutur && futur.etat === "chargement");

  // --- Édition ---
  const majElement = (id: string, maj: Partial<ElementDossier>) =>
    modifier({ ...dossier, elements: dossier.elements.map((e) => (e.id === id ? { ...e, ...maj } : e)) });
  const ajouter = (source: SourceElement) =>
    modifier({ ...dossier, elements: [...dossier.elements, { id: nouvelId(), source, critere: null, reponse: null, statut: "non_evalue", commentaire: "" }] });
  const majDecision = (maj: Partial<TexteDecision>) => modifier({ ...dossier, decision: { ...dossier.decision, ...maj } });

  // --- Validation ---
  const [validation, setValidation] = useState<{ ouverte: boolean; enCours: boolean; erreur: string | null; tentative: boolean }>({
    ouverte: false,
    enCours: false,
    erreur: null,
    tentative: false,
  });
  const erreur = lectureEnCours ? "Les éléments sont encore en cours de lecture." : erreurValidation(dossier, lectures, chantierActif !== null);
  const valider = async () => {
    if (erreur) return;
    setValidation((v) => ({ ...v, enCours: true, erreur: null }));
    try {
      const chantier = chantierActif
        ? {
            id: chantierActif.chantier.id,
            titre: chantierActif.chantier.titre,
            changement: chantierActif.chantier.changement,
            libellePeriode: libellePeriode(chantierActif.chantier.typePeriode, chantierActif.chantier.periode, exercice),
            periode: chantierActif.chantier.periode,
          }
        : null;
      // Exactement ce qui est affiché : les lectures de l'écran, pas une relecture.
      const photo = photographierDecision(dossier, lectures, {
        organisation: props.organisation,
        donneesLuesLe: luesLe,
        decideur: props.utilisateur,
        chantier,
        revisesId: brouillon.revisesId,
        numero,
      });
      aEnregistrer.current = null;
      if (minuteur.current) clearTimeout(minuteur.current);
      await depot.valider(brouillon.id, dossier, photo);
      onValide();
    } catch (error) {
      console.error("[action/decision] validation impossible :", error);
      setValidation((v) => ({ ...v, enCours: false, erreur: "Validation impossible pour le moment. Votre dossier est conservé." }));
    }
  };

  const [abandon, setAbandon] = useState(false);

  return (
    <>
      <header className="action-chantier">
        <div className="action-chantier__texte">
          <p className="eyebrow">{brouillon.revisesId ? `Dossier de décision · révision (version ${numero})` : "Dossier de décision"}</p>
          <h3 className="action-chantier__titre">{chantierActif?.chantier.titre ?? (dossier.decision.retenue.trim() || "Décision en préparation")}</h3>
          <p className="decision-etat">
            <span className="action-statut action-statut--en-cours">En préparation</span>
            <span>
              Données dynamiques{lectureEnCours ? " — lecture en cours…" : `, lues le ${horodatageCourt(luesLe)}`}. Elles seront figées à la validation.
            </span>
          </p>
          <p className="decision-sauvegarde" aria-live="polite">
            {sauvegarde === "enregistre" ? "Dossier enregistré" : sauvegarde === "echec" ? "Échec de l'enregistrement — vos saisies sont gardées à l'écran" : "Enregistrement…"}
          </p>
        </div>
        <div className="action-chantier__actions">
          <button type="button" className="btn-secondaire" onClick={() => setActualisation((n) => n + 1)} disabled={lectureEnCours || elements.length === 0}>
            Actualiser les données
          </button>
        </div>
      </header>

      <div className="decision-bloc">
        <div className="decision-bloc__entete">
          <h4 className="eyebrow eyebrow--encre">Éléments justificatifs · {elements.length}</h4>
          <p className="passe-message">Indicateurs, évolutions, projections, constats : autant d'éléments que nécessaire, dans l'ordre de votre raisonnement.</p>
        </div>
        {elements.length === 0 && <p className="passe-message">Aucun élément pour l'instant : ajoutez ceux qui fondent votre décision.</p>}
        <ol className="decision-elements">
          {elements.map((e, i) => (
            <CarteElement
              key={e.id}
              element={e}
              rang={i + 1}
              total={elements.length}
              lecture={lectures.get(e.id)!}
              exercice={exercice}
              aujourdhui={aujourdhui}
              onChange={(maj) => majElement(e.id, maj)}
              onDeplacer={(sens) => modifier({ ...dossier, elements: deplacerElement(dossier.elements, e.id, sens) })}
              onRetirer={() => modifier({ ...dossier, elements: dossier.elements.filter((x) => x.id !== e.id) })}
            />
          ))}
        </ol>
        <AjoutElement droits={droits} exercice={exercice} aujourdhui={aujourdhui} chantierActif={chantierActif} clotures={clotures} ajouter={ajouter} />
      </div>

      <BlocDecision decision={dossier.decision} chantier={chantierActif?.chantier ?? null} onChange={majDecision} tentative={validation.tentative} />

      <Recapitulatif
        lignes={elements.map((e) => {
          const lecture = lectures.get(e.id)!;
          const evaluation = evaluerElement(e.critere, e.reponse, lecture);
          return {
            id: e.id,
            lecture,
            critere: e.critere,
            evaluation,
            statut: e.statut,
            commentaire: e.commentaire,
            aRevoir: reevaluationNecessaire(e, signatureEvaluation(evaluation, lecture)),
          };
        })}
      />

      <div className="decision-validation">
        {validation.ouverte ? (
          <div className="action-confirmation" role="alertdialog" aria-labelledby="decision-validation-titre">
            <p id="decision-validation-titre" className="action-confirmation__titre">
              Valider la décision ?
            </p>
            <p>
              Les {elements.length} élément{elements.length > 1 ? "s" : ""} seront figés exactement tels qu'affichés (données lues le {horodatageCourt(luesLe)}), avec vos
              critères, statuts et commentaires. La décision ne se modifiera plus : une révision ouvrira une nouvelle version, l'originale restant conservée.
            </p>
            <div className="action-confirmation__boutons">
              <button type="button" className="btn-secondaire" onClick={() => setValidation((v) => ({ ...v, ouverte: false }))} disabled={validation.enCours}>
                Annuler
              </button>
              <button type="button" className="btn-add" onClick={() => void valider()} disabled={validation.enCours || Boolean(erreur)}>
                {validation.enCours ? "Validation…" : "Valider définitivement"}
              </button>
            </div>
            {validation.erreur && <p className="login-erreur">{validation.erreur}</p>}
          </div>
        ) : (
          <div className="decision-validation__ligne">
            <button
              type="button"
              className="btn-add"
              onClick={() => setValidation((v) => ({ ...v, tentative: true, ouverte: !erreur }))}
              disabled={lectureEnCours}
            >
              Valider la décision
            </button>
            {validation.tentative && erreur && <p className="login-erreur">{erreur}</p>}
          </div>
        )}
        <div className="action-zone-secondaire">
          {abandon ? (
            <div className="action-confirmation" role="alertdialog" aria-label="Abandonner la préparation">
              <p>Abandonner ce dossier en préparation ? Ses éléments et évaluations seront supprimés. Les décisions déjà validées ne sont pas touchées.</p>
              <div className="action-confirmation__boutons">
                <button type="button" className="btn-secondaire" onClick={() => setAbandon(false)}>
                  Garder le dossier
                </button>
                <button
                  type="button"
                  className="btn-add"
                  onClick={async () => {
                    aEnregistrer.current = null;
                    if (minuteur.current) clearTimeout(minuteur.current);
                    try {
                      await depot.abandonner(brouillon.id);
                      onAbandon();
                    } catch (error) {
                      console.error("[action/decision] abandon impossible :", error);
                    }
                  }}
                >
                  Abandonner
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="action-lien-secondaire" onClick={() => setAbandon(true)}>
              Abandonner la préparation
            </button>
          )}
        </div>
      </div>
    </>
  );
}

function nouvelId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `e-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const formatHorodatageCourt = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
function horodatageCourt(iso: string): string {
  return formatHorodatageCourt.format(new Date(iso));
}

function lireNombre(saisie: string): number | null {
  const nettoye = saisie.replace(/[\s  €%]/g, "").replace("pts", "").replace(",", ".");
  if (nettoye === "" || !/^[-+]?\d+(\.\d+)?$/.test(nettoye)) return null;
  return Number(nettoye);
}

// --- Carte d'un élément --------------------------------------------------------------------------

function CarteElement({
  element,
  rang,
  total,
  lecture,
  exercice,
  aujourdhui,
  onChange,
  onDeplacer,
  onRetirer,
}: {
  element: ElementDossier;
  rang: number;
  total: number;
  lecture: LectureElement;
  exercice: ConfigExercice;
  aujourdhui: string;
  onChange: (maj: Partial<ElementDossier>) => void;
  onDeplacer: (sens: -1 | 1) => void;
  onRetirer: () => void;
}) {
  // Recalculé à chaque modification (période, critère, seuil, données) : jamais un résultat périmé.
  const evaluation = evaluerElement(element.critere, element.reponse, lecture);
  const signature = signatureEvaluation(evaluation, lecture);
  return (
    <li className="decision-element">
      <div className="decision-element__entete">
        <span className="decision-element__rang">{rang}</span>
        <div className="decision-element__titre">
          <strong>{lecture.libelle}</strong>
          <span>{[lecture.origine, lecture.mention].filter(Boolean).join(" · ")}</span>
        </div>
        <div className="decision-element__outils">
          <button type="button" className="decision-outil" onClick={() => onDeplacer(-1)} disabled={rang === 1} aria-label={`Monter « ${lecture.libelle} »`}>
            ↑
          </button>
          <button type="button" className="decision-outil" onClick={() => onDeplacer(1)} disabled={rang === total} aria-label={`Descendre « ${lecture.libelle} »`}>
            ↓
          </button>
          <button type="button" className="action-lien-secondaire" onClick={onRetirer}>
            Retirer
          </button>
        </div>
      </div>
      <div className="decision-element__corps">
        <div className="decision-element__donnees">
          <ReglagesSource source={element.source} exercice={exercice} aujourdhui={aujourdhui} onChange={(source) => onChange({ source })} />
          <LectureAffichee lecture={lecture} evaluation={evaluation} />
        </div>
        <Evaluation element={element} lecture={lecture} evaluation={evaluation} signature={signature} onChange={onChange} />
      </div>
    </li>
  );
}

/** Réglages modifiables de la source (période, comparaison ; texte d'une saisie libre). */
function ReglagesSource({
  source,
  exercice,
  aujourdhui,
  onChange,
}: {
  source: SourceElement;
  exercice: ConfigExercice;
  aujourdhui: string;
  onChange: (source: SourceElement) => void;
}) {
  if (source.type === "passe_pnl") {
    const periodes = periodesChoisissables(source.typePeriode, aujourdhui, exercice);
    const choisie = periodes.find((p) => p.debut === source.periodeDebut) ? source.periodeDebut : "";
    return (
      <div className="decision-reglages">
        <div className="selecteur" role="radiogroup" aria-label="Type de période">
          {TYPES_PERIODE.map((t) => (
            <button
              key={t.cle}
              type="button"
              role="radio"
              aria-checked={source.typePeriode === t.cle}
              className={`btn-secondaire${source.typePeriode === t.cle ? " btn-module--actif" : ""}`}
              onClick={() => onChange({ ...source, typePeriode: t.cle, periodeDebut: dernierePeriodeClose(t.cle, aujourdhui, exercice).debut })}
            >
              {t.libelle}
            </button>
          ))}
        </div>
        <select aria-label="Période de référence" value={choisie} onChange={(e) => onChange({ ...source, periodeDebut: e.target.value })}>
          {!choisie && <option value="">{source.periodeDebut}</option>}
          {periodes.map((p) => (
            <option key={p.debut} value={p.debut}>
              {p.libelle}
              {p.enCours ? " (en cours)" : ""}
            </option>
          ))}
        </select>
        <select aria-label="Comparaison" value={source.comparaison} onChange={(e) => onChange({ ...source, comparaison: e.target.value as Comparaison })}>
          {(Object.keys(LIBELLES_COMPARAISON) as Comparaison[]).map((c) => (
            <option key={c} value={c}>
              {LIBELLES_COMPARAISON[c]}
            </option>
          ))}
        </select>
      </div>
    );
  }
  if (source.type === "passe_bfr") {
    return (
      <div className="decision-reglages">
        <select aria-label="Comparaison" value={source.comparaison} onChange={(e) => onChange({ ...source, comparaison: e.target.value === "precedente" ? "precedente" : "aucune" })}>
          <option value="aucune">Sans comparaison</option>
          <option value="precedente">vs situation validée précédente</option>
        </select>
      </div>
    );
  }
  if (source.type === "saisie_libre") {
    return (
      <div className="decision-reglages decision-reglages--saisie">
        <div className="action-champ">
          <label>Intitulé</label>
          <input type="text" maxLength={200} value={source.intitule} onChange={(e) => onChange({ ...source, intitule: e.target.value })} placeholder="Ex. Départ annoncé d'un client clé" />
        </div>
        <div className="action-champ">
          <label>Constat, valeur ou description</label>
          <textarea rows={2} maxLength={500} value={source.valeur} onChange={(e) => onChange({ ...source, valeur: e.target.value })} />
        </div>
        <div className="action-champ">
          <label>Source (facultatif)</label>
          <input type="text" maxLength={200} value={source.origine} onChange={(e) => onChange({ ...source, origine: e.target.value })} placeholder="Ex. Comité commercial du 2 déc." />
        </div>
      </div>
    );
  }
  return null;
}

/** Ce que l'élément indique — identique en préparation et une fois figé. */
function LectureAffichee({ lecture, evaluation = null }: { lecture: LectureElement; evaluation?: EvaluationElement | null }) {
  const absente = lecture.valeur === null && lecture.valeurTexte === null;
  return (
    <div className="decision-lecture">
      {lecture.periode && (
        <p className="decision-lecture__periode">
          {lecture.periode.libelle}
          {lecture.periode.debut && lecture.periode.fin && lecture.periode.debut !== lecture.periode.fin && (
            <span>
              {" "}
              · du {formatJourLong(lecture.periode.debut)} au {formatJourLong(lecture.periode.fin)}
            </span>
          )}
          {lecture.provisoire && <span className="action-badge action-badge--neutre">Provisoire</span>}
        </p>
      )}
      <p className={`decision-lecture__valeur${absente ? " decision-lecture__valeur--absente" : ""}${lecture.unite === "texte" ? " decision-lecture__valeur--texte" : ""}`}>
        {absente ? "Indisponible" : formatValeurLecture(lecture)}
      </p>
      {lecture.raison && (
        <p className="decision-lecture__raison">
          {lecture.cause && lecture.valeur === null && lecture.valeurTexte === null ? `${LIBELLES_CAUSE[lecture.cause]} — ` : ""}
          {lecture.raison}
        </p>
      )}
      {lecture.comparaison && (
        <p className="decision-lecture__comparaison">
          {lecture.comparaison.libelle} :{" "}
          <strong>{lecture.comparaison.valeur !== null ? formatNombreUnite(lecture.comparaison.valeur, lecture.unite, lecture.uniteLibre) : "—"}</strong>
          {lecture.comparaison.evolution !== null ? (
            <span className="decision-lecture__evolution"> · {formatEvolution(lecture.comparaison.evolution, lecture.comparaison.uniteEvolution)}</span>
          ) : (
            <span> · évolution non calculable{lecture.comparaison.raison ? ` (${lecture.comparaison.raison.replace(/\.$/, "")})` : ""}</span>
          )}
        </p>
      )}
      {lecture.serie &&
        (lecture.serie.historique ? (
          <GraphiqueHistorique serie={lecture.serie} evaluation={evaluation?.historique ?? null} />
        ) : (
          <MiniGraphique serie={lecture.serie} />
        ))}
      {(lecture.parametres.length > 0 || lecture.avertissements.length > 0) && (
        <details className="decision-lecture__details">
          <summary>Paramètres, hypothèses et contexte{lecture.avertissements.length > 0 ? ` · ${lecture.avertissements.length} avertissement${lecture.avertissements.length > 1 ? "s" : ""}` : ""}</summary>
          <dl>
            {lecture.parametres.map((p) => (
              <div key={p.libelle}>
                <dt>{p.libelle}</dt>
                <dd>{p.valeur}</dd>
              </div>
            ))}
          </dl>
          {lecture.avertissements.length > 0 && (
            <ul className="action-kpi__messages action-kpi__messages--alerte">
              {lecture.avertissements.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          )}
        </details>
      )}
    </div>
  );
}

/** Graphique d'un élément : barres (mois, situations) ou courbe (projection), redessiné depuis la série. */
export function MiniGraphique({ serie }: { serie: SerieLecture }) {
  const valeurs = serie.points.map((p) => p.valeur).filter((v): v is number => v !== null);
  if (valeurs.length === 0) return null;
  const L = 320;
  const H = 64;
  const max = Math.max(0, ...valeurs);
  const min = Math.min(0, ...valeurs);
  const etendue = max - min || 1;
  const y = (v: number) => ((max - v) / etendue) * H;
  const n = serie.points.length;
  const etiquette = (v: number) => (serie.unite === "eur" ? formatKiloEuros(v, Math.abs(v) < 10_000 ? 1 : 0) : formatNombreUnite(v, serie.unite, null));
  const resume = `${serie.titre} : de ${serie.points[0].libelle} à ${serie.points[n - 1].libelle}, entre ${etiquette(min)} et ${etiquette(max)}.`;
  return (
    <figure className="decision-graphique">
      <figcaption>{serie.titre}</figcaption>
      <svg viewBox={`0 0 ${L} ${H + 2}`} preserveAspectRatio="none" role="img" aria-label={resume}>
        <line x1={0} x2={L} y1={y(0)} y2={y(0)} className="decision-graphique__zero" />
        {serie.forme === "barres"
          ? serie.points.map((p, i) => {
              const pas = L / n;
              const l = Math.min(22, pas * 0.62);
              const x = i * pas + (pas - l) / 2;
              if (p.valeur === null) return <line key={i} x1={x} x2={x + l} y1={y(0)} y2={y(0)} className="decision-graphique__vide" />;
              return (
                <rect key={i} x={x} y={Math.min(y(p.valeur), y(0))} width={l} height={Math.max(1, Math.abs(y(p.valeur) - y(0)))} className={p.valeur < 0 ? "decision-graphique__negatif" : "decision-graphique__barre"}>
                  <title>{`${p.libelle} : ${etiquette(p.valeur)}`}</title>
                </rect>
              );
            })
          : (
              <polyline
                className="decision-graphique__courbe"
                points={serie.points
                  .map((p, i) => (p.valeur === null ? null : `${n === 1 ? L / 2 : (i / (n - 1)) * L},${y(p.valeur)}`))
                  .filter(Boolean)
                  .join(" ")}
              />
            )}
      </svg>
      <div className="decision-graphique__axe">
        <span>{serie.points[0].libelle}</span>
        <span>
          {etiquette(min)} → {etiquette(max)}
        </span>
        <span>{serie.points[n - 1].libelle}</span>
      </div>
    </figure>
  );
}

// --- Évaluation d'un élément ------------------------------------------------------------------------

/** Le calcul de Novanta, en clair : résultat global, cause réelle, décompte, moyenne et ses limites. */
export function ResultatCalcule({ critere, evaluation, lecture }: { critere: Critere; evaluation: EvaluationElement; lecture: LectureElement }) {
  const { resultat, raison, cause, historique } = evaluation;
  const portee = critere.type === "seuil" ? porteeDuCritere(critere) : null;
  const unite = lecture.unite;
  return (
    <div className="decision-calcul">
      <p className={`decision-resultat decision-resultat--${resultat}`}>
        {critere.type === "seuil" && portee !== "periode" ? `Résultat global (${libellePortee(portee!).toLowerCase()}) : ` : ""}
        {LIBELLES_RESULTAT[resultat]}
        {critere.type === "seuil" && (resultat === "satisfait" || resultat === "non_satisfait") && " — calcul de Novanta"}
        {critere.type === "qualitatif" && (resultat === "satisfait" || resultat === "non_satisfait") && " — appréciation du décideur"}
      </p>
      {raison && resultat !== "satisfait" && resultat !== "non_satisfait" && (
        <p className="decision-lecture__raison">{texteCause(raison, cause, portee !== null && portee !== "periode")}</p>
      )}
      {historique && critere.type === "seuil" && (
        <>
          <ul className="decision-decompte" aria-label="Décompte période par période">
            {lignesDecompte(historique).map((l) => (
              <li key={l.cle}>
                <strong>{l.libelle} :</strong> {l.texte}
              </li>
            ))}
          </ul>
          {portee === "periode" && <p className="decision-note">Le résultat porte sur la seule période sélectionnée ; le décompte de l'historique est donné pour information.</p>}
          {portee === "moyenne" && (
            <>
              <p className="decision-note">
                Moyenne utilisée :{" "}
                <strong>{historique.moyenne === null ? "aucune (aucune période évaluable)" : formatNombreUnite(historique.moyenne, unite, lecture.uniteLibre)}</strong>
                {historique.moyenne !== null && ` — moyenne simple de ${formatDecompte(historique.evaluables, historique.total, historique.granularite, " évaluables")}`}
                {historique.nonEvaluables > 0 && historique.moyenne !== null && " (partielle)"}.
              </p>
              {(unite === "pct" || unite === "jours") && (
                <p className="decision-note">
                  Limite : moyenne {unite === "pct" ? "des taux" : "des délais"} de chaque période, non pondérée{unite === "pct" ? " par les encaissements" : " par les montants"}.{" "}
                  {lecture.historiqueAgrege && (
                    <>
                      {lecture.historiqueAgrege.libelle} :{" "}
                      {lecture.historiqueAgrege.valeur === null
                        ? `non calculable${lecture.historiqueAgrege.raison ? ` (${lecture.historiqueAgrege.raison.replace(/\.$/, "")})` : ""}`
                        : formatNombreUnite(lecture.historiqueAgrege.valeur, unite, null)}{" "}
                      — donné pour information, il n'entre pas dans le critère.
                    </>
                  )}
                </p>
              )}
            </>
          )}
          {portee === "chaque" && <p className="decision-note">Satisfait seulement si chaque période évaluée respecte le seuil, sans période non évaluable.</p>}
          {portee === "frequence" && historique.frequence !== null && (
            <p className="decision-note">
              Fréquence minimale : {formatTauxPct(historique.frequence)} des périodes évaluées. Taux atteint :{" "}
              {historique.tauxSatisfaction === null ? "aucun" : formatTauxPct(historique.tauxSatisfaction)} (comparé sans arrondi).
            </p>
          )}
        </>
      )}
    </div>
  );
}

function Evaluation({
  element,
  lecture,
  evaluation,
  signature,
  onChange,
}: {
  element: ElementDossier;
  lecture: LectureElement;
  evaluation: EvaluationElement;
  signature: string;
  onChange: (maj: Partial<ElementDossier>) => void;
}) {
  const critere = element.critere;
  const resultat = evaluation.resultat;
  const [seuilSaisi, setSeuilSaisi] = useState(critere?.type === "seuil" && critere.seuil !== null ? String(critere.seuil).replace(".", ",") : "");
  const [frequenceSaisie, setFrequenceSaisie] = useState(
    critere?.type === "seuil" && critere.frequence !== null && critere.frequence !== undefined ? String(critere.frequence).replace(".", ",") : ""
  );
  const typeCritere = !critere ? "aucun" : critere.type === "qualitatif" ? "qualitatif" : critere.porte === "evolution" ? "evolution" : "valeur";
  const suggestion = statutSuggere(resultat);
  const seuilInvalide = critere?.type === "seuil" && seuilSaisi.trim() !== "" && lireNombre(seuilSaisi) === null;
  const frequenceLue = lireNombre(frequenceSaisie);
  const frequenceInvalide = frequenceSaisie.trim() !== "" && (frequenceLue === null || frequenceLue < 0 || frequenceLue > 100);
  const avecHistorique = historiquePossible(lecture);
  const portee = critere?.type === "seuil" ? porteeDuCritere(critere) : "periode";
  const aRevoir = reevaluationNecessaire(element, signature);
  const id = element.id;
  // Un statut posé (ou confirmé) retient le calcul qu'il voyait : s'il change, il sera signalé.
  const poserStatut = (statut: StatutEvaluation) => onChange({ statut, signature: statut === "non_evalue" ? null : signature });

  const choisirType = (type: string) => {
    if (type === "aucun") return onChange({ critere: null, reponse: null });
    if (type === "qualitatif") return onChange({ critere: { type: "qualitatif", texte: critere?.type === "qualitatif" ? critere.texte : "" } });
    // Pas de seuil saisi : le critère attend sa valeur (jamais 0 par défaut).
    const seuil = lireNombre(seuilSaisi);
    const operateur = critere?.type === "seuil" ? critere.operateur : ">=";
    if (type === "evolution") return onChange({ critere: { type: "seuil", porte: "evolution", operateur, seuil }, reponse: null });
    const precedent = critere?.type === "seuil" && critere.porte === "valeur" ? critere : null;
    onChange({
      critere: {
        type: "seuil",
        porte: "valeur",
        operateur,
        seuil,
        ...(precedent?.portee ? { portee: precedent.portee } : {}),
        ...(precedent?.portee === "frequence" ? { frequence: precedent.frequence ?? null } : {}),
      },
      reponse: null,
    });
  };
  const choisirPortee = (p: PorteeCritere) => {
    if (critere?.type !== "seuil") return;
    const { portee: _ancienne, frequence: _f, ...reste } = critere;
    void _ancienne;
    void _f;
    if (p === "periode") return onChange({ critere: reste });
    onChange({ critere: { ...reste, portee: p, ...(p === "frequence" ? { frequence: frequenceLue !== null && !frequenceInvalide ? frequenceLue : null } : {}) } });
  };

  return (
    <div className="decision-evaluation">
      <div className="action-champ">
        <label htmlFor={`critere-${id}`}>Critère d'évaluation</label>
        <select id={`critere-${id}`} value={typeCritere} onChange={(e) => choisirType(e.target.value)}>
          <option value="aucun">Aucun critère</option>
          {seuilPossible(lecture) && <option value="valeur">Seuil sur la valeur</option>}
          {seuilPossible(lecture) && lecture.comparaison && <option value="evolution">Seuil sur l'évolution</option>}
          <option value="qualitatif">Critère qualitatif</option>
        </select>
      </div>
      {critere?.type === "seuil" && critere.porte === "valeur" && avecHistorique && (
        <div className="action-champ">
          <span className="decision-texte__libelle" id={`portee-${id}`}>
            Type d'objectif
          </span>
          <div className="selecteur" role="radiogroup" aria-labelledby={`portee-${id}`}>
            {PORTEES.map((p) => (
              <button
                key={p.cle}
                type="button"
                role="radio"
                aria-checked={portee === p.cle}
                title={p.description}
                className={`btn-secondaire${portee === p.cle ? " btn-module--actif" : ""}`}
                onClick={() => choisirPortee(p.cle)}
              >
                {p.libelle}
              </button>
            ))}
          </div>
          <p className="decision-note">{PORTEES.find((p) => p.cle === portee)?.description}</p>
        </div>
      )}
      {critere?.type === "seuil" && (
        <div className="decision-evaluation__seuil">
          {portee !== "periode" && <span className="decision-note">{portee === "moyenne" ? "Moyenne" : "Chaque période"}</span>}
          <select aria-label="Comparateur" value={critere.operateur} onChange={(e) => onChange({ critere: { ...critere, operateur: e.target.value as Operateur } })}>
            {OPERATEURS.map((o) => (
              <option key={o.cle} value={o.cle}>
                {o.libelle}
              </option>
            ))}
          </select>
          <span className="action-champ-unite">
            <input
              type="text"
              inputMode="decimal"
              aria-label="Seuil"
              value={seuilSaisi}
              aria-invalid={seuilInvalide}
              onChange={(e) => {
                setSeuilSaisi(e.target.value);
                const n = lireNombre(e.target.value);
                if (n !== null) onChange({ critere: { ...critere, seuil: n } });
                else if (e.target.value.trim() === "") onChange({ critere: { ...critere, seuil: null } });
              }}
            />
            <span>{uniteDuSeuil(critere, lecture)}</span>
          </span>
        </div>
      )}
      {seuilInvalide && <p className="login-erreur">Saisissez un nombre (ex. 100 000, -5 ou 3,5).</p>}
      {critere?.type === "seuil" && portee === "frequence" && (
        <div className="decision-evaluation__seuil">
          <label htmlFor={`frequence-${id}`} className="decision-note">
            Satisfait sur au moins
          </label>
          <span className="action-champ-unite">
            <input
              id={`frequence-${id}`}
              type="text"
              inputMode="decimal"
              value={frequenceSaisie}
              aria-invalid={frequenceInvalide}
              onChange={(e) => {
                setFrequenceSaisie(e.target.value);
                const n = lireNombre(e.target.value);
                onChange({ critere: { ...critere, frequence: n !== null && n >= 0 && n <= 100 ? n : null } });
              }}
            />
            <span>%</span>
          </span>
          <span className="decision-note">des périodes évaluées (fréquence minimale, distincte du seuil)</span>
        </div>
      )}
      {frequenceInvalide && <p className="login-erreur">La fréquence minimale s'exprime entre 0 et 100 %.</p>}
      {critere?.type === "qualitatif" && (
        <>
          <div className="action-champ">
            <label htmlFor={`critere-texte-${id}`}>Énoncé</label>
            <input
              id={`critere-texte-${id}`}
              type="text"
              maxLength={500}
              value={critere.texte}
              placeholder="Ex. Aucune rupture de trésorerie sur l'horizon"
              onChange={(e) => onChange({ critere: { type: "qualitatif", texte: e.target.value } })}
            />
          </div>
          <div className="action-champ">
            <label htmlFor={`reponse-${id}`}>Ce critère est-il satisfait ?</label>
            <select id={`reponse-${id}`} value={element.reponse ?? ""} onChange={(e) => onChange({ reponse: (e.target.value || null) as ReponseCritere | null })}>
              <option value="">— À dire</option>
              <option value="oui">Oui</option>
              <option value="non">Non</option>
              <option value="indetermine">Indéterminé</option>
            </select>
          </div>
        </>
      )}
      {critere && <ResultatCalcule critere={critere} evaluation={evaluation} lecture={lecture} />}
      <div className="action-champ">
        <label htmlFor={`statut-${id}`}>Votre statut d'évaluation</label>
        <select id={`statut-${id}`} value={element.statut} onChange={(e) => poserStatut(e.target.value as StatutEvaluation)}>
          {STATUTS_EVALUATION.map((s) => (
            <option key={s.cle} value={s.cle}>
              {s.libelle}
            </option>
          ))}
        </select>
        {aRevoir && (
          <p className="decision-reevaluation" role="status">
            Le calcul de Novanta a changé depuis votre statut : réévaluation nécessaire.
            <button type="button" className="action-lien-secondaire" onClick={() => poserStatut(element.statut)}>
              Confirmer « {libelleStatut(element.statut)} »
            </button>
          </p>
        )}
        {suggestion && suggestion !== element.statut && (
          <p className="decision-suggestion">
            Le calcul propose « {libelleStatut(suggestion)} ».{" "}
            <button type="button" className="action-lien-secondaire" onClick={() => poserStatut(suggestion)}>
              Retenir
            </button>
          </p>
        )}
      </div>
      <div className="action-champ">
        <label htmlFor={`commentaire-${id}`}>Commentaire</label>
        <textarea
          id={`commentaire-${id}`}
          rows={2}
          maxLength={2000}
          value={element.commentaire}
          placeholder="Votre appréciation, une réserve, un écart avec le critère…"
          onChange={(e) => onChange({ commentaire: e.target.value })}
        />
      </div>
    </div>
  );
}

// --- Ajout d'éléments ------------------------------------------------------------------------------

function AjoutElement({
  droits,
  exercice,
  aujourdhui,
  chantierActif,
  clotures,
  ajouter,
}: {
  droits: DroitsDecision;
  exercice: ConfigExercice;
  aujourdhui: string;
  chantierActif: ChantierCharge | null;
  clotures: ChantierCloture[];
  ajouter: (source: SourceElement) => void;
}) {
  const [ouvert, setOuvert] = useState(false);
  const [dernierAjout, setDernierAjout] = useState<string | null>(null);
  if (!ouvert) {
    return (
      <div>
        <button type="button" className="btn-secondaire" onClick={() => setOuvert(true)}>
          + Ajouter des éléments
        </button>
      </div>
    );
  }
  const moisDernier = dernierePeriodeClose("month", aujourdhui, exercice);
  const ajout = (source: SourceElement, libelle: string) => {
    ajouter(source);
    setDernierAjout(libelle);
  };
  const chantiers = [
    ...(chantierActif ? [{ id: chantierActif.chantier.id, titre: chantierActif.chantier.titre, etat: "en cours", kpis: chantierActif.chantier.kpis.map((k) => ({ id: k.id, libelle: k.cle === "custom" ? (k.nomPersonnalise ?? "Indicateur personnalisé") : (definitionLigneSure(k.cle) ?? k.cle) })) }] : []),
    ...clotures
      .filter((c) => c.photographie)
      .map((c) => ({ id: c.id, titre: c.titre, etat: "clôturé", kpis: c.photographie!.cartes.map((carte) => ({ id: carte.suivi.kpi.id, libelle: carte.suivi.libelle })) })),
  ];
  return (
    <div className="decision-ajout" aria-label="Ajouter des éléments justificatifs">
      <div className="decision-ajout__entete">
        <h4 className="eyebrow eyebrow--encre">Ajouter des éléments</h4>
        {dernierAjout && (
          <span className="decision-ajout__retour" role="status">
            Ajouté : {dernierAjout}
          </span>
        )}
        <button type="button" className="btn-secondaire" onClick={() => setOuvert(false)}>
          Fermer
        </button>
      </div>
      <div className="decision-ajout__groupes">
        <GroupeAjout titre="Passé · P&L" indisponible={droits.passe ? null : "Non inclus dans votre offre."} note={`Ajouté sur ${libellePeriode("month", moisDernier, exercice).toLowerCase()}, vs mois précédent : période et comparaison se règlent ensuite.`}>
          {CLES_LIGNES_PNL.filter((cle) => CATALOGUE_KPI[cle].famille === "performance").map((cle) => (
            <BoutonAjout
              key={cle}
              libelle={definitionLigne(cle).libelle}
              description={definitionLigne(cle).description}
              desactive={!droits.passe}
              onClick={() => ajout({ type: "passe_pnl", cle, typePeriode: "month", periodeDebut: moisDernier.debut, comparaison: "precedente" }, definitionLigne(cle).libelle)}
            />
          ))}
        </GroupeAjout>
        <GroupeAjout titre="Passé · BFR" indisponible={droits.bfr ? null : "Non inclus dans votre offre."}>
          {(["bfr", "creances_clients", "dettes_fournisseurs"] as CleKpiSituation[]).map((cle) => (
            <BoutonAjout
              key={cle}
              libelle={`${CATALOGUE_KPI[cle].libelle} — dernière situation validée`}
              description={cle === "bfr" ? "Créances + stocks − dettes fournisseurs, HT, tel que validé dans Passé › BFR." : CATALOGUE_KPI[cle].description}
              desactive={!droits.bfr}
              onClick={() => ajout(cle === "bfr" ? { type: "passe_bfr", comparaison: "precedente" } : { type: "passe_bfr", cle, comparaison: "precedente" }, CATALOGUE_KPI[cle].libelle)}
            />
          ))}
          {CLES_LIGNES_PNL.filter((cle) => CATALOGUE_KPI[cle].famille === "bfr").map((cle) => (
            <BoutonAjout
              key={cle}
              libelle={CATALOGUE_KPI[cle].libelle}
              description={`${CATALOGUE_KPI[cle].description}${indicateurAutorise(cle, droits) ? "" : " Non inclus dans votre offre."}`}
              desactive={!indicateurAutorise(cle, droits)}
              onClick={() => ajout({ type: "passe_pnl", cle, typePeriode: "month", periodeDebut: moisDernier.debut, comparaison: "precedente" }, CATALOGUE_KPI[cle].libelle)}
            />
          ))}
        </GroupeAjout>
        <GroupeAjout titre="Futur · Projection de trésorerie" indisponible={droits.futur ? null : "Non inclus dans votre offre."} note="Perspectives pondérées (probabilités) : pas encore sélectionnables.">
          {(Object.keys(PROJECTIONS) as CleProjection[]).map((cle) => (
            <BoutonAjout key={cle} libelle={PROJECTIONS[cle].libelle} description={PROJECTIONS[cle].description} desactive={!droits.futur} onClick={() => ajout({ type: "futur_projection", cle }, PROJECTIONS[cle].libelle)} />
          ))}
        </GroupeAjout>
        <GroupeAjout titre="Action · Suivi des chantiers" indisponible={chantiers.length === 0 ? "Aucun chantier en cours ou clôturé." : null}>
          {chantiers.flatMap((c) =>
            c.kpis.map((k) => (
              <BoutonAjout
                key={`${c.id}-${k.id}`}
                libelle={k.libelle}
                description={`Chantier « ${c.titre} » (${c.etat})${c.etat === "clôturé" ? " — résultat figé à la clôture" : ""}`}
                onClick={() => ajout({ type: "action_chantier", initiativeId: c.id, kpiId: k.id }, k.libelle)}
              />
            ))
          )}
        </GroupeAjout>
        <GroupeAjout titre="Saisie libre" note="Pour ce que Novanta ne mesure pas : dit comme tel dans le dossier et le PDF.">
          {(Object.keys(NATURES_SAISIE) as NatureSaisie[]).map((nature) => (
            <BoutonAjout
              key={nature}
              libelle={NATURES_SAISIE[nature]}
              description={nature === "risque" ? "Un risque que vous avez identifié." : nature === "hypothese" ? "Une hypothèse sur laquelle repose la décision." : "Un fait observé hors des données de Novanta."}
              onClick={() => ajout({ type: "saisie_libre", nature, intitule: "", valeur: "", origine: "" }, NATURES_SAISIE[nature])}
            />
          ))}
        </GroupeAjout>
      </div>
    </div>
  );
}

function definitionLigneSure(cle: string): string | null {
  return cle in CATALOGUE_KPI ? CATALOGUE_KPI[cle as keyof typeof CATALOGUE_KPI].libelle : null;
}

function GroupeAjout({ titre, indisponible = null, note, children }: { titre: string; indisponible?: string | null; note?: string; children?: React.ReactNode }) {
  return (
    <fieldset className="action-famille decision-ajout__groupe">
      <legend>{titre}</legend>
      {indisponible ? <p className="passe-message">{indisponible}</p> : children}
      {note && !indisponible && <p className="decision-ajout__note">{note}</p>}
    </fieldset>
  );
}

function BoutonAjout({ libelle, description, desactive = false, onClick }: { libelle: string; description: string; desactive?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="decision-ajout__option" onClick={onClick} disabled={desactive}>
      <strong>+ {libelle}</strong>
      <span>{description}</span>
    </button>
  );
}

// --- Décision finale --------------------------------------------------------------------------------

function BlocDecision({
  decision,
  chantier,
  onChange,
  tentative,
}: {
  decision: TexteDecision;
  chantier: { titre: string; changement: string } | null;
  onChange: (maj: Partial<TexteDecision>) => void;
  tentative: boolean;
}) {
  return (
    <div className="decision-bloc">
      <div className="decision-bloc__entete">
        <h4 className="eyebrow eyebrow--encre">Décision</h4>
        <p className="passe-message">La décision vous appartient : ni score, ni calcul ne la déduit des statuts.</p>
      </div>
      <div className="decision-texte">
        {chantier ? (
          <div className="decision-texte__repris">
            <p className="decision-texte__libelle">Décision retenue — repris du chantier (Suivi)</p>
            <p className="decision-texte__retenue">{chantier.titre}</p>
            <p>{chantier.changement}</p>
          </div>
        ) : (
          <>
            <div className="action-champ">
              <label htmlFor="decision-retenue">Décision retenue</label>
              <input id="decision-retenue" type="text" maxLength={200} value={decision.retenue} placeholder="Ex. Engager un chantier de restauration de la rentabilité" onChange={(e) => onChange({ retenue: e.target.value })} aria-invalid={tentative && !decision.retenue.trim()} />
              <span className="decision-texte__aide">Deviendra la priorité du chantier dans Suivi, sans ressaisie.</span>
            </div>
            <div className="action-champ">
              <label htmlFor="decision-changement">Ce qui change concrètement (facultatif ici)</label>
              <textarea id="decision-changement" rows={2} maxLength={2000} value={decision.changement} onChange={(e) => onChange({ changement: e.target.value })} />
              <span className="decision-texte__aide">Repris dans la définition du chantier.</span>
            </div>
          </>
        )}
        <div className="action-champ">
          <label htmlFor="decision-justification">Justification globale</label>
          <textarea id="decision-justification" rows={3} maxLength={4000} value={decision.justification} onChange={(e) => onChange({ justification: e.target.value })} aria-invalid={tentative && !decision.justification.trim()} />
        </div>
        <div className="action-champ">
          <label htmlFor="decision-reserves">Réserves ou conditions (facultatif)</label>
          <textarea id="decision-reserves" rows={2} maxLength={4000} value={decision.reserves} onChange={(e) => onChange({ reserves: e.target.value })} />
        </div>
      </div>
    </div>
  );
}

// --- Récapitulatif ----------------------------------------------------------------------------------

interface LigneRecap {
  id: string;
  lecture: LectureElement;
  critere: Critere | null;
  evaluation: EvaluationElement;
  statut: StatutEvaluation;
  commentaire: string;
  aRevoir: boolean;
}

function Recapitulatif({ lignes }: { lignes: LigneRecap[] }) {
  if (lignes.length === 0) return null;
  const decompte = decompteStatuts(lignes.map((l) => l.statut));
  return (
    <div className="decision-bloc">
      <div className="decision-bloc__entete">
        <h4 className="eyebrow eyebrow--encre">Récapitulatif</h4>
        <p className="passe-message">
          {decompte.map((d) => `${d.libelle} : ${d.nombre}`).join(" · ")}
        </p>
      </div>
      <div className="decision-recap" role="region" aria-label="Récapitulatif des éléments justificatifs" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Élément</th>
              <th scope="col">Valeur</th>
              <th scope="col">Critère</th>
              <th scope="col">Statut</th>
              <th scope="col">Commentaire</th>
            </tr>
          </thead>
          <tbody>
            {lignes.map((l, i) => (
              <tr key={l.id}>
                <td>{i + 1}</td>
                <td>
                  <strong>{l.lecture.libelle}</strong>
                  <span>{[l.lecture.origine, l.lecture.periode?.libelle].filter(Boolean).join(" · ")}</span>
                </td>
                <td className="decision-recap__valeur">
                  {formatValeurLecture(l.lecture)}
                  {l.lecture.comparaison?.evolution != null && <span>{formatEvolution(l.lecture.comparaison.evolution, l.lecture.comparaison.uniteEvolution)}</span>}
                </td>
                <td>
                  {libelleCritere(l.critere, l.lecture)}
                  {l.critere && <span>{LIBELLES_RESULTAT[l.evaluation.resultat]}</span>}
                  {l.evaluation.historique && (
                    <span>
                      {formatDecompte(l.evaluation.historique.satisfaits, l.evaluation.historique.evaluables, l.evaluation.historique.granularite, " évaluables")} satisfaits
                      {l.evaluation.historique.tauxSatisfaction !== null ? ` (${formatTauxPct(l.evaluation.historique.tauxSatisfaction)})` : ""}
                      {l.evaluation.historique.nonEvaluables > 0 ? ` · ${l.evaluation.historique.nonEvaluables} non évaluable${l.evaluation.historique.nonEvaluables > 1 ? "s" : ""}` : ""}
                    </span>
                  )}
                </td>
                <td>
                  <span className={`decision-statut decision-statut--${l.statut}`}>{libelleStatut(l.statut)}</span>
                  {l.aRevoir && <span className="decision-reevaluation">À réévaluer</span>}
                </td>
                <td className="decision-recap__commentaire">{l.commentaire || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// --- Décision validée (lecture seule, depuis la photographie) -------------------------------------------

function DecisionValidee({
  ligne,
  organisation,
  revisee,
  retour,
  reviser,
  engager,
}: {
  ligne: LigneDecision;
  organisation: string;
  revisee: boolean;
  retour?: () => void;
  reviser?: () => void;
  engager?: () => void;
}) {
  const photo = ligne.photographie;
  const [pdf, setPdf] = useState<{ enCours: boolean; erreur: string | null }>({ enCours: false, erreur: null });
  if (!photo || !ligne.valideeLe) {
    return (
      <>
        <p className="login-erreur">Cette décision validée n'a pas de photographie lisible : elle ne peut pas être affichée (elle n'est jamais reconstituée).</p>
        {retour && (
          <div>
            <button type="button" className="btn-secondaire" onClick={retour}>
              ← Retour au dossier en cours
            </button>
          </div>
        )}
      </>
    );
  }
  const valideeLe = ligne.valideeLe;
  const telecharger = async () => {
    setPdf({ enCours: true, erreur: null });
    try {
      const { genererPdfDecision, nomFichierDecision } = await import("@/lib/actionDecisionPdf");
      const { telechargerPdf } = await import("@/lib/pastPdfDocument");
      const blob = await genererPdfDecision({ ...photo, organisation: photo.organisation || organisation }, { valideeLe });
      telechargerPdf(blob as Blob, nomFichierDecision(photo, valideeLe));
      setPdf({ enCours: false, erreur: null });
    } catch (error) {
      console.error("[action/decision] PDF impossible :", error);
      setPdf({ enCours: false, erreur: "Génération du PDF impossible pour le moment." });
    }
  };

  return (
    <>
      <header className="action-chantier">
        <div className="action-chantier__texte">
          <p className="eyebrow">Décision validée{photo.revision.numero > 1 ? ` · version ${photo.revision.numero}` : ""}</p>
          <h3 className="action-chantier__titre">{photo.decision.retenue}</h3>
          {photo.decision.changement && <p className="action-chantier__changement">{photo.decision.changement}</p>}
          <p className="decision-etat">
            <span className="action-statut action-statut--clos">Figée</span>
            <span>
              Validée le {horodatageCourt(valideeLe)}
              {photo.decideur.email ? ` par ${photo.decideur.email}` : ""} · données lues le {horodatageCourt(photo.donneesLuesLe)}, jamais recalculées
              {revisee ? " · révisée depuis (version conservée)" : ""}
            </span>
          </p>
          <p className="decision-etat__chantier">
            {photo.chantier ? `Chantier : ${photo.chantier.titre} · ${photo.chantier.libellePeriode}` : ligne.chantier ? `Chantier lancé ensuite : ${ligne.chantier.titre}` : "Aucun chantier lancé pour l'instant."}
          </p>
        </div>
        <div className="action-chantier__actions decision-actions">
          <button type="button" className="btn-secondaire btn-export" onClick={() => void telecharger()} disabled={pdf.enCours}>
            {pdf.enCours ? "PDF…" : "Télécharger le PDF"}
          </button>
          {reviser && (
            <button type="button" className="btn-secondaire" onClick={reviser}>
              Réviser la décision
            </button>
          )}
          {retour && (
            <button type="button" className="btn-secondaire" onClick={retour}>
              ← Dossier en cours
            </button>
          )}
        </div>
      </header>
      {pdf.erreur && <p className="login-erreur">{pdf.erreur}</p>}
      {engager && (
        <div className="decision-engager">
          <p>Décision prise : définissez le chantier dans Suivi. La priorité, le changement et les indicateurs du dossier y sont proposés, sans ressaisie.</p>
          <button type="button" className="btn-add" onClick={engager}>
            Engager le chantier dans Suivi
          </button>
        </div>
      )}

      <div className="decision-bloc">
        <div className="decision-bloc__entete">
          <h4 className="eyebrow eyebrow--encre">Justification</h4>
        </div>
        <div className="decision-texte decision-texte--figee">
          <p className="decision-texte__libelle">Justification globale</p>
          <p>{photo.decision.justification}</p>
          <p className="decision-texte__libelle">Réserves ou conditions</p>
          <p>{photo.decision.reserves || "Aucune."}</p>
        </div>
      </div>

      <div className="decision-bloc">
        <div className="decision-bloc__entete">
          <h4 className="eyebrow eyebrow--encre">Éléments justificatifs · {photo.elements.length}</h4>
        </div>
        <ol className="decision-elements">
          {photo.elements.map((e, i) => (
            <li key={e.id} className="decision-element decision-element--figee">
              <div className="decision-element__entete">
                <span className="decision-element__rang">{i + 1}</span>
                <div className="decision-element__titre">
                  <strong>{e.lecture.libelle}</strong>
                  <span>{[e.lecture.origine, e.lecture.mention].filter(Boolean).join(" · ")}</span>
                </div>
                <span className={`decision-statut decision-statut--${e.statut}`}>{libelleStatut(e.statut)}</span>
              </div>
              <div className="decision-element__corps">
                <div className="decision-element__donnees">
                  <LectureAffichee lecture={e.lecture} evaluation={evaluationFigee(e)} />
                </div>
                <div className="decision-evaluation decision-evaluation--figee">
                  <p>
                    <span className="decision-texte__libelle">Critère</span>
                    {libelleCritere(e.critere, e.lecture)}
                  </p>
                  {e.critere && <ResultatCalcule critere={e.critere} evaluation={evaluationFigee(e)} lecture={e.lecture} />}
                  {e.reevaluationNecessaire && <p className="decision-reevaluation">Statut posé sur un calcul antérieur : signalé à la validation.</p>}
                  <p>
                    <span className="decision-texte__libelle">Commentaire</span>
                    {e.commentaire || "—"}
                  </p>
                </div>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <Recapitulatif
        lignes={photo.elements.map((e) => ({
          id: e.id,
          lecture: e.lecture,
          critere: e.critere,
          evaluation: evaluationFigee(e),
          statut: e.statut,
          commentaire: e.commentaire,
          aRevoir: e.reevaluationNecessaire === true,
        }))}
      />
    </>
  );
}

// --- Historique des décisions validées --------------------------------------------------------------------

function HistoriqueDecisions({
  validees,
  revisees,
  active,
  ouvrir,
}: {
  validees: LigneDecision[];
  revisees: Set<string>;
  exercice: ConfigExercice;
  active: string | null;
  ouvrir: (id: string) => void;
}) {
  return (
    <div className="action-historique decision-historique">
      <h4 className="eyebrow eyebrow--encre">Décisions validées · {validees.length}</h4>
      <ul className="action-historique__liste">
        {validees.map((d) => (
          <li key={d.id} className="action-historique__ligne">
            <div className="action-historique__texte">
              <strong>{d.photographie?.decision.retenue ?? "Décision illisible"}</strong>
              <span>
                {d.chantier ? `Chantier « ${d.chantier.titre} » (${d.chantier.statut === "completed" ? "clôturé" : "en cours"})` : "Avant lancement d'un chantier"}
                {d.photographie && d.photographie.revision.numero > 1 ? ` · version ${d.photographie.revision.numero}` : ""}
                {revisees.has(d.id) ? " · révisée depuis" : ""}
                {d.photographie ? ` · ${d.photographie.elements.length} élément${d.photographie.elements.length > 1 ? "s" : ""}` : ""}
              </span>
            </div>
            <span className="action-historique__cloture">Validée le {d.valideeLe ? formatJourLong(d.valideeLe.slice(0, 10)) : "—"}</span>
            {active === d.id ? (
              <span className="action-badge action-badge--neutre">Affichée</span>
            ) : (
              <button type="button" className="btn-secondaire" onClick={() => ouvrir(d.id)}>
                Consulter
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
