-- Deux corrections du solde. Peut être relancée sans risque.
--   1. La moitié d'une dépense s'arrondit au centime dépense par dépense, comme sur la facture :
--      le solde et la facture donnent le même total.
--   2. Un versement de GROUPE PNC peut régler aussi la part de dépenses d'une facture émise. Cette part
--      est alors affectée au versement : elle ne se déduit plus une fois dans B et une autre fois dans D.

alter table pieces add column if not exists depenses_versement_id uuid references versements (id) on delete set null;
create index if not exists pieces_depenses_versement on pieces (depenses_versement_id);

-- La part de dépenses refacturées d'une pièce (0 s'il n'y en a pas).
create or replace function part_depenses(p_lignes jsonb) returns numeric
language sql immutable as $$
  select coalesce(sum((l ->> 'montant')::numeric) filter (where l ->> 'type' = 'depense'), 0)
    from jsonb_array_elements(p_lignes) l
$$;

-- Tout ce qu'un versement règle déjà : factures de dossiers et parts de dépenses.
create or replace function total_affecte(p_versement uuid, p_sauf_facture uuid default null) returns numeric
language sql stable set search_path = public as $$
  select coalesce((select sum(montant) from factures
                    where versement_id = p_versement and supprime_le is null and id is distinct from p_sauf_facture), 0)
       + coalesce((select sum(part_depenses(lignes)) from pieces where depenses_versement_id = p_versement), 0)
$$;

create or replace function verifier_affectation() returns trigger
language plpgsql as $$
declare
  v versements%rowtype;
  total numeric(12, 2);
begin
  if new.payee = false then
    new.versement_id := null;
    new.date_paiement := null;
  elsif new.date_paiement is null then
    new.date_paiement := current_date;
  end if;
  if new.versement_id is null or new.supprime_le is not null then
    return new;
  end if;
  select * into v from versements where id = new.versement_id;
  if v.de <> 'PNC' or v.supprime_le is not null then
    raise exception 'Une facture ne peut être réglée que par un versement de GROUPE PNC.'
      using errcode = '23514';
  end if;
  total := total_affecte(new.versement_id, new.id);
  if total + new.montant > v.montant then
    raise exception 'Le versement de % € ne couvre pas ces factures (déjà affecté : % €).',
      v.montant, total using errcode = '23514';
  end if;
  return new;
end $$;

create or replace function verifier_versement() returns trigger
language plpgsql as $$
declare total numeric(12, 2);
begin
  total := total_affecte(new.id);
  if total > 0 and (new.de <> 'PNC' or new.montant < total or new.supprime_le is not null) then
    raise exception 'Ce versement règle déjà % € de factures : détachez-les d''abord.', total
      using errcode = '23514';
  end if;
  return new;
end $$;

-- Règlement direct de la part de dépenses, hors versement enregistré (ou annulation : date vide).
create or replace function regler_depenses_piece(p_id uuid, p_date date) returns void
language plpgsql security definer set search_path = public as $$
declare p pieces%rowtype;
begin
  if not coalesce(peut_ecrire(), false) then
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
  update pieces
     set depenses_reglees_le = p_date, depenses_versement_id = null,
         depenses_reglement_saisi_le = case when p_date is null then null else now() end
   where id = p_id;
end $$;

