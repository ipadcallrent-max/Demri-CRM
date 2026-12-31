"use client";

import { useEffect, useState } from "react";
import { useData } from "@/components/DataProvider";
import { Button, ErrorMsg, Field, Modal } from "@/components/ui";
import { eur, date as fdate, today } from "@/lib/format";
import type { Destinataires, Piece } from "@/lib/types";
import { enregistrerDestinataires, noterEnvoi, preparerEnvoi, reglerDepenses, type Retour } from "./actions";

/** Le message qui accompagne la facture, ou la relance d'une facture en retard. */
export function message(p: Piece, lien: string, relance: boolean, reste: number) {
  const objet = relance ? `Relance : facture ${p.numero} de CELAVIV` : `Facture ${p.numero} de CELAVIV`;
  const corps = relance
    ? [
        "Bonjour,",
        `Sauf erreur de notre part, la facture ${p.numero} du ${fdate(p.date)}${p.echeance ? `, échue le ${fdate(p.echeance)}` : ""}, n’est pas soldée : il reste ${eur(reste)} à régler sur ${eur(p.total)}.`,
        `La facture : ${lien}`,
        "Merci d’avance pour votre règlement.",
        "Cordialement,\nCELAVIV",
      ]
    : [
        "Bonjour,",
        `Veuillez trouver la facture ${p.numero} du ${fdate(p.date)}, d’un montant de ${eur(p.total)}${p.echeance ? `, à régler avant le ${fdate(p.echeance)}` : ""}.`,
        `La facture : ${lien}`,
        "Cordialement,\nCELAVIV",
      ];
  return { objet, corps: corps.join("\n\n") };
}

export const lienMail = (d: Destinataires, objet: string, corps: string) =>
  `mailto:${encodeURIComponent(d.email)}?${d.copie ? `cc=${encodeURIComponent(d.copie)}&` : ""}subject=${encodeURIComponent(objet)}&body=${encodeURIComponent(corps)}`;
export const lienWhatsapp = (d: Destinataires, corps: string) => `https://wa.me/${d.whatsapp.replace(/\D/g, "")}?text=${encodeURIComponent(corps)}`;

export function Envoi({ piece, relance, reste, peutEcrire, onClose, onFait }: { piece: Piece; relance: boolean; reste: number; peutEcrire: boolean; onClose: () => void; onFait: () => Promise<void> }) {
  const [lien, setLien] = useState("");
  const [dest, setDest] = useState<Destinataires>({ email: "", copie: "", whatsapp: "" });
  const [err, setErr] = useState("");
  const [info, setInfo] = useState("");
  const [texte, setTexte] = useState("");

  useEffect(() => {
    preparerEnvoi(piece.id).then((r) => {
      if (!r.ok || !r.lien) return setErr(r.message || "Lien indisponible.");
      setLien(r.lien);
      if (r.destinataires) setDest(r.destinataires);
      setTexte(message(piece, r.lien, relance, reste).corps);
    });
  }, [piece, relance, reste]);

  const objet = message(piece, lien, relance, reste).objet;
  // L'envoi part de la messagerie de l'utilisateur ; ici on retient les destinataires et la date.
  const parti = async (canal: string) => {
    setErr("");
    if (peutEcrire) {
      const d = await enregistrerDestinataires(dest);
      if (!d.ok) return setErr(d.message);
      const n = await noterEnvoi(piece.id, relance);
      if (!n.ok) return setErr(n.message);
      await onFait();
    }
    setInfo(`${canal} ouvert avec le message : il ne reste qu’à l’envoyer.`);
  };

  return (
    <Modal open onClose={onClose} title={relance ? `Relancer la facture ${piece.numero}` : `Envoyer la facture ${piece.numero}`}>
      {!lien && !err && <p className="text-sm text-mut">Préparation du lien…</p>}
      <ErrorMsg>{err}</ErrorMsg>
      {lien && (
        <>
          <p className="text-sm text-mut">Le message contient un lien vers le PDF de la facture, lisible sans compte. Il part de votre propre messagerie ou de votre WhatsApp.</p>
          <Field label="E-mail du destinataire">
            <input className="inp w-full" type="email" value={dest.email} placeholder="comptabilite@exemple.fr" onChange={(e) => setDest({ ...dest, email: e.target.value })} />
          </Field>
          <Field label="En copie (facultatif)">
            <input className="inp w-full" type="email" value={dest.copie} onChange={(e) => setDest({ ...dest, copie: e.target.value })} />
          </Field>
          <Field label="Numéro WhatsApp, avec l’indicatif du pays (facultatif)">
            <input className="inp w-full" type="tel" value={dest.whatsapp} placeholder="+33 6 12 34 56 78" onChange={(e) => setDest({ ...dest, whatsapp: e.target.value })} />
          </Field>
          <Field label="Message">
            <textarea className="inp w-full" rows={8} value={texte} onChange={(e) => setTexte(e.target.value)} />
          </Field>
          {info && <p className="mt-3 rounded-lg bg-soft px-3 py-2 text-sm font-semibold">{info}</p>}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button onClick={onClose}>Fermer</Button>
            <Button
              onClick={async () => {
                await navigator.clipboard.writeText(lien);
                setInfo("Lien de la facture copié.");
              }}
            >
              Copier le lien
            </Button>
            <a className="btn inline-flex items-center" href={lienWhatsapp(dest, texte)} target="_blank" rel="noopener" onClick={() => void parti("WhatsApp")}>
              WhatsApp
            </a>
            <a className="btn btn-p inline-flex items-center" href={lienMail(dest, objet, texte)} onClick={() => void parti("E-mail")}>
              E-mail
            </a>
          </div>
          <p className="mt-2 text-xs text-mut">Les destinataires saisis ici sont retenus pour les prochaines factures.</p>
        </>
      )}
    </Modal>
  );
}

