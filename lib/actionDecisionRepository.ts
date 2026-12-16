import type { SupabaseClient } from "@supabase/supabase-js";
import { DossierDecision, DonneesFuturDecision, lireDossier, lirePhotographieDecision, PhotographieDecision } from "./actionDecision";
import { BesoinsDonnees } from "./actionChantier";
import { ChantierCharge, ChantierCloture, chargerChantierActif, chargerChantiersClotures, chargerDonneesPasse, DonneesPasseChargees } from "./actionRepository";
import { ConfigExercice } from "./fiscalPeriods";
import { Periode } from "./pastTransactions";
import { chargerExercice } from "./pastTransactionsRepository";
import { calculerProjectionCash, HORIZON_JOURS_DEFAUT } from "./cash-engine";
import { ajouterJours, parseDateISO } from "./dates";
import { estPrevisionnelleActive, previsionnellesARattacher } from "./facturesPrevisionnelles";
import { liensARattacher, resoudreRemplacements } from "./rapprochementChargesFixes";
import { origineDepuisLigne } from "./soldeBancaire";
import {
  rowToAutreDepense,
  rowToChargeFixe,
  rowToFactureClient,
  rowToFactureFournisseur,
  rowToFacturePrevisionnelle,
  rowToFinancement,
  rowToLienRapprochement,
  rowToRentreeReguliere,
} from "./supabaseRepository";

/**
 * Accès Supabase au dossier de décision du module Action (table action_decisions, migration
 * 20261217_action_decisions.sql). Toutes les requêtes sont bornées par organization_id, en plus de
 * la RLS (sa société, module 'past' activé). Une décision validée est protégée en base (trigger) :
 * ce module ne tente jamais de la modifier, il en ouvre une nouvelle version.
 */

type Row = Record<string, unknown>;

export interface LigneDecision {
  id: string;
  initiativeId: string | null;
  // Chantier rattaché : titre et statut actuels (affichage de l'historique).
  chantier: { titre: string; statut: "active" | "completed" } | null;
  statut: "draft" | "validated";
  revisesId: string | null;
  dossier: DossierDecision;
  // Validée seulement ; null si illisible (jamais reconstituée).
  photographie: PhotographieDecision | null;
  valideeLe: string | null;
  creeLe: string;
}

const COLONNES = "id, initiative_id, status, revises_id, dossier, snapshot, validated_at, created_at, action_initiatives(title, status)";

function versLigne(row: Row): LigneDecision {
  const chantier = row.action_initiatives as Row | null;
  return {
    id: row.id as string,
    initiativeId: (row.initiative_id as string | null) ?? null,
    chantier: chantier ? { titre: chantier.title as string, statut: chantier.status === "completed" ? "completed" : "active" } : null,
    statut: row.status === "validated" ? "validated" : "draft",
    revisesId: (row.revises_id as string | null) ?? null,
    dossier: lireDossier(row.dossier),
    photographie: row.status === "validated" ? lirePhotographieDecision(row.snapshot) : null,
    valideeLe: (row.validated_at as string | null) ?? null,
    creeLe: row.created_at as string,
  };
}

/** Tous les dossiers de l'organisation, du plus récent au plus ancien. */
export async function chargerDecisions(supabase: SupabaseClient, organizationId: string): Promise<LigneDecision[]> {
  const { data, error } = await supabase
    .from("action_decisions")
    .select(COLONNES)
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return ((data ?? []) as Row[]).map(versLigne);
}

/** Ouvre un dossier en préparation (rattaché au chantier, ou avant lancement : null). */
export async function creerBrouillon(
  supabase: SupabaseClient,
  organizationId: string,
  initiativeId: string | null,
  dossier: DossierDecision,
  revisesId: string | null
): Promise<string> {
  const { data, error } = await supabase
    .from("action_decisions")
    .insert({ organization_id: organizationId, initiative_id: initiativeId, dossier, revises_id: revisesId, status: "draft" })
    .select("id")
    .single();
  if (error) throw error;
  return (data as Row).id as string;
}

/** Enregistre le dossier en préparation. Refusé (erreur) s'il a été validé entre-temps. */
export async function enregistrerBrouillon(supabase: SupabaseClient, organizationId: string, id: string, dossier: DossierDecision): Promise<void> {
  const { data, error } = await supabase
    .from("action_decisions")
    .update({ dossier })
    .eq("organization_id", organizationId)
    .eq("id", id)
    .eq("status", "draft")
    .select("id");
  if (error) throw error;
  if (!data || data.length === 0) throw new Error("Ce dossier n'est plus en préparation.");
}

