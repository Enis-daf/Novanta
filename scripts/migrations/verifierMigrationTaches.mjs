// Vérifie la migration 20261222_taches.sql (Espace client · Tâches) sur un Postgres local jetable
// (PGlite, en mémoire) : aucune base distante n'est contactée. PGlite n'est pas une dépendance du projet :
//   PGLITE_PATH=/chemin/vers/node_modules/@electric-sql/pglite/dist/index.js node scripts/migrations/verifierMigrationTaches.mjs
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_PATH).href);
const RACINE = path.resolve(import.meta.dirname, "../..");
const MIGRATION = "20261222_taches.sql";
const NOUVELLES = ["tasks", "task_checklist_items", "task_comments", "task_events"];
const db = new PGlite();
const ok = (m) => console.log(`  ✔ ${m}`);
const lire = (f) => readFileSync(path.join(RACINE, f), "utf8").replace(/create extension if not exists "pgcrypto";/gi, "");
const echec = (e) => {
  console.error(`ÉCHEC : ${String(e?.message ?? e).slice(0, 600)}`);
  process.exit(1);
};
process.on("uncaughtException", echec);
process.on("unhandledRejection", echec);

// Rôles et droits par défaut de Supabase : tout nouvel objet de public est ouvert à anon et
// authenticated tant que la migration ne les retire pas.
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  create schema auth; grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, created_at timestamptz default now());
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create function auth.role() returns text language sql stable as $$ select 'authenticated'::text $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
`);
await db.exec(lire("supabase/schema.sql"));
// Migrations jusqu'à celle-ci incluse : les suivantes (20261223…) ont leur propre vérificateur.
const migrations = readdirSync(path.join(RACINE, "supabase/migrations")).filter((n) => n.endsWith(".sql") && n <= MIGRATION).sort();
assert.equal(migrations.at(-1), MIGRATION, "migration Tâches introuvable");
for (const nom of migrations.slice(0, -1)) {
  try {
    await db.exec(lire(`supabase/migrations/${nom}`));
  } catch (e) {
    throw new Error(`${nom} : ${e.message}`);
  }
}
ok(`${migrations.length - 1} migrations existantes appliquées, dans l'ordre`);

// Témoins : sociétés A et B (module Passé, comme l'exige la RLS d'Action).
const A = "11111111-1111-1111-1111-111111111111";
const B = "22222222-2222-2222-2222-222222222222";
const NOVANTA = "99999999-9999-4999-8999-999999999999";
await db.exec(`insert into auth.users (id, email) values ('${A}', 'a@test.local'), ('${B}', 'b@test.local'), ('${NOVANTA}', 'n@test.local')`);
const societe = async (owner, nom) => {
  const id = (await db.query(`insert into companies (owner_id, name, access_enabled) values ('${owner}', '${nom}', true) returning id`)).rows[0].id;
  await db.exec(`insert into organization_modules (organization_id, module_key, enabled) values ('${id}', 'past', true)`);
  return id;
};
const sA = await societe(A, "Société A");
const sB = await societe(B, "Société B");
const chantier = async (org) => {
  const id = crypto.randomUUID();
  await db.exec(`begin;
    insert into action_initiatives (id, organization_id, title, change_description, period_type, start_date, end_date, status)
    values ('${id}', '${org}', 'Restaurer la rentabilité', 'Hausse de prix', 'month', '2026-12-01', '2027-05-31', 'active');
    insert into action_initiative_kpis (initiative_id, organization_id, position, kpi_key, direction, reference_origin, target_value) values
      ('${id}', '${org}', 1, 'encaissements', 'up', 'none', 100000),
      ('${id}', '${org}', 2, 'taux_marge_contributive', 'up', 'none', 25),
      ('${id}', '${org}', 3, 'ebitda', 'up', 'none', 10000);
    commit;`);
  return id;
};
const cloturer = (id) => db.exec(`update action_initiatives set status = 'completed', completed_at = now(), closing_snapshot = '{"version":1}' where id = '${id}'`);

