import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { CAPACITES, Capacites, capacitesDeLOffre, droitsOrganisation, Offre } from "./offres";
import {
  DependancesEspaceClient,
  estProduction,
  Fonctionnalite,
  Operation,
  SOCIETE_DEMO,
  verdictAcces,
  verifierAccesEspaceClient,
} from "./espaceClientAcces";
import { VARIABLE_OPERATEUR } from "./operateurNovanta";

const OPERATEUR = "0b8c2f4e-1a2b-4c3d-8e9f-001122334455";
const CLIENT_A = "aaaaaaaa-1111-4222-8333-444444444444";
const SOCIETE_A = "a0000000-0000-4000-8000-00000000000a";
const SOCIETE_B = "b0000000-0000-4000-8000-00000000000b";
const SOCIETE_OPERATEUR = "c0000000-0000-4000-8000-00000000000c";
const PROD = { VERCEL_ENV: "production", NOVANTA_OPERATEUR_USER_ID: OPERATEUR } as unknown as NodeJS.ProcessEnv;
const PREVIEW = { VERCEL_ENV: "preview", NOVANTA_OPERATEUR_USER_ID: OPERATEUR } as unknown as NodeJS.ProcessEnv;

const clientSession = { marque: "session" } as unknown as SupabaseClient;
const admin = { marque: "admin" } as unknown as SupabaseClient;

function deps(options: {
  env?: NodeJS.ProcessEnv;
  userId?: string | null;
  offres?: Record<string, Offre | "aucune">;
  admin?: SupabaseClient | null;
  lectures?: { client: SupabaseClient; societe: string }[];
}): DependancesEspaceClient {
  const offres = options.offres ?? {};
  const societes: Record<string, string> = { [CLIENT_A]: SOCIETE_A, [OPERATEUR]: SOCIETE_OPERATEUR };
  return {
    env: options.env ?? PROD,
    authentifier: async () => (options.userId === null ? null : { supabase: clientSession, user: { id: options.userId ?? CLIENT_A } as User }),
    admin: options.admin === undefined ? admin : options.admin,
    societeDuClient: async (_s, user) => societes[user.id] ?? null,
    societeExiste: async (_a, id) => id in offres || id === SOCIETE_DEMO,
    capacites: async (client, societe) => {
      options.lectures?.push({ client, societe });
      const offre = offres[societe] ?? "steering";
      return offre === "aucune" ? droitsOrganisation({ plan: "steering", access_enabled: false }).capacites : capacitesDeLOffre(offre);
    },
  };
}

const requete = () => new NextRequest("http://localhost/api/taches");

async function acces(
  d: DependancesEspaceClient,
  fonctionnalite: Fonctionnalite = "taches",
  operation: Operation = "ecriture",
  societeDemandee: string | null = null
) {
  return verifierAccesEspaceClient(requete(), { fonctionnalite, operation, societeDemandee }, d, "test");
}

const statut = (r: Awaited<ReturnType<typeof acces>>) => (r.ok ? 200 : r.reponse.status);

describe("règle pure", () => {
  const pilotage = capacitesDeLOffre("steering");
  const prevision = capacitesDeLOffre("forecast");

  test("Pilotage : tâches et documents, lecture et écriture, client et opérateur", () => {
    for (const acteur of ["client", "novanta"] as const)
      for (const fonctionnalite of ["taches", "documents"] as const)
        for (const operation of ["lecture", "ecriture"] as const)
          assert.deepEqual(verdictAcces({ acteur, societeId: SOCIETE_A, production: true, capacites: pilotage, fonctionnalite, operation }), { ok: true });
  });

  test("hors Pilotage : client refusé partout (403, offre requise)", () => {
    for (const fonctionnalite of ["taches", "documents"] as const)
      for (const operation of ["lecture", "ecriture"] as const) {
        const v = verdictAcces({ acteur: "client", societeId: SOCIETE_A, production: true, capacites: prevision, fonctionnalite, operation });
        assert.equal(v.ok, false);
        assert.equal(!v.ok && v.statut, 403);
      }
  });

  test("hors Pilotage : l'opérateur garde la seule lecture des documents", () => {
    const v = (fonctionnalite: Fonctionnalite, operation: Operation) =>
      verdictAcces({ acteur: "novanta", societeId: SOCIETE_A, production: true, capacites: prevision, fonctionnalite, operation }).ok;
    assert.equal(v("documents", "lecture"), true);
    assert.equal(v("documents", "ecriture"), false);
    assert.equal(v("taches", "lecture"), false);
    assert.equal(v("taches", "ecriture"), false);
  });

  test("hors Production : seule la société démo, quel que soit l'acteur ou l'offre", () => {
    for (const acteur of ["client", "novanta"] as const) {
      assert.deepEqual(verdictAcces({ acteur, societeId: SOCIETE_A, production: false, capacites: pilotage, fonctionnalite: "documents", operation: "lecture" }), { ok: false, statut: 404 });
      assert.deepEqual(verdictAcces({ acteur, societeId: SOCIETE_DEMO, production: false, capacites: pilotage, fonctionnalite: "taches", operation: "ecriture" }), { ok: true });
    }
  });

  test("Production : VERCEL_ENV exactement « production », rien d'autre", () => {
    assert.equal(estProduction({ VERCEL_ENV: "production" } as unknown as NodeJS.ProcessEnv), true);
    for (const v of [undefined, "", "preview", "development", "Production", " production"])
      assert.equal(estProduction({ VERCEL_ENV: v } as unknown as NodeJS.ProcessEnv), false, String(v));
  });

  test("identifiant démo : celui du Compte démo (scripts/demo)", () => {
    assert.equal(SOCIETE_DEMO, "9d5170e6-019f-41ae-9782-c86085cb59cd");
    assert.ok(readFileSync(join(__dirname, "../scripts/demo/seedPilotage.ts"), "utf8").includes(`"${SOCIETE_DEMO}"`));
  });
});

