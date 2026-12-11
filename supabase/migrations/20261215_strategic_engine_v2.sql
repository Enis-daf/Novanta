-- ---------------------------------------------------------------------------------------------
-- Scénarios stratégiques — itération 2 : moteur économique enrichi. Prérequis :
-- 20261124_strategic_scenarios.sql. Additif : colonnes nouvelles, toutes facultatives ou avec une
-- valeur par défaut qui reproduit le comportement actuel ; aucune ligne existante modifiée.
-- Idempotent (réexécutable). Retour arrière : voir en fin de fichier.
--
-- strategic_lines :
--   nature         : entrées seulement — 'revenue' (chiffre d'affaires, compte dans le CA total) ou
--                    'other' (subvention, apport, cession…). null = ligne existante : traitée comme
--                    du CA (ce qu'elle était déjà dans les indicateurs).
--   amount_mode    : 'manual' (montants saisis, comportement actuel) ou 'growth' (montant de
--                    référence + croissance en %, paramètres dans growth ; annual_amounts garde les
--                    montants calculés).
--   growth         : {"reference_year": 2027, "reference_amount": 1000000,
--                     "mode": "compound" | "fixed_base", "rates": {"2028": 10, ...}}.
--   weights_ref    : répartition mensuelle identique à une autre ligne du même modèle (référence
--                    dynamique, résolue à chaque calcul ; exclusive de weights).
--   sources        : base d'une ligne calculée — {"kind": "lines" | "revenue_total", "ids": [...],
--                    "scope": "model" | "base", "include_scenarios": bool}. Remplace
--                    source_line_id, toujours lu pour les lignes existantes.
--   lag            : 'same_period' (comportement actuel), 'next_year' (année suivante uniquement),
--                    'recurring' (récurrent cumulé à partir de l'année suivante) ; avec décalage, la
--                    ligne a une date de début et une répartition mensuelle comme une ligne annuelle.
--   initial_amount : récurrent déjà existant la première année ('recurring').
--   Montants et coefficients signés : un scénario exprime des variations (baisse de CA, économie de
--   dépense). Le signe est contrôlé par l'API (positif dans l'Activité actuelle) ; le principal d'un
--   emprunt reste strictement positif.
--
-- strategic_models :
--   bfr_sources    : base du BFR (même format que sources, scope 'model'). Remplace
--                    bfr_source_line_id, toujours lu pour les modèles existants.
--
-- Intégrité des références (sources, weights_ref, bfr_sources) : un modèle est toujours enregistré
-- en entier par strategie_enregistrer_modele, après validation complète par l'API (lignes
-- existantes, absence de cycle, lignes de l'Activité actuelle encore utilisées par un scénario).
-- Une référence absente n'est jamais remplacée silencieusement : le moteur la signale.

alter table strategic_lines add column if not exists nature text;
alter table strategic_lines add column if not exists amount_mode text not null default 'manual';
alter table strategic_lines add column if not exists growth jsonb;
alter table strategic_lines add column if not exists weights_ref uuid;
alter table strategic_lines add column if not exists sources jsonb;
alter table strategic_lines add column if not exists lag text not null default 'same_period';
alter table strategic_lines add column if not exists initial_amount numeric;
alter table strategic_models add column if not exists bfr_sources jsonb;

alter table strategic_lines drop constraint if exists strategic_lines_nature;
alter table strategic_lines add constraint strategic_lines_nature
  check (nature is null or (direction = 'in' and nature in ('revenue', 'other')));

alter table strategic_lines drop constraint if exists strategic_lines_amount_mode;
alter table strategic_lines add constraint strategic_lines_amount_mode
  check (amount_mode in ('manual', 'growth'));

alter table strategic_lines drop constraint if exists strategic_lines_lag;
alter table strategic_lines add constraint strategic_lines_lag
  check (lag in ('same_period', 'next_year', 'recurring'));

alter table strategic_lines drop constraint if exists strategic_lines_weights_ref;
alter table strategic_lines add constraint strategic_lines_weights_ref
  check (weights_ref is null or (weights_ref <> id and weights is null));

-- Remplace la contrainte de 20261124 : montants des ponctuels signés, coefficients signés, sources
-- multiples, croissance, lignes calculées décalées (date de début et répartition). coalesce : dans
-- un CHECK, un NULL laisse passer la ligne — chaque jsonb attendu doit être réellement présent.
alter table strategic_lines drop constraint if exists strategic_lines_mode_coherent;
alter table strategic_lines add constraint strategic_lines_mode_coherent check (
  (mode = 'annual'
    and start_date is not null and extract(day from start_date) <= 28
    and (end_date is null or end_date >= start_date)
    and coalesce(jsonb_typeof(annual_amounts), '') = 'object'
    and (weights is null or (coalesce(jsonb_typeof(weights), '') = 'array' and jsonb_array_length(weights) = 12))
    and amount is null and source_line_id is null and sources is null and rate is null
    and lag = 'same_period' and initial_amount is null
    and ((amount_mode = 'manual' and growth is null) or (amount_mode = 'growth' and coalesce(jsonb_typeof(growth), '') = 'object')))
  or (mode = 'calculated'
    and (source_line_id is not null or coalesce(jsonb_typeof(sources), '') = 'object')
    and rate is not null and rate >= -1000 and rate <= 1000
    and annual_amounts is null and amount is null and growth is null and amount_mode = 'manual'
    and ((lag = 'same_period'
          and start_date is null and end_date is null and weights is null and weights_ref is null and initial_amount is null)
      or (lag in ('next_year', 'recurring')
          and start_date is not null and extract(day from start_date) <= 28
          and (end_date is null or end_date >= start_date)
          and (weights is null or (coalesce(jsonb_typeof(weights), '') = 'array' and jsonb_array_length(weights) = 12))
          and (lag = 'recurring' or initial_amount is null))))
  or (mode = 'one_off'
    and start_date is not null and amount is not null
    and end_date is null and annual_amounts is null and weights is null and weights_ref is null
    and source_line_id is null and sources is null and rate is null and growth is null
    and amount_mode = 'manual' and lag = 'same_period' and initial_amount is null)
);

-- Trigger de 20261124 : il exigeait une source_line_id sur toute ligne calculée et interdisait une
-- source calculée (un seul niveau). Les sources passent désormais par `sources` (plusieurs
-- niveaux, sans cycle, vérifiés par l'API) : le contrôle ne porte plus que sur l'ancienne colonne,
-- quand elle est renseignée.
create or replace function strategie_verifier_ligne()
returns trigger
language plpgsql
as $$
declare
  source strategic_lines%rowtype;
begin
  if new.mode = 'calculated' and new.source_line_id is not null then
    select * into source from strategic_lines where id = new.source_line_id;
    if not found or source.model_id <> new.model_id then
      raise exception 'strategie: la source d''une ligne calculée doit appartenir au même modèle';
    end if;
  end if;
  return new;
end;
$$;

-- BFR : base = ancienne ligne unique OU nouvelle sélection (jamais les deux), taux renseigné ssi base.
alter table strategic_models drop constraint if exists strategic_models_bfr_complet;
alter table strategic_models add constraint strategic_models_bfr_complet check (
  (bfr_rate is not null) = (bfr_source_line_id is not null or bfr_sources is not null)
  and not (bfr_source_line_id is not null and bfr_sources is not null)
  and (bfr_sources is null or jsonb_typeof(bfr_sources) = 'object')
);

-- Enregistrement atomique : même contrat que 20261124, avec les colonnes nouvelles. Les sources
-- passent par `sources` (source_line_id n'est plus écrit) ; les triggers de 20261124, qui ne
-- portent que sur source_line_id et bfr_source_line_id, restent valables pour les lignes
-- existantes.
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

  update strategic_models
  set bfr_source_line_id = null, bfr_sources = null, bfr_rate = null, bfr_initial = null
  where id = v_id;
  -- Anciennes lignes calculées d'abord (elles peuvent référencer leur source), puis les autres.
  delete from strategic_lines where model_id = v_id and source_line_id is not null;
  delete from strategic_lines where model_id = v_id;
  delete from strategic_loans where model_id = v_id;

  for ligne in select value from jsonb_array_elements(coalesce(p_modele->'lines', '[]'::jsonb))
  loop
    insert into strategic_lines (
      id, model_id, company_id, direction, label, mode, nature, start_date, end_date,
      amount_mode, annual_amounts, growth, weights, weights_ref, amount,
      source_line_id, sources, rate, lag, initial_amount, position
    ) values (
      (ligne->>'id')::uuid, v_id, p_company_id, ligne->>'direction', ligne->>'label', ligne->>'mode',
      nullif(ligne->>'nature', ''),
      (ligne->>'start_date')::date, (ligne->>'end_date')::date,
      coalesce(nullif(ligne->>'amount_mode', ''), 'manual'),
      case when jsonb_typeof(ligne->'annual_amounts') = 'object' then ligne->'annual_amounts' end,
      case when jsonb_typeof(ligne->'growth') = 'object' then ligne->'growth' end,
      case when jsonb_typeof(ligne->'weights') = 'array' then ligne->'weights' end,
      (ligne->>'weights_ref')::uuid,
      (ligne->>'amount')::numeric,
      null,
      case when jsonb_typeof(ligne->'sources') = 'object' then ligne->'sources' end,
      (ligne->>'rate')::numeric,
      coalesce(nullif(ligne->>'lag', ''), 'same_period'),
      (ligne->>'initial_amount')::numeric,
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
    bfr_sources = case when jsonb_typeof(p_modele->'bfr_sources') = 'object' then p_modele->'bfr_sources' end,
    bfr_rate = (p_modele->>'bfr_rate')::numeric,
    bfr_initial = (p_modele->>'bfr_initial')::numeric
  where id = v_id;

  return v_id;
end;
$$;

revoke all on function public.strategie_enregistrer_modele(uuid, jsonb) from public, anon;
grant execute on function public.strategie_enregistrer_modele(uuid, jsonb) to authenticated;

-- RLS : inchangée (politiques « Accès société » de 20261124, par ligne, toutes colonnes).

-- Retour arrière. Possible seulement si aucune ligne n'utilise les nouveautés (sinon les anciennes
-- contraintes refusent les données : supprimer ou ressaisir d'abord les lignes concernées) :
--   alter table strategic_models drop constraint if exists strategic_models_bfr_complet;
--   alter table strategic_models drop column if exists bfr_sources;
--   alter table strategic_models add constraint strategic_models_bfr_complet
--     check ((bfr_source_line_id is null) = (bfr_rate is null));
--   alter table strategic_lines drop constraint if exists strategic_lines_mode_coherent;
--   alter table strategic_lines drop constraint if exists strategic_lines_nature;
--   alter table strategic_lines drop constraint if exists strategic_lines_amount_mode;
--   alter table strategic_lines drop constraint if exists strategic_lines_lag;
--   alter table strategic_lines drop constraint if exists strategic_lines_weights_ref;
--   alter table strategic_lines drop column if exists nature, drop column if exists amount_mode,
--     drop column if exists growth, drop column if exists weights_ref, drop column if exists sources,
--     drop column if exists lag, drop column if exists initial_amount;
--   puis réexécuter, depuis 20261124_strategic_scenarios.sql, la contrainte
--   strategic_lines_mode_coherent et la fonction strategie_enregistrer_modele.
