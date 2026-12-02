-- Rapatriement sur main des migrations comptables déjà appliquées en production (arbitrage A3).
-- LECTURE SEULE : ces requêtes ne modifient rien. NE PAS réexécuter les migrations
-- 20261030_accounting_pnl.sql, 20261031_accounting_monthly_balances.sql, 20261101_accounting_sync_runs_adjustments.sql,
-- 20261102_accounting_fec_imports.sql.
--
-- Elles comparent l'état réel de la base aux objets que ces trois fichiers définissent (tables, colonnes, contraintes,
-- index, fonctions, triggers, droits). Les valeurs attendues sont calculées par scripts/migrations/verifierRapatriementCompta.mjs
-- en rejouant supabase/schema.sql et toute la chaîne de migrations de main sous PGlite.

-- 1. Empreintes, en une seule ligne. Attendu : voir docs/migrations/rapatriement-compta.md (tableau « Valeurs attendues »).
with tables_compta(t) as (values
  ('accounting_mapping_rules'), ('accounting_mapping_rule_history'), ('accounting_accounts'), ('accounting_entry_lines'),
  ('accounting_settings'), ('accounting_sync_state'), ('accounting_monthly_balances'), ('accounting_fiscal_years'),
  ('accounting_sync_runs'), ('accounting_inventory_source_choices'), ('accounting_management_adjustments'),
  ('accounting_management_adjustment_history')
), colonnes_ajoutees(t, c) as (values
  ('action_initiative_kpis', 'kpi_source'), ('action_initiative_kpis', 'kpi_definition'), ('past_performance_targets', 'kpi_source')
), fonctions(f) as (values
  ('accounting_mapping_rules_journaliser'), ('accounting_balances'), ('accounting_sync_begin'), ('accounting_replace_month_balance'),
  ('accounting_management_adjustments_journaliser'), ('action_lancer_chantier')
)
select
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname in (select t from tables_compta)) as tables_comptables,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname in ('accounting_fec_imports', 'accounting_source_choices')) as tables_fec_presentes,
  (select md5(string_agg(table_name || '.' || column_name || ':' || data_type || ':' || udt_name || ':' || is_nullable || ':' || coalesce(column_default, ''), ',' order by table_name, column_name))
     from information_schema.columns
    where table_schema = 'public'
      and (table_name in (select t from tables_compta) or (table_name, column_name) in (select t, c from colonnes_ajoutees))) as empreinte_colonnes,
  (select md5(string_agg(conrelid::regclass::text || '.' || conname || ':' || pg_get_constraintdef(oid), ',' order by conrelid::regclass::text, conname))
     from pg_constraint
    where connamespace = 'public'::regnamespace
      and (conrelid::regclass::text in (select t from tables_compta) or conname in ('action_initiative_kpis_source_check', 'past_performance_targets_source_check'))) as empreinte_contraintes,
  (select md5(string_agg(indexname || ':' || indexdef, ',' order by indexname)) from pg_indexes where schemaname = 'public' and tablename in (select t from tables_compta)) as empreinte_index,
  (select md5(string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || '):' || pg_get_function_result(p.oid) || ':' || p.prosecdef::text || ':' || p.provolatile::text
                         || ':' || coalesce(array_to_string(p.proconfig, ','), '') || ':' || md5(p.prosrc), ',' order by p.proname, pg_get_function_identity_arguments(p.oid)))
     from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (select f from fonctions)) as empreinte_fonctions,
  (select md5(string_agg(t.tgname || ':' || pg_get_triggerdef(t.oid), ',' order by t.tgname))
     from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where not t.tgisinternal and c.relnamespace = 'public'::regnamespace and c.relname in (select t from tables_compta)) as empreinte_triggers;

-- 2. Sécurité, en une seule ligne. Attendu : rls_actives 12, policies 0, droits_clients 0, fonctions_exposees 0.
with tables_compta(t) as (values
  ('accounting_mapping_rules'), ('accounting_mapping_rule_history'), ('accounting_accounts'), ('accounting_entry_lines'),
  ('accounting_settings'), ('accounting_sync_state'), ('accounting_monthly_balances'), ('accounting_fiscal_years'),
  ('accounting_sync_runs'), ('accounting_inventory_source_choices'), ('accounting_management_adjustments'),
  ('accounting_management_adjustment_history')
)
select
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname in (select t from tables_compta) and c.relrowsecurity) as rls_actives,
  (select count(*) from pg_policies where schemaname = 'public' and tablename in (select t from tables_compta)) as policies,
  (select count(*) from information_schema.role_table_grants where table_schema = 'public' and table_name in (select t from tables_compta) and grantee in ('anon', 'authenticated')) as droits_clients,
  (select count(*) from pg_proc p cross join (select rolname from pg_roles where rolname in ('anon', 'authenticated')) r
    where p.pronamespace = 'public'::regnamespace and p.proname like 'accounting\_%' and has_function_privilege(r.rolname, p.oid, 'execute')) as fonctions_exposees;

