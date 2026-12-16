// Vérifie la migration 20261223_taches_personnes_dependances.sql (responsables et dépendances des
// tâches) sur un Postgres local jetable (PGlite, en mémoire) : aucune base distante n'est contactée.
//   PGLITE_PATH=/chemin/vers/node_modules/@electric-sql/pglite/dist/index.js node scripts/migrations/verifierMigrationTachesPersonnes.mjs
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_PATH).href);
const RACINE = path.resolve(import.meta.dirname, "../..");
const MIGRATION = "20261223_taches_personnes_dependances.sql";
const NOUVELLES = ["task_people", "task_dependencies"];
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
const migrations = readdirSync(path.join(RACINE, "supabase/migrations")).filter((n) => n.endsWith(".sql") && n <= MIGRATION).sort();
assert.equal(migrations.at(-1), MIGRATION, "migration introuvable");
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
const creer = async (org, donnees) => (await service(`select taches_creer('${org}', 'client', '${A}', ${j(donnees)}) id`))[0].id;
const modifier = (org, t, donnees) => service(`select taches_modifier('${org}', 'client', '${A}', '${t}', ${j(donnees)})`);
const personne = async (org, donnees) => (await service(`select taches_personne_creer('${org}', 'client', '${A}', ${j(donnees)}) id`))[0].id;
const lier = (org, t, pred) => service(`select taches_dependance_ajouter('${org}', 'client', '${A}', '${t}', '${pred}')`);
const delier = (org, t, pred) => service(`select taches_dependance_supprimer('${org}', 'client', '${A}', '${t}', '${pred}')`);
const evenements = async (t) => (await db.query(`select kind, details from task_events where task_id = '${t}' order by id`)).rows;

// ---------------------------------------------------------------------------------------------
// 1. Données existantes (créées avec 20261222), puis migration deux fois : existant intact
// ---------------------------------------------------------------------------------------------
const ancienne = await creer(sA, { title: "Tâche d'avant", assignee: "novanta", due_date: "2026-12-31" });
await service(`select taches_checklist_ajouter('${sA}', 'client', '${A}', '${ancienne}', 'Élément')`);
const exclues = [...NOUVELLES].map((t) => `'${t}'`).join(", ");
const instantane = async () => ({
  colonnes: (await db.query(`select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema in ('public','auth') and table_name not in (${exclues}) and not (table_name = 'tasks' and column_name = 'assignee_person_id') order by 1, 2`)).rows,
  fonctions: (await db.query(`select p.proname, pg_get_function_identity_arguments(p.oid) args, md5(pg_get_functiondef(p.oid)) def, p.proacl::text acl from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public','auth') and p.proname not in ('taches_creer', 'taches_modifier') and p.proname not like 'taches\\_personne%' and p.proname not like 'taches\\_dependance%' and p.prokind = 'f' order by 1, 2`)).rows,
  policies: (await db.query(`select tablename, policyname, cmd, qual, with_check from pg_policies order by 1, 2`)).rows,
  triggers: (await db.query(`select c.relname, t.tgname, md5(pg_get_triggerdef(t.oid)) def from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and c.relname not in (${exclues}) order by 1, 2`)).rows,
  droits: (await db.query(`select table_name, grantee, privilege_type from information_schema.role_table_grants where table_schema = 'public' and table_name not in (${exclues}) order by 1, 2, 3`)).rows,
  contraintes: (await db.query(`select conrelid::regclass::text rel, conname, pg_get_constraintdef(oid) def from pg_constraint where connamespace = 'public'::regnamespace and conrelid::regclass::text not in (${exclues}) and conname not in ('task_events_kind_check', 'tasks_responsable') order by 1, 2`)).rows,
  donnees: (await db.query(`select id, title, status, assignee, due_date, position from tasks order by id`)).rows,
  historique: (await db.query(`select id, task_id, kind, details from task_events order by id`)).rows,
});
const avant = await instantane();
const sansCommentaires = lire(`supabase/migrations/${MIGRATION}`).replace(/--[^\n]*/g, "");
assert.ok(!/(^|;)\s*alter\s+table\s+(public\.)?(action_|companies|organization_modules|auth)/im.test(sansCommentaires), "aucune table hors Tâches modifiée");
assert.ok(!/auth\.users|organization_members|user_roles/i.test(sansCommentaires), "comptes et permissions non touchés");
await db.exec(lire(`supabase/migrations/${MIGRATION}`));
await db.exec(lire(`supabase/migrations/${MIGRATION}`));
ok("migration appliquée deux fois sans erreur (idempotente)");
assert.deepEqual(await instantane(), avant);
ok("existant intact : colonnes, fonctions (hors creer / modifier), politiques, triggers, droits, contraintes, tâches et historique");

