import { NextRequest } from "next/server";
import { modifierElement, supprimerElement } from "@/lib/tachesRoutes";

// Un élément de checklist : cocher, renommer, supprimer.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

type Contexte = { params: { element: string } };
export const PATCH = (req: NextRequest, { params }: Contexte) => modifierElement(req, params.element);
export const DELETE = (req: NextRequest, { params }: Contexte) => supprimerElement(req, params.element);
