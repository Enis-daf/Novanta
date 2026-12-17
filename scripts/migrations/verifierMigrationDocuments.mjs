// Vérifie la migration 20261224_documents.sql (bibliothèque documentaire, liens tâche ↔ document)
// sur un Postgres local jetable (PGlite, en mémoire) : aucune base distante n'est contactée.
//   PGLITE_PATH=/chemin/vers/node_modules/@electric-sql/pglite/dist/index.js node scripts/migrations/verifierMigrationDocuments.mjs
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_PATH).href);
const RACINE = path.resolve(import.meta.dirname, "../..");
const MIGRATION = "20261224_documents.sql";
const NOUVELLES = ["document_libraries", "document_folders", "documents", "task_documents", "document_events"];
const db = new PGlite();
const ok = (m) => console.log(`  ✔ ${m}`);
const lire = (f) => readFileSync(path.join(RACINE, f), "utf8").replace(/create extension if not exists "pgcrypto";/gi, "");
const echec = (e) => {
  console.error(`ÉCHEC : ${String(e?.message ?? e).slice(0, 600)}`);
  process.exit(1);
};
process.on("uncaughtException", echec);
process.on("unhandledRejection", echec);

// Rôles et droits par défaut de Supabase ; schéma storage réduit à la table des espaces.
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
  create schema storage;
  create table storage.buckets (id text primary key, name text not null, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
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
const q = (v) => (v === null ? "null" : `'${String(v).replace(/'/g, "''")}'`);
const j = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;
const SHA = "a".repeat(64);
const creerTache = async (org, titre) => (await service(`select taches_creer('${org}', 'client', '${A}', ${j({ title: titre })}) id`))[0].id;
const dossier = async (org, parent, nom, kind = "client", user = A) =>
  (await service(`select documents_dossier_creer('${org}', '${kind}', '${user}', ${q(parent)}, ${q(nom)}) id`))[0].id;
const ouvrir = async (org, dossierId, nom, ext, taille = 1000, kind = "client", user = A) =>
  (await service(`select documents_depot_ouvrir('${org}', '${kind}', '${user}', ${q(dossierId)}, ${q(nom)}, ${q(ext)}, ${taille}) r`))[0].r;
const confirmer = (org, doc, taille = 1000) => service(`select documents_depot_confirmer('${org}', 'client', '${A}', '${doc}', ${taille}, '${SHA}')`);
const deposer = async (org, dossierId, nom, ext, kind = "client", user = A) => {
  const r = await ouvrir(org, dossierId, nom, ext, 1000, kind, user);
  await confirmer(org, r.id);
  return r.id;
};
const evenements = async (doc) => (await db.query(`select kind, actor_kind, details from document_events where document_id = '${doc}' order by id`)).rows.map((e) => e.kind);

// ---------------------------------------------------------------------------------------------
// 1. Données existantes, migration appliquée deux fois : existant intact
// ---------------------------------------------------------------------------------------------
const tacheAvant = await creerTache(sA, "Tâche d'avant");
const exclues = NOUVELLES.map((t) => `'${t}'`).join(", ");
const instantane = async () => ({
  colonnes: (await db.query(`select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema in ('public','auth') and table_name not in (${exclues}) order by 1, 2`)).rows,
  fonctions: (await db.query(`select p.proname, pg_get_function_identity_arguments(p.oid) args, md5(pg_get_functiondef(p.oid)) def, p.proacl::text acl from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public','auth') and p.proname not like 'documents\\_%' and p.prokind = 'f' order by 1, 2`)).rows,
  policies: (await db.query(`select tablename, policyname, cmd, qual, with_check from pg_policies order by 1, 2`)).rows,
  triggers: (await db.query(`select c.relname, t.tgname, md5(pg_get_triggerdef(t.oid)) def from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and c.relname not in (${exclues}) order by 1, 2`)).rows,
  droits: (await db.query(`select table_name, grantee, privilege_type from information_schema.role_table_grants where table_schema = 'public' and table_name not in (${exclues}) order by 1, 2, 3`)).rows,
  contraintes: (await db.query(`select conrelid::regclass::text rel, conname, pg_get_constraintdef(oid) def from pg_constraint where connamespace = 'public'::regnamespace and conrelid::regclass::text not in (${exclues}) and conname <> 'task_events_kind_check' order by 1, 2`)).rows,
  taches: (await db.query(`select id, title, status, position from tasks order by id`)).rows,
  historique: (await db.query(`select id, task_id, kind, details from task_events order by id`)).rows,
});
const avant = await instantane();
const sansCommentaires = lire(`supabase/migrations/${MIGRATION}`).replace(/--[^\n]*/g, "");
assert.ok(!/(^|;)\s*alter\s+table\s+(public\.)?(action_|companies|organization_modules|tasks\b|task_people|task_dependencies|task_checklist|task_comments|auth)/im.test(sansCommentaires), "aucune table existante modifiée (hors contrainte d'historique des tâches)");
assert.ok(!/auth\.users|organization_members|user_roles|storage\.objects/i.test(sansCommentaires), "comptes, permissions et objets de stockage non touchés");
await db.exec(lire(`supabase/migrations/${MIGRATION}`));
await db.exec(lire(`supabase/migrations/${MIGRATION}`));
ok("migration appliquée deux fois sans erreur (idempotente)");
assert.deepEqual(await instantane(), avant);
ok("existant intact : colonnes, fonctions, politiques, triggers, droits, contraintes, tâches et historique");

const kind = (await db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'task_events_kind_check'`)).rows[0].d;
for (const k of ["creation", "chantier_supprime", "dependance_ajout", "document_ajout", "document_retrait"]) assert.ok(kind.includes(`'${k}'`), k);
ok("historique des tâches : anciens types conservés, document associé / retiré ajoutés");

const bucket = (await db.query(`select * from storage.buckets where id = 'documents'`)).rows;
assert.equal(bucket.length, 1);
assert.equal(bucket[0].public, false);
assert.equal(Number(bucket[0].file_size_limit), 26214400);
assert.equal(bucket[0].allowed_mime_types.length, 7);
assert.ok(!bucket[0].allowed_mime_types.some((m) => /svg|html|macro|ms-excel|msword/i.test(m)));
ok("espace de stockage « documents » : privé, 25 Mo, 7 types MIME (ni SVG, ni HTML, ni anciens formats)");

// ---------------------------------------------------------------------------------------------
// 2. Fermeture au navigateur
// ---------------------------------------------------------------------------------------------
for (const role of ["anon", "authenticated"]) {
  for (const t of NOUVELLES) {
    await refuse(en(role, `select * from ${t}`, A), "permission denied");
    await refuse(en(role, `delete from ${t}`, A), "permission denied");
  }
  await refuse(en(role, `select documents_initialiser('${sA}')`, A), "permission denied");
  await refuse(en(role, `select documents_dossier_creer('${sA}', 'client', '${A}', null, 'X')`, A), "permission denied");
  await refuse(en(role, `select documents_depot_ouvrir('${sA}', 'client', '${A}', null, 'a.pdf', 'pdf', 10)`, A), "permission denied");
  await refuse(en(role, `select documents_consulter('${sA}', 'client', '${A}', '${A}', 'apercu')`, A), "permission denied");
  await refuse(en(role, `select * from documents_a_purger(10)`, A), "permission denied");
}
ok("anon et authenticated : ni lecture, ni écriture des tables, ni exécution des fonctions");

// ---------------------------------------------------------------------------------------------
// 3. Bibliothèque : dossiers proposés, une seule fois
// ---------------------------------------------------------------------------------------------
assert.equal((await service(`select documents_initialiser('${sA}') r`))[0].r, true);
assert.equal((await service(`select documents_initialiser('${sA}') r`))[0].r, false);
const racine = async (org) => (await db.query(`select name from document_folders where organization_id = '${org}' and parent_id is null order by position, name`)).rows.map((r) => r.name);
assert.deepEqual(await racine(sA), [
  "Stratégie & Business Plan",
  "Budgets & Prévisionnels",
  "Reporting & Pilotage",
  "Comptabilité & Fiscalité",
  "Financements",
  "Juridique & Corporate",
  "Process & Organisation",
]);
assert.deepEqual(await racine(sB), []);
const idDossier = async (org, nom) => (await db.query(`select id from document_folders where organization_id = '${org}' and name = '${nom.replace(/'/g, "''")}'`)).rows[0].id;
const compta = await idDossier(sA, "Comptabilité & Fiscalité");
await service(`select documents_dossier_renommer('${sA}', 'client', '${A}', '${await idDossier(sA, "Financements")}', 'Banques & financements')`);
await service(`select documents_dossier_supprimer('${sA}', 'client', '${A}', '${await idDossier(sA, "Process & Organisation")}')`);
await service(`select documents_initialiser('${sA}')`);
assert.equal((await racine(sA)).length, 6);
assert.ok((await racine(sA)).includes("Banques & financements") && !(await racine(sA)).includes("Financements"));
ok("7 dossiers proposés à la première ouverture ; renommés ou supprimés, ils ne réapparaissent pas");

