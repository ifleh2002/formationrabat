-- Ateliers : questions posées par le formateur, réponses collectives (rapporteur du groupe) ou individuelles,
-- rapport de fin d'atelier rédigé par Claude. À coller dans Supabase > SQL Editor, puis « Run ». Relançable sans risque.
create table if not exists ateliers (
  id uuid primary key default gen_random_uuid(),
  jour int not null check (jour between 1 and 4),
  titre text not null check (length(trim(titre)) between 1 and 200),
  consigne text not null default '' check (length(consigne) <= 10000),
  questions jsonb not null default '[]'::jsonb check (jsonb_typeof(questions) = 'array'),
  mode text not null default 'groupe' check (mode in ('groupe', 'individuel')),
  ouvert boolean not null default false,
  ordre int not null default 0,
  created_at timestamptz not null default now()
);
-- Rapporteur : un participant par groupe et par jour, désigné par le formateur.
create table if not exists rapporteurs (
  groupe_id uuid not null references groupes(id) on delete cascade,
  jour int not null check (jour between 1 and 4),
  participant_id uuid not null references participants(id) on delete cascade,
  primary key (groupe_id, jour)
);
-- Réponses : une ligne par groupe (mode groupe, groupe_id renseigné) ou par participant (mode individuel, groupe_id vide).
create table if not exists atelier_reponses (
  id uuid primary key default gen_random_uuid(),
  atelier_id uuid not null references ateliers(id) on delete cascade,
  groupe_id uuid references groupes(id) on delete cascade,
  participant_id uuid references participants(id) on delete set null,   -- auteur (le rapporteur en mode groupe)
  reponses jsonb not null default '[]'::jsonb check (jsonb_typeof(reponses) = 'array'),
  updated_at timestamptz not null default now()
);
create unique index if not exists atelier_rep_groupe on atelier_reponses (atelier_id, groupe_id) where groupe_id is not null;
create unique index if not exists atelier_rep_indiv on atelier_reponses (atelier_id, participant_id) where groupe_id is null;
create table if not exists atelier_rapports (
  atelier_id uuid primary key references ateliers(id) on delete cascade,
  contenu text not null,
  modele text,
  created_at timestamptz not null default now()
);

alter table ateliers enable row level security;
alter table rapporteurs enable row level security;
alter table atelier_reponses enable row level security;
alter table atelier_rapports enable row level security;
drop policy if exists admin_all on ateliers;
create policy admin_all on ateliers for all to authenticated using (is_admin()) with check (is_admin());
drop policy if exists admin_all on rapporteurs;
create policy admin_all on rapporteurs for all to authenticated using (is_admin()) with check (is_admin());
drop policy if exists admin_all on atelier_reponses;
create policy admin_all on atelier_reponses for all to authenticated using (is_admin()) with check (is_admin());
drop policy if exists admin_all on atelier_rapports;
create policy admin_all on atelier_rapports for all to authenticated using (is_admin()) with check (is_admin());
grant select, insert, update, delete on ateliers, rapporteurs, atelier_reponses, atelier_rapports to authenticated;

-- Participant : les ateliers ouverts, avec son groupe, le rapporteur du jour et les réponses déjà saisies.
create or replace function mes_ateliers(p_code text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r participants;
begin
  r := _participant(p_code);
  if r.id is null then raise exception 'Code participant inconnu.'; end if;
  return coalesce((select jsonb_agg(x order by (x->>'jour')::int, (x->>'ordre')::int, x->>'created_at') from (
    select jsonb_build_object(
      'id', a.id, 'jour', a.jour, 'titre', a.titre, 'consigne', a.consigne, 'questions', a.questions, 'mode', a.mode,
      'ordre', a.ordre, 'created_at', a.created_at,
      'groupe', g.nom,
      'membres', case when a.mode = 'groupe' and g.id is not null then (select jsonb_agg(initcap(m.prenom) || ' ' || m.nom order by m.nom)
                   from participants m where m.groupe_id = g.id) end,
      'rapporteur', case when a.mode = 'groupe' then (select initcap(p.prenom) || ' ' || p.nom from rapporteurs ra join participants p on p.id = ra.participant_id
                   where ra.groupe_id = r.groupe_id and ra.jour = a.jour) end,
      'peut_repondre', case when a.mode = 'individuel' then true
                   else exists (select 1 from rapporteurs ra where ra.groupe_id = r.groupe_id and ra.jour = a.jour and ra.participant_id = r.id) end,
      'reponses', rep.reponses,
      'maj', rep.updated_at,
      'auteur', (select initcap(p.prenom) || ' ' || p.nom from participants p where p.id = rep.participant_id)
    ) x
    from ateliers a
    left join groupes g on g.id = r.groupe_id
    left join lateral (select * from atelier_reponses ar where ar.atelier_id = a.id and
        case when a.mode = 'groupe' then ar.groupe_id = r.groupe_id else ar.groupe_id is null and ar.participant_id = r.id end limit 1) rep on true
    where a.ouvert) t), '[]'::jsonb);
end $$;

-- Participant : enregistre (ou met à jour) ses réponses ; en mode groupe, seul le rapporteur du jour peut écrire.
create or replace function repondre_atelier(p_code text, p_atelier uuid, p_reponses jsonb) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare r participants; a ateliers; n int; t timestamptz := now();
begin
  r := _participant(p_code);
  if r.id is null then raise exception 'Code participant inconnu.'; end if;
  select * into a from ateliers where id = p_atelier;
  if a.id is null then raise exception 'Atelier introuvable.'; end if;
  if not a.ouvert then raise exception 'Cet atelier est fermé : les réponses ne peuvent plus être modifiées.'; end if;
  if jsonb_typeof(p_reponses) <> 'array' then raise exception 'Réponses invalides.'; end if;
  n := jsonb_array_length(a.questions);
  if jsonb_array_length(p_reponses) > n then raise exception 'Trop de réponses.'; end if;
  if exists (select 1 from jsonb_array_elements(p_reponses) e where jsonb_typeof(e) <> 'string' or length(e #>> '{}') > 8000) then
    raise exception 'Chaque réponse doit être un texte de 8 000 caractères au plus.'; end if;
  if a.mode = 'groupe' then
    if r.groupe_id is null then raise exception 'Vous n''êtes dans aucun groupe : voyez le formateur.'; end if;
    if not exists (select 1 from rapporteurs where groupe_id = r.groupe_id and jour = a.jour and participant_id = r.id) then
      raise exception 'Seul le rapporteur de votre groupe pour ce jour peut saisir les réponses.'; end if;
    insert into atelier_reponses (atelier_id, groupe_id, participant_id, reponses, updated_at) values (a.id, r.groupe_id, r.id, p_reponses, t)
      on conflict (atelier_id, groupe_id) where groupe_id is not null do update set reponses = excluded.reponses, participant_id = excluded.participant_id, updated_at = t;
  else
    insert into atelier_reponses (atelier_id, groupe_id, participant_id, reponses, updated_at) values (a.id, null, r.id, p_reponses, t)
      on conflict (atelier_id, participant_id) where groupe_id is null do update set reponses = excluded.reponses, updated_at = t;
  end if;
  return t;
end $$;
grant execute on function mes_ateliers(text), repondre_atelier(text, uuid, jsonb) to anon, authenticated;
