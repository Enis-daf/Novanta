-- Espace client · Documents (offre Pilotage) — additive, non destructive. Prérequis :
-- 20261222_taches.sql et 20261223_taches_personnes_dependances.sql. Idempotent (réexécutable).
-- Retour arrière : en fin de fichier.
--
-- Bibliothèque documentaire par société : dossiers (arborescence libre, 7 dossiers proposés à la
-- première ouverture), documents stockés une seule fois dans l'espace de stockage privé
-- « documents », et liens tâche ↔ document (un document peut servir à plusieurs tâches sans être
-- copié). Aucune table, fonction, trigger ni policy existants hors Tâches n'est modifié ; côté
-- Tâches, seule la liste des types d'historique est élargie (document associé / retiré).
--
-- Accès : comme les tâches, tables fermées au navigateur (RLS sans policy, aucun droit pour anon et
-- authenticated). Tout passe par les routes /api/documents (lib/espaceClientAcces.ts : session,
-- société, offre Pilotage, Compte démo seul hors Production) avec la clé service_role ; les
-- écritures passent par les fonctions documents_*, qui revérifient l'appartenance à la société et
-- écrivent l'objet et son historique dans la même transaction.
--
-- Fichiers : chemin {société}/{document} généré ici, jamais un nom fourni par l'utilisateur ; dépôt
-- direct navigateur → stockage par URL signée, puis confirmation par le serveur, qui relit le
-- fichier (taille, signature, SHA-256) avant de le rendre disponible. Aucune policy sur
-- storage.objects : seul le serveur lit et écrit. Suppression logique, fichier purgé 30 jours après.

-- ---------------------------------------------------------------------------------------------
-- Espace de stockage privé
-- ---------------------------------------------------------------------------------------------

do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values (
      'documents', 'documents', false, 26214400,
      array[
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'text/csv',
        'image/png',
        'image/jpeg'
      ]
    )
    on conflict (id) do update set
      public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

-- Une ligne par société dont la bibliothèque a été ouverte : les dossiers proposés ne sont créés
-- qu'une fois (un dossier renommé ou supprimé ne réapparaît pas).
create table if not exists document_libraries (
  organization_id uuid primary key references companies(id) on delete cascade,
  initialized_at timestamptz not null default now()
);

create table if not exists document_folders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references companies(id) on delete cascade,
  parent_id uuid,
  name text not null check (length(name) between 1 and 120 and name = btrim(name)),
  position integer not null default 0 check (position >= 0),
  created_by_kind text not null check (created_by_kind in ('client', 'novanta', 'systeme')),
  created_by_user uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint document_folders_auteur check ((created_by_kind = 'systeme') = (created_by_user is null)),
  constraint document_folders_id_organisation unique (id, organization_id),
  -- Le parent appartient à la même société ; un dossier ne change jamais de parent (pas de cycle).
  constraint document_folders_parent foreign key (parent_id, organization_id) references document_folders (id, organization_id),
  constraint document_folders_pas_soi_meme check (parent_id is null or parent_id <> id)
);

-- Deux dossiers frères ne portent pas le même nom (casse ignorée).
create unique index if not exists document_folders_nom_unique
  on document_folders (organization_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
create index if not exists document_folders_parent_idx on document_folders (parent_id) where parent_id is not null;

create table if not exists documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references companies(id) on delete cascade,
  folder_id uuid,
  name text not null check (length(name) between 1 and 200 and name = btrim(name)),
  extension text not null check (extension in ('pdf', 'xlsx', 'docx', 'pptx', 'csv', 'png', 'jpg')),
  mime_type text not null,
  size_bytes bigint not null check (size_bytes between 1 and 26214400),
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path text not null unique,
  status text not null default 'pending' check (status in ('pending', 'available')),
  uploaded_by_kind text not null check (uploaded_by_kind in ('client', 'novanta')),
  uploaded_by_user uuid not null,
  created_at timestamptz not null default now(),
  available_at timestamptz,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by_kind text check (deleted_by_kind in ('client', 'novanta')),
  deleted_by_user uuid,
  purge_after timestamptz,
  purged_at timestamptz,
  constraint documents_id_organisation unique (id, organization_id),
  constraint documents_dossier foreign key (folder_id, organization_id) references document_folders (id, organization_id),
  constraint documents_chemin check (storage_path = organization_id::text || '/' || id::text),
  constraint documents_extension_du_nom check (
    lower(name) ~ ('\.' || case extension when 'jpg' then '(jpg|jpeg)' else extension end || '$')
  ),
  constraint documents_disponible check ((status = 'available') = (sha256 is not null and available_at is not null)),
  constraint documents_suppression check (
    (deleted_at is null) = (purge_after is null)
    and (deleted_at is null) = (deleted_by_kind is null)
    and (purged_at is null or deleted_at is not null)
  )
);