describe("chaîne complète", () => {
  test("sans session : 401", async () => {
    assert.equal(statut(await acces(deps({ userId: null }))), 401);
  });

  test("client service_role absent : refus (503), jamais d'accès", async () => {
    assert.equal(statut(await acces(deps({ admin: null }))), 503);
  });

  test("client en Pilotage : sa société, offre lue avec SA session", async () => {
    const lectures: { client: SupabaseClient; societe: string }[] = [];
    const r = await acces(deps({ lectures }));
    assert.equal(r.ok, true);
    assert.equal(r.ok && r.societeId, SOCIETE_A);
    assert.deepEqual(r.ok && r.acteur, { type: "client", userId: CLIENT_A });
    assert.deepEqual(lectures, [{ client: clientSession, societe: SOCIETE_A }]);
  });

  test("client qui demande une autre société : ignorée, reste sur la sienne", async () => {
    const r = await acces(deps({ offres: { [SOCIETE_B]: "steering" } }), "documents", "lecture", SOCIETE_B);
    assert.equal(r.ok && r.societeId, SOCIETE_A);
  });

  test("client hors Pilotage : 403 avec l'offre requise", async () => {
    for (const offre of ["essential", "forecast", "aucune"] as const) {
      const r = await acces(deps({ offres: { [SOCIETE_A]: offre } }));
      assert.equal(statut(r), 403, offre);
      const corps = !r.ok && (await r.reponse.json());
      assert.equal(corps.code, "offre_requise");
      assert.equal(corps.offreRequise, "steering");
    }
  });

  test("opérateur : société demandée, offre lue en service_role", async () => {
    const lectures: { client: SupabaseClient; societe: string }[] = [];
    const r = await acces(deps({ userId: OPERATEUR, offres: { [SOCIETE_B]: "steering" }, lectures }), "taches", "ecriture", SOCIETE_B);
    assert.equal(r.ok && r.societeId, SOCIETE_B);
    assert.deepEqual(r.ok && r.acteur, { type: "novanta", userId: OPERATEUR });
    assert.deepEqual(lectures, [{ client: admin, societe: SOCIETE_B }]);
  });

  test("opérateur : société inexistante ou identifiant mal formé ⇒ 404", async () => {
    for (const demandee of ["d0000000-0000-4000-8000-00000000000d", "pas-un-uuid", "' or 1=1 --", SOCIETE_B.toUpperCase()]) {
      assert.equal(statut(await acces(deps({ userId: OPERATEUR, offres: { [SOCIETE_B]: "steering" } }), "documents", "lecture", demandee)), 404, demandee);
    }
  });

  test("opérateur, société sortie de Pilotage : lecture des documents seulement", async () => {
    const d = deps({ userId: OPERATEUR, offres: { [SOCIETE_B]: "aucune" } });
    assert.equal(statut(await acces(d, "documents", "lecture", SOCIETE_B)), 200);
    assert.equal(statut(await acces(d, "documents", "ecriture", SOCIETE_B)), 403);
    assert.equal(statut(await acces(d, "taches", "lecture", SOCIETE_B)), 403);
    assert.equal(statut(await acces(d, "taches", "ecriture", SOCIETE_B)), 403);
  });

  test("variable opérateur absente, vide, mal formée ou d'un autre compte : traité en client", async () => {
    for (const valeur of [undefined, "", "  ", "enis@example.com", "0b8c2f4e1a2b4c3d8e9f001122334455", CLIENT_A]) {
      const env = { VERCEL_ENV: "production", NOVANTA_OPERATEUR_USER_ID: valeur } as unknown as NodeJS.ProcessEnv;
      const r = await acces(deps({ env, userId: OPERATEUR, offres: { [SOCIETE_B]: "steering" } }), "documents", "lecture", SOCIETE_B);
      // Pas opérateur : la société demandée est ignorée, il reste sur la sienne.
      assert.equal(r.ok && r.societeId, SOCIETE_OPERATEUR, String(valeur));
      assert.equal(r.ok && r.acteur.type, "client", String(valeur));
    }
  });

  test("Preview : aucune société réelle, ni pour le client ni pour l'opérateur ; le Compte démo reste ouvert", async () => {
    assert.equal(statut(await acces(deps({ env: PREVIEW }))), 404);
    assert.equal(statut(await acces(deps({ env: PREVIEW, userId: OPERATEUR, offres: { [SOCIETE_B]: "steering" } }), "documents", "lecture", SOCIETE_B)), 404);
    assert.equal(statut(await acces(deps({ env: PREVIEW, userId: OPERATEUR }), "documents", "lecture")), 404);
    assert.equal(statut(await acces(deps({ env: PREVIEW, userId: OPERATEUR }), "taches", "ecriture", SOCIETE_DEMO)), 200);
  });

  test("poste local (VERCEL_ENV absent) : même règle qu'une Preview", async () => {
    const local = { NOVANTA_OPERATEUR_USER_ID: OPERATEUR } as unknown as NodeJS.ProcessEnv;
    assert.equal(statut(await acces(deps({ env: local }))), 404);
    assert.equal(statut(await acces(deps({ env: local, userId: OPERATEUR }), "taches", "lecture", SOCIETE_DEMO)), 200);
  });

  test("erreur de lecture : 500, jamais d'accès", async () => {
    const d = deps({});
    d.capacites = async () => {
      throw Object.assign(new Error("boom"), { code: "XX000" });
    };
    assert.equal(statut(await acces(d)), 500);
  });
});

