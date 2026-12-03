// Rapatriement sur main des migrations comptables déjà appliquées en production (arbitrage A3).
// Rejoue supabase/schema.sql et toute la chaîne de migrations de main sur un Postgres jetable (PGlite, en mémoire),
// puis exécute les requêtes de lecture de docs/migrations/verification-rapatriement-compta.sql : les valeurs
// affichées sont celles attendues en production. Aucune base distante n'est contactée.
//   PGLITE_PATH=/chemin/vers/node_modules/@electric-sql/pglite/dist/index.js node scripts/migrations/verifierRapatriementCompta.mjs
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_PATH).href);
const RACINE = path.resolve(import.meta.dirname, "../..");
const RAPATRIEES = ["20261030_accounting_pnl.sql", "20261031_accounting_monthly_balances.sql", "20261101_accounting_sync_runs_adjustments.sql", "20261102_accounting_fec_imports.sql"];
const db = new PGlite();
const ok = (m) => console.log(`  ✔ ${m}`);
const lire = (f) => readFileSync(path.join(RACINE, f), "utf8").replace(/create extension if not exists "?pgcrypto"?[^;]*;/gi, "");
process.on("uncaughtException", (e) => {
  console.error(`ÉCHEC : ${String(e.message).slice(0, 600)}`);
  process.exit(1);
});

await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated, service_role;
  create schema auth; grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, created_at timestamptz default now());
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create function auth.role() returns text language sql stable as $$ select 'authenticated'::text $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
`);
await db.exec(lire("supabase/schema.sql"));
const migrations = readdirSync(path.join(RACINE, "supabase/migrations")).filter((n) => n.endsWith(".sql")).sort();
for (const r of RAPATRIEES) assert.ok(migrations.includes(r), `${r} absente`);
for (const nom of migrations) {
  try {
    await db.exec(lire(`supabase/migrations/${nom}`));
  } catch (e) {
    throw new Error(`${nom} : ${e.message}`);
  }
}
ok(`schema.sql et ${migrations.length} migrations de main appliquées dans l'ordre, dont les 4 rapatriées`);

const verif = readFileSync(path.join(RACINE, "docs/migrations/verification-rapatriement-compta.sql"), "utf8");
const requete = (repere) => {
  const debut = verif.indexOf("with", verif.indexOf(repere));
  return verif.slice(debut, verif.indexOf(";", debut));
};
const empreintes = async () => (await db.query(requete("-- 1. Empreintes"))).rows[0];
const attendu = await empreintes();
assert.deepEqual([Number(attendu.tables_comptables), Number(attendu.tables_fec_presentes)], [12, 2]);
const securite = (await db.query(requete("-- 2. Sécurité"))).rows[0];
assert.deepEqual([securite.rls_actives, securite.policies, securite.droits_clients, securite.fonctions_exposees].map(Number), [12, 0, 0, 0]);
ok("12 tables comptables et les 2 tables d'import FEC, RLS sans policy, aucun droit client");

// Les migrations ne doivent PAS être réexécutées en production ; on vérifie seulement ici qu'un rejeu accidentel
// ne changerait aucun objet (fichiers idempotents).
const fec = (await db.query(requete("-- 5. Objets propres"))).rows[0];
assert.deepEqual([fec.fec_rls_actives, fec.fec_policies, fec.fec_droits_clients, fec.fec_fonctions_exposees].map(Number), [2, 0, 0, 0]);
for (const r of RAPATRIEES) await db.exec(lire(`supabase/migrations/${r}`));
assert.deepEqual(await empreintes(), attendu);
ok("un rejeu accidentel des 4 fichiers ne changerait aucun objet (empreintes identiques)");

const detail = (await db.query(requete("-- 3. Détail"))).rows;
console.log("\nValeurs attendues en production (requête 1) :");
for (const [k, v] of Object.entries(attendu)) console.log(`  ${k.padEnd(24)} ${v}`);
console.log("\nObjets de 20261102 (requête 5) :");
for (const [k, v] of Object.entries(fec)) console.log(`  ${k.padEnd(24)} ${v}`);
console.log("\nDétail attendu (requête 3) :");
for (const d of detail) console.log(`  ${d.nature.padEnd(12)} ${d.objet.padEnd(60)} ${d.empreinte}`);
console.log("\nRapatriement conforme sous PGlite.");
