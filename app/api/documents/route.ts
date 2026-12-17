import { NextRequest } from "next/server";
import { listeDocuments } from "@/lib/documentsRoutes";

// Documents d'un dossier (?dossier=<id|racine>) ou recherche par nom (?q=).
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const GET = (req: NextRequest) => listeDocuments(req);