const exclues = NOUVELLES.map((t) => `'${t}'`).join(", ");
const instantane = async () => ({
  colonnes: (await db.query(`select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema in ('public','auth') and table_name not in (${exclues}) order by 1, 2`)).rows,
  fonctions: (await db.query(`select p.proname, pg_get_function_identity_arguments(p.oid) args, md5(pg_get_functiondef(p.oid)) def, p.proacl::text acl from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public','auth') and p.proname not like 'taches\\_%' and p.prokind = 'f' order by 1, 2`)).rows,
  policies: (await db.query(`select tablename, policyname, cmd, qual, with_check from pg_policies order by 1, 2`)).rows,
  triggers: (await db.query(`select c.relname, t.tgname, md5(pg_get_triggerdef(t.oid)) def from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and c.relname not in (${exclues}) order by 1, 2`)).rows,
  droits: (await db.query(`select table_name, grantee, privilege_type from information_schema.role_table_grants where table_schema = 'public' and table_name not in (${exclues}) order by 1, 2, 3`)).rows,
  contraintes: (await db.query(`select conrelid::regclass::text rel, conname, pg_get_constraintdef(oid) def from pg_constraint where connamespace = 'public'::regnamespace and conrelid::regclass::text not in (${exclues}) order by 1, 2`)).rows,
  donnees: (await db.query(`select (select count(*) from companies)::int societes, (select count(*) from action_initiatives)::int chantiers`)).rows,
});
const chA0 = await chantier(sA);
const avant = await instantane();

const sansCommentaires = lire(`supabase/migrations/${MIGRATION}`).replace(/--[^\n]*/g, "");
assert.ok(!/(^|;)\s*alter\s+table\s+(public\.)?(action_|companies|organization_modules)/im.test(sansCommentaires), "aucune table existante modifiée");
await db.exec(lire(`supabase/migrations/${MIGRATION}`));
await db.exec(lire(`supabase/migrations/${MIGRATION}`));
ok("migration appliquée deux fois sans erreur (idempotente)");
assert.deepEqual(await instantane(), avant);
ok("existant intact : colonnes, fonctions, politiques, triggers, droits, contraintes, données (Action compris)");

// Exécution sous un rôle donné.
const en = async (role, sql, uid = "") => {
  await db.exec(`select set_config('test.uid', '${uid}', false); set role ${role};`);
  try {
    return (await db.query(sql)).rows;
  } finally {
    await db.exec(`reset role;`);
  }
};
const service = (sql) => en("service_role", sql);
const refuse = async (promesse, motif) => assert.rejects(promesse, motif ? new RegExp(motif, "i") : undefined);
const code = async (promesse, attendu) => {
  try {
    await promesse;
  } catch (e) {
    assert.equal(e.code, attendu, `code ${e.code} au lieu de ${attendu} : ${e.message}`);
    return;
  }
  assert.fail(`erreur ${attendu} attendue`);
};
const j = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;
const creer = async (org, donnees, kind = "client", user = A) =>
  (await service(`select taches_creer('${org}', '${kind}', '${user}', ${j(donnees)}) id`))[0].id;
const evenements = async (tache) => (await db.query(`select kind, actor_kind, actor_user, details from task_events where task_id = '${tache}' order by id`)).rows;

// ---------------------------------------------------------------------------------------------
// 1. Blocage technique n° 2 du plan : suppression d'un chantier clôturé par le client.
// ---------------------------------------------------------------------------------------------
const tLiee = await creer(sA, { title: "Relancer les impayés", initiative_id: chA0 });
const tLiee2 = await creer(sA, { title: "Revoir les CGV", initiative_id: chA0, status: "done" });
await cloturer(chA0);
const [{ r }] = await en("authenticated", `select action_supprimer_chantier('${sA}', '${chA0}') r`, A);
assert.equal(r, "supprime");
const apres = (await db.query(`select id, initiative_id, title from tasks where id in ('${tLiee}', '${tLiee2}') order by title`)).rows;
assert.equal(apres.length, 2, "les tâches ne sont pas supprimées");
assert.ok(apres.every((t) => t.initiative_id === null), "les tâches sont détachées");
for (const t of [tLiee, tLiee2]) {
  const ev = await evenements(t);
  assert.deepEqual(ev.map((e) => e.kind), ["creation", "rattachement", "chantier_supprime"]);
  assert.equal(ev[1].details.titre, "Restaurer la rentabilité", "le titre du chantier reste dans l'historique");
  assert.deepEqual([ev[2].actor_kind, ev[2].actor_user, ev[2].details.initiative_id], ["systeme", null, chA0]);
}
assert.equal((await db.query(`select count(*)::int n from action_initiatives where id = '${chA0}'`)).rows[0].n, 0);
ok("chantier clôturé supprimé par le client (action_supprimer_chantier) : tâches détachées, non supprimées, événement « chantier_supprime »");

