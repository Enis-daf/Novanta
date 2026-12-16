import { NextRequest } from "next/server";
import { confirmerDepot } from "@/lib/documentsRoutes";

// Confirmation d'un dépôt : le serveur relit le fichier reçu avant de le rendre disponible.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 60;

export const POST = (req: NextRequest, { params }: { params: { id: string } }) => confirmerDepot(req, params.id);
