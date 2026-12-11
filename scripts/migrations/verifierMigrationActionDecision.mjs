// Vérifie la migration 20261217_action_decisions.sql (Action · Décision) sur un Postgres local jetable
// (PGlite, en mémoire) : aucune base distante n'est contactée. PGlite n'est pas une dépendance du projet :
//   PGLITE_PATH=/chemin/vers/node_modules/@electric-sql/pglite/dist/index.js node scripts/migrations/verifierMigrationActionDecision.mjs
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_PATH).href);
const RACINE = path.resolve(import.meta.dirname, "../..");
const MIGRATION = "20261217_action_decisions.sql";
const db = new PGlite();
const ok = (m) => console.log(`  ✔ ${m}`);
const lire = (f) => readFileSync(path.join(RACINE, f), "utf8").replace(/create extension if not exists "pgcrypto";/gi, "");
process.on("uncaughtException", (e) => {
  console.error(`ÉCHEC : ${String(e?.message ?? e).slice(0, 400)}`);
  process.exit(1);
});
process.on("unhandledRejection", (e) => {
  console.error(`ÉCHEC : ${String(e?.message ?? e).slice(0, 400)}`);
  process.exit(1);
});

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
const migrations = readdirSync(path.join(RACINE, "supabase/migrations")).filter((n) => n.endsWith(".sql")).sort();
assert.equal(migrations.at(-1), MIGRATION, "la migration Décision doit être la dernière");
for (const nom of migrations.slice(0, -1)) {
  try {
    await db.exec(lire(`supabase/migrations/${nom}`));
  } catch (e) {
    throw new Error(`${nom} : ${e.message}`);
  }
}
ok(`${migrations.length - 1} migrations existantes appliquées, dans l'ordre`);

// Témoins : deux sociétés (A, B) avec le module Passé, une société C sans.
const A = "11111111-1111-1111-1111-111111111111";
const B = "22222222-2222-2222-2222-222222222222";
const C = "33333333-3333-3333-3333-333333333333";
await db.exec(`insert into auth.users (id, email) values ('${A}', 'a@test.local'), ('${B}', 'b@test.local'), ('${C}', 'c@test.local')`);
const societe = async (owner, nom, passe) => {
  const id = (await db.query(`insert into companies (owner_id, name, access_enabled) values ('${owner}', '${nom}', true) returning id`)).rows[0].id;
  if (passe) await db.exec(`insert into organization_modules (organization_id, module_key, enabled) values ('${id}', 'past', true)`);
  return id;
};
const sA = await societe(A, "Société A", true);
const sB = await societe(B, "Société B", true);
const sC = await societe(C, "Société C", false);
// Un chantier compte exactement 3 indicateurs (trigger différé) : chantier et indicateurs dans une transaction.
const chantier = async (org, statut = "active") => {
  const id = crypto.randomUUID();
  await db.exec(`begin;
    insert into action_initiatives (id, organization_id, title, change_description, period_type, start_date, end_date, status, completed_at, closing_snapshot)
    values ('${id}', '${org}', 'Restaurer la rentabilité', 'Hausse de prix', 'month', '2026-12-01', '2027-05-31', 'active', null, null);
    insert into action_initiative_kpis (initiative_id, organization_id, position, kpi_key, direction, reference_origin, target_value) values
      ('${id}', '${org}', 1, 'encaissements', 'up', 'none', 100000),
      ('${id}', '${org}', 2, 'taux_marge_contributive', 'up', 'none', 25),
      ('${id}', '${org}', 3, 'ebitda', 'up', 'none', 10000);
    commit;`);
  // Clôture comme l'application : photographie posée, puis lecture seule.
  if (statut === "completed") await db.exec(`update action_initiatives set status = 'completed', completed_at = now(), closing_snapshot = '{"version":1}' where id = '${id}'`);
  return id;
};
const chA = await chantier(sA);