// ---------------------------------------------------------------------------------------------
// 2. Fermeture au navigateur
// ---------------------------------------------------------------------------------------------
for (const role of ["anon", "authenticated"]) {
  for (const table of NOUVELLES) {
    for (const priv of ["select", "insert", "update", "delete"]) {
      const { rows } = await db.query(`select has_table_privilege('${role}', 'public.${table}', '${priv}') p`);
      assert.equal(rows[0].p, false, `${role} ${priv} ${table}`);
    }
  }
  await refuse(en(role, `select id from tasks`, A), "permission denied");
  await refuse(en(role, `insert into tasks (organization_id, title, created_by_kind, created_by_user) values ('${sA}', 'x', 'client', '${A}')`, A), "permission denied");
  const fonctions = (await db.query(`select p.oid::regprocedure::text f from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'taches\\_%'`)).rows;
  assert.ok(fonctions.length >= 20);
  for (const { f } of fonctions) {
    const { rows } = await db.query(`select has_function_privilege('${role}', '${f}', 'execute') p`);
    assert.equal(rows[0].p, false, `${role} execute ${f}`);
  }
  await refuse(en(role, `select taches_creer('${sA}', 'client', '${A}', '{"title":"x"}'::jsonb)`, A), "permission denied");
}
const rls = (await db.query(`select relname, relrowsecurity from pg_class where relname in (${exclues})`)).rows;
assert.ok(rls.length === 4 && rls.every((x) => x.relrowsecurity));
assert.equal((await db.query(`select count(*)::int n from pg_policies where tablename in (${exclues})`)).rows[0].n, 0);
ok("tables et fonctions fermées à anon et authenticated (RLS sans policy, aucun droit, aucune exécution)");

// ---------------------------------------------------------------------------------------------
// 3. Création et validation
// ---------------------------------------------------------------------------------------------
const chA = await chantier(sA);
const chB = await chantier(sB);
const t1 = await creer(sA, { title: "  Préparer le budget 2027  ", description: "Détail", priority: "high", assignee: "novanta", start_date: "2026-12-20", due_date: "2027-01-15", initiative_id: chA });
const [l1] = (await db.query(`select * from tasks where id = '${t1}'`)).rows;
assert.deepEqual([l1.title, l1.status, l1.priority, l1.assignee, l1.created_by_kind, l1.created_by_user, l1.position, l1.completed_at], ["Préparer le budget 2027", "todo", "high", "novanta", "client", A, 1, null]); // rang 0 : la tâche détachée du § 1
const tN = await creer(sA, { title: "Point mensuel" }, "novanta", NOVANTA);
assert.equal((await db.query(`select position, assignee from tasks where id = '${tN}'`)).rows[0].position, 2);
assert.equal((await db.query(`select assignee from tasks where id = '${tN}'`)).rows[0].assignee, null, "non attribuée par défaut");
ok("création : titre nettoyé, défauts (À faire, Normale, Non attribuée), auteur client ou Novanta, fin de colonne");

await code(creer(sA, { title: "x", owner: "moi" }), "22023");
await code(creer(sA, { title: "x", organization_id: sB }), "22023");
await code(creer(sA, { title: "   " }), "23514");
await code(creer(sA, {}), "23514");
await code(creer(sA, { title: "x".repeat(201) }), "23514");
await code(creer(sA, { title: "x", description: "d".repeat(10001) }), "23514");
await code(creer(sA, { title: "x", status: "archived" }), "23514");
await code(creer(sA, { title: "x", priority: "urgent" }), "23514");
await code(creer(sA, { title: "x", assignee: "comptable" }), "23514");
await code(creer(sA, { title: "x", due_date: "15/01/2027" }), "22023");
await code(creer(sA, { title: "x", due_date: "2027-02-30" }), "22023");
await code(creer(sA, { title: "x", start_date: "2027-02-01", due_date: "2027-01-01" }), "23514");
await code(creer(sA, { title: 12 }), "22023");
await code(creer(sA, { title: "x", initiative_id: "pas-un-uuid" }), "22023");
await code(creer(sA, { title: "x" }, "admin"), "22023");
await code(service(`select taches_creer('${sA}', 'client', null, '{"title":"x"}'::jsonb)`), "22023");
await code(creer("44444444-4444-4444-4444-444444444444", { title: "x" }), "P0002");
ok("refus : champ inconnu (dont organization_id), titre vide ou trop long, statut / priorité / attribution / date invalides, début > échéance, acteur invalide, société inconnue");