/** Saisie du règlement de la part de dépenses refacturées d'une facture. */
export function Reglement({ piece, part, onClose, onFait }: { piece: Piece; part: number; onClose: () => void; onFait: (r: Retour) => Promise<void> }) {
  const { versements } = useData();
  // Un virement déjà enregistré qui a assez de place : c'est lui qui règle, sinon la part serait déduite deux fois.
  const libres = versements.filter((v) => v.de === "PNC" && v.libre > 0).sort((a, b) => b.date.localeCompare(a.date));
  const dispo = libres.filter((v) => v.libre >= part);
  const [par, setPar] = useState(dispo[0]?.id ?? "");
  const [le, setLe] = useState(today());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <Modal open onClose={onClose} title={`Dépenses de la facture ${piece.numero}`}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr("");
          const r = await reglerDepenses(piece.id, le, par || undefined);
          setBusy(false);
          if (!r.ok) return setErr(r.message);
          await onFait(r);
        }}
      >
        <p className="text-sm">
          GROUPE PNC a réglé les <b>{eur(part)}</b> de dépenses refacturées sur cette facture. Elles passeront dans les dépenses archivées et ne compteront plus dans le solde.
        </p>
        {dispo.length > 0 && (
          <Field label="Réglées par">
            <select className="inp" value={par} onChange={(e) => setPar(e.target.value)}>
              {dispo.map((v) => (
                <option key={v.id} value={v.id}>
                  Versement du {fdate(v.date)} · {eur(v.montant)} (reste {eur(v.libre)}){v.note ? ` · ${v.note}` : ""}
                </option>
              ))}
              <option value="">Un autre paiement, hors versement enregistré</option>
            </select>
          </Field>
        )}
        {!par && (
          <>
            <Field label="Date du règlement">
              <input className="inp" type="date" required value={le} min={piece.date ?? undefined} max={today()} onChange={(e) => setLe(e.target.value)} />
            </Field>
            <p className="mt-3 text-sm text-mut">
              {libres.length > 0
                ? `Attention : ${eur(libres.reduce((s, v) => s + v.libre, 0))} de versements ne sont affectés à rien et sont déjà déduits du solde. Si ce paiement en fait partie, il serait déduit deux fois.`
                : "Ne saisissez pas de versement en plus pour ce montant, sinon il serait déduit deux fois."}
            </p>
          </>
        )}
        <ErrorMsg>{err}</ErrorMsg>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>Annuler</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "Enregistrement…" : "Marquer réglées"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
