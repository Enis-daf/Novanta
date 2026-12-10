-- ---------------------------------------------------------------------------------------------
-- Long terme — scénarios : « Nouvelle source de CA » / « Modifier un CA existant ». Prérequis :
-- 20261124, 20261215, 20261216. Additif : une colonne facultative (null = comportement actuel) ;
-- aucune ligne existante modifiée. Idempotent (réexécutable). Retour arrière : en fin de fichier.
--
-- strategic_lines.target : lignes de CA de scénario seulement (montants annuels ou calculée).
--   {"kind": "none"}                                   nouvelle source de CA (choix explicite) ;
--   {"kind": "lines", "ids": [...], "profile": ...}    modifie ces lignes de CA de l'Activité actuelle ;
--   {"kind": "revenue_total", "ids": [], "profile": ...} modifie le CA total de référence (réparti
--                                                       sur ses lignes de CA) ;
--   profile : "target" (répartition mensuelle identique au CA concerné) ou "own" (répartition de la
--   ligne : uniforme ou personnalisée) — variation en euros ; sans objet en %.
--   null = choix jamais fait (ligne antérieure) : le moteur la lit comme avant (une ligne calculée
--   immédiate en % de lignes de CA de l'Activité actuelle reste une modification de ces lignes ; les
--   autres restent de nouvelles sources).
-- Les identifiants sont vérifiés par l'API (lignes de CA de l'Activité actuelle de la même société),
-- comme sources et weights_ref ; une référence absente est signalée par le moteur, jamais remplacée.

alter table strategic_lines add column if not exists target jsonb;

alter table strategic_lines drop constraint if exists strategic_lines_target;
alter table strategic_lines add constraint strategic_lines_target check (
  target is null
  or (direction = 'in'
    and coalesce(nature, 'revenue') = 'revenue'
    and mode in ('annual', 'calculated')
    and jsonb_typeof(target) = 'object'
    and target->>'kind' in ('none', 'lines', 'revenue_total')
    and (target->>'kind' = 'none'
      or (coalesce(jsonb_typeof(target->'ids'), '') = 'array'
        and coalesce(target->>'profile', '') in ('target', 'own')
        and weights_ref is null
        and (mode <> 'annual' or target->>'profile' = 'own' or weights is null)
        and (mode <> 'calculated' or (lag = 'same_period' and coalesce(spread, 'variable') = 'variable')))))
);

-- Enregistrement atomique : même contrat que 20261216, avec target.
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
      source_line_id, sources, rate, lag, initial_amount, spread, pnl_stage, target, position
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

-- Retour arrière. Le code de cette itération doit d'abord être retiré (il écrit target) ; les choix
-- « Nouvelle source » / « Modifier un CA existant » saisis entre-temps sont perdus (les lignes
-- calculées en % de lignes de CA de l'Activité actuelle redeviennent des modifications implicites) :
--   alter table strategic_lines drop constraint if exists strategic_lines_target;
--   alter table strategic_lines drop column if exists target;
--   puis réexécuter, depuis 20261216_long_term_spread_pnl_stage.sql, la fonction
--   strategie_enregistrer_modele (et ses revoke / grant).