await code(creer(sA, { title: "x", initiative_id: chB }), "22023");
await cloturer(chB);
await code(creer(sB, { title: "x", initiative_id: chB }), "55000");
ok("rattachement refusé : chantier d'une autre société, chantier clôturé");
assert.equal((await db.query(`select count(*)::int n from tasks where title = 'x'`)).rows[0].n, 0);

// ---------------------------------------------------------------------------------------------
// 4. Accès croisé : une société n'atteint jamais l'objet d'une autre (même identifiant connu)
// ---------------------------------------------------------------------------------------------
const tB = await creer(sB, { title: "Tâche de B" }, "client", B);
await code(service(`select taches_modifier('${sA}', 'client', '${A}', '${tB}', '{"title":"piraté"}'::jsonb)`), "P0002");
await code(service(`select taches_deplacer('${sA}', 'client', '${A}', '${tB}', 'done', 0)`), "P0002");
await code(service(`select taches_archiver('${sA}', 'client', '${A}', '${tB}', true)`), "P0002");
await code(service(`select taches_checklist_ajouter('${sA}', 'client', '${A}', '${tB}', 'x')`), "P0002");
await code(service(`select taches_commentaire_ajouter('${sA}', 'client', '${A}', '${tB}', 'x')`), "P0002");
const elB = (await service(`select taches_checklist_ajouter('${sB}', 'client', '${B}', '${tB}', 'Élément de B') id`))[0].id;
const comB = (await service(`select taches_commentaire_ajouter('${sB}', 'client', '${B}', '${tB}', 'Commentaire de B') id`))[0].id;
await code(service(`select taches_checklist_modifier('${sA}', 'client', '${A}', '${elB}', 'x', true)`), "P0002");
await code(service(`select taches_checklist_supprimer('${sA}', 'client', '${A}', '${elB}')`), "P0002");
await code(service(`select taches_commentaire_modifier('${sA}', 'client', '${B}', '${comB}', 'x')`), "P0002");
await code(service(`select taches_commentaire_supprimer('${sA}', 'client', '${B}', '${comB}')`), "P0002");
const [lB] = (await db.query(`select title, status, archived_at from tasks where id = '${tB}'`)).rows;
assert.deepEqual([lB.title, lB.status, lB.archived_at], ["Tâche de B", "todo", null]);
await refuse(db.query(`insert into task_checklist_items (task_id, organization_id, label) values ('${tB}', '${sA}', 'x')`), "foreign key");
await refuse(db.query(`insert into task_events (task_id, organization_id, actor_kind, actor_user, kind) values ('${tB}', '${sA}', 'client', '${A}', 'creation')`), "foreign key");
ok("accès croisé : tâche, élément et commentaire d'une autre société introuvables (404) ; enfant d'une autre société impossible");

// ---------------------------------------------------------------------------------------------
// 5. Modification, statut, rattachement
// ---------------------------------------------------------------------------------------------
await service(`select taches_modifier('${sA}', 'novanta', '${NOVANTA}', '${t1}', ${j({ title: "Budget 2027", assignee: null, due_date: "2027-01-31" })})`);
let ev = await evenements(t1);
const modif = ev.at(-1);
assert.equal(modif.kind, "modification");
assert.deepEqual(modif.details.champs, ["title", "assignee", "due_date"]);
assert.deepEqual([modif.details.avant.title, modif.details.apres.title, modif.details.apres.assignee], ["Préparer le budget 2027", "Budget 2027", null]);
assert.deepEqual([modif.actor_kind, modif.actor_user], ["novanta", NOVANTA]);
const nb = ev.length;
await service(`select taches_modifier('${sA}', 'client', '${A}', '${t1}', ${j({ title: "Budget 2027" })})`);
assert.equal((await evenements(t1)).length, nb, "aucune modification réelle : aucun événement");
await code(service(`select taches_modifier('${sA}', 'client', '${A}', '${t1}', ${j({ status: null })})`), "22023");
await code(service(`select taches_modifier('${sA}', 'client', '${A}', '${t1}', ${j({ start_date: "2027-03-01" })})`), "23514");
ok("modification partielle : champs modifiés tracés avec avant / après et auteur ; rien de tracé sans changement ; contraintes revérifiées");

