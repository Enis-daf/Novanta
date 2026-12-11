-- Module "Action" : Décision — le dossier qui justifie l'engagement d'un chantier. Additive : une
-- table nouvelle, des fonctions et triggers nouveaux. Aucune table existante modifiée, aucune donnée
-- touchée. Prérequis : 20261027_action_initiatives.sql. Idempotent (réexécutable). Retour arrière :
-- en fin de fichier.
--
-- Décision : pourquoi avons-nous décidé d'agir ? Suivi (action_initiatives, inchangé) : notre action
-- produit-elle les effets attendus ? Le chantier reste l'objet central : un dossier de décision s'y
-- rattache (initiative_id) ; préparé avant le lancement, il n'a pas encore de chantier (null) et lui
-- est rattaché au lancement.
--
-- action_decisions — une VERSION de dossier :
--   status       : draft (en préparation, données dynamiques) | validated (figée, définitive)
--   dossier      : le dossier en préparation (éléments choisis, critères, statuts, commentaires,
--                  décision) — format lib/actionDecision.ts (DossierDecision)
--   snapshot     : posé à la validation : exactement ce que l'utilisateur avait sous les yeux
--                  (valeurs, périodes, séries des graphiques, paramètres, hypothèses, filtres,
--                  critères, statuts, commentaires, décision, justification, réserves, décideur) —
--                  format lib/actionDecision.ts (PhotographieDecision). Jamais recalculé.
--   validated_at / validated_by : posés par la base à la validation (heure du serveur, auth.uid()).
--   revises_id   : version validée que ce dossier révise. Réviser = ouvrir une NOUVELLE version ;
--                  la version validée d'origine reste intacte.
--
-- Règles tenues ici, pas seulement à l'écran :
--   - une version validée ne se modifie plus (trigger) — seule exception : son rattachement au
--     chantier lancé ensuite (initiative_id null -> chantier de la même organisation) ;
--   - une version validée ne se supprime pas (RLS : DELETE limité aux brouillons). La suppression
--     d'un chantier clôturé (action_supprimer_chantier) ou d'une société emporte ses dossiers
--     (cascades) ;
--   - au plus un brouillon par chantier (et un seul brouillon « avant lancement ») par organisation ;
--   - un dossier s'insère toujours en brouillon ; il ne se rattache qu'à un chantier de sa société ;
--     un chantier clôturé ne reçoit plus de brouillon.
-- Sécurité : mêmes règles que les autres tables action_* (sa propre société, module 'past' activé).

create table if not exists action_decisions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references companies(id) on delete cascade,
  initiative_id uuid references action_initiatives(id) on delete cascade,
  status text not null default 'draft' check (status in ('draft', 'validated')),
  revises_id uuid,
  dossier jsonb not null default '{}'::jsonb,
  snapshot jsonb,
  validated_at timestamptz,
  validated_by uuid,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  constraint action_decisions_validation check (
    (status = 'draft' and snapshot is null and validated_at is null)
    or (status = 'validated' and snapshot is not null and validated_at is not null)
  )
);

