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
-- Textes du jour 1 par groupe (exercice de prompts et cas d'éthique). N'écrase pas un texte déjà modifié par le formateur.
insert into atelier_groupe (atelier_id, groupe_id, texte)
select v.a, v.g, v.t from (values
('c73ca399-014c-4fcf-a32a-e44495f8d914'::uuid, '7b33f323-50a3-4d52-b827-66c2cb4c752d'::uuid, 'Groupe 1 · Résumer un article

Texte :
Presse locale (fictif), 19 décembre. À Aït Zerga, une quinzaine d''enfants ont de la fièvre et des boutons rouges depuis le 12 décembre. Trois ont été transférés à l''hôpital. Un décès est rapporté par des parents, mais n''est pas confirmé.

Demande vague à tester d''abord : « Résume ce texte. »

Objectif : Un résumé de 3 lignes pour votre chef, qui sépare ce qui est sûr de ce qui ne l''est pas.

Étapes :
1) Tapez la demande vague dans l''outil d''IA et regardez le résultat.
2) Réécrivez la demande avec R-T-C-C-I : Rôle, Tâche, Contexte, Contraintes, Itération (fiche J1-03).
3) Relancez au moins une fois pour améliorer le résultat.
4) Vérifiez chaque information dans le texte de départ.
Tout est fictif. Ne saisissez aucune donnée réelle.'),
('c73ca399-014c-4fcf-a32a-e44495f8d914'::uuid, '81d95f2b-5c5b-42fb-a757-950a45303f3d'::uuid, 'Groupe 2 · Faire un tableau

Texte :
Note de veille (fictive). Zerga : 6 cas d''intoxication alimentaire le 14/12. Oued Lmal : 2 cas suspects de méningite dans un internat. Région voisine : rumeur de « grippe mortelle » dans un lycée.

Demande vague à tester d''abord : « Fais un tableau. »

Objectif : Un tableau de 3 colonnes : Lieu | Événement | Confirmé, suspect ou rumeur.

Étapes :
1) Tapez la demande vague dans l''outil d''IA et regardez le résultat.
2) Réécrivez la demande avec R-T-C-C-I : Rôle, Tâche, Contexte, Contraintes, Itération (fiche J1-03).
3) Relancez au moins une fois pour améliorer le résultat.
4) Vérifiez chaque information dans le texte de départ.
Tout est fictif. Ne saisissez aucune donnée réelle.'),
('c73ca399-014c-4fcf-a32a-e44495f8d914'::uuid, '41a95859-cf22-4bff-8221-2387ecf15f03'::uuid, 'Groupe 3 · Traduire un communiqué

Texte :
Press release (fictional), 18 December. The Ministry of Health of Kandora reports 47 confirmed cases of dengue fever in the district of Port Amara since 1 December, including 2 deaths.

Demande vague à tester d''abord : « Traduis ça. »

Objectif : Une traduction fidèle en français, sans rien ajouter, puis une phrase qui dit pourquoi c''est utile pour la veille au Maroc.

Étapes :
1) Tapez la demande vague dans l''outil d''IA et regardez le résultat.
2) Réécrivez la demande avec R-T-C-C-I : Rôle, Tâche, Contexte, Contraintes, Itération (fiche J1-03).
3) Relancez au moins une fois pour améliorer le résultat.
4) Vérifiez chaque information dans le texte de départ.
Tout est fictif. Ne saisissez aucune donnée réelle.'),
('c73ca399-014c-4fcf-a32a-e44495f8d914'::uuid, 'e3adcd12-2208-4483-8174-5aba9cb21322'::uuid, 'Groupe 4 · Écrire un message court

Texte :
Situation (fictive). Le 18 décembre, 23 personnes ont eu des vomissements après un repas de mariage à Sidi Lmal. 4 ont été hospitalisées, toutes vont bien. L''aliment en cause n''est pas encore connu.

Demande vague à tester d''abord : « Écris un message. »

Objectif : Un message de 5 lignes pour les délégations voisines, calme et factuel, sans aucun nom.

Étapes :
1) Tapez la demande vague dans l''outil d''IA et regardez le résultat.
2) Réécrivez la demande avec R-T-C-C-I : Rôle, Tâche, Contexte, Contraintes, Itération (fiche J1-03).
3) Relancez au moins une fois pour améliorer le résultat.
4) Vérifiez chaque information dans le texte de départ.
Tout est fictif. Ne saisissez aucune donnée réelle.'),
('c73ca399-014c-4fcf-a32a-e44495f8d914'::uuid, 'b3797dc9-3c50-418a-a870-9e65d5046d81'::uuid, 'Groupe 5 · Classer des messages

Texte :
Messages de réseaux sociaux (fictifs).
a) « 3 enfants à l''hôpital avec forte fièvre et raideur du cou à Aït Zerga. »
b) « Le Covid revient, les écoles ferment demain !!! »
c) « Nouvelle pharmacie de garde à Zerga. »
d) « Beaucoup de moutons morts près de l''oued, et mon voisin est malade. »

Demande vague à tester d''abord : « Lesquels sont importants ? »

