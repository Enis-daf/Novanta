-- Espace client · Tâches (offre Pilotage) — additive, non destructive. Prérequis :
-- 20261027_action_initiatives.sql. Idempotent (réexécutable). Retour arrière : en fin de fichier.
--
-- Une tâche est un objet indépendant, partagé entre le client et Novanta, rattachable (facultatif)
-- à un chantier Action. Aucune table, fonction, trigger ni policy existants n'est modifié.
--
-- Accès : les quatre tables sont fermées au navigateur (RLS sans policy, aucun droit pour anon et
-- authenticated), comme pennylane_connections. Lectures et écritures passent par les routes
-- /api/taches (lib/espaceClientAcces.ts : session, société, offre Pilotage, Compte démo seul hors
-- Production), avec la clé service_role. Les écritures passent par les fonctions taches_*, qui
-- revérifient que l'objet appartient à la société et écrivent l'objet et son historique dans la
-- même transaction. L'acteur (client / novanta + identifiant de compte) est transmis par la route.
--
-- Suppression d'un chantier clôturé (action_supprimer_chantier, inchangée) : la clé étrangère
-- « on delete set null » détache ses tâches, qui ne sont pas supprimées, et le trigger
-- taches_trace_detachement écrit l'événement « chantier_supprime ».

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

create table if not exists tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references companies(id) on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 200),
  description text not null default '' check (length(description) <= 10000),
  status text not null default 'todo' check (status in ('todo', 'in_progress', 'waiting', 'to_review', 'done')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  assignee text check (assignee in ('client', 'novanta')),
  start_date date,
  due_date date,
  initiative_id uuid references action_initiatives(id) on delete set null,
  position integer not null default 0 check (position >= 0),
  completed_at timestamptz,
  archived_at timestamptz,
  created_by_kind text not null check (created_by_kind in ('client', 'novanta')),
  created_by_user uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tasks_dates check (start_date is null or due_date is null or start_date <= due_date),
  constraint tasks_terminee check ((status = 'done') = (completed_at is not null)),
  -- Cible des clés composites des tables filles : un enfant ne peut pas changer de société.
  constraint tasks_id_organisation unique (id, organization_id)
);

create index if not exists tasks_organisation_colonne on tasks (organization_id, status, position) where archived_at is null;
create index if not exists tasks_organisation_echeance on tasks (organization_id, due_date) where archived_at is null;
create index if not exists tasks_chantier on tasks (initiative_id) where initiative_id is not null;

create table if not exists task_checklist_items (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null,
  organization_id uuid not null references companies(id) on delete cascade,
  label text not null check (length(btrim(label)) between 1 and 300),
  done boolean not null default false,
  position integer not null default 0 check (position >= 0),
  created_at timestamptz not null default now(),
  constraint task_checklist_items_tache foreign key (task_id, organization_id)
    references tasks (id, organization_id) on delete cascade
);

create index if not exists task_checklist_items_tache_idx on task_checklist_items (task_id, position);

create table if not exists task_comments (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null,
  organization_id uuid not null references companies(id) on delete cascade,
  author_kind text not null check (author_kind in ('client', 'novanta')),
  author_user uuid not null,
  body text not null check (length(btrim(body)) between 1 and 5000),
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  constraint task_comments_tache foreign key (task_id, organization_id)
    references tasks (id, organization_id) on delete cascade
);

create index if not exists task_comments_tache_idx on task_comments (task_id, created_at);

-- Identifiant séquentiel : les événements d'une même transaction ont la même heure, l'ordre vient de id.
create table if not exists task_events (
  id bigint generated always as identity primary key,
  task_id uuid not null,
  organization_id uuid not null references companies(id) on delete cascade,
  actor_kind text not null check (actor_kind in ('client', 'novanta', 'systeme')),
  actor_user uuid,
  kind text not null check (kind in (
    'creation', 'modification', 'statut', 'archivage', 'desarchivage',
    'rattachement', 'detachement', 'chantier_supprime',
    'checklist_ajout', 'checklist_modification', 'checklist_suppression',
    'commentaire_ajout', 'commentaire_modification', 'commentaire_suppression'
  )),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object' and octet_length(details::text) <= 4096),
  at timestamptz not null default now(),
  constraint task_events_acteur check ((actor_kind = 'systeme') = (actor_user is null)),
  constraint task_events_tache foreign key (task_id, organization_id)
    references tasks (id, organization_id) on delete cascade
);

