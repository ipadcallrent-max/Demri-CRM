import { createHash, timingSafeEqual } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { buildServer } from "../../../../lib/mcp/server";
import { createServiceClient } from "../../../../lib/supabase/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * Serveur MCP de Demri (Streamable HTTP, sans session), en lecture seule. La clé DEMRI_MCP_KEY se donne
 * dans l'en-tête Authorization, ou dans l'adresse (/api/mcp/<clé>) pour les clients qui n'envoient pas d'en-tête.
 * Sans clé posée sur le serveur, tout est refusé.
 */
async function handle(req: Request, { params }: { params: Promise<{ token?: string[] }> }) {
  const expected = process.env.DEMRI_MCP_KEY ?? "";
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || (await params).token?.[0] || "";
  if (expected.length < 32 || !given || !timingSafeEqual(digest(given), digest(expected))) {
    return Response.json({ jsonrpc: "2.0", error: { code: -32001, message: "Accès refusé." }, id: null }, { status: 401, headers: { "www-authenticate": "Bearer" } });
  }
  const server = buildServer(createServiceClient());
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await server.connect(transport);
  return transport.handleRequest(req);
}

export { handle as GET, handle as POST, handle as DELETE };
