import { NextRequest, NextResponse } from "next/server";
import { accesStrategie } from "@/lib/strategieAcces";
import { chargerModeles, enregistrerModele, estTableAbsente } from "@/lib/strategieRepository";
import { referencesActiviteRompues, validerModele } from "@/lib/strategieApi";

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
  try {
    // Modèles enregistrés : sources des scénarios (lignes de l'Activité actuelle) et lignes de
    // l'Activité actuelle encore utilisées par un scénario.
    const existants = await chargerModeles(acces.supabase, acces.companyId);
    const validation = validerModele(corps, existants.find((m) => m.type === "activite") ?? null);
    if (!validation.ok) return NextResponse.json({ error: validation.erreur }, { status: 400 });
    if (validation.valeur.type === "activite") {
      const rompue = referencesActiviteRompues(validation.valeur, existants);
      if (rompue) return NextResponse.json({ error: rompue }, { status: 409 });
    }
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