// ---------------------------------------------------------------------------------------------
// 4. Dossiers : sous-dossiers, noms, cloisonnement, suppression d'un dossier vide seulement
// ---------------------------------------------------------------------------------------------
const tva = await dossier(sA, compta, "  TVA 2026  ");
assert.equal((await db.query(`select name, parent_id from document_folders where id = '${tva}'`)).rows[0].name, "TVA 2026");
await code(dossier(sA, compta, "tva 2026"), "55000");
await dossier(sA, null, "TVA 2026"); // même nom, autre emplacement : accepté
await code(dossier(sA, null, "   "), "22023");
await code(dossier(sA, null, "x".repeat(121)), "22023");
const dossierB = await dossier(sB, null, "Chez B");
await code(dossier(sA, dossierB, "Intrus"), "P0002");
await code(service(`select documents_dossier_renommer('${sA}', 'client', '${A}', '${dossierB}', 'Volé')`), "P0002");
await code(service(`select documents_dossier_supprimer('${sA}', 'client', '${A}', '${dossierB}')`), "P0002");
const liasse = await dossier(sA, compta, "Liasse");
await code(service(`select documents_dossier_renommer('${sA}', 'client', '${A}', '${tva}', 'LIASSE')`), "55000");
const sous = await dossier(sA, tva, "Déclarations");
await code(service(`select documents_dossier_supprimer('${sA}', 'client', '${A}', '${tva}')`), "55000");
await code(dossier(sA, null, "X", "systeme", A), "22023");
ok("sous-dossiers, noms rognés et uniques par emplacement (casse ignorée), aucun accès au dossier d'une autre société");

