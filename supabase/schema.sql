-- Formation PHI & IA : schéma Supabase compatible avec assets/app.js (objet Remote).
-- Les corrigés restent côté serveur : les participants (clé anon) ne passent que par les fonctions RPC.

create extension if not exists pgcrypto;

create table if not exists participants (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  nom text not null, prenom text not null, profession text not null,
  structure text, region text, email text, telephone text,
  consentement boolean not null default false,
  photo text check (photo is null or (photo ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+=*$' and length(photo) <= 300000)),
  created_at timestamptz not null default now()
);
create table if not exists quizzes (
  id text primary key, jour int not null, titre text not null, ordre int not null default 1, ouvert boolean not null default false
);
create table if not exists questions (
  id text primary key, bloc text not null check (bloc in ('test','quiz')),
  quiz_id text references quizzes(id) on delete cascade, axe text, type text not null check (type in ('single','multi','text')),
  label text not null, options jsonb, answer jsonb not null, explication text, points int not null default 1, ordre int not null default 1
);
create table if not exists diagnostics (
  id uuid primary key default gen_random_uuid(),
  participant_id uuid not null references participants(id) on delete cascade,
  phase text not null check (phase in ('pre','post')),
  profil jsonb, autoeval jsonb, reponses jsonb, details jsonb,
  score_ia int, score_agentique int, note20 numeric, niveau text,
  autoeval_ia numeric, autoeval_agentique numeric,
  created_at timestamptz not null default now(),
  unique (participant_id, phase)
);
create table if not exists quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  participant_id uuid not null references participants(id) on delete cascade,
  quiz_id text not null references quizzes(id) on delete cascade,
  reponses jsonb, details jsonb, correct int, total int, note20 numeric,
  created_at timestamptz not null default now(),
  unique (participant_id, quiz_id)
);
create table if not exists settings (key text primary key, value jsonb);
create table if not exists ressources (
  id uuid primary key default gen_random_uuid(),
  titre text not null, description text, jour int, type text not null default 'fichier',
  url text not null, storage_path text, created_at timestamptz not null default now()
);
create table if not exists admins (email text primary key);

-- ---------------------------------------------------------------- droits
alter table participants enable row level security;
alter table quizzes enable row level security;
alter table questions enable row level security;
alter table diagnostics enable row level security;
alter table quiz_attempts enable row level security;
alter table settings enable row level security;
alter table ressources enable row level security;
alter table admins enable row level security;

create or replace function is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from admins where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')));
$$;

do $$ declare t text; begin
  foreach t in array array['participants','quizzes','questions','diagnostics','quiz_attempts','settings','ressources'] loop
    execute format('drop policy if exists admin_all on %I', t);
    execute format('create policy admin_all on %I for all to authenticated using (is_admin()) with check (is_admin())', t);
  end loop;
end $$;
drop policy if exists admins_self on admins;
create policy admins_self on admins for select to authenticated using (is_admin());

-- ---------------------------------------------------------------- outils internes
create or replace function _norm(t text) returns text language sql immutable as $$
  select trim(regexp_replace(lower(translate(coalesce(t,''),
    'ÀÁÂÃÄÅàáâãäåÇçÈÉÊËèéêëÌÍÎÏìíîïÑñÒÓÔÕÖòóôõöÙÚÛÜùúûüÝýÿ',
    'AAAAAAaaaaaaCcEEEEeeeeIIIIiiiiNnOOOOOoooooUUUUuuuuYyy')), '[^a-z0-9]+', ' ', 'g'));
$$;

create or replace function _correct(q questions, rep jsonb) returns boolean language plpgsql immutable as $$
begin
  if rep is null or rep = 'null'::jsonb then return false; end if;
  if q.type = 'single' then
    return jsonb_typeof(rep) = 'number' and rep::text::int = q.answer::text::int;
  elsif q.type = 'multi' then
    if jsonb_typeof(rep) <> 'array' then return false; end if;
    return (select coalesce(array_agg(distinct v::int order by v::int), '{}') from jsonb_array_elements_text(rep) v)
         = (select coalesce(array_agg(distinct v::int order by v::int), '{}') from jsonb_array_elements_text(q.answer) v);
  else
    return exists (select 1 from jsonb_array_elements_text(q.answer) a where _norm(a) = _norm(rep #>> '{}'));
  end if;
end $$;

create or replace function _setting(k text) returns jsonb language sql stable security definer set search_path = public as $$
  select value from settings where key = k;
$$;
create or replace function _participant(p_code text) returns participants language sql stable security definer set search_path = public as $$
  select * from participants where code = upper(trim(p_code));
$$;
create or replace function _pub(q questions) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', q.id, 'axe', q.axe, 'type', q.type, 'label', q.label, 'options', q.options);
$$;

-- ---------------------------------------------------------------- RPC publiques (anon)
create or replace function public_config() returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select jsonb_object_agg(key, value) from settings where key in ('inscriptions_ouvertes','diag_pre_ouvert','diag_post_ouvert','afficher_corrige','visio_salle')), '{}'::jsonb)
    || jsonb_build_object('quizzes', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'jour', jour, 'titre', titre, 'ouvert', ouvert) order by jour, ordre) from quizzes), '[]'::jsonb));