create index if not exists task_events_tache_idx on task_events (task_id, id);

-- ---------------------------------------------------------------------------------------------
-- Fermeture au navigateur
-- ---------------------------------------------------------------------------------------------

alter table tasks enable row level security;
alter table task_checklist_items enable row level security;
alter table task_comments enable row level security;
alter table task_events enable row level security;

revoke all on public.tasks, public.task_checklist_items, public.task_comments, public.task_events from public, anon, authenticated;
grant select, insert, update, delete on public.tasks, public.task_checklist_items, public.task_comments, public.task_events to service_role;

-- ---------------------------------------------------------------------------------------------
-- Historique en ajout seul
-- ---------------------------------------------------------------------------------------------

-- Aucune modification ; aucune suppression directe. Seule la disparition de la tâche (suppression
-- de la société, en cascade) emporte son historique : à ce moment, la tâche n'existe déjà plus.
create or replace function taches_proteger_historique()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'Historique des tâches : modification interdite.' using errcode = '42501';
  end if;
  if exists (select 1 from tasks t where t.id = old.task_id) then
    raise exception 'Historique des tâches : suppression interdite.' using errcode = '42501';
  end if;
  return old;
end;
$$;

drop trigger if exists task_events_ajout_seul on task_events;
create trigger task_events_ajout_seul
  before update or delete on task_events
  for each row execute function taches_proteger_historique();

-- ---------------------------------------------------------------------------------------------
-- Détachement par suppression d'un chantier
-- ---------------------------------------------------------------------------------------------

-- Les fonctions taches_* posent le marqueur novanta.taches_ecriture (local à la transaction) et
-- écrivent elles-mêmes leur événement « detachement ». Sans marqueur, le passage à null vient de
-- la clé étrangère : le chantier a été supprimé. Son titre figure dans l'événement de rattachement.
create or replace function taches_trace_detachement()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(current_setting('novanta.taches_ecriture', true), '') <> 'on' then
    insert into task_events (task_id, organization_id, actor_kind, actor_user, kind, details)
    values (new.id, new.organization_id, 'systeme', null, 'chantier_supprime', jsonb_build_object('initiative_id', old.initiative_id));
  end if;
  return null;
end;
$$;

revoke all on function public.taches_trace_detachement() from public, anon, authenticated;

drop trigger if exists tasks_trace_detachement on tasks;
create trigger tasks_trace_detachement
  after update of initiative_id on tasks
  for each row
  when (old.initiative_id is not null and new.initiative_id is null)
  execute function taches_trace_detachement();

-- ---------------------------------------------------------------------------------------------
-- Fonctions internes
-- ---------------------------------------------------------------------------------------------

-- Acteur valide, marqueur posé. Erreurs : 22023 = paramètre invalide (400), P0002 = introuvable (404),
-- 55000 = état incompatible (409), 42501 = interdit (403).
create or replace function taches_preparer(p_acteur_kind text, p_acteur_user uuid)
returns void
language plpgsql
set search_path = public
as $$
begin
  if p_acteur_kind is null or p_acteur_kind not in ('client', 'novanta') or p_acteur_user is null then
    raise exception 'Acteur invalide.' using errcode = '22023';
  end if;
  perform set_config('novanta.taches_ecriture', 'on', true);
end;
$$;

create or replace function taches_evenement(
  p_tache uuid, p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_kind text, p_details jsonb default '{}'::jsonb
)
returns void
language sql
set search_path = public
as $$
  insert into task_events (task_id, organization_id, actor_kind, actor_user, kind, details)
  values (p_tache, p_organisation, p_acteur_kind, p_acteur_user, p_kind, coalesce(p_details, '{}'::jsonb));
$$;

-- Tâche de la société, verrouillée. Archivée : seul le désarchivage est permis.
create or replace function taches_charger(p_organisation uuid, p_tache uuid, p_archivee_permise boolean default false)
returns tasks
language plpgsql
set search_path = public
as $$
declare
  t tasks;