await service(`select taches_modifier('${sA}', 'client', '${A}', '${t1}', ${j({ status: "done" })})`);
let [s1] = (await db.query(`select status, completed_at, position from tasks where id = '${t1}'`)).rows;
assert.ok(s1.status === "done" && s1.completed_at !== null);
await service(`select taches_modifier('${sA}', 'client', '${A}', '${t1}', ${j({ status: "to_review" })})`);
[s1] = (await db.query(`select status, completed_at from tasks where id = '${t1}'`)).rows;
assert.deepEqual([s1.status, s1.completed_at], ["to_review", null]);
assert.deepEqual((await evenements(t1)).filter((e) => e.kind === "statut").map((e) => [e.details.avant, e.details.apres]), [["todo", "done"], ["done", "to_review"]]);
ok("statut : « Terminé » date la fin, en sortir l'efface ; « À valider » est un statut comme les autres ; chaque changement tracé");

// Le lien vers un chantier existant reste après sa clôture ; détacher puis rattacher.
await cloturer(chA);
await service(`select taches_modifier('${sA}', 'client', '${A}', '${t1}', ${j({ title: "Budget 2027 v2" })})`);
assert.equal((await db.query(`select initiative_id from tasks where id = '${t1}'`)).rows[0].initiative_id, chA);
await service(`select taches_modifier('${sA}', 'client', '${A}', '${t1}', ${j({ initiative_id: null })})`);
await code(service(`select taches_modifier('${sA}', 'client', '${A}', '${t1}', ${j({ initiative_id: chA })})`), "55000");
const chA3 = await chantier(sA);
await service(`select taches_modifier('${sA}', 'client', '${A}', '${t1}', ${j({ initiative_id: chA3 })})`);
ev = await evenements(t1);
assert.deepEqual(ev.slice(-2).map((e) => [e.kind, e.details.titre]), [["detachement", "Restaurer la rentabilité"], ["rattachement", "Restaurer la rentabilité"]]);
assert.equal(ev.filter((e) => e.kind === "chantier_supprime").length, 0, "un détachement volontaire n'est pas un « chantier supprimé »");
ok("rattachement : lien conservé après clôture, pas de nouveau lien vers un chantier clôturé, détachement volontaire tracé comme tel");

// ---------------------------------------------------------------------------------------------
// 6. Kanban : déplacement et ordre
// ---------------------------------------------------------------------------------------------
const colonne = async (statut) => (await db.query(`select title, position from tasks where organization_id = '${sA}' and status = '${statut}' and archived_at is null order by position`)).rows;
const k = [];
for (const titre of ["K1", "K2", "K3"]) k.push(await creer(sA, { title: titre, status: "in_progress" }));
assert.deepEqual((await colonne("in_progress")).map((x) => [x.title, x.position]), [["K1", 0], ["K2", 1], ["K3", 2]]);
await service(`select taches_deplacer('${sA}', 'client', '${A}', '${k[2]}', 'in_progress', 0)`);
assert.deepEqual((await colonne("in_progress")).map((x) => [x.title, x.position]), [["K3", 0], ["K1", 1], ["K2", 2]]);
const nbK1 = (await evenements(k[2])).length;
assert.equal(nbK1, 1, "réordonner dans la même colonne ne trace pas de changement de statut");
await service(`select taches_deplacer('${sA}', 'client', '${A}', '${k[1]}', 'done', 99)`);
assert.deepEqual((await colonne("in_progress")).map((x) => [x.title, x.position]), [["K3", 0], ["K1", 1]]);
const done = await colonne("done");
assert.equal(done.at(-1).title, "K2");
assert.ok(done.every((x, i) => x.position === i), "colonne cible renumérotée sans trou");
assert.ok((await db.query(`select completed_at from tasks where id = '${k[1]}'`)).rows[0].completed_at);
await service(`select taches_deplacer('${sA}', 'client', '${A}', '${k[1]}', 'waiting', 0)`);
assert.equal((await db.query(`select completed_at from tasks where id = '${k[1]}'`)).rows[0].completed_at, null);
await code(service(`select taches_deplacer('${sA}', 'client', '${A}', '${k[1]}', 'blocked', 0)`), "22023");
await code(service(`select taches_deplacer('${sA}', 'client', '${A}', '${k[1]}', 'todo', -1)`), "22023");
ok("Kanban : réordonner, changer de colonne (rang au-delà de la fin = en fin), colonnes sans trou, date de fin suivie, refus des valeurs invalides");

