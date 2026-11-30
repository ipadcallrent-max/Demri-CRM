-- Les nouveaux projets Supabase n'accordent plus automatiquement les droits
-- de l'API sur les tables du schéma public : sans eux, un utilisateur connecté
-- ne voit même pas son propre profil (« Accès non autorisé »).
-- Les lignes visibles restent filtrées par les politiques RLS.
grant usage on schema public to authenticated, service_role;

grant select, insert, update, delete on profils, dossiers, factures, depenses, versements to authenticated;
grant select on journal, vue_dossiers, vue_versements, vue_solde, factures_export to authenticated;
grant usage, select on all sequences in schema public to authenticated;

grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
