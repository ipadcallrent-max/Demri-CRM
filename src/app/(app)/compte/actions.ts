"use server";

import { headers } from "next/headers";
import { jetonsDe, nouveauJeton } from "@/lib/mcp/jetons";
import { oublierSession } from "@/lib/mcp/session";
import { createClient, createServiceClient } from "@/lib/supabase/server";

export type LienClaude = { prefixe: string; nom: string; cree_le: string };
type Retour = { ok: boolean; message: string; adresse?: string; liens?: LienClaude[] };

async function moi() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Vous n'êtes plus connecté.");
  const { data } = await supabase.from("profils").select("id").eq("id", user.id).maybeSingle();
  if (!data) throw new Error("Accès non autorisé.");
  const admin = createServiceClient();
  const { data: frais, error } = await admin.auth.admin.getUserById(user.id);
  if (error || !frais.user) throw new Error("Compte introuvable.");
  return { admin, user: frais.user };
}

const publics = (l: ReturnType<typeof jetonsDe>): LienClaude[] => l.map(({ prefixe, nom, cree_le }) => ({ prefixe, nom, cree_le }));

/** Les liens Claude du compte connecté (sans le jeton, qui n'est montré qu'à sa création). */
export async function mesLiensClaude(): Promise<Retour> {
  try {
    const { user } = await moi();
    return { ok: true, message: "", liens: publics(jetonsDe(user)) };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/** Crée un lien de connecteur Claude, qui agit avec les droits du compte connecté. */
export async function creerLienClaude(nom: string): Promise<Retour> {
  try {
    const { admin, user } = await moi();
    const actuels = jetonsDe(user);
    if (actuels.length >= 5) return { ok: false, message: "5 liens au plus : retirez-en un d'abord." };
    const { jeton, fiche } = nouveauJeton(nom);
    const liste = [...actuels, fiche];
    const { error } = await admin.auth.admin.updateUserById(user.id, { app_metadata: { ...user.app_metadata, mcp_jetons: liste } });
    if (error) return { ok: false, message: `Création impossible : ${error.message}` };
    const h = await headers();
    const hote = h.get("x-forwarded-host") ?? h.get("host");
    const origine = hote ? `${h.get("x-forwarded-proto") ?? "https"}://${hote}` : (process.env.NEXT_PUBLIC_SITE_URL ?? "");
    return { ok: true, message: "Lien créé. Copiez-le maintenant : il ne sera plus jamais affiché.", adresse: `${origine}/mcp/${jeton}`, liens: publics(liste) };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/** Retire un lien : Claude ne peut plus s'en servir, immédiatement. */
export async function retirerLienClaude(prefixe: string): Promise<Retour> {
  try {
    const { admin, user } = await moi();
    const liste = jetonsDe(user).filter((j) => j.prefixe !== prefixe);
    const { error } = await admin.auth.admin.updateUserById(user.id, { app_metadata: { ...user.app_metadata, mcp_jetons: liste } });
    if (error) return { ok: false, message: `Retrait impossible : ${error.message}` };
    oublierSession(user.id);
    return { ok: true, message: "Lien retiré : Claude ne peut plus s'en servir.", liens: publics(liste) };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}