-- Un seul brouillon par chantier ; un seul brouillon « avant lancement » (sans chantier).
create unique index if not exists action_decisions_un_brouillon
  on action_decisions (organization_id, coalesce(initiative_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'draft';

create index if not exists action_decisions_organisation
  on action_decisions (organization_id, created_at desc);

create or replace function action_proteger_decision()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'Un dossier de décision s''enregistre d''abord en préparation.';
    end if;
    new.validated_at := null;
    new.validated_by := null;
    new.created_at := now();
    new.updated_at := now();
  else
    -- Version validée : figée. Seul son rattachement au chantier lancé ensuite est permis.
    if old.status = 'validated' then
      if new.status is distinct from old.status
        or new.dossier is distinct from old.dossier
        or new.snapshot is distinct from old.snapshot
        or new.validated_at is distinct from old.validated_at
        or new.validated_by is distinct from old.validated_by
        or new.revises_id is distinct from old.revises_id
        or new.organization_id is distinct from old.organization_id
        or new.created_at is distinct from old.created_at
        or new.created_by is distinct from old.created_by
        or not (old.initiative_id is null or new.initiative_id is not distinct from old.initiative_id)
      then
        raise exception 'Décision validée : elle est figée et ne se modifie plus. Révisez-la pour en ouvrir une nouvelle version.';
      end if;
      return new;
    end if;
    if new.organization_id is distinct from old.organization_id or new.created_at is distinct from old.created_at then
      raise exception 'Dossier de décision : société et date de création non modifiables.';
    end if;
    -- Validation : l'heure et le décideur sont ceux de la base, jamais ceux du navigateur.
    if new.status = 'validated' then
      new.validated_at := now();
      new.validated_by := auth.uid();
    end if;
    new.updated_at := now();
  end if;

  if new.initiative_id is not null then
    if not exists (
      select 1 from action_initiatives i where i.id = new.initiative_id and i.organization_id = new.organization_id
    ) then
      raise exception 'Dossier de décision rattaché à un chantier d''une autre organisation.';
    end if;
    if new.status = 'draft' and exists (
      select 1 from action_initiatives i where i.id = new.initiative_id and i.status = 'completed'
    ) then
      raise exception 'Chantier clôturé : il ne reçoit plus de dossier de décision en préparation.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists action_decisions_protection on action_decisions;
create trigger action_decisions_protection
  before insert or update on action_decisions
  for each row execute function action_proteger_decision();

alter table action_decisions enable row level security;

drop policy if exists "Décisions de sa société" on action_decisions;
drop policy if exists "Décisions de sa société : lecture" on action_decisions;
drop policy if exists "Décisions de sa société : création" on action_decisions;
drop policy if exists "Décisions de sa société : modification" on action_decisions;
drop policy if exists "Décisions de sa société : suppression des brouillons" on action_decisions;

create policy "Décisions de sa société : lecture" on action_decisions
  for select
  using (
    organization_id in (select id from companies where owner_id = auth.uid())
    and exists (
      select 1 from organization_modules m
      where m.organization_id = action_decisions.organization_id and m.module_key = 'past' and m.enabled
    )
  );

create policy "Décisions de sa société : création" on action_decisions
  for insert
  with check (
    organization_id in (select id from companies where owner_id = auth.uid())
    and exists (
      select 1 from organization_modules m
      where m.organization_id = action_decisions.organization_id and m.module_key = 'past' and m.enabled
    )
  );

create policy "Décisions de sa société : modification" on action_decisions
  for update
  using (
    organization_id in (select id from companies where owner_id = auth.uid())
    and exists (
      select 1 from organization_modules m
      where m.organization_id = action_decisions.organization_id and m.module_key = 'past' and m.enabled
    )
  )
  with check (
    organization_id in (select id from companies where owner_id = auth.uid())
    and exists (
      select 1 from organization_modules m
      where m.organization_id = action_decisions.organization_id and m.module_key = 'past' and m.enabled
    )
  );

-- Seul un brouillon s'abandonne ; une décision validée reste.
create policy "Décisions de sa société : suppression des brouillons" on action_decisions
  for delete
  using (
    status = 'draft'
    and organization_id in (select id from companies where owner_id = auth.uid())
    and exists (
      select 1 from organization_modules m
      where m.organization_id = action_decisions.organization_id and m.module_key = 'past' and m.enabled
    )
  );

revoke all on public.action_decisions from anon;
revoke truncate on public.action_decisions from authenticated;
grant select, insert, update, delete on public.action_decisions to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Retour arrière (à exécuter seul, manuellement) — les dossiers de décision, y compris validés,
-- sont perdus ; les chantiers et leur suivi ne sont pas touchés :
--
--   drop table if exists action_decisions;
--   drop function if exists action_proteger_decision();
-- ---------------------------------------------------------------------------------------------