begin
  select * into t from tasks where id = p_tache and organization_id = p_organisation for update;
  if not found then
    raise exception 'Tâche introuvable.' using errcode = 'P0002';
  end if;
  if t.archived_at is not null and not p_archivee_permise then
    raise exception 'Tâche archivée : désarchivez-la pour la modifier.' using errcode = '55000';
  end if;
  return t;
end;
$$;

-- Chantier rattachable : même société et actif au moment du rattachement. Renvoie son titre.
create or replace function taches_chantier_rattachable(p_organisation uuid, p_chantier uuid)
returns text
language plpgsql
set search_path = public
as $$
declare
  titre text;
  statut text;
begin
  select i.title, i.status into titre, statut from action_initiatives i where i.id = p_chantier and i.organization_id = p_organisation;
  if not found then
    raise exception 'Chantier introuvable.' using errcode = '22023';
  end if;
  if statut <> 'active' then
    raise exception 'Seul un chantier en cours peut recevoir une tâche.' using errcode = '55000';
  end if;
  return titre;
end;
$$;

-- Prochaine position en fin de colonne.
create or replace function taches_fin_de_colonne(p_organisation uuid, p_statut text, p_exclue uuid default null)
returns integer
language sql
set search_path = public
as $$
  select coalesce(max(position) + 1, 0)::int from tasks
  where organization_id = p_organisation and status = p_statut and archived_at is null and id is distinct from p_exclue;
$$;

-- Clés acceptées d'un objet jsonb : toute autre clé est refusée (pas de champ silencieusement ignoré).
create or replace function taches_verifier_cles(p_donnees jsonb, p_cles text[])
returns void
language plpgsql
set search_path = public
as $$
declare
  cle text;
begin
  if p_donnees is null or jsonb_typeof(p_donnees) <> 'object' then
    raise exception 'Données invalides.' using errcode = '22023';
  end if;
  for cle in select jsonb_object_keys(p_donnees) loop
    if not (cle = any (p_cles)) then
      raise exception 'Champ inconnu : %.', cle using errcode = '22023';
    end if;
  end loop;
end;
$$;

-- Valeur texte ou null d'une clé (une valeur d'un autre type est refusée).
create or replace function taches_texte(p_donnees jsonb, p_cle text)
returns text
language plpgsql
set search_path = public
as $$
begin
  if not (p_donnees ? p_cle) or jsonb_typeof(p_donnees -> p_cle) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_donnees -> p_cle) <> 'string' then
    raise exception 'Champ % : texte attendu.', p_cle using errcode = '22023';
  end if;
  return p_donnees ->> p_cle;
end;
$$;

create or replace function taches_date(p_donnees jsonb, p_cle text)
returns date
language plpgsql
set search_path = public
as $$
declare
  valeur text := taches_texte(p_donnees, p_cle);
begin
  if valeur is null then
    return null;
  end if;
  if valeur !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Champ % : date AAAA-MM-JJ attendue.', p_cle using errcode = '22023';
  end if;
  return valeur::date;
exception
  when datetime_field_overflow or invalid_datetime_format then
    raise exception 'Champ % : date invalide.', p_cle using errcode = '22023';
end;
$$;

