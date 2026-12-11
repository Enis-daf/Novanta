import type { SupabaseClient } from "@supabase/supabase-js";
import { BasculeScenario, versDocument, versModele } from "./strategieApi";
import type { ModeleStrategique } from "./strategieMoteur";

/**
 * Accès Supabase des scénarios stratégiques (supabase/migrations/20261124_strategic_scenarios.sql).
 * Client de l'utilisateur (RLS : sa propre société) ; toutes les requêtes sont en plus bornées à la
 * société passée par la route, toujours dérivée de l'utilisateur connecté.
 */

/** Table absente (migration pas encore passée) : la fonctionnalité dégrade sans casser. */
export function estTableAbsente(error: { code?: string } | null): boolean {
  return error?.code === "42P01" || error?.code === "PGRST205" || error?.code === "PGRST202";
}

export async function chargerModeles(supabase: SupabaseClient, companyId: string): Promise<ModeleStrategique[]> {
  const [modeles, lignes, emprunts] = await Promise.all([
    supabase.from("strategic_models").select("*").eq("company_id", companyId).order("position").order("created_at"),
    supabase.from("strategic_lines").select("*").eq("company_id", companyId),
    supabase.from("strategic_loans").select("*").eq("company_id", companyId),
  ]);
  for (const r of [modeles, lignes, emprunts]) if (r.error) throw r.error;
  return (modeles.data ?? [])
    .map((m) => versModele(m, lignes.data ?? [], emprunts.data ?? []))
    .filter((m): m is ModeleStrategique => m !== null);
}

/** Enregistre un modèle complet en une transaction (fonction strategie_enregistrer_modele). */
export async function enregistrerModele(supabase: SupabaseClient, companyId: string, modele: ModeleStrategique): Promise<void> {
  const { error } = await supabase.rpc("strategie_enregistrer_modele", { p_company_id: companyId, p_modele: versDocument(modele) });
  if (error) throw error;
}

/** Coche / décoche un scénario. Jamais l'Activité actuelle. */
export async function basculerScenario(supabase: SupabaseClient, companyId: string, id: string, bascule: BasculeScenario): Promise<boolean> {
  const maj: Record<string, unknown> = { updated_at: new Date().toISOString(), active: bascule.actif };
  const { data, error } = await supabase.from("strategic_models").update(maj).eq("company_id", companyId).eq("id", id).eq("kind", "project").select("id");
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Supprime un scénario et ses hypothèses (cascade). Jamais l'Activité actuelle. */
export async function supprimerScenario(supabase: SupabaseClient, companyId: string, id: string): Promise<boolean> {
  const { data, error } = await supabase.from("strategic_models").delete().eq("company_id", companyId).eq("id", id).eq("kind", "project").select("id");
  if (error) throw error;
  return (data ?? []).length > 0;
}

/**
 * Déplacement de lignes : source puis destination, en une seule transaction
 * (fonction strategie_transferer_lignes, 20261219). Soit les deux modèles sont écrits, soit aucun.
 */
export async function transfererLignes(supabase: SupabaseClient, companyId: string, source: ModeleStrategique, destination: ModeleStrategique): Promise<void> {
  const { error } = await supabase.rpc("strategie_transferer_lignes", { p_company_id: companyId, p_source: versDocument(source), p_destination: versDocument(destination) });
  if (error) throw error;
}
