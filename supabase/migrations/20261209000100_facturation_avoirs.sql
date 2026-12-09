-- Facturation, suite : échéance des factures, annulation par un avoir, export pour le comptable.
-- Peut être relancée sans risque : chaque instruction tolère d'avoir déjà été appliquée.

alter table pieces drop constraint if exists pieces_statut_check;
alter table pieces add constraint pieces_statut_check check (statut in ('brouillon', 'emise', 'annulee'));
alter table pieces add column if not exists echeance date;
alter table pieces add column if not exists avoir_numero text;
alter table pieces add column if not exists annulee_le timestamptz;
alter table pieces drop constraint if exists piece_annulee_par_avoir;
alter table pieces add constraint piece_annulee_par_avoir check (statut <> 'annulee' or avoir_numero is not null);

-- Les verrous cèdent pendant l'enregistrement d'un avoir, et seulement là : le réglage est posé
-- par enregistrer_piece_annulee, le temps de sa transaction.
create or replace function annulation_en_cours() returns boolean
language sql stable as $$ select coalesce(current_setting('demri.annulation', true), '') = '1' $$;

-- Un éditeur ne supprime pas à la main, mais l'avoir qu'il émet retire bien les factures annulées.
create or replace function signer_modification() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    new.cree_par := old.cree_par;
    new.cree_le := old.cree_le;
    new.modifie_par := auth.uid();
    new.modifie_le := now();
    if new.supprime_le is distinct from old.supprime_le and auth.uid() is not null
       and not est_admin() and not annulation_en_cours() then
      raise exception 'Seuls les administrateurs peuvent supprimer.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

create or replace function verrouiller_facture_emise() returns trigger
language plpgsql as $$
begin
  if old.piece_id is not null and not annulation_en_cours() and (
       new.numero is distinct from old.numero or new.montant is distinct from old.montant
    or new.date is distinct from old.date or new.dossier_id is distinct from old.dossier_id
    or new.piece_id is distinct from old.piece_id
    or (new.supprime_le is not null and old.supprime_le is null)) then
    raise exception 'La facture % a été émise par le service de facturation : elle ne se modifie plus et ne se supprime plus. Pour l''annuler, passez par un avoir dans l''onglet Facturation.', old.numero
      using errcode = '23514';
  end if;
  return new;
end $$;

create or replace function verrouiller_depense_refacturee() returns trigger
language plpgsql as $$
begin
  if old.piece_id is not null and not annulation_en_cours()
     and exists (select 1 from pieces where id = old.piece_id and statut = 'emise') and (
       new.montant is distinct from old.montant or new.paye_par is distinct from old.paye_par
    or new.date is distinct from old.date or new.piece_id is distinct from old.piece_id
    or (new.supprime_le is not null and old.supprime_le is null)) then
    raise exception 'Cette dépense a été refacturée : elle ne se modifie plus et ne se supprime plus.'
      using errcode = '23514';
  end if;
  return new;
end $$;

-- L'émission enregistre aussi l'échéance donnée par le service.
drop function if exists enregistrer_piece_emise(uuid, text, date);
create or replace function enregistrer_piece_emise(p_id uuid, p_numero text, p_date date, p_echeance date default null) returns void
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
  if p.statut <> 'brouillon' then
    return;
  end if;
  if coalesce(trim(p_numero), '') = '' or p_date is null then
    raise exception 'Numéro et date obligatoires.' using errcode = '23514';
  end if;
  update pieces set statut = 'emise', numero = p_numero, date = p_date, echeance = p_echeance, emise_le = now() where id = p_id;
  for l in select * from jsonb_array_elements(p.lignes) loop
    if l ->> 'type' = 'dossier' then
      insert into factures (dossier_id, numero, montant, date, piece_id)
      values ((l ->> 'id')::uuid, p_numero, (l ->> 'montant')::numeric, p_date, p_id);
    elsif l ->> 'type' = 'depense' then
      update depenses set piece_id = p_id where id = (l ->> 'id')::uuid;
    end if;
  end loop;
end $$;

-- Enregistre l'annulation d'une facture émise par son avoir : ses factures de dossier sortent des
-- comptes, ses dépenses redeviennent à refacturer. Refusé tant qu'une de ses factures est marquée payée.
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
  perform set_config('demri.annulation', '1', true);
  update factures set supprime_le = now() where piece_id = p_id and supprime_le is null;
  update depenses set piece_id = null where piece_id = p_id;
  perform set_config('demri.annulation', '', true);
  update pieces set statut = 'annulee', avoir_numero = p_avoir, annulee_le = now() where id = p_id;
end $$;

revoke execute on function enregistrer_piece_emise(uuid, text, date, date) from public;
revoke execute on function enregistrer_piece_annulee(uuid, text) from public;
grant execute on function enregistrer_piece_emise(uuid, text, date, date) to authenticated, service_role;
grant execute on function enregistrer_piece_annulee(uuid, text) to authenticated, service_role;

-- Les factures émises, pour le comptable.
drop view if exists pieces_export;
create view pieces_export with (security_invoker = true) as
select p.numero, p.date, p.echeance, p.titre, p.total,
       coalesce((select sum(f.montant) from factures f where f.piece_id = p.id and f.supprime_le is null and f.payee), 0)::numeric(12, 2) as encaisse,
       case p.statut when 'annulee' then 'Annulée' else 'Émise' end as etat,
       p.avoir_numero
  from pieces p
 where p.statut in ('emise', 'annulee');

grant select on pieces_export to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function enregistrer_piece_emise(uuid, text, date, date) from anon;
    revoke execute on function enregistrer_piece_annulee(uuid, text) from anon;
    revoke all on pieces_export from anon;
  end if;
end $$;