create index if not exists documents_dossier_idx on documents (organization_id, folder_id) where deleted_at is null;
create index if not exists documents_recents_idx on documents (organization_id, available_at desc) where deleted_at is null and status = 'available';
create index if not exists documents_purge_idx on documents (purge_after) where deleted_at is not null and purged_at is null;

-- Un document associé à plusieurs tâches n'est stocké qu'une fois : seul le lien est multiplié.
create table if not exists task_documents (
  task_id uuid not null,
  document_id uuid not null,
  organization_id uuid not null references companies(id) on delete cascade,
  linked_by_kind text not null check (linked_by_kind in ('client', 'novanta')),
  linked_by_user uuid not null,
  linked_at timestamptz not null default now(),
  primary key (task_id, document_id),
  constraint task_documents_tache foreign key (task_id, organization_id) references tasks (id, organization_id) on delete cascade,
  constraint task_documents_document foreign key (document_id, organization_id) references documents (id, organization_id) on delete cascade
);

create index if not exists task_documents_document_idx on task_documents (document_id);

create table if not exists document_events (
  id bigint generated always as identity primary key,
  organization_id uuid not null references companies(id) on delete cascade,
  document_id uuid,
  folder_id uuid,
  actor_kind text not null check (actor_kind in ('client', 'novanta', 'systeme')),
  actor_user uuid,
  kind text not null check (kind in (
    'initialisation', 'dossier_creation', 'dossier_renommage', 'dossier_suppression',
    'depot', 'confirmation', 'refus', 'abandon', 'renommage', 'deplacement', 'suppression', 'purge',
    'liaison', 'deliaison', 'apercu', 'telechargement'
  )),
  details jsonb not null default '{}'::jsonb check (pg_column_size(details) <= 4096),
  at timestamptz not null default now(),
  constraint document_events_acteur check ((actor_kind = 'systeme') = (actor_user is null))
);

create index if not exists document_events_document_idx on document_events (document_id, id) where document_id is not null;
create index if not exists document_events_organisation_idx on document_events (organization_id, id);

-- Historique des tâches : association et retrait d'un document (contrainte élargie AVANT usage).
alter table task_events drop constraint if exists task_events_kind_check;
alter table task_events add constraint task_events_kind_check check (kind in (
  'creation', 'modification', 'statut', 'archivage', 'desarchivage',
  'rattachement', 'detachement', 'chantier_supprime',
  'checklist_ajout', 'checklist_modification', 'checklist_suppression',
  'commentaire_ajout', 'commentaire_modification', 'commentaire_suppression',
  'dependance_ajout', 'dependance_suppression',
  'document_ajout', 'document_retrait'
));

-- ---------------------------------------------------------------------------------------------
-- Fermeture au navigateur
-- ---------------------------------------------------------------------------------------------

alter table document_libraries enable row level security;
alter table document_folders enable row level security;
alter table documents enable row level security;
alter table task_documents enable row level security;
alter table document_events enable row level security;

revoke all on public.document_libraries, public.document_folders, public.documents, public.task_documents, public.document_events
  from public, anon, authenticated;
grant select, insert, update, delete on public.document_libraries, public.document_folders, public.documents, public.task_documents, public.document_events
  to service_role;

-- ---------------------------------------------------------------------------------------------
-- Historique en ajout seul
-- ---------------------------------------------------------------------------------------------

