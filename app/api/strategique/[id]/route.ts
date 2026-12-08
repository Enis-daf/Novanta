import { NextRequest, NextResponse } from "next/server";
import { accesStrategie } from "@/lib/strategieAcces";
import { basculerScenario, chargerModeles, supprimerScenario } from "@/lib/strategieRepository";
import { estUuid, referencesRompues, validerBascule } from "@/lib/strategieApi";

// Un scénario : cocher / décocher, suppression. Jamais l'Activité actuelle
// (toujours active, non supprimable). Offre Pilotage revérifiée à chaque appel.

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const acces = await accesStrategie(req, "strategique/scenario");
  if (!acces.ok) return acces.reponse;
  if (!estUuid(params.id)) return NextResponse.json({ error: "Scénario introuvable." }, { status: 404 });
  let corps: unknown;
  try {
    corps = await req.json();
  } catch {
    return NextResponse.json({ error: "Requête invalide." }, { status: 400 });
  }
  const validation = validerBascule(corps);
  if (!validation.ok) return NextResponse.json({ error: validation.erreur }, { status: 400 });
  try {
    const trouve = await basculerScenario(acces.supabase, acces.companyId, params.id, validation.valeur);
    return trouve ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Scénario introuvable." }, { status: 404 });
  } catch (erreur) {
    console.error(`[strategique/scenario] bascule échouée company=${acces.companyId}`, erreur);
    return NextResponse.json({ error: "Le scénario n'a pas pu être modifié." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const acces = await accesStrategie(req, "strategique/scenario");
  if (!acces.ok) return acces.reponse;
  if (!estUuid(params.id)) return NextResponse.json({ error: "Scénario introuvable." }, { status: 404 });
  try {
    // Une ligne de ce scénario encore utilisée par un autre modèle : suppression refusée (pas d'orpheline).
    const modeles = await chargerModeles(acces.supabase, acces.companyId);
    const scenario = modeles.find((m) => m.id === params.id && m.type === "scenario");
    if (!scenario) return NextResponse.json({ error: "Scénario introuvable." }, { status: 404 });
    const rompue = referencesRompues({ ...scenario, lignes: [], bfr: null }, modeles);
    if (rompue) return NextResponse.json({ error: rompue }, { status: 409 });
    const trouve = await supprimerScenario(acces.supabase, acces.companyId, params.id);
    return trouve ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Scénario introuvable." }, { status: 404 });
  } catch (erreur) {
    console.error(`[strategique/scenario] suppression échouée company=${acces.companyId}`, erreur);
    return NextResponse.json({ error: "Le scénario n'a pas pu être supprimé." }, { status: 500 });
  }
}
