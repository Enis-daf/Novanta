import { NextRequest, NextResponse } from "next/server";
import { accesStrategie } from "@/lib/strategieAcces";
import { chargerModeles, enregistrerModele, estTableAbsente } from "@/lib/strategieRepository";
import { validerModele } from "@/lib/strategieApi";

// Scénarios stratégiques (offre Pilotage) : Activité actuelle et scénarios de la société. Offre
// revérifiée à chaque appel ; lecture et écriture avec le client de l'utilisateur (RLS : sa propre
// société). Les flux ne sont jamais stockés : le moteur les recalcule (lib/strategieMoteur.ts).

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export async function GET(req: NextRequest) {
  const acces = await accesStrategie(req, "strategique");
  if (!acces.ok) return acces.reponse;
  try {
    return NextResponse.json({ modeles: await chargerModeles(acces.supabase, acces.companyId) });
  } catch (erreur) {
    if (estTableAbsente(erreur as { code?: string })) {
      return NextResponse.json({ error: "Scénarios indisponibles : la base n'est pas encore à jour.", code: "base_pas_a_jour" }, { status: 503 });
    }
    console.error(`[strategique] lecture échouée company=${acces.companyId}`, erreur);
    return NextResponse.json({ error: "Scénarios illisibles." }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  const acces = await accesStrategie(req, "strategique");
  if (!acces.ok) return acces.reponse;
  let corps: unknown;
  try {
    corps = await req.json();
  } catch {
    return NextResponse.json({ error: "Requête invalide." }, { status: 400 });
  }
  const validation = validerModele(corps);
  if (!validation.ok) return NextResponse.json({ error: validation.erreur }, { status: 400 });
  try {
    await enregistrerModele(acces.supabase, acces.companyId, validation.valeur);
    return NextResponse.json({ ok: true });
  } catch (erreur) {
    if (estTableAbsente(erreur as { code?: string })) {
      return NextResponse.json({ error: "Enregistrement indisponible : la base n'est pas encore à jour." }, { status: 503 });
    }
    console.error(`[strategique] écriture échouée company=${acces.companyId}`, erreur);
    return NextResponse.json({ error: "Le modèle n'a pas pu être enregistré." }, { status: 500 });
  }
}
