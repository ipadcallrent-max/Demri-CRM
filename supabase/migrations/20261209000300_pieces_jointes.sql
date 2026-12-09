-- Pièces jointes : justificatifs des factures, des versements et des dépenses.
-- Les fichiers vont dans le stockage du projet (dossier privé « pieces-jointes ») ; cette table
-- dit à quoi chacun est rattaché. Peut être relancée sans risque.

create table if not exists pieces_jointes (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('facture', 'versement', 'depense', 'piece')),
  cible uuid not null,
  nom text not null check (length(nom) between 1 and 200),
  chemin text not null unique,
  taille int not null check (taille > 0 and taille <= 10485760),
  mime text,
  cree_par uuid references profils (id) default auth.uid(),
  cree_le timestamptz not null default now()
);
create index if not exists pieces_jointes_cible on pieces_jointes (type, cible);

alter table pieces_jointes enable row level security;
drop policy if exists lecture on pieces_jointes;
drop policy if exists ajout on pieces_jointes;
drop policy if exists suppression on pieces_jointes;
create policy lecture on pieces_jointes for select using (peut_lire());
-- Le chemin commence toujours par « type/cible/ » : une ligne ne peut pas désigner le fichier d'une autre.
create policy ajout on pieces_jointes for insert
  with check (peut_ecrire() and cree_par = auth.uid() and chemin like type || '/' || cible::text || '/%');
-- Chacun retire ce qu'il a joint ; un administrateur retire tout.
create policy suppression on pieces_jointes for delete using (peut_ecrire() and (est_admin() or cree_par = auth.uid()));

grant select, insert, delete on pieces_jointes to authenticated;
grant all on pieces_jointes to service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on pieces_jointes from anon;
  end if;
end $$;

-- Le dossier de stockage, privé, 10 Mo par fichier, PDF et images seulement. (Absent d'un PostgreSQL nu.)
do $$
begin
  if to_regclass('storage.buckets') is null then
    return;
  end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('pieces-jointes', 'pieces-jointes', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'])
  on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

  drop policy if exists demri_pj_lecture on storage.objects;
  drop policy if exists demri_pj_ajout on storage.objects;
  drop policy if exists demri_pj_suppression on storage.objects;
  create policy demri_pj_lecture on storage.objects for select to authenticated
    using (bucket_id = 'pieces-jointes' and public.peut_lire());
  create policy demri_pj_ajout on storage.objects for insert to authenticated
    with check (bucket_id = 'pieces-jointes' and public.peut_ecrire());
  create policy demri_pj_suppression on storage.objects for delete to authenticated
    using (bucket_id = 'pieces-jointes' and public.peut_ecrire());
end $$;
