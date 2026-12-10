import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { SupabaseClient, User } from "@supabase/supabase-js";

/**
 * Jetons du connecteur Claude. Chacun est rattaché à un compte de l'appli : Claude agit avec les
 * droits de ce compte (lecture seule, éditeur ou administrateur). Seule l'empreinte est gardée, dans
 * les métadonnées du compte (app_metadata, que l'utilisateur ne peut pas modifier lui-même).
 */
export type JetonMcp = { empreinte: string; prefixe: string; nom: string; cree_le: string };

export const PREFIXE = "dm_";
export const empreinte = (jeton: string) => createHash("sha256").update(jeton).digest("hex");
export const formeValide = (jeton: string) => /^dm_[A-Za-z0-9_-]{40,}$/.test(jeton);

export function nouveauJeton(nom: string): { jeton: string; fiche: JetonMcp } {
  const jeton = `${PREFIXE}${randomBytes(32).toString("base64url")}`;
  return { jeton, fiche: { empreinte: empreinte(jeton), prefixe: jeton.slice(0, 9), nom: nom.trim().slice(0, 60) || "Claude", cree_le: new Date().toISOString() } };
}

export const jetonsDe = (u: Pick<User, "app_metadata">): JetonMcp[] => {
  const l = (u.app_metadata as { mcp_jetons?: unknown } | null)?.mcp_jetons;
  return Array.isArray(l) ? (l as JetonMcp[]).filter((j) => j && typeof j.empreinte === "string") : [];
};

const egal = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Le compte à qui appartient un jeton (null s'il est inconnu ou retiré). Quelques comptes seulement : on les parcourt. */
export async function compteDuJeton(admin: SupabaseClient, jeton: string): Promise<User | null> {
  if (!formeValide(jeton)) return null;
  const h = empreinte(jeton);
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const u = data.users.find((x) => jetonsDe(x).some((j) => egal(j.empreinte, h)));
    if (u) return u;
    if (data.users.length < 200) break;
  }
  return null;
}
