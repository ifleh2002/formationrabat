-- Documents : formateur (privés) / participants (cochés par le formateur)
-- À coller dans Supabase > SQL Editor, puis « Run ».

-- 1. Case « visible par les participants » (les documents déjà publiés restent visibles)
alter table ressources add column if not exists visible boolean not null default false;
update ressources set visible = true where created_at < now();

-- 2. Les participants ne voient que les documents cochés
create or replace function list_ressources() returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'titre', titre, 'description', description, 'jour', jour, 'type', type,
    'url', case when type = 'lien' then url end, 'storage_path', storage_path) order by jour nulls first, created_at), '[]'::jsonb)
  from ressources where visible;
$$;

-- 3. Fichiers : le dossier de stockage devient privé ; un fichier non coché ne peut plus être ouvert par un participant
create or replace function ressource_visible(p_path text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from ressources where storage_path = p_path and visible);
$$;
grant execute on function ressource_visible(text) to anon, authenticated;

update storage.buckets set public = false where id = 'ressources';
drop policy if exists ressources_lecture_participants on storage.objects;
create policy ressources_lecture_participants on storage.objects for select to anon, authenticated
  using (bucket_id = 'ressources' and public.ressource_visible(name));
