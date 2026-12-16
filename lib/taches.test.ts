import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Capacites } from "./offres";
import type { AccesEspaceClient, Acteur } from "./espaceClientAcces";
import {
  estDate,
  lireFiltres,
  reponseErreurSql,
  validerArchivage,
  validerCommentaire,
  validerDeplacement,
  validerElement,
  validerLibelle,
  validerTache,
  validerPersonne,
  validerDependance,
  initialesProposees,
  nomComplet,
} from "./taches";
import * as routes from "./tachesRoutes";

const SA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UA = "11111111-1111-4111-8111-111111111111";
const UN = "99999999-9999-4999-8999-999999999999";
const T1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CLIENT: Acteur = { type: "client", userId: UA };
const NOVANTA: Acteur = { type: "novanta", userId: UN };

// ---------------------------------------------------------------------------------------------
// Faux client service_role : enregistre chaque requête et chaque appel de fonction.
// ---------------------------------------------------------------------------------------------
type Resultat = { data: unknown; error: { code?: string; message?: string } | null };
function fauxAdmin(options: { rpc?: (fn: string, args: Record<string, unknown>) => Resultat; tables?: Record<string, Resultat> } = {}) {
  const appels = { rpc: [] as [string, Record<string, unknown>][], requetes: [] as { table: string; ops: [string, unknown[]][] }[] };
  const admin = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      appels.rpc.push([fn, args]);
      return options.rpc?.(fn, args) ?? { data: null, error: null };
    },
    from: (table: string) => {
      const requete = { table, ops: [] as [string, unknown[]][] };
      appels.requetes.push(requete);
      const resultat = (): Resultat => options.tables?.[table] ?? { data: [], error: null };
      const constructeur: unknown = new Proxy(
        {},
        {
          get(_, prop) {
            if (prop === "then") return (ok: (r: Resultat) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(resultat()).then(ok, ko);
            if (prop === "maybeSingle")
              return () => {
                requete.ops.push(["maybeSingle", []]);
                const r = resultat();
                return Promise.resolve({ data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error });
              };
            return (...args: unknown[]) => {
              requete.ops.push([String(prop), args]);
              return constructeur;
            };
          },
        }
      );
      return constructeur;
    },
  };
  return { admin: admin as unknown as SupabaseClient, appels };
}

type Demande = { fonctionnalite: string; operation: string; societeDemandee?: string | null };
function controle(admin: SupabaseClient, acteur: Acteur = CLIENT, societeId = SA) {
  const demandes: Demande[] = [];
  const f = async (_req: NextRequest, demande: Demande): Promise<AccesEspaceClient> => {
    demandes.push(demande);
    return { ok: true, acteur, societeId, admin, capacites: {} as Capacites };
  };
  return { f, demandes };
}
const refusant = (statut: number) => async (): Promise<AccesEspaceClient> => ({ ok: false, reponse: NextResponse.json({ error: "refus" }, { status: statut }) });

const req = (chemin: string, methode = "GET", corps?: unknown) =>
  new NextRequest(`http://localhost${chemin}`, {
    method: methode,
    body: corps === undefined ? undefined : typeof corps === "string" ? corps : JSON.stringify(corps),
    headers: { "content-type": "application/json" },
  });

const ligneTache = (surcharge: Record<string, unknown> = {}) => ({
  id: T1,
  title: "Budget 2027",
  description: "",
  status: "todo",
  priority: "normal",
  assignee_person_id: null,
  start_date: null,
  due_date: null,
  initiative_id: null,
  position: 0,
  completed_at: null,
  archived_at: null,
  created_by_kind: "client",
  created_at: "2026-12-16T10:00:00Z",
  updated_at: "2026-12-16T10:00:00Z",
  initiative: null,
  ...surcharge,
});

