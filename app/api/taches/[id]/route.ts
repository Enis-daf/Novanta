import { NextRequest } from "next/server";
import { ficheTache, modifierTache } from "@/lib/tachesRoutes";

// Une tâche : fiche complète et modification partielle. Aucune suppression (archivage seulement).
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

type Contexte = { params: { id: string } };
export const GET = (req: NextRequest, { params }: Contexte) => ficheTache(req, params.id);
export const PATCH = (req: NextRequest, { params }: Contexte) => modifierTache(req, params.id);