create or replace function taches_uuid(p_donnees jsonb, p_cle text)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  valeur text := taches_texte(p_donnees, p_cle);
begin
  if valeur is null then
    return null;
  end if;
  if valeur !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Champ % : identifiant invalide.', p_cle using errcode = '22023';
  end if;
  return valeur::uuid;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Tâches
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
  perform taches_verifier_cles(p_donnees, array['title', 'description', 'status', 'priority', 'assignee', 'start_date', 'due_date', 'initiative_id']);
  if not exists (select 1 from companies c where c.id = p_organisation) then
    raise exception 'Société introuvable.' using errcode = 'P0002';
  end if;

  t.organization_id := p_organisation;
  t.title := btrim(coalesce(taches_texte(p_donnees, 'title'), ''));
  t.description := coalesce(taches_texte(p_donnees, 'description'), '');
  t.status := coalesce(taches_texte(p_donnees, 'status'), 'todo');
  t.priority := coalesce(taches_texte(p_donnees, 'priority'), 'normal');
  t.assignee := taches_texte(p_donnees, 'assignee');
  t.start_date := taches_date(p_donnees, 'start_date');
  t.due_date := taches_date(p_donnees, 'due_date');
  t.initiative_id := taches_uuid(p_donnees, 'initiative_id');
  if t.initiative_id is not null then
    titre_chantier := taches_chantier_rattachable(p_organisation, t.initiative_id);
  end if;

  insert into tasks (organization_id, title, description, status, priority, assignee, start_date, due_date, initiative_id,
                     position, completed_at, created_by_kind, created_by_user)
  values (t.organization_id, t.title, t.description, t.status, t.priority, t.assignee, t.start_date, t.due_date, t.initiative_id,
          taches_fin_de_colonne(p_organisation, t.status), case when t.status = 'done' then now() end, p_acteur_kind, p_acteur_user)
  returning * into t;

  perform taches_evenement(t.id, p_organisation, p_acteur_kind, p_acteur_user, 'creation',
    jsonb_build_object('title', t.title, 'status', t.status, 'assignee', t.assignee));
  if t.initiative_id is not null then
    perform taches_evenement(t.id, p_organisation, p_acteur_kind, p_acteur_user, 'rattachement',
      jsonb_build_object('initiative_id', t.initiative_id, 'titre', titre_chantier));
  end if;
  return t.id;
end;
$$;

-- Modification partielle : seules les clés présentes changent (null efface un champ facultatif).
-- Un changement de statut place la tâche en fin de colonne ; le Kanban passe par taches_deplacer.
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
  perform taches_verifier_cles(p_donnees, array['title', 'description', 'status', 'priority', 'assignee', 'start_date', 'due_date', 'initiative_id']);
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
  if p_donnees ? 'assignee' then apres.assignee := taches_texte(p_donnees, 'assignee'); end if;
  if p_donnees ? 'start_date' then apres.start_date := taches_date(p_donnees, 'start_date'); end if;
  if p_donnees ? 'due_date' then apres.due_date := taches_date(p_donnees, 'due_date'); end if;
  if p_donnees ? 'initiative_id' then apres.initiative_id := taches_uuid(p_donnees, 'initiative_id'); end if;

  -- Rattachement : seul un nouveau lien est contrôlé ; un lien existant reste après la clôture.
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
  if apres.assignee is distinct from avant.assignee then champs := array_append(champs, 'assignee'); end if;
  if apres.start_date is distinct from avant.start_date then champs := array_append(champs, 'start_date'); end if;
  if apres.due_date is distinct from avant.due_date then champs := array_append(champs, 'due_date'); end if;

  update tasks set
    title = apres.title, description = apres.description, status = apres.status, priority = apres.priority,
    assignee = apres.assignee, start_date = apres.start_date, due_date = apres.due_date, initiative_id = apres.initiative_id,
    position = apres.position, completed_at = apres.completed_at, updated_at = now()
  where id = p_tache and organization_id = p_organisation;

  if array_length(champs, 1) is not null then
    perform taches_evenement(p_tache, p_organisation, p_acteur_kind, p_acteur_user, 'modification',
      jsonb_build_object('champs', to_jsonb(champs),
        'avant', jsonb_build_object('title', avant.title, 'priority', avant.priority, 'assignee', avant.assignee, 'start_date', avant.start_date, 'due_date', avant.due_date),
        'apres', jsonb_build_object('title', apres.title, 'priority', apres.priority, 'assignee', apres.assignee, 'start_date', apres.start_date, 'due_date', apres.due_date)));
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

