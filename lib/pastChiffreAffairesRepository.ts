import type { SupabaseClient } from "@supabase/supabase-js";
import type { ExclusionFacture } from "./pastBfr";
import type { FactureVenteCa } from "./pastChiffreAffaires";

type Row = Record<string, unknown>;

/** Factures de vente synchronisées (past_bfr_invoices, client de l'utilisateur : RLS de sa société). */
export async function chargerFacturesVente(supabase: SupabaseClient, organizationId: string): Promise<FactureVenteCa[]> {
  const factures: FactureVenteCa[] = [];
  for (let debut = 0; ; debut += 1000) {
    const { data, error } = await supabase
      .from("past_bfr_invoices")
      .select("pennylane_id, issue_date, amount_incl_tax, amount_excl_tax, exclusion, credited_pennylane_id")
      .eq("organization_id", organizationId)
      .eq("invoice_type", "customer")
      .order("pennylane_id")
      .range(debut, debut + 999);
    if (error) throw error;
    const lignes = (data ?? []) as Row[];
    for (const row of lignes) {
      factures.push({
        pennylaneId: row.pennylane_id as string,
        dateEmission: (row.issue_date as string | null) ?? null,
        montantHt: row.amount_excl_tax === null || row.amount_excl_tax === undefined ? null : Number(row.amount_excl_tax),
        montantTtc: Number(row.amount_incl_tax),
        exclusion: (row.exclusion as ExclusionFacture | null) ?? null,
        factureAvoireeId: (row.credited_pennylane_id as string | null) ?? null,
      });
    }
    if (lignes.length < 1000) break;
  }
  return factures;
}