// ---------------------------------------------------------------------------------------------
// 5. Dépôt : contrôles, chemin généré, confirmation, refus
// ---------------------------------------------------------------------------------------------
await code(ouvrir(sA, null, "virus.exe", "exe"), "22023");
await code(ouvrir(sA, null, "page.html", "html"), "22023");
await code(ouvrir(sA, null, "macro.xlsm", "xlsm"), "22023");
await code(ouvrir(sA, null, "vide.pdf", "pdf", 0), "22023");
await code(ouvrir(sA, null, "lourd.pdf", "pdf", 26214401), "22023");
await code(ouvrir(sA, dossierB, "ailleurs.pdf", "pdf"), "P0002");
const depot = await ouvrir(sA, sous, "Déclaration T4", "pdf", 5000);
assert.equal(depot.chemin, `${sA}/${depot.id}`);
assert.equal(depot.mime, "application/pdf");
let ligne = (await db.query(`select name, status, storage_path from documents where id = '${depot.id}'`)).rows[0];
assert.equal(ligne.name, "Déclaration T4.pdf");
assert.equal(ligne.status, "pending");
await code(service(`select documents_consulter('${sA}', 'client', '${A}', '${depot.id}', 'telechargement')`), "P0002");
await code(service(`select documents_renommer('${sA}', 'client', '${A}', '${depot.id}', 'Autre')`), "P0002");
await code(service(`select documents_depot_confirmer('${sB}', 'client', '${B}', '${depot.id}', 5000, '${SHA}')`), "P0002");
await code(service(`select documents_depot_confirmer('${sA}', 'client', '${A}', '${depot.id}', 5000, 'pas-une-empreinte')`), "22023");
await confirmer(sA, depot.id, 4800);
ligne = (await db.query(`select status, size_bytes, sha256, available_at from documents where id = '${depot.id}'`)).rows[0];
assert.equal(ligne.status, "available");
assert.equal(Number(ligne.size_bytes), 4800);
await code(confirmer(sA, depot.id), "P0002");
const photo = await ouvrir(sA, null, "Photo.JPEG", "jpg");
assert.equal((await db.query(`select name from documents where id = '${photo.id}'`)).rows[0].name, "Photo.JPEG");
const refuse1 = await ouvrir(sA, null, "faux.pdf", "pdf");
assert.equal((await service(`select documents_depot_refuser('${sA}', 'client', '${A}', '${refuse1.id}', 'Signature PDF absente') r`))[0].r, refuse1.chemin);
assert.equal((await db.query(`select count(*)::int n from documents where id = '${refuse1.id}'`)).rows[0].n, 0);
assert.deepEqual(await evenements(refuse1.id), ["depot", "refus"]);
await code(service(`select documents_depot_refuser('${sA}', 'client', '${A}', '${depot.id}', 'trop tard')`), "P0002");
ok("dépôt : formats, taille (1 o – 25 Mo), dossier de la société, chemin {société}/{document}, extension ajoutée au nom, confirmation unique, refus tracé");

