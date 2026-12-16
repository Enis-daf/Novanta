-- ---------------------------------------------------------------------------------------------
-- Long terme — scénarios : date de prise d'effet. Prérequis : 20261218 (fonction
-- strategie_enregistrer_modele avec origin / dismissed_origins) et 20261220.
--   strategic_models.effective_date : date de prise d'effet globale d'un scénario (1er du mois) ;
--   strategic_lines.effective_date  : date propre à une ligne de scénario (1er du mois), qui ne peut
--                                     que retarder celle du scénario (vérifié par l'API).
-- null = dès le début de la période modélisée : c'est le cas de TOUS les scénarios existants, dont
-- le résultat est donc inchangé. Aucune ligne ni aucun scénario existant modifié, aucune donnée
-- réécrite. La Situation de base (kind = 'base') n'est jamais datée (contrainte).
-- Fonction d'enregistrement : même contrat que 20261218, plus effective_date. Un document qui ne
-- porte pas la clé (écran de production antérieur à cette évolution) CONSERVE les dates déjà
-- enregistrées, au lieu de les effacer. Idempotent (réexécutable). Retour arrière : en fin de fichier.

alter table strategic_models add column if not exists effective_date date;
alter table strategic_lines add column if not exists effective_date date;

alter table strategic_models drop constraint if exists strategic_models_effective_date;
alter table strategic_models add constraint strategic_models_effective_date check (
  effective_date is null or (kind = 'project' and extract(day from effective_date) = 1)
);
alter table strategic_lines drop constraint if exists strategic_lines_effective_date;
alter table strategic_lines add constraint strategic_lines_effective_date check (
  effective_date is null or extract(day from effective_date) = 1
);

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
  v_dates_lignes jsonb;
begin
  insert into strategic_models (id, company_id, kind, name, active, status, position, effective_date)
  values (
    v_id, p_company_id, v_kind, p_modele->>'name',
    coalesce((p_modele->>'active')::boolean, true),
    coalesce(p_modele->>'status', 'planned'),
    coalesce((p_modele->>'position')::integer, 0),
    case when v_kind = 'project' then (p_modele->>'effective_date')::date end
  )
  on conflict (id) do update set
    name = excluded.name,
    active = excluded.active,
    status = excluded.status,
    position = excluded.position,
    -- Document sans la clé (écran antérieur à cette évolution) : la date enregistrée est conservée.
    effective_date = case when p_modele ? 'effective_date' then excluded.effective_date else strategic_models.effective_date end,
    updated_at = now()
  where strategic_models.company_id = p_company_id and strategic_models.kind = excluded.kind;

  if not exists (select 1 from strategic_models where id = v_id and company_id = p_company_id) then
    raise exception 'strategie: modèle introuvable pour cette société';
  end if;

  -- Dates de prise d'effet des lignes avant réécriture : conservées pour un document sans la clé.
  select coalesce(jsonb_object_agg(id::text, effective_date), '{}'::jsonb) into v_dates_lignes
  from strategic_lines where model_id = v_id and effective_date is not null;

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
      source_line_id, sources, rate, lag, initial_amount, spread, pnl_stage, target, origin, position,
      effective_date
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
      coalesce((ligne->>'position')::integer, 0),
      case
        when v_kind <> 'project' then null
        when ligne ? 'effective_date' then (ligne->>'effective_date')::date
        else (v_dates_lignes->>(ligne->>'id'))::date
      end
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
-- strategie_transferer_lignes (20261219) appelle cette fonction : inchangée.

-- Vérification (lecture seule) — attendu : 2 colonnes, 2 contraintes, aucune date renseignée.
--   select table_name, column_name, data_type from information_schema.columns
--    where column_name = 'effective_date' and table_name in ('strategic_models', 'strategic_lines');
--   select conname from pg_constraint where conname in ('strategic_models_effective_date', 'strategic_lines_effective_date');
--   select (select count(*) from strategic_models where effective_date is not null) as scenarios_dates,
--          (select count(*) from strategic_lines where effective_date is not null) as lignes_datees;

-- Retour arrière. Le code de cette évolution doit d'abord être retiré (il écrit effective_date) ;
-- les dates saisies sont alors perdues (les scénarios reprennent effet dès le début) :
--   réexécuter la fonction de 20261218_long_term_futur_origin.sql (create or replace … grant) ;
--   alter table strategic_lines drop constraint if exists strategic_lines_effective_date;
--   alter table strategic_models drop constraint if exists strategic_models_effective_date;
--   alter table strategic_lines drop column if exists effective_date;
--   alter table strategic_models drop column if exists effective_date;
