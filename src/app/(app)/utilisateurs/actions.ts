"use server";

import { revalidatePath } from "next/cache";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import type { Role, Societe } from "@/lib/types";

async function exigerAdmin() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Non connecté.");
  const { data } = await supabase.from("profils").select("role").eq("id", user.id).single();
  if (data?.role !== "admin") throw new Error("Réservé aux administrateurs.");
  return user;
}

export async function creer(_: unknown, form: FormData): Promise<{ ok: boolean; message: string }> {
  try {
    await exigerAdmin();
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    const nom = String(form.get("nom") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const role = String(form.get("role")) as Role;
    const societe = String(form.get("societe")) as Societe;
    if (!email || !nom) return { ok: false, message: "Nom et e-mail obligatoires." };
    if (password.length < 8) return { ok: false, message: "Mot de passe provisoire : 8 caractères minimum." };
    const { error } = await createServiceClient().auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { nom, role, societe },
    });
    if (error) return { ok: false, message: `Création impossible : ${error.message}` };
    revalidatePath("/utilisateurs");
    return {
      ok: true,
      message: `Compte créé pour ${email}. Donnez-lui son mot de passe provisoire : il pourra le changer dans « Mon compte ».`,
    };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export async function retirer(id: string): Promise<{ ok: boolean; message: string }> {
  try {
    const moi = await exigerAdmin();
    if (moi.id === id) return { ok: false, message: "Vous ne pouvez pas retirer votre propre compte." };
    const { error } = await createServiceClient().auth.admin.deleteUser(id);
    if (error) return { ok: false, message: error.message };
    return { ok: true, message: "Utilisateur retiré." };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}
