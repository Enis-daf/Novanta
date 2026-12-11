-- ---------------------------------------------------------------------------------------------
-- Scénarios stratégiques 5 ans (offre Pilotage) : trois tables nouvelles et une fonction
-- d'enregistrement. Additif : aucune table existante modifiée, aucune donnée existante touchée.
-- Prérequis : companies. Idempotent (réexécutable). Retour arrière : voir en fin de fichier.
--
-- strategic_models — un modèle économique stratégique de la société :
--   kind = 'base'    : l'« Activité actuelle », socle permanent, toujours actif, au plus un par
--                      société (index unique partiel). Ce n'est pas un scénario.
--   kind = 'project' : un scénario (un projet / une décision), actif ou non, planifié ou en
--                      exécution (voir lib/strategieConsolidation.ts, matrice canonique).
--   bfr_*            : BFR en % d'une ligne d'entrée du même modèle ; bfr_initial = BFR de départ
--                      (null = constaté au même taux sur la première année ; 0 = nouvelle activité).
--
-- strategic_lines — hypothèses d'entrées / sorties d'un modèle :
--   mode 'annual'     : un montant par année civile (annual_amounts : {"2027": 300000, ...}),
--                       réparti par mois (weights null = 1/12 ; sinon 12 poids, total 100 %),
--                       une occurrence par mois ancrée sur le jour de start_date (même convention
--                       que les Rentrées régulières), jusqu'à end_date éventuelle.
--   mode 'calculated' : B = A × rate %, A = source_line_id, ligne non calculée du même modèle.
--   mode 'one_off'    : amount à start_date.
--
-- strategic_loans — emprunts d'un modèle : versement, taux annuel fixe, durée totale en mois
-- (différé compris), différé en mois (intérêts seuls).
--
-- La base ne contient que les HYPOTHÈSES : les flux mensuels sont recalculés par le moteur
-- (lib/strategieMoteur.ts), jamais stockés.
--
-- Sécurité : lecture et écriture limitées à sa propre société (RLS, même règle que les autres
-- tables de Futur). L'accès à la fonctionnalité (offre Pilotage) est contrôlé par les routes
-- /api/strategique, qui revérifient l'offre à chaque appel.

create table if not exists strategic_models (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  kind text not null check (kind in ('base', 'project')),
  name text not null check (length(btrim(name)) between 1 and 120),
  active boolean not null default true,
  status text not null default 'planned' check (status in ('planned', 'executing')),
  bfr_source_line_id uuid,
  bfr_rate numeric check (bfr_rate is null or (bfr_rate >= 0 and bfr_rate <= 100)),
  bfr_initial numeric check (bfr_initial is null or bfr_initial >= 0),
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Cible des clés étrangères composites : une ligne ou un emprunt ne peut appartenir qu'à un
  -- modèle de SA société.
  unique (id, company_id),
  -- L'Activité actuelle est toujours active et n'a pas de statut d'exécution.
  constraint strategic_models_base_toujours_active check (kind = 'project' or (active and status = 'planned')),
  constraint strategic_models_bfr_complet check ((bfr_source_line_id is null) = (bfr_rate is null))
);

create unique index if not exists strategic_models_une_base
  on strategic_models (company_id) where kind = 'base';
create index if not exists strategic_models_company on strategic_models (company_id);

create table if not exists strategic_lines (
  id uuid primary key default gen_random_uuid(),
  model_id uuid not null,
  company_id uuid not null,
  direction text not null check (direction in ('in', 'out')),
  label text not null check (length(btrim(label)) between 1 and 120),
  mode text not null check (mode in ('annual', 'calculated', 'one_off')),
  start_date date,
  end_date date,
  annual_amounts jsonb,
  weights jsonb,
  amount numeric,
  source_line_id uuid references strategic_lines(id) on delete restrict,
  rate numeric,
  position integer not null default 0,
  unique (id, model_id),
  foreign key (model_id, company_id) references strategic_models(id, company_id) on delete cascade,
  constraint strategic_lines_pas_sa_propre_source check (source_line_id is null or source_line_id <> id),
  constraint strategic_lines_mode_coherent check (
    (mode = 'annual'
      and start_date is not null and extract(day from start_date) <= 28
      and jsonb_typeof(annual_amounts) = 'object'
      and (weights is null or (jsonb_typeof(weights) = 'array' and jsonb_array_length(weights) = 12))
      and amount is null and source_line_id is null and rate is null
      and (end_date is null or end_date >= start_date))
    or (mode = 'calculated'
      and source_line_id is not null and rate is not null and rate >= 0 and rate <= 1000
      and start_date is null and end_date is null and annual_amounts is null and weights is null and amount is null)
    or (mode = 'one_off'
      and start_date is not null and amount is not null and amount >= 0
      and end_date is null and annual_amounts is null and weights is null and source_line_id is null and rate is null)
  )
);

