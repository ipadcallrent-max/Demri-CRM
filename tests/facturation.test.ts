import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/demri_test";
const db = new Client({ connectionString: url });

const ADMIN = "00000000-0000-0000-0000-00000000000a";
const EDITEUR = "00000000-0000-0000-0000-00000000000e";
const LECTEUR = "00000000-0000-0000-0000-00000000000f";
const PIECE = "11111111-1111-4111-8111-111111111111";

const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8");

async function as<T = Record<string, unknown>>(uid: string, sql: string, params: unknown[] = []) {
  await db.query("begin");
  try {
    await db.query("set local role authenticated");
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [uid]);
    const r = await db.query(sql, params);
    await db.query("commit");
    return r.rows as T[];
  } catch (e) {
    await db.query("rollback");
    throw e;
  }
}

beforeAll(async () => {
  await db.connect();
  await db.query("drop schema if exists public cascade; create schema public;");
  await db.query("drop schema if exists auth cascade;");
  await db.query(read("tests/auth_stub.sql"));
  // Les rôles de Supabase, absents d'un PostgreSQL nu.
  for (const role of ["anon", "authenticated", "service_role"]) {
    await db.query(`do $$ begin if not exists (select 1 from pg_roles where rolname = '${role}') then create role ${role}; end if; end $$`);
  }
  for (const f of readdirSync(join(__dirname, "..", "supabase/migrations")).sort()) {
    await db.query(read(`supabase/migrations/${f}`));
  }
  // Comme en production : les droits des tables d'origine sont accordés à part, ceux de la
  // facturation viennent de sa migration.
  await db.query("grant usage on schema public, auth to authenticated");
  await db.query("grant all on profils, dossiers, factures, depenses, versements, journal, vue_dossiers, vue_versements, vue_solde to authenticated");
  await db.query("grant execute on all functions in schema auth to authenticated");
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values
     ($1, 'admin@test.fr', '{"nom":"Admin","role":"admin","societe":"CELAVIV"}'),
     ($2, 'editeur@test.fr', '{"nom":"Éditeur","role":"editeur","societe":"PNC"}'),
     ($3, 'lecteur@test.fr', '{"nom":"Lecteur","role":"lecture","societe":"PNC"}')`,
    [ADMIN, EDITEUR, LECTEUR],
  );
});

let dossier: string;
let depense: string;

beforeEach(async () => {
  await db.query("truncate pieces_jointes, reglages, facture_paiements, factures, versements, dossiers, depenses, pieces, journal restart identity cascade");
  [{ id: dossier }] = await as<{ id: string }>(ADMIN, "insert into dossiers (client, montant) values ('Client A', 1000) returning id");
  [{ id: depense }] = await as<{ id: string }>(ADMIN, "insert into depenses (libelle, montant, paye_par) values ('Flyers', 300, 'CELAVIV') returning id");
  await as(EDITEUR, "insert into pieces (id, titre, total, lignes) values ($1, 'Novembre', 1150, $2)", [
    PIECE,
    JSON.stringify([
      { type: "dossier", id: dossier, montant: 1000 },
      { type: "depense", id: depense, montant: 150 },
    ]),
  ]);
});

afterAll(() => db.end());

describe("émission d'une pièce", () => {
  it("crée la facture du dossier et marque la dépense refacturée", async () => {
    await as(EDITEUR, "select enregistrer_piece_emise($1, 'CEL-2026-0001', '2026-12-09')", [PIECE]);
    const [p] = await as(ADMIN, "select statut, numero from pieces where id = $1", [PIECE]);
    expect(p).toEqual({ statut: "emise", numero: "CEL-2026-0001" });
    const f = await as(ADMIN, "select numero, montant::float, piece_id, payee from factures where dossier_id = $1", [dossier]);
    expect(f).toEqual([{ numero: "CEL-2026-0001", montant: 1000, piece_id: PIECE, payee: false }]);
    const [d] = await as(ADMIN, "select piece_id from depenses where id = $1", [depense]);
    expect(d.piece_id).toBe(PIECE);
    const [v] = await as<{ facture: string; reste_du: string }>(ADMIN, "select facture, reste_du from vue_dossiers where id = $1", [dossier]);
    expect(Number(v.facture)).toBe(1000);
    expect(Number(v.reste_du)).toBe(1000); // émise mais pas encore payée : toujours due
  });

  it("se rejoue sans doubler les factures", async () => {
    await as(EDITEUR, "select enregistrer_piece_emise($1, 'CEL-2026-0001', '2026-12-09')", [PIECE]);
    await as(EDITEUR, "select enregistrer_piece_emise($1, 'CEL-2026-0001', '2026-12-09')", [PIECE]);
    const [{ n }] = await as<{ n: number }>(ADMIN, "select count(*)::int n from factures");
    expect(n).toBe(1);
  });

  it("est refusée en lecture seule, et sans numéro", async () => {
    await expect(as(LECTEUR, "select enregistrer_piece_emise($1, 'X', '2026-12-09')", [PIECE])).rejects.toThrow(/droits/);
    await expect(as(EDITEUR, "select enregistrer_piece_emise($1, ' ', '2026-12-09')", [PIECE])).rejects.toThrow(/obligatoires/);
    const [{ n }] = await as<{ n: number }>(ADMIN, "select count(*)::int n from factures");
    expect(n).toBe(0);
  });

  it("ne laisse personne fabriquer une pièce émise ni la modifier à la main", async () => {
    await expect(as(EDITEUR, "insert into pieces (id, statut, numero, date, total, lignes) values (gen_random_uuid(), 'emise', 'FAUX', current_date, 1, '[]')")).rejects.toThrow();
    await expect(as(EDITEUR, "update pieces set total = 1 where id = $1", [PIECE])).rejects.toThrow(/permission/);
    await expect(as(LECTEUR, "insert into pieces (id, total, lignes) values (gen_random_uuid(), 1, '[]')")).rejects.toThrow();
  });
});

describe("après l'émission", () => {
  beforeEach(() => as(EDITEUR, "select enregistrer_piece_emise($1, 'CEL-2026-0001', '2026-12-09')", [PIECE]));

  it("la facture ne se modifie plus et ne se supprime plus, mais se paie", async () => {
    await expect(as(ADMIN, "update factures set montant = 5 where piece_id = $1", [PIECE])).rejects.toThrow(/émise par le service/);
    await expect(as(ADMIN, "update factures set numero = 'AUTRE' where piece_id = $1", [PIECE])).rejects.toThrow(/émise par le service/);
    await expect(as(ADMIN, "update factures set supprime_le = now() where piece_id = $1", [PIECE])).rejects.toThrow(/émise par le service/);
    await expect(as(ADMIN, "update dossiers set supprime_le = now() where id = $1", [dossier])).rejects.toThrow(/émise par le service/);
    await as(EDITEUR, "update factures set payee = true where piece_id = $1", [PIECE]);
    const [v] = await as<{ reste_du: string }>(ADMIN, "select reste_du from vue_dossiers where id = $1", [dossier]);
    expect(Number(v.reste_du)).toBe(0);
  });

  it("la dépense refacturée garde son montant", async () => {
    await expect(as(ADMIN, "update depenses set montant = 10 where id = $1", [depense])).rejects.toThrow(/refacturée/);
    await expect(as(ADMIN, "update depenses set supprime_le = now() where id = $1", [depense])).rejects.toThrow(/refacturée/);
    await as(ADMIN, "update depenses set libelle = 'Flyers A5' where id = $1", [depense]);
  });

  it("la pièce émise ne se supprime plus", async () => {
    await as(ADMIN, "delete from pieces where id = $1", [PIECE]).catch(() => {});
    const [{ n }] = await as<{ n: number }>(ADMIN, "select count(*)::int n from pieces");
    expect(n).toBe(1);
  });

  it("le solde ne bouge pas à l'émission : la facture ne fait que constater ce qui est dû", async () => {
    const [s] = await as<{ solde: string }>(ADMIN, "select solde from vue_solde");
    expect(Number(s.solde)).toBe(1150); // 1 000 de dossier + 150 de part de dépense
  });
});

describe("annulation par un avoir", () => {
  beforeEach(() => as(EDITEUR, "select enregistrer_piece_emise($1, 'CEL-2026-0001', '2026-12-09', '2027-01-08')", [PIECE]));

  it("garde l'échéance donnée par le service", async () => {
    const [p] = await as<{ echeance: string }>(ADMIN, "select echeance::text from pieces where id = $1", [PIECE]);
    expect(p.echeance).toBe("2027-01-08");
  });

  it("sort la facture des comptes et rend dossier et dépense à facturer", async () => {
    await as(EDITEUR, "select enregistrer_piece_annulee($1, 'AV-2026-0001')", [PIECE]);
    const [p] = await as(ADMIN, "select statut, avoir_numero from pieces where id = $1", [PIECE]);
    expect(p).toEqual({ statut: "annulee", avoir_numero: "AV-2026-0001" });
    const [v] = await as<{ facture: string; nb_factures: number }>(ADMIN, "select facture, nb_factures from vue_dossiers where id = $1", [dossier]);
    expect(Number(v.facture)).toBe(0);
    expect(v.nb_factures).toBe(0);
    const [d] = await as(ADMIN, "select piece_id from depenses where id = $1", [depense]);
    expect(d.piece_id).toBeNull();
    // Rejouable, et le verrou est retombé : une autre facture émise reste intouchable.
    await as(EDITEUR, "select enregistrer_piece_annulee($1, 'AV-2026-0001')", [PIECE]);
    const [s] = await as<{ solde: string }>(ADMIN, "select solde from vue_solde");
    expect(Number(s.solde)).toBe(1150);
  });

  it("est refusée tant qu'une facture de la pièce est payée, et en lecture seule", async () => {
    await as(EDITEUR, "update factures set payee = true where piece_id = $1", [PIECE]);
    await expect(as(EDITEUR, "select enregistrer_piece_annulee($1, 'AV-2026-0001')", [PIECE])).rejects.toThrow(/marquée payée/);
    await as(EDITEUR, "update factures set payee = false where piece_id = $1", [PIECE]);
    await expect(as(LECTEUR, "select enregistrer_piece_annulee($1, 'AV-2026-0001')", [PIECE])).rejects.toThrow(/droits/);
    await expect(as(EDITEUR, "select enregistrer_piece_annulee($1, '')", [PIECE])).rejects.toThrow(/obligatoire/);
    const [p] = await as(ADMIN, "select statut from pieces where id = $1", [PIECE]);
    expect(p.statut).toBe("emise");
  });

  it("ne laisse pas un utilisateur lever le verrou lui-même", async () => {
    // Le réglage posé à la main dans une transaction ouvre le verrou : il ne doit donc pas être
    // atteignable par l'API, qui n'expose que les fonctions du schéma public.
    const { rows } = await db.query("select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'set_config'");
    expect(rows[0].n).toBe(0);
    await expect(as(ADMIN, "update factures set montant = 5 where piece_id = $1", [PIECE])).rejects.toThrow(/émise par le service/);
  });

  it("l'export du comptable liste la facture, son encaissement et son avoir", async () => {
    await as(EDITEUR, "update factures set payee = true where piece_id = $1", [PIECE]);
    const [e] = await as<Record<string, string>>(LECTEUR, "select numero, total, encaisse, etat from pieces_export");
    expect({ ...e, total: Number(e.total), encaisse: Number(e.encaisse) }).toEqual({ numero: "CEL-2026-0001", total: 1150, encaisse: 1000, etat: "Émise" });
  });
});

describe("règlement des dépenses refacturées, envoi et relances", () => {
  beforeEach(() => as(EDITEUR, "select enregistrer_piece_emise($1, 'CEL-2026-0001', '2026-12-09', '2027-01-08')", [PIECE]));

  it("sort du solde la part de dépenses réglée, et l'y remet si le règlement est annulé", async () => {
    await as(EDITEUR, "select regler_depenses_piece($1, '2026-12-20')", [PIECE]);
    const [s] = await as<Record<string, string>>(ADMIN, "select solde, b_part_pnc_depenses_celaviv b, depenses_celaviv from vue_solde");
    expect([Number(s.solde), Number(s.b), Number(s.depenses_celaviv)]).toEqual([1000, 0, 300]); // le total des dépenses, lui, ne bouge pas
    const [e] = await as<Record<string, string>>(LECTEUR, "select encaisse, depenses, depenses_reglees_le::text from pieces_export");
    expect([Number(e.encaisse), Number(e.depenses), e.depenses_reglees_le]).toEqual([150, 150, "2026-12-20"]);
    await as(EDITEUR, "select regler_depenses_piece($1, null)", [PIECE]);
    const [t] = await as<{ solde: string }>(ADMIN, "select solde from vue_solde");
    expect(Number(t.solde)).toBe(1150);
    const [p] = await as(ADMIN, "select depenses_reglees_le, depenses_reglement_saisi_le from pieces where id = $1", [PIECE]);
    expect(p).toEqual({ depenses_reglees_le: null, depenses_reglement_saisi_le: null });
  });

  it("une dépense non refacturée, ou refacturée sur une autre facture, reste due", async () => {
    await as(ADMIN, "insert into depenses (libelle, montant, paye_par) values ('Essence', 80, 'CELAVIV')");
    await as(EDITEUR, "select regler_depenses_piece($1, '2026-12-20')", [PIECE]);
    const [s] = await as<{ b: string }>(ADMIN, "select b_part_pnc_depenses_celaviv b from vue_solde");
    expect(Number(s.b)).toBe(40);
  });

  it("refuse un règlement en lecture seule, avant la facture, sur un brouillon ou sans dépense", async () => {
    await expect(as(LECTEUR, "select regler_depenses_piece($1, '2026-12-20')", [PIECE])).rejects.toThrow(/droits/);
    await expect(as(EDITEUR, "select regler_depenses_piece($1, '2026-12-01')", [PIECE])).rejects.toThrow(/précéder/);
    const autre = "22222222-2222-4222-8222-222222222222";
    await as(EDITEUR, "insert into pieces (id, titre, total, lignes) values ($1, 'Autre', 10, $2)", [autre, JSON.stringify([{ type: "dossier", id: dossier, montant: 10 }])]);
    await expect(as(EDITEUR, "select regler_depenses_piece($1, '2026-12-20')", [autre])).rejects.toThrow(/émise/);
    await as(EDITEUR, "select enregistrer_piece_emise($1, 'CEL-2026-0002', '2026-12-09')", [autre]);
    await expect(as(EDITEUR, "select regler_depenses_piece($1, '2026-12-20')", [autre])).rejects.toThrow(/aucune dépense/);
    await expect(as(EDITEUR, "update pieces set depenses_reglees_le = '2026-12-20' where id = $1", [PIECE])).rejects.toThrow(/permission/);
  });

  it("une facture dont les dépenses sont réglées ne s'annule pas par un avoir", async () => {
    await as(EDITEUR, "select regler_depenses_piece($1, '2026-12-20')", [PIECE]);
    await expect(as(EDITEUR, "select enregistrer_piece_annulee($1, 'AV-2026-0001')", [PIECE])).rejects.toThrow(/marquées réglées/);
    await as(EDITEUR, "select regler_depenses_piece($1, null)", [PIECE]);
    await as(EDITEUR, "select noter_paiement_depenses($1, gen_random_uuid(), '2026-12-20')", [PIECE]);
    await expect(as(EDITEUR, "select enregistrer_piece_annulee($1, 'AV-2026-0001')", [PIECE])).rejects.toThrow(/marquées réglées/); // encaissement encore déclaré au service
    await as(EDITEUR, "select noter_paiement_depenses($1, null, null)", [PIECE]);
    await as(EDITEUR, "select enregistrer_piece_annulee($1, 'AV-2026-0001')", [PIECE]);
  });

  it("garde la trace de l'envoi et compte les relances", async () => {
    await as(EDITEUR, "select noter_envoi_piece($1, false)", [PIECE]);
    await as(EDITEUR, "select noter_envoi_piece($1, true)", [PIECE]);
    await as(EDITEUR, "select noter_envoi_piece($1, true)", [PIECE]);
    const [p] = await as<{ envoyee: boolean; relances: number; relancee: boolean }>(ADMIN, "select envoyee_le is not null envoyee, relances, relancee_le is not null relancee from pieces where id = $1", [PIECE]);
    expect(p).toEqual({ envoyee: true, relances: 2, relancee: true });
    await expect(as(LECTEUR, "select noter_envoi_piece($1, false)", [PIECE])).rejects.toThrow(/droits/);
  });

  it("les destinataires s'enregistrent par un éditeur, pas par un lecteur", async () => {
    await as(EDITEUR, "insert into reglages (cle, valeur) values ('facture_email', 'compta@exemple.fr') on conflict (cle) do update set valeur = excluded.valeur");
    await as(EDITEUR, "insert into reglages (cle, valeur) values ('facture_email', 'autre@exemple.fr') on conflict (cle) do update set valeur = excluded.valeur");
    const r = await as(LECTEUR, "select valeur from reglages where cle = 'facture_email'");
    expect(r).toEqual([{ valeur: "autre@exemple.fr" }]);
    await expect(as(LECTEUR, "update reglages set valeur = 'x' where cle = 'facture_email' returning cle")).resolves.toEqual([]);
    await expect(as(LECTEUR, "insert into reglages (cle, valeur) values ('autre', 'x')")).rejects.toThrow();
  });

  it("les migrations de la facturation se relancent sans erreur ni perte", async () => {
    await as(EDITEUR, "select regler_depenses_piece($1, '2026-12-20')", [PIECE]);
    await db.query(read("supabase/migrations/20261209000100_facturation_avoirs.sql"));
    await db.query(read("supabase/migrations/20261209000200_facturation_suivi.sql"));
    await db.query(read("supabase/migrations/20261209000100_facturation_avoirs.sql"));
    await db.query(read("supabase/migrations/20261209000200_facturation_suivi.sql"));
    const [p] = await as(ADMIN, "select statut, echeance::text, depenses_reglees_le::text from pieces where id = $1", [PIECE]);
    expect(p).toEqual({ statut: "emise", echeance: "2027-01-08", depenses_reglees_le: "2026-12-20" });
    await expect(as(EDITEUR, "select enregistrer_piece_annulee($1, 'AV-2026-0001')", [PIECE])).rejects.toThrow(/marquées réglées/);
  });
});

describe("versement qui règle aussi les dépenses refacturées", () => {
  const soldes = async () => {
    const [s] = await as<Record<string, string>>(ADMIN, "select a_restes_dus a, b_part_pnc_depenses_celaviv b, d_versements_pnc d, solde from vue_solde");
    return [s.a, s.b, s.d, s.solde].map(Number);
  };
  const verser = async (montant: number, factures: string[], pieces: string[]) =>
    (await as<{ id: string }>(EDITEUR, "select enregistrer_versement('2026-12-20', 'PNC', $1, 'virement', $2::uuid[], $3::uuid[]) id", [montant, factures, pieces]))[0].id;
  let facture: string;

  beforeEach(async () => {
    await db.query(read("supabase/migrations/20261231000000_versement_depenses.sql")); // relançable
    await as(EDITEUR, "select enregistrer_piece_emise($1, 'CEL-2026-0001', '2026-12-09', '2027-01-08')", [PIECE]);
    [{ id: facture }] = await as<{ id: string }>(ADMIN, "select id from factures where piece_id = $1", [PIECE]);
  });

  it("un seul virement pour toute la facture met le solde à zéro, sans double déduction", async () => {
    const v = await verser(1150, [facture], [PIECE]);
    expect(await soldes()).toEqual([0, 0, 0, 0]);
    const [p] = await as(ADMIN, "select depenses_reglees_le::text le, depenses_versement_id v from pieces where id = $1", [PIECE]);
    expect(p).toEqual({ le: "2026-12-20", v });
    const [w] = await as<Record<string, string>>(ADMIN, "select affecte, libre, depenses_affectees, nb_factures from vue_versements");
    expect(Object.values(w).map(Number)).toEqual([1150, 0, 150, 1]);
  });

  it("un versement déjà enregistré règle les dépenses après coup", async () => {
    const v = await verser(1150, [facture], []);
    expect(await soldes()).toEqual([0, 150, 150, 0]);
    await as(EDITEUR, "select regler_depenses_par_versement($1, $2)", [PIECE, v]);
    expect(await soldes()).toEqual([0, 0, 0, 0]);
    await expect(as(EDITEUR, "select regler_depenses_par_versement($1, $2)", [PIECE, v])).rejects.toThrow(/déjà réglées/);
  });

  it("refuse tout si le versement ne couvre pas l'ensemble, vient de CELAVIV ou en lecture seule", async () => {
    await expect(verser(1149.99, [facture], [PIECE])).rejects.toThrow(/ne couvre pas/);
    expect(await as(ADMIN, "select id from versements")).toHaveLength(0);
    expect(await soldes()).toEqual([1000, 150, 0, 1150]);
    await expect(as(EDITEUR, "select enregistrer_versement('2026-12-20', 'CELAVIV', 500, null, '{}', array[$1]::uuid[])", [PIECE])).rejects.toThrow(/GROUPE PNC/);
    const v = await verser(150, [], []);
    await expect(as(LECTEUR, "select regler_depenses_par_versement($1, $2)", [PIECE, v])).rejects.toThrow(/droits/);
    await as(EDITEUR, "select regler_depenses_par_versement($1, $2)", [PIECE, v]);
    // La place prise par les dépenses n'est plus disponible pour une facture.
    await expect(as(EDITEUR, "update factures set payee = true, versement_id = $1 where id = $2", [v, facture])).rejects.toThrow(/ne couvre pas/);
  });

  it("le versement ne se supprime ni ne se réduit tant qu'il règle les dépenses", async () => {
    const v = await verser(150, [], [PIECE]);
    await expect(as(ADMIN, "update versements set supprime_le = now() where id = $1", [v])).rejects.toThrow(/détachez/);
    await expect(as(ADMIN, "update versements set montant = 100 where id = $1", [v])).rejects.toThrow(/détachez/);
    await as(EDITEUR, "select regler_depenses_piece($1, null)", [PIECE]);
    await as(ADMIN, "update versements set supprime_le = now() where id = $1", [v]);
    expect(await soldes()).toEqual([1000, 150, 0, 1150]);
  });

  it("un versement reçu avant la facture la règle à la date de la facture", async () => {
    const [{ id }] = await as<{ id: string }>(EDITEUR, "insert into versements (de, montant, date) values ('PNC', 150, '2026-12-01') returning id");
    await as(EDITEUR, "select regler_depenses_par_versement($1, $2)", [PIECE, id]);
    const [p] = await as(ADMIN, "select depenses_reglees_le::text le from pieces where id = $1", [PIECE]);
    expect(p.le).toBe("2026-12-09");
  });
});

describe("pièces jointes", () => {
  const ligne = (type: string, cible: string, chemin: string) => ["insert into pieces_jointes (type, cible, nom, chemin, taille, mime) values ($1, $2, 'releve.pdf', $3, 1200, 'application/pdf') returning id", [type, cible, chemin]] as [string, string[]];

  it("un éditeur joint un fichier, tout le monde le voit, un lecteur ne joint rien", async () => {
    await as(EDITEUR, ...ligne("depense", depense, `depense/${depense}/a-releve.pdf`));
    expect(await as(LECTEUR, "select nom, taille from pieces_jointes")).toEqual([{ nom: "releve.pdf", taille: 1200 }]);
    await expect(as(LECTEUR, ...ligne("depense", depense, `depense/${depense}/b-releve.pdf`))).rejects.toThrow(/row-level/);
  });

  it("refuse un chemin qui désigne le fichier d'une autre cible, un type inconnu ou un fichier trop gros", async () => {
    await expect(as(EDITEUR, ...ligne("depense", depense, `versement/${depense}/a.pdf`))).rejects.toThrow(/row-level/);
    await expect(as(EDITEUR, ...ligne("depense", depense, `depense/${dossier}/a.pdf`))).rejects.toThrow(/row-level/);
    await expect(as(EDITEUR, ...ligne("autre", depense, `autre/${depense}/a.pdf`))).rejects.toThrow(/check/);
    await expect(as(EDITEUR, "insert into pieces_jointes (type, cible, nom, chemin, taille) values ('depense', $1, 'gros.pdf', $2, 10485761)", [depense, `depense/${depense}/gros.pdf`])).rejects.toThrow(/check/);
  });

  it("chacun retire ce qu'il a joint, un administrateur retire tout", async () => {
    const [{ id }] = await as<{ id: string }>(ADMIN, ...ligne("depense", depense, `depense/${depense}/a.pdf`));
    expect(await as(EDITEUR, "delete from pieces_jointes where id = $1 returning id", [id])).toEqual([]);
    expect(await as(LECTEUR, "delete from pieces_jointes where id = $1 returning id", [id])).toEqual([]);
    expect(await as(ADMIN, "delete from pieces_jointes where id = $1 returning id", [id])).toHaveLength(1);
    const [{ id: mien }] = await as<{ id: string }>(EDITEUR, ...ligne("depense", depense, `depense/${depense}/b.pdf`));
    expect(await as(EDITEUR, "delete from pieces_jointes where id = $1 returning id", [mien])).toHaveLength(1);
  });

  it("la migration se relance sans erreur", async () => {
    await db.query(read("supabase/migrations/20261209000300_pieces_jointes.sql"));
  });

  it("le badge du compte montre les initiales", async () => {
    const { initiales } = await import("../src/lib/format");
    expect([initiales("Tobias Demri"), initiales("  hayim  "), initiales("Jean de la Tour"), initiales("")]).toEqual(["TD", "H", "JD", "?"]);
  });

  it("le nom rangé dans le stockage ne garde que des caractères sûrs", async () => {
    const { nomSur } = await import("../src/lib/format");
    expect(nomSur("Relevé de compte (déc.) №3.PDF")).toBe("Releve-de-compte-dec.-3.PDF");
    expect(nomSur("../../etc/passwd")).toBe("..-..-etc-passwd");
    expect(nomSur("???")).toBe("fichier");
  });
});

describe("lien public et messages d'envoi", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("le jeton est propre à chaque facture et à la clé du service", async () => {
    vi.stubEnv("FACTURATION_URL", "https://facturation.test");
    vi.stubEnv("FACTURATION_API_KEY", "fc_test");
    const f = await import("../src/lib/facturation");
    const j = f.jetonPdf(PIECE);
    expect(j).toMatch(/^[\w-]{32}$/);
    expect(f.jetonValide(PIECE, j)).toBe(true);
    expect(f.jetonValide("22222222-2222-4222-8222-222222222222", j)).toBe(false);
    expect(f.jetonValide(PIECE, j.slice(0, 31))).toBe(false);
    expect(f.jetonValide(PIECE, "")).toBe(false);
    vi.stubEnv("FACTURATION_API_KEY", "fc_autre");
    expect(f.jetonValide(PIECE, j)).toBe(false);
    vi.stubEnv("FACTURATION_API_KEY", "");
    expect(f.jetonValide(PIECE, j)).toBe(false);
  });
});

describe("client du service de facturation", () => {
  const appels: { url: string; init: RequestInit }[] = [];
  beforeEach(() => {
    appels.length = 0;
    vi.stubEnv("FACTURATION_URL", "https://facturation.test/");
    vi.stubEnv("FACTURATION_API_KEY", "fc_test");
    vi.stubGlobal("fetch", async (u: string, init: RequestInit) => {
      appels.push({ url: u, init });
      const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
      if (u.endsWith("/issuers")) return json({ data: [{ id: "i1", name: "Celaviv", ready: true, missing: [] }, { id: "i2", name: "Mazone", ready: true, missing: [] }] });
      if (u.includes("/customers?")) return json({ data: [{ id: "c0", name: "GROUPE PNC FINANCE" }, { id: "c1", name: "GROUPE PNC" }] });
      if (u.endsWith("/documents")) return json({ id: "d1", status: "draft", number: null, issue_date: null, total_gross: "1150.00" }, 201);
      if (u.endsWith("/payments")) return json({ payment: { id: "p1" } }, 201);
      if (u.endsWith("/payments/absent")) return json({ error: { code: "NOT_FOUND", message: "Encaissement introuvable." } }, 404);
      return json({ error: { code: "INVALID_BODY", message: "Corps de requête invalide.", details: ["lines : requis"] } }, 422);
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("crée un brouillon pour CELAVIV et GROUPE PNC, montants toutes taxes comprises", async () => {
    const f = await import("../src/lib/facturation");
    const doc = await f.creerBrouillon({ titre: "Novembre", lignes: [{ description: "Dossier A", unit_price: "1000.00", source_ref: "dossier:x" }], cleUnique: "k1" });
    expect(doc.id).toBe("d1");
    const post = appels.find((a) => a.url === "https://facturation.test/api/v1/documents")!;
    const corps = JSON.parse(String(post.init.body));
    expect(corps).toMatchObject({ issuer_id: "i1", customer_id: "c1", prices_include_tax: true, currency: "EUR", idempotency_key: "k1" });
    expect(corps.issue).toBeUndefined(); // un brouillon : l'émission est une étape à part
    expect((post.init.headers as Record<string, string>).authorization).toBe("Bearer fc_test");
  });

  it("déclare un paiement affecté à la seule facture visée", async () => {
    const f = await import("../src/lib/facturation");
    expect(await f.declarerPaiement({ document: "d1", montant: 1000, date: "2026-12-10", cleUnique: "k2", reference: "facture:f1" })).toBe("p1");
    const corps = JSON.parse(String(appels.at(-1)!.init.body));
    expect(corps).toMatchObject({ amount: "1000.00", paid_on: "2026-12-10", auto_allocate: false, idempotency_key: "k2", allocations: [{ document_id: "d1", amount: "1000.00" }] });
  });

  it("rend le message du service en cas de refus, et tolère un paiement déjà annulé", async () => {
    const f = await import("../src/lib/facturation");
    await expect(f.emettreDocument("d1")).rejects.toThrow("Corps de requête invalide. (lines : requis)");
    await expect(f.annulerPaiement("absent")).resolves.toBeUndefined();
  });

  it("refuse d'appeler tant que le service n'est pas relié", async () => {
    vi.stubEnv("FACTURATION_API_KEY", "");
    const f = await import("../src/lib/facturation");
    expect(f.configure()).toBe(false);
    await expect(f.lireDocument("d1")).rejects.toThrow(/pas encore relié/);
    expect(appels).toHaveLength(0);
  });
});
