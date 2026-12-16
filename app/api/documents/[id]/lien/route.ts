import { NextRequest } from "next/server";
import { lienDocument } from "@/lib/documentsRoutes";

// URL signée de 60 s pour l'aperçu (?mode=apercu) ou le téléchargement (?mode=telechargement).
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const GET = (req: NextRequest, { params }: { params: { id: string } }) => lienDocument(req, params.id);