$$;

create or replace function register(p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare c text; alpha text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; i int; r participants; ph text;
begin
  if coalesce(_setting('inscriptions_ouvertes'), 'true'::jsonb) <> 'true'::jsonb then raise exception 'Les inscriptions sont fermées.'; end if;
  if coalesce(trim(p->>'nom'),'') = '' or coalesce(trim(p->>'prenom'),'') = '' or coalesce(trim(p->>'profession'),'') = '' then
    raise exception 'Nom, prénom et profession sont obligatoires.'; end if;
  if coalesce(trim(p->>'email'),'') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' then
    raise exception 'Indiquez une adresse e-mail valide : elle sert à vous renvoyer votre code en cas d''oubli.'; end if;
  if coalesce((p->>'consentement')::boolean, false) is not true then
    raise exception 'Merci d''accepter l''utilisation de vos réponses pour le suivi de la formation.'; end if;
  if (select count(*) from participants) >= 200 then raise exception 'Nombre maximal d''inscriptions atteint.'; end if;
  ph := nullif(p->>'photo', '');
  if ph is not null and (ph !~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+=*$' or length(ph) > 300000) then
    raise exception 'Photo non valide (image JPEG de 300 Ko au plus).'; end if;
  loop
    c := ''; for i in 1..6 loop c := c || substr(alpha, 1 + floor(random() * length(alpha))::int, 1); end loop;
    exit when not exists (select 1 from participants where code = c);
  end loop;
  insert into participants (code, nom, prenom, profession, structure, region, email, telephone, consentement, photo)
  values (c, upper(left(trim(p->>'nom'),80)), left(trim(p->>'prenom'),80), left(trim(p->>'profession'),120),
          nullif(left(p->>'structure',120),''), nullif(left(p->>'region',120),''), nullif(left(trim(p->>'email'),160),''),
          nullif(left(trim(p->>'telephone'),40),''), true, ph)
  returning * into r;
  return jsonb_build_object('code', r.code, 'prenom', r.prenom, 'nom', r.nom);
end $$;

create or replace function whoami(p_code text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r participants;
begin
  r := _participant(p_code);
  if r.id is null then return null; end if;
  return jsonb_build_object('code', r.code, 'prenom', r.prenom, 'nom', r.nom, 'profession', r.profession, 'photo', r.photo,
    'groupe', (select nom from groupes where id = r.groupe_id),
    'diagnostics', coalesce((select jsonb_object_agg(phase, jsonb_build_object('note20', note20, 'niveau', niveau)) from diagnostics where participant_id = r.id), '{}'::jsonb),
    'quiz', coalesce((select jsonb_object_agg(quiz_id, jsonb_build_object('note20', note20, 'correct', correct, 'total', total)) from quiz_attempts where participant_id = r.id), '{}'::jsonb));
end $$;

create or replace function get_test(p_code text, p_phase text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r participants;
begin
  r := _participant(p_code);
  if r.id is null then raise exception 'Code participant inconnu.'; end if;
  if p_phase not in ('pre','post') then raise exception 'Phase inconnue.'; end if;
  if coalesce(_setting(case p_phase when 'pre' then 'diag_pre_ouvert' else 'diag_post_ouvert' end), 'false'::jsonb) <> 'true'::jsonb then
    raise exception 'Ce questionnaire n''est pas ouvert pour le moment.'; end if;
  if exists (select 1 from diagnostics where participant_id = r.id and phase = p_phase) then raise exception 'Vous avez déjà répondu à ce questionnaire.'; end if;
  return (select jsonb_agg(_pub(q) order by q.ordre) from questions q where q.bloc = 'test');
end $$;

create or replace function submit_diagnostic(p_code text, p_phase text, p_profil jsonb, p_autoeval jsonb, p_reponses jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r participants; q questions; ok boolean; det jsonb := '{}'; ia int := 0; ag int := 0; nia int := 0; nag int := 0; n numeric; niv text;
  aeia numeric; aeag numeric;
begin
  r := _participant(p_code);
  if r.id is null then raise exception 'Code participant inconnu.'; end if;
  if p_phase not in ('pre','post') then raise exception 'Phase inconnue.'; end if;
  if coalesce(_setting(case p_phase when 'pre' then 'diag_pre_ouvert' else 'diag_post_ouvert' end), 'false'::jsonb) <> 'true'::jsonb then
    raise exception 'Ce questionnaire n''est pas ouvert pour le moment.'; end if;
  if exists (select 1 from diagnostics where participant_id = r.id and phase = p_phase) then raise exception 'Vous avez déjà répondu à ce questionnaire.'; end if;
  for q in select * from questions where bloc = 'test' order by ordre loop
    ok := _correct(q, p_reponses -> q.id);
    det := det || jsonb_build_object(q.id, ok);
    if q.axe = 'agentique' then nag := nag + 1; if ok then ag := ag + 1; end if;
    else nia := nia + 1; if ok then ia := ia + 1; end if; end if;
  end loop;
  n := round((ia + ag) * 20.0 / greatest(nia + nag, 1), 1);
  niv := case when n >= 16 then 'Avancé' when n >= 12 then 'Intermédiaire' when n >= 8 then 'Initié' else 'Débutant' end;
  select avg(v::numeric) into aeia from jsonb_each_text(coalesce(p_autoeval,'{}')) e(k, v) where k in ('ae_llm','ae_prompt','ae_verif','ae_data') and v ~ '^[1-5]$';
  select avg(v::numeric) into aeag from jsonb_each_text(coalesce(p_autoeval,'{}')) e(k, v) where k in ('ae_agent','ae_workflow','ae_outils','ae_controle') and v ~ '^[1-5]$';
  insert into diagnostics (participant_id, phase, profil, autoeval, reponses, details, score_ia, score_agentique, note20, niveau, autoeval_ia, autoeval_agentique)
  values (r.id, p_phase, p_profil, p_autoeval, p_reponses, det, ia, ag, n, niv, aeia, aeag);
  return jsonb_build_object('note20', n, 'niveau', niv, 'score_ia', ia, 'sur_ia', nia, 'score_agentique', ag, 'sur_agentique', nag);
end $$;

create or replace function get_quiz(p_code text, p_quiz text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r participants; z quizzes;
begin
  r := _participant(p_code);
  if r.id is null then raise exception 'Code participant inconnu.'; end if;
  select * into z from quizzes where id = p_quiz;
  if z.id is null then raise exception 'Quiz inconnu.'; end if;
  if not z.ouvert then raise exception 'Ce quiz n''est pas ouvert pour le moment.'; end if;
  if exists (select 1 from quiz_attempts where participant_id = r.id and quiz_id = p_quiz) then raise exception 'Vous avez déjà répondu à ce quiz.'; end if;
  return jsonb_build_object('id', z.id, 'jour', z.jour, 'titre', z.titre,
    'questions', (select jsonb_agg(_pub(q) order by q.ordre) from questions q where q.quiz_id = z.id));
end $$;

create or replace function submit_quiz(p_code text, p_quiz text, p_reponses jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare r participants; z quizzes; q questions; ok boolean; det jsonb := '{}'; cor jsonb := '[]'; c int := 0; t int := 0; n numeric;
begin
  r := _participant(p_code);
  if r.id is null then raise exception 'Code participant inconnu.'; end if;
  select * into z from quizzes where id = p_quiz;
  if z.id is null or not z.ouvert then raise exception 'Ce quiz est fermé.'; end if;
  if exists (select 1 from quiz_attempts where participant_id = r.id and quiz_id = p_quiz) then raise exception 'Vous avez déjà répondu à ce quiz.'; end if;
  for q in select * from questions where quiz_id = p_quiz order by ordre loop
    ok := _correct(q, p_reponses -> q.id); t := t + 1; if ok then c := c + 1; end if;
    det := det || jsonb_build_object(q.id, ok);
    cor := cor || jsonb_build_array(jsonb_build_object('id', q.id, 'correct', ok, 'answer', q.answer, 'explication', q.explication));
  end loop;
  n := round(c * 20.0 / greatest(t, 1), 1);
  insert into quiz_attempts (participant_id, quiz_id, reponses, details, correct, total, note20) values (r.id, p_quiz, p_reponses, det, c, t, n);
  return jsonb_build_object('note20', n, 'correct', c, 'total', t,
    'corrige', case when coalesce(_setting('afficher_corrige'), 'true'::jsonb) = 'true'::jsonb then cor else null end);
end $$;

create or replace function list_ressources() returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'titre', titre, 'description', description, 'jour', jour, 'type', type, 'url', url) order by jour nulls first, created_at), '[]'::jsonb) from ressources;
$$;

-- fonctions internes : pas d'appel direct
revoke execute on function _setting(text), _participant(text) from public, anon, authenticated;
grant execute on function public_config(), register(jsonb), whoami(text), get_test(text,text), submit_diagnostic(text,text,jsonb,jsonb,jsonb),
  get_quiz(text,text), submit_quiz(text,text,jsonb), list_ressources(), is_admin() to anon, authenticated;

-- ---------------------------------------------------------------- stockage des documents
insert into storage.buckets (id, name, public) values ('ressources', 'ressources', true) on conflict (id) do nothing;
drop policy if exists ressources_admin_write on storage.objects;
create policy ressources_admin_write on storage.objects for all to authenticated
  using (bucket_id = 'ressources' and public.is_admin()) with check (bucket_id = 'ressources' and public.is_admin());

-- ---------------------------------------------------------------- réglages par défaut
insert into settings (key, value) values
  ('inscriptions_ouvertes', 'true'), ('diag_pre_ouvert', 'true'), ('diag_post_ouvert', 'false'),
  ('afficher_corrige', 'true'), ('visio_salle', '"Eclisse-PHI-IA-Rabat-2026"')
on conflict (key) do nothing;

-- Mise à jour d'une base existante (photo facultative)
alter table participants add column if not exists photo text;
alter table participants add column if not exists code_envoye_at timestamptz;

-- Groupes de travail (créés par le formateur)
create table if not exists groupes (
  id uuid primary key default gen_random_uuid(),
  nom text not null unique check (length(trim(nom)) between 1 and 60),
  ordre int not null default 1,
  created_at timestamptz not null default now()
);
alter table participants add column if not exists groupe_id uuid references groupes(id) on delete set null;
alter table groupes enable row level security;
drop policy if exists admin_all on groupes;
create policy admin_all on groupes for all to authenticated using (is_admin()) with check (is_admin());
grant select, insert, update, delete on groupes to authenticated;
