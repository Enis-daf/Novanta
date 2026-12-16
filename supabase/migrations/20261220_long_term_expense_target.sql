-- ---------------------------------------------------------------------------------------------
-- Long terme — scénarios : « Modifier une dépense existante ». Prérequis : 20261217 (colonne
-- strategic_lines.target). Élargit UNIQUEMENT la contrainte strategic_lines_target : une ligne de
-- SORTIE de scénario (montants annuels ou calculée) peut désormais viser des dépenses de l'Activité
-- actuelle, avec le même format que pour le CA :
--   {"kind": "none"}                                  nouvelle dépense (choix explicite) ;
--   {"kind": "lines", "ids": [...], "profile": ...}   modifie ces dépenses de l'Activité actuelle.
-- « revenue_total » reste réservé aux lignes de CA. Règles des entrées : inchangées.
-- Aucune ligne existante modifiée, aucune donnée réécrite ; fonction d'enregistrement inchangée
-- (elle écrit déjà target tel que reçu). Idempotent (réexécutable). Retour arrière : en fin de fichier.
-- Les identifiants visés sont vérifiés par l'API (dépenses de l'Activité actuelle de la même société).

alter table strategic_lines drop constraint if exists strategic_lines_target;
alter table strategic_lines add constraint strategic_lines_target check (
  target is null
  or (mode in ('annual', 'calculated')
    and jsonb_typeof(target) = 'object'
    and (
      (direction = 'in' and coalesce(nature, 'revenue') = 'revenue' and target->>'kind' in ('none', 'lines', 'revenue_total'))
      or (direction = 'out' and target->>'kind' in ('none', 'lines'))
    )
    and (target->>'kind' = 'none'
      or (coalesce(jsonb_typeof(target->'ids'), '') = 'array'
        and coalesce(target->>'profile', '') in ('target', 'own')
        and weights_ref is null
        and (mode <> 'annual' or target->>'profile' = 'own' or weights is null)
        and (mode <> 'calculated' or (lag = 'same_period' and coalesce(spread, 'variable') = 'variable')))))
);

-- Vérification (lecture seule) : la contrainte en place doit mentionner direction = 'out'.
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'strategic_lines_target';

-- Retour arrière. Le code de cette itération doit d'abord être retiré ; les lignes de sortie portant
-- une cible doivent être remises à null avant (sinon la contrainte d'origine est refusée) :
--   update strategic_lines set target = null where direction = 'out' and target is not null;
--   puis réexécuter le bloc « alter table … strategic_lines_target » de 20261217_long_term_revenue_target.sql.
