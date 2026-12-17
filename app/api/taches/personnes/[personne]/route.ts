import { NextRequest } from "next/server";
import { modifierPersonne } from "@/lib/tachesRoutes";

// Une personne : modification ou archivage.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const PATCH = (req: NextRequest, { params }: { params: { personne: string } }) => modifierPersonne(req, params.personne);