const instantane = async () => ({
  colonnes: (await db.query(`select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema in ('public','auth') and table_name <> 'action_decisions' order by 1, 2`)).rows,
  fonctions: (await db.query(`select p.proname, pg_get_function_identity_arguments(p.oid) args, md5(pg_get_functiondef(p.oid)) def, p.proacl::text acl from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public','auth') and p.proname <> 'action_proteger_decision' and p.prokind = 'f' order by 1, 2`)).rows,
  policies: (await db.query(`select tablename, policyname, cmd, qual, with_check from pg_policies where tablename <> 'action_decisions' order by 1, 2`)).rows,
  triggers: (await db.query(`select c.relname, t.tgname, md5(pg_get_triggerdef(t.oid)) def from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and c.relname <> 'action_decisions' order by 1, 2`)).rows,
  droits: (await db.query(`select table_name, grantee, privilege_type from information_schema.role_table_grants where table_schema = 'public' and table_name <> 'action_decisions' order by 1, 2, 3`)).rows,
  contraintes: (await db.query(`select conrelid::regclass::text rel, conname, pg_get_constraintdef(oid) def from pg_constraint where connamespace = 'public'::regnamespace and conrelid::regclass::text <> 'action_decisions' order by 1, 2`)).rows,
  donnees: (await db.query(`select (select count(*) from companies)::int societes, (select count(*) from action_initiatives)::int chantiers`)).rows,
});
const avant = await instantane();

// pg_safeupdate (Supabase) refuse UPDATE / DELETE sans WHERE : la migration n'en contient aucun.
const sansCommentaires = lire(`supabase/migrations/${MIGRATION}`).replace(/--[^\n]*/g, "");
assert.ok(!/^\s*(update|delete\s+from)\s/im.test(sansCommentaires), "aucun UPDATE / DELETE de données");
await db.exec(lire(`supabase/migrations/${MIGRATION}`));
await db.exec(lire(`supabase/migrations/${MIGRATION}`));
ok("migration appliquée deux fois sans erreur (idempotente), sans UPDATE ni DELETE de données");
assert.deepEqual(await instantane(), avant);
ok("existant intact : colonnes, fonctions, politiques, triggers, droits, contraintes, données");

// Exécution sous l'identité d'un utilisateur connecté (rôle authenticated + auth.uid()).
const en = async (uid, sql) => {
  await db.exec(`select set_config('test.uid', '${uid}', false); set role authenticated;`);
  try {
    return (await db.query(sql)).rows;
  } finally {
    await db.exec(`reset role;`);
  }
};
const refuse = async (uid, sql, motif) => {
  await assert.rejects(en(uid, sql), motif ? new RegExp(motif) : undefined);
};

// Brouillon avant lancement, puis un seul brouillon par cible.
const [b1] = await en(A, `insert into action_decisions (organization_id, dossier) values ('${sA}', '{"version":1}') returning id, created_by, status`);
assert.equal(b1.created_by, A);
await refuse(A, `insert into action_decisions (organization_id) values ('${sA}')`, "duplicate|unique");
ok("brouillon créé (créateur = auth.uid()) ; un seul brouillon « avant lancement » par société");
await refuse(A, `insert into action_decisions (organization_id, status, snapshot, validated_at) values ('${sA}', 'validated', '{}', now())`, "préparation");
ok("une décision s'insère toujours en préparation (pas de validée fabriquée)");

// Isolation : B ne voit, ne modifie ni ne crée rien chez A ; C (sans module Passé) rien chez elle.
assert.equal((await en(B, `select id from action_decisions`)).length, 0);
assert.equal((await en(B, `update action_decisions set dossier = '{"x":1}' where id = '${b1.id}' returning id`)).length, 0);
await refuse(B, `insert into action_decisions (organization_id) values ('${sA}')`, "row-level security");
await refuse(C, `insert into action_decisions (organization_id) values ('${sC}')`, "row-level security");
assert.equal((await en("44444444-4444-4444-4444-444444444444", `select id from action_decisions`)).length, 0);
await refuse(B, `insert into action_decisions (organization_id, initiative_id) values ('${sB}', '${chA}')`, "autre organisation");
ok("isolation : autre société, société sans module Passé, utilisateur inconnu ; pas de rattachement croisé");
assert.equal((await db.query(`select has_table_privilege('anon', 'action_decisions', 'select') s`)).rows[0].s, false);
ok("aucun droit pour anon");

