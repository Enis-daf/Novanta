import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Capacite } from "./offres";

// Garde-fou : chaque route serveur liée à une fonctionnalité soumise à l'offre revérifie la
// capacité elle-même (un appel direct à l'API ne doit pas contourner le verrou de l'écran), et
// répond 403 avec le corps commun refusOffre().
const ROUTES_PROTEGEES: { route: string; capacite: Capacite }[] = [
  { route: "app/api/passe/sync/route.ts", capacite: "canViewReporting" },
  { route: "app/api/passe/bfr/route.ts", capacite: "canViewWorkingCapital" },
  { route: "app/api/futur/fiabilite/route.ts", capacite: "canViewForecast" },
  { route: "app/api/pennylane/invoices/route.ts", capacite: "canViewForecast" },
  { route: "app/api/pennylane/invoices/settlement/route.ts", capacite: "canViewForecast" },
  { route: "app/api/pennylane/invoices/categories/route.ts", capacite: "canViewForecast" },
  { route: "app/api/pennylane/transactions/route.ts", capacite: "canViewForecast" },
];

describe("routes serveur soumises à l'offre", () => {
  for (const { route, capacite } of ROUTES_PROTEGEES) {
    test(`${route} exige ${capacite}`, () => {
      const source = readFileSync(join(process.cwd(), route), "utf8");
      assert.match(source, /await chargerDroitsOrganisation\(/);
      assert.ok(source.includes(`.capacites.${capacite})`), `capacité ${capacite} non vérifiée`);
      assert.ok(
        source.includes(`NextResponse.json(refusOffre("${capacite}"), { status: 403 })`),
        "réponse 403 refusOffre absente"
      );
    });
  }
});

describe("écrans du module Passé soumis à l'offre", () => {
  const passe = readFileSync(join(process.cwd(), "components/PasseTransactions.tsx"), "utf8");

  test("la synchronisation ne date les règlements (BFR) que si l'offre inclut le BFR", () => {
    assert.ok(passe.includes("await synchroniserFacturesBfr(accessToken, setSyncMessage, fetch, crypto.randomUUID(), droits.capacites.canViewWorkingCapital)"));
  });

  test("route BFR : la liste des factures suit le module Passé, la datation des règlements exige le BFR", () => {
    const bfr = readFileSync(join(process.cwd(), "app/api/passe/bfr/route.ts"), "utf8");
    assert.ok(bfr.includes("moduleActifPourOrganisation(supabase, company.id, \"past\")"));
    assert.ok(bfr.includes('if (etape === "reglements" && !(await chargerDroitsOrganisation(supabase, company.id)).capacites.canViewWorkingCapital)'));
  });

  test("chiffre d'affaires de Général : module Passé exigé, factures prévisionnelles lues seulement avec Futur", () => {
    const ca = readFileSync(join(process.cwd(), "app/api/passe/chiffre-affaires/route.ts"), "utf8");
    assert.match(ca, /await chargerDroitsOrganisation\(/);
    assert.ok(ca.includes("if (!capacites.canViewReporting) return NextResponse.json("));
    assert.ok(ca.includes("avecFutur = capacites.canViewForecast;"));
    // forecast_customer_invoices n'est lue que dans la branche avecFutur.
    const lecture = ca.indexOf("await chargerPrevisionnelles(");
    assert.ok(lecture > ca.indexOf("if (avecFutur) {"));
    assert.equal(ca.split("await chargerPrevisionnelles(").length, 2);
    // Aucune synchronisation Pennylane à l'ouverture de Général.
    assert.ok(!/pennylane(Client|Repository)|obtenirTokenPennylane/.test(ca));
  });

  test("l'export PDF ne charge et n'ajoute le BFR et les écarts que si l'offre les inclut", () => {
    assert.ok(passe.includes("const bfrInclus = droits.capacites.canViewWorkingCapital;"));
    assert.ok(passe.includes("const ecartsInclus = droits.capacites.canViewVarianceAnalysis;"));
    assert.ok(passe.includes("bfrInclus ? chargerFacturesBfr(supabase!, organizationId) : null"));
    assert.match(passe, /if \(ecartsInclus\) \{\s+pages\.push\(\s+pageEcartsPdf/);
  });

  test("les délais suivent canViewDSO et canViewDPO", () => {
    assert.ok(passe.includes("delaisVisibles={{ clients: droits.capacites.canViewDSO, fournisseurs: droits.capacites.canViewDPO }}"));
    assert.ok(passe.includes("clients: droits.capacites.canViewDSO,\n            fournisseurs: droits.capacites.canViewDPO,"));
  });
});

describe("absence d'abonnement payant : jamais de blocage du produit", () => {
  test("le cockpit et le module Passé ne renvoient pas vers la page Abonnement", () => {
    for (const page of ["app/page.tsx", "app/passe/page.tsx"]) {
      const source = readFileSync(join(process.cwd(), page), "utf8");
      assert.ok(!source.includes('router.replace("/account/billing")'), page);
      assert.ok(!source.includes("company.accessEnabled"), page);
    }
  });

  test("les routes s'en remettent à l'offre, pas à access_enabled", () => {
    for (const route of ["app/api/passe/sync/route.ts", "app/api/passe/bfr/route.ts", "app/api/futur/fiabilite/route.ts"]) {
      const source = readFileSync(join(process.cwd(), route), "utf8");
      assert.ok(!source.includes("accessEnabled"), route);
    }
  });
});
