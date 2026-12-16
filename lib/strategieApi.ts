import { estDateValide, parseDateISO } from "./dates";
import { NOMBRE_MOIS, totalDansTolerance, totalPonderations } from "./saisonnalite";
import { estGroupeEtage } from "./futurPnl";
import { aRepartition, cycleDependances, cycleScenarios, cycleSociete, montantsCroissance } from "./strategieMoteur";
import { cibleCompatible, estLigneCa, estLigneModifiante } from "./strategieMoteur";
import type { BfrStrategique, CibleCa, Croissance, EmpruntStrategique, LigneStrategique, ModeleStrategique, SelectionSources } from "./strategieMoteur";
import type { CleOrigine, OrigineFutur } from "./strategieImportFutur";

// Conversion base <-> moteur et validation des documents envoyés par le navigateur
// (supabase/migrations/20261124_strategic_scenarios.sql). Une valeur douteuse lue en base est
// écartée, jamais complétée par une valeur inventée.

type Row = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const LONGUEUR_LIBELLE_MAX = 120;
export const ANNEE_MIN = 2000;
export const ANNEE_MAX = 2100;

function nombre(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function texte(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

/** Jour ≤ 28 : les occurrences mensuelles (lib/dates.ts::ajouterMois) ne débordent jamais. */
export function dateAncrageValide(date: unknown): date is string {
  return typeof date === "string" && estDateValide(date) && parseDateISO(date).getDate() <= 28;
}

const DECALAGES = { same_period: "meme_periode", next_year: "annee_suivante", recurring: "recurrent" } as const;
const DECALAGES_BASE = { meme_periode: "same_period", annee_suivante: "next_year", recurrent: "recurring" } as const;
const REPARTITIONS = { variable: "variable", smoothed: "lissee" } as const;
const REPARTITIONS_BASE = { variable: "variable", lissee: "smoothed" } as const;

/** Ligne calculée décalée (année suivante, récurrent) : elle garde une date de début (première année). */
function estDecalee(l: Pick<LigneStrategique, "mode" | "decalage">): boolean {
  return l.mode === "calcule" && l.decalage !== "meme_periode";
}

function versSelection(v: unknown): SelectionSources | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Row;
  const type = o.kind === "revenue_total" ? "ca_total" : o.kind === "lines" ? "lignes" : null;
  if (!type) return null;
  const ids = Array.isArray(o.ids) ? (o.ids as unknown[]).filter((id): id is string => typeof id === "string") : [];
  return { type, ids: type === "lignes" ? ids : [], perimetre: o.scope === "base" ? "activite" : "modele", inclureScenarios: o.include_scenarios === true };
}

function versSelectionBase(sel: SelectionSources): Row {
  return {
    kind: sel.type === "ca_total" ? "revenue_total" : "lines",
    ids: sel.type === "lignes" ? sel.ids : [],
    scope: sel.perimetre === "activite" ? "base" : "model",
    include_scenarios: sel.inclureScenarios,
  };
}

/** Ancienne source unique (source_line_id) : sélection d'une ligne du modèle, sans option. */
export function selectionLigne(id: string): SelectionSources {
  return { type: "lignes", ids: [id], perimetre: "modele", inclureScenarios: false };
}

// Cible d'une ligne de CA de scénario (colonne target) : {"kind": "lines" | "revenue_total" | "none",
// "ids": [...], "profile": "target" | "own"}. Absente = choix jamais fait (ligne antérieure).
function versCible(v: unknown): CibleCa | "aucune" | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Row;
  if (o.kind === "none") return "aucune";
  const type = o.kind === "revenue_total" ? "ca_total" : o.kind === "lines" ? "lignes" : null;
  if (!type) return null;
  const ids = Array.isArray(o.ids) ? (o.ids as unknown[]).filter((id): id is string => typeof id === "string") : [];
  return { type, ids: type === "lignes" ? ids : [], profil: o.profile === "own" ? "propre" : "cible" };
}

function versCibleBase(cible: CibleCa | "aucune" | null): Row | null {
  if (cible === null) return null;
  if (cible === "aucune") return { kind: "none" };
  return { kind: cible.type === "ca_total" ? "revenue_total" : "lines", ids: cible.type === "lignes" ? cible.ids : [], profile: cible.profil === "propre" ? "own" : "target" };
}

function versCroissance(v: unknown): Croissance | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Row;
  const anneeReference = nombre(o.reference_year);
  const montantReference = nombre(o.reference_amount);
  if (anneeReference === null || montantReference === null) return null;
  const taux: Record<string, number> = {};
  if (o.rates && typeof o.rates === "object") {
    for (const [annee, valeur] of Object.entries(o.rates as Row)) {
      const n = nombre(valeur);
      if (n !== null) taux[annee] = n;
    }
  }
  return { anneeReference, montantReference, mode: o.mode === "fixed_base" ? "base_fixe" : "composee", taux };
}

// Source Futur d'une ligne reprise (strategic_lines.origin) : {"kind","id","fingerprint"}.
const TYPES_ORIGINE = { fixed_charge: "charge_fixe", recurring_income: "rentree_reguliere" } as const;
const TYPES_ORIGINE_BASE = { charge_fixe: "fixed_charge", rentree_reguliere: "recurring_income" } as const;

