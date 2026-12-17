import { NextRequest } from "next/server";
import { ficheDocument, modifierDocument, supprimerDocument } from "@/lib/documentsRoutes";

// Un document : fiche (tâches associées), renommage ou déplacement, suppression logique.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

type Contexte = { params: { id: string } };
export const GET = (req: NextRequest, { params }: Contexte) => ficheDocument(req, params.id);
export const PATCH = (req: NextRequest, { params }: Contexte) => modifierDocument(req, params.id);
export const DELETE = (req: NextRequest, { params }: Contexte) => supprimerDocument(req, params.id);
