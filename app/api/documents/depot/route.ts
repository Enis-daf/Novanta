import { NextRequest } from "next/server";
import { ouvrirDepot } from "@/lib/documentsRoutes";

// Ouverture d'un dépôt : contrôle du nom et de la taille, jeton d'envoi direct vers le stockage privé.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const POST = (req: NextRequest) => ouvrirDepot(req);
