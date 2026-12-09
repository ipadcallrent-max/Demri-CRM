-- Facturation, suivi : règlement de la part de dépenses d'une facture, envoi au client, relances.
-- Peut être relancée sans risque : chaque instruction tolère d'avoir déjà été appliquée.

-- Règlement de la part de dépenses refacturées (les dossiers, eux, se suivent par leurs factures).
alter table pieces add column if not exists depenses_reglees_le date;
-- Moment où ce règlement a été saisi : distingue deux saisies successives à la même date.
alter table pieces add column if not exists depenses_reglement_saisi_le timestamptz;
-- Encaissement déclaré au service pour cette part (identifiant et date, tant qu'il est déclaré).
alter table pieces add column if not exists depenses_paiement_id uuid;
alter table pieces add column if not exists depenses_paiement_date date;
-- Envoi au client et relances (c'est l'utilisateur qui envoie ; on en garde la trace).
alter table pieces add column if not exists envoyee_le timestamptz;
alter table pieces add column if not exists relances int not null default 0;
alter table pieces add column if not exists relancee_le timestamptz;

-- Destinataires des factures (adresse, copie, numéro WhatsApp).
create table if not exists reglages (
  cle text primary key,
  valeur text not null,
  modifie_par uuid references profils (id) default auth.uid(),
  modifie_le timestamptz not null default now()
);
alter table reglages enable row level security;
drop policy if exists lecture on reglages;
drop policy if exists ajout on reglages;
drop policy if exists modification on reglages;
create policy lecture on reglages for select using (peut_lire());
create policy ajout on reglages for insert with check (peut_ecrire());
create policy modification on reglages for update using (peut_ecrire()) with check (peut_ecrire());
grant select, insert, update on reglages to authenticated;
grant all on reglages to service_role;

-- Marque la part de dépenses d'une facture émise comme réglée à une date (ou non réglée : date vide).
create or replace function regler_depenses_piece(p_id uuid, p_date date) returns void
language plpgsql security definer set search_path = public as $$
declare p pieces%rowtype;
begin
  if not peut_ecrire() then
    raise exception 'Vos droits ne permettent pas d''enregistrer un règlement.' using errcode = '42501';
  end if;
  select * into p from pieces where id = p_id for update;
  if not found then
    raise exception 'Pièce inconnue.' using errcode = '23514';
  end if;
  if p.statut <> 'emise' then
    raise exception 'Seule une facture émise se règle.' using errcode = '23514';
  end if;
  if not exists (select 1 from jsonb_array_elements(p.lignes) l where l ->> 'type' = 'depense') then
    raise exception 'Cette facture ne contient aucune dépense refacturée.' using errcode = '23514';
  end if;
  if p_date is not null and p_date < p.date then
    raise exception 'Le règlement ne peut pas précéder la date de la facture.' using errcode = '23514';
  end if;
  update pieces set depenses_reglees_le = p_date, depenses_reglement_saisi_le = case when p_date is null then null else now() end where id = p_id;
end $$;

-- Garde la trace de l'encaissement déclaré au service pour la part de dépenses.
create or replace function noter_paiement_depenses(p_id uuid, p_paiement uuid, p_date date) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not peut_ecrire() then
    raise exception 'Vos droits ne permettent pas d''enregistrer un règlement.' using errcode = '42501';
  end if;
  if (p_paiement is null) <> (p_date is null) then
    raise exception 'Paiement et date vont ensemble.' using errcode = '23514';
  end if;
  update pieces set depenses_paiement_id = p_paiement, depenses_paiement_date = p_date where id = p_id;
end $$;

-- Note l'envoi d'une facture au client, ou une relance.
create or replace function noter_envoi_piece(p_id uuid, p_relance boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not peut_ecrire() then
    raise exception 'Vos droits ne permettent pas d''envoyer une facture.' using errcode = '42501';
  end if;
  if not exists (select 1 from pieces where id = p_id and statut = 'emise') then
    raise exception 'Seule une facture émise s''envoie.' using errcode = '23514';
  end if;
  if p_relance then
    update pieces set relances = relances + 1, relancee_le = now() where id = p_id;
  else
    update pieces set envoyee_le = now() where id = p_id;
  end if;
end $$;

-- Une facture dont les dépenses sont réglées ne s'annule pas sans repasser le règlement à « non réglé ».
create or replace function enregistrer_piece_annulee(p_id uuid, p_avoir text) returns void
language plpgsql security definer set search_path = public as $$
declare p pieces%rowtype;
begin
  if not peut_ecrire() then
    raise exception 'Vos droits ne permettent pas d''annuler une facture.' using errcode = '42501';
  end if;
  select * into p from pieces where id = p_id for update;
  if not found then
    raise exception 'Pièce inconnue.' using errcode = '23514';
  end if;
  if p.statut = 'annulee' then
    return;
  end if;
  if p.statut <> 'emise' then
    raise exception 'Seule une facture émise s''annule par un avoir.' using errcode = '23514';
  end if;
  if coalesce(trim(p_avoir), '') = '' then
    raise exception 'Numéro de l''avoir obligatoire.' using errcode = '23514';
  end if;
  if exists (select 1 from factures where piece_id = p_id and supprime_le is null and payee) then
    raise exception 'Une facture de cette pièce est marquée payée : repassez-la d''abord à « non payée ».' using errcode = '23514';
  end if;
  if p.depenses_reglees_le is not null or p.depenses_paiement_id is not null then
    raise exception 'Les dépenses de cette facture sont marquées réglées : annulez d''abord ce règlement.' using errcode = '23514';
  end if;
  perform set_config('demri.annulation', '1', true);
  update factures set supprime_le = now() where piece_id = p_id and supprime_le is null;
  update depenses set piece_id = null where piece_id = p_id;
  perform set_config('demri.annulation', '', true);
  update pieces set statut = 'annulee', avoir_numero = p_avoir, annulee_le = now() where id = p_id;
end $$;

revoke execute on function regler_depenses_piece(uuid, date) from public;
revoke execute on function noter_paiement_depenses(uuid, uuid, date) from public;
revoke execute on function noter_envoi_piece(uuid, boolean) from public;
grant execute on function regler_depenses_piece(uuid, date) to authenticated, service_role;
grant execute on function noter_paiement_depenses(uuid, uuid, date) to authenticated, service_role;
grant execute on function noter_envoi_piece(uuid, boolean) to authenticated, service_role;

-- Solde : une dépense de CELAVIV dont la part refacturée est réglée n'est plus due par GROUPE PNC.
-- (B ne compte que les parts encore dues ; les totaux de dépenses, eux, ne changent pas.)
create or replace view vue_solde with (security_invoker = true) as
with
  a as (select coalesce(sum(reste_du), 0) as v from vue_dossiers where statut <> 'annule'),
  dep as (
    select coalesce(sum(montant) filter (where paye_par = 'CELAVIV'), 0) as cav,
           coalesce(sum(montant) filter (where paye_par = 'CELAVIV' and not exists (
             select 1 from pieces p
              where p.id = depenses.piece_id and p.statut = 'emise' and p.depenses_reglees_le is not null)), 0) as cav_du,
           coalesce(sum(montant) filter (where paye_par = 'PNC'), 0) as pnc
      from depenses where supprime_le is null),
  ver as (
    select coalesce(sum(libre) filter (where de = 'PNC'), 0) as pnc,
           coalesce(sum(montant) filter (where de = 'CELAVIV'), 0) as cav
      from vue_versements)
select round(a.v, 2)::numeric(12, 2) as a_restes_dus,
       round(dep.cav_du / 2, 2)::numeric(12, 2) as b_part_pnc_depenses_celaviv,
       round(dep.pnc / 2, 2)::numeric(12, 2) as c_part_celaviv_depenses_pnc,
       round(ver.pnc, 2)::numeric(12, 2) as d_versements_pnc,
       round(ver.cav, 2)::numeric(12, 2) as e_versements_celaviv,
       round(a.v + dep.cav_du / 2 - dep.pnc / 2 - ver.pnc + ver.cav, 2)::numeric(12, 2) as solde,
       round(dep.cav + dep.pnc, 2)::numeric(12, 2) as depenses_total,
       round(dep.cav, 2)::numeric(12, 2) as depenses_celaviv,
       round(dep.pnc, 2)::numeric(12, 2) as depenses_pnc
  from a, dep, ver;

-- Les factures émises, pour le comptable : avec la part de dépenses, son règlement et l'envoi.
drop view if exists pieces_export;
create view pieces_export with (security_invoker = true) as
select p.numero, p.date, p.echeance, p.titre, p.total,
       (coalesce((select sum(f.montant) from factures f where f.piece_id = p.id and f.supprime_le is null and f.payee), 0)
        + case when p.depenses_reglees_le is not null then d.part else 0 end)::numeric(12, 2) as encaisse,
       case p.statut when 'annulee' then 'Annulée' else 'Émise' end as etat,
       p.avoir_numero,
       d.part::numeric(12, 2) as depenses,
       p.depenses_reglees_le,
       p.envoyee_le::date as envoyee_le,
       p.relances
  from pieces p
 cross join lateral (
   select coalesce(sum((l ->> 'montant')::numeric) filter (where l ->> 'type' = 'depense'), 0) as part
     from jsonb_array_elements(p.lignes) l) d
 where p.statut in ('emise', 'annulee');

grant select on pieces_export to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function regler_depenses_piece(uuid, date) from anon;
    revoke execute on function noter_paiement_depenses(uuid, uuid, date) from anon;
    revoke execute on function noter_envoi_piece(uuid, boolean) from anon;
    revoke all on pieces_export, reglages from anon;
  end if;
end $$;