// ---------------------------------------------------------------------------------------------
describe("validation des requêtes", () => {
  test("création : titre obligatoire et nettoyé, champs traduits vers les colonnes SQL", () => {
    const v = validerTache(
      { titre: "  Budget  ", description: "x", statut: "to_review", priorite: "high", responsable: T1, debut: "2026-12-01", echeance: "2026-12-31", chantier: T1 },
      "creation"
    );
    assert.deepEqual(v, {
      ok: true,
      valeur: { title: "Budget", description: "x", status: "to_review", priority: "high", assignee_person_id: T1, start_date: "2026-12-01", due_date: "2026-12-31", initiative_id: T1 },
    });
    assert.equal(validerTache({}, "creation").ok, false);
    assert.equal(validerTache({ titre: "   " }, "creation").ok, false);
    assert.equal(validerTache({ titre: "x".repeat(201) }, "creation").ok, false);
    assert.equal(validerTache({ titre: "x", description: "d".repeat(10001) }, "creation").ok, false);
  });

  test("la société, l'auteur ou tout champ inconnu dans le corps sont refusés (400), jamais utilisés", () => {
    for (const cle of ["societe", "organization_id", "created_by_kind", "created_by_user", "acteur", "id", "position", "title"]) {
      const v = validerTache({ titre: "x", [cle]: SB }, "creation");
      assert.equal(v.ok, false, cle);
    }
    assert.equal(validerTache([], "creation").ok, false);
    assert.equal(validerTache(null, "modification").ok, false);
  });

  test("valeurs : statut, priorité, responsable, dates, chantier", () => {
    assert.equal(validerTache({ statut: "archived" }, "modification").ok, false);
    assert.equal(validerTache({ priorite: "urgent" }, "modification").ok, false);
    assert.equal(validerTache({ responsable: "comptable" }, "modification").ok, false);
    assert.equal(validerTache({ attribution: "client" }, "modification").ok, false, "ancienne attribution client / novanta refusée");
    assert.equal(validerTache({ echeance: "31/12/2026" }, "modification").ok, false);
    assert.equal(validerTache({ echeance: "2026-02-30" }, "modification").ok, false);
    assert.equal(validerTache({ chantier: "abc" }, "modification").ok, false);
    assert.equal(validerTache({ chantier: T1.toUpperCase() }, "modification").ok, false);
    assert.equal(validerTache({ debut: "2027-01-02", echeance: "2027-01-01" }, "modification").ok, false);
    assert.deepEqual(validerTache({ responsable: null, chantier: null, debut: null, echeance: null }, "modification"), {
      ok: true,
      valeur: { assignee_person_id: null, initiative_id: null, start_date: null, due_date: null },
    });
    assert.equal(validerTache({}, "modification").ok, false, "modification vide refusée");
    assert.ok(estDate("2028-02-29") && !estDate("2027-02-29"));
  });

  test("déplacement, archivage, checklist, commentaire", () => {
    assert.deepEqual(validerDeplacement({ statut: "done", rang: 0 }), { ok: true, valeur: { statut: "done", rang: 0 } });
    for (const c of [{ statut: "x", rang: 0 }, { statut: "done", rang: -1 }, { statut: "done", rang: 1.5 }, { statut: "done", rang: 10001 }, { statut: "done", rang: 0, societe: SB }, { statut: "done" }])
      assert.equal(validerDeplacement(c).ok, false, JSON.stringify(c));
    assert.deepEqual(validerArchivage({ archiver: false }), { ok: true, valeur: false });
    assert.equal(validerArchivage({ archiver: "oui" }).ok, false);
    assert.deepEqual(validerLibelle({ libelle: "  Devis " }), { ok: true, valeur: "Devis" });
    assert.equal(validerLibelle({ libelle: "x".repeat(301) }).ok, false);
    assert.deepEqual(validerElement({ fait: true }), { ok: true, valeur: { libelle: null, fait: true } });
    assert.deepEqual(validerElement({ libelle: "A", fait: false }), { ok: true, valeur: { libelle: "A", fait: false } });
    assert.equal(validerElement({}).ok, false);
    assert.equal(validerElement({ fait: "oui" }).ok, false);
    assert.deepEqual(validerCommentaire({ texte: " Vu " }), { ok: true, valeur: "Vu" });
    assert.equal(validerCommentaire({ texte: "  " }).ok, false);
    assert.equal(validerCommentaire({ texte: "x".repeat(5001) }).ok, false);
  });

  test("filtres de la liste", () => {
    const f = lireFiltres(new URLSearchParams("statut=todo,done&priorite=high&responsable=aucun&chantier=aucun&echeance_du=2026-12-01&echeance_au=2026-12-31&archivees=1&societe=x"));
    assert.deepEqual(f, {
      ok: true,
      valeur: { statuts: ["todo", "done"], priorites: ["high"], responsable: "aucun", chantier: "aucun", echeanceDu: "2026-12-01", echeanceAu: "2026-12-31", sansEcheance: false, archivees: true },
    });
    for (const q of ["statut=x", "priorite=urgent", "responsable=moi", "chantier=abc", "echeance_du=demain"]) assert.equal(lireFiltres(new URLSearchParams(q)).ok, false, q);
  });

  test("erreurs SQL → HTTP, sans fuite de détail technique", () => {
    assert.deepEqual(reponseErreurSql({ code: "P0002", message: "Tâche introuvable." }), { statut: 404, message: "Tâche introuvable." });
    assert.equal(reponseErreurSql({ code: "22023", message: "Champ inconnu : x." }).statut, 400);
    assert.equal(reponseErreurSql({ code: "55000", message: "Tâche archivée" }).statut, 409);
    assert.equal(reponseErreurSql({ code: "42501", message: "Seul l'auteur…" }).statut, 403);
    assert.deepEqual(reponseErreurSql({ code: "42501", message: "permission denied for function taches_creer" }), { statut: 500, message: "L'opération n'a pas pu être enregistrée." });
    assert.deepEqual(reponseErreurSql({ code: "23514", message: 'new row violates check constraint "tasks_title_check"' }), { statut: 400, message: "Valeur invalide." });
    assert.equal(reponseErreurSql({ code: "XX000", message: "détail interne" }).message.includes("interne"), false);
  });
});

