import { NextRequest } from "next/server";
import { archiverTache } from "@/lib/tachesRoutes";

// Archivage et désarchivage (client ou Novanta).
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const POST = (req: NextRequest, { params }: { params: { id: string } }) => archiverTache(req, params.id);
