import { NextRequest, NextResponse } from "next/server";
import { accesStrategie } from "@/lib/strategieAcces";
import { chargerModeles, estTableAbsente, transfererLignes } from "@/lib/strategieRepository";
import { estUuid } from "@/lib/strategieApi";
import { analyserTransfert } from "@/lib/strategieTransfert";

// Déplacement de lignes entre modèles du Long terme (offre Pilotage revérifiée à chaque appel).
// Analysé sur les modèles ENREGISTRÉS (jamais sur un état envoyé par le navigateur), validé comme un
// enregistrement, puis écrit en une seule transaction : les deux modèles, ou rien.

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export async function POST(req: NextRequest) {
  const acces = await accesStrategie(req, "strategique/transfert");
  if (!acces.ok) return acces.reponse;
  let corps: { source?: unknown; destination?: unknown; lignes?: unknown };
  try {
    corps = await req.json();
  } catch {
    return NextResponse.json({ error: "Requête invalide." }, { status: 400 });
  }
  const { source, destination, lignes } = corps ?? {};
  if (!estUuid(source) || !estUuid(destination) || !Array.isArray(lignes) || lignes.length === 0 || lignes.length > 100 || !lignes.every(estUuid)) {
    return NextResponse.json({ error: "Requête invalide." }, { status: 400 });
  }
  try {
    const modeles = await chargerModeles(acces.supabase, acces.companyId);
    const analyse = analyserTransfert(modeles, source, destination, lignes);
    if (!analyse.resultat) return NextResponse.json({ error: analyse.blocages[0] ?? "Déplacement impossible.", blocages: analyse.blocages }, { status: 409 });
    await transfererLignes(acces.supabase, acces.companyId, analyse.resultat.source, analyse.resultat.destination);
    return NextResponse.json({ ok: true });
  } catch (erreur) {
    if (estTableAbsente(erreur as { code?: string })) {
      return NextResponse.json({ error: "Déplacement indisponible : la base n'est pas encore à jour." }, { status: 503 });
    }
    console.error(`[strategique/transfert] déplacement échoué company=${acces.companyId}`, erreur);
    return NextResponse.json({ error: "La ligne n'a pas pu être déplacée. Rien n'a été modifié." }, { status: 500 });
  }
}