// ---------------------------------------------------------------------------------------------
describe("routes /api/taches", () => {
  test("le refus du contrôle d'accès est renvoyé tel quel, sans lecture ni écriture", async () => {
    const { admin, appels } = fauxAdmin();
    void admin;
    for (const statut of [401, 403, 404, 503]) {
      assert.equal((await routes.listeTaches(req("/api/taches"), refusant(statut))).status, statut);
      assert.equal((await routes.creerTache(req("/api/taches", "POST", { titre: "x" }), refusant(statut))).status, statut);
      assert.equal((await routes.ficheTache(req(`/api/taches/${T1}`), T1, refusant(statut))).status, statut);
    }
    assert.equal(appels.rpc.length + appels.requetes.length, 0);
  });

  test("lecture pour GET, écriture sinon ; ?societe= transmis au contrôle (seul l'opérateur l'utilise)", async () => {
    const { admin } = fauxAdmin({ rpc: () => ({ data: T1, error: null }) });
    const c = controle(admin);
    await routes.listeTaches(req(`/api/taches?societe=${SB}`), c.f);
    await routes.chantiersTaches(req("/api/taches/chantiers"), c.f);
    await routes.ficheTache(req(`/api/taches/${T1}`), T1, c.f);
    await routes.creerTache(req(`/api/taches?societe=${SB}`, "POST", { titre: "x" }), c.f);
    await routes.modifierTache(req(`/api/taches/${T1}`, "PATCH", { titre: "y" }), T1, c.f);
    await routes.deplacerTache(req(`/api/taches/${T1}/deplacer`, "POST", { statut: "done", rang: 0 }), T1, c.f);
    await routes.archiverTache(req(`/api/taches/${T1}/archiver`, "POST", { archiver: true }), T1, c.f);
    await routes.ajouterElement(req(`/api/taches/${T1}/checklist`, "POST", { libelle: "a" }), T1, c.f);
    await routes.modifierElement(req(`/api/taches/checklist/${T1}`, "PATCH", { fait: true }), T1, c.f);
    await routes.supprimerElement(req(`/api/taches/checklist/${T1}`, "DELETE"), T1, c.f);
    await routes.ajouterCommentaire(req(`/api/taches/${T1}/commentaires`, "POST", { texte: "a" }), T1, c.f);
    await routes.modifierCommentaire(req(`/api/taches/commentaires/${T1}`, "PATCH", { texte: "b" }), T1, c.f);
    await routes.supprimerCommentaire(req(`/api/taches/commentaires/${T1}`, "DELETE"), T1, c.f);
    assert.deepEqual(
      c.demandes.map((d) => d.operation),
      ["lecture", "lecture", "lecture", "ecriture", "ecriture", "ecriture", "ecriture", "ecriture", "ecriture", "ecriture", "ecriture", "ecriture", "ecriture"]
    );
    assert.ok(c.demandes.every((d) => d.fonctionnalite === "taches"));
    assert.equal(c.demandes[0].societeDemandee, SB);
    assert.equal(c.demandes[1].societeDemandee, null);
  });

  test("écritures : société et acteur viennent du contrôle d'accès, jamais de la requête", async () => {
    const { admin, appels } = fauxAdmin({ rpc: () => ({ data: T1, error: null }) });
    const c = controle(admin, CLIENT, SA);
    const r = await routes.creerTache(req(`/api/taches?societe=${SB}`, "POST", { titre: "Budget" }), c.f);
    assert.equal(r.status, 201);
    assert.deepEqual(await r.json(), { id: T1 });
    assert.deepEqual(appels.rpc[0], ["taches_creer", { p_donnees: { title: "Budget" }, p_organisation: SA, p_acteur_kind: "client", p_acteur_user: UA }]);

    const op = controle(admin, NOVANTA, SB);
    await routes.deplacerTache(req(`/api/taches/${T1}/deplacer`, "POST", { statut: "waiting", rang: 2 }), T1, op.f);
    assert.deepEqual(appels.rpc[1], ["taches_deplacer", { p_tache: T1, p_statut: "waiting", p_rang: 2, p_organisation: SB, p_acteur_kind: "novanta", p_acteur_user: UN }]);

    // Corps qui tente d'imposer une société : 400, aucun appel.
    const n = appels.rpc.length;
    assert.equal((await routes.creerTache(req("/api/taches", "POST", { titre: "x", societe: SB }), c.f)).status, 400);
    assert.equal((await routes.modifierTache(req(`/api/taches/${T1}`, "PATCH", { organization_id: SB }), T1, c.f)).status, 400);
    assert.equal(appels.rpc.length, n);
  });

  test("chaque fonction reçoit les bons paramètres", async () => {
    const { admin, appels } = fauxAdmin({ rpc: () => ({ data: T1, error: null }) });
    const c = controle(admin);
    await routes.modifierTache(req(`/api/taches/${T1}`, "PATCH", { responsable: null, echeance: "2027-01-31" }), T1, c.f);
    await routes.archiverTache(req(`/api/taches/${T1}/archiver`, "POST", { archiver: false }), T1, c.f);
    await routes.ajouterElement(req(`/api/taches/${T1}/checklist`, "POST", { libelle: " Devis " }), T1, c.f);
    await routes.modifierElement(req(`/api/taches/checklist/${T1}`, "PATCH", { fait: true }), T1, c.f);
    await routes.supprimerElement(req(`/api/taches/checklist/${T1}`, "DELETE"), T1, c.f);
    await routes.ajouterCommentaire(req(`/api/taches/${T1}/commentaires`, "POST", { texte: "Vu" }), T1, c.f);
    await routes.modifierCommentaire(req(`/api/taches/commentaires/${T1}`, "PATCH", { texte: "Vu !" }), T1, c.f);
    await routes.supprimerCommentaire(req(`/api/taches/commentaires/${T1}`, "DELETE"), T1, c.f);
    const sansActeur = appels.rpc.map(([fn, a]) => {
      const { p_organisation, p_acteur_kind, p_acteur_user, ...reste } = a;
      assert.deepEqual([p_organisation, p_acteur_kind, p_acteur_user], [SA, "client", UA]);
      return [fn, reste];
    });
    assert.deepEqual(sansActeur, [
      ["taches_modifier", { p_tache: T1, p_donnees: { assignee_person_id: null, due_date: "2027-01-31" } }],
      ["taches_archiver", { p_tache: T1, p_archiver: false }],
      ["taches_checklist_ajouter", { p_tache: T1, p_libelle: "Devis" }],
      ["taches_checklist_modifier", { p_element: T1, p_libelle: null, p_fait: true }],
      ["taches_checklist_supprimer", { p_element: T1 }],
      ["taches_commentaire_ajouter", { p_tache: T1, p_texte: "Vu" }],
      ["taches_commentaire_modifier", { p_commentaire: T1, p_texte: "Vu !" }],
      ["taches_commentaire_supprimer", { p_commentaire: T1 }],
    ]);
  });

  test("identifiant mal formé : 404 sans appel ; corps illisible : 400", async () => {
    const { admin, appels } = fauxAdmin();
    const c = controle(admin);
    for (const r of [
      await routes.ficheTache(req("/api/taches/x"), "x", c.f),
      await routes.modifierTache(req("/api/taches/x", "PATCH", { titre: "a" }), "x", c.f),
      await routes.deplacerTache(req("/api/taches/x/deplacer", "POST", { statut: "done", rang: 0 }), "x", c.f),
      await routes.supprimerElement(req("/api/taches/checklist/x", "DELETE"), "x", c.f),
      await routes.supprimerCommentaire(req("/api/taches/commentaires/x", "DELETE"), T1.toUpperCase(), c.f),
    ])
      assert.equal(r.status, 404);
    assert.equal((await routes.creerTache(req("/api/taches", "POST", "{pas du json"), c.f)).status, 400);
    assert.equal(appels.rpc.length + appels.requetes.length, 0);
  });

  test("erreurs des fonctions SQL traduites (404, 400, 409, 403, 500)", async () => {
    for (const [code, statut] of [["P0002", 404], ["22023", 400], ["23514", 400], ["55000", 409], ["42501", 403], ["08006", 500]] as const) {
      const { admin } = fauxAdmin({ rpc: () => ({ data: null, error: { code, message: "message" } }) });
      const r = await routes.modifierTache(req(`/api/taches/${T1}`, "PATCH", { titre: "a" }), T1, controle(admin).f);
      assert.equal(r.status, statut, code);
    }
  });

  test("liste : toujours filtrée sur la société du contrôle, filtres appliqués, archivées exclues par défaut", async () => {
    const { admin, appels } = fauxAdmin({ tables: { tasks: { data: [ligneTache({ initiative_id: T1, initiative: { id: T1, title: "Rentabilité", status: "active" } })], error: null } } });
    const r = await routes.listeTaches(req(`/api/taches?societe=${SB}&statut=todo,waiting&responsable=${T1}&chantier=${T1}&echeance_au=2026-12-31`), controle(admin).f);
    assert.equal(r.status, 200);
    const corps = await r.json();
    assert.equal(corps.tronquee, false);
    assert.deepEqual(corps.taches[0].chantier, { id: T1, titre: "Rentabilité", statut: "active" });
    assert.equal(corps.taches[0].titre, "Budget 2027");
    const ops = appels.requetes[0].ops;
    assert.equal(appels.requetes[0].table, "tasks");
    assert.deepEqual(ops.find((o) => o[0] === "eq"), ["eq", ["organization_id", SA]]);
    assert.ok(!JSON.stringify(ops).includes(SB), "la société demandée par l'URL n'atteint jamais la requête");
    assert.deepEqual(ops.filter((o) => o[0] === "is"), [["is", ["archived_at", null]]]);
    assert.deepEqual(ops.filter((o) => o[0] === "in"), [["in", ["status", ["todo", "waiting"]]]]);
    assert.ok(ops.some((o) => o[0] === "eq" && (o[1] as unknown[])[0] === "assignee_person_id"));
    assert.ok(ops.some((o) => o[0] === "lte" && (o[1] as unknown[])[0] === "due_date"));
    assert.ok(ops.some((o) => o[0] === "limit"));

    const { admin: a2, appels: ap2 } = fauxAdmin();
    assert.equal((await routes.listeTaches(req("/api/taches?statut=x"), controle(a2).f)).status, 400);
    assert.equal(ap2.requetes.length, 0);
    await routes.listeTaches(req("/api/taches?archivees=1"), controle(a2).f);
    assert.deepEqual(ap2.requetes[0].ops.find((o) => o[0] === "not"), ["not", ["archived_at", "is", null]]);
  });

  test("fiche : introuvable dans la société = 404 ; enfants filtrés sur la société ; auteur des commentaires", async () => {
    const vide = fauxAdmin({ tables: { tasks: { data: [], error: null } } });
    assert.equal((await routes.ficheTache(req(`/api/taches/${T1}`), T1, controle(vide.admin).f)).status, 404);

    const { admin, appels } = fauxAdmin({
      tables: {
        tasks: { data: [ligneTache()], error: null },
        task_checklist_items: { data: [{ id: "e", label: "Devis", done: true, position: 0 }], error: null },
        task_comments: {
          data: [
            { id: "c1", author_kind: "client", author_user: UA, body: "Mien", created_at: "t", edited_at: null },
            { id: "c2", author_kind: "novanta", author_user: UN, body: "Novanta", created_at: "t", edited_at: null },
          ],
          error: null,
        },
        task_events: { data: [{ id: 1, actor_kind: "client", kind: "creation", details: {}, at: "t" }], error: null },
      },
    });
    const r = await routes.ficheTache(req(`/api/taches/${T1}`), T1, controle(admin, CLIENT, SA).f);
    assert.equal(r.status, 200);
    const { tache } = await r.json();
    assert.deepEqual(tache.checklist, [{ id: "e", libelle: "Devis", fait: true, position: 0 }]);
    assert.deepEqual(tache.commentaires.map((c: { id: string; estAuteur: boolean }) => [c.id, c.estAuteur]), [["c1", true], ["c2", false]]);
    assert.equal(JSON.stringify(tache).includes(UA), false, "les identifiants de compte ne sont pas renvoyés");
    assert.deepEqual(tache.historique, [{ id: 1, type: "creation", acteur: "client", details: {}, le: "t" }]);
    for (const q of appels.requetes) assert.ok(q.ops.some((o) => o[0] === "eq" && (o[1] as unknown[])[0] === "organization_id" && (o[1] as unknown[])[1] === SA), q.table);
    assert.ok(appels.requetes.find((q) => q.table === "task_comments")!.ops.some((o) => o[0] === "is" && (o[1] as unknown[])[0] === "deleted_at"));
  });

  test("erreur de lecture : 500 sans détail", async () => {
    const { admin } = fauxAdmin({ tables: { tasks: { data: null, error: { code: "08006", message: "connexion SECRET" } } } });
    const r = await routes.listeTaches(req("/api/taches"), controle(admin).f);
    assert.equal(r.status, 500);
    assert.equal(JSON.stringify(await r.json()).includes("SECRET"), false);
  });
});

