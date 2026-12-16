import { NextRequest } from "next/server";
import { associerDocument, documentsTache } from "@/lib/documentsRoutes";

// Documents d'une tâche : liste et association d'un document de la bibliothèque.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

type Contexte = { params: { id: string } };
export const GET = (req: NextRequest, { params }: Contexte) => documentsTache(req, params.id);
export const POST = (req: NextRequest, { params }: Contexte) => associerDocument(req, params.id);
