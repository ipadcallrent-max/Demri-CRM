import { McpServer } from "@modelcontextprotocol/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import * as z from "zod/v4";
import { abandonner, aFacturer, emettre, preparer, synchroniserPaiements, type Retour } from "@/app/(app)/facturation/actions";
import { messageErreur, moitie, statut as libelleStatut } from "../format";
import { CATEGORIES, partDepenses, type Depense, type Dossier, type Facture, type Piece, type Profil, type Solde, type Versement } from "../types";
import { contexteMcp } from "./contexte";

const montant = z.union([z.number(), z.string().regex(/^\d+([.,]\d{1,2})?$/)]).describe("Montant en euros TTC, par exemple 1250 ou \"1250,50\"");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Date AAAA-MM-JJ");
const id = z.string().uuid();
const societe = z.enum(["CELAVIV", "PNC"]).describe("CELAVIV ou PNC (GROUPE PNC)");
const statut = z.enum(["en_cours", "termine", "paye", "annule"]).describe("en_cours, termine, paye ou annule");

const euros = (m: number | string) => Math.round(Number(String(m).replace(",", ".")) * 100) / 100;
const NOMS = { CELAVIV: "CELAVIV", PNC: "GROUPE PNC" } as const;

type Result = { content: { type: "text"; text: string }[]; isError?: boolean };
const ok = (data: unknown): Result => ({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
const refus = (message: string): Result => ({ content: [{ type: "text", text: JSON.stringify({ erreur: message }, null, 2) }], isError: true });

class Refus extends Error {}
const verifier = <T,>(r: { data: T | null; error: { message?: string; code?: string } | null }): T => {
  if (r.error) throw new Refus(messageErreur(r.error));
  if (r.data === null) throw new Refus("Introuvable.");
  return r.data;
};
const retour = (r: Retour) => {
  if (!r.ok) throw new Refus(r.message);
  return r;
};

const LECTURE = { readOnlyHint: true, openWorldHint: false } as const;
const ECRITURE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

/**
 * Le serveur MCP de Demri, pour un compte : chaque outil passe par la base avec les droits de ce compte
 * (RLS), et chaque modification est inscrite au journal à son nom, comme depuis l'écran.
 */
export function buildServer(db: SupabaseClient, moi: Pick<Profil, "id" | "nom" | "role" | "societe">, origin: string): McpServer {
  const server = new McpServer(
    { name: "demri-crm", version: "1.0.0" },
    {
      instructions:
        "Suivi financier entre CELAVIV (réalise les dossiers) et GROUPE PNC (les paie). Solde = A + B − C − D + E : " +
        "A restes dus des dossiers, B moitié des dépenses payées par CELAVIV, C moitié des dépenses payées par GROUPE PNC, " +
        "D versements de GROUPE PNC non affectés à une facture, E versements de CELAVIV à GROUPE PNC. Un solde positif = GROUPE PNC doit à CELAVIV. " +
        "Montants en euros TTC. Les droits sont ceux du compte qui a créé le lien : un compte en lecture seule ne peut rien modifier. " +
        "Avant toute écriture, résumez à l'utilisateur ce qui va être enregistré et attendez son accord. " +
        "Une facture officielle (CELAVIV à GROUPE PNC) se fait en deux temps : preparer_facture (brouillon, rien n'est émis), puis emettre_facture après accord explicite ; l'émission est définitive. " +
        "Commencez par lister_dossiers ou solde pour obtenir les identifiants.",
    },
  );
  const peutEcrire = moi.role === "admin" || moi.role === "editeur";

  const outil = (ecrit: boolean, fn: () => Promise<unknown>) => async (): Promise<Result> => {
    if (ecrit && !peutEcrire) return refus("Votre compte Demri est en lecture seule : cette action n'est pas permise.");
    try {
      return ok(await contexteMcp.run({ db, role: moi.role, userId: moi.id }, fn));
    } catch (e) {
      if (e instanceof Refus) return refus(e.message);
      console.error("mcp", e);
      return refus("Erreur inattendue de Demri, réessayez.");
    }
  };

  /** Une facture marquée payée est reportée au service de facturation, comme à l'écran. */
  const reporter = async () => {
    const r = await synchroniserPaiements();
    return r.ok ? r.message || undefined : `Attention : ${r.message} Le report se refera à la prochaine ouverture de Demri.`;
  };

  // --- Lecture ----------------------------------------------------------------------------

  server.registerTool(
    "qui_suis_je",
    { description: "Le compte Demri utilisé par ce connecteur : nom, société et droits.", inputSchema: z.object({}), annotations: LECTURE },
    () => outil(false, async () => ({ nom: moi.nom, societe: NOMS[moi.societe], role: { admin: "Administrateur", editeur: "Éditeur", lecture: "Lecture seule" }[moi.role], peut_modifier: peutEcrire, appli: origin }))(),
  );

  server.registerTool(
    "solde",
    { description: "Le solde entre CELAVIV et GROUPE PNC, avec son détail A, B, C, D, E et les totaux de dépenses.", inputSchema: z.object({}), annotations: LECTURE },
    () =>
      outil(false, async () => {
        const s = verifier(await db.from("vue_solde").select("*").single<Solde>());
        const v = Number(s.solde);
        return {
          solde: v,
          lecture: v > 0 ? `GROUPE PNC doit ${v.toFixed(2)} € à CELAVIV` : v < 0 ? `CELAVIV doit ${(-v).toFixed(2)} € à GROUPE PNC` : "Les comptes sont à zéro",
          detail: {
            A_restes_dus_dossiers: s.a_restes_dus,
            B_moitie_depenses_payees_par_celaviv_encore_dues: s.b_part_pnc_depenses_celaviv,
            C_moitie_depenses_payees_par_pnc: s.c_part_celaviv_depenses_pnc,
            D_versements_pnc_non_affectes: s.d_versements_pnc,
            E_versements_celaviv: s.e_versements_celaviv,
          },
          depenses: { total: s.depenses_total, payees_par_celaviv: s.depenses_celaviv, payees_par_pnc: s.depenses_pnc },
        };
      })(),
  );

  server.registerTool(
    "lister_dossiers",
    {
      description: "Liste les dossiers avec leur montant, ce qui est facturé, encaissé et le reste dû. Filtres facultatifs : nom du client, statut, seulement ceux qui ont un reste dû.",
      inputSchema: z.object({
        client: z.string().optional().describe("Nom du client ou une partie"),
        statut: statut.optional(),
        avec_reste_du: z.boolean().optional().describe("true : seulement les dossiers dont il reste quelque chose à encaisser"),
      }),
      annotations: LECTURE,
    },
    ({ client, statut: st, avec_reste_du }) =>
      outil(false, async () => {
        let q = db.from("vue_dossiers").select("*").order("cree_le", { ascending: false }).limit(200);
        if (client) q = q.ilike("client", `%${client.replace(/[%_]/g, "")}%`);
        if (st) q = q.eq("statut", st);
        if (avec_reste_du) q = q.gt("reste_du", 0).neq("statut", "annule");
        const l = verifier(await q.returns<Dossier[]>()) ?? [];
        return l.map((d) => ({ dossier_id: d.id, client: d.client, statut: libelleStatut(d.statut), montant: d.montant, facture: d.facture, encaisse: d.encaisse, reste_du: d.reste_du, nb_factures: d.nb_factures, note: d.note, cree_le: d.cree_le.slice(0, 10) }));
      })(),
  );

  server.registerTool(
    "voir_dossier",
    { description: "Le détail d'un dossier : montants, factures (payées ou non, versement qui les a réglées) et pièces jointes.", inputSchema: z.object({ dossier_id: id }), annotations: LECTURE },
    ({ dossier_id }) =>
      outil(false, async () => {
        const r = await db.from("vue_dossiers").select("*").eq("id", dossier_id).maybeSingle<Dossier>();
        if (r.error) throw new Refus(messageErreur(r.error));
        const d = r.data;
        if (!d) throw new Refus("Dossier introuvable.");
        const f = verifier(await db.from("factures").select("*").eq("dossier_id", dossier_id).is("supprime_le", null).order("date").returns<Facture[]>()) ?? [];
        const pj = f.length ? (verifier(await db.from("pieces_jointes").select("cible, nom").eq("type", "facture").in("cible", f.map((x) => x.id))) ?? []) : [];
        return {
          dossier_id: d.id, client: d.client, statut: libelleStatut(d.statut), montant: d.montant, facture: d.facture, encaisse: d.encaisse, reste_du: d.reste_du, note: d.note,
          factures: f.map((x) => ({ facture_id: x.id, numero: x.numero, montant: x.montant, date: x.date, payee: x.payee, date_paiement: x.date_paiement, versement_id: x.versement_id, facture_officielle: !!x.piece_id, pieces_jointes: pj.filter((p) => p.cible === x.id).map((p) => p.nom) })),
          lien: `${origin}/dossiers/${d.id}`,
        };
      })(),
  );

  server.registerTool(
    "lister_depenses",
    {
      description: "Liste les dépenses communes (partagées 50 / 50), avec qui les a payées et si elles ont été refacturées.",
      inputSchema: z.object({ du: date.optional(), au: date.optional(), paye_par: societe.optional(), categorie: z.enum(CATEGORIES).optional(), recherche: z.string().optional().describe("Mot du libellé") }),
      annotations: LECTURE,
    },
    ({ du, au, paye_par, categorie, recherche }) =>
      outil(false, async () => {
        let q = db.from("depenses").select("*").is("supprime_le", null).order("date", { ascending: false }).limit(300);
        if (du) q = q.gte("date", du);
        if (au) q = q.lte("date", au);
        if (paye_par) q = q.eq("paye_par", paye_par);
        if (categorie) q = q.eq("categorie", categorie);
        if (recherche) q = q.ilike("libelle", `%${recherche.replace(/[%_]/g, "")}%`);
        const l = verifier(await q.returns<Depense[]>()) ?? [];
        return { nombre: l.length, total: Math.round(l.reduce((s, d) => s + Number(d.montant) * 100, 0)) / 100, depenses: l.map((d) => ({ depense_id: d.id, date: d.date, categorie: d.categorie, libelle: d.libelle, montant: d.montant, paye_par: NOMS[d.paye_par], refacturee: !!d.piece_id })) };
      })(),
  );

  server.registerTool(
    "lister_versements",
    {
      description: "Liste les versements entre les deux sociétés (règlements), avec la part affectée à des factures et la part libre.",
      inputSchema: z.object({ du: date.optional(), au: date.optional(), de: societe.optional().describe("Société qui a versé") }),
      annotations: LECTURE,
    },
    ({ du, au, de }) =>
      outil(false, async () => {
        let q = db.from("vue_versements").select("*").order("date", { ascending: false }).limit(300);
        if (du) q = q.gte("date", du);
        if (au) q = q.lte("date", au);
        if (de) q = q.eq("de", de);
        const l = verifier(await q.returns<Versement[]>()) ?? [];
        return l.map((v) => ({ versement_id: v.id, date: v.date, de: NOMS[v.de], vers: v.de === "PNC" ? "CELAVIV" : "GROUPE PNC", montant: v.montant, affecte_a_des_factures: v.affecte, libre: v.libre, nb_factures: v.nb_factures, note: v.note }));
      })(),
  );

  server.registerTool(
    "lister_factures_a_regler",
    { description: "Ce que GROUPE PNC n'a pas encore payé sur les factures : les factures de dossiers et, pour chaque facture officielle, sa part de dépenses refacturées (à donner à enregistrer_versement pour les régler).", inputSchema: z.object({}), annotations: LECTURE },
    () =>
      outil(false, async () => {
        const l = verifier(await db.from("factures").select("*, dossiers!inner(client, statut, supprime_le)").is("supprime_le", null).eq("payee", false).is("dossiers.supprime_le", null).neq("dossiers.statut", "annule").order("date").returns<(Facture & { dossiers: { client: string } })[]>()) ?? [];
        const p = (verifier(await db.from("pieces").select("*").eq("statut", "emise").is("depenses_reglees_le", null).order("date").returns<Piece[]>()) ?? []).map((x) => ({ x, part: partDepenses(x) })).filter((x) => x.part > 0);
        return { total: Math.round(l.reduce((s, f) => s + Number(f.montant) * 100, 0) + p.reduce((s, x) => s + x.part * 100, 0)) / 100, depenses_refacturees: p.map(({ x, part }) => ({ piece_id: x.id, numero: x.numero, part_depenses: part, date: x.date })), factures: l.map((f) => ({ facture_id: f.id, numero: f.numero, client: f.dossiers.client, dossier_id: f.dossier_id, montant: f.montant, date: f.date })) };
      })(),
  );

  server.registerTool(
    "lister_factures_officielles",
    { description: "Les factures officielles de CELAVIV à GROUPE PNC (émises par le service de facturation) : numéro, date, total, part de dépenses, état, brouillons en cours.", inputSchema: z.object({}), annotations: LECTURE },
    () =>
      outil(false, async () => {
        const l = verifier(await db.from("pieces").select("*").order("cree_le", { ascending: false }).limit(200).returns<Piece[]>()) ?? [];
        return l.map((p) => ({
          piece_id: p.id, etat: { brouillon: "Brouillon (non émis)", emise: "Émise", annulee: `Annulée par l'avoir ${p.avoir_numero}` }[p.statut], numero: p.numero, date: p.date, echeance: p.echeance, titre: p.titre, total: p.total,
          part_depenses: partDepenses(p), depenses_reglees_le: p.depenses_reglees_le, envoyee_le: p.envoyee_le?.slice(0, 10) ?? null, relances: p.relances,
          lien: p.statut === "brouillon" ? `${origin}/facturation` : `${origin}/facturation/${p.id}/pdf`,
        }));
      })(),
  );

  server.registerTool(
    "journal",
    { description: "Les dernières actions enregistrées dans Demri (qui a fait quoi, quand).", inputSchema: z.object({ nombre: z.number().int().min(1).max(200).optional().describe("30 par défaut") }), annotations: LECTURE },
    ({ nombre }) =>
      outil(false, async () => {
        const [j, p] = await Promise.all([db.from("journal").select("le, utilisateur, description").order("le", { ascending: false }).limit(nombre ?? 30), db.from("profils").select("id, nom")]);
        const noms = new Map(((verifier(p) ?? []) as { id: string; nom: string }[]).map((x) => [x.id, x.nom]));
        return ((verifier(j) ?? []) as { le: string; utilisateur: string | null; description: string }[]).map((x) => ({ le: x.le, par: x.utilisateur ? (noms.get(x.utilisateur) ?? "?") : "système", action: x.description }));
      })(),
  );

  // --- Écriture ---------------------------------------------------------------------------

  server.registerTool(
    "creer_dossier",
    { description: "Crée un dossier (client et montant à facturer à GROUPE PNC).", inputSchema: z.object({ client: z.string().min(1).max(200), montant, note: z.string().max(2000).optional(), statut: statut.optional().describe("en_cours par défaut") }), annotations: ECRITURE },
    ({ client, montant: m, note, statut: st }) =>
      outil(true, async () => {
        const d = verifier(await db.from("dossiers").insert({ client: client.trim(), montant: euros(m), note: note?.trim() || null, statut: st ?? "en_cours" }).select("id").single<{ id: string }>());
        return { cree: true, dossier_id: d.id, lien: `${origin}/dossiers/${d.id}` };
      })(),
  );

  server.registerTool(
    "modifier_dossier",
    {
      description: "Modifie un dossier : client, montant, statut (en cours, terminé, payé, annulé) ou note. Seuls les champs donnés changent.",
      inputSchema: z.object({ dossier_id: id, client: z.string().min(1).max(200).optional(), montant: montant.optional(), statut: statut.optional(), note: z.string().max(2000).optional().describe("Chaîne vide pour effacer la note") }),
      annotations: ECRITURE,
    },
    ({ dossier_id, client, montant: m, statut: st, note }) =>
      outil(true, async () => {
        const row: Record<string, unknown> = {};
        if (client !== undefined) row.client = client.trim();
        if (m !== undefined) row.montant = euros(m);
        if (st !== undefined) row.statut = st;
        if (note !== undefined) row.note = note.trim() || null;
        if (!Object.keys(row).length) throw new Refus("Rien à modifier.");
        const l = verifier(await db.from("dossiers").update(row).eq("id", dossier_id).is("supprime_le", null).select("id")) ?? [];
        if (!l.length) throw new Refus("Dossier introuvable ou modification refusée.");
        return { modifie: true, dossier_id, lien: `${origin}/dossiers/${dossier_id}` };
      })(),
  );

  server.registerTool(
    "ajouter_facture",
    {
      description: "Ajoute une facture à un dossier (numéro, montant, date), payée ou non. Pour une facture réglée par un versement de GROUPE PNC, préférez enregistrer_versement avec la liste des factures.",
      inputSchema: z.object({ dossier_id: id, numero: z.string().min(1).max(60), montant, date: date.optional().describe("Aujourd'hui par défaut"), payee: z.boolean().optional(), date_paiement: date.optional() }),
      annotations: ECRITURE,
    },
    ({ dossier_id, numero, montant: m, date: d, payee, date_paiement }) =>
      outil(true, async () => {
        const auj = new Date().toISOString().slice(0, 10);
        const f = verifier(await db.from("factures").insert({ dossier_id, numero: numero.trim(), montant: euros(m), date: d ?? auj, payee: !!payee, date_paiement: payee ? (date_paiement ?? d ?? auj) : null }).select("id").single<{ id: string }>());
        return { cree: true, facture_id: f.id, report_facturation: payee ? await reporter() : undefined };
      })(),
  );

  server.registerTool(
    "ajouter_depense",
    {
      description: "Enregistre une dépense commune, partagée 50 / 50 entre CELAVIV et GROUPE PNC.",
      inputSchema: z.object({ libelle: z.string().min(1).max(300), montant, paye_par: societe, categorie: z.enum(CATEGORIES).optional().describe("Autre par défaut"), date: date.optional().describe("Aujourd'hui par défaut") }),
      annotations: ECRITURE,
    },
    ({ libelle, montant: m, paye_par, categorie, date: d }) =>
      outil(true, async () => {
        const x = verifier(await db.from("depenses").insert({ libelle: libelle.trim(), montant: euros(m), paye_par, categorie: categorie ?? "Autre", date: d ?? new Date().toISOString().slice(0, 10) }).select("id").single<{ id: string }>());
        return { cree: true, depense_id: x.id, part_de_l_autre_societe: moitie(euros(m)) };
      })(),
  );

  server.registerTool(
    "enregistrer_versement",
    {
      description:
        "Enregistre un versement (règlement) d'une société à l'autre. Un versement de GROUPE PNC peut régler d'un coup plusieurs factures de dossiers (factures, voir lister_factures_a_regler) : " +
        "et les parts de dépenses de factures officielles (depenses_refacturees) : elles passent à payées et seule la part non affectée compte comme versement libre dans le solde.",
      inputSchema: z.object({ de: societe.describe("Société qui verse"), montant, date: date.optional().describe("Aujourd'hui par défaut"), note: z.string().max(500).optional(), factures: z.array(id).optional().describe("Identifiants des factures réglées (versement de GROUPE PNC seulement)"), depenses_refacturees: z.array(id).optional().describe("piece_id des factures officielles dont ce versement règle la part de dépenses (versement de GROUPE PNC seulement)") }),
      annotations: ECRITURE,
    },
    ({ de, montant: m, date: d, note, factures, depenses_refacturees: parts }) =>
      outil(true, async () => {
        const v = verifier(await db.rpc("enregistrer_versement", { p_date: d ?? null, p_de: de, p_montant: euros(m), p_note: note ?? "", p_factures: factures ?? [], ...(parts?.length ? { p_pieces: parts } : {}) }));
        return { cree: true, versement_id: v, factures_reglees: factures?.length ?? 0, depenses_reglees: parts?.length ?? 0, report_facturation: factures?.length || parts?.length ? await reporter() : undefined, lien: `${origin}/reglements` };
      })(),
  );

  // --- Factures officielles (service de facturation) ---------------------------------------

  server.registerTool(
    "a_facturer",
    { description: "Ce qui peut entrer dans une facture officielle de CELAVIV à GROUPE PNC : dossiers avec un reste à facturer, et moitié des dépenses payées par CELAVIV pas encore refacturées.", inputSchema: z.object({}), annotations: LECTURE },
    () =>
      outil(false, async () => {
        const r = await aFacturer();
        if (!r.ok) throw new Refus(r.message);
        return r.donnees;
      })(),
  );

  server.registerTool(
    "preparer_facture",
    {
      description:
        "Prépare le BROUILLON d'une facture officielle de CELAVIV à GROUPE PNC dans le service de facturation, avec des dossiers et/ou des dépenses (identifiants de a_facturer). RIEN N'EST ÉMIS. " +
        "Montrez l'aperçu (lignes, total, lien PDF) à l'utilisateur ; n'appelez emettre_facture qu'après son accord explicite.",
      inputSchema: z.object({ titre: z.string().max(300).describe("Objet de la facture"), dossiers: z.array(id).optional(), depenses: z.array(id).optional(), mois: z.string().regex(/^\d{4}-\d{2}$/).optional().describe("Facture mensuelle : mois AAAA-MM (période du 1er au dernier jour)") }),
      annotations: ECRITURE,
    },
    ({ titre, dossiers, depenses, mois }) =>
      outil(true, async () => {
        const r = retour(await preparer({ titre, dossiers: dossiers ?? [], depenses: depenses ?? [], mois }));
        const p = verifier(await db.from("pieces").select("*").eq("id", r.id!).single<Piece>());
        return {
          rien_n_est_emis: true, brouillon_id: p.id, titre: p.titre, total_ttc: p.total, lignes: p.lignes.map((l) => ({ type: l.type, id: l.id, montant: l.montant })),
          apercu_pdf: `${origin}/facturation/${p.id}/pdf`,
          suite: "Montrez ce brouillon à l'utilisateur. Seulement après son accord explicite, appelez emettre_facture avec brouillon_id et confirme: true. Sinon, abandonner_brouillon.",
        };
      })(),
  );

  server.registerTool(
    "emettre_facture",
    {
      description: "ÉMET DÉFINITIVEMENT un brouillon préparé par preparer_facture : numéro légal attribué, irréversible (annulation par avoir seulement). Uniquement après accord explicite de l'utilisateur sur l'aperçu.",
      inputSchema: z.object({ brouillon_id: id, confirme: z.literal(true).describe("true : l'utilisateur a approuvé l'aperçu") }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    ({ brouillon_id }) =>
      outil(true, async () => {
        const r = retour(await emettre(brouillon_id));
        return { emise: true, message: r.message, pdf: `${origin}/facturation/${brouillon_id}/pdf` };
      })(),
  );

  server.registerTool(
    "abandonner_brouillon",
    { description: "Abandonne un brouillon de facture officielle non émis (rien n'avait été émis).", inputSchema: z.object({ brouillon_id: id }), annotations: ECRITURE },
    ({ brouillon_id }) => outil(true, async () => ({ message: retour(await abandonner(brouillon_id)).message }))(),
  );

  return server;
}
