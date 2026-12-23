-- Harness J4 : un manager Claude crée ses agents et sous-agents, contrôle leur travail et livre une note d'intelligence.
-- Lecture : formateur seulement (is_admin). Écriture : fonction « harness » (service role).
create extension if not exists pg_net;

create table if not exists harness_prompts (
  slug text primary key, ordre int not null, jour int not null, nom text not null, quand text not null default '',
  texte text not null, actif boolean not null default true, toujours boolean not null default false,
  updated_at timestamptz not null default now()
);
create table if not exists harness_missions (
  id uuid primary key default gen_random_uuid(),
  sujet text not null, zone text not null default 'Maroc', periode text not null default '30 derniers jours',
  demande text not null default '', dossier text not null default '',
  acces jsonb not null default '[]', prompts jsonb not null default '[]', domaines_refuses jsonb not null default '[]',
  etat text not null default 'en_cours' check (etat in ('en_cours','livree','arretee','echec')),
  note text not null default '', note_titre text not null default '', controles jsonb not null default '[]', refus int not null default 0,
  erreur text not null default '', valide boolean not null default false, valide_at timestamptz,
  jetons_entree bigint not null default 0, jetons_cache bigint not null default 0, jetons_sortie bigint not null default 0,
  recherches int not null default 0, appels int not null default 0,
  created_at timestamptz not null default now(), fini_at timestamptz
);
create table if not exists harness_agents (
  id uuid primary key default gen_random_uuid(),
  mission_id uuid not null references harness_missions on delete cascade,
  parent_id uuid references harness_agents on delete cascade,
  num int not null, profondeur int not null default 0, nom text not null,
  role text not null default '', tache text not null default '', contexte text not null default '', contraintes text not null default '',
  prompts jsonb not null default '[]', acces jsonb not null default '[]', domaines jsonb, peut_deleguer boolean not null default false,
  etat text not null default 'pret' check (etat in ('pret','en_cours','attend','fini','echec','arrete')),
  activite text not null default '', resultat text not null default '',
  messages text, attente text, attend_ids uuid[] not null default '{}',
  pas int not null default 0, pas_max int not null default 10, essais int not null default 0,
  battement timestamptz, pret_apres timestamptz not null default now(),
  created_at timestamptz not null default now(), fini_at timestamptz,
  unique (mission_id, num)
);
create index if not exists harness_agents_mission on harness_agents (mission_id, etat);
create table if not exists harness_journal (
  id bigint generated always as identity primary key,
  mission_id uuid not null references harness_missions on delete cascade,
  agent_id uuid references harness_agents on delete cascade,
  type text not null, texte text not null, created_at timestamptz not null default now()
);
create index if not exists harness_journal_mission on harness_journal (mission_id, id);
create table if not exists harness_signaux (
  id uuid primary key default gen_random_uuid(),
  mission_id uuid not null references harness_missions on delete cascade,
  agent_id uuid references harness_agents on delete set null, num int not null,
  titre text not null, lieu text not null default 'non précisé', date_info text not null default 'non précisé',
  cas text not null default 'non précisé', deces text not null default 'non précisé',
  source text not null, type_source text not null, url text not null, resume text not null,
  classement text not null default '', priorite int, raison text not null default '',
  created_at timestamptz not null default now(), unique (mission_id, num), unique (mission_id, url, titre)
);
create table if not exists harness_sources (
  mission_id uuid not null references harness_missions on delete cascade,
  url text not null, titre text not null default '', date_page text not null default '', lu boolean not null default false,
  primary key (mission_id, url)
);
create table if not exists harness_prive (cle text primary key, valeur text not null);
insert into harness_prive values ('jeton', encode(extensions.gen_random_bytes(32), 'hex')) on conflict do nothing;

alter table harness_prompts enable row level security;  alter table harness_missions enable row level security;
alter table harness_agents enable row level security;   alter table harness_journal enable row level security;
alter table harness_signaux enable row level security;  alter table harness_sources enable row level security;
alter table harness_prive enable row level security;    -- aucune règle : illisible depuis le site
revoke all on harness_prive from anon, authenticated;
do $$ declare t text; begin
  foreach t in array array['harness_missions','harness_agents','harness_journal','harness_signaux','harness_sources'] loop
    execute format('drop policy if exists admin_lit on %I', t);
    execute format('create policy admin_lit on %I for select to authenticated using (is_admin())', t);
  end loop;
end $$;
drop policy if exists admin_tout on harness_prompts;
create policy admin_tout on harness_prompts for all to authenticated using (is_admin()) with check (is_admin());

-- Un agent prêt est pris par un seul travailleur à la fois, six au plus en même temps par mission.
create or replace function harness_prendre(p_agent uuid) returns setof harness_agents
language plpgsql security definer set search_path = public as $$
declare m uuid; begin
  select mission_id into m from harness_agents where id = p_agent; if m is null then return; end if;
  perform 1 from harness_missions where id = m and etat = 'en_cours' for update; if not found then return; end if;
  if (select count(*) from harness_agents where mission_id = m and etat = 'en_cours') >= 6 then return; end if;
  return query update harness_agents set etat = 'en_cours', pas = pas + 1, battement = now()
    where id = p_agent and etat = 'pret' and pret_apres <= now() returning *;
end $$;
-- Réveille les agents dont tous les agents attendus ont terminé ; relance ceux dont le travailleur est mort (170 s sans fin).
create or replace function harness_reveiller(p_mission uuid) returns setof uuid
language plpgsql security definer set search_path = public as $$
begin
  perform 1 from harness_missions where id = p_mission for update;
  update harness_agents a set etat = 'pret', activite = 'Reprend le travail', pret_apres = now()
    where a.mission_id = p_mission and a.etat = 'attend'
      and not exists (select 1 from harness_agents e where e.id = any(a.attend_ids) and e.etat not in ('fini','echec','arrete'));
  update harness_agents set etat = case when essais >= 3 then 'echec' else 'pret' end, essais = essais + 1,
      resultat = case when essais >= 3 then 'Échec : l''agent n''a pas répondu à temps.' else resultat end
    where mission_id = p_mission and etat = 'en_cours' and battement < now() - interval '170 seconds';
  return query select id from harness_agents where mission_id = p_mission and etat = 'pret' and pret_apres <= now()
    order by profondeur desc, num limit 6;
end $$;
create or replace function harness_compter(p_mission uuid, p_entree bigint, p_cache bigint, p_sortie bigint, p_recherches int) returns void
language sql security definer set search_path = public as $$
  update harness_missions set jetons_entree = jetons_entree + p_entree, jetons_cache = jetons_cache + p_cache,
    jetons_sortie = jetons_sortie + p_sortie, recherches = recherches + p_recherches, appels = appels + 1 where id = p_mission;
$$;
revoke execute on function harness_prendre(uuid), harness_reveiller(uuid), harness_compter(uuid,bigint,bigint,bigint,int) from public, anon, authenticated;
grant execute on function harness_prendre(uuid), harness_reveiller(uuid), harness_compter(uuid,bigint,bigint,bigint,int) to service_role;

-- Veilleur : chaque minute, relance ce qui serait resté bloqué, seulement si une mission est en cours.
select cron.schedule('harness-veilleur', '* * * * *', $c$
  select net.http_post(url := 'https://czwcubvwhaoaepusvqrf.supabase.co/functions/v1/harness',
    headers := jsonb_build_object('Content-Type','application/json','x-harness',(select valeur from harness_prive where cle='jeton')),
    body := jsonb_build_object('action','veiller','mission',id), timeout_milliseconds := 8000)
  from public.harness_missions where etat = 'en_cours' $c$);
