import { McpServer } from "@modelcontextprotocol/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import * as z from "zod/v4";
import { CATEGORIES } from "../types";

type Result = { content: { type: "text"; text: string }[]; isError?: boolean };
const ok = (data: unknown): Result => ({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
const refuse = (message: string): Result => ({ content: [{ type: "text", text: JSON.stringify({ error: message }) }], isError: true });

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const limit = z.number().int().min(1).max(500).optional().describe("Nombre de lignes au plus (100 par défaut)");
/** Retire d'une recherche ce qui a un sens dans un filtre PostgREST. */
const clean = (s: string) => s.replace(/[%,()*\\]/g, " ").trim();

/**
 * Serveur MCP de Demri CRM, en lecture seule : le suivi financier entre CELAVIV (réalise les dossiers)
 * et GROUPE PNC (les paie). Les écritures restent dans l'application, où chaque geste est signé par son auteur.
 */
export function buildServer(db: SupabaseClient): McpServer {
  const server = new McpServer(
    { name: "demri-crm", version: "1.0.0" },
    {
      instructions:
        "Demri CRM : suivi financier entre CELAVIV (réalise les dossiers) et GROUPE PNC (les paie). Lecture seule. Montants en euros TTC. " +
        "Solde = A (restes dus des dossiers) + B (moitié des dépenses payées par CELAVIV, hors parts déjà réglées) − C (moitié des dépenses payées par PNC) " +
        "− D (versements de PNC non affectés à une facture) + E (versements de CELAVIV). Un solde positif : PNC doit à CELAVIV. " +
        "Commencez par get_solde pour la situation d'ensemble, puis list_dossiers pour le détail. " +
        "Les factures officielles (numéro, PDF) sont émises par le service de facturation ; list_factures_emises en donne le suivi côté Demri.",
    },
  );
  const run = async (fn: () => Promise<unknown>): Promise<Result> => {
    try {
      return ok(await fn());
    } catch (e) {
      console.error("mcp", e);
      return refuse((e as Error).message || "Erreur interne de Demri CRM.");
    }
  };
  const rows = async <T>(q: PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> => {
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data ?? [];
  };

  server.registerTool(
    "get_solde",
    { description: "Le solde entre CELAVIV et GROUPE PNC, avec ses cinq composantes (A à E) et le total des dépenses.", inputSchema: z.object({}) },
    () =>
      run(async () => {
        const [s] = await rows(db.from("vue_solde").select("*"));
        if (!s) throw new Error("Solde indisponible.");
        const v = s as Record<string, number>;
        return { ...v, lecture: Number(v.solde) >= 0 ? "GROUPE PNC doit ce montant à CELAVIV" : "CELAVIV doit ce montant (en valeur absolue) à GROUPE PNC" };
      }),
  );

  server.registerTool(
    "list_dossiers",
    {
      description: "Les dossiers, avec leur montant, ce qui est facturé, encaissé et ce qui reste dû. Filtres : statut, recherche sur le nom du client, seulement ceux qui ont un reste dû.",
      inputSchema: z.object({
        statut: z.enum(["en_cours", "termine", "paye", "annule"]).optional(),
        client: z.string().optional().describe("Nom du client ou une partie"),
        reste_du_seulement: z.boolean().optional(),
        limit,
      }),
    },
    (a) =>
      run(async () => {
        let q = db.from("vue_dossiers").select("id, client, statut, montant, facture, encaisse, reste_du, nb_factures, note, cree_le").is("supprime_le", null);
        if (a.statut) q = q.eq("statut", a.statut);
        if (a.client && clean(a.client)) q = q.ilike("client", `%${clean(a.client)}%`);
        if (a.reste_du_seulement) q = q.gt("reste_du", 0);
        return rows(q.order("cree_le", { ascending: false }).limit(a.limit ?? 100));
      }),
  );

  server.registerTool(
    "get_dossier",
    { description: "Un dossier et ses factures à GROUPE PNC (numéro, montant, date, payée ou non).", inputSchema: z.object({ dossier_id: z.string().uuid() }) },
    (a) =>
      run(async () => {
        const [d] = await rows(db.from("vue_dossiers").select("*").eq("id", a.dossier_id).is("supprime_le", null));
        if (!d) throw new Error("Dossier introuvable.");
        const factures = await rows(db.from("factures").select("id, numero, montant, date, payee, date_paiement, versement_id, piece_id").eq("dossier_id", a.dossier_id).is("supprime_le", null).order("date"));
        return { dossier: d, factures };
      }),
  );

  server.registerTool(
    "list_factures",
    {
      description: "Les factures des dossiers (lignes de suivi dans Demri), avec le client du dossier. Filtres : payée ou non, période.",
      inputSchema: z.object({ payee: z.boolean().optional(), du: date.optional(), au: date.optional(), limit }),
    },
    (a) =>
      run(async () => {
        let q = db.from("factures").select("id, numero, montant, date, payee, date_paiement, dossier_id, dossiers(client)").is("supprime_le", null);
        if (a.payee !== undefined) q = q.eq("payee", a.payee);
        if (a.du) q = q.gte("date", a.du);
        if (a.au) q = q.lte("date", a.au);
        return rows(q.order("date", { ascending: false }).limit(a.limit ?? 100));
      }),
  );

  server.registerTool(
    "list_versements",
    {
      description: "Les règlements (versements) entre les deux sociétés : date, qui a versé, montant, part affectée à des factures et part libre.",
      inputSchema: z.object({ de: z.enum(["CELAVIV", "PNC"]).optional().describe("Société qui a versé"), du: date.optional(), au: date.optional(), limit }),
    },
    (a) =>
      run(async () => {
        let q = db.from("vue_versements").select("id, date, de, montant, affecte, libre, nb_factures, note").is("supprime_le", null);
        if (a.de) q = q.eq("de", a.de);
        if (a.du) q = q.gte("date", a.du);
        if (a.au) q = q.lte("date", a.au);
        return rows(q.order("date", { ascending: false }).limit(a.limit ?? 100));
      }),
  );

  server.registerTool(
    "list_depenses",
    {
      description: "Les dépenses partagées à 50/50 : date, catégorie, libellé, montant, société qui a payé, et si elle a déjà été refacturée (piece_id renseigné).",
      inputSchema: z.object({
        paye_par: z.enum(["CELAVIV", "PNC"]).optional(),
        categorie: z.enum(CATEGORIES).optional(),
        refacturee: z.boolean().optional().describe("true : déjà mises sur une facture émise ou en brouillon ; false : pas encore"),
        du: date.optional(),
        au: date.optional(),
        limit,
      }),
    },
    (a) =>
      run(async () => {
        let q = db.from("depenses").select("id, date, categorie, libelle, montant, paye_par, piece_id").is("supprime_le", null);
        if (a.paye_par) q = q.eq("paye_par", a.paye_par);
        if (a.categorie) q = q.eq("categorie", a.categorie);
        if (a.refacturee === true) q = q.not("piece_id", "is", null);
        if (a.refacturee === false) q = q.is("piece_id", null);
        if (a.du) q = q.gte("date", a.du);
        if (a.au) q = q.lte("date", a.au);
        return rows(q.order("date", { ascending: false }).limit(a.limit ?? 100));
      }),
  );

  server.registerTool(
    "list_factures_emises",
    {
      description: "Les factures de CELAVIV à GROUPE PNC préparées ou émises depuis Demri : numéro, date, échéance, total, état, envoi, relances, règlement de la part de dépenses.",
      inputSchema: z.object({ statut: z.enum(["brouillon", "emise", "annulee"]).optional(), limit }),
    },
    (a) =>
      run(async () => {
        let q = db.from("pieces").select("id, statut, numero, date, echeance, titre, total, lignes, avoir_numero, envoyee_le, relances, relancee_le, depenses_reglees_le, cree_le");
        if (a.statut) q = q.eq("statut", a.statut);
        return rows(q.order("cree_le", { ascending: false }).limit(a.limit ?? 100));
      }),
  );

  server.registerTool(
    "get_journal",
    { description: "Les dernières lignes du journal : qui a fait quoi et quand dans Demri.", inputSchema: z.object({ limit }) },
    (a) => run(async () => rows(db.from("journal").select("le, description, profils(nom)").order("id", { ascending: false }).limit(a.limit ?? 50))),
  );

  return server;
}