create index if not exists strategic_lines_model on strategic_lines (model_id);
create index if not exists strategic_lines_company on strategic_lines (company_id);

-- BFR : la ligne de référence appartient au même modèle (clé composite). Ajoutée après la création
-- de strategic_lines (références croisées).
alter table strategic_models drop constraint if exists strategic_models_bfr_source_fk;
alter table strategic_models
  add constraint strategic_models_bfr_source_fk
  foreign key (bfr_source_line_id, id) references strategic_lines(id, model_id)
  deferrable initially deferred;

create table if not exists strategic_loans (
  id uuid primary key default gen_random_uuid(),
  model_id uuid not null,
  company_id uuid not null,
  label text not null check (length(btrim(label)) between 1 and 120),
  principal numeric not null check (principal > 0),
  disbursement_date date not null check (extract(day from disbursement_date) <= 28),
  annual_rate numeric not null check (annual_rate >= 0 and annual_rate <= 100),
  duration_months integer not null check (duration_months between 1 and 360),
  deferral_months integer not null default 0 check (deferral_months >= 0),
  position integer not null default 0,
  foreign key (model_id, company_id) references strategic_models(id, company_id) on delete cascade,
  constraint strategic_loans_differe check (deferral_months < duration_months)
);

create index if not exists strategic_loans_model on strategic_loans (model_id);

-- Ligne calculée : sa source est une ligne NON calculée du même modèle (un seul niveau, comme les
-- Charges calculées de Futur). La BFR doit pointer une ligne d'entrée annuelle.
create or replace function strategie_verifier_ligne()
returns trigger
language plpgsql
as $$
declare
  source strategic_lines%rowtype;
begin
  if new.mode = 'calculated' then
    select * into source from strategic_lines where id = new.source_line_id;
    if not found or source.model_id <> new.model_id then
      raise exception 'strategie: la source d''une ligne calculée doit appartenir au même modèle';
    end if;
    if source.mode = 'calculated' then
      raise exception 'strategie: une ligne calculée ne peut pas avoir pour source une autre ligne calculée';
    end if;
  end if;
  if exists (select 1 from strategic_lines l where l.source_line_id = new.id) and new.mode = 'calculated' then
    raise exception 'strategie: une ligne servant de source ne peut pas devenir calculée';
  end if;
  return new;
end;
$$;

drop trigger if exists strategic_lines_coherence on strategic_lines;
create trigger strategic_lines_coherence
  before insert or update on strategic_lines
  for each row execute function strategie_verifier_ligne();

create or replace function strategie_verifier_bfr()
returns trigger
language plpgsql
as $$
begin
  if new.bfr_source_line_id is not null and not exists (
    select 1 from strategic_lines l
    where l.id = new.bfr_source_line_id and l.model_id = new.id and l.direction = 'in' and l.mode = 'annual'
  ) then
    raise exception 'strategie: le BFR doit se calculer sur une ligne d''entrée annuelle du même modèle';
  end if;
  return new;
end;
$$;

drop trigger if exists strategic_models_bfr_coherence on strategic_models;
create constraint trigger strategic_models_bfr_coherence
  after insert or update on strategic_models
  deferrable initially deferred
  for each row execute function strategie_verifier_bfr();

-- Enregistrement atomique d'un modèle complet (en-tête + lignes + emprunts), en une transaction.
-- security invoker : la RLS de l'appelant s'applique à chaque instruction. Les identifiants des
-- lignes sont fournis par l'appelant (références source / BFR stables d'un enregistrement à
-- l'autre). Lignes et emprunts absents du document sont supprimés.
create or replace function strategie_enregistrer_modele(p_company_id uuid, p_modele jsonb)
returns uuid
language plpgsql
security invoker
as $$
declare
  v_id uuid := (p_modele->>'id')::uuid;
  v_kind text := p_modele->>'kind';
  ligne jsonb;
  emprunt jsonb;