// ---------------------------------------------------------------------------------------------
describe("personnes et dépendances", () => {
  test("personne : prénom, initiales et couleur obligatoires ; nettoyage ; champs d'un compte refusés", () => {
    assert.deepEqual(validerPersonne({ prenom: " Marie ", nom: " Durand ", initiales: "md", couleur: "#0f766e" }, "creation"), {
      ok: true,
      valeur: { first_name: "Marie", last_name: "Durand", initials: "MD", color: "#0f766e" },
    });
    assert.equal(validerPersonne({ prenom: "Marie", couleur: "#0f766e" }, "creation").ok, false);
    assert.equal(validerPersonne({ prenom: " ", initiales: "M", couleur: "#0f766e" }, "creation").ok, false);
    assert.equal(validerPersonne({ prenom: "M", initiales: "ABCD", couleur: "#0f766e" }, "creation").ok, false);
    assert.equal(validerPersonne({ prenom: "M", initiales: "M", couleur: "#ff0000" }, "creation").ok, false);
    for (const cle of ["email", "user_id", "role", "organization_id", "societe"]) assert.equal(validerPersonne({ prenom: "M", initiales: "M", couleur: "#0f766e", [cle]: "x" }, "creation").ok, false, cle);
    assert.deepEqual(validerPersonne({ couleur: "#1d4ed8" }, "modification"), { ok: true, valeur: { color: "#1d4ed8" } });
    assert.equal(validerPersonne({}, "modification").ok, false);
    assert.equal(initialesProposees("Marie", "Durand"), "MD");
    assert.equal(initialesProposees("Paul", ""), "PA");
    assert.equal(nomComplet({ prenom: "Paul", nom: "" }), "Paul");
  });

  test("dépendance : un prédécesseur valide, rien d'autre", () => {
    assert.deepEqual(validerDependance({ predecesseur: T1 }), { ok: true, valeur: T1 });
    for (const c of [{}, { predecesseur: "x" }, { predecesseur: T1, societe: SB }, null]) assert.equal(validerDependance(c).ok, false, JSON.stringify(c));
  });

  test("routes : personnes et dépendances appellent les bonnes fonctions, avec la société du contrôle", async () => {
    const { admin, appels } = fauxAdmin({ rpc: () => ({ data: T1, error: null }) });
    const c = controle(admin);
    assert.equal((await routes.creerPersonne(req("/api/taches/personnes", "POST", { prenom: "Marie", initiales: "MD", couleur: "#0f766e" }), c.f)).status, 201);
    await routes.modifierPersonne(req(`/api/taches/personnes/${T1}`, "PATCH", { nom: "Durand" }), T1, c.f);
    await routes.modifierPersonne(req(`/api/taches/personnes/${T1}`, "PATCH", { archiver: true }), T1, c.f);
    await routes.ajouterDependance(req(`/api/taches/${T1}/dependances`, "POST", { predecesseur: SB }), T1, c.f);
    await routes.supprimerDependance(req(`/api/taches/${T1}/dependances/${SB}`, "DELETE"), T1, SB, c.f);
    assert.deepEqual(
      appels.rpc.map(([fn, a]) => [fn, a.p_organisation]),
      [
        ["taches_personne_creer", SA],
        ["taches_personne_modifier", SA],
        ["taches_personne_archiver", SA],
        ["taches_dependance_ajouter", SA],
        ["taches_dependance_supprimer", SA],
      ]
    );
    assert.deepEqual(appels.rpc[3][1].p_predecesseur, SB);
    assert.equal((await routes.supprimerDependance(req(`/api/taches/${T1}/dependances/x`, "DELETE"), T1, "x", c.f)).status, 404);
    assert.equal((await routes.creerPersonne(req("/api/taches/personnes", "POST", { prenom: "M" }), c.f)).status, 400);
    assert.equal(appels.rpc.length, 5);
  });

  test("dépendance circulaire refusée par la base : 409 avec le message", async () => {
    const { admin } = fauxAdmin({ rpc: () => ({ data: null, error: { code: "55000", message: "Dépendance circulaire : « A » dépend déjà de cette tâche." } }) });
    const r = await routes.ajouterDependance(req(`/api/taches/${T1}/dependances`, "POST", { predecesseur: SB }), T1, controle(admin).f);
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /circulaire/);
  });

  test("liste : prédécesseurs joints, lus sur la société ; personnes listées pour la société", async () => {
    const { admin, appels } = fauxAdmin({
      tables: {
        tasks: { data: [ligneTache()], error: null },
        task_dependencies: { data: [{ predecessor_id: SB, successor_id: T1 }], error: null },
        task_people: { data: [{ id: SB, first_name: "Marie", last_name: "Durand", initials: "MD", color: "#0f766e", archived_at: null }], error: null },
      },
    });
    const r = await routes.listeTaches(req("/api/taches"), controle(admin).f);
    assert.deepEqual((await r.json()).taches[0].predecesseurs, [SB]);
    const p = await routes.personnesTaches(req("/api/taches/personnes"), controle(admin).f);
    assert.deepEqual((await p.json()).personnes, [{ id: SB, prenom: "Marie", nom: "Durand", initiales: "MD", couleur: "#0f766e", archivee: false }]);
    for (const q of appels.requetes) assert.ok(q.ops.some((o) => o[0] === "eq" && (o[1] as unknown[])[0] === "organization_id" && (o[1] as unknown[])[1] === SA), q.table);
  });
});

