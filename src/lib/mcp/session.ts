import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Ouvre, côté serveur, une session Supabase au nom d'un compte : lien de connexion généré par la clé
 * de service (aucun e-mail n'est envoyé), aussitôt vérifié. Les requêtes passent ensuite avec le jeton
 * de ce compte : la base applique ses droits (RLS) et le journal inscrit son nom, comme à l'écran.
 */
const cache = new Map<string, { token: string; expire: number }>();

const anonyme = () =>
  createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

async function jetonAcces(admin: SupabaseClient, userId: string, email: string): Promise<string> {
  const c = cache.get(userId);
  if (c && c.expire > Date.now()) return c.token;
  const { data: lien, error: e1 } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (e1 || !lien.properties?.hashed_token) throw new Error(`Ouverture de session impossible (${e1?.message ?? "lien absent"}).`);
  const token_hash = lien.properties.hashed_token;
  let r = await anonyme().auth.verifyOtp({ token_hash, type: "email" });
  // Anciennes versions d'Auth : le type « magiclink » est attendu.
  if (r.error) r = await anonyme().auth.verifyOtp({ token_hash, type: "magiclink" });
  const { data, error: e2 } = r;
  if (e2 || !data.session) throw new Error(`Ouverture de session impossible (${e2?.message ?? "session absente"}).`);
  if (data.user?.id !== userId) throw new Error("La session ouverte ne correspond pas au compte du jeton.");
  // Marge de deux minutes avant l'expiration réelle (une heure par défaut).
  cache.set(userId, { token: data.session.access_token, expire: (data.session.expires_at ?? 0) * 1000 - 120_000 });
  return data.session.access_token;
}

/** Client Supabase qui agit au nom du compte, avec ses droits. */
export async function baseDuCompte(admin: SupabaseClient, userId: string, email: string): Promise<SupabaseClient> {
  const token = await jetonAcces(admin, userId, email);
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

export const oublierSession = (userId: string) => cache.delete(userId);
