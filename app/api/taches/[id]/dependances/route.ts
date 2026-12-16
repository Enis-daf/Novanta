import { NextRequest } from "next/server";
import { ajouterDependance } from "@/lib/tachesRoutes";

// Ajout d'un prédécesseur (dépendance fin-début).
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const POST = (req: NextRequest, { params }: { params: { id: string } }) => ajouterDependance(req, params.id);
