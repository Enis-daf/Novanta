import { NextRequest } from "next/server";
import { creerPersonne, personnesTaches } from "@/lib/tachesRoutes";

// Personnes de la société (responsables des tâches) : liste et création.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const GET = (req: NextRequest) => personnesTaches(req);
export const POST = (req: NextRequest) => creerPersonne(req);
