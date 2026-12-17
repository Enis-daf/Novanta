import { NextRequest } from "next/server";
import { creerDossier } from "@/lib/documentsRoutes";

// Création d'un dossier (racine ou sous-dossier).
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const POST = (req: NextRequest) => creerDossier(req);
