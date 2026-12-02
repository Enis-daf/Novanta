-- Cockpit (module Futur) : solde bancaire initial synchronisé depuis Pennylane — additif, non destructif.
-- Idempotent (réexécutable). Lecture seule chez Pennylane (GET /api/external/v2/bank_accounts).
--
-- 1. pennylane_bank_accounts : comptes bancaires Pennylane vus pour une société, et le choix de
--    l'utilisateur de les inclure ou non dans le solde. included = null : compte nouveau, pas encore
--    décidé — aucun solde n'est calculé tant qu'un compte en euros reste à décider (lib/soldeBancaire.ts).
--    Un compte n'est jamais supprimé ici : un compte inclus qui disparaît de Pennylane bloque la
--    mise à jour du solde au lieu d'être perdu en silence.
-- 2. cash_settings : origine du solde affiché (saisie manuelle ou Pennylane), instant de la
--    récupération et détail des comptes additionnés. Aucune ligne existante n'est modifiée :
--    balance_source = null = solde saisi avant cette version.
--
-- Écritures : la route serveur /api/pennylane/bank-balance (clé de service, bornée à la société de
-- l'utilisateur connecté), et le cockpit pour marquer un solde saisi à la main.
-- Rollback logique : drop table pennylane_bank_accounts ; alter table cash_settings drop column
-- balance_source, balance_fetched_at, balance_accounts.
-- À exécuter AVANT le déploiement du code qui les lit.

begin;

create table if not exists pennylane_bank_accounts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  pennylane_account_id text not null,
  name text not null,
  currency text not null,
  included boolean,
  last_balance numeric,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, pennylane_account_id)
);

create index if not exists idx_pennylane_bank_accounts_company on pennylane_bank_accounts(company_id);

alter table pennylane_bank_accounts enable row level security;

drop policy if exists "Accès société" on pennylane_bank_accounts;
create policy "Accès société" on pennylane_bank_accounts
  for all
  using (company_id in (select id from companies where owner_id = auth.uid()))
  with check (company_id in (select id from companies where owner_id = auth.uid()));

grant select, insert, update, delete on public.pennylane_bank_accounts to authenticated;

alter table cash_settings add column if not exists balance_source text;
alter table cash_settings add column if not exists balance_fetched_at timestamptz;
alter table cash_settings add column if not exists balance_accounts jsonb;

alter table cash_settings drop constraint if exists cash_settings_balance_source_check;
alter table cash_settings add constraint cash_settings_balance_source_check
  check (balance_source is null or balance_source in ('manual', 'pennylane'));

commit;

notify pgrst, 'reload schema';