-- Ni modification, ni suppression directe ; seule la suppression de la société (en cascade)
-- emporte son historique.
create or replace function documents_proteger_historique()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'Historique des documents : modification interdite.' using errcode = '42501';
  end if;
  if exists (select 1 from companies c where c.id = old.organization_id) then
    raise exception 'Historique des documents : suppression interdite.' using errcode = '42501';
  end if;
  return old;
end;
$$;

drop trigger if exists document_events_ajout_seul on document_events;
create trigger document_events_ajout_seul
  before update or delete on document_events
  for each row execute function documents_proteger_historique();

-- ---------------------------------------------------------------------------------------------
-- Fonctions internes
-- ---------------------------------------------------------------------------------------------

-- Erreurs : 22023 = paramètre invalide (400), P0002 = introuvable (404), 55000 = état incompatible
-- (409), 42501 = interdit (403). Mêmes codes que les tâches.
create or replace function documents_preparer(p_acteur_kind text, p_acteur_user uuid)
returns void
language plpgsql
set search_path = public
as $$
begin
  if p_acteur_kind is null or p_acteur_kind not in ('client', 'novanta') or p_acteur_user is null then
    raise exception 'Acteur invalide.' using errcode = '22023';
  end if;
end;
$$;

create or replace function documents_evenement(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_kind text,
  p_document uuid default null, p_dossier uuid default null, p_details jsonb default '{}'::jsonb
)
returns void
language sql
set search_path = public
as $$
  insert into document_events (organization_id, document_id, folder_id, actor_kind, actor_user, kind, details)
  values (p_organisation, p_document, p_dossier, p_acteur_kind, p_acteur_user, p_kind, coalesce(p_details, '{}'::jsonb));
$$;

