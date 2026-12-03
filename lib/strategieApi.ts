import { estDateValide, parseDateISO } from "./dates";
import { NOMBRE_MOIS, totalDansTolerance, totalPonderations } from "./saisonnalite";
import type { BfrStrategique, EmpruntStrategique, LigneStrategique, ModeleStrategique } from "./strategieMoteur";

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
  return {
    id,
    direction,
    libelle: texte(row.label) ?? "",
    mode,
    dateDebut: texte(row.start_date),
    dateFin: texte(row.end_date),
    montantsAnnuels: mode === "annuel" ? montantsAnnuels : null,
    ponderations: mode === "annuel" ? ponderations : null,
    montant: nombre(row.amount),
    sourceId: texte(row.source_line_id),
    taux: nombre(row.rate),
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
  const sourceBfr = texte(row.bfr_source_line_id);
  const tauxBfr = nombre(row.bfr_rate);
  const bfr: BfrStrategique | null = sourceBfr && tauxBfr !== null ? { sourceId: sourceBfr, taux: tauxBfr, initial: nombre(row.bfr_initial) } : null;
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
  };
}

/** Document envoyé à strategie_enregistrer_modele (format base). */
export function versDocument(modele: ModeleStrategique): Row {
  return {
    id: modele.id,
    kind: modele.type === "activite" ? "base" : "project",
    name: modele.nom.trim(),
    active: modele.type === "activite" ? true : modele.actif,
    status: modele.type === "activite" ? "planned" : modele.statut === "en_execution" ? "executing" : "planned",
    position: modele.position,
    bfr_source_line_id: modele.bfr?.sourceId ?? null,
    bfr_rate: modele.bfr?.taux ?? null,
    bfr_initial: modele.bfr?.initial ?? null,
    lines: modele.lignes.map((l, position) => ({
      id: l.id,
      direction: l.direction === "entree" ? "in" : "out",
      label: l.libelle.trim(),
      mode: l.mode === "annuel" ? "annual" : l.mode === "calcule" ? "calculated" : "one_off",
      start_date: l.mode === "calcule" ? null : l.dateDebut,
      end_date: l.mode === "annuel" ? l.dateFin : null,
      annual_amounts: l.mode === "annuel" ? l.montantsAnnuels ?? {} : null,
      weights: l.mode === "annuel" ? l.ponderations : null,
      amount: l.mode === "ponctuel" ? l.montant : null,
      source_line_id: l.mode === "calcule" ? l.sourceId : null,
      rate: l.mode === "calcule" ? l.taux : null,
      position,
    })),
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

/**
 * Valide un modèle complet envoyé par le navigateur. Renvoie la première erreur, formulée pour
 * l'utilisateur. Mêmes règles que les contraintes de la base, vérifiées avant l'appel.
 */
export function validerModele(corps: unknown): { ok: true; valeur: ModeleStrategique } | { ok: false; erreur: string } {
  if (!corps || typeof corps !== "object") return { ok: false, erreur: "Modèle invalide." };
  const m = corps as ModeleStrategique;
  if (typeof m.id !== "string" || !UUID.test(m.id)) return { ok: false, erreur: "Identifiant de modèle invalide." };
  if (m.type !== "activite" && m.type !== "scenario") return { ok: false, erreur: "Type de modèle invalide." };
  if (!libelleValide(m.nom)) return { ok: false, erreur: "Le nom est obligatoire (120 caractères au plus)." };
  if (typeof m.actif !== "boolean") return { ok: false, erreur: "État actif invalide." };
  if (m.statut !== "planifie" && m.statut !== "en_execution") return { ok: false, erreur: "Statut invalide." };
  if (!Array.isArray(m.lignes) || !Array.isArray(m.emprunts)) return { ok: false, erreur: "Modèle invalide." };
  if (m.lignes.length > 100 || m.emprunts.length > 20) return { ok: false, erreur: "Trop de lignes." };

  const ids = new Set<string>();
  for (const l of m.lignes) {
    if (!l || typeof l.id !== "string" || !UUID.test(l.id) || ids.has(l.id)) return { ok: false, erreur: "Identifiant de ligne invalide." };
    ids.add(l.id);
  }
  const parId = new Map(m.lignes.map((l) => [l.id, l]));
  for (const l of m.lignes) {
    const nom = typeof l.libelle === "string" && l.libelle.trim() ? `« ${l.libelle.trim()} »` : "Une ligne";
    if (!libelleValide(l.libelle)) return { ok: false, erreur: "Chaque ligne doit avoir un libellé (120 caractères au plus)." };
    if (l.direction !== "entree" && l.direction !== "sortie") return { ok: false, erreur: `${nom} : sens invalide.` };
    if (l.mode === "annuel") {
      if (!dateAncrageValide(l.dateDebut)) return { ok: false, erreur: `${nom} : date de début obligatoire, jour 1 à 28.` };
      if (l.dateFin !== null && (!estDateValide(l.dateFin) || l.dateFin < l.dateDebut)) return { ok: false, erreur: `${nom} : date de fin invalide.` };
      if (!l.montantsAnnuels || typeof l.montantsAnnuels !== "object") return { ok: false, erreur: `${nom} : montants annuels invalides.` };
      for (const [annee, montant] of Object.entries(l.montantsAnnuels)) {
        const a = Number(annee);
        if (!/^\d{4}$/.test(annee) || a < ANNEE_MIN || a > ANNEE_MAX) return { ok: false, erreur: `${nom} : année invalide.` };
        if (typeof montant !== "number" || !Number.isFinite(montant) || montant < 0) return { ok: false, erreur: `${nom} : montant ${annee} invalide.` };
      }
      if (l.ponderations !== null) {
        if (!Array.isArray(l.ponderations) || l.ponderations.length !== NOMBRE_MOIS || l.ponderations.some((p) => typeof p !== "number" || !Number.isFinite(p) || p < 0)) {
          return { ok: false, erreur: `${nom} : saisonnalité invalide (12 poids positifs).` };
        }
        if (!totalDansTolerance(totalPonderations(l.ponderations))) return { ok: false, erreur: `${nom} : la saisonnalité doit totaliser 100 %.` };
      }
    } else if (l.mode === "calcule") {
      const source = l.sourceId ? parId.get(l.sourceId) : undefined;
      if (!source || source.id === l.id) return { ok: false, erreur: `${nom} : choisissez la ligne de base.` };
      if (source.mode === "calcule") return { ok: false, erreur: `${nom} : la base ne peut pas être une ligne calculée.` };
      if (typeof l.taux !== "number" || !Number.isFinite(l.taux) || l.taux < 0 || l.taux > 1000) return { ok: false, erreur: `${nom} : coefficient invalide.` };
    } else if (l.mode === "ponctuel") {
      if (!estDateValide(l.dateDebut)) return { ok: false, erreur: `${nom} : date obligatoire.` };
      if (typeof l.montant !== "number" || !Number.isFinite(l.montant) || l.montant < 0) return { ok: false, erreur: `${nom} : montant invalide.` };
    } else {
      return { ok: false, erreur: `${nom} : type de ligne invalide.` };
    }
  }

  if (m.bfr !== null) {
    const source = m.bfr && parId.get(m.bfr.sourceId);
    if (!source || source.mode !== "annuel" || source.direction !== "entree") return { ok: false, erreur: "BFR : choisissez une ligne d'entrée annuelle comme base." };
    if (typeof m.bfr.taux !== "number" || !Number.isFinite(m.bfr.taux) || m.bfr.taux < 0 || m.bfr.taux > 100) return { ok: false, erreur: "BFR : taux entre 0 et 100 %." };
    if (m.bfr.initial !== null && (typeof m.bfr.initial !== "number" || !Number.isFinite(m.bfr.initial) || m.bfr.initial < 0)) return { ok: false, erreur: "BFR : niveau initial invalide." };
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
  return { ok: true, valeur: { ...m, position: Number.isInteger(m.position) ? m.position : 0 } };
}

export interface BasculeScenario {
  actif?: boolean;
  statut?: "planifie" | "en_execution";
}

export function validerBascule(corps: unknown): { ok: true; valeur: BasculeScenario } | { ok: false; erreur: string } {
  if (!corps || typeof corps !== "object") return { ok: false, erreur: "Requête invalide." };
  const c = corps as Record<string, unknown>;
  const valeur: BasculeScenario = {};
  if (c.actif !== undefined) {
    if (typeof c.actif !== "boolean") return { ok: false, erreur: "État actif invalide." };
    valeur.actif = c.actif;
  }
  if (c.statut !== undefined) {
    if (c.statut !== "planifie" && c.statut !== "en_execution") return { ok: false, erreur: "Statut invalide." };
    valeur.statut = c.statut;
  }
  if (valeur.actif === undefined && valeur.statut === undefined) return { ok: false, erreur: "Rien à modifier." };
  return { ok: true, valeur };
}

export function estUuid(v: unknown): v is string {
  return typeof v === "string" && UUID.test(v);
}