// ---------------------------------------------------------------------------------------------
// 7. Archivage
// ---------------------------------------------------------------------------------------------
await service(`select taches_archiver('${sA}', 'client', '${A}', '${k[0]}', true)`);
await service(`select taches_archiver('${sA}', 'client', '${A}', '${k[0]}', true)`);
assert.ok((await db.query(`select archived_at from tasks where id = '${k[0]}'`)).rows[0].archived_at);
await code(service(`select taches_modifier('${sA}', 'client', '${A}', '${k[0]}', ${j({ title: "x" })})`), "55000");
await code(service(`select taches_deplacer('${sA}', 'client', '${A}', '${k[0]}', 'todo', 0)`), "55000");
await code(service(`select taches_checklist_ajouter('${sA}', 'client', '${A}', '${k[0]}', 'x')`), "55000");
await code(service(`select taches_commentaire_ajouter('${sA}', 'client', '${A}', '${k[0]}', 'x')`), "55000");
await service(`select taches_archiver('${sA}', 'novanta', '${NOVANTA}', '${k[0]}', false)`);
assert.equal((await db.query(`select archived_at from tasks where id = '${k[0]}'`)).rows[0].archived_at, null);
assert.deepEqual((await evenements(k[0])).map((e) => [e.kind, e.actor_kind]).slice(-2), [["archivage", "client"], ["desarchivage", "novanta"]]);
assert.equal((await colonne("in_progress")).at(-1).title, "K1", "désarchivée : en fin de colonne");
ok("archivage par le client ou Novanta, idempotent, tâche archivée figée jusqu'au désarchivage ; aucune suppression de tâche");

// ---------------------------------------------------------------------------------------------
// 8. Checklist et commentaires
// ---------------------------------------------------------------------------------------------
const e1 = (await service(`select taches_checklist_ajouter('${sA}', 'client', '${A}', '${t1}', ' Collecter les devis ') id`))[0].id;
const e2 = (await service(`select taches_checklist_ajouter('${sA}', 'novanta', '${NOVANTA}', '${t1}', 'Valider') id`))[0].id;
await service(`select taches_checklist_modifier('${sA}', 'client', '${A}', '${e1}', null, true)`);
await service(`select taches_checklist_modifier('${sA}', 'client', '${A}', '${e2}', 'Valider en comité', null)`);
assert.deepEqual((await db.query(`select label, done, position from task_checklist_items where task_id = '${t1}' order by position`)).rows.map((x) => [x.label, x.done, x.position]), [["Collecter les devis", true, 0], ["Valider en comité", false, 1]]);
await code(service(`select taches_checklist_ajouter('${sA}', 'client', '${A}', '${t1}', '  ')`), "23514");
await code(service(`select taches_checklist_ajouter('${sA}', 'client', '${A}', '${t1}', '${"x".repeat(301)}')`), "23514");
await service(`select taches_checklist_supprimer('${sA}', 'client', '${A}', '${e2}')`);
assert.deepEqual((await evenements(t1)).filter((e) => e.kind.startsWith("checklist")).map((e) => e.kind), ["checklist_ajout", "checklist_ajout", "checklist_modification", "checklist_modification", "checklist_suppression"]);
ok("checklist : ajout, cocher, renommer, supprimer, libellé contrôlé, chaque opération tracée");