function versCleOrigine(v: unknown): CleOrigine | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Row;
  const type = TYPES_ORIGINE[o.kind as keyof typeof TYPES_ORIGINE];
  const id = texte(o.id);
  return type && id ? { type, id } : null;
}

function versOrigine(v: unknown): OrigineFutur | null {
  const cle = versCleOrigine(v);
  const empreinte = cle ? texte((v as Row).fingerprint) : null;
  return cle && empreinte ? { ...cle, empreinte } : null;
}

/** Date de prise d'effet : 1er d'un mois ("AAAA-MM-01"), années admises ; sinon null. */
export function dateEffetValide(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-(0[1-9]|1[0-2])-01$/.test(v)) return false;
  const annee = Number(v.slice(0, 4));
  return annee >= ANNEE_MIN && annee <= ANNEE_MAX;
}

function versDateEffet(v: unknown): string | null {
  const t = texte(v)?.slice(0, 10) ?? null;
  return dateEffetValide(t) ? t : null;
}

export function versLigne(row: Row): LigneStrategique | null {
  const id = texte(row.id);
  const mode = row.mode === "annual" ? "annuel" : row.mode === "calculated" ? "calcule" : row.mode === "one_off" ? "ponctuel" : null;
  const direction = row.direction === "in" ? "entree" : row.direction === "out" ? "sortie" : null;
  if (!id || !mode || !direction) return null;
  const montantsAnnuels: Record<string, number> = {};
  if (row.annual_amounts && typeof row.annual_amounts === "object") {
    for (const [annee, valeur] of Object.entries(row.annual_amounts as Record<string, unknown>)) {
      const n = nombre(valeur);
      if (n !== null) montantsAnnuels[annee] = n;
    }
  }
  const ponderations = Array.isArray(row.weights) ? (row.weights as unknown[]).map((p) => nombre(p) ?? 0) : null;
  const decalage = DECALAGES[row.lag as keyof typeof DECALAGES] ?? "meme_periode";
  const repartition = mode === "calcule" ? REPARTITIONS[row.spread as keyof typeof REPARTITIONS] ?? null : null;
  const reparti = mode === "annuel" || (mode === "calcule" && decalage !== "meme_periode" && repartition === null);
  const ancienneSource = texte(row.source_line_id);
  const croissance = versCroissance(row.growth);
  return {
    id,
    direction,
    libelle: texte(row.label) ?? "",
    mode,
    nature: direction === "entree" ? (row.nature === "other" ? "autre" : row.nature === "revenue" ? "ca" : null) : null,
    dateDebut: texte(row.start_date),
    dateFin: texte(row.end_date),
    modeMontants: mode === "annuel" && row.amount_mode === "growth" && croissance ? "croissance" : "saisie",
    montantsAnnuels: mode === "annuel" ? montantsAnnuels : null,
    croissance: mode === "annuel" ? croissance : null,
    ponderations: reparti ? ponderations : null,
    repartitionRef: reparti ? texte(row.weights_ref) : null,
    montant: nombre(row.amount),
    sources: mode === "calcule" ? versSelection(row.sources) ?? (ancienneSource ? selectionLigne(ancienneSource) : null) : null,
    taux: nombre(row.rate),
    decalage: mode === "calcule" ? decalage : "meme_periode",
    repartition,
    montantInitial: mode === "calcule" && decalage === "recurrent" ? nombre(row.initial_amount) : null,
    etage: direction === "sortie" && estGroupeEtage(row.pnl_stage) ? row.pnl_stage : null,
    cible: (direction === "sortie" || row.nature !== "other") && mode !== "ponctuel" ? versCible(row.target) : null,
    origine: versOrigine(row.origin),
    // Absente quand elle n'est pas renseignée : même forme qu'avant cette évolution.
    ...(versDateEffet(row.effective_date) ? { dateEffet: versDateEffet(row.effective_date) } : {}),
  };
}

export function versEmprunt(row: Row): EmpruntStrategique | null {
  const id = texte(row.id);
  const montant = nombre(row.principal);
  const dateVersement = texte(row.disbursement_date);
  const tauxAnnuel = nombre(row.annual_rate);
  const dureeMois = nombre(row.duration_months);
  if (!id || montant === null || !dateVersement || tauxAnnuel === null || dureeMois === null) return null;
  return { id, libelle: texte(row.label) ?? "", montant, dateVersement, tauxAnnuel, dureeMois, differeMois: nombre(row.deferral_months) ?? 0 };
}

