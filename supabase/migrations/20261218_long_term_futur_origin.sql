-- ---------------------------------------------------------------------------------------------
-- Long terme — reprise des charges fixes et des rentrées régulières de Futur dans l'Activité
-- actuelle. Prérequis : 20261124, 20261215, 20261216, 20261217. Additif : deux colonnes facultatives
-- (null = comportement actuel) ; aucune ligne existante modifiée. Idempotent. Retour arrière : en fin
-- de fichier.
--
-- strategic_lines.origin : source Futur d'une ligne reprise — initialisation, PAS liaison (aucune
--   clé étrangère : supprimer la source dans Futur ne supprime jamais l'hypothèse Long terme).
--   {"kind": "fixed_charge" | "recurring_income", "id": "<uuid réel de la source>",
--    "fingerprint": "<état de la source lors de la reprise>"}
--   Une source n'est reprise qu'une fois par modèle (index unique partiel).
-- strategic_models.dismissed_origins : Activité actuelle seulement — sources retirées volontairement
--   du Long terme, jamais recréées d'office : [{"kind": ..., "id": ...}, ...].

alter table strategic_lines add column if not exists origin jsonb;
alter table strategic_models add column if not exists dismissed_origins jsonb;

alter table strategic_lines drop constraint if exists strategic_lines_origin;
alter table strategic_lines add constraint strategic_lines_origin check (
  origin is null
  or (jsonb_typeof(origin) = 'object'
    and origin->>'kind' in ('fixed_charge', 'recurring_income')
    and coalesce(origin->>'id', '') ~ '^[0-9a-fA-F-]{36}$'
    and length(coalesce(origin->>'fingerprint', '')) between 1 and 4000)
);

alter table strategic_models drop constraint if exists strategic_models_dismissed_origins;
alter table strategic_models add constraint strategic_models_dismissed_origins check (
  dismissed_origins is null
  or (kind = 'base' and jsonb_typeof(dismissed_origins) = 'array' and jsonb_array_length(dismissed_origins) <= 1000)
);

create unique index if not exists strategic_lines_origin_unique
  on strategic_lines (model_id, (origin->>'kind'), (origin->>'id'))
  where origin is not null;

-- Enregistrement atomique : même contrat que 20261217, avec origin et dismissed_origins.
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
      source_line_id, sources, rate, lag, initial_amount, spread, pnl_stage, target, origin, position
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
      nullif(ligne->>'spread', ''),
      nullif(ligne->>'pnl_stage', ''),
      case when jsonb_typeof(ligne->'target') = 'object' then ligne->'target' end,
      case when jsonb_typeof(ligne->'origin') = 'object' then ligne->'origin' end,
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
    bfr_initial = (p_modele->>'bfr_initial')::numeric,
    dismissed_origins = case when v_kind = 'base' and jsonb_typeof(p_modele->'dismissed_origins') = 'array' then p_modele->'dismissed_origins' end
  where id = v_id;

  return v_id;
end;
$$;

revoke all on function public.strategie_enregistrer_modele(uuid, jsonb) from public, anon;
grant execute on function public.strategie_enregistrer_modele(uuid, jsonb) to authenticated;

-- RLS : inchangée (politiques « Accès société » de 20261124, par ligne, toutes colonnes).

-- Retour arrière. Le code de cette évolution doit d'abord être retiré (il écrit origin et
-- dismissed_origins) ; les références aux sources Futur et les retraits sont alors perdus (les
-- lignes restent, comme des lignes saisies) :
--   drop index if exists strategic_lines_origin_unique;
--   alter table strategic_lines drop constraint if exists strategic_lines_origin;
--   alter table strategic_models drop constraint if exists strategic_models_dismissed_origins;
--   alter table strategic_lines drop column if exists origin;
--   alter table strategic_models drop column if exists dismissed_origins;
--   puis réexécuter, depuis 20261217_long_term_revenue_target.sql, la fonction
--   strategie_enregistrer_modele (et ses revoke / grant).
