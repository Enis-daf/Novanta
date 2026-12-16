-- Espace client · Tâches : responsables (personnes) et dépendances fin-début — additive. Prérequis :
-- 20261222_taches.sql. Idempotent (réexécutable). Retour arrière : en fin de fichier.
--
-- Une PERSONNE est un objet métier de la société (prénom, nom, initiales, couleur) : ni compte, ni
-- accès, ni permission. Elle ne touche ni auth.users, ni companies, ni l'offre.
-- Une DÉPENDANCE dit « la tâche B ne peut commencer qu'une fois A terminée » ; les cycles sont refusés.
-- Mêmes règles que 20261222 : tables fermées au navigateur, écritures par fonctions (service_role),
-- société et acteur fournis par la route après le contrôle d'accès.

-- ---------------------------------------------------------------------------------------------
-- Personnes
-- ---------------------------------------------------------------------------------------------

create table if not exists task_people (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references companies(id) on delete cascade,
  first_name text not null check (length(btrim(first_name)) between 1 and 80),
  last_name text not null default '' check (length(last_name) <= 80),
  initials text not null check (length(initials) between 1 and 3 and initials = upper(initials) and initials !~ '\s'),
  color text not null check (color in ('#334155', '#0f766e', '#1d4ed8', '#7c3aed', '#b45309', '#be123c', '#15803d', '#6b7280')),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint task_people_id_organisation unique (id, organization_id)
);

create index if not exists task_people_organisation on task_people (organization_id, archived_at);

alter table tasks add column if not exists assignee_person_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_responsable') then
    alter table tasks add constraint tasks_responsable foreign key (assignee_person_id, organization_id)
      references task_people (id, organization_id);
  end if;
end;
$$;

create index if not exists tasks_responsable_idx on tasks (assignee_person_id) where assignee_person_id is not null;

-- ---------------------------------------------------------------------------------------------
-- Dépendances (fin-début) : predecessor doit être terminée avant successor
-- ---------------------------------------------------------------------------------------------