/**
 * Valide la décision : le dossier et sa photographie, en une seule écriture. L'heure de validation
 * et le décideur sont posés par la base. Renvoie l'heure de validation enregistrée.
 */
export async function validerDecision(
  supabase: SupabaseClient,
  organizationId: string,
  id: string,
  dossier: DossierDecision,
  photographie: PhotographieDecision
): Promise<string> {
  const { data, error } = await supabase
    .from("action_decisions")
    .update({ status: "validated", dossier, snapshot: photographie })
    .eq("organization_id", organizationId)
    .eq("id", id)
    .eq("status", "draft")
    .select("validated_at");
  if (error) throw error;
  if (!data || data.length === 0) throw new Error("Ce dossier n'est plus en préparation.");
  return (data[0] as Row).validated_at as string;
}

/** Abandonne un dossier en préparation (une décision validée, elle, reste). */
export async function abandonnerBrouillon(supabase: SupabaseClient, organizationId: string, id: string): Promise<void> {
  const { error } = await supabase.from("action_decisions").delete().eq("organization_id", organizationId).eq("id", id).eq("status", "draft");
  if (error) throw error;
}

/**
 * Au lancement d'un chantier : le dossier préparé avant lancement (brouillon et versions validées)
 * devient le dossier de ce chantier. Le contenu des versions validées n'est pas touché.
 */
export async function rattacherDecisionsAuChantier(supabase: SupabaseClient, organizationId: string, initiativeId: string): Promise<void> {
  const { error } = await supabase
    .from("action_decisions")
    .update({ initiative_id: initiativeId })
    .eq("organization_id", organizationId)
    .is("initiative_id", null);
  if (error) throw error;
}

/** Table absente : la migration 20261217_action_decisions.sql n'a pas encore été exécutée. */
export function estTableDecisionsAbsente(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === "42P01" || code === "PGRST205" || code === "PGRST200";
}

// --- Futur : la projection, lue sans rien écrire ------------------------------------------------

async function lireTable(supabase: SupabaseClient, table: string, companyId: string, facultative: boolean): Promise<Row[]> {
  const { data, error } = await supabase.from(table).select("*").eq("company_id", companyId);
  if (error) {
    if (facultative && (error.code === "42P01" || error.code === "PGRST205")) return [];
    throw error;
  }
  return (data ?? []) as Row[];
}

/**
 * La projection de trésorerie telle que le module Futur la calcule (mêmes données, mêmes
 * rapprochements, même moteur), SANS rien écrire : contrairement à l'ouverture de Futur, aucune
 * initialisation ni rattachement n'est enregistré. null : la projection n'a jamais été paramétrée
 * (Futur ne s'est jamais ouvert) — elle n'est pas inventée.
 */
