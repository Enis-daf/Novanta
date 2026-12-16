import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin, supabaseAdminConfigured } from "@/lib/supabaseAdmin";
import { purgerDocuments } from "@/lib/documentsPurge";

// Purge quotidienne de la bibliothèque (vercel.json, « crons » ; Vercel n'exécute les crons qu'en
// Production) : fichiers des documents supprimés depuis plus de 30 jours, dépôts jamais confirmés.
// Appelée avec l'en-tête Authorization: Bearer <CRON_SECRET> que Vercel ajoute lui-même.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("[documents/purge] CRON_SECRET absente : purge refusée");
    return NextResponse.json({ error: "Planification non configurée." }, { status: 500 });
  }
  if (req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Non autorisé." }, { status: 401 });
  }
  if (!supabaseAdminConfigured || !supabaseAdmin) {
    return NextResponse.json({ error: "Configuration serveur incomplète." }, { status: 500 });
  }
  const bilan = await purgerDocuments(supabaseAdmin);
  if (bilan.echecs) console.error("[documents/purge] échecs", bilan.echecs);
  return NextResponse.json(bilan, { status: bilan.echecs ? 500 : 200 });
}