-- Kanban : statut cible + rang dans la colonne (0 = en tête ; au-delà de la fin = en fin).
-- La colonne cible est renumérotée 0, 1, 2… ; l'ancienne colonne garde un ordre continu.
create or replace function taches_deplacer(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_tache uuid, p_statut text, p_rang integer)
returns void
language plpgsql
set search_path = public
as $$
declare
  avant tasks;
  ordre uuid[];
  rang integer;
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  if p_statut is null or p_statut not in ('todo', 'in_progress', 'waiting', 'to_review', 'done') then
    raise exception 'Statut invalide.' using errcode = '22023';
  end if;
  if p_rang is null or p_rang < 0 then
    raise exception 'Rang invalide.' using errcode = '22023';
  end if;
  avant := taches_charger(p_organisation, p_tache);

  -- Verrou des colonnes concernées : deux déplacements simultanés ne s'entremêlent pas.
  perform 1 from tasks where organization_id = p_organisation and status in (p_statut, avant.status) and archived_at is null for update;

  select coalesce(array_agg(id order by position, created_at, id), '{}') into ordre
  from tasks where organization_id = p_organisation and status = p_statut and archived_at is null and id <> p_tache;
  rang := least(p_rang, coalesce(array_length(ordre, 1), 0));
  ordre := ordre[1:rang] || p_tache || ordre[rang + 1:];

  update tasks t set
    status = p_statut,
    position = o.n - 1,
    completed_at = case when t.id <> p_tache then t.completed_at when p_statut = 'done' then coalesce(t.completed_at, now()) else null end,
    updated_at = case when t.id = p_tache then now() else t.updated_at end
  from unnest(ordre) with ordinality as o(id_tache, n)
  where t.id = o.id_tache and t.organization_id = p_organisation;

  if avant.status <> p_statut then
    update tasks t set position = o.n - 1
    from (select x.id as id_tache, row_number() over (order by x.position, x.created_at, x.id) as n
          from tasks x where x.organization_id = p_organisation and x.status = avant.status and x.archived_at is null) o
    where t.id = o.id_tache and t.position <> o.n - 1;

    perform taches_evenement(p_tache, p_organisation, p_acteur_kind, p_acteur_user, 'statut',
      jsonb_build_object('avant', avant.status, 'apres', p_statut));
  end if;
end;
$$;