// ---------------------------------------------------------------------------------------------
describe("garde-fous de code", () => {
  const racine = join(__dirname, "..");
  const fichiers = (dossier: string): string[] =>
    readdirSync(dossier).flatMap((n) => (statSync(join(dossier, n)).isDirectory() ? fichiers(join(dossier, n)) : [join(dossier, n)]));

  test("chaque route /api/taches délègue à lib/tachesRoutes (documents d'une tâche : lib/documentsRoutes) et n'est jamais mise en cache", () => {
    const routesFichiers = fichiers(join(racine, "app/api/taches")).filter((f) => f.endsWith("route.ts"));
    assert.equal(routesFichiers.length, 15);
    for (const f of routesFichiers) {
      const src = readFileSync(f, "utf8");
      assert.match(src, f.includes("/documents") ? /from "@\/lib\/documentsRoutes"/ : /from "@\/lib\/tachesRoutes"/, f);
      assert.match(src, /dynamic = "force-dynamic"/, f);
      assert.doesNotMatch(src, /supabase|\.rpc\(|\.from\(/i, f);
    }
  });

  test("chaque traitement passe par routeTaches (contrôle d'accès unique)", () => {
    const src = readFileSync(join(racine, "lib/tachesRoutes.ts"), "utf8");
    const exportes = [...src.matchAll(/export function (\w+)/g)].map((m) => m[1]);
    assert.equal(exportes.length, 18);
    for (const nom of exportes) {
      const corps = src.slice(src.indexOf(`export function ${nom}`)).split(/\nexport function /)[0];
      assert.match(corps, /return routeTaches\(/, nom);
    }
    assert.doesNotMatch(src, /\.from\(|\.rpc\(/, "aucune requête directe hors tachesServeur");
  });

  test("lectures : toutes filtrées sur la société ; écritures : uniquement par les fonctions taches_*", () => {
    const src = readFileSync(join(racine, "lib/tachesServeur.ts"), "utf8");
    const froms = src.split(".from(").length - 1;
    const filtres = src.split('.eq("organization_id", ctx.societeId)').length - 1;
    assert.equal(froms, 10);
    assert.equal(filtres, froms);
    assert.doesNotMatch(src, /\.(insert|update|upsert|delete)\(/);
  });
});