// Validation : heure et décideur posés par la base, pas par le navigateur.
await en(A, `update action_decisions set dossier = '{"version":1,"elements":[1]}' where id = '${b1.id}'`);
const [v] = await en(
  A,
  `update action_decisions set status = 'validated', snapshot = '{"version":1,"valeur":85000}', validated_at = '2001-01-01', validated_by = '${B}' where id = '${b1.id}' and status = 'draft' returning validated_at, validated_by`,
);
assert.equal(v.validated_by, A);
assert.ok(new Date(v.validated_at).getFullYear() > 2001);
ok("validation : validated_at = heure du serveur, validated_by = auth.uid() (valeurs du client ignorées)");
await refuse(A, `update action_decisions set status = 'draft', snapshot = null, validated_at = null where id = '${b1.id}'`);
ok("contrainte : une version validée sans photographie, ou un brouillon avec, est impossible");

// Figée : aucune modification, aucune suppression.
for (const set of [`snapshot = '{"valeur":1}'`, `dossier = '{}'`, `status = 'draft'`, `validated_at = now()`, `revises_id = gen_random_uuid()`]) {
  await refuse(A, `update action_decisions set ${set} where id = '${b1.id}'`, "figée|validation");
}
assert.equal((await en(A, `delete from action_decisions where id = '${b1.id}' returning id`)).length, 0);
assert.equal((await db.query(`select snapshot->>'valeur' v from action_decisions where id = '${b1.id}'`)).rows[0].v, "85000");
ok("décision validée : photographie, dossier, statut, date, révision non modifiables ; non supprimable");

// Rattachement au chantier lancé ensuite (seule exception), une fois.
await en(A, `update action_decisions set initiative_id = '${chA}' where id = '${b1.id}' and initiative_id is null`);
await refuse(A, `update action_decisions set initiative_id = gen_random_uuid() where id = '${b1.id}'`, "figée");
ok("rattachement d'une décision validée au chantier lancé : permis une fois, puis figé");

// Révision : nouvelle version, l'originale intacte.
const [r] = await en(A, `insert into action_decisions (organization_id, initiative_id, revises_id, dossier) values ('${sA}', '${chA}', '${b1.id}', '{"version":1}') returning id`);
await en(A, `update action_decisions set status = 'validated', snapshot = '{"version":1,"valeur":90000}' where id = '${r.id}'`);
const versions = await en(A, `select id, snapshot->>'valeur' v from action_decisions where organization_id = '${sA}' order by created_at, id`);
assert.equal(versions.length, 2);
assert.equal((await db.query(`select snapshot->>'valeur' v from action_decisions where id = '${b1.id}'`)).rows[0].v, "85000");
ok("révision = nouvelle version validée ; la version d'origine est conservée telle quelle");

// Brouillon abandonné : supprimable.
const [b2] = await en(A, `insert into action_decisions (organization_id) values ('${sA}') returning id`);
assert.equal((await en(A, `delete from action_decisions where id = '${b2.id}' returning id`)).length, 1);
ok("un brouillon s'abandonne (DELETE limité aux brouillons)");

// Chantier clôturé : plus de brouillon ; suppression du chantier clôturé et de la société : cascades.
await db.exec(`update action_initiatives set status = 'completed', completed_at = now(), closing_snapshot = '{"version":1}' where id = '${chA}'`);
const chClos = chA;
await refuse(A, `insert into action_decisions (organization_id, initiative_id) values ('${sA}', '${chClos}')`, "clôturé");
ok("un chantier clôturé ne reçoit plus de dossier en préparation");
await db.exec(`insert into action_decisions (organization_id) values ('${sA}')`);
await db.exec(`update action_decisions set status = 'validated', snapshot = '{}' where organization_id = '${sA}' and status = 'draft'`);
await db.exec(`update action_decisions set initiative_id = '${chClos}' where organization_id = '${sA}' and initiative_id is null`);
assert.equal((await en(A, `select action_supprimer_chantier('${sA}', '${chClos}') r`))[0].r, "supprime");
assert.equal((await db.query(`select count(*)::int n from action_decisions where initiative_id = '${chClos}'`)).rows[0].n, 0);
ok("suppression d'un chantier clôturé (action_supprimer_chantier) : ses dossiers suivent");
await db.exec(`delete from companies where id = '${sA}'`);
assert.equal((await db.query(`select count(*)::int n from action_decisions`)).rows[0].n, 0);
ok("suppression d'une société : ses dossiers suivent (cascade)");

console.log("Migration Action · Décision vérifiée.");
