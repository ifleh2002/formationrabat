-- Retire la question du quiz du jour 1 portant sur EIOS (à exécuter une fois dans Supabase > SQL Editor).
-- Les notes déjà enregistrées ne changent pas ; les prochains quiz du jour 1 sont notés sans cette question.
delete from questions where id = 'j1q2';