const c1 = (await service(`select taches_commentaire_ajouter('${sA}', 'client', '${A}', '${t1}', 'Devis reçus') id`))[0].id;
await code(service(`select taches_commentaire_modifier('${sA}', 'novanta', '${NOVANTA}', '${c1}', 'x')`), "42501");
await code(service(`select taches_commentaire_supprimer('${sA}', 'novanta', '${NOVANTA}', '${c1}')`), "42501");
await service(`select taches_commentaire_modifier('${sA}', 'client', '${A}', '${c1}', 'Devis reçus (3)')`);
let [cm] = (await db.query(`select body, edited_at, deleted_at from task_comments where id = '${c1}'`)).rows;
assert.ok(cm.body === "Devis reçus (3)" && cm.edited_at && !cm.deleted_at);
await service(`select taches_commentaire_supprimer('${sA}', 'client', '${A}', '${c1}')`);
[cm] = (await db.query(`select deleted_at from task_comments where id = '${c1}'`)).rows;
assert.ok(cm.deleted_at, "suppression = masquage, la ligne reste");
await code(service(`select taches_commentaire_modifier('${sA}', 'client', '${A}', '${c1}', 'x')`), "P0002");
await code(service(`select taches_commentaire_ajouter('${sA}', 'client', '${A}', '${t1}', '${"x".repeat(5001)}')`), "23514");
ok("commentaires : seul l'auteur modifie ou supprime le sien, suppression = masquage, longueur contrôlée, tout tracé");

// ---------------------------------------------------------------------------------------------
// 9. Historique en ajout seul ; suppression d'une société
// ---------------------------------------------------------------------------------------------
await refuse(service(`update task_events set kind = 'creation' where task_id = '${t1}'`), "modification interdite");
await refuse(service(`delete from task_events where task_id = '${t1}'`), "suppression interdite");
await refuse(db.query(`update task_events set details = '{}' where task_id = '${t1}'`), "modification interdite");
await refuse(db.query(`insert into task_events (task_id, organization_id, actor_kind, actor_user, kind) values ('${t1}', '${sA}', 'systeme', '${A}', 'creation')`), "check");
await refuse(db.query(`insert into task_events (task_id, organization_id, actor_kind, actor_user, kind, details) values ('${t1}', '${sA}', 'client', '${A}', 'creation', '${JSON.stringify({ x: "y".repeat(5000) })}')`), "check");
ok("historique : ni modification ni suppression, même en service_role ; acteur et taille des détails contrôlés");

const avantB = (await db.query(`select count(*)::int n from tasks where organization_id = '${sA}'`)).rows[0].n;
await db.exec(`delete from companies where id = '${sB}'`);
for (const t of NOUVELLES) assert.equal((await db.query(`select count(*)::int n from ${t} where organization_id = '${sB}'`)).rows[0].n, 0);
assert.equal((await db.query(`select count(*)::int n from tasks where organization_id = '${sA}'`)).rows[0].n, avantB);
ok("suppression d'une société : ses tâches, checklists, commentaires et historique partent en cascade ; les autres sociétés intactes");

// Requête de contrôle remise avec la migration (à lancer dans l'éditeur Supabase après exécution).
const CONTROLE = `select
  (select count(*) from information_schema.tables where table_schema = 'public' and table_name in ('tasks', 'task_checklist_items', 'task_comments', 'task_events'))::int as tables,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'taches\\_%')::int as fonctions,
  (select bool_and(relrowsecurity) from pg_class where oid in ('public.tasks'::regclass, 'public.task_checklist_items'::regclass, 'public.task_comments'::regclass, 'public.task_events'::regclass)) as rls,
  (select count(*) from pg_policies where tablename in ('tasks', 'task_checklist_items', 'task_comments', 'task_events'))::int as policies,
  has_table_privilege('authenticated', 'public.tasks', 'select') as navigateur_lit,
  has_function_privilege('authenticated', 'public.taches_creer(uuid, text, uuid, jsonb)', 'execute') as navigateur_ecrit,
  has_function_privilege('service_role', 'public.taches_creer(uuid, text, uuid, jsonb)', 'execute') as serveur_ecrit;`;
assert.deepEqual((await db.query(CONTROLE)).rows[0], { tables: 4, fonctions: 22, rls: true, policies: 0, navigateur_lit: false, navigateur_ecrit: false, serveur_ecrit: true });
ok("requête de contrôle : 4 | 22 | true | 0 | false | false | true");

console.log("\nMigration 20261222_taches.sql : toutes les vérifications passent.");
