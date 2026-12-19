# Brancher le site sur Supabase

1. Créer un projet Supabase (région eu-central-1 ou eu-west-3).
2. SQL Editor : exécuter `schema.sql`, puis `seed.sql` (15 questions du test, 4 quiz de 10 questions, avec corrigés côté serveur).
3. Ajouter l'e-mail du formateur : `insert into admins (email) values ('...');`
4. Sur le site, page « Espace formateur » : « Créer mon accès (1re fois) » avec cet e-mail
   (désactiver la confirmation d'e-mail dans Authentication > Providers, ou confirmer le lien reçu).
5. Remplir `assets/config.js` avec l'URL du projet et la clé publique (anon / publishable).
6. Les pages ne chargent `demo/` que si `config.js` est vide ; une fois en ligne, supprimer quand même le dossier `demo/` (il contient les corrigés).

Testé sur PostgreSQL 16 : inscription, code, diagnostic, quiz fermé/ouvert, correction, une seule tentative,
aucune lecture directe des corrigés avec la clé publique.

## Envoi automatique du code par e-mail

Fonction `supabase/functions/envoyer-code` (déployée sans vérification JWT : elle contrôle elle-même la session formateur).
Elle envoie via le SMTP de Gmail (smtp.gmail.com, port 465). Secrets à créer dans Supabase, *Edge Functions > Secrets* :

- `GMAIL_USER` : l'adresse Gmail d'envoi ;
- `GMAIL_APP_PASSWORD` : un mot de passe d'application Google (16 caractères, compte avec validation en deux étapes).

Sans ces secrets, le bouton « Envoyer le code » ouvre la messagerie du formateur avec le message prêt.
Un participant ne peut redemander son code qu'une fois toutes les 2 minutes.

## Fiche participant, groupes et scores

Exécuter une fois `migration-fiche-groupes.sql` (SQL Editor). Il ajoute :

- la page « Ma fiche » : l'inscrit voit son groupe (nom, profession, région et photo des membres), son score au diagnostic,
  sa moyenne aux quiz et celle de son groupe, et modifie ses informations. Aucun rang ni classement n'y figure ;
- côté formateur (sans migration) : « Répartition équilibrée » dans l'onglet des groupes (régions et structures différentes,
  moyennes au diagnostic initial et usage de l'IA équilibrés ; proposition affichée, appliquée seulement sur confirmation),
  et les classements « Diagnostic initial » et « Groupes ».
