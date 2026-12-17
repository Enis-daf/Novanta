import { NextRequest } from "next/server";
import { retirerDocument } from "@/lib/documentsRoutes";

// Retrait d'une association : le document reste dans la bibliothèque.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const DELETE = (req: NextRequest, { params }: { params: { id: string; document: string } }) => retirerDocument(req, params.id, params.document);
