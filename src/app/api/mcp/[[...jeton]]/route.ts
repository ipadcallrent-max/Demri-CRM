import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { compteDuJeton } from "@/lib/mcp/jetons";
import { buildServer } from "@/lib/mcp/server";
import { baseDuCompte } from "@/lib/mcp/session";
import { createServiceClient } from "@/lib/supabase/server";
import type { Profil } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const refus = (message: string, status = 401) =>
  Response.json({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }, { status, headers: status === 401 ? { "www-authenticate": "Bearer" } : {} });

/**
 * Connecteur Claude (MCP, Streamable HTTP, sans session). Le jeton personnel d'un compte, créé dans
 * « Mon compte », est dans l'adresse (/mcp/dm_…) ou dans l'en-tête Authorization.
 */
async function handle(req: Request, { params }: { params: Promise<{ jeton?: string[] }> }) {
  const enAdresse = (await params).jeton?.[0];
  const enTete = /^Bearer\s+(\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  const jeton = enTete ?? enAdresse;
  if (!jeton) return refus("Jeton absent : utilisez l'adresse donnée dans « Mon compte » de Demri.");
  let server;
  try {
    const admin = createServiceClient();
    const compte = await compteDuJeton(admin, jeton);
    if (!compte?.email) return refus("Jeton inconnu ou retiré. Créez un nouveau lien dans « Mon compte » de Demri.");
    const db = await baseDuCompte(admin, compte.id, compte.email);
    const { data: profil } = await db.from("profils").select("id, nom, role, societe").eq("id", compte.id).maybeSingle<Pick<Profil, "id" | "nom" | "role" | "societe">>();
    if (!profil) return refus("Ce compte n'a plus accès à Demri.", 403);
    server = buildServer(db, profil, new URL(req.url).origin);
  } catch (e) {
    console.error("mcp auth", e);
    return refus("Connexion à Demri impossible pour le moment, réessayez.", 503);
  }
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await server.connect(transport);
  return transport.handleRequest(req);
}

export { handle as GET, handle as POST, handle as DELETE };
