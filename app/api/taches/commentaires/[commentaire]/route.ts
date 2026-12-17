import { NextRequest } from "next/server";
import { modifierCommentaire, supprimerCommentaire } from "@/lib/tachesRoutes";

// Un commentaire : modification et suppression (masquage), par son auteur seulement.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

type Contexte = { params: { commentaire: string } };
export const PATCH = (req: NextRequest, { params }: Contexte) => modifierCommentaire(req, params.commentaire);
export const DELETE = (req: NextRequest, { params }: Contexte) => supprimerCommentaire(req, params.commentaire);
