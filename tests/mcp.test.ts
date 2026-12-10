import { beforeEach, describe, expect, it, vi } from "vitest";

const seen: { table: string; calls: [string, unknown[]][] }[] = [];
/** Faux client Supabase : note la table et les filtres demandés, renvoie une ligne. */
vi.mock("../src/lib/supabase/server", () => ({ createServiceClient: () => proxied() }));
function proxied() {
  return {
    from(table: string) {
      const entry = { table, calls: [] as [string, unknown[]][] };
      seen.push(entry);
      const target = { then: (r: (v: unknown) => unknown) => r({ data: [{ solde: 9850 }], error: null }) } as Record<string, unknown>;
      const p: unknown = new Proxy(target, { get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => (entry.calls.push([k, a]), p)) });
      return p;
    },
  };
}

const KEY = "k".repeat(40);
const rpc = (method: string, params: unknown = {}) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
async function call(body: string, opts: { path?: string; bearer?: string } = {}) {
  const { POST } = await import("../src/app/api/mcp/[[...token]]/route");
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  const res = await POST(new Request("https://demri.test/api/mcp", { method: "POST", headers, body }), { params: Promise.resolve({ token: opts.path ? [opts.path] : undefined }) });
  const text = await res.text();
  const json = text.startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "data:{}").slice(5);
  return { status: res.status, body: JSON.parse(json) };
}

beforeEach(() => {
  seen.length = 0;
  process.env.DEMRI_MCP_KEY = KEY;
});

describe("serveur MCP de Demri", () => {
  it("refuse sans clé, avec une mauvaise clé, ou si aucune clé n'est posée sur le serveur", async () => {
    expect((await call(rpc("tools/list"))).status).toBe(401);
    expect((await call(rpc("tools/list"), { bearer: "x".repeat(40) })).status).toBe(401);
    process.env.DEMRI_MCP_KEY = "";
    expect((await call(rpc("tools/list"), { bearer: "" })).status).toBe(401);
    expect((await call(rpc("tools/list"), { path: KEY })).status).toBe(401);
  });

  it("liste les outils avec la clé, dans l'en-tête ou dans l'adresse, et aucun n'écrit", async () => {
    for (const opts of [{ bearer: KEY }, { path: KEY }]) {
      const r = await call(rpc("tools/list"), opts);
      expect(r.status).toBe(200);
      const names = r.body.result.tools.map((t: { name: string }) => t.name).sort();
      expect(names).toEqual(["get_dossier", "get_journal", "get_solde", "list_depenses", "list_dossiers", "list_factures", "list_factures_emises", "list_versements"]);
    }
  });

  it("rend le solde et ne fait que lire", async () => {
    const r = await call(rpc("tools/call", { name: "get_solde", arguments: {} }), { bearer: KEY });
    const out = JSON.parse(r.body.result.content[0].text);
    expect(out.solde).toBe(9850);
    expect(out.lecture).toContain("PNC doit");
    await call(rpc("tools/call", { name: "list_depenses", arguments: { paye_par: "PNC", refacturee: false } }), { bearer: KEY });
    expect(seen.map((s) => s.table)).toEqual(["vue_solde", "depenses"]);
    const verbs = seen.flatMap((s) => s.calls.map((c) => c[0]));
    expect(verbs.filter((v) => ["insert", "update", "delete", "upsert", "rpc"].includes(v))).toEqual([]);
    expect(seen[1].calls).toContainEqual(["eq", ["paye_par", "PNC"]]);
  });

  it("refuse une valeur hors liste", async () => {
    const r = await call(rpc("tools/call", { name: "list_dossiers", arguments: { statut: "nimporte" } }), { bearer: KEY });
    expect(JSON.stringify(r.body)).toMatch(/error|isError/i);
  });
});