// ---------------------------------------------------------------------------------------------
// 6. Renommage, déplacement, consultation
// ---------------------------------------------------------------------------------------------
const doc = depot.id;
await service(`select documents_renommer('${sA}', 'client', '${A}', '${doc}', 'TVA décembre')`);
assert.equal((await db.query(`select name from documents where id = '${doc}'`)).rows[0].name, "TVA décembre.pdf");
await service(`select documents_renommer('${sA}', 'client', '${A}', '${doc}', 'TVA décembre.PDF')`);
assert.equal((await db.query(`select name from documents where id = '${doc}'`)).rows[0].name, "TVA décembre.PDF");
await code(service(`select documents_renommer('${sB}', 'client', '${B}', '${doc}', 'Volé')`), "P0002");
await service(`select documents_deplacer('${sA}', 'client', '${A}', '${doc}', '${compta}')`);
assert.equal((await db.query(`select folder_id from documents where id = '${doc}'`)).rows[0].folder_id, compta);
await service(`select documents_deplacer('${sA}', 'client', '${A}', '${doc}', null)`);
assert.equal((await db.query(`select folder_id from documents where id = '${doc}'`)).rows[0].folder_id, null);
await code(service(`select documents_deplacer('${sA}', 'client', '${A}', '${doc}', '${dossierB}')`), "P0002");
const tableur = await deposer(sA, compta, "Budget 2027", "xlsx");
const vu = (await service(`select documents_consulter('${sA}', 'client', '${A}', '${doc}', 'apercu') r`))[0].r;
assert.deepEqual(vu, { chemin: `${sA}/${doc}`, nom: "TVA décembre.PDF", mime: "application/pdf", extension: "pdf" });
await code(service(`select documents_consulter('${sA}', 'client', '${A}', '${tableur}', 'apercu')`), "55000");
await service(`select documents_consulter('${sA}', 'client', '${A}', '${tableur}', 'telechargement')`);
await code(service(`select documents_consulter('${sB}', 'client', '${B}', '${doc}', 'telechargement')`), "P0002");
await code(service(`select documents_consulter('${sA}', 'client', '${A}', '${doc}', 'executer')`), "22023");
assert.deepEqual(await evenements(doc), ["depot", "confirmation", "renommage", "renommage", "deplacement", "deplacement", "apercu"]);
ok("renommage (extension conservée), déplacement entre dossiers et vers la racine, aperçu PDF/PNG/JPG seulement, consultations journalisées");

