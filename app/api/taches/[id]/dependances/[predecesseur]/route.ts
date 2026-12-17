import { NextRequest } from "next/server";
import { supprimerDependance } from "@/lib/tachesRoutes";

// Suppression d'un prédécesseur.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const DELETE = (req: NextRequest, { params }: { params: { id: string; predecesseur: string } }) =>
  supprimerDependance(req, params.id, params.predecesseur);
