import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { accesStrategie } from "@/lib/strategieAcces";
import { chargerDroitsOrganisation } from "@/lib/offres";
import { estDateValide } from "@/lib/dates";
import { indexerMappings } from "@/lib/pastCategoryMapping";
import { resoudreAxeAnalytique } from "@/lib/pastTransactions";
import {
  chargerAjustementsGestion,
  chargerAxeConfigure,
  chargerAxesAnalytiques,
  chargerMappingsCategories,
  chargerPastTransactions,
  chargerSansStock,
  chargerStocks,
} from "@/lib/pastTransactionsRepository";
import { chargerFacturesVente } from "@/lib/pastChiffreAffairesRepository";
import { calculerConstatPasse, ReponsePnlConstate } from "@/lib/pnlHybride";

// Constat du Passé pour le P&L continu du Long terme (lib/pnlHybride.ts). LECTURE SEULE des données
// déjà synchronisées (transactions, correspondance, stocks, factures de vente) : aucun appel
// Pennylane, aucune écriture. Offre Pilotage requise (accesStrategie) ; sans le module Passé
// (canViewReporting), la réponse dit « indisponible » et le P&L reste 100 % Long terme.
// Le navigateur envoie la date de départ de la projection : elle ne choisit que l'année et la
// frontière des mois clos de SA société.

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

type Row = Record<string, unknown>;

/** Ids Novanta des transactions qui règlent une facture client (settlements.transactions[].transactionId). */
async function transactionsRegleesClient(supabase: SupabaseClient, organizationId: string, annee: number): Promise<Set<string>> {
  const sources = new Set<string>();
  for (let debut = 0; ; debut += 1000) {
    const { data, error } = await supabase
      .from("past_bfr_invoices")
      .select("settlements")
      .eq("organization_id", organizationId)
      .eq("invoice_type", "customer")
      .order("pennylane_id")
      .range(debut, debut + 999);
    if (error) throw error;
    const lignes = (data ?? []) as Row[];
    for (const row of lignes) {
      const transactions = (row.settlements as { transactions?: { transactionId?: unknown }[] } | null)?.transactions ?? [];
      for (const t of transactions) if (typeof t?.transactionId === "string") sources.add(t.transactionId);
    }
    if (lignes.length < 1000) break;
  }
  const ids = new Set<string>();
  for (let debut = 0; ; debut += 1000) {
    const { data, error } = await supabase
      .from("past_transactions")
      .select("id, source_transaction_id")
      .eq("organization_id", organizationId)
      .gte("transaction_date", `${annee}-01-01`)
      .lte("transaction_date", `${annee}-12-31`)
      .order("id")
      .range(debut, debut + 999);
    if (error) throw error;
    const lignes = (data ?? []) as Row[];
    for (const row of lignes) if (sources.has(String(row.source_transaction_id))) ids.add(row.id as string);
    if (lignes.length < 1000) break;
  }
  return ids;
}

export async function GET(req: NextRequest) {
  const acces = await accesStrategie(req, "strategique/pnl-constate");
  if (!acces.ok) return acces.reponse;
  const { supabase, companyId } = acces;

  const dateDepart = req.nextUrl.searchParams.get("dateDepart");
  if (!estDateValide(dateDepart)) return NextResponse.json({ error: "Requête invalide." }, { status: 400 });
  const annee = Number(dateDepart.slice(0, 4));

  try {
    const { capacites } = await chargerDroitsOrganisation(supabase, companyId);
    if (!capacites.canViewReporting) return NextResponse.json({ disponible: false, raison: "Module Passé non inclus dans l'offre." } satisfies ReponsePnlConstate);

    const [axes, axeConfigure] = await Promise.all([chargerAxesAnalytiques(supabase, companyId), chargerAxeConfigure(supabase, companyId)]);
    const axe = resoudreAxeAnalytique(axes, axeConfigure);
    if (axe.axeId === null) {
      const raison = axe.etat === "a_configurer" ? "Axe analytique à choisir dans Passé." : "Aucune transaction catégorisée dans Passé.";
      return NextResponse.json({ disponible: false, raison } satisfies ReponsePnlConstate);
    }

    const [transactions, mappings, ajustements, stocks, sansStock, facturesVente, reglees] = await Promise.all([
      chargerPastTransactions(supabase, companyId, { debut: `${annee}-01-01`, fin: dateDepart }),
      chargerMappingsCategories(supabase, companyId),
      chargerAjustementsGestion(supabase, companyId),
      chargerStocks(supabase, companyId),
      chargerSansStock(supabase, companyId),
      chargerFacturesVente(supabase, companyId),
      transactionsRegleesClient(supabase, companyId, annee),
    ]);
    const avant = transactions.filter((t) => t.transactionDate < dateDepart);
    const derniereDateBanque = avant.reduce<string | null>((max, t) => (max === null || t.transactionDate > max ? t.transactionDate : max), null);

    const constat = calculerConstatPasse({
      dateDepart,
      transactions: avant,
      axeId: axe.axeId,
      mappings: indexerMappings(mappings),
      ajustements,
      stocks,
      sansStock,
      facturesVente,
      transactionsRegleesClient: reglees,
      derniereDateBanque,
    });
    return NextResponse.json({ disponible: true, constat } satisfies ReponsePnlConstate);
  } catch (erreur) {
    console.error(`[strategique/pnl-constate] lecture échouée company=${companyId}`, erreur);
    return NextResponse.json({ error: "Le constaté du Passé n'a pas pu être lu." }, { status: 500 });
  }
}
