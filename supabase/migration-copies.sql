-- Copies des groupes : texte de l'exercice propre à chaque groupe, photos ou PDF des réponses papier,
-- retour (interprétation + conseils) rédigé par Claude et publié par le formateur au groupe.
-- À coller dans Supabase > SQL Editor, puis « Run ». Relançable sans risque.
create table if not exists atelier_groupe (
  atelier_id uuid not null references ateliers(id) on delete cascade,
  groupe_id uuid not null references groupes(id) on delete cascade,
  texte text not null default '' check (length(texte) <= 20000),          -- texte de l'exercice pour ce groupe (à copier dans l'IA)
  photos jsonb not null default '[]'::jsonb check (jsonb_typeof(photos) = 'array'),  -- [{path, nom, type}] dans le bucket « copies »
  retour text not null default '' check (length(retour) <= 30000),        -- retour du formateur / de Claude pour ce groupe
  retour_publie boolean not null default false,
  retour_modele text,
  updated_at timestamptz not null default now(),
  primary key (atelier_id, groupe_id)
);
alter table atelier_groupe enable row level security;
drop policy if exists admin_all on atelier_groupe;
create policy admin_all on atelier_groupe for all to authenticated using (is_admin()) with check (is_admin());
grant select, insert, update, delete on atelier_groupe to authenticated;

-- Bucket privé des copies photographiées : formateur uniquement.
insert into storage.buckets (id, name, public) values ('copies', 'copies', false) on conflict (id) do nothing;
update storage.buckets set public = false where id = 'copies';
drop policy if exists copies_admin on storage.objects;
create policy copies_admin on storage.objects for all to authenticated
  using (bucket_id = 'copies' and public.is_admin()) with check (bucket_id = 'copies' and public.is_admin());

-- Participant : ateliers ouverts (et ateliers fermés dont le retour a été publié à son groupe),
-- avec le texte de l'exercice de son groupe et le retour publié.
create or replace function mes_ateliers(p_code text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r participants;
begin
  r := _participant(p_code);
  if r.id is null then raise exception 'Code participant inconnu.'; end if;
  return coalesce((select jsonb_agg(x order by (x->>'jour')::int, (x->>'ordre')::int, x->>'created_at') from (
    select jsonb_build_object(
      'id', a.id, 'jour', a.jour, 'titre', a.titre, 'consigne', a.consigne, 'questions', a.questions, 'mode', a.mode,
      'ordre', a.ordre, 'created_at', a.created_at, 'ouvert', a.ouvert,
      'groupe', g.nom,
      'membres', case when a.mode = 'groupe' and g.id is not null then (select jsonb_agg(initcap(m.prenom) || ' ' || m.nom order by m.nom)
                   from participants m where m.groupe_id = g.id) end,
      'rapporteur', case when a.mode = 'groupe' then (select initcap(p.prenom) || ' ' || p.nom from rapporteurs ra join participants p on p.id = ra.participant_id
                   where ra.groupe_id = r.groupe_id and ra.jour = a.jour) end,
      'peut_repondre', a.ouvert and case when a.mode = 'individuel' then true
                   else exists (select 1 from rapporteurs ra where ra.groupe_id = r.groupe_id and ra.jour = a.jour and ra.participant_id = r.id) end,
      'reponses', rep.reponses,
      'maj', rep.updated_at,
      'auteur', (select initcap(p.prenom) || ' ' || p.nom from participants p where p.id = rep.participant_id),
      'texte_groupe', nullif(ag.texte, ''),
      'retour', case when ag.retour_publie then nullif(ag.retour, '') end,
      'retour_maj', case when ag.retour_publie then ag.updated_at end
    ) x
    from ateliers a
    left join groupes g on g.id = r.groupe_id
    left join atelier_groupe ag on ag.atelier_id = a.id and ag.groupe_id = r.groupe_id
    left join lateral (select * from atelier_reponses ar where ar.atelier_id = a.id and
        case when a.mode = 'groupe' then ar.groupe_id = r.groupe_id else ar.groupe_id is null and ar.participant_id = r.id end limit 1) rep on true
    where a.ouvert or (ag.retour_publie and ag.retour <> '')) t), '[]'::jsonb);
end $$;
grant execute on function mes_ateliers(text) to anon, authenticated;
notify pgrst, 'reload schema';