// ---------------------------------------------------------------------------------------------
// 7. Liens tâche ↔ document : stocké une fois, retrait sans suppression
// ---------------------------------------------------------------------------------------------
const t1 = await creerTache(sA, "Clôture TVA");
const t2 = await creerTache(sA, "Revue budget");
const tB = (await service(`select taches_creer('${sB}', 'client', '${B}', ${j({ title: "Chez B" })}) id`))[0].id;
const lier = (org, t, d, kindA = "client", user = A) => service(`select documents_lier('${org}', '${kindA}', '${user}', '${t}', '${d}')`);
await lier(sA, t1, doc);
await lier(sA, t1, doc);
await lier(sA, t2, doc);
assert.equal((await db.query(`select count(*)::int n from task_documents where document_id = '${doc}'`)).rows[0].n, 2);
assert.equal((await db.query(`select count(*)::int n from documents where sha256 = '${SHA}' and name like 'TVA%'`)).rows[0].n, 1);
const histoT1 = (await db.query(`select kind from task_events where task_id = '${t1}' order by id`)).rows.map((r) => r.kind);
assert.deepEqual(histoT1, ["creation", "document_ajout"]);
await code(lier(sA, tB, doc), "P0002");
await code(lier(sB, tB, doc, "client", B), "P0002");
await code(service(`insert into task_documents (task_id, document_id, organization_id, linked_by_kind, linked_by_user) values ('${tB}', '${doc}', '${sB}', 'client', '${B}')`), "23503");
await code(lier(sA, t1, photo.id), "P0002"); // dépôt non confirmé
await service(`select documents_delier('${sA}', 'client', '${A}', '${t2}', '${doc}')`);
await code(service(`select documents_delier('${sA}', 'client', '${A}', '${t2}', '${doc}')`), "P0002");
assert.equal((await db.query(`select count(*)::int n from documents where id = '${doc}' and deleted_at is null`)).rows[0].n, 1);
assert.deepEqual((await db.query(`select kind from task_events where task_id = '${t2}' order by id`)).rows.map((r) => r.kind), ["creation", "document_ajout", "document_retrait"]);
await service(`select taches_archiver('${sA}', 'client', '${A}', '${t2}', true)`);
await code(lier(sA, t2, doc), "55000");
ok("un document lié à plusieurs tâches reste un seul fichier ; liens entre sociétés refusés ; retrait sans suppression ; historique de la tâche");

