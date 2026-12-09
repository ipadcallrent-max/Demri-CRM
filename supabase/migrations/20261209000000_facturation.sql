-- Facturation : les factures de CELAVIV à GROUPE PNC sont émises par le service de facturation
-- central. Demri garde ici le lien entre ses dossiers / dépenses et les pièces du service.

-- Une pièce = un document du service (même identifiant). Brouillon tant qu'elle n'est pas émise.
create table pieces (
  id uuid primary key,
  statut text not null default 'brouillon' check (statut in ('brouillon', 'emise')),
  numero text,
  date date,
  titre text,
  total numeric(12, 2) not null check (total > 0),
  -- [{ "type": "dossier" | "depense", "id": uuid, "montant": numeric }] (pas de nom de client ici : RGPD)
  lignes jsonb not null,
  cree_par uuid references profils (id) default auth.uid(),
  cree_le timestamptz not null default now(),
  emise_le timestamptz,
  constraint piece_emise_numerotee check (statut = 'brouillon' or (numero is not null and date is not null))
);

alter table factures add column piece_id uuid references pieces (id);
alter table depenses add column piece_id uuid references pieces (id);
create index factures_piece on factures (piece_id);
create index depenses_piece on depenses (piece_id);

-- Encaissement déclaré au service pour une facture payée (une ligne tant qu'il est déclaré).
create table facture_paiements (
  facture_id uuid primary key references factures (id) on delete cascade,
  paiement_id uuid not null,
  montant numeric(12, 2) not null,
  date date not null,
  declare_le timestamptz not null default now()
);

alter table pieces enable row level security;
alter table facture_paiements enable row level security;
create policy lecture on pieces for select using (peut_lire());
create policy ajout on pieces for insert with check (peut_ecrire() and statut = 'brouillon');
create policy suppression on pieces for delete using (peut_ecrire() and statut = 'brouillon');
create policy lecture on facture_paiements for select using (peut_lire());
create policy ajout on facture_paiements for insert with check (peut_ecrire());
create policy suppression on facture_paiements for delete using (peut_ecrire());

grant select, insert, delete on pieces, facture_paiements to authenticated;
grant all on pieces, facture_paiements to service_role;

-- Une facture venue d'une pièce émise ne se retouche plus : ni numéro, ni montant, ni date, ni dossier.
-- (Le paiement, lui, reste libre ; l'annulation passe par un avoir dans le service.)
create or replace function verrouiller_facture_emise() returns trigger
language plpgsql as $$
begin
  if old.piece_id is not null and (
       new.numero is distinct from old.numero or new.montant is distinct from old.montant
    or new.date is distinct from old.date or new.dossier_id is distinct from old.dossier_id
    or new.piece_id is distinct from old.piece_id
    or (new.supprime_le is not null and old.supprime_le is null)) then
    raise exception 'La facture % a été émise par le service de facturation : elle ne se modifie plus et ne se supprime plus.', old.numero
      using errcode = '23514';
  end if;
  return new;
end $$;

create trigger verrou_emise before update on factures
  for each row execute function verrouiller_facture_emise();

-- Une dépense refacturée garde son montant, sa date et son payeur.
create or replace function verrouiller_depense_refacturee() returns trigger
language plpgsql as $$
begin
  if old.piece_id is not null and exists (select 1 from pieces where id = old.piece_id and statut = 'emise') and (
       new.montant is distinct from old.montant or new.paye_par is distinct from old.paye_par
    or new.date is distinct from old.date or new.piece_id is distinct from old.piece_id
    or (new.supprime_le is not null and old.supprime_le is null)) then
    raise exception 'Cette dépense a été refacturée : elle ne se modifie plus et ne se supprime plus.'
      using errcode = '23514';
  end if;
  return new;
end $$;

create trigger verrou_refacturee before update on depenses
  for each row execute function verrouiller_depense_refacturee();

-- Enregistre l'émission d'une pièce, en une transaction : la pièce prend son numéro, chaque dossier
-- reçoit sa facture, chaque dépense est marquée refacturée. Rejouable sans effet.
create or replace function enregistrer_piece_emise(p_id uuid, p_numero text, p_date date) returns void
language plpgsql security definer set search_path = public as $$
declare
  p pieces%rowtype;
  l jsonb;
begin
  if not peut_ecrire() then
    raise exception 'Vos droits ne permettent pas d''émettre une facture.' using errcode = '42501';
  end if;
  select * into p from pieces where id = p_id for update;
  if not found then
    raise exception 'Pièce inconnue.' using errcode = '23514';
  end if;
  if p.statut = 'emise' then
    return;
  end if;
  if coalesce(trim(p_numero), '') = '' or p_date is null then
    raise exception 'Numéro et date obligatoires.' using errcode = '23514';
  end if;
  update pieces set statut = 'emise', numero = p_numero, date = p_date, emise_le = now() where id = p_id;
  for l in select * from jsonb_array_elements(p.lignes) loop
    if l ->> 'type' = 'dossier' then
      insert into factures (dossier_id, numero, montant, date, piece_id)
      values ((l ->> 'id')::uuid, p_numero, (l ->> 'montant')::numeric, p_date, p_id);
    elsif l ->> 'type' = 'depense' then
      update depenses set piece_id = p_id where id = (l ->> 'id')::uuid;
    end if;
  end loop;
end $$;

revoke execute on function enregistrer_piece_emise(uuid, text, date) from public;
grant execute on function enregistrer_piece_emise(uuid, text, date) to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on pieces, facture_paiements from anon;
    revoke execute on function enregistrer_piece_emise(uuid, text, date) from anon;
  end if;
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table pieces, facture_paiements;
  end if;
end $$;