begin
  insert into strategic_models (id, company_id, kind, name, active, status, position)
  values (
    v_id, p_company_id, v_kind, p_modele->>'name',
    coalesce((p_modele->>'active')::boolean, true),
    coalesce(p_modele->>'status', 'planned'),
    coalesce((p_modele->>'position')::integer, 0)
  )
  on conflict (id) do update set
    name = excluded.name,
    active = excluded.active,
    status = excluded.status,
    position = excluded.position,
    updated_at = now()
  where strategic_models.company_id = p_company_id and strategic_models.kind = excluded.kind;

  if not exists (select 1 from strategic_models where id = v_id and company_id = p_company_id) then
    raise exception 'strategie: modèle introuvable pour cette société';
  end if;

  -- Le BFR est rattaché en fin de transaction (contrainte différée) : on le détache d'abord pour
  -- pouvoir remplacer les lignes.
  update strategic_models set bfr_source_line_id = null, bfr_rate = null, bfr_initial = null where id = v_id;
  -- Calculées d'abord (elles référencent leur source), puis les autres.
  delete from strategic_lines where model_id = v_id and mode = 'calculated';
  delete from strategic_lines where model_id = v_id;
  delete from strategic_loans where model_id = v_id;

  -- Lignes non calculées d'abord (sources), puis calculées.
  for ligne in
    select value from jsonb_array_elements(coalesce(p_modele->'lines', '[]'::jsonb))
    order by (value->>'mode' = 'calculated')
  loop
    insert into strategic_lines (
      id, model_id, company_id, direction, label, mode, start_date, end_date,
      annual_amounts, weights, amount, source_line_id, rate, position
    ) values (
      (ligne->>'id')::uuid, v_id, p_company_id, ligne->>'direction', ligne->>'label', ligne->>'mode',
      (ligne->>'start_date')::date, (ligne->>'end_date')::date,
      case when jsonb_typeof(ligne->'annual_amounts') = 'object' then ligne->'annual_amounts' end,
      case when jsonb_typeof(ligne->'weights') = 'array' then ligne->'weights' end,
      (ligne->>'amount')::numeric, (ligne->>'source_line_id')::uuid, (ligne->>'rate')::numeric,
      coalesce((ligne->>'position')::integer, 0)
    );
  end loop;

  for emprunt in select value from jsonb_array_elements(coalesce(p_modele->'loans', '[]'::jsonb))
  loop
    insert into strategic_loans (
      id, model_id, company_id, label, principal, disbursement_date, annual_rate,
      duration_months, deferral_months, position
    ) values (
      coalesce((emprunt->>'id')::uuid, gen_random_uuid()), v_id, p_company_id, emprunt->>'label',
      (emprunt->>'principal')::numeric, (emprunt->>'disbursement_date')::date,
      (emprunt->>'annual_rate')::numeric, (emprunt->>'duration_months')::integer,
      coalesce((emprunt->>'deferral_months')::integer, 0), coalesce((emprunt->>'position')::integer, 0)
    );
  end loop;

  update strategic_models set
    bfr_source_line_id = (p_modele->>'bfr_source_line_id')::uuid,
    bfr_rate = (p_modele->>'bfr_rate')::numeric,
    bfr_initial = (p_modele->>'bfr_initial')::numeric
  where id = v_id;

  return v_id;
end;
$$;

alter table strategic_models enable row level security;
alter table strategic_lines enable row level security;
alter table strategic_loans enable row level security;

drop policy if exists "Accès société" on strategic_models;
create policy "Accès société" on strategic_models
  for all
  using (company_id in (select id from companies where owner_id = auth.uid()))
  with check (company_id in (select id from companies where owner_id = auth.uid()));

drop policy if exists "Accès société" on strategic_lines;
create policy "Accès société" on strategic_lines
  for all
  using (company_id in (select id from companies where owner_id = auth.uid()))
  with check (company_id in (select id from companies where owner_id = auth.uid()));

drop policy if exists "Accès société" on strategic_loans;
create policy "Accès société" on strategic_loans
  for all
  using (company_id in (select id from companies where owner_id = auth.uid()))
  with check (company_id in (select id from companies where owner_id = auth.uid()));

revoke all on public.strategic_models, public.strategic_lines, public.strategic_loans from anon;
revoke truncate on public.strategic_models, public.strategic_lines, public.strategic_loans from authenticated;
grant select, insert, update, delete on public.strategic_models, public.strategic_lines, public.strategic_loans to authenticated;
revoke all on function public.strategie_enregistrer_modele(uuid, jsonb) from public, anon;
grant execute on function public.strategie_enregistrer_modele(uuid, jsonb) to authenticated;

-- Retour arrière (aucune autre table n'en dépend ; supprime toutes les hypothèses saisies) :
--   drop function if exists strategie_enregistrer_modele(uuid, jsonb);
--   drop table if exists strategic_loans;
--   alter table if exists strategic_models drop constraint if exists strategic_models_bfr_source_fk;
--   drop table if exists strategic_lines;
--   drop table if exists strategic_models;
--   drop function if exists strategie_verifier_ligne();
--   drop function if exists strategie_verifier_bfr();