export function versModele(row: Row, lignes: Row[], emprunts: Row[]): ModeleStrategique | null {
  const id = texte(row.id);
  const type = row.kind === "base" ? "activite" : row.kind === "project" ? "scenario" : null;
  if (!id || !type) return null;
  const sourceBfr = versSelection(row.bfr_sources) ?? (texte(row.bfr_source_line_id) ? selectionLigne(texte(row.bfr_source_line_id)!) : null);
  const tauxBfr = nombre(row.bfr_rate);
  const bfr: BfrStrategique | null = sourceBfr && tauxBfr !== null ? { sources: { ...sourceBfr, perimetre: "modele" }, taux: tauxBfr, initial: nombre(row.bfr_initial) } : null;
  const parPosition = (a: Row, b: Row) => (nombre(a.position) ?? 0) - (nombre(b.position) ?? 0);
  return {
    id,
    type,
    nom: texte(row.name) ?? "",
    actif: type === "activite" ? true : row.active === true,
    statut: row.status === "executing" ? "en_execution" : "planifie",
    lignes: lignes.filter((l) => l.model_id === id).sort(parPosition).map(versLigne).filter((l): l is LigneStrategique => l !== null),
    emprunts: emprunts.filter((e) => e.model_id === id).sort(parPosition).map(versEmprunt).filter((e): e is EmpruntStrategique => e !== null),
    bfr,
    position: nombre(row.position) ?? 0,
    ...(type === "scenario" && versDateEffet(row.effective_date) ? { dateEffet: versDateEffet(row.effective_date) } : {}),
    originesRetirees: type === "activite" && Array.isArray(row.dismissed_origins) ? (row.dismissed_origins as unknown[]).map(versCleOrigine).filter((c): c is CleOrigine => c !== null) : [],
  };
}

/** Document envoyé à strategie_enregistrer_modele (format base). */
export function versDocument(modele: ModeleStrategique, anneeFinSaisie = ANNEE_MAX): Row {
  return {
    id: modele.id,
    kind: modele.type === "activite" ? "base" : "project",
    name: modele.nom.trim(),
    active: modele.type === "activite" ? true : modele.actif,
    status: modele.type === "activite" ? "planned" : modele.statut === "en_execution" ? "executing" : "planned",
    position: modele.position,
    bfr_sources: modele.bfr ? versSelectionBase({ ...modele.bfr.sources, perimetre: "modele" }) : null,
    bfr_rate: modele.bfr?.taux ?? null,
    bfr_initial: modele.bfr?.initial ?? null,
    effective_date: modele.type === "scenario" ? modele.dateEffet ?? null : null,
    dismissed_origins: modele.type === "activite" ? (modele.originesRetirees ?? []).map((c) => ({ kind: TYPES_ORIGINE_BASE[c.type], id: c.id })) : null,
    lines: modele.lignes.map((l, position) => {
      const reparti = aRepartition(l);
      const croissance = l.mode === "annuel" && l.modeMontants === "croissance" && l.croissance ? l.croissance : null;
      return {
        id: l.id,
        direction: l.direction === "entree" ? "in" : "out",
        label: l.libelle.trim(),
        mode: l.mode === "annuel" ? "annual" : l.mode === "calcule" ? "calculated" : "one_off",
        nature: l.direction === "entree" ? (l.nature === "autre" ? "other" : "revenue") : null,
        start_date: reparti || estDecalee(l) || l.mode === "ponctuel" ? l.dateDebut : null,
        end_date: reparti || estDecalee(l) ? l.dateFin : null,
        amount_mode: croissance ? "growth" : "manual",
        // Croissance : les montants calculés sont aussi conservés (lisibles sans le moteur).
        annual_amounts: l.mode === "annuel" ? (croissance ? montantsCroissance(croissance, Math.min(anneeFinSaisie, croissance.anneeReference + 10)) : l.montantsAnnuels ?? {}) : null,
        growth: croissance
          ? { reference_year: croissance.anneeReference, reference_amount: croissance.montantReference, mode: croissance.mode === "base_fixe" ? "fixed_base" : "compound", rates: croissance.taux }
          : null,
        weights: reparti && !l.repartitionRef ? l.ponderations : null,
        weights_ref: reparti ? l.repartitionRef : null,
        amount: l.mode === "ponctuel" ? l.montant : null,
        source_line_id: null,
        sources: l.mode === "calcule" && l.sources ? versSelectionBase(l.sources) : null,
        rate: l.mode === "calcule" ? l.taux : null,
        lag: l.mode === "calcule" ? DECALAGES_BASE[l.decalage] : "same_period",
        spread: l.mode === "calcule" && l.repartition ? REPARTITIONS_BASE[l.repartition] : null,
        initial_amount: l.mode === "calcule" && l.decalage === "recurrent" ? l.montantInitial ?? 0 : null,
        pnl_stage: l.direction === "sortie" ? l.etage : null,
        target: modele.type === "scenario" && estLigneModifiante(l) && l.mode !== "ponctuel" ? versCibleBase(l.cible ?? null) : null,
        origin: l.origine ? { kind: TYPES_ORIGINE_BASE[l.origine.type], id: l.origine.id, fingerprint: l.origine.empreinte } : null,
        effective_date: modele.type === "scenario" ? l.dateEffet ?? null : null,
        position,
      };
    }),
    loans: modele.emprunts.map((e, position) => ({
      id: e.id,
      label: e.libelle.trim(),
      principal: e.montant,
      disbursement_date: e.dateVersement,
      annual_rate: e.tauxAnnuel,
      duration_months: e.dureeMois,
      deferral_months: e.differeMois,
      position,
    })),
  };
}

function libelleValide(v: unknown): v is string {
  return typeof v === "string" && v.trim().length >= 1 && v.trim().length <= LONGUEUR_LIBELLE_MAX;
}

