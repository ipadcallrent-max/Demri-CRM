"use client";

import { useRef, useState } from "react";
import { useData } from "./DataProvider";
import { ouvreDansDemri, Visionneuse } from "./Fichier";
import { Button, ErrorMsg, Modal } from "./ui";
import { date as fdate, nomSur } from "@/lib/format";
import type { PieceJointe } from "@/lib/types";

const DOSSIER = "pieces-jointes";
const MAX = 10 * 1024 * 1024;
const TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic"];

const taille = (o: number) => (o < 1024 * 1024 ? `${Math.max(1, Math.round(o / 1024))} Ko` : `${(o / 1024 / 1024).toFixed(1).replace(".", ",")} Mo`);

/** Range un fichier dans le stockage et le rattache à sa cible. Lève une erreur lisible en cas de refus. */
export async function joindre(supabase: ReturnType<typeof useData>["supabase"], type: PieceJointe["type"], cible: string, f: File, auteur: string) {
  if (f.size > MAX) throw new Error(`« ${f.name} » dépasse 10 Mo.`);
  if (!f.size) throw new Error(`« ${f.name} » est vide.`);
  if (!TYPES.includes(f.type)) throw new Error(`« ${f.name} » : seuls les PDF et les images (JPEG, PNG, WebP, HEIC) sont acceptés.`);
  const chemin = `${type}/${cible}/${crypto.randomUUID()}-${nomSur(f.name)}`;
  const envoi = await supabase.storage.from(DOSSIER).upload(chemin, f, { contentType: f.type, upsert: false });
  if (envoi.error) throw new Error(`Envoi de « ${f.name} » impossible : ${envoi.error.message}`);
  const { error } = await supabase.from("pieces_jointes").insert({ type, cible, nom: f.name.slice(0, 200), chemin, taille: f.size, mime: f.type, cree_par: auteur });
  if (error) {
    await supabase.storage.from(DOSSIER).remove([chemin]);
    throw new Error(`Enregistrement de « ${f.name} » impossible.`);
  }
}
export const TYPES_JOINTS = TYPES.join(",");

/** Bouton « Pièces jointes (n) » d'une facture, d'un versement ou d'une dépense, avec sa fenêtre. */
export function PiecesJointes({ type, cible, titre }: { type: PieceJointe["type"]; cible: string; titre: string }) {
  const { jointes, supabase, peutEcrire, estAdmin, moi, recharger, nom } = useData();
  const [ouvert, setOuvert] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [vue, setVue] = useState<PieceJointe | null>(null);
  const champ = useRef<HTMLInputElement>(null);
  const liste = jointes.filter((j) => j.type === type && j.cible === cible).sort((a, b) => a.cree_le.localeCompare(b.cree_le));

  const ajouter = async (fichiers: FileList | null) => {
    if (!fichiers?.length) return;
    setBusy(true);
    setErr("");
    try {
      for (const f of Array.from(fichiers)) await joindre(supabase, type, cible, f, moi.id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Envoi impossible.");
    } finally {
      setBusy(false);
      if (champ.current) champ.current.value = "";
      await recharger();
    }
  };

  const ouvrir = async (j: PieceJointe) => {
    setErr("");
    if (ouvreDansDemri()) return setVue(j);
    // Lien valable une minute : le fichier ne s'ouvre que pour un associé connecté.
    const { data, error } = await supabase.storage.from(DOSSIER).createSignedUrl(j.chemin, 60);
    if (error || !data) return setErr("Ouverture impossible, réessayez.");
    window.open(data.signedUrl, "_blank", "noopener");
  };

  const retirer = async (j: PieceJointe) => {
    setBusy(true);
    setErr("");
    const { error } = await supabase.from("pieces_jointes").delete().eq("id", j.id);
    if (error) setErr("Suppression impossible.");
    else await supabase.storage.from(DOSSIER).remove([j.chemin]);
    setBusy(false);
    await recharger();
  };

  return (
    <>
      <Button small onClick={() => setOuvert(true)} title="Pièces jointes" aria-label={`Pièces jointes : ${liste.length}`}>
        {liste.length ? `📎 ${liste.length} pièce${liste.length > 1 ? "s" : ""}` : "📎 Joindre"}
      </Button>
      {ouvert && (
        <Modal open onClose={() => setOuvert(false)} title={`Pièces jointes · ${titre}`}>
          {liste.length ? (
            <ul className="divide-y divide-bd">
              {liste.map((j) => (
                <li key={j.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <button type="button" className="min-w-0 break-all text-left font-semibold underline" onClick={() => ouvrir(j)}>
                    {j.nom}
                  </button>
                  <span className="text-xs text-mut">
                    {taille(j.taille)} · {fdate(j.cree_le)} · {nom(j.cree_par)}
                  </span>
                  {peutEcrire && (estAdmin || j.cree_par === moi.id) && (
                    <Button small variant="danger" className="ml-auto" disabled={busy} onClick={() => retirer(j)}>
                      Retirer
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-mut">Aucune pièce jointe pour l’instant.</p>
          )}
          <ErrorMsg>{err}</ErrorMsg>
          <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
            {peutEcrire && (
              <>
                <input ref={champ} type="file" multiple hidden accept={TYPES.join(",")} onChange={(e) => ajouter(e.target.files)} />
                <Button variant="primary" disabled={busy} onClick={() => champ.current?.click()}>
                  {busy ? "Envoi…" : "Ajouter un fichier"}
                </Button>
              </>
            )}
            <Button onClick={() => setOuvert(false)}>Fermer</Button>
          </div>
          <p className="mt-2 text-xs text-mut">PDF ou image, 10 Mo au plus par fichier.</p>
        </Modal>
      )}
      {vue && (
        <Visionneuse
          nom={vue.nom}
          onClose={() => setVue(null)}
          charger={async () => {
            const { data, error } = await supabase.storage.from(DOSSIER).download(vue.chemin);
            if (error || !data) throw new Error("Ouverture impossible, réessayez.");
            return vue.mime ? new Blob([data], { type: vue.mime }) : data;
          }}
        />
      )}
    </>
  );
}
