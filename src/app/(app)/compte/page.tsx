"use client";

import { useState } from "react";
import { useData } from "@/components/DataProvider";
import { LienClaude } from "@/components/LienClaude";
import { Card, Field } from "@/components/ui";

export default function Compte() {
  const { moi, supabase } = useData();
  const [mdp, setMdp] = useState("");
  const [mdp2, setMdp2] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);

  async function changer(e: React.FormEvent) {
    e.preventDefault();
    if (mdp.length < 8) return setMsg({ ok: false, t: "8 caractères minimum." });
    if (mdp !== mdp2) return setMsg({ ok: false, t: "Les deux mots de passe ne sont pas identiques." });
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: mdp });
    setBusy(false);
    if (error) return setMsg({ ok: false, t: `Changement impossible : ${error.message}` });
    setMdp("");
    setMdp2("");
    setMsg({ ok: true, t: "Mot de passe enregistré. Utilisez-le à la prochaine connexion." });
  }

  return (
    <>
    <Card title="Mon compte">
      <p className="mb-4 text-sm text-mut">
        Identifiant de connexion : <strong>{moi.email}</strong>
      </p>
      <form onSubmit={changer} className="grid max-w-sm gap-x-3">
        <Field label="Nouveau mot de passe">
          <input className="inp" type="password" autoComplete="new-password" minLength={8} required value={mdp} onChange={(e) => setMdp(e.target.value)} />
        </Field>
        <Field label="Confirmer le mot de passe">
          <input className="inp" type="password" autoComplete="new-password" minLength={8} required value={mdp2} onChange={(e) => setMdp2(e.target.value)} />
        </Field>
        <div className="mt-4">
          <button className="btn btn-p" disabled={busy}>
            {busy ? "Enregistrement…" : "Enregistrer le mot de passe"}
          </button>
          {msg && <p role="status" className={`mt-2 text-sm font-semibold ${msg.ok ? "text-ok" : "text-bad"}`}>{msg.t}</p>}
        </div>
      </form>
    </Card>
    <LienClaude lectureSeule={moi.role === "lecture"} />
    </>
  );
}