create or replace function taches_archiver(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_tache uuid, p_archiver boolean)
returns void
language plpgsql
set search_path = public
as $$
declare
  avant tasks;
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  if p_archiver is null then
    raise exception 'Paramètre invalide.' using errcode = '22023';
  end if;
  avant := taches_charger(p_organisation, p_tache, true);
  if (avant.archived_at is not null) = p_archiver then
    return;
  end if;
  update tasks set
    archived_at = case when p_archiver then now() end,
    position = case when p_archiver then position else taches_fin_de_colonne(p_organisation, status, p_tache) end,
    updated_at = now()
  where id = p_tache and organization_id = p_organisation;
  perform taches_evenement(p_tache, p_organisation, p_acteur_kind, p_acteur_user,
    case when p_archiver then 'archivage' else 'desarchivage' end, '{}'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Checklist
-- ---------------------------------------------------------------------------------------------

create or replace function taches_checklist_ajouter(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_tache uuid, p_libelle text)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  id_element uuid;
  libelle text := btrim(coalesce(p_libelle, ''));
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  perform taches_charger(p_organisation, p_tache);
  if (select count(*) from task_checklist_items where task_id = p_tache) >= 100 then
    raise exception 'Une checklist compte au plus 100 éléments.' using errcode = '55000';
  end if;
  insert into task_checklist_items (task_id, organization_id, label, position)
  values (p_tache, p_organisation, libelle,
          (select coalesce(max(position) + 1, 0) from task_checklist_items where task_id = p_tache))
  returning id into id_element;
  perform taches_evenement(p_tache, p_organisation, p_acteur_kind, p_acteur_user, 'checklist_ajout',
    jsonb_build_object('element', id_element, 'libelle', libelle));
  return id_element;
end;
$$;

-- p_libelle et p_fait facultatifs (null = inchangé).
create or replace function taches_checklist_modifier(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_element uuid, p_libelle text, p_fait boolean
)
returns void
language plpgsql
set search_path = public
as $$
declare
  e task_checklist_items;
  libelle text;
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  select * into e from task_checklist_items where id = p_element and organization_id = p_organisation;
  if not found then
    raise exception 'Élément introuvable.' using errcode = 'P0002';
  end if;
  perform taches_charger(p_organisation, e.task_id);
  libelle := coalesce(btrim(p_libelle), e.label);
  if libelle = e.label and coalesce(p_fait, e.done) = e.done then
    return;
  end if;
  update task_checklist_items set label = libelle, done = coalesce(p_fait, e.done) where id = p_element;
  perform taches_evenement(e.task_id, p_organisation, p_acteur_kind, p_acteur_user, 'checklist_modification',
    jsonb_build_object('element', p_element, 'libelle', libelle, 'fait', coalesce(p_fait, e.done)));
end;
$$;

create or replace function taches_checklist_supprimer(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_element uuid)
returns void
language plpgsql
set search_path = public
as $$
declare
  e task_checklist_items;
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  select * into e from task_checklist_items where id = p_element and organization_id = p_organisation;
  if not found then
    raise exception 'Élément introuvable.' using errcode = 'P0002';
  end if;
  perform taches_charger(p_organisation, e.task_id);
  delete from task_checklist_items where id = p_element and organization_id = p_organisation;
  perform taches_evenement(e.task_id, p_organisation, p_acteur_kind, p_acteur_user, 'checklist_suppression',
    jsonb_build_object('element', p_element, 'libelle', e.label));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Commentaires (seul l'auteur modifie ou supprime le sien ; suppression = masquage)
-- ---------------------------------------------------------------------------------------------

create or replace function taches_commentaire_ajouter(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_tache uuid, p_texte text)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  id_commentaire uuid;
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  perform taches_charger(p_organisation, p_tache);
  insert into task_comments (task_id, organization_id, author_kind, author_user, body)
  values (p_tache, p_organisation, p_acteur_kind, p_acteur_user, btrim(coalesce(p_texte, '')))
  returning id into id_commentaire;
  perform taches_evenement(p_tache, p_organisation, p_acteur_kind, p_acteur_user, 'commentaire_ajout',
    jsonb_build_object('commentaire', id_commentaire));
  return id_commentaire;
end;
$$;

create or replace function taches_commentaire_charger(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_commentaire uuid)
returns task_comments
language plpgsql
set search_path = public
as $$
declare
  c task_comments;
begin
  select * into c from task_comments where id = p_commentaire and organization_id = p_organisation and deleted_at is null for update;
  if not found then
    raise exception 'Commentaire introuvable.' using errcode = 'P0002';
  end if;
  if c.author_kind <> p_acteur_kind or c.author_user <> p_acteur_user then
    raise exception 'Seul l''auteur peut modifier ou supprimer ce commentaire.' using errcode = '42501';
  end if;
  perform taches_charger(p_organisation, c.task_id);
  return c;
end;
$$;

create or replace function taches_commentaire_modifier(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_commentaire uuid, p_texte text)
returns void
language plpgsql
set search_path = public
as $$
declare
  c task_comments;
  texte text := btrim(coalesce(p_texte, ''));
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  c := taches_commentaire_charger(p_organisation, p_acteur_kind, p_acteur_user, p_commentaire);
  if texte = c.body then
    return;
  end if;
  update task_comments set body = texte, edited_at = now() where id = p_commentaire;
  perform taches_evenement(c.task_id, p_organisation, p_acteur_kind, p_acteur_user, 'commentaire_modification',
    jsonb_build_object('commentaire', p_commentaire));
end;
$$;

create or replace function taches_commentaire_supprimer(p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_commentaire uuid)
returns void
language plpgsql
set search_path = public
as $$
declare
  c task_comments;
begin
  perform taches_preparer(p_acteur_kind, p_acteur_user);
  c := taches_commentaire_charger(p_organisation, p_acteur_kind, p_acteur_user, p_commentaire);
  update task_comments set deleted_at = now() where id = p_commentaire;
  perform taches_evenement(c.task_id, p_organisation, p_acteur_kind, p_acteur_user, 'commentaire_suppression',
    jsonb_build_object('commentaire', p_commentaire));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Droits d'exécution : service_role seulement
-- ---------------------------------------------------------------------------------------------

revoke all on function public.taches_proteger_historique() from public, anon, authenticated;
revoke all on function public.taches_preparer(text, uuid) from public, anon, authenticated;
revoke all on function public.taches_evenement(uuid, uuid, text, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.taches_charger(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.taches_chantier_rattachable(uuid, uuid) from public, anon, authenticated;
revoke all on function public.taches_fin_de_colonne(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.taches_verifier_cles(jsonb, text[]) from public, anon, authenticated;
revoke all on function public.taches_texte(jsonb, text) from public, anon, authenticated;
revoke all on function public.taches_date(jsonb, text) from public, anon, authenticated;
revoke all on function public.taches_uuid(jsonb, text) from public, anon, authenticated;
revoke all on function public.taches_creer(uuid, text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.taches_modifier(uuid, text, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.taches_deplacer(uuid, text, uuid, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.taches_archiver(uuid, text, uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.taches_checklist_ajouter(uuid, text, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.taches_checklist_modifier(uuid, text, uuid, uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.taches_checklist_supprimer(uuid, text, uuid, uuid) from public, anon, authenticated;
revoke all on function public.taches_commentaire_ajouter(uuid, text, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.taches_commentaire_charger(uuid, text, uuid, uuid) from public, anon, authenticated;
revoke all on function public.taches_commentaire_modifier(uuid, text, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.taches_commentaire_supprimer(uuid, text, uuid, uuid) from public, anon, authenticated;

grant execute on function public.taches_creer(uuid, text, uuid, jsonb) to service_role;
grant execute on function public.taches_modifier(uuid, text, uuid, uuid, jsonb) to service_role;
grant execute on function public.taches_deplacer(uuid, text, uuid, uuid, text, integer) to service_role;
grant execute on function public.taches_archiver(uuid, text, uuid, uuid, boolean) to service_role;
grant execute on function public.taches_checklist_ajouter(uuid, text, uuid, uuid, text) to service_role;
grant execute on function public.taches_checklist_modifier(uuid, text, uuid, uuid, text, boolean) to service_role;
grant execute on function public.taches_checklist_supprimer(uuid, text, uuid, uuid) to service_role;
grant execute on function public.taches_commentaire_ajouter(uuid, text, uuid, uuid, text) to service_role;
grant execute on function public.taches_commentaire_modifier(uuid, text, uuid, uuid, text) to service_role;
grant execute on function public.taches_commentaire_supprimer(uuid, text, uuid, uuid) to service_role;
grant execute on function public.taches_preparer(text, uuid) to service_role;
grant execute on function public.taches_evenement(uuid, uuid, text, uuid, text, jsonb) to service_role;
grant execute on function public.taches_charger(uuid, uuid, boolean) to service_role;
grant execute on function public.taches_chantier_rattachable(uuid, uuid) to service_role;
grant execute on function public.taches_fin_de_colonne(uuid, text, uuid) to service_role;
grant execute on function public.taches_verifier_cles(jsonb, text[]) to service_role;
grant execute on function public.taches_texte(jsonb, text) to service_role;
grant execute on function public.taches_date(jsonb, text) to service_role;
grant execute on function public.taches_uuid(jsonb, text) to service_role;
grant execute on function public.taches_commentaire_charger(uuid, text, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Retour arrière (à exécuter seul, manuellement) — toutes les tâches, checklists, commentaires
-- et historiques sont perdus ; aucune table existante n'est touchée :
--
--   drop table if exists public.task_events, public.task_comments, public.task_checklist_items, public.tasks;
--   drop function if exists public.taches_proteger_historique(), public.taches_trace_detachement(),
--     public.taches_preparer(text, uuid), public.taches_evenement(uuid, uuid, text, uuid, text, jsonb),
--     public.taches_charger(uuid, uuid, boolean), public.taches_chantier_rattachable(uuid, uuid),
--     public.taches_fin_de_colonne(uuid, text, uuid), public.taches_verifier_cles(jsonb, text[]),
--     public.taches_texte(jsonb, text), public.taches_date(jsonb, text), public.taches_uuid(jsonb, text),
--     public.taches_creer(uuid, text, uuid, jsonb), public.taches_modifier(uuid, text, uuid, uuid, jsonb),
--     public.taches_deplacer(uuid, text, uuid, uuid, text, integer), public.taches_archiver(uuid, text, uuid, uuid, boolean),
--     public.taches_checklist_ajouter(uuid, text, uuid, uuid, text),
--     public.taches_checklist_modifier(uuid, text, uuid, uuid, text, boolean),
--     public.taches_checklist_supprimer(uuid, text, uuid, uuid),
--     public.taches_commentaire_ajouter(uuid, text, uuid, uuid, text),
--     public.taches_commentaire_charger(uuid, text, uuid, uuid),
--     public.taches_commentaire_modifier(uuid, text, uuid, uuid, text),
--     public.taches_commentaire_supprimer(uuid, text, uuid, uuid);
-- ---------------------------------------------------------------------------------------------