-- Nom de dossier : rogné, 1 à 120 caractères.
create or replace function documents_nom_dossier(p_nom text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  nom text := btrim(coalesce(p_nom, ''));
begin
  if length(nom) not between 1 and 120 then
    raise exception 'Le nom du dossier doit compter de 1 à 120 caractères.' using errcode = '22023';
  end if;
  return nom;
end;
$$;

-- Dossier de la société, verrouillé.
create or replace function documents_dossier_charger(p_organisation uuid, p_dossier uuid)
returns document_folders
language plpgsql
set search_path = public
as $$
declare
  d document_folders;
begin
  select * into d from document_folders where id = p_dossier and organization_id = p_organisation for update;
  if not found then
    raise exception 'Dossier introuvable.' using errcode = 'P0002';
  end if;
  return d;
end;
$$;

-- Document disponible (confirmé, non supprimé) de la société, verrouillé.
create or replace function documents_charger(p_organisation uuid, p_document uuid)
returns documents
language plpgsql
set search_path = public
as $$
declare
  d documents;
begin
  select * into d from documents
  where id = p_document and organization_id = p_organisation and status = 'available' and deleted_at is null
  for update;
  if not found then
    raise exception 'Document introuvable.' using errcode = 'P0002';
  end if;
  return d;
end;
$$;

-- Type MIME attendu pour une extension acceptée (le serveur l'impose au dépôt).
create or replace function documents_mime(p_extension text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_extension
    when 'pdf' then 'application/pdf'
    when 'xlsx' then 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    when 'docx' then 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    when 'pptx' then 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    when 'csv' then 'text/csv'
    when 'png' then 'image/png'
    when 'jpg' then 'image/jpeg'
  end;
$$;

-- Nom de document : rogné, 1 à 200 caractères, terminé par l'extension du fichier (ajoutée si absente).
create or replace function documents_nom_document(p_nom text, p_extension text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  nom text := btrim(coalesce(p_nom, ''));
  motif text := '\.' || case p_extension when 'jpg' then '(jpg|jpeg)' else p_extension end || '$';
begin
  if nom = '' then
    raise exception 'Le nom du document est vide.' using errcode = '22023';
  end if;
  if lower(nom) !~ motif then
    nom := nom || '.' || p_extension;
  end if;
  if length(nom) > 200 then
    raise exception 'Le nom du document ne doit pas dépasser 200 caractères.' using errcode = '22023';
  end if;
  return nom;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Bibliothèque et dossiers
-- ---------------------------------------------------------------------------------------------

-- Première ouverture : crée les dossiers proposés, une seule fois. Renvoie true si elle les a créés.
create or replace function documents_initialiser(p_organisation uuid)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  noms text[] := array[
    'Stratégie & Business Plan',
    'Budgets & Prévisionnels',
    'Reporting & Pilotage',
    'Comptabilité & Fiscalité',
    'Financements',
    'Juridique & Corporate',
    'Process & Organisation'
  ];
  i integer;
begin
  insert into document_libraries (organization_id) values (p_organisation) on conflict do nothing;
  if not found then
    return false;
  end if;
  for i in 1 .. array_length(noms, 1) loop
    insert into document_folders (organization_id, parent_id, name, position, created_by_kind, created_by_user)
    values (p_organisation, null, noms[i], i - 1, 'systeme', null)
    on conflict do nothing;
  end loop;
  perform documents_evenement(p_organisation, 'systeme', null, 'initialisation');
  return true;
end;
$$;

create or replace function documents_dossier_creer(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_parent uuid, p_nom text
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  nom text;
  rang integer;
  nouveau uuid;
begin
  perform documents_preparer(p_acteur_kind, p_acteur_user);
  nom := documents_nom_dossier(p_nom);
  if p_parent is not null then
    perform documents_dossier_charger(p_organisation, p_parent);
  end if;
  select coalesce(max(position) + 1, 0)::int into rang from document_folders
  where organization_id = p_organisation and parent_id is not distinct from p_parent;
  begin
    insert into document_folders (organization_id, parent_id, name, position, created_by_kind, created_by_user)
    values (p_organisation, p_parent, nom, rang, p_acteur_kind, p_acteur_user)
    returning id into nouveau;
  exception when unique_violation then
    raise exception 'Un dossier porte déjà ce nom à cet emplacement.' using errcode = '55000';
  end;
  perform documents_evenement(p_organisation, p_acteur_kind, p_acteur_user, 'dossier_creation', null, nouveau,
    jsonb_build_object('nom', nom, 'parent', p_parent));
  return nouveau;
end;
$$;

create or replace function documents_dossier_renommer(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_dossier uuid, p_nom text
)
returns void
language plpgsql
set search_path = public
as $$
declare
  d document_folders;
  nom text;
begin
  perform documents_preparer(p_acteur_kind, p_acteur_user);
  nom := documents_nom_dossier(p_nom);
  d := documents_dossier_charger(p_organisation, p_dossier);
  if d.name = nom then
    return;
  end if;
  begin
    update document_folders set name = nom, updated_at = now() where id = d.id;
  exception when unique_violation then
    raise exception 'Un dossier porte déjà ce nom à cet emplacement.' using errcode = '55000';
  end;
  perform documents_evenement(p_organisation, p_acteur_kind, p_acteur_user, 'dossier_renommage', null, d.id,
    jsonb_build_object('avant', d.name, 'apres', nom));
end;
$$;

-- Seul un dossier vide se supprime : ni sous-dossier, ni document (y compris en cours de dépôt).
-- Les documents déjà supprimés qui y étaient rangés (en attente de purge) passent hors dossier.
create or replace function documents_dossier_supprimer(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_dossier uuid
)
returns void
language plpgsql
set search_path = public
as $$
declare
  d document_folders;
begin
  perform documents_preparer(p_acteur_kind, p_acteur_user);
  d := documents_dossier_charger(p_organisation, p_dossier);
  if exists (select 1 from document_folders f where f.parent_id = d.id) then
    raise exception 'Ce dossier contient des sous-dossiers : videz-le avant de le supprimer.' using errcode = '55000';
  end if;
  if exists (select 1 from documents x where x.folder_id = d.id and x.deleted_at is null) then
    raise exception 'Ce dossier contient des documents : videz-le avant de le supprimer.' using errcode = '55000';
  end if;
  update documents set folder_id = null where folder_id = d.id and organization_id = p_organisation;
  delete from document_folders where id = d.id;
  perform documents_evenement(p_organisation, p_acteur_kind, p_acteur_user, 'dossier_suppression', null, d.id,
    jsonb_build_object('nom', d.name, 'parent', d.parent_id));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Dépôt : ouverture, confirmation, refus
-- ---------------------------------------------------------------------------------------------

-- Ouvre un dépôt : ligne « pending », chemin généré ici. Renvoie { id, chemin, mime }.
create or replace function documents_depot_ouvrir(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid,
  p_dossier uuid, p_nom text, p_extension text, p_taille bigint
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  nouveau uuid := gen_random_uuid();
  chemin text := p_organisation::text || '/' || nouveau::text;
  mime text := documents_mime(p_extension);
  nom text;
begin
  perform documents_preparer(p_acteur_kind, p_acteur_user);
  if mime is null then
    raise exception 'Format non accepté.' using errcode = '22023';
  end if;
  if p_taille is null or p_taille < 1 or p_taille > 26214400 then
    raise exception 'Un document doit peser entre 1 octet et 25 Mo.' using errcode = '22023';
  end if;
  nom := documents_nom_document(p_nom, p_extension);
  if p_dossier is not null then
    perform documents_dossier_charger(p_organisation, p_dossier);
  end if;
  insert into documents (id, organization_id, folder_id, name, extension, mime_type, size_bytes, storage_path,
                         status, uploaded_by_kind, uploaded_by_user)
  values (nouveau, p_organisation, p_dossier, nom, p_extension, mime, p_taille, chemin,
          'pending', p_acteur_kind, p_acteur_user);
  perform documents_evenement(p_organisation, p_acteur_kind, p_acteur_user, 'depot', nouveau, p_dossier,
    jsonb_build_object('nom', nom, 'taille', p_taille));
  return jsonb_build_object('id', nouveau, 'chemin', chemin, 'mime', mime);
end;
$$;

-- Confirme un dépôt après contrôle du fichier réel par le serveur (taille relue, empreinte).
create or replace function documents_depot_confirmer(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid,
  p_document uuid, p_taille bigint, p_sha256 text
)
returns void
language plpgsql
set search_path = public
as $$
declare
  d documents;
begin
  perform documents_preparer(p_acteur_kind, p_acteur_user);
  select * into d from documents
  where id = p_document and organization_id = p_organisation and status = 'pending' and deleted_at is null
  for update;
  if not found then
    raise exception 'Dépôt introuvable.' using errcode = 'P0002';
  end if;
  if p_taille is null or p_taille < 1 or p_taille > 26214400 then
    raise exception 'Un document doit peser entre 1 octet et 25 Mo.' using errcode = '22023';
  end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Empreinte invalide.' using errcode = '22023';
  end if;
  update documents
  set status = 'available', size_bytes = p_taille, sha256 = p_sha256, available_at = now(), updated_at = now()
  where id = d.id;
  perform documents_evenement(p_organisation, p_acteur_kind, p_acteur_user, 'confirmation', d.id, d.folder_id,
    jsonb_build_object('taille', p_taille));
end;
$$;

-- Refuse un dépôt (fichier invalide) : la ligne disparaît, l'historique garde le motif. Renvoie le
-- chemin, pour que le serveur supprime l'objet.
create or replace function documents_depot_refuser(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_document uuid, p_motif text
)
returns text
language plpgsql
set search_path = public
as $$
declare
  d documents;
begin
  perform documents_preparer(p_acteur_kind, p_acteur_user);
  select * into d from documents
  where id = p_document and organization_id = p_organisation and status = 'pending'
  for update;
  if not found then
    raise exception 'Dépôt introuvable.' using errcode = 'P0002';
  end if;
  delete from documents where id = d.id;
  perform documents_evenement(p_organisation, p_acteur_kind, p_acteur_user, 'refus', d.id, d.folder_id,
    jsonb_build_object('nom', d.name, 'motif', left(coalesce(p_motif, ''), 300)));
  return d.storage_path;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Documents : renommage, déplacement, suppression, consultation
-- ---------------------------------------------------------------------------------------------

create or replace function documents_renommer(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_document uuid, p_nom text
)
returns void
language plpgsql
set search_path = public
as $$
declare
  d documents;
  nom text;
begin
  perform documents_preparer(p_acteur_kind, p_acteur_user);
  d := documents_charger(p_organisation, p_document);
  nom := documents_nom_document(p_nom, d.extension);
  if nom = d.name then
    return;
  end if;
  update documents set name = nom, updated_at = now() where id = d.id;
  perform documents_evenement(p_organisation, p_acteur_kind, p_acteur_user, 'renommage', d.id, d.folder_id,
    jsonb_build_object('avant', d.name, 'apres', nom));
end;
$$;

-- p_dossier null : racine de la bibliothèque.
create or replace function documents_deplacer(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_document uuid, p_dossier uuid
)
returns void
language plpgsql
set search_path = public
as $$
declare
  d documents;
begin
  perform documents_preparer(p_acteur_kind, p_acteur_user);
  d := documents_charger(p_organisation, p_document);
  if p_dossier is not null then
    perform documents_dossier_charger(p_organisation, p_dossier);
  end if;
  if d.folder_id is not distinct from p_dossier then
    return;
  end if;
  update documents set folder_id = p_dossier, updated_at = now() where id = d.id;
  perform documents_evenement(p_organisation, p_acteur_kind, p_acteur_user, 'deplacement', d.id, p_dossier,
    jsonb_build_object('de', d.folder_id, 'vers', p_dossier));
end;
$$;

-- Suppression logique : le document disparaît tout de suite (liste, recherche, tâches, aperçu,
-- téléchargement) ; son fichier est purgé 30 jours après. Le client ne supprime que ce qu'il a
-- déposé ; Novanta, tout. Renvoie le nombre de tâches auxquelles il était associé.
create or replace function documents_supprimer(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_document uuid
)
returns integer
language plpgsql
set search_path = public
as $$
declare
  d documents;
  liees integer;
begin
  perform documents_preparer(p_acteur_kind, p_acteur_user);
  d := documents_charger(p_organisation, p_document);
  if p_acteur_kind = 'client' and d.uploaded_by_kind <> 'client' then
    raise exception 'Ce document a été déposé par Novanta : seul Novanta peut le supprimer.' using errcode = '42501';
  end if;
  select count(*)::int into liees from task_documents where document_id = d.id;
  update documents
  set deleted_at = now(), deleted_by_kind = p_acteur_kind, deleted_by_user = p_acteur_user,
      purge_after = now() + interval '30 days', updated_at = now()
  where id = d.id;
  perform documents_evenement(p_organisation, p_acteur_kind, p_acteur_user, 'suppression', d.id, d.folder_id,
    jsonb_build_object('nom', d.name, 'taches', liees));
  return liees;
end;
$$;

-- Aperçu ou téléchargement : vérifie que le document est consultable et le journalise. Renvoie ce
-- dont le serveur a besoin pour émettre l'URL signée.
create or replace function documents_consulter(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_document uuid, p_mode text
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  d documents;
begin
  perform documents_preparer(p_acteur_kind, p_acteur_user);
  if p_mode is null or p_mode not in ('apercu', 'telechargement') then
    raise exception 'Mode de consultation invalide.' using errcode = '22023';
  end if;
  select * into d from documents
  where id = p_document and organization_id = p_organisation and status = 'available' and deleted_at is null;
  if not found then
    raise exception 'Document introuvable.' using errcode = 'P0002';
  end if;
  if p_mode = 'apercu' and d.extension not in ('pdf', 'png', 'jpg') then
    raise exception 'Aperçu indisponible pour ce format : téléchargez le document.' using errcode = '55000';
  end if;
  perform documents_evenement(p_organisation, p_acteur_kind, p_acteur_user, p_mode, d.id, d.folder_id);
  return jsonb_build_object('chemin', d.storage_path, 'nom', d.name, 'mime', d.mime_type, 'extension', d.extension);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Liens tâche ↔ document
-- ---------------------------------------------------------------------------------------------

create or replace function documents_lier(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_tache uuid, p_document uuid
)
returns void
language plpgsql
set search_path = public
as $$
declare
  t tasks;
  d documents;
begin
  perform documents_preparer(p_acteur_kind, p_acteur_user);
  t := taches_charger(p_organisation, p_tache);
  d := documents_charger(p_organisation, p_document);
  insert into task_documents (task_id, document_id, organization_id, linked_by_kind, linked_by_user)
  values (t.id, d.id, p_organisation, p_acteur_kind, p_acteur_user)
  on conflict do nothing;
  if not found then
    return;
  end if;
  perform taches_evenement(t.id, p_organisation, p_acteur_kind, p_acteur_user, 'document_ajout',
    jsonb_build_object('document', d.id, 'nom', d.name));
  perform documents_evenement(p_organisation, p_acteur_kind, p_acteur_user, 'liaison', d.id, d.folder_id,
    jsonb_build_object('tache', t.id, 'titre', t.title));
end;
$$;

-- Retire l'association ; le document reste dans la bibliothèque.
create or replace function documents_delier(
  p_organisation uuid, p_acteur_kind text, p_acteur_user uuid, p_tache uuid, p_document uuid
)
returns void
language plpgsql
set search_path = public
as $$
declare
  t tasks;
  nom text;
begin
  perform documents_preparer(p_acteur_kind, p_acteur_user);
  t := taches_charger(p_organisation, p_tache);
  delete from task_documents
  where task_id = t.id and document_id = p_document and organization_id = p_organisation;
  if not found then
    raise exception 'Ce document n''est pas associé à cette tâche.' using errcode = 'P0002';
  end if;
  select name into nom from documents where id = p_document and organization_id = p_organisation;
  perform taches_evenement(t.id, p_organisation, p_acteur_kind, p_acteur_user, 'document_retrait',
    jsonb_build_object('document', p_document, 'nom', nom));
  perform documents_evenement(p_organisation, p_acteur_kind, p_acteur_user, 'deliaison', p_document, null,
    jsonb_build_object('tache', t.id, 'titre', t.title));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Purge (cron quotidien, Production seulement) et dépôts abandonnés
-- ---------------------------------------------------------------------------------------------

-- Documents supprimés depuis plus de 30 jours dont le fichier n'est pas encore purgé.
create or replace function documents_a_purger(p_limite integer default 200)
returns table (id uuid, organization_id uuid, storage_path text)
language sql
stable
set search_path = public
as $$
  select d.id, d.organization_id, d.storage_path from documents d
  where d.deleted_at is not null and d.purged_at is null and d.purge_after <= now()
  order by d.purge_after
  limit greatest(1, least(coalesce(p_limite, 200), 1000));
$$;

-- Marque purgés les seuls documents dont le fichier a réellement été supprimé (relançable).
create or replace function documents_purge_confirmer(p_ids uuid[])
returns integer
language plpgsql
set search_path = public
as $$
declare
  d record;
  n integer := 0;
begin
  for d in
    update documents x set purged_at = now()
    where x.id = any(coalesce(p_ids, '{}')) and x.deleted_at is not null and x.purged_at is null and x.purge_after <= now()
    returning x.id, x.organization_id, x.folder_id
  loop
    perform documents_evenement(d.organization_id, 'systeme', null, 'purge', d.id, d.folder_id);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Dépôts ouverts depuis plus de 24 h et jamais confirmés (envoi interrompu).
create or replace function documents_depots_abandonnes(p_limite integer default 200)
returns table (id uuid, organization_id uuid, storage_path text)
language sql
stable
set search_path = public
as $$
  select d.id, d.organization_id, d.storage_path from documents d
  where d.status = 'pending' and d.created_at < now() - interval '24 hours'
  order by d.created_at
  limit greatest(1, least(coalesce(p_limite, 200), 1000));
$$;

create or replace function documents_depots_abandonnes_retirer(p_ids uuid[])
returns integer
language plpgsql
set search_path = public
as $$
declare
  d record;
  n integer := 0;
begin
  for d in
    delete from documents x
    where x.id = any(coalesce(p_ids, '{}')) and x.status = 'pending' and x.created_at < now() - interval '24 hours'
    returning x.id, x.organization_id, x.folder_id, x.name
  loop
    perform documents_evenement(d.organization_id, 'systeme', null, 'abandon', d.id, d.folder_id, jsonb_build_object('nom', d.name));
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Droits d'exécution : service_role seulement
-- ---------------------------------------------------------------------------------------------

do $$
declare
  f text;
begin
  foreach f in array array[
    'documents_proteger_historique()',
    'documents_preparer(text, uuid)',
    'documents_evenement(uuid, text, uuid, text, uuid, uuid, jsonb)',
    'documents_nom_dossier(text)',
    'documents_dossier_charger(uuid, uuid)',
    'documents_charger(uuid, uuid)',
    'documents_mime(text)',
    'documents_nom_document(text, text)',
    'documents_initialiser(uuid)',
    'documents_dossier_creer(uuid, text, uuid, uuid, text)',
    'documents_dossier_renommer(uuid, text, uuid, uuid, text)',
    'documents_dossier_supprimer(uuid, text, uuid, uuid)',
    'documents_depot_ouvrir(uuid, text, uuid, uuid, text, text, bigint)',
    'documents_depot_confirmer(uuid, text, uuid, uuid, bigint, text)',
    'documents_depot_refuser(uuid, text, uuid, uuid, text)',
    'documents_renommer(uuid, text, uuid, uuid, text)',
    'documents_deplacer(uuid, text, uuid, uuid, uuid)',
    'documents_supprimer(uuid, text, uuid, uuid)',
    'documents_consulter(uuid, text, uuid, uuid, text)',
    'documents_lier(uuid, text, uuid, uuid, uuid)',
    'documents_delier(uuid, text, uuid, uuid, uuid)',
    'documents_a_purger(integer)',
    'documents_purge_confirmer(uuid[])',
    'documents_depots_abandonnes(integer)',
    'documents_depots_abandonnes_retirer(uuid[])'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Retour arrière (à exécuter seulement si nécessaire ; supprime documents, dossiers et liens) :
-- ---------------------------------------------------------------------------------------------
-- drop function if exists documents_depots_abandonnes_retirer(uuid[]), documents_depots_abandonnes(integer),
--   documents_purge_confirmer(uuid[]), documents_a_purger(integer),
--   documents_delier(uuid, text, uuid, uuid, uuid), documents_lier(uuid, text, uuid, uuid, uuid),
--   documents_consulter(uuid, text, uuid, uuid, text), documents_supprimer(uuid, text, uuid, uuid),
--   documents_deplacer(uuid, text, uuid, uuid, uuid), documents_renommer(uuid, text, uuid, uuid, text),
--   documents_depot_refuser(uuid, text, uuid, uuid, text), documents_depot_confirmer(uuid, text, uuid, uuid, bigint, text),
--   documents_depot_ouvrir(uuid, text, uuid, uuid, text, text, bigint),
--   documents_dossier_supprimer(uuid, text, uuid, uuid), documents_dossier_renommer(uuid, text, uuid, uuid, text),
--   documents_dossier_creer(uuid, text, uuid, uuid, text), documents_initialiser(uuid),
--   documents_nom_document(text, text), documents_mime(text), documents_charger(uuid, uuid),
--   documents_dossier_charger(uuid, uuid), documents_nom_dossier(text),
--   documents_evenement(uuid, text, uuid, text, uuid, uuid, jsonb), documents_preparer(text, uuid);
-- drop table if exists task_documents, document_events, documents, document_folders, document_libraries;
-- drop function if exists documents_proteger_historique();
-- (les fichiers de l'espace « documents » sont à vider depuis Supabase Storage avant de supprimer l'espace)
-- (la contrainte task_events_kind_check élargie peut rester : elle accepte les anciens types)
-- ---------------------------------------------------------------------------------------------
