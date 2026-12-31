import { beforeEach, describe, expect, it, vi } from "vitest";
import { empreinte, nouveauJeton } from "../src/lib/mcp/jetons";

/**
 * Connecteur Claude : aucune base ici. Le compte du jeton est lu par la clé de service (faux client),
 * puis tout passe par la base « au nom du compte » (faux client qui note ce qu'on lui demande).
 */
const seen: { client: "service" | "compte"; table: string; calls: [string, unknown[]][] }[] = [];
let role: "admin" | "editeur" | "lecture" = "editeur";
const { jeton, fiche } = nouveauJeton("Claude");
const USER = { id: "11111111-1111-4111-8111-111111111111", email: "associe@exemple.test", app_metadata: { mcp_jetons: [fiche] } };

function faux(client: "service" | "compte") {
  const ligne = (table: string) =>
    table === "profils" ? { id: USER.id, nom: "Associé", role, societe: "PNC" } : table === "vue_solde" ? { solde: 9850 } : { id: "22222222-2222-4222-8222-222222222222" };
  const requete = (table: string, entry: (typeof seen)[number]) => {
    const target = {
      then: (r: (v: unknown) => unknown) => r({ data: [ligne(table)], error: null }),
      single: () => Promise.resolve({ data: ligne(table), error: null }),
      maybeSingle: () => Promise.resolve({ data: ligne(table), error: null }),
    } as Record<string, unknown>;
    const p: unknown = new Proxy(target, { get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => (entry.calls.push([k, a]), p)) });
    return p;
  };
  return {
    from(table: string) {
      const entry = { client, table, calls: [] as [string, unknown[]][] };
      seen.push(entry);
      return requete(table, entry);
    },
    rpc(name: string, args: unknown) {
      seen.push({ client, table: `rpc:${name}`, calls: [["rpc", [args]]] });
      return Promise.resolve({ data: "33333333-3333-4333-8333-333333333333", error: null });
    },
    auth: { admin: { listUsers: async () => ({ data: { users: [USER] }, error: null }) } },
  };
}
vi.mock("../src/lib/supabase/server", () => ({ createServiceClient: () => faux("service"), createClient: async () => faux("compte") }));
vi.mock("../src/lib/mcp/session", () => ({ baseDuCompte: async () => faux("compte"), oublierSession: () => {} }));

const rpc = (method: string, params: unknown = {}) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
async function call(body: string, opts: { path?: string; bearer?: string } = {}) {
  const { POST } = await import("../src/app/api/mcp/[[...jeton]]/route");
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  const res = await POST(new Request("https://demri.test/mcp", { method: "POST", headers, body }), { params: Promise.resolve({ jeton: opts.path ? [opts.path] : undefined }) });
  const text = await res.text();
  const json = text.startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "data:{}").slice(5);
  return { status: res.status, body: JSON.parse(json) };
}
const sortie = (r: { body: { result: { content: { text: string }[]; isError?: boolean } } }) => ({ ...JSON.parse(r.body.result.content[0].text), _erreur: !!r.body.result.isError });

beforeEach(() => {
  seen.length = 0;
  role = "editeur";
});

describe("jetons du connecteur", () => {
  it("ne garde que l'empreinte, et le jeton a une forme reconnaissable", () => {
    expect(jeton).toMatch(/^dm_[A-Za-z0-9_-]{43}$/);
    expect(fiche.empreinte).toBe(empreinte(jeton));
    expect(JSON.stringify(fiche)).not.toContain(jeton);
    expect(fiche.prefixe).toBe(jeton.slice(0, 9));
  });
});

