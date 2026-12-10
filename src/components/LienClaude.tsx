"use client";

import { useEffect, useState } from "react";
import { creerLienClaude, mesLiensClaude, retirerLienClaude, type LienClaude as Lien } from "@/app/(app)/compte/actions";
import { date } from "@/lib/format";
import { Button, Card, Field, useConfirm } from "./ui";

/** « Mon compte » : le lien qui permet à Claude de lire et de saisir dans Demri, avec les droits du compte. */
export function LienClaude({ lectureSeule }: { lectureSeule: boolean }) {
  const [liens, setLiens] = useState<Lien[] | null>(null);
  const [nom, setNom] = useState("Claude");
  const [adresse, setAdresse] = useState("");
  const [copie, setCopie] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const { ask, node } = useConfirm();

  useEffect(() => {
    mesLiensClaude().then((r) => (r.ok ? setLiens(r.liens ?? []) : setMsg({ ok: false, t: r.message })));
  }, []);

  async function creer() {
    setBusy(true);
    setMsg(null);
    const r = await creerLienClaude(nom);
    setBusy(false);
    setMsg({ ok: r.ok, t: r.message });
    if (r.ok) {
      setAdresse(r.adresse ?? "");
      setCopie(false);
      setLiens(r.liens ?? []);
    }
  }

  return (
    <Card title="Connecter Claude">
      <p className="mb-3 text-sm text-mut">
        Ce lien permet à Claude de consulter Demri (solde, dossiers, dépenses, règlements, factures) et{" "}
        {lectureSeule ? "rien de plus : votre compte est en lecture seule." : "d'y saisir dossiers, dépenses, versements et factures, toujours après votre accord."}{" "}
        Claude agit avec vos droits, et chaque saisie est inscrite au journal à votre nom.
      </p>
      {adresse && (
        <div className="mb-4 rounded-lg border border-bd bg-soft p-3">
          <p className="mb-2 text-sm font-semibold">Votre lien (affiché une seule fois, gardez-le pour vous) :</p>
          <div className="flex flex-wrap items-center gap-2">
            <input className="inp min-w-0 flex-1 font-mono text-xs" readOnly value={adresse} onFocus={(e) => e.currentTarget.select()} />
            <Button
              variant="primary"
              onClick={async () => {
                await navigator.clipboard.writeText(adresse);
                setCopie(true);
              }}
            >
              {copie ? "Copié" : "Copier"}
            </Button>
          </div>
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm">
            <li>Dans Claude, ouvrez Paramètres, puis Connecteurs.</li>
            <li>Cliquez sur « Ajouter un connecteur personnalisé ».</li>
            <li>Nom : Demri CRM. Adresse : collez ce lien. Validez.</li>
          </ol>
        </div>
      )}
      {liens && liens.length > 0 && (
        <ul className="mb-4 divide-y divide-bd text-sm">
          {liens.map((l) => (
            <li key={l.prefixe} className="flex items-center justify-between gap-2 py-2">
              <span>
                <strong>{l.nom}</strong> <span className="text-mut">créé le {date(l.cree_le.slice(0, 10))}</span>
              </span>
              <Button
                small
                variant="danger"
                onClick={() =>
                  ask(`Retirer le lien « ${l.nom} » ? Claude ne pourra plus accéder à Demri par ce lien.`, async () => {
                    const r = await retirerLienClaude(l.prefixe);
                    setMsg({ ok: r.ok, t: r.message });
                    if (r.ok) setLiens(r.liens ?? []);
                  })
                }
              >
                Retirer
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex max-w-md flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field label="Nom du lien">
            <input className="inp" value={nom} maxLength={60} onChange={(e) => setNom(e.target.value)} />
          </Field>
        </div>
        <Button variant="primary" disabled={busy} onClick={creer} className="mb-[2px]">
          {busy ? "Création…" : "Créer un lien pour Claude"}
        </Button>
      </div>
      {msg && <p role="status" className={`mt-2 text-sm font-semibold ${msg.ok ? "text-ok" : "text-bad"}`}>{msg.t}</p>}
      {node}
    </Card>
  );
}
