-- Correction de Claude demandée par le rapporteur (lisible par son groupe via la fonction « rapporteur », action « voir »).
-- Déjà appliquée le 2026-12-21.
alter table public.atelier_groupe add column if not exists correction text not null default '', add column if not exists correction_maj timestamptz;
