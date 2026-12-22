-- Assistant PHI (J2) : compétences rédigées par les groupes, échanges des rapporteurs avec Claude, quota quotidien.
-- Tout passe par l'Edge Function « assistant » pour les inscrits (authentifiés par leur code) ; le formateur lit et écrit en direct (is_admin()).

create table if not exists public.competences (
  slug text primary key,
  nom text not null,
  groupe int not null,
  ordre int not null default 0,
  saisie text not null default '',
  photos jsonb not null default '[]'::jsonb,
  md text not null default '',
  md_v1 text not null default '',
  secours text not null default '',
  version int not null default 1,
  publie boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.competences enable row level security;
drop policy if exists admin_all on public.competences;
create policy admin_all on public.competences for all to authenticated using (public.is_admin()) with check (public.is_admin());

insert into public.competences (slug, nom, groupe, ordre) values
  ('fiche-signal', 'Fiche signal', 1, 1),
  ('extraire', 'Extraire un tableau', 2, 2),
  ('classer', 'Classer et prioriser', 3, 3),
  ('traduire', 'Traduire', 4, 4),
  ('verifier', 'Vérifier', 5, 5),
  ('regles', 'Règles communes', 6, 6)
on conflict (slug) do update set nom = excluded.nom, groupe = excluded.groupe, ordre = excluded.ordre;

create table if not exists public.assistant_echanges (
  id uuid primary key default gen_random_uuid(),
  groupe_id uuid references public.groupes(id) on delete cascade,
  participant_id uuid references public.participants(id) on delete set null,
  competence text,
  titre text not null default '',
  messages jsonb not null default '[]'::jsonb,
  envoye boolean not null default false,
  envoye_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.assistant_echanges enable row level security;
drop policy if exists admin_all on public.assistant_echanges;
create policy admin_all on public.assistant_echanges for all to authenticated using (public.is_admin()) with check (public.is_admin());

create table if not exists public.assistant_quota (
  groupe_id uuid references public.groupes(id) on delete cascade,
  jour date not null,
  utilises int not null default 0,
  bonus int not null default 0,
  primary key (groupe_id, jour)
);
alter table public.assistant_quota enable row level security;
drop policy if exists admin_all on public.assistant_quota;
create policy admin_all on public.assistant_quota for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Banque de signaux préparés (lue par l'Edge Function seulement) et ouverture du téléchargement.
create table if not exists public.assistant_signaux (
  id serial primary key,
  groupe int not null,
  etape text not null default '',
  competence text,
  titre text not null default '',
  texte text not null
);
alter table public.assistant_signaux enable row level security;
drop policy if exists admin_all on public.assistant_signaux;
create policy admin_all on public.assistant_signaux for all to authenticated using (public.is_admin()) with check (public.is_admin());

insert into public.settings (key, value) values ('assistant_md_ouvert', 'false'::jsonb) on conflict (key) do nothing;
