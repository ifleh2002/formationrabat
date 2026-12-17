# Formation PHI & IA, Rabat 21–24 décembre 2026

Site statique (HTML, CSS, JS sans dépendance) de la formation « Intelligence en santé publique avec application de l'IA »
(MSPS / CNOUSP-DELM avec l'OMS), conçue et animée par Eclisse.com.

- Pages : accueil, inscription, diagnostic (test initial et final), quiz du jour, documents, visio, espace formateur.
- Données : Supabase (projet `formation-phi-ia`). Schéma et contenu des quiz dans `supabase/`.
  Les corrigés restent dans la base : le navigateur n'y a accès qu'à travers les fonctions de correction.
- Hébergement : Vercel, sans étape de build (dossier racine servi tel quel).