// ---------------------------------------------------------------------------------------------
// 8. Suppression logique : règles client / Novanta, purge à 30 jours
// ---------------------------------------------------------------------------------------------
const deNovanta = await deposer(sA, compta, "Note Novanta", "docx", "novanta", NOVANTA);
await code(service(`select documents_supprimer('${sA}', 'client', '${A}', '${deNovanta}')`), "42501");
assert.equal((await service(`select documents_supprimer('${sA}', 'client', '${A}', '${doc}') n`))[0].n, 1);
assert.equal((await service(`select documents_supprimer('${sA}', 'novanta', '${NOVANTA}', '${deNovanta}') n`))[0].n, 0);
ligne = (await db.query(`select deleted_at, deleted_by_kind, purge_after - deleted_at ecart from documents where id = '${doc}'`)).rows[0];
assert.equal(ligne.deleted_by_kind, "client");
await code(service(`select documents_consulter('${sA}', 'client', '${A}', '${doc}', 'telechargement')`), "P0002");
await code(service(`select documents_renommer('${sA}', 'client', '${A}', '${doc}', 'Retour')`), "P0002");
await code(service(`select documents_supprimer('${sA}', 'client', '${A}', '${doc}')`), "P0002");
await code(lier(sA, t1, doc), "P0002");
await service(`select documents_delier('${sA}', 'client', '${A}', '${t1}', '${doc}')`); // un lien vers un document supprimé se retire
assert.equal((await service(`select count(*)::int n from documents_a_purger(100)`))[0].n, 0);
await service(`update documents set deleted_at = now() - interval '31 days', purge_after = now() - interval '1 day' where id = '${doc}'`);
const aPurger = await service(`select * from documents_a_purger(100)`);
assert.deepEqual(aPurger.map((r) => r.id), [doc]);
assert.equal((await service(`select documents_purge_confirmer(array['${doc}', '${deNovanta}']::uuid[]) n`))[0].n, 1);
assert.equal((await service(`select documents_purge_confirmer(array['${doc}']::uuid[]) n`))[0].n, 0);
assert.equal((await service(`select count(*)::int n from documents_a_purger(100)`))[0].n, 0);
assert.ok((await evenements(doc)).includes("purge"));
ok("suppression logique (client : ses dépôts seulement ; Novanta : tout), plus consultable, purge après 30 jours seulement, relançable");

// Dossier vidé de ses documents actifs : supprimable, les documents supprimés passent hors dossier.
await service(`select documents_deplacer('${sA}', 'client', '${A}', '${tableur}', null)`);
await service(`select documents_dossier_supprimer('${sA}', 'client', '${A}', '${sous}')`);
await service(`select documents_dossier_supprimer('${sA}', 'client', '${A}', '${tva}')`);
await service(`select documents_dossier_supprimer('${sA}', 'client', '${A}', '${liasse}')`);
assert.equal((await db.query(`select count(*)::int n from documents where folder_id = '${compta}' and deleted_at is null`)).rows[0].n, 0);
await service(`select documents_dossier_supprimer('${sA}', 'client', '${A}', '${compta}')`);
assert.equal((await db.query(`select folder_id from documents where id = '${deNovanta}'`)).rows[0].folder_id, null);
ok("un dossier vide se supprime ; les documents déjà supprimés qu'il contenait passent hors dossier");

// ---------------------------------------------------------------------------------------------
// 9. Dépôts abandonnés, historique en ajout seul, suppression d'une société
// ---------------------------------------------------------------------------------------------
assert.equal((await service(`select count(*)::int n from documents_depots_abandonnes(100)`))[0].n, 0);
await service(`update documents set created_at = now() - interval '25 hours' where id = '${photo.id}'`);
assert.deepEqual((await service(`select * from documents_depots_abandonnes(100)`)).map((r) => r.storage_path), [photo.chemin]);
assert.equal((await service(`select documents_depots_abandonnes_retirer(array['${photo.id}', '${tableur}']::uuid[]) n`))[0].n, 1);
assert.equal((await db.query(`select count(*)::int n from documents where id in ('${photo.id}', '${tableur}')`)).rows[0].n, 1);
ok("dépôts jamais confirmés retirés après 24 h, et eux seuls");

await code(service(`update document_events set kind = 'purge'`), "42501");
await code(service(`delete from document_events where organization_id = '${sA}'`), "42501");
ok("historique des documents : ni modification ni suppression");

await deposer(sB, dossierB, "Chez B", "png");
await db.exec(`delete from companies where id = '${sB}'`);
for (const t of NOUVELLES) {
  assert.equal((await db.query(`select count(*)::int n from ${t} where organization_id = '${sB}'`)).rows[0].n, 0, t);
}
assert.ok((await db.query(`select count(*)::int n from documents where organization_id = '${sA}'`)).rows[0].n > 0);
ok("suppression d'une société : bibliothèque, dossiers, documents, liens et historique emportés ; les autres intacts");

console.log("\nMigration 20261224_documents.sql : conforme.");
