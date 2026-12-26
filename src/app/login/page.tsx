"use client";

import { useEffect, useState } from "react";
import { createClient as createSupabase } from "@supabase/supabase-js";
import { estInstallee } from "@/components/Pwa";
import { createClient } from "@/lib/supabase/client";

// Lien de connexion en flux « implicite » : le lien reçu par mail contient
// directement la session (#access_token=…), il marche donc dans n'importe quel
// navigateur. Le flux PKCE par défaut exige d'ouvrir le mail dans le navigateur
// qui a demandé le lien, ce qui échoue souvent.
function clientLienMagique() {
  return createSupabase(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"lien" | "mdp">("mdp");
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Les invitations envoyées par Supabase renvoient la session dans l'ancre de l'URL
  // (#access_token=…&refresh_token=…), que le serveur ne voit pas : on l'ouvre ici.
  useEffect(() => {
    const ancre = new URLSearchParams(location.hash.slice(1));
    const access_token = ancre.get("access_token");
    const refresh_token = ancre.get("refresh_token");
    if (ancre.get("error_description")) {
      setMsg({ ok: false, t: "Ce lien a expiré ou a déjà servi. Demandez un nouveau lien ci-dessous." });
      history.replaceState(null, "", location.pathname);
      return;
    }
    if (!access_token || !refresh_token) return;
    setBusy(true);
    createClient()
      .auth.setSession({ access_token, refresh_token })
      .then(({ error }) => {
        if (error) {
          setMsg({ ok: false, t: "Ce lien a expiré ou a déjà servi. Demandez un nouveau lien ci-dessous." });
          history.replaceState(null, "", location.pathname);
          setBusy(false);
        } else location.href = "/";
      });
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    if (mode === "lien") {
      const { error } = await clientLienMagique().auth.signInWithOtp({
        email,
        options: { shouldCreateUser: false, emailRedirectTo: `${location.origin}/auth/callback` },
      });
      setMsg(error ? { ok: false, t: "Envoi impossible. Vérifiez l'adresse : seuls les associés invités peuvent se connecter." } : { ok: true, t: `Lien envoyé : ouvrez votre boîte mail et cliquez sur le lien.${estInstallee() ? " Il s’ouvrira dans Safari : changez-y votre mot de passe dans « Mon compte », puis revenez vous connecter ici." : ""}` });
    } else {
      const { error } = await createClient().auth.signInWithPassword({ email, password });
      if (error) setMsg({ ok: false, t: "E-mail ou mot de passe incorrect." });
      else return void (location.href = "/");
    }
    setBusy(false);
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-4">
      <h1 className="text-xl font-bold">Suivi financier</h1>
      <p className="mb-5 text-sm text-mut">CELAVIV × GROUPE PNC · accès réservé aux associés</p>
      <form onSubmit={submit} className="card">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">E-mail</span>
          <input className="inp" type="email" required autoComplete="username" autoCapitalize="none" autoCorrect="off" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {mode === "mdp" && (
          <label className="mt-3 block">
            <span className="mb-1 block text-sm font-semibold">Mot de passe</span>
            <input className="inp" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        )}
        <button type="submit" className="btn btn-p mt-4 w-full" disabled={busy}>
          {mode === "lien" ? "Recevoir un lien de connexion" : "Se connecter"}
        </button>
        <button type="button" className="mt-3 w-full text-sm text-mut underline" onClick={() => setMode(mode === "lien" ? "mdp" : "lien")}>
          {mode === "lien" ? "Se connecter avec un mot de passe" : "Mot de passe oublié ? Recevoir un lien de connexion"}
        </button>
        {msg && (
          <p role="status" className={`mt-3 text-sm font-semibold ${msg.ok ? "text-ok" : "text-bad"}`}>
            {msg.t}
          </p>
        )}
      </form>
    </main>
  );
}
