import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireUser } from "@/lib/supabaseServer";
import { getOrCreateCompanyForBilling } from "@/lib/billing";
import { chargerDroitsOrganisation } from "@/lib/offres";
import { estDateValide } from "@/lib/dates";
import { EXERCICE_PAR_DEFAUT, getFiscalYearRange } from "@/lib/fiscalPeriods";
import { chargerExercice } from "@/lib/pastTransactionsRepository";
import { libelleExercice } from "@/lib/pastPdfPeriodes";
import type { ExclusionFacture } from "@/lib/pastBfr";
import {
  caCertainExercice,
  caFactureADate,
  FactureVenteCa,
  PrevisionnelleCa,
  ReponseChiffreAffaires,
} from "@/lib/pastChiffreAffaires";

// Chiffre d'affaires de l'exercice en cours (Passé → Général), lu UNIQUEMENT dans les données déjà
// synchronisées : past_bfr_invoices (factures de vente Pennylane) et, si l'offre inclut Futur,
// forecast_customer_invoices. Aucun appel Pennylane, aucune écriture.
//
// L'organisation est dérivée de l'utilisateur connecté, l'offre relue en base à chaque appel :
//  - module Passé requis (canViewReporting), sinon 403 ;
//  - sans Futur (canViewForecast), les prévisionnelles ne sont ni lues ni renvoyées.
// Lectures par le client de l'utilisateur : la RLS limite en plus chaque table à sa société.
//
// Le navigateur envoie sa date du jour (`aujourdhui`) : celle de l'utilisateur, pas le fuseau du
// serveur. Elle ne choisit que l'exercice en cours de SA société ; une valeur illisible est refusée.

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

type Row = Record<string, unknown>;

async function chargerFacturesVente(supabase: SupabaseClient, organizationId: string): Promise<FactureVenteCa[]> {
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

async function chargerPrevisionnelles(supabase: SupabaseClient, organizationId: string): Promise<PrevisionnelleCa[]> {
  const { data, error } = await supabase
    .from("forecast_customer_invoices")
    .select("montant, date_facturation_prevue, matched_at")
    .eq("company_id", organizationId);
  if (error) throw error;
  return ((data ?? []) as Row[]).map((row) => ({
    montant: Number(row.montant) || 0,
    dateFacturationPrevue: (row.date_facturation_prevue as string | null) ?? "",
    // Règle de Futur (estPrevisionnelleActive) : rapprochée = matched_at posé.
    rapprochee: row.matched_at !== null && row.matched_at !== undefined,
  }));
}

export async function GET(req: NextRequest) {
  const auth = await requireUser(req);
  if (!auth) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
  const { supabase, user } = auth;

  const aujourdhui = req.nextUrl.searchParams.get("aujourdhui");
  if (!estDateValide(aujourdhui)) return NextResponse.json({ error: "Requête invalide." }, { status: 400 });

  let organizationId: string;
  let avecFutur: boolean;
  try {
    const company = await getOrCreateCompanyForBilling(supabase, user);
    if (!company?.id) return NextResponse.json({ error: "Accès au module Passé refusé." }, { status: 403 });
    const { capacites } = await chargerDroitsOrganisation(supabase, company.id);
    if (!capacites.canViewReporting) return NextResponse.json({ error: "Accès au module Passé refusé." }, { status: 403 });
    organizationId = company.id;
    avecFutur = capacites.canViewForecast;
  } catch (erreur) {
    console.error(`[passe/chiffre-affaires] société ou offre illisible pour l'utilisateur ${user.id}`, erreur);
    return NextResponse.json({ error: "Impossible de vérifier votre accès." }, { status: 500 });
  }

  // Même repli que l'écran Passé : sans exercice lisible, l'année civile.
  const config = await chargerExercice(supabase, organizationId).catch((erreur) => {
    console.error(`[passe/chiffre-affaires] exercice illisible company=${organizationId}`, erreur);
    return EXERCICE_PAR_DEFAUT;
  });
  const exercice = getFiscalYearRange(aujourdhui, config);

  try {
    const factures = await chargerFacturesVente(supabase, organizationId);
    // Aucune facture synchronisée : pas de total, plutôt qu'un zéro présenté comme certain.
    const facture = factures.length > 0 ? caFactureADate(factures, exercice, aujourdhui) : null;
    const reponse: ReponseChiffreAffaires = { exercice, libelleExercice: libelleExercice(exercice), facture };
    if (avecFutur) {
      reponse.certain =
        facture === null ? null : caCertainExercice(facture, await chargerPrevisionnelles(supabase, organizationId), factures, exercice, aujourdhui);
    }
    return NextResponse.json(reponse);
  } catch (erreur) {
    console.error(`[passe/chiffre-affaires] lecture échouée company=${organizationId}`, erreur);
    return NextResponse.json({ error: "Le chiffre d'affaires n'a pas pu être calculé." }, { status: 500 });
  }
}