Objectif : Pour chaque message : signal à vérifier, rumeur ou sans intérêt, avec une raison en une ligne.

Étapes :
1) Tapez la demande vague dans l''outil d''IA et regardez le résultat.
2) Réécrivez la demande avec R-T-C-C-I : Rôle, Tâche, Contexte, Contraintes, Itération (fiche J1-03).
3) Relancez au moins une fois pour améliorer le résultat.
4) Vérifiez chaque information dans le texte de départ.
Tout est fictif. Ne saisissez aucune donnée réelle.'),
('c73ca399-014c-4fcf-a32a-e44495f8d914'::uuid, 'f285a0bb-dc3b-4bd3-9355-64f1cd24b5a6'::uuid, 'Groupe 6 · Préparer une vérification

Texte :
Rumeur (fictive). Une vidéo sur WhatsApp montre une salle d''hôpital pleine avec le texte : « Maladie mystérieuse à Zerga : 30 morts en 3 jours ! ». Pas de date, pas de nom d''hôpital.

Demande vague à tester d''abord : « C''est vrai ? »

Objectif : 3 vérifications à faire avant de dire quoi que ce soit. L''IA ne doit pas dire si la rumeur est vraie ou fausse.

Étapes :
1) Tapez la demande vague dans l''outil d''IA et regardez le résultat.
2) Réécrivez la demande avec R-T-C-C-I : Rôle, Tâche, Contexte, Contraintes, Itération (fiche J1-03).
3) Relancez au moins une fois pour améliorer le résultat.
4) Vérifiez chaque information dans le texte de départ.
Tout est fictif. Ne saisissez aucune donnée réelle.'),
('9af17037-d1ba-4929-abc4-34dc61fabfe6'::uuid, '7b33f323-50a3-4d52-b827-66c2cb4c752d'::uuid, 'Cas A · La liste dans le chatbot (groupes 1 et 2)

Un infirmier copie une liste de 40 malades (nom, CIN, téléphone) dans un chatbot gratuit pour en faire un tableau.

Questions :
1) Quel est le problème ?
2) Que faut-il faire maintenant ?
3) Quelle règle retenir pour notre charte ?'),
('9af17037-d1ba-4929-abc4-34dc61fabfe6'::uuid, '81d95f2b-5c5b-42fb-a757-950a45303f3d'::uuid, 'Cas A · La liste dans le chatbot (groupes 1 et 2)

Un infirmier copie une liste de 40 malades (nom, CIN, téléphone) dans un chatbot gratuit pour en faire un tableau.

Questions :
1) Quel est le problème ?
2) Que faut-il faire maintenant ?
3) Quelle règle retenir pour notre charte ?'),
('9af17037-d1ba-4929-abc4-34dc61fabfe6'::uuid, '41a95859-cf22-4bff-8221-2387ecf15f03'::uuid, 'Cas B · Le chiffre inventé (groupes 3 et 4)

Une note préparée avec l''IA dit « taux de létalité de 12 % selon l''OMS ». Elle est envoyée au directeur. Le rapport de l''OMS n''existe pas ; le vrai chiffre est 2 %.

Questions :
1) Quel est le problème ?
2) Que faut-il faire maintenant ?
3) Quelle règle retenir pour notre charte ?'),
('9af17037-d1ba-4929-abc4-34dc61fabfe6'::uuid, 'e3adcd12-2208-4483-8174-5aba9cb21322'::uuid, 'Cas B · Le chiffre inventé (groupes 3 et 4)

Une note préparée avec l''IA dit « taux de létalité de 12 % selon l''OMS ». Elle est envoyée au directeur. Le rapport de l''OMS n''existe pas ; le vrai chiffre est 2 %.

Questions :
1) Quel est le problème ?
2) Que faut-il faire maintenant ?
3) Quelle règle retenir pour notre charte ?'),
('9af17037-d1ba-4929-abc4-34dc61fabfe6'::uuid, 'b3797dc9-3c50-418a-a870-9e65d5046d81'::uuid, 'Cas C · La veille sur Facebook (groupes 5 et 6)

Une agente trouve sur Facebook le nom et la photo d''un enfant malade. Elle colle la photo et un résumé dans le groupe WhatsApp de la cellule.

Questions :
1) Quel est le problème ?
2) Que faut-il faire maintenant ?
3) Quelle règle retenir pour notre charte ?'),
('9af17037-d1ba-4929-abc4-34dc61fabfe6'::uuid, 'f285a0bb-dc3b-4bd3-9355-64f1cd24b5a6'::uuid, 'Cas C · La veille sur Facebook (groupes 5 et 6)

Une agente trouve sur Facebook le nom et la photo d''un enfant malade. Elle colle la photo et un résumé dans le groupe WhatsApp de la cellule.

Questions :
1) Quel est le problème ?
2) Que faut-il faire maintenant ?
3) Quelle règle retenir pour notre charte ?')
) as v(a, g, t)
where exists (select 1 from ateliers where id = v.a) and exists (select 1 from groupes where id = v.g)
on conflict (atelier_id, groupe_id) do update set texte = excluded.texte where atelier_groupe.texte = '';
notify pgrst, 'reload schema';