function fini(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

const MONTANT_MAX = 1e12;

/**
 * Montants signés : un SCÉNARIO exprime des variations (baisse de CA, économie de dépense) et
 * accepte donc des montants et coefficients négatifs. L'Activité actuelle décrit l'entreprise telle
 * qu'elle est : montants positifs. Le principal d'un emprunt reste toujours strictement positif.
 */
function montantValide(v: unknown, signeAutorise: boolean): v is number {
  return fini(v) && Math.abs(v) <= MONTANT_MAX && (signeAutorise || v >= 0);
}

function validerSelection(
  sel: unknown,
  ligneId: string | null,
  nom: string,
  m: ModeleStrategique,
  activite: ModeleStrategique | null,
  autoriserActivite: boolean,
  externes: Map<string, LigneStrategique> = new Map()
): { ok: true; valeur: SelectionSources } | { ok: false; erreur: string } {
  if (!sel || typeof sel !== "object") return { ok: false, erreur: `${nom} : choisissez la base de calcul.` };
  const s = sel as SelectionSources;
  if (s.type !== "lignes" && s.type !== "ca_total") return { ok: false, erreur: `${nom} : base de calcul invalide.` };
  if (s.perimetre !== "modele" && s.perimetre !== "activite") return { ok: false, erreur: `${nom} : base de calcul invalide.` };
  if (s.perimetre === "activite" && (!autoriserActivite || m.type !== "scenario")) return { ok: false, erreur: `${nom} : seule une ligne de scénario peut se calculer sur l'Activité actuelle.` };
  if (s.perimetre === "activite" && !activite) return { ok: false, erreur: `${nom} : renseignez d'abord l'Activité actuelle.` };
  const ids = s.type === "lignes" ? (Array.isArray(s.ids) ? s.ids : null) : [];
  if (!ids || ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length) return { ok: false, erreur: `${nom} : base de calcul invalide.` };
  if (s.type === "lignes" && ids.length === 0) return { ok: false, erreur: `${nom} : cochez au moins une ligne de base.` };
  const lignes = s.perimetre === "activite" ? activite!.lignes : m.lignes;
  for (const id of ids) {
    if (id === ligneId) return { ok: false, erreur: `${nom} : une ligne ne peut pas être sa propre base.` };
    // Une ligne d'un autre modèle de la société (Activité actuelle, scénario, actif ou non) est une base
    // valide : sa contribution suit l'activation de son modèle (lib/strategieMoteur.ts).
    if (!lignes.some((l) => l.id === id) && !externes.has(id)) return { ok: false, erreur: `${nom} : une ligne de base est introuvable.` };
  }
  // L'option n'a de sens que pour l'Activité actuelle, sur une sélection de lignes (le CA total
  // inclut toujours les scénarios actifs).
  const inclureScenarios = m.type === "activite" && s.type === "lignes" && s.inclureScenarios === true;
  return { ok: true, valeur: { type: s.type, ids: [...ids], perimetre: s.perimetre, inclureScenarios } };
}

/**
 * Source Futur : type connu, identifiant réel (uuid), empreinte. Reprise dans l'Activité actuelle ;
 * une ligne reprise puis déplacée dans un scénario la garde (lib/strategieTransfert.ts).
 */
function validerOrigine(brute: unknown): { valeur: OrigineFutur | null } | string {
  if (brute === null || brute === undefined) return { valeur: null };
  const o = brute as OrigineFutur;
  if (typeof o !== "object" || (o.type !== "charge_fixe" && o.type !== "rentree_reguliere") || typeof o.id !== "string" || !UUID.test(o.id)) return "source Futur invalide.";
  if (typeof o.empreinte !== "string" || o.empreinte.length === 0 || o.empreinte.length > 4000) return "source Futur invalide.";
  return { valeur: { type: o.type, id: o.id, empreinte: o.empreinte } };
}

/**
 * « Modifier un CA existant » / « Modifier une dépense existante » : la cible désigne des lignes de
 * l'Activité actuelle de même nature (CA ↔ CA, dépense ↔ dépense ; CA total : CA seulement). En %
 * (ligne calculée), la base EST la cible : sources alignées, immédiat, variable. En euros (montants
 * annuels), profil « cible » = répartition de la ligne concernée, sans poids propres. Dépense : l'étage
 * P&L est celui des dépenses modifiées (jamais ressaisi). Autre entrée : la cible est ignorée.
 */
function validerCible(
  brute: unknown,
  ligne: LigneStrategique,
  nom: string,
  m: ModeleStrategique,
  activite: ModeleStrategique | null
): { valeur: CibleCa | "aucune" | null } | string {
  if (m.type !== "scenario" || !estLigneModifiante(ligne) || brute === null || brute === undefined) return { valeur: null };
  if (brute === "aucune") return { valeur: ligne.mode === "ponctuel" ? null : "aucune" };
  const depense = ligne.direction === "sortie";
  const concerne = depense ? "dépense concernée" : "CA concerné";
  if (typeof brute !== "object") return `${nom} : ${concerne} invalide.`;
  const c = brute as CibleCa;
  if (c.type !== "lignes" && !(c.type === "ca_total" && !depense)) return `${nom} : ${concerne} invalide.`;
  if (c.profil !== "cible" && c.profil !== "propre") return `${nom} : répartition invalide.`;
  if (ligne.mode === "ponctuel") return `${nom} : une modification se saisit en euros (montants annuels) ou en %.`;
  if (!activite) return `${nom} : renseignez d'abord l'Activité actuelle.`;
  const ids = c.type === "lignes" ? (Array.isArray(c.ids) ? c.ids : null) : [];
  if (!ids || ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length) return `${nom} : ${concerne} invalide.`;
  if (c.type === "lignes" && ids.length === 0) return `${nom} : choisissez la ${depense ? "dépense" : "ligne de CA"} concernée.`;
  const visees: LigneStrategique[] = [];
  for (const id of ids) {
    const l = activite.lignes.find((x) => x.id === id);
    if (!l) return `${nom} : ${depense ? "une dépense concernée" : "un CA concerné"} de l'Activité actuelle est introuvable.`;
    if (!cibleCompatible(ligne, l)) return depense ? `${nom} : seules des dépenses peuvent être modifiées par une sortie.` : `${nom} : seules des lignes de chiffre d'affaires peuvent être modifiées.`;
    visees.push(l);
  }
  if (depense) {
    // Étage de la dépense modifiée, repris d'office : une hausse de frais RH dégrade leur étage.
    const etages = new Set(visees.map((l) => l.etage));
    if (etages.size > 1) return `${nom} : les dépenses modifiées doivent appartenir au même étage P&L.`;
    ligne.etage = visees[0]?.etage ?? null;
  }
  const valeur: CibleCa = { type: c.type, ids: [...ids], profil: ligne.mode === "calcule" ? "cible" : c.profil };
  if (ligne.mode === "calcule") {
    ligne.sources = { type: c.type, ids: [...ids], perimetre: "activite", inclureScenarios: false };
    ligne.decalage = "meme_periode";
    ligne.repartition = "variable";
    ligne.montantInitial = null;
  } else {
    ligne.repartitionRef = null;
    if (valeur.profil === "cible") ligne.ponderations = null;
  }
  return { valeur };
}

function validerRepartition(l: LigneStrategique, nom: string, m: ModeleStrategique, externes: Map<string, LigneStrategique>): string | null {
  if (l.ponderations !== null && l.repartitionRef) return `${nom} : choisissez une seule répartition.`;
  if (l.repartitionRef) {
    const ref = m.lignes.find((x) => x.id === l.repartitionRef) ?? externes.get(l.repartitionRef);
    if (!ref || ref.id === l.id) return `${nom} : la ligne de référence de la répartition est introuvable.`;
    if (!aRepartition(ref)) return `${nom} : la ligne de référence n'a pas de répartition mensuelle.`;
  } else if (l.ponderations !== null) {
    if (!Array.isArray(l.ponderations) || l.ponderations.length !== NOMBRE_MOIS || l.ponderations.some((p) => typeof p !== "number" || !Number.isFinite(p) || p < 0)) {
      return `${nom} : saisonnalité invalide (12 poids positifs).`;
    }
    if (!totalDansTolerance(totalPonderations(l.ponderations))) return `${nom} : la saisonnalité doit totaliser 100 %.`;
  }
  return null;
}

/**
 * Valide un modèle complet envoyé par le navigateur. Renvoie la première erreur, formulée pour
 * l'utilisateur. Mêmes règles que les contraintes de la base, vérifiées avant l'appel. `activite` :
 * l'Activité actuelle enregistrée (sources des scénarios).
 */
export function validerModele(
  corps: unknown,
  activite: ModeleStrategique | null = null,
  // Modèles enregistrés de la société : bases dans d'autres modèles, cycles entre périmètres.
  societe: ModeleStrategique[] = []
): { ok: true; valeur: ModeleStrategique } | { ok: false; erreur: string } {
  if (!corps || typeof corps !== "object") return { ok: false, erreur: "Modèle invalide." };
  const m = corps as ModeleStrategique;
  if (typeof m.id !== "string" || !UUID.test(m.id)) return { ok: false, erreur: "Identifiant de modèle invalide." };
  if (m.type !== "activite" && m.type !== "scenario") return { ok: false, erreur: "Type de modèle invalide." };
  if (!libelleValide(m.nom)) return { ok: false, erreur: "Le nom est obligatoire (120 caractères au plus)." };
  if (typeof m.actif !== "boolean") return { ok: false, erreur: "État actif invalide." };
  if (m.statut !== "planifie" && m.statut !== "en_execution") return { ok: false, erreur: "Statut invalide." };
  if (!Array.isArray(m.lignes) || !Array.isArray(m.emprunts)) return { ok: false, erreur: "Modèle invalide." };
  if (m.lignes.length > 100 || m.emprunts.length > 20) return { ok: false, erreur: "Trop de lignes." };
  const signe = m.type === "scenario";
  // Prise d'effet : scénario seulement (la Situation de base n'est jamais datée), 1er du mois.
  const dateEffet = m.type === "scenario" ? m.dateEffet ?? null : null;
  if (dateEffet !== null && !dateEffetValide(dateEffet)) return { ok: false, erreur: "Date de prise d'effet invalide (un mois, de 2000 à 2100)." };
  const activiteRef = activite && activite.id !== m.id ? activite : null;
  const externes = new Map<string, LigneStrategique>();
  for (const autre of societe) if (autre.id !== m.id) for (const l of autre.lignes ?? []) externes.set(l.id, l);

  const ids = new Set<string>();
  for (const l of m.lignes) {
    if (!l || typeof l.id !== "string" || !UUID.test(l.id) || ids.has(l.id)) return { ok: false, erreur: "Identifiant de ligne invalide." };
    // Une ligne appartient à un seul modèle : un identifiant déjà porté ailleurs la déplacerait sans le dire.
    if (externes.has(l.id)) return { ok: false, erreur: "Identifiant de ligne déjà utilisé dans un autre modèle." };
    ids.add(l.id);
  }
  const lignes: LigneStrategique[] = [];
  for (const l of m.lignes) {
    const nom = typeof l.libelle === "string" && l.libelle.trim() ? `« ${l.libelle.trim()} »` : "Une ligne";
    if (!libelleValide(l.libelle)) return { ok: false, erreur: "Chaque ligne doit avoir un libellé (120 caractères au plus)." };
    if (l.direction !== "entree" && l.direction !== "sortie") return { ok: false, erreur: `${nom} : sens invalide.` };
    const nature = l.direction === "entree" ? (l.nature === "autre" ? "autre" : "ca") : null;
    const decalage = l.mode === "calcule" ? l.decalage ?? "meme_periode" : "meme_periode";
    if (!["meme_periode", "annee_suivante", "recurrent"].includes(decalage)) return { ok: false, erreur: `${nom} : début de l'impact invalide.` };
    const repartition = l.mode === "calcule" ? l.repartition ?? null : null;
    if (repartition !== null && repartition !== "variable" && repartition !== "lissee") return { ok: false, erreur: `${nom} : répartition invalide.` };
    // Un récurrent acquis est un niveau annuel : il se répartit à parts égales, jamais au rythme d'une base.
    if (decalage === "recurrent" && repartition === "variable") return { ok: false, erreur: `${nom} : un récurrent cumulé est toujours lissé.` };
    const etage = l.direction === "sortie" ? l.etage ?? null : null;
    if (etage !== null && !estGroupeEtage(etage)) return { ok: false, erreur: `${nom} : étage P&L invalide.` };
    const ligne: LigneStrategique = {
      ...l,
      nature,
      decalage,
      repartition,
      etage,
      modeMontants: l.mode === "annuel" && l.modeMontants === "croissance" ? "croissance" : "saisie",
      croissance: l.mode === "annuel" ? l.croissance ?? null : null,
      repartitionRef: l.repartitionRef ?? null,
      sources: l.sources ?? null,
      montantInitial: l.montantInitial ?? null,
      cible: null,
      origine: null,
      dateEffet: m.type === "scenario" ? l.dateEffet ?? null : null,
    };
    if (ligne.dateEffet !== null && ligne.dateEffet !== undefined) {
      if (!dateEffetValide(ligne.dateEffet)) return { ok: false, erreur: `${nom} : date de prise d'effet invalide.` };
      if (dateEffet !== null && ligne.dateEffet < dateEffet) return { ok: false, erreur: `${nom} : sa prise d'effet ne peut pas précéder celle du scénario — une date de ligne ne peut que la retarder.` };
      if (dateEffet !== null && ligne.dateEffet === dateEffet) ligne.dateEffet = null; // identique : héritée
    }
    const erreurOrigine = validerOrigine(l.origine);
    if (typeof erreurOrigine === "string") return { ok: false, erreur: `${nom} : ${erreurOrigine}` };
    ligne.origine = erreurOrigine.valeur;
    const erreurCible = validerCible(l.cible, ligne, nom, m, activiteRef);
    if (typeof erreurCible === "string") return { ok: false, erreur: erreurCible };
    ligne.cible = erreurCible.valeur;

    if (aRepartition(ligne)) {
      if (!dateAncrageValide(ligne.dateDebut)) return { ok: false, erreur: `${nom} : date de début obligatoire, jour 1 à 28.` };
      if (ligne.dateFin !== null && (!estDateValide(ligne.dateFin) || ligne.dateFin < ligne.dateDebut)) return { ok: false, erreur: `${nom} : date de fin invalide.` };
      const repartition = validerRepartition(ligne, nom, m, externes);
      if (repartition) return { ok: false, erreur: repartition };
    }

    if (ligne.mode === "annuel") {
      if (!ligne.montantsAnnuels || typeof ligne.montantsAnnuels !== "object") return { ok: false, erreur: `${nom} : montants annuels invalides.` };
      if (ligne.modeMontants === "saisie") {
        for (const [annee, montant] of Object.entries(ligne.montantsAnnuels)) {
          const a = Number(annee);
          if (!/^\d{4}$/.test(annee) || a < ANNEE_MIN || a > ANNEE_MAX) return { ok: false, erreur: `${nom} : année invalide.` };
          if (!montantValide(montant, signe)) return { ok: false, erreur: signe ? `${nom} : montant ${annee} invalide.` : `${nom} : montant ${annee} invalide (positif dans l'Activité actuelle ; une baisse se simule dans un scénario).` };
        }
      } else {
        const c = ligne.croissance;
        if (!c || !Number.isInteger(c.anneeReference) || c.anneeReference < ANNEE_MIN || c.anneeReference > ANNEE_MAX) return { ok: false, erreur: `${nom} : année de référence invalide.` };
        if (!montantValide(c.montantReference, signe)) return { ok: false, erreur: `${nom} : montant de référence invalide.` };
        if (c.mode !== "composee" && c.mode !== "base_fixe") return { ok: false, erreur: `${nom} : mode de croissance invalide.` };
        if (!c.taux || typeof c.taux !== "object") return { ok: false, erreur: `${nom} : taux de croissance invalides.` };
        for (const [annee, taux] of Object.entries(c.taux)) {
          if (!/^\d{4}$/.test(annee) || Number(annee) <= c.anneeReference || Number(annee) > ANNEE_MAX) return { ok: false, erreur: `${nom} : année de croissance invalide.` };
          if (!fini(taux) || taux < -100 || taux > 1000) return { ok: false, erreur: `${nom} : taux de croissance ${annee} invalide (−100 % à 1 000 %).` };
        }
      }
    } else if (ligne.mode === "calcule") {
      const sel = validerSelection(ligne.sources, ligne.id, nom, m, activiteRef, true, externes);
      if (!sel.ok) return sel;
      ligne.sources = sel.valeur;
      if (!fini(ligne.taux) || Math.abs(ligne.taux) > 1000 || (!signe && ligne.taux < 0)) return { ok: false, erreur: `${nom} : coefficient invalide.` };
      if (decalage === "recurrent" && ligne.montantInitial !== null && !montantValide(ligne.montantInitial, signe)) return { ok: false, erreur: `${nom} : récurrent initial invalide.` };
      if (repartition !== null) {
        // Nouvelle répartition (variable / lissée) : ni poids propres ni référence.
        ligne.ponderations = null;
        ligne.repartitionRef = null;
        if (decalage === "meme_periode") {
          ligne.dateDebut = null;
          ligne.dateFin = null;
        } else {
          if (!dateAncrageValide(ligne.dateDebut)) return { ok: false, erreur: `${nom} : première année invalide.` };
          if (ligne.dateFin !== null && (!estDateValide(ligne.dateFin) || ligne.dateFin < ligne.dateDebut)) return { ok: false, erreur: `${nom} : date de fin invalide.` };
        }
      }
    } else if (ligne.mode === "ponctuel") {
      if (!estDateValide(ligne.dateDebut)) return { ok: false, erreur: `${nom} : date obligatoire.` };
      if (!montantValide(ligne.montant, signe)) return { ok: false, erreur: signe ? `${nom} : montant invalide.` : `${nom} : montant invalide (positif dans l'Activité actuelle ; une baisse se simule dans un scénario).` };
    } else {
      return { ok: false, erreur: `${nom} : type de ligne invalide.` };
    }
    lignes.push(ligne);
  }
  // Une source Futur n'est reprise qu'une fois par modèle.
  const origines = lignes.filter((l) => l.origine).map((l) => `${l.origine!.type}:${l.origine!.id}`);
  if (new Set(origines).size !== origines.length) return { ok: false, erreur: "Une ligne de Futur est reprise deux fois." };
  const retirees = m.type === "activite" ? m.originesRetirees ?? [] : [];
  if (!Array.isArray(retirees) || retirees.length > 1000) return { ok: false, erreur: "Lignes retirées invalides." };
  const originesRetirees: CleOrigine[] = [];
  for (const r of retirees) {
    if (!r || (r.type !== "charge_fixe" && r.type !== "rentree_reguliere") || typeof r.id !== "string" || !UUID.test(r.id)) return { ok: false, erreur: "Lignes retirées invalides." };
    if (!originesRetirees.some((x) => x.type === r.type && x.id === r.id)) originesRetirees.push({ type: r.type, id: r.id });
  }
  const valide: ModeleStrategique = { ...m, lignes, position: Number.isInteger(m.position) ? m.position : 0, originesRetirees, dateEffet };

  const cycle = cycleDependances(valide);
  if (cycle) return { ok: false, erreur: cycle.length <= 2 && cycle[0] === cycle[cycle.length - 1] ? `« ${cycle[0]} » : une ligne de CA ne peut pas se calculer sur un total qui la contient.` : `Dépendance circulaire : ${cycle.join(" → ")}.` };
  if (societe.length > 0) {
    const ensemble = [...societe.filter((x) => x.id !== m.id), valide];
    const global = cycleSociete(ensemble);
    if (global) return { ok: false, erreur: `Dépendance circulaire entre modèles : ${global.join(" → ")}.` };
    const scenarios = cycleScenarios(ensemble);
    if (scenarios) return { ok: false, erreur: `Les scénarios ${scenarios.map((n) => `« ${n} »`).join(" et ")} s'appuient l'un sur l'autre : aucun ordre de calcul possible. Regroupez ces lignes dans un seul scénario.` };
  }

  if (m.bfr !== null) {
    if (!m.bfr || typeof m.bfr !== "object") return { ok: false, erreur: "BFR invalide." };
    const sel = validerSelection(m.bfr.sources, null, "BFR", valide, null, false, externes);
    if (!sel.ok) return sel;
    if (!fini(m.bfr.taux) || m.bfr.taux < 0 || m.bfr.taux > 100) return { ok: false, erreur: "BFR : taux entre 0 et 100 %." };
    if (m.bfr.initial !== null && (!fini(m.bfr.initial) || m.bfr.initial < 0)) return { ok: false, erreur: "BFR : niveau initial invalide." };
    valide.bfr = { sources: sel.valeur, taux: m.bfr.taux, initial: m.bfr.initial };
  }

  for (const e of m.emprunts) {
    const nom = typeof e?.libelle === "string" && e.libelle.trim() ? `« ${e.libelle.trim()} »` : "Un emprunt";
    if (!e || typeof e.id !== "string" || !UUID.test(e.id)) return { ok: false, erreur: "Identifiant d'emprunt invalide." };
    if (!libelleValide(e.libelle)) return { ok: false, erreur: "Chaque emprunt doit avoir un libellé." };
    if (typeof e.montant !== "number" || !(e.montant > 0)) return { ok: false, erreur: `${nom} : montant invalide.` };
    if (!dateAncrageValide(e.dateVersement)) return { ok: false, erreur: `${nom} : date de versement obligatoire, jour 1 à 28.` };
    if (typeof e.tauxAnnuel !== "number" || e.tauxAnnuel < 0 || e.tauxAnnuel > 100) return { ok: false, erreur: `${nom} : taux invalide.` };
    if (!Number.isInteger(e.dureeMois) || e.dureeMois < 1 || e.dureeMois > 360) return { ok: false, erreur: `${nom} : durée invalide (1 à 360 mois).` };
    if (!Number.isInteger(e.differeMois) || e.differeMois < 0 || e.differeMois >= e.dureeMois) return { ok: false, erreur: `${nom} : le différé doit être inférieur à la durée.` };
  }

  if (m.type === "activite" && (!m.actif || m.statut !== "planifie")) return { ok: false, erreur: "L'Activité actuelle est toujours active." };
  return { ok: true, valeur: valide };
}

/** Lignes qu'une ligne désigne explicitement (bases, répartition, CA modifié), tous modèles confondus. */
function referencesExplicites(l: LigneStrategique): string[] {
  return [
    ...(l.mode === "calcule" && l.sources?.type === "lignes" ? l.sources.ids : []),
    ...(l.repartitionRef ? [l.repartitionRef] : []),
    ...(l.cible && l.cible !== "aucune" && l.cible.type === "lignes" ? l.cible.ids : []),
  ];
}

/**
 * Lignes retirées d'un modèle (suppression, modèle supprimé) alors qu'un AUTRE modèle s'en sert
 * (base, répartition, CA modifié, BFR). Jamais de référence orpheline : l'enregistrement est refusé.
 * `modeles` : modèles enregistrés de la société.
 */
export function referencesRompues(modele: ModeleStrategique, modeles: ModeleStrategique[]): string | null {
  const avant = modeles.find((m) => m.id === modele.id);
  if (!avant) return null;
  const restantes = new Set(modele.lignes.map((l) => l.id));
  const retirees = new Set(avant.lignes.map((l) => l.id).filter((id) => !restantes.has(id)));
  if (retirees.size === 0) return null;
  const nomModele = (m: ModeleStrategique) => (m.type === "activite" ? "Activité actuelle" : `scénario « ${m.nom} »`);
  for (const autre of modeles) {
    if (autre.id === modele.id) continue;
    for (const l of autre.lignes) {
      if (referencesExplicites(l).some((id) => retirees.has(id))) {
        return `Une ligne retirée sert à « ${l.libelle} » (${nomModele(autre)}) : modifiez d'abord cette ligne.`;
      }
    }
    if (autre.bfr?.sources.type === "lignes" && autre.bfr.sources.ids.some((id) => retirees.has(id))) {
      return `Une ligne retirée sert de base au BFR (${nomModele(autre)}) : modifiez d'abord ce BFR.`;
    }
  }
  return null;
}

/** Ancien nom (Activité actuelle) : même règle, tous modèles. */
export function referencesActiviteRompues(activite: ModeleStrategique, modeles: ModeleStrategique[]): string | null {
  return referencesRompues(activite, modeles);
}

// Seul l'état actif / inactif se bascule : la distinction Planifié / En exécution n'existe plus.
export interface BasculeScenario {
  actif: boolean;
}

export function validerBascule(corps: unknown): { ok: true; valeur: BasculeScenario } | { ok: false; erreur: string } {
  if (!corps || typeof corps !== "object") return { ok: false, erreur: "Requête invalide." };
  const c = corps as Record<string, unknown>;
  if (typeof c.actif !== "boolean") return { ok: false, erreur: "État actif invalide." };
  return { ok: true, valeur: { actif: c.actif } };
}

export function estUuid(v: unknown): v is string {
  return typeof v === "string" && UUID.test(v);
}
