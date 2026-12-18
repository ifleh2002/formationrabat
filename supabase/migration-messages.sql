-- Messagerie formateur → participants. À coller dans Supabase > SQL Editor, puis « Run ».
create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  sujet text not null check (length(trim(sujet)) between 1 and 200),
  corps text not null default '' check (length(corps) <= 20000),
  fichier_path text, fichier_nom text,
  sur_site boolean not null default true,
  par_email boolean not null default false,
  cible text,                                  -- libellé : « Tous », « Groupe 2 », « 3 inscrits »
  created_at timestamptz not null default now()
);
create table if not exists message_dest (
  message_id uuid not null references messages(id) on delete cascade,
  participant_id uuid not null references participants(id) on delete cascade,
  lu_at timestamptz,
  email_statut text,                           -- null, 'envoye', 'echec', 'sans_email'
  primary key (message_id, participant_id)
);
alter table messages enable row level security;
alter table message_dest enable row level security;
drop policy if exists admin_all on messages;
create policy admin_all on messages for all to authenticated using (is_admin()) with check (is_admin());
drop policy if exists admin_all on message_dest;
create policy admin_all on message_dest for all to authenticated using (is_admin()) with check (is_admin());
grant select, insert, update, delete on messages, message_dest to authenticated;

-- Participant : ses messages publiés sur le site
create or replace function mes_messages(p_code text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r participants;
begin
  r := _participant(p_code);
  if r.id is null then raise exception 'Code participant inconnu.'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'sujet', m.sujet, 'corps', m.corps, 'fichier_path', m.fichier_path,
      'fichier_nom', m.fichier_nom, 'date', m.created_at, 'lu', d.lu_at is not null) order by m.created_at desc)
    from message_dest d join messages m on m.id = d.message_id where d.participant_id = r.id and m.sur_site), '[]'::jsonb);
end $$;

create or replace function message_lu(p_code text, p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare r participants;
begin
  r := _participant(p_code);
  if r.id is null then raise exception 'Code participant inconnu.'; end if;
  update message_dest set lu_at = coalesce(lu_at, now()) where message_id = p_id and participant_id = r.id;
end $$;
grant execute on function mes_messages(text), message_lu(text, uuid) to anon, authenticated;

-- Pièces jointes : dossier privé « messages » ; lecture possible seulement pour un fichier d'un message publié
-- (chemin aléatoire, non devinable), écriture réservée au formateur.
insert into storage.buckets (id, name, public) values ('messages', 'messages', false) on conflict (id) do nothing;
create or replace function message_fichier(p_path text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from messages where fichier_path = p_path and sur_site);
$$;
grant execute on function message_fichier(text) to anon, authenticated;
drop policy if exists messages_lecture on storage.objects;
create policy messages_lecture on storage.objects for select to anon, authenticated
  using (bucket_id = 'messages' and public.message_fichier(name));
drop policy if exists messages_admin on storage.objects;
create policy messages_admin on storage.objects for all to authenticated
  using (bucket_id = 'messages' and public.is_admin()) with check (bucket_id = 'messages' and public.is_admin());
