import { NextRequest } from "next/server";
import { bibliotheque } from "@/lib/documentsRoutes";

// Arborescence, derniers ajouts et droit d'écriture ; dossiers proposés créés à la première ouverture.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const GET = (req: NextRequest) => bibliotheque(req);
