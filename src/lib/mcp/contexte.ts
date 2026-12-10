import { AsyncLocalStorage } from "node:async_hooks";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Role } from "../types";

/**
 * Appel venu du connecteur Claude : la base de l'utilisateur du jeton (ses droits RLS) et son rôle.
 * Les actions serveur de l'appli (facturation) le lisent à la place des cookies du navigateur.
 */
export type ContexteMcp = { db: SupabaseClient; role: Role; userId: string };
export const contexteMcp = new AsyncLocalStorage<ContexteMcp>();
