import { NextRequest } from "next/server";
import { deplacerTache } from "@/lib/tachesRoutes";

// Kanban : changement de colonne et d'ordre.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const POST = (req: NextRequest, { params }: { params: { id: string } }) => deplacerTache(req, params.id);