export async function chargerProjectionFutur(supabase: SupabaseClient, companyId: string): Promise<DonneesFuturDecision | null> {
  const { data: settings, error } = await supabase
    .from("cash_settings")
    .select("*")
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) throw error;
  if (!settings) return null;
  const reglages = settings as Row;

  const [clients, fournisseurs, charges, depenses, financementsRows, rentrees, liensRows, previsionnellesRows] = await Promise.all([
    lireTable(supabase, "customer_invoices", companyId, false),
    lireTable(supabase, "supplier_invoices", companyId, false),
    lireTable(supabase, "fixed_charges", companyId, false),
    lireTable(supabase, "other_expenses", companyId, false),
    lireTable(supabase, "financings", companyId, false),
    lireTable(supabase, "recurring_income", companyId, false),
    lireTable(supabase, "fixed_charge_invoice_links", companyId, true),
    lireTable(supabase, "forecast_customer_invoices", companyId, true),
  ]);

  const facturesClients = clients.map(rowToFactureClient);
  const facturesFournisseurs = fournisseurs.map(rowToFactureFournisseur);
  const chargesFixes = charges.map(rowToChargeFixe);
  const autresDepenses = depenses.map(rowToAutreDepense);
  const financements = financementsRows.map(rowToFinancement);
  const rentreesRegulieres = rentrees.map(rowToRentreeReguliere);
  // Mêmes rattachements que Futur à l'ouverture (calculés, jamais enregistrés ici).
  const previsionnelles = previsionnellesRows.map(rowToFacturePrevisionnelle);
  const prevParId = new Map(previsionnellesARattacher(previsionnelles, facturesClients).map((p) => [p.id, p]));
  const facturesPrevisionnelles = previsionnelles.map((p) => prevParId.get(p.id) ?? p);
  const liensBruts = liensRows.map(rowToLienRapprochement);
  const parLien = new Map(liensARattacher(liensBruts, facturesFournisseurs).map((r) => [r.lienId, r.factureFournisseurId]));
  const liens = liensBruts.map((l) => (parLien.has(l.id) ? { ...l, factureFournisseurId: parLien.get(l.id)! } : l));

  const soldeInitial = Number(reglages.solde_initial);
  const dateDepart = reglages.date_releve as string;
  const horizonJours = Number(reglages.horizon_jours) || HORIZON_JOURS_DEFAUT;
  const { remplacements } = resoudreRemplacements(liens, chargesFixes, facturesFournisseurs, ajouterJours(parseDateISO(dateDepart), horizonJours));
  const resultat = calculerProjectionCash({
    soldeInitial,
    facturesClients,
    facturesFournisseurs,
    chargesFixes,
    autresDepenses,
    financements,
    rentreesRegulieres,
    facturesPrevisionnelles,
    dateDepart,
    horizonJours,
    remplacements,
  });

  const origine = origineDepuisLigne(reglages);
  return {
    resultat,
    soldeInitial,
    dateDepart,
    horizonJours,
    origineSolde: origine.source === "pennylane" ? "synchronisé depuis Pennylane" : origine.source === "manual" ? "saisi manuellement" : null,
    lignes: [
      { libelle: "Factures clients", nombre: facturesClients.filter((f) => !f.payee).length },
      { libelle: "Factures prévisionnelles à facturer", nombre: facturesPrevisionnelles.filter(estPrevisionnelleActive).length },
      { libelle: "Factures fournisseurs", nombre: facturesFournisseurs.filter((f) => !f.payee).length },
      { libelle: "Charges fixes", nombre: chargesFixes.length },
      { libelle: "Autres dépenses", nombre: autresDepenses.length },
      { libelle: "Rentrées régulières", nombre: rentreesRegulieres.length },
      { libelle: "Financements", nombre: financements.length },
    ].filter((l) => l.nombre > 0),
  };
}

// --- Accès groupés pour l'écran Décision (remplaçables dans les tests) -------------------------

export interface DepotDecision {
  chargerExercice(): Promise<ConfigExercice>;
  chargerChantierActif(): Promise<ChantierCharge | null>;
  chargerChantiersClotures(): Promise<ChantierCloture[]>;
  // Entrées du P&L du module Passé (celles du Suivi), sur une fenêtre ; situations BFR si demandé.
  chargerPasse(fenetre: Periode, besoins: BesoinsDonnees): Promise<DonneesPasseChargees>;
  chargerDecisions(): Promise<LigneDecision[]>;
  creerBrouillon(initiativeId: string | null, dossier: DossierDecision, revisesId: string | null): Promise<string>;
  enregistrerBrouillon(id: string, dossier: DossierDecision): Promise<void>;
  valider(id: string, dossier: DossierDecision, photographie: PhotographieDecision): Promise<string>;
  abandonner(id: string): Promise<void>;
  chargerProjection(): Promise<DonneesFuturDecision | null>;
}

export function depotDecisionSupabase(supabase: SupabaseClient, organizationId: string): DepotDecision {
  return {
    chargerExercice: () => chargerExercice(supabase, organizationId),
    chargerChantierActif: () => chargerChantierActif(supabase, organizationId),
    chargerChantiersClotures: () => chargerChantiersClotures(supabase, organizationId),
    chargerPasse: (fenetre, besoins) => chargerDonneesPasse(supabase, organizationId, fenetre, besoins),
    chargerDecisions: () => chargerDecisions(supabase, organizationId),
    creerBrouillon: (initiativeId, dossier, revisesId) => creerBrouillon(supabase, organizationId, initiativeId, dossier, revisesId),
    enregistrerBrouillon: (id, dossier) => enregistrerBrouillon(supabase, organizationId, id, dossier),
    valider: (id, dossier, photographie) => validerDecision(supabase, organizationId, id, dossier, photographie),
    abandonner: (id) => abandonnerBrouillon(supabase, organizationId, id),
    chargerProjection: () => chargerProjectionFutur(supabase, organizationId),
  };
}
