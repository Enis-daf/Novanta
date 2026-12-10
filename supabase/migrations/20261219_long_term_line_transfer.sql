-- ---------------------------------------------------------------------------------------------
-- Long terme — déplacement de lignes entre modèles (Activité actuelle ↔ scénarios, scénario ↔
-- scénario). Prérequis : 20261124, 20261215, 20261216, 20261217, 20261218. Additif : une fonction ;
-- aucune table, colonne, contrainte ni politique modifiée ; aucune donnée existante touchée.
-- Idempotent. Retour arrière : en fin de fichier.
--
-- Un déplacement réécrit DEUX modèles. La ligne garde son identifiant (clé primaire de
-- strategic_lines) : elle doit quitter la source avant d'entrer dans la destination, dans la MÊME
-- transaction. strategie_enregistrer_modele (20261218) est appelée deux fois, source puis
-- destination, dans le corps d'une seule fonction : soit les deux modèles sont écrits, soit aucun
-- (toute erreur — contrainte, modèle d'une autre société — annule l'ensemble).
--
-- Les règles métier (dépendances, conversions, validation complète) sont vérifiées par l'API avant
-- l'appel (lib/strategieTransfert.ts) ; les contraintes de la base restent le dernier rempart.
-- security invoker : RLS « Accès société » (20261124) inchangée, appliquée à chaque écriture.

create or replace function strategie_transferer_lignes(p_company_id uuid, p_source jsonb, p_destination jsonb)
returns void
language plpgsql
security invoker
as $$
declare
  v_source uuid := (p_source->>'id')::uuid;
  v_destination uuid := (p_destination->>'id')::uuid;
begin
  if v_source is null or v_destination is null or v_source = v_destination then
    raise exception 'strategie: source et destination doivent être deux modèles distincts';
  end if;
  -- Deux modèles existants de la société : un déplacement ne crée jamais de modèle.
  if (select count(*) from strategic_models where company_id = p_company_id and id in (v_source, v_destination)) <> 2 then
    raise exception 'strategie: modèle introuvable pour cette société';
  end if;
  perform strategie_enregistrer_modele(p_company_id, p_source);
  perform strategie_enregistrer_modele(p_company_id, p_destination);
end;
$$;

revoke all on function public.strategie_transferer_lignes(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.strategie_transferer_lignes(uuid, jsonb, jsonb) to authenticated;

-- Retour arrière (retirer d'abord le code qui l'appelle : app/api/strategique/transfert) :
--   drop function if exists public.strategie_transferer_lignes(uuid, jsonb, jsonb);
