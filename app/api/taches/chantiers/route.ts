import { NextRequest } from "next/server";
import { chantiersTaches } from "@/lib/tachesRoutes";

// Chantiers Action de la société, pour le filtre et le rattachement des tâches.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const GET = (req: NextRequest) => chantiersTaches(req);