-- 3. Détail, objet par objet : seulement si une empreinte de la requête 1 diffère (me coller le résultat).
with tables_compta(t) as (values
  ('accounting_mapping_rules'), ('accounting_mapping_rule_history'), ('accounting_accounts'), ('accounting_entry_lines'),
  ('accounting_settings'), ('accounting_sync_state'), ('accounting_monthly_balances'), ('accounting_fiscal_years'),
  ('accounting_sync_runs'), ('accounting_inventory_source_choices'), ('accounting_management_adjustments'),
  ('accounting_management_adjustment_history')
)
select 'colonnes' as nature, table_name as objet, md5(string_agg(column_name || ':' || data_type || ':' || udt_name || ':' || is_nullable || ':' || coalesce(column_default, ''), ',' order by column_name)) as empreinte
  from information_schema.columns
 where table_schema = 'public' and (table_name in (select t from tables_compta) or (table_name in ('action_initiative_kpis', 'past_performance_targets') and column_name in ('kpi_source', 'kpi_definition')))
 group by table_name
union all
select 'fonction', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', md5(pg_get_function_result(p.oid) || ':' || p.prosecdef::text || ':' || p.provolatile::text || ':' || coalesce(array_to_string(p.proconfig, ','), '') || ':' || md5(p.prosrc))
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and p.proname in ('accounting_mapping_rules_journaliser', 'accounting_balances', 'accounting_sync_begin', 'accounting_replace_month_balance', 'accounting_management_adjustments_journaliser', 'action_lancer_chantier')
union all
select 'contraintes', conrelid::regclass::text, md5(string_agg(conname || ':' || pg_get_constraintdef(oid), ',' order by conname))
  from pg_constraint
 where connamespace = 'public'::regnamespace
   and (conrelid::regclass::text in (select t from tables_compta) or conname in ('action_initiative_kpis_source_check', 'past_performance_targets_source_check'))
 group by conrelid::regclass::text
order by 1, 2;

-- 4. Information (non comparée) : lignes présentes dans les tables comptables. Le chantier est suspendu, drapeaux éteints ;
--    des règles de correspondance peuvent exister (parcours validés le 2026-10-30, Compte démo).
select 'accounting_mapping_rules' as table_comptable, count(*) as lignes from accounting_mapping_rules
union all select 'accounting_mapping_rule_history', count(*) from accounting_mapping_rule_history
union all select 'accounting_monthly_balances', count(*) from accounting_monthly_balances
union all select 'accounting_entry_lines', count(*) from accounting_entry_lines
union all select 'accounting_sync_runs', count(*) from accounting_sync_runs
union all select 'accounting_management_adjustments', count(*) from accounting_management_adjustments;

-- 5. Objets propres à 20261102 (imports FEC), en une seule ligne. Attendu : voir docs/migrations/rapatriement-compta.md.
with fec(t) as (values ('accounting_fec_imports'), ('accounting_source_choices'))
select
  (select md5(string_agg(table_name || '.' || column_name || ':' || data_type || ':' || udt_name || ':' || is_nullable || ':' || coalesce(column_default, ''), ',' order by table_name, column_name))
     from information_schema.columns where table_schema = 'public' and table_name in (select t from fec)) as fec_empreinte_colonnes,
  (select md5(string_agg(conrelid::regclass::text || '.' || conname || ':' || pg_get_constraintdef(oid), ',' order by conrelid::regclass::text, conname))
     from pg_constraint where connamespace = 'public'::regnamespace and conrelid::regclass::text in (select t from fec)) as fec_empreinte_contraintes,
  (select md5(string_agg(indexname || ':' || indexdef, ',' order by indexname)) from pg_indexes where schemaname = 'public' and tablename in (select t from fec)) as fec_empreinte_index,
  (select md5(string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || '):' || pg_get_function_result(p.oid) || ':' || p.prosecdef::text || ':' || p.provolatile::text
                         || ':' || coalesce(array_to_string(p.proconfig, ','), '') || ':' || md5(p.prosrc), ',' order by p.proname, pg_get_function_identity_arguments(p.oid)))
     from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('accounting_fec_import', 'accounting_fec_withdraw')) as fec_empreinte_fonctions,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname in (select t from fec) and c.relrowsecurity) as fec_rls_actives,
  (select count(*) from pg_policies where schemaname = 'public' and tablename in (select t from fec)) as fec_policies,
  (select count(*) from information_schema.role_table_grants where table_schema = 'public' and table_name in (select t from fec) and grantee in ('anon', 'authenticated')) as fec_droits_clients,
  (select count(*) from pg_proc p cross join (select rolname from pg_roles where rolname in ('anon', 'authenticated')) r
    where p.pronamespace = 'public'::regnamespace and p.proname in ('accounting_fec_import', 'accounting_fec_withdraw') and has_function_privilege(r.rolname, p.oid, 'execute')) as fec_fonctions_exposees;
