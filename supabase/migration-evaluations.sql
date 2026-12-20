-- Évaluation de chaque journée (journée et formateur) par les participants, proposée juste après le quiz du jour.
-- À coller dans Supabase > SQL Editor, puis « Run ». Relançable sans risque.
create table if not exists evaluations_jour (
  id uuid primary key default gen_random_uuid(),
  participant_id uuid not null references participants(id) on delete cascade,
  jour int not null check (jour between 1 and 4),
  notes jsonb not null default '{}'::jsonb check (jsonb_typeof(notes) = 'object'),   -- { critère : note de 1 à 5 }
  points_forts text check (length(points_forts) <= 3000),
  a_ameliorer text check (length(a_ameliorer) <= 3000),
  created_at timestamptz not null default now(),
  unique (participant_id, jour)
);
alter table evaluations_jour enable row level security;
drop policy if exists admin_all on evaluations_jour;
create policy admin_all on evaluations_jour for all to authenticated using (is_admin()) with check (is_admin());
grant select, insert, update, delete on evaluations_jour to authenticated;

-- Participant : les jours qu'il a déjà évalués
create or replace function mes_evaluations(p_code text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r participants;
begin
  r := _participant(p_code);
  if r.id is null then raise exception 'Code participant inconnu.'; end if;
  return coalesce((select jsonb_agg(jour order by jour) from evaluations_jour where participant_id = r.id), '[]'::jsonb);
end $$;

-- Participant : enregistre son évaluation d'une journée (une seule fois par jour)
create or replace function evaluer_jour(p_code text, p_jour int, p_notes jsonb, p_forts text, p_ameliorer text) returns void
language plpgsql security definer set search_path = public as $$
declare r participants;
begin
  r := _participant(p_code);
  if r.id is null then raise exception 'Code participant inconnu.'; end if;
  if p_jour not between 1 and 4 then raise exception 'Jour inconnu.'; end if;
  if jsonb_typeof(p_notes) <> 'object' or exists (select 1 from jsonb_each(p_notes) e
      where jsonb_typeof(e.value) <> 'number' or (e.value)::int not between 1 and 5 or length(e.key) > 40) then
    raise exception 'Notes invalides (de 1 à 5).'; end if;
  if (select count(*) from jsonb_object_keys(p_notes)) = 0 then raise exception 'Donnez au moins une note.'; end if;
  if exists (select 1 from evaluations_jour where participant_id = r.id and jour = p_jour) then
    raise exception 'Vous avez déjà évalué cette journée. Merci !'; end if;
  insert into evaluations_jour (participant_id, jour, notes, points_forts, a_ameliorer)
    values (r.id, p_jour, p_notes, nullif(left(trim(coalesce(p_forts, '')), 3000), ''), nullif(left(trim(coalesce(p_ameliorer, '')), 3000), ''));
end $$;
grant execute on function mes_evaluations(text), evaluer_jour(text, int, jsonb, text, text) to anon, authenticated;
