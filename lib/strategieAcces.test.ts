import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { capacitesDeLOffre, droitsOrganisation, messageOffreRequise } from "./offres";
import { accesStrategie } from "./strategieAcces";
import { validerBascule, validerModele, versDocument, versModele } from "./strategieApi";
import type { ModeleStrategique } from "./strategieMoteur";

const source = (chemin: string) => readFileSync(join(process.cwd(), chemin), "utf8");

describe("gating Pilotage des scénarios stratégiques", () => {
  test("PILOTAGE → accès ; Prévision et Essentiel → refus", () => {
    assert.equal(capacitesDeLOffre("steering").canViewStrategicScenarios, true);
    assert.equal(capacitesDeLOffre("forecast").canViewStrategicScenarios, false);
    assert.equal(capacitesDeLOffre("essential").canViewStrategicScenarios, false);
    assert.equal(messageOffreRequise("canViewStrategicScenarios"), "Disponible avec l'offre Pilotage");
  });

  test("essai Stripe actif → Pilotage ; override Prévision → refus ; sans offre payante → refus", () => {
    const futur = new Date(Date.now() + 86_400_000).toISOString();
    assert.equal(droitsOrganisation({ plan: "forecast", subscription_status: "trialing", subscription_current_period_end: futur }).capacites.canViewStrategicScenarios, true);
    assert.equal(droitsOrganisation({ plan: "steering", plan_override: "forecast" }).capacites.canViewStrategicScenarios, false);
    assert.equal(droitsOrganisation({ plan: "steering", access_enabled: false }).capacites.canViewStrategicScenarios, false);
  });

  test("appel direct sans authentification → 401, rien n'est lu", async () => {
    const acces = await accesStrategie(new NextRequest("http://localhost/api/strategique"), "test");
    assert.equal(acces.ok, false);
    if (!acces.ok) assert.equal(acces.reponse.status, 401);
  });

  test("le contrôle relit l'offre en base et répond 403 refusOffre sans la capacité", () => {
    const acces = source("lib/strategieAcces.ts");
    assert.match(acces, /await chargerDroitsOrganisation\(auth\.supabase, company\.id\)/);
    assert.ok(acces.includes('if (!capacites.canViewStrategicScenarios) {'));
    assert.ok(acces.includes('NextResponse.json(refusOffre("canViewStrategicScenarios"), { status: 403 })'));
  });

  test("chaque méthode de chaque route passe par le contrôle avant toute lecture ou écriture", () => {
    for (const route of ["app/api/strategique/route.ts", "app/api/strategique/[id]/route.ts", "app/api/strategique/transfert/route.ts"]) {
      const contenu = source(route);
      const methodes = [...contenu.matchAll(/export async function (GET|PUT|PATCH|DELETE|POST)\(/g)];
      assert.ok(methodes.length > 0, route);
      for (const [, methode] of methodes) {
        const corps = contenu.slice(contenu.indexOf(`export async function ${methode}(`));
        const controle = corps.indexOf("await accesStrategie(");
        const refus = corps.indexOf("if (!acces.ok) return acces.reponse;");
        assert.ok(controle > 0 && refus > controle, `${route} ${methode}`);
        assert.ok(refus < corps.indexOf("acces.supabase"), `${route} ${methode} : accès base avant contrôle`);
      }
    }
  });

  test("l'onglet Stratégique n'est monté que si l'offre l'inclut, sinon le verrou de l'offre", () => {
    const page = source("app/page.tsx");
    assert.ok(page.includes("droitsStrategie?.autorise ? ("));
    assert.ok(page.includes('capacite="canViewStrategicScenarios"'));
  });

  test("le cockpit ne demande les scénarios que si l'offre les inclut", () => {
    const page = source("app/page.tsx");
    assert.match(page, /if \(!droitsStrategie\?\.autorise \|\| !session\?\.access_token\) \{\s+setModelesStrategiques\(\[\]\);/);
  });
});

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function scenario(extra: Partial<ModeleStrategique> = {}): ModeleStrategique {
  return {
    id: ID(1),
    type: "scenario",
    nom: "Ouverture Espagne",
    actif: true,
    statut: "planifie",
    position: 0,
    lignes: [
      { id: ID(2), direction: "entree", libelle: "CA Espagne", mode: "annuel", nature: "ca", dateDebut: "2027-01-10", dateFin: null, modeMontants: "saisie", montantsAnnuels: { "2027": 300000, "2028": 800000 }, croissance: null, ponderations: null, repartitionRef: null, montant: null, sources: null, taux: null, decalage: "meme_periode", repartition: null, montantInitial: null, etage: null, cible: null },
      { id: ID(3), direction: "sortie", libelle: "Coûts directs", mode: "calcule", nature: null, dateDebut: null, dateFin: null, modeMontants: "saisie", montantsAnnuels: null, croissance: null, ponderations: null, repartitionRef: null, montant: null, sources: { type: "lignes", ids: [ID(2)], perimetre: "modele", inclureScenarios: false }, taux: 35, decalage: "meme_periode", repartition: null, montantInitial: null, etage: null, cible: null },
    ],
    emprunts: [{ id: ID(4), libelle: "Emprunt implantation", montant: 300000, dateVersement: "2027-03-10", tauxAnnuel: 4, dureeMois: 60, differeMois: 6 }],
    bfr: { sources: { type: "lignes", ids: [ID(2)], perimetre: "modele", inclureScenarios: false }, taux: 12, initial: 0 },
    ...extra,
  };
}

describe("validation des hypothèses", () => {
  test("un scénario complet est accepté", () => {
    assert.equal(validerModele(scenario()).ok, true);
  });

  test("refus : dépendance circulaire (A sur B, B sur A)", () => {
    const m = scenario();
    m.lignes[1] = { ...m.lignes[1], sources: { type: "lignes", ids: [ID(5)], perimetre: "modele", inclureScenarios: false } };
    m.lignes.push({ ...m.lignes[1], id: ID(5), libelle: "Commissions", sources: { type: "lignes", ids: [ID(3)], perimetre: "modele", inclureScenarios: false } });
    const r = validerModele(m);
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.erreur, /Dépendance circulaire/);
  });

  test("ligne calculée sur une ligne calculée : acceptée (graphe sans cycle)", () => {
    const m = scenario();
    m.lignes.push({ ...m.lignes[1], id: ID(5), libelle: "Commissions", sources: { type: "lignes", ids: [ID(3)], perimetre: "modele", inclureScenarios: false } });
    assert.equal(validerModele(m).ok, true);
  });

  test("refus : saisonnalité qui ne totalise pas 100 %", () => {
    const m = scenario();
    m.lignes[0] = { ...m.lignes[0], ponderations: Array(12).fill(5) };
    const r = validerModele(m);
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.erreur, /100 %/);
  });

  test("refus : date de début au-delà du 28 (occurrences mensuelles sans débordement)", () => {
    const m = scenario();
    m.lignes[0] = { ...m.lignes[0], dateDebut: "2027-01-31" };
    assert.equal(validerModele(m).ok, false);
  });

  test("refus : BFR sur une ligne introuvable, différé ≥ durée, Activité actuelle inactive", () => {
    assert.equal(validerModele(scenario({ bfr: { sources: { type: "lignes", ids: [ID(9)], perimetre: "modele", inclureScenarios: false }, taux: 10, initial: 0 } })).ok, false);
    assert.equal(validerModele(scenario({ emprunts: [{ ...scenario().emprunts[0], differeMois: 60 }] })).ok, false);
    assert.equal(validerModele(scenario({ type: "activite", actif: false })).ok, false);
  });

  test("aller-retour base → moteur sans perte", () => {
    const doc = versDocument(scenario()) as Record<string, unknown>;
    const lignes = (doc.lines as Record<string, unknown>[]).map((l) => ({ ...l, model_id: ID(1) }));
    const emprunts = (doc.loans as Record<string, unknown>[]).map((e) => ({ ...e, model_id: ID(1) }));
    // La lecture explicite les champs de reprise depuis Futur (sans source, aucun retrait).
    const attendu = { ...scenario(), originesRetirees: [] };
    attendu.lignes = attendu.lignes.map((l) => ({ ...l, origine: null }));
    assert.deepEqual(versModele({ ...doc, kind: "project", active: true, status: "planned" }, lignes, emprunts), attendu);
  });

  test("bascule : état actif seulement", () => {
    assert.deepEqual(validerBascule({ actif: false }), { ok: true, valeur: { actif: false } });
    // Plus de statut à basculer : seul l'état actif / inactif.
    assert.equal(validerBascule({ statut: "en_execution" }).ok, false);
    assert.equal(validerBascule({}).ok, false);
    assert.equal(validerBascule({ actif: "oui" }).ok, false);
  });
});
