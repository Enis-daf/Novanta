import { NextRequest } from "next/server";
import { renommerDossier, supprimerDossier } from "@/lib/documentsRoutes";

// Un dossier : renommage, suppression (vide seulement).
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

type Contexte = { params: { id: string } };
export const PATCH = (req: NextRequest, { params }: Contexte) => renommerDossier(req, params.id);
export const DELETE = (req: NextRequest, { params }: Contexte) => supprimerDossier(req, params.id);