-- Règlement de la part de dépenses par un versement de GROUPE PNC déjà enregistré.
create or replace function regler_depenses_par_versement(p_id uuid, p_versement uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  p pieces%rowtype;
  v versements%rowtype;
  part numeric(12, 2);
  total numeric(12, 2);
begin
  if not coalesce(peut_ecrire(), false) then
    raise exception 'Vos droits ne permettent pas d''enregistrer un règlement.' using errcode = '42501';
  end if;
  select * into v from versements where id = p_versement for update;
  if not found or v.de <> 'PNC' or v.supprime_le is not null then
    raise exception 'Les dépenses d''une facture ne peuvent être réglées que par un versement de GROUPE PNC.' using errcode = '23514';
  end if;
  select * into p from pieces where id = p_id for update;
  if not found or p.statut <> 'emise' then
    raise exception 'Seule une facture émise se règle.' using errcode = '23514';
  end if;
  part := part_depenses(p.lignes);
  if part <= 0 then
    raise exception 'Cette facture ne contient aucune dépense refacturée.' using errcode = '23514';
  end if;
  if p.depenses_reglees_le is not null then
    raise exception 'Les dépenses de la facture % sont déjà réglées.', p.numero using errcode = '23514';
  end if;
  total := total_affecte(p_versement);
  if total + part > v.montant then
    raise exception 'Le versement de % € ne couvre pas ces dépenses de % € (déjà affecté : % €).',
      v.montant, part, total using errcode = '23514';
  end if;
  -- Un versement reçu avant la facture la règle au plus tôt à la date de la facture.
  update pieces
     set depenses_reglees_le = greatest(v.date, p.date), depenses_versement_id = p_versement,
         depenses_reglement_saisi_le = now()
   where id = p_id;
end $$;

-- Un versement qui règle d'un coup des factures de dossiers et des parts de dépenses, en une transaction.
-- (La version à cinq paramètres reste : elle sert quand aucune part de dépenses n'est cochée.)
create or replace function enregistrer_versement(
  p_date date,
  p_de societe,
  p_montant numeric,
  p_note text,
  p_factures uuid[],
  p_pieces uuid[]
) returns uuid
language plpgsql security invoker set search_path = public as $$
declare
  v_id uuid;
  p uuid;
begin
  v_id := enregistrer_versement(p_date, p_de, p_montant, p_note, coalesce(p_factures, '{}'));
  foreach p in array coalesce(p_pieces, '{}') loop
    perform regler_depenses_par_versement(p, v_id);
  end loop;
  return v_id;
end $$;

revoke execute on function regler_depenses_par_versement(uuid, uuid) from public;
revoke execute on function enregistrer_versement(date, societe, numeric, text, uuid[], uuid[]) from public;
grant execute on function part_depenses(jsonb), total_affecte(uuid, uuid), regler_depenses_par_versement(uuid, uuid),
  enregistrer_versement(date, societe, numeric, text, uuid[], uuid[]) to authenticated, service_role;

create or replace view vue_versements with (security_invoker = true) as
select v.*,
       (f.montant + d.montant)::numeric(12, 2) as affecte,
       (v.montant - f.montant - d.montant)::numeric(12, 2) as libre,
       f.nb as nb_factures,
       d.montant::numeric(12, 2) as depenses_affectees
  from versements v
 cross join lateral (
   select coalesce(sum(f.montant) filter (where o.statut <> 'annule'), 0) as montant, count(f.id)::int as nb
     from factures f
     left join dossiers o on o.id = f.dossier_id and o.supprime_le is null
    where f.versement_id = v.id and f.supprime_le is null) f
 cross join lateral (
   select coalesce(sum(part_depenses(p.lignes)), 0) as montant
     from pieces p where p.depenses_versement_id = v.id) d
 where v.supprime_le is null;

create or replace view vue_solde with (security_invoker = true) as
with
  a as (select coalesce(sum(reste_du), 0) as v from vue_dossiers where statut <> 'annule'),
  dep as (
    select coalesce(sum(montant) filter (where paye_par = 'CELAVIV'), 0) as cav,
           coalesce(sum(round(montant / 2, 2)) filter (where paye_par = 'CELAVIV' and not exists (
             select 1 from pieces p
              where p.id = depenses.piece_id and p.statut = 'emise' and p.depenses_reglees_le is not null)), 0) as part_pnc,
           coalesce(sum(montant) filter (where paye_par = 'PNC'), 0) as pnc,
           coalesce(sum(round(montant / 2, 2)) filter (where paye_par = 'PNC'), 0) as part_cav
      from depenses where supprime_le is null),
  ver as (
    select coalesce(sum(libre) filter (where de = 'PNC'), 0) as pnc,
           coalesce(sum(montant) filter (where de = 'CELAVIV'), 0) as cav
      from vue_versements)
select round(a.v, 2)::numeric(12, 2) as a_restes_dus,
       dep.part_pnc::numeric(12, 2) as b_part_pnc_depenses_celaviv,
       dep.part_cav::numeric(12, 2) as c_part_celaviv_depenses_pnc,
       round(ver.pnc, 2)::numeric(12, 2) as d_versements_pnc,
       round(ver.cav, 2)::numeric(12, 2) as e_versements_celaviv,
       (a.v + dep.part_pnc - dep.part_cav - ver.pnc + ver.cav)::numeric(12, 2) as solde,
       round(dep.cav + dep.pnc, 2)::numeric(12, 2) as depenses_total,
       round(dep.cav, 2)::numeric(12, 2) as depenses_celaviv,
       round(dep.pnc, 2)::numeric(12, 2) as depenses_pnc
  from a, dep, ver;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function regler_depenses_par_versement(uuid, uuid) from anon;
    revoke execute on function enregistrer_versement(date, societe, numeric, text, uuid[], uuid[]) from anon;
  end if;
end $$;
