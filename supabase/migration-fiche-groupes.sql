-- Fiche participant, groupe et scores (à exécuter une fois dans Supabase > SQL Editor, après schema.sql).
-- Sans effet sur les données existantes ; peut être relancé sans dommage.
--
-- ma_fiche(code)            : l'inscrit voit ses informations, son groupe (membres : nom, profession, région, photo),
--                             son score au diagnostic et son score aux quiz, et le score aux quiz de son groupe.
--                             Aucun rang ni classement : le classement reste réservé au formateur.
-- maj_fiche(code, données)  : l'inscrit modifie ses informations (mêmes contrôles qu'à l'inscription).

-- Score aux quiz d'un participant : moyenne /20 sur les quiz déjà passés par au moins un inscrit
-- (un quiz manqué compte 0, comme dans le classement du formateur). Null tant qu'aucun quiz n'a eu lieu.
create or replace function _score_quiz(p_id uuid) returns numeric language sql stable security definer set search_path = public as $$
  with tenus as (select distinct quiz_id from quiz_attempts)
  select case when (select count(*) from tenus) = 0 then null else
    round(coalesce((select sum(a.note20) from quiz_attempts a join tenus t on t.quiz_id = a.quiz_id where a.participant_id = p_id), 0)
          / (select count(*) from tenus), 1) end;
$$;

create or replace function ma_fiche(p_code text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r participants; g groupes; tenus int; score_grp numeric;
begin
  r := _participant(p_code);
  if r.id is null then raise exception 'Code participant inconnu.'; end if;
  select * into g from groupes where id = r.groupe_id;
  select count(distinct quiz_id) into tenus from quiz_attempts;
  if g.id is not null and tenus > 0 then
    select round(avg(_score_quiz(p.id)), 1) into score_grp from participants p where p.groupe_id = g.id;
  end if;
  return jsonb_build_object(
    'moi', jsonb_build_object('code', r.code, 'nom', r.nom, 'prenom', r.prenom, 'profession', r.profession, 'structure', r.structure,
                              'region', r.region, 'email', r.email, 'telephone', r.telephone, 'photo', r.photo),
    'groupe', case when g.id is null then null else jsonb_build_object(
      'nom', g.nom,
      'score_quiz', score_grp,
      'membres', coalesce((select jsonb_agg(jsonb_build_object('nom', p.nom, 'prenom', p.prenom, 'profession', p.profession,
                                                               'region', p.region, 'photo', p.photo, 'moi', p.id = r.id)
                                            order by (p.id <> r.id), p.nom, p.prenom)
                           from participants p where p.groupe_id = g.id), '[]'::jsonb)) end,
    'diagnostic', coalesce((select jsonb_object_agg(phase, jsonb_build_object('note20', note20, 'niveau', niveau,
                              'score_ia', score_ia, 'score_agentique', score_agentique))
                            from diagnostics where participant_id = r.id), '{}'::jsonb),
    'quiz', jsonb_build_object(
      'tenus', tenus,
      'score', _score_quiz(r.id),
      'detail', coalesce((select jsonb_agg(jsonb_build_object('jour', z.jour, 'titre', z.titre, 'note20', a.note20) order by z.jour, z.ordre)
                          from quiz_attempts a join quizzes z on z.id = a.quiz_id where a.participant_id = r.id), '[]'::jsonb)));
end $$;

create or replace function maj_fiche(p_code text, p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare r participants; ph text;
begin
  r := _participant(p_code);
  if r.id is null then raise exception 'Code participant inconnu.'; end if;
  if coalesce(trim(p->>'nom'),'') = '' or coalesce(trim(p->>'prenom'),'') = '' or coalesce(trim(p->>'profession'),'') = '' then
    raise exception 'Nom, prénom et profession sont obligatoires.'; end if;
  if coalesce(trim(p->>'email'),'') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' then
    raise exception 'Indiquez une adresse e-mail valide : elle sert à vous renvoyer votre code en cas d''oubli.'; end if;
  ph := case when p ? 'photo' then nullif(p->>'photo', '') else r.photo end;
  if ph is not null and (ph !~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+=*$' or length(ph) > 300000) then
    raise exception 'Photo non valide (image JPEG de 300 Ko au plus).'; end if;
  update participants set
    nom = upper(left(trim(p->>'nom'), 80)), prenom = left(trim(p->>'prenom'), 80), profession = left(trim(p->>'profession'), 120),
    structure = nullif(left(trim(coalesce(p->>'structure', '')), 120), ''), region = nullif(left(trim(coalesce(p->>'region', '')), 120), ''),
    email = left(trim(p->>'email'), 160), telephone = nullif(left(trim(coalesce(p->>'telephone', '')), 40), ''), photo = ph
  where id = r.id;
  return ma_fiche(p_code);
end $$;

revoke execute on function _score_quiz(uuid) from public, anon, authenticated;
grant execute on function ma_fiche(text), maj_fiche(text, jsonb) to anon, authenticated;
