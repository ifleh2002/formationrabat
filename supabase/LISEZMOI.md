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