create table if not exists task_dependencies (
  predecessor_id uuid not null,
  successor_id uuid not null,
  organization_id uuid not null references companies(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (predecessor_id, successor_id),
  constraint task_dependencies_distinctes check (predecessor_id <> successor_id),
  constraint task_dependencies_predecesseur foreign key (predecessor_id, organization_id)
    references tasks (id, organization_id) on delete cascade,
  constraint task_dependencies_successeur foreign key (successor_id, organization_id)
    references tasks (id, organization_id) on delete cascade
);

create index if not exists task_dependencies_successeur_idx on task_dependencies (successor_id);
create index if not exists task_dependencies_organisation_idx on task_dependencies (organization_id);

-- Nouveaux types d'événement (contrainte élargie AVANT tout usage).
alter table task_events drop constraint if exists task_events_kind_check;
alter table task_events add constraint task_events_kind_check check (kind in (
  'creation', 'modification', 'statut', 'archivage', 'desarchivage',
  'rattachement', 'detachement', 'chantier_supprime',
  'checklist_ajout', 'checklist_modification', 'checklist_suppression',
  'commentaire_ajout', 'commentaire_modification', 'commentaire_suppression',
  'dependance_ajout', 'dependance_suppression'
));

alter table task_people enable row level security;
alter table task_dependencies enable row level security;

revoke all on public.task_people, public.task_dependencies from public, anon, authenticated;
grant select, insert, update, delete on public.task_people, public.task_dependencies to service_role;

-- ---------------------------------------------------------------------------------------------
-- Fonctions internes
-- ---------------------------------------------------------------------------------------------

-- Responsable attribuable : de la même société et non archivé (sinon 22023 / 55000).
create or replace function taches_personne_attribuable(p_organisation uuid, p_personne uuid)
returns void
language plpgsql
set search_path = public
as $$
declare
  archivee timestamptz;
begin
  select p.archived_at into archivee from task_people p where p.id = p_personne and p.organization_id = p_organisation;
  if not found then
    raise exception 'Responsable introuvable.' using errcode = '22023';
  end if;
  if archivee is not null then
    raise exception 'Ce responsable est archivé.' using errcode = '55000';
  end if;
end;
$$;

create or replace function taches_personne_valeurs(p_donnees jsonb, p_avant task_people)
returns task_people
language plpgsql
set search_path = public
as $$
declare
  p task_people := p_avant;
begin
  if p_donnees ? 'first_name' then p.first_name := btrim(coalesce(taches_texte(p_donnees, 'first_name'), '')); end if;
  if p_donnees ? 'last_name' then p.last_name := btrim(coalesce(taches_texte(p_donnees, 'last_name'), '')); end if;
  if p_donnees ? 'initials' then p.initials := upper(btrim(coalesce(taches_texte(p_donnees, 'initials'), ''))); end if;
  if p_donnees ? 'color' then p.color := taches_texte(p_donnees, 'color'); end if;
  return p;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Personnes : création, modification, archivage
-- ---------------------------------------------------------------------------------------------

create or replace function taches_personne_creer(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_donnees jsonb)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  p task_people;
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  perform taches_verifier_cles(p_donnees, array['first_name', 'last_name', 'initials', 'color']);
  if not exists (select 1 from companies c where c.id = p_organisation) then
    raise exception 'Société introuvable.' using errcode = 'P0002';
  end if;
  if (select count(*) from task_people where organization_id = p_organisation) >= 200 then
    raise exception 'Une société compte au plus 200 personnes.' using errcode = '55000';
  end if;
  p.last_name := '';
  p := taches_personne_valeurs(p_donnees, p);
  insert into task_people (organization_id, first_name, last_name, initials, color)
  values (p_organisation, p.first_name, coalesce(p.last_name, ''), p.initials, p.color)
  returning id into p.id;
  return p.id;
end;
$$;

create or replace function taches_personne_modifier(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_personne uuid, p_donnees jsonb)
returns void
language plpgsql
set search_path = public
as $$
declare
  avant task_people;
  apres task_people;
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  perform taches_verifier_cles(p_donnees, array['first_name', 'last_name', 'initials', 'color']);
  select * into avant from task_people where id = p_personne and organization_id = p_organisation for update;
  if not found then
    raise exception 'Personne introuvable.' using errcode = 'P0002';
  end if;
  apres := taches_personne_valeurs(p_donnees, avant);
  update task_people set first_name = apres.first_name, last_name = apres.last_name, initials = apres.initials,
    color = apres.color, updated_at = now()
  where id = p_personne and organization_id = p_organisation;
end;
$$;

-- Archiver une personne ne touche pas ses tâches : elles gardent leur responsable, affiché « archivé ».
create or replace function taches_personne_archiver(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_personne uuid, p_archiver boolean)
returns void
language plpgsql
set search_path = public
as $$
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  if p_archiver is null then
    raise exception 'Paramètre invalide.' using errcode = '22023';
  end if;
  update task_people set archived_at = case when p_archiver then coalesce(archived_at, now()) end, updated_at = now()
  where id = p_personne and organization_id = p_organisation;
  if not found then
    raise exception 'Personne introuvable.' using errcode = 'P0002';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Dépendances : ajout (sans cycle) et suppression
-- ---------------------------------------------------------------------------------------------

create or replace function taches_dependance_ajouter(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_tache uuid, p_predecesseur uuid)
returns void
language plpgsql
set search_path = public
as $$
declare
  successeur tasks;
  predecesseur tasks;
  cycle boolean;
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  if p_predecesseur is null or p_predecesseur = p_tache then
    raise exception 'Une tâche ne peut pas dépendre d''elle-même.' using errcode = '22023';
  end if;
  -- Une seule vérification de cycle à la fois par société.
  perform pg_advisory_xact_lock(hashtextextended('taches_dependances:' || p_organisation::text, 0));
  successeur := taches_charger(p_organisation, p_tache);
  begin
    predecesseur := taches_charger(p_organisation, p_predecesseur);
  exception
    when sqlstate 'P0002' then
      raise exception 'Tâche prédécesseur introuvable.' using errcode = '22023';
  end;
  if exists (select 1 from task_dependencies where predecessor_id = p_predecesseur and successor_id = p_tache) then
    return;
  end if;
  if (select count(*) from task_dependencies where successor_id = p_tache) >= 50 then
    raise exception 'Une tâche compte au plus 50 prédécesseurs.' using errcode = '55000';
  end if;

  -- Cycle si le prédécesseur est déjà atteignable en suivant les successeurs de la tâche.
  with recursive suite(id) as (
    select d.successor_id from task_dependencies d where d.predecessor_id = p_tache and d.organization_id = p_organisation
    union
    select d.successor_id from task_dependencies d join suite s on d.predecessor_id = s.id where d.organization_id = p_organisation
  )
  select exists (select 1 from suite where id = p_predecesseur) into cycle;
  if cycle then
    raise exception 'Dépendance circulaire : « % » dépend déjà, directement ou non, de cette tâche.', predecesseur.title using errcode = '55000';
  end if;

  insert into task_dependencies (predecessor_id, successor_id, organization_id) values (p_predecesseur, p_tache, p_organisation);
  perform taches_evenement(p_tache, p_organisation, p_acteur_kind, p_acteur_user, 'dependance_ajout',
    jsonb_build_object('sens', 'predecesseur', 'tache', p_predecesseur, 'titre', predecesseur.title));
  perform taches_evenement(p_predecesseur, p_organisation, p_acteur_kind, p_acteur_user, 'dependance_ajout',
    jsonb_build_object('sens', 'successeur', 'tache', p_tache, 'titre', successeur.title));
end;
$$;

create or replace function taches_dependance_supprimer(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_tache uuid, p_predecesseur uuid)
returns void
language plpgsql
set search_path = public
as $$
declare
  titre_successeur text;
  titre_predecesseur text;
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  perform taches_charger(p_organisation, p_tache);
  delete from task_dependencies where predecessor_id = p_predecesseur and successor_id = p_tache and organization_id = p_organisation;
  if not found then
    raise exception 'Dépendance introuvable.' using errcode = 'P0002';
  end if;
  select title into titre_successeur from tasks where id = p_tache;
  select title into titre_predecesseur from tasks where id = p_predecesseur;
  perform taches_evenement(p_tache, p_organisation, p_acteur_kind, p_acteur_user, 'dependance_suppression',
    jsonb_build_object('sens', 'predecesseur', 'tache', p_predecesseur, 'titre', titre_predecesseur));
  perform taches_evenement(p_predecesseur, p_organisation, p_acteur_kind, p_acteur_user, 'dependance_suppression',
    jsonb_build_object('sens', 'successeur', 'tache', p_tache, 'titre', titre_successeur));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Création et modification de tâche : le responsable devient une personne (assignee_person_id).
-- L'ancienne colonne assignee (client / novanta) reste en base, n'est plus écrite.
-- ---------------------------------------------------------------------------------------------

create or replace function taches_creer(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_donnees jsonb)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  t tasks;
  titre_chantier text;
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  perform taches_verifier_cles(p_donnees, array['title', 'description', 'status', 'priority', 'assignee_person_id', 'start_date', 'due_date', 'initiative_id']);
  if not exists (select 1 from companies c where c.id = p_organisation) then
    raise exception 'Société introuvable.' using errcode = 'P0002';
  end if;

  t.organization_id := p_organisation;
  t.title := btrim(coalesce(taches_texte(p_donnees, 'title'), ''));
  t.description := coalesce(taches_texte(p_donnees, 'description'), '');
  t.status := coalesce(taches_texte(p_donnees, 'status'), 'todo');
  t.priority := coalesce(taches_texte(p_donnees, 'priority'), 'normal');
  t.assignee_person_id := taches_uuid(p_donnees, 'assignee_person_id');
  t.start_date := taches_date(p_donnees, 'start_date');
  t.due_date := taches_date(p_donnees, 'due_date');
  t.initiative_id := taches_uuid(p_donnees, 'initiative_id');
  if t.assignee_person_id is not null then
    perform taches_personne_attribuable(p_organisation, t.assignee_person_id);
  end if;
  if t.initiative_id is not null then
    titre_chantier := taches_chantier_rattachable(p_organisation, t.initiative_id);
  end if;

  insert into tasks (organization_id, title, description, status, priority, assignee_person_id, start_date, due_date, initiative_id,
                     position, completed_at, created_by_kind, created_by_user)
  values (t.organization_id, t.title, t.description, t.status, t.priority, t.assignee_person_id, t.start_date, t.due_date, t.initiative_id,
          taches_fin_de_colonne(p_organisation, t.status), case when t.status = 'done' then now() end, p_acteur_kind, p_acteur_user)
  returning * into t;

  perform taches_evenement(t.id, p_organisation, p_acteur_kind, p_acteur_user, 'creation',
    jsonb_build_object('title', t.title, 'status', t.status, 'assignee_person_id', t.assignee_person_id));
  if t.initiative_id is not null then
    perform taches_evenement(t.id, p_organisation, p_acteur_kind, p_acteur_user, 'rattachement',
      jsonb_build_object('initiative_id', t.initiative_id, 'titre', titre_chantier));
  end if;
  return t.id;
end;
$$;

create or replace function taches_modifier(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_tache uuid, p_donnees jsonb)
returns void
language plpgsql
set search_path = public
as $$
declare
  avant tasks;
  apres tasks;
  champs text[] := '{}';
  titre_chantier text;
  ancien_titre text;
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  perform taches_verifier_cles(p_donnees, array['title', 'description', 'status', 'priority', 'assignee_person_id', 'start_date', 'due_date', 'initiative_id']);
  avant := taches_charger(p_organisation, p_tache);
  apres := avant;

  if p_donnees ? 'title' then apres.title := btrim(coalesce(taches_texte(p_donnees, 'title'), '')); end if;
  if p_donnees ? 'description' then apres.description := coalesce(taches_texte(p_donnees, 'description'), ''); end if;
  if p_donnees ? 'status' then
    apres.status := taches_texte(p_donnees, 'status');
    if apres.status is null then
      raise exception 'Statut obligatoire.' using errcode = '22023';
    end if;
  end if;
  if p_donnees ? 'priority' then
    apres.priority := taches_texte(p_donnees, 'priority');
    if apres.priority is null then
      raise exception 'Priorité obligatoire.' using errcode = '22023';
    end if;
  end if;
  if p_donnees ? 'assignee_person_id' then apres.assignee_person_id := taches_uuid(p_donnees, 'assignee_person_id'); end if;
  if p_donnees ? 'start_date' then apres.start_date := taches_date(p_donnees, 'start_date'); end if;
  if p_donnees ? 'due_date' then apres.due_date := taches_date(p_donnees, 'due_date'); end if;
  if p_donnees ? 'initiative_id' then apres.initiative_id := taches_uuid(p_donnees, 'initiative_id'); end if;

  if apres.assignee_person_id is distinct from avant.assignee_person_id and apres.assignee_person_id is not null then
    perform taches_personne_attribuable(p_organisation, apres.assignee_person_id);
  end if;
  if apres.initiative_id is distinct from avant.initiative_id and apres.initiative_id is not null then
    titre_chantier := taches_chantier_rattachable(p_organisation, apres.initiative_id);
  end if;

  if apres.status is distinct from avant.status then
    apres.position := taches_fin_de_colonne(p_organisation, apres.status, p_tache);
    apres.completed_at := case when apres.status = 'done' then now() end;
  end if;

  if apres.title is distinct from avant.title then champs := array_append(champs, 'title'); end if;
  if apres.description is distinct from avant.description then champs := array_append(champs, 'description'); end if;
  if apres.priority is distinct from avant.priority then champs := array_append(champs, 'priority'); end if;
  if apres.assignee_person_id is distinct from avant.assignee_person_id then champs := array_append(champs, 'assignee_person_id'); end if;
  if apres.start_date is distinct from avant.start_date then champs := array_append(champs, 'start_date'); end if;
  if apres.due_date is distinct from avant.due_date then champs := array_append(champs, 'due_date'); end if;

  update tasks set
    title = apres.title, description = apres.description, status = apres.status, priority = apres.priority,
    assignee_person_id = apres.assignee_person_id, start_date = apres.start_date, due_date = apres.due_date, initiative_id = apres.initiative_id,
    position = apres.position, completed_at = apres.completed_at, updated_at = now()
  where id = p_tache and organization_id = p_organisation;

  if array_length(champs, 1) is not null then
    perform taches_evenement(p_tache, p_organisation, p_acteur_kind, p_acteur_user, 'modification',
      jsonb_build_object('champs', to_jsonb(champs),
        'avant', jsonb_build_object('title', avant.title, 'priority', avant.priority, 'assignee_person_id', avant.assignee_person_id, 'start_date', avant.start_date, 'due_date', avant.due_date),
        'apres', jsonb_build_object('title', apres.title, 'priority', apres.priority, 'assignee_person_id', apres.assignee_person_id, 'start_date', apres.start_date, 'due_date', apres.due_date)));
  end if;
  if apres.status is distinct from avant.status then
    perform taches_evenement(p_tache, p_organisation, p_acteur_kind, p_acteur_user, 'statut',
      jsonb_build_object('avant', avant.status, 'apres', apres.status));
  end if;
  if apres.initiative_id is distinct from avant.initiative_id then
    if avant.initiative_id is not null then
      select i.title into ancien_titre from action_initiatives i where i.id = avant.initiative_id;
      perform taches_evenement(p_tache, p_organisation, p_acteur_kind, p_acteur_user, 'detachement',
        jsonb_build_object('initiative_id', avant.initiative_id, 'titre', ancien_titre));
    end if;
    if apres.initiative_id is not null then
      perform taches_evenement(p_tache, p_organisation, p_acteur_kind, p_acteur_user, 'rattachement',
        jsonb_build_object('initiative_id', apres.initiative_id, 'titre', titre_chantier));
    end if;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Droits : service_role seulement
-- ---------------------------------------------------------------------------------------------

revoke all on function public.taches_personne_attribuable(uuid, uuid) from public, anon, authenticated;
revoke all on function public.taches_personne_valeurs(jsonb, task_people) from public, anon, authenticated;
revoke all on function public.taches_personne_creer(uuid, text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.taches_personne_modifier(uuid, text, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.taches_personne_archiver(uuid, text, uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.taches_dependance_ajouter(uuid, text, uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.taches_dependance_supprimer(uuid, text, uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.taches_creer(uuid, text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.taches_modifier(uuid, text, uuid, uuid, jsonb) from public, anon, authenticated;

grant execute on function public.taches_personne_attribuable(uuid, uuid) to service_role;
grant execute on function public.taches_personne_valeurs(jsonb, task_people) to service_role;
grant execute on function public.taches_personne_creer(uuid, text, uuid, jsonb) to service_role;
grant execute on function public.taches_personne_modifier(uuid, text, uuid, uuid, jsonb) to service_role;
grant execute on function public.taches_personne_archiver(uuid, text, uuid, uuid, boolean) to service_role;
grant execute on function public.taches_dependance_ajouter(uuid, text, uuid, uuid, uuid) to service_role;
grant execute on function public.taches_dependance_supprimer(uuid, text, uuid, uuid, uuid) to service_role;
grant execute on function public.taches_creer(uuid, text, uuid, jsonb) to service_role;
grant execute on function public.taches_modifier(uuid, text, uuid, uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Retour arrière (à exécuter à la main si besoin ; puis réexécuter taches_creer / taches_modifier
-- de 20261222_taches.sql pour revenir à l'attribution client / novanta) :
--
-- drop function if exists taches_dependance_supprimer(uuid, text, uuid, uuid, uuid);
-- drop function if exists taches_dependance_ajouter(uuid, text, uuid, uuid, uuid);
-- drop function if exists taches_personne_archiver(uuid, text, uuid, uuid, boolean);
-- drop function if exists taches_personne_modifier(uuid, text, uuid, uuid, jsonb);
-- drop function if exists taches_personne_creer(uuid, text, uuid, jsonb);
-- drop function if exists taches_personne_valeurs(jsonb, task_people);
-- drop function if exists taches_personne_attribuable(uuid, uuid);
-- drop table if exists task_dependencies;
-- alter table tasks drop constraint if exists tasks_responsable;
-- alter table tasks drop column if exists assignee_person_id;
-- drop table if exists task_people;
-- (la contrainte task_events_kind_check élargie peut rester : elle accepte les anciens types)
-- ---------------------------------------------------------------------------------------------