describe("matrice des offres : non-régression", () => {
  test("les 9 capacités existantes gardent exactement leurs offres", () => {
    const attendu: Record<string, Offre[]> = {
      canViewReporting: ["essential", "forecast", "steering"],
      canViewForecast: ["forecast", "steering"],
      canViewVarianceAnalysis: ["forecast", "steering"],
      canViewWorkingCapital: ["forecast", "steering"],
      canViewDSO: ["steering"],
      canViewDPO: ["steering"],
      canViewActions: ["steering"],
      canViewProbabilisticForecast: ["steering"],
      canViewStrategicScenarios: ["steering"],
    };
    for (const [capacite, offres] of Object.entries(attendu)) {
      const ouvertes = (["essential", "forecast", "steering"] as const).filter((o) => capacitesDeLOffre(o)[capacite as keyof Capacites]);
      assert.deepEqual(ouvertes, offres, capacite);
    }
  });

  test("Tâches et Documents : Pilotage seulement, essai et override compris, rien sans offre payante", () => {
    for (const c of ["canViewTasks", "canViewDocuments"] as const) {
      assert.ok((CAPACITES as readonly string[]).includes(c));
      assert.deepEqual((["essential", "forecast", "steering"] as const).filter((o) => capacitesDeLOffre(o)[c]), ["steering"]);
      const futur = "2099-01-01T00:00:00Z";
      assert.equal(droitsOrganisation({ plan: "essential", subscription_status: "trialing", subscription_current_period_end: futur }).capacites[c], true);
      assert.equal(droitsOrganisation({ plan: "essential", plan_override: "steering", plan_override_until: futur }).capacites[c], true);
      assert.equal(droitsOrganisation({ plan: "steering", plan_override: "steering", plan_override_until: "2000-01-01T00:00:00Z", access_enabled: false }).capacites[c], false);
      assert.equal(droitsOrganisation({ plan: "steering", access_enabled: false }).capacites[c], false);
      assert.equal(droitsOrganisation({ plan: "steering", plan_override: "forecast" }).capacites[c], false);
    }
  });
});

describe("garde-fous de code", () => {
  const source = readFileSync(join(__dirname, "espaceClientAcces.ts"), "utf8");
  test("la société d'un client vient de sa session, jamais de la demande", () => {
    assert.ok(source.includes("if (operateur && demandee !== null)"));
    assert.ok(source.includes("societeId = await deps.societeDuClient(auth.supabase, auth.user)"));
  });
  test("aucune variable NEXT_PUBLIC_ pour l'opérateur", () => {
    assert.equal(VARIABLE_OPERATEUR, "NOVANTA_OPERATEUR_USER_ID");
    assert.ok(!VARIABLE_OPERATEUR.startsWith("NEXT_PUBLIC_"));
  });
});
