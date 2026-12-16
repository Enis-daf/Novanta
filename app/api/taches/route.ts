import { NextRequest } from "next/server";
import { creerTache, listeTaches } from "@/lib/tachesRoutes";

// Tâches de la société (offre Pilotage) : liste filtrée et création. Contrôle d'accès : lib/espaceClientAcces.ts.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const GET = (req: NextRequest) => listeTaches(req);
export const POST = (req: NextRequest) => creerTache(req);