const kind = (await db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'task_events_kind_check'`)).rows[0].d;
for (const k of ["creation", "chantier_supprime", "commentaire_suppression", "dependance_ajout", "dependance_suppression"]) assert.ok(kind.includes(`'${k}'`), k);
ok("types d'événement : anciens conservés, dépendances ajoutés");

// ---------------------------------------------------------------------------------------------
// 2. Fermeture au navigateur
// ---------------------------------------------------------------------------------------------
for (const role of ["anon", "authenticated"]) {
  for (const t of NOUVELLES) await refuse(en(role, `select * from ${t}`, A), "permission denied");
  await refuse(en(role, `select taches_personne_creer('${sA}', 'client', '${A}', '{}'::jsonb)`, A), "permission denied");
  await refuse(en(role, `select taches_dependance_ajouter('${sA}', 'client', '${A}', '${ancienne}', '${ancienne}')`, A), "permission denied");
}
ok("anon et authenticated : ni lecture des personnes ou dépendances, ni exécution des fonctions");

// ---------------------------------------------------------------------------------------------
// 3. Personnes
// ---------------------------------------------------------------------------------------------
const marie = await personne(sA, { first_name: " Marie ", last_name: "Durand", initials: "md", color: "#0f766e" });
const paul = await personne(sA, { first_name: "Paul", initials: "P", color: "#1d4ed8" });
const pB = await personne(sB, { first_name: "Bob", last_name: "B", initials: "BB", color: "#334155" });
const lu = (await db.query(`select first_name, last_name, initials from task_people where id = '${marie}'`)).rows[0];
assert.deepEqual(lu, { first_name: "Marie", last_name: "Durand", initials: "MD" });
await code(personne(sA, { first_name: "X", initials: "X", color: "#ff0000" }), "23514");
await code(personne(sA, { first_name: "  ", initials: "X", color: "#0f766e" }), "23514");
await code(personne(sA, { first_name: "X", initials: "ABCD", color: "#0f766e" }), "23514");
await code(personne(sA, { first_name: "X", initials: "X", color: "#0f766e", email: "x@y" }), "22023");
ok("personnes : création, nettoyage (espaces, initiales en majuscules), couleur, longueurs, champ inconnu refusés");

await service(`select taches_personne_modifier('${sA}', 'client', '${A}', '${paul}', ${j({ last_name: "Martin", initials: "PM" })})`);
assert.equal((await db.query(`select initials from task_people where id = '${paul}'`)).rows[0].initials, "PM");
await code(service(`select taches_personne_modifier('${sA}', 'client', '${A}', '${pB}', ${j({ first_name: "Pirate" })})`), "P0002");
await code(service(`select taches_personne_archiver('${sA}', 'client', '${A}', '${pB}', true)`), "P0002");
assert.equal((await db.query(`select first_name from task_people where id = '${pB}'`)).rows[0].first_name, "Bob");
ok("personnes : modification ; une société n'atteint pas les personnes d'une autre (404)");

// ---------------------------------------------------------------------------------------------
// 4. Responsable des tâches
// ---------------------------------------------------------------------------------------------
const t1 = await creer(sA, { title: "Récupérer la balance comptable", assignee_person_id: marie, start_date: "2027-01-04", due_date: "2027-01-06" });
assert.equal((await db.query(`select assignee_person_id from tasks where id = '${t1}'`)).rows[0].assignee_person_id, marie);
await code(creer(sA, { title: "x", assignee_person_id: pB }), "22023");
await code(creer(sA, { title: "x", assignee: "client" }), "22023");
await modifier(sA, t1, { assignee_person_id: paul });
await modifier(sA, t1, { assignee_person_id: null });
await modifier(sA, t1, { assignee_person_id: marie });
const modifs = (await evenements(t1)).filter((e) => e.kind === "modification");
assert.equal(modifs.length, 3);
assert.deepEqual(modifs[0].details.champs, ["assignee_person_id"]);
assert.equal(modifs[0].details.avant.assignee_person_id, marie);
assert.equal(modifs[1].details.apres.assignee_person_id, null);
ok("responsable : attribution, changement, retrait tracés ; personne d'une autre société et ancienne clé « assignee » refusées");

await service(`select taches_personne_archiver('${sA}', 'client', '${A}', '${paul}', true)`);
await code(modifier(sA, t1, { assignee_person_id: paul }), "55000");
await service(`select taches_personne_archiver('${sA}', 'client', '${A}', '${marie}', true)`);
assert.equal((await db.query(`select assignee_person_id from tasks where id = '${t1}'`)).rows[0].assignee_person_id, marie);
await modifier(sA, t1, { title: "Récupérer la balance" });
await service(`select taches_personne_archiver('${sA}', 'client', '${A}', '${marie}', false)`);
await refuse(db.query(`update tasks set assignee_person_id = '${pB}' where id = '${t1}'`), "foreign key|violates");
ok("archivage d'une personne : plus attribuable, ses tâches la gardent ; désarchivage ; lien inter-sociétés refusé par la base");

// ---------------------------------------------------------------------------------------------
// 5. Dépendances
// ---------------------------------------------------------------------------------------------
const t2 = await creer(sA, { title: "Construire le reporting" });
const t3 = await creer(sA, { title: "Présenter le reporting au dirigeant" });
const tB = await creer(sB, { title: "Tâche de B" });
await lier(sA, t2, t1);
await lier(sA, t3, t2);
await lier(sA, t3, t1);
await lier(sA, t3, t1);
assert.equal((await db.query(`select count(*)::int n from task_dependencies`)).rows[0].n, 3);
ok("dépendances : plusieurs prédécesseurs ; doublon ignoré sans erreur");

await code(lier(sA, t1, t3), "55000");
await code(lier(sA, t1, t2), "55000");
await code(lier(sA, t2, t3), "55000");
await code(lier(sA, t1, t1), "22023");
await refuse(db.query(`insert into task_dependencies (predecessor_id, successor_id, organization_id) values ('${t1}', '${t1}', '${sA}')`), "check");
ok("dépendances circulaires refusées (directes et indirectes), y compris d'une tâche vers elle-même");

await code(lier(sA, t3, tB), "22023");
await code(lier(sB, tB, t1), "22023");
await code(lier(sB, t3, tB), "P0002");
await refuse(db.query(`insert into task_dependencies (predecessor_id, successor_id, organization_id) values ('${tB}', '${t3}', '${sA}')`), "foreign key|violates");
ok("accès croisé : aucune dépendance entre sociétés (fonctions et base)");

const e3 = (await evenements(t3)).filter((e) => e.kind === "dependance_ajout");
const e1 = (await evenements(t1)).filter((e) => e.kind === "dependance_ajout");
assert.equal(e3.length, 2);
assert.deepEqual([e3[0].details.sens, e3[0].details.titre], ["predecesseur", "Construire le reporting"]);
assert.ok(e1.every((e) => e.details.sens === "successeur"));
await delier(sA, t3, t1);
await code(delier(sA, t3, t1), "P0002");
assert.equal((await evenements(t3)).filter((e) => e.kind === "dependance_suppression").length, 1);
assert.equal((await evenements(t1)).filter((e) => e.kind === "dependance_suppression").length, 1);
await lier(sA, t3, t1);
ok("dépendances : ajout et suppression tracés des deux côtés ; suppression d'un lien absent : 404");

await service(`select taches_archiver('${sA}', 'client', '${A}', '${t2}', true)`);
await code(lier(sA, t2, ancienne), "55000");
await code(lier(sA, ancienne, t2), "55000");
assert.equal((await db.query(`select count(*)::int n from task_dependencies where successor_id = '${t3}'`)).rows[0].n, 2);
await service(`select taches_archiver('${sA}', 'client', '${A}', '${t2}', false)`);
ok("tâche archivée : ni nouveau lien, liens existants conservés");

// ---------------------------------------------------------------------------------------------
// 6. Suppression d'une société
// ---------------------------------------------------------------------------------------------
await lier(sB, tB, (await creer(sB, { title: "Avant B" })));
await modifier(sB, tB, { assignee_person_id: pB });
await db.exec(`delete from companies where id = '${sB}'`);
for (const t of [...NOUVELLES, "tasks"]) assert.equal((await db.query(`select count(*)::int n from ${t} where organization_id = '${sB}'`)).rows[0].n, 0);
assert.equal((await db.query(`select count(*)::int n from task_dependencies where organization_id = '${sA}'`)).rows[0].n, 3);
assert.equal((await db.query(`select count(*)::int n from task_people where organization_id = '${sA}'`)).rows[0].n, 2);
ok("suppression d'une société : ses personnes, tâches et dépendances partent ; les autres sociétés intactes");

// Requête de contrôle remise avec la migration.
const CONTROLE = `select
  (select count(*) from information_schema.tables where table_schema = 'public' and table_name in ('task_people', 'task_dependencies'))::int as tables,
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'tasks' and column_name = 'assignee_person_id')::int as colonne_responsable,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'taches\\_%')::int as fonctions,
  (select bool_and(relrowsecurity) from pg_class where oid in ('public.task_people'::regclass, 'public.task_dependencies'::regclass)) as rls,
  (select count(*) from pg_policies where tablename in ('task_people', 'task_dependencies'))::int as policies,
  has_table_privilege('authenticated', 'public.task_people', 'select') as navigateur_lit,
  has_function_privilege('authenticated', 'public.taches_dependance_ajouter(uuid, text, uuid, uuid, uuid)', 'execute') as navigateur_ecrit,
  has_function_privilege('service_role', 'public.taches_dependance_ajouter(uuid, text, uuid, uuid, uuid)', 'execute') as serveur_ecrit;`;
assert.deepEqual((await db.query(CONTROLE)).rows[0], { tables: 2, colonne_responsable: 1, fonctions: 29, rls: true, policies: 0, navigateur_lit: false, navigateur_ecrit: false, serveur_ecrit: true });
ok("requête de contrôle : 2 | 1 | 29 | true | 0 | false | false | true");

console.log(`\nMigration ${MIGRATION} : toutes les vérifications passent.`);
