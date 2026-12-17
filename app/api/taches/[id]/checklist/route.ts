import { NextRequest } from "next/server";
import { ajouterElement } from "@/lib/tachesRoutes";

// Ajout d'un élément de checklist.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const POST = (req: NextRequest, { params }: { params: { id: string } }) => ajouterElement(req, params.id);
