import { NextRequest } from "next/server";
import { ajouterCommentaire } from "@/lib/tachesRoutes";

// Ajout d'un commentaire.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const POST = (req: NextRequest, { params }: { params: { id: string } }) => ajouterCommentaire(req, params.id);
