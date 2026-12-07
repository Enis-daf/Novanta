-- ---------------------------------------------------------------------------------------------
-- Long terme (ex-« Stratégique ») — itération 3 : répartition des lignes calculées et étage P&L
-- des dépenses. Prérequis : 20261124_strategic_scenarios.sql, 20261215_strategic_engine_v2.sql.
-- Additif : deux colonnes facultatives (null = comportement actuel) ; aucune ligne existante
-- modifiée, aucune conversion. Idempotent (réexécutable). Retour arrière : voir en fin de fichier.
--
-- strategic_lines :
--   spread    : lignes calculées seulement — 'variable' (suit le profil mensuel de sa base) ou
--               'smoothed' (lissée : même total annuel, à parts égales sur les mois). null = ligne
--               enregistrée avant l'itération 3 : calcul d'origine inchangé (décalée : répartition
--               mensuelle propre, weights / weights_ref). Avec spread, la ligne n'a jamais de
--               répartition propre ; un récurrent cumulé ('recurring') est toujours lissé.
--   pnl_stage : dépenses seulement — étage du P&L analytique, mêmes clés que les catégories de
--               Novanta (lib/futurPnl.ts::GROUPES_ETAGE) : 'gross_margin' (Coûts directs),
--               'contribution_margin' (Autres coûts variables), 'ebitda' (Coûts de structure),
--               'extra_pnl' (Extra P&L), 'financing' (Financement, hors P&L). null = « À classer » :
--               comptée dans les dépenses, jamais affectée d'office.
--
-- strategic_models.status : inchangé et conservé (les anciens Planifié / En exécution restent lus
-- et réécrits tels quels) ; il n'a plus d'effet sur le calcul.

alter table strategic_lines add column if not exists spread text;
alter table strategic_lines add column if not exists pnl_stage text;

alter table strategic_lines drop constraint if exists strategic_lines_spread;
alter table strategic_lines add constraint strategic_lines_spread check (
  spread is null
  or (mode = 'calculated'
    and spread in ('variable', 'smoothed')
    and not (lag = 'recurring' and spread = 'variable')
    and weights is null and weights_ref is null)
);

alter table strategic_lines drop constraint if exists strategic_lines_pnl_stage;
alter table strategic_lines add constraint strategic_lines_pnl_stage check (
  pnl_stage is null
  or (direction = 'out' and pnl_stage in ('gross_margin', 'contribution_margin', 'ebitda', 'extra_pnl', 'financing'))
);

-- strategic_lines_mode_coherent (20261215) : inchangée. Une ligne calculée immédiate répartie n'a
-- pas de dates ; une ligne décalée répartie garde sa date de début (première année d'impact) et
-- n'a pas de répartition propre (weights null, admis par la contrainte).

-- Enregistrement atomique : même contrat que 20261215, avec spread et pnl_stage.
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
      source_line_id, sources, rate, lag, initial_amount, spread, pnl_stage, position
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

-- Retour arrière. Le code de l'itération 3 doit d'abord être retiré (il écrit spread et
-- pnl_stage) ; les répartitions et étages saisis entre-temps sont perdus :
--   alter table strategic_lines drop constraint if exists strategic_lines_spread;
--   alter table strategic_lines drop constraint if exists strategic_lines_pnl_stage;
--   alter table strategic_lines drop column if exists spread, drop column if exists pnl_stage;
--   puis réexécuter, depuis 20261215_strategic_engine_v2.sql, la fonction
--   strategie_enregistrer_modele (et ses revoke / grant).