describe("serveur MCP de Demri", () => {
  it("refuse sans jeton, avec un jeton inconnu ou mal formé", async () => {
    expect((await call(rpc("tools/list"))).status).toBe(401);
    expect((await call(rpc("tools/list"), { bearer: nouveauJeton("x").jeton })).status).toBe(401);
    expect((await call(rpc("tools/list"), { path: "n'importe quoi" })).status).toBe(401);
  });

  it("liste les outils avec le jeton, dans l'en-tête ou dans l'adresse", async () => {
    for (const opts of [{ bearer: jeton }, { path: jeton }]) {
      const r = await call(rpc("tools/list"), opts);
      expect(r.status).toBe(200);
      expect(r.body.result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
        "a_facturer", "abandonner_brouillon", "ajouter_depense", "ajouter_facture", "creer_dossier", "emettre_facture", "enregistrer_versement", "journal",
        "lister_depenses", "lister_dossiers", "lister_factures_a_regler", "lister_factures_officielles", "lister_versements", "modifier_dossier", "preparer_facture", "qui_suis_je", "solde", "voir_dossier",
      ]);
    }
  });

  it("lit le solde avec les droits du compte, jamais par la clé de service", async () => {
    const out = sortie(await call(rpc("tools/call", { name: "solde", arguments: {} }), { path: jeton }));
    expect(out.solde).toBe(9850);
    expect(out.lecture).toContain("GROUPE PNC doit");
    expect(seen.filter((s) => s.client === "service")).toEqual([]);
    expect(seen.map((s) => s.table)).toEqual(["profils", "vue_solde"]);
  });

  it("un compte en lecture seule ne peut rien écrire, même par le connecteur", async () => {
    role = "lecture";
    for (const [name, args] of [
      ["creer_dossier", { client: "Test", montant: 100 }],
      ["ajouter_depense", { libelle: "Essence", montant: 50, paye_par: "PNC" }],
      ["enregistrer_versement", { de: "PNC", montant: 100 }],
      ["preparer_facture", { titre: "Novembre", dossiers: ["22222222-2222-4222-8222-222222222222"] }],
    ] as const) {
      const out = sortie(await call(rpc("tools/call", { name, arguments: args }), { path: jeton }));
      expect(out._erreur).toBe(true);
      expect(out.erreur).toMatch(/lecture seule/);
    }
    const verbs = seen.flatMap((s) => s.calls.map((c) => c[0]));
    expect(verbs.filter((v) => ["insert", "update", "delete", "upsert", "rpc"].includes(v))).toEqual([]);
  });

  it("un éditeur crée un dossier et enregistre un versement, au nom de son compte", async () => {
    const d = sortie(await call(rpc("tools/call", { name: "creer_dossier", arguments: { client: " Martin ", montant: "1250,50" } }), { bearer: jeton }));
    expect(d.cree).toBe(true);
    const ins = seen.find((s) => s.table === "dossiers")!;
    expect(ins.client).toBe("compte");
    expect(ins.calls[0]).toEqual(["insert", [{ client: "Martin", montant: 1250.5, note: null, statut: "en_cours" }]]);
    const v = sortie(await call(rpc("tools/call", { name: "enregistrer_versement", arguments: { de: "CELAVIV", montant: 300, date: "2026-12-01" } }), { bearer: jeton }));
    expect(v.versement_id).toBe("33333333-3333-4333-8333-333333333333");
    expect(seen.find((s) => s.table === "rpc:enregistrer_versement")!.calls[0][1]).toEqual([{ p_date: "2026-12-01", p_de: "CELAVIV", p_montant: 300, p_note: "", p_factures: [] }]);
    seen.length = 0;
    const p = "44444444-4444-4444-8444-444444444444";
    const w = sortie(await call(rpc("tools/call", { name: "enregistrer_versement", arguments: { de: "PNC", montant: 150, date: "2026-12-20", depenses_refacturees: [p] } }), { bearer: jeton }));
    expect(w.depenses_reglees).toBe(1);
    expect(seen.find((s) => s.table === "rpc:enregistrer_versement")!.calls[0][1]).toEqual([{ p_date: "2026-12-20", p_de: "PNC", p_montant: 150, p_note: "", p_factures: [], p_pieces: [p] }]);
  });

  it("refuse une valeur hors liste et l'émission sans confirmation", async () => {
    expect(JSON.stringify((await call(rpc("tools/call", { name: "lister_dossiers", arguments: { statut: "nimporte" } }), { path: jeton })).body)).toMatch(/error|isError/i);
    expect(JSON.stringify((await call(rpc("tools/call", { name: "emettre_facture", arguments: { brouillon_id: "22222222-2222-4222-8222-222222222222", confirme: false } }), { path: jeton })).body)).toMatch(/error|isError/i);
    expect(seen.filter((s) => s.table === "pieces")).toEqual([]);
  });
});
