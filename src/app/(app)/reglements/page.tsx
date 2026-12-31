"use client";

import { useState } from "react";
import { useData } from "@/components/DataProvider";
import { VersementForm } from "@/components/forms";
import { PiecesJointes } from "@/components/PiecesJointes";
import { Button, Card, Empty, ErrorMsg, Kpi, Table, useConfirm, ExportLink } from "@/components/ui";
import { eur, date as fdate, messageErreur, SOCIETE } from "@/lib/format";

/** Les versements entre les deux sociétés : c'est ici qu'on enregistre un règlement reçu ou envoyé. */
export default function Reglements() {
  const { versements, pieces, charge, peutEcrire, estAdmin, supabase, recharger } = useData();
  const [form, setForm] = useState(false);
  const [err, setErr] = useState("");
  const confirm = useConfirm();
  if (!charge) return <Empty>Chargement…</Empty>;
  const liste = [...versements].sort((a, b) => b.date.localeCompare(a.date) || b.cree_le.localeCompare(a.cree_le));
  const pnc = liste.filter((v) => v.de === "PNC");
  const somme = (l: typeof liste, k: "montant" | "libre") => l.reduce((s, v) => s + v[k], 0);

  return (
    <>
      <div className="mb-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        <Kpi label="Reçu de GROUPE PNC" value={eur(somme(pnc, "montant"))} />
        <Kpi label="Dont non affecté à une facture" value={eur(somme(pnc, "libre"))} />
        <Kpi label="Versé par CELAVIV" value={eur(somme(liste.filter((v) => v.de === "CELAVIV"), "montant"))} />
      </div>
      <Card
        title="Versements entre sociétés"
        action={
          <span className="no-print flex gap-2">
            {peutEcrire && (
              <Button small variant="primary" onClick={() => setForm(true)}>
                Ajouter un versement
              </Button>
            )}
            <ExportLink small table="versements">
              CSV
            </ExportLink>
          </span>
        }
      >
        <ErrorMsg>{err}</ErrorMsg>
        {liste.length ? (
          <Table pile heads={["Date", "Versé par", "Montant", "Affecté aux factures", "Note", ""]} nums={[2, 3]}>
            {liste.map((v) => (
              <tr key={v.id}>
                <td className="c-info whitespace-nowrap">{fdate(v.date)}</td>
                <td className="c-titre whitespace-nowrap">{SOCIETE[v.de]}</td>
                <td className="n c-mt">{eur(v.montant)}</td>
                <td className="n c-info" data-l="affecté">{v.de === "PNC" ? `${eur(v.affecte)} (${v.nb_factures})` : ""}
                  {v.depenses_affectees > 0 && <span className="block text-xs text-mut">dont {eur(v.depenses_affectees)} de dépenses</span>}</td>
                <td className="c-ligne">{v.note}</td>
                <td className="n c-act whitespace-nowrap">
                  <PiecesJointes type="versement" cible={v.id} titre={`versement du ${fdate(v.date)}, ${eur(v.montant)}`} />
                  {estAdmin && (
                    <Button
                      small
                      className="ml-1.5"
                      variant="danger"
                      onClick={() =>
                        confirm.ask(
                          `Supprimer ce versement de ${eur(v.montant)} ?${v.affecte > 0 || v.nb_factures ? " Les factures qu’il règle repasseront « à encaisser »." : ""}`,
                          async () => {
                            let r = await supabase.from("factures").update({ payee: false }).eq("versement_id", v.id);
                            for (const p of pieces.filter((x) => x.depenses_versement_id === v.id)) if (!r.error) r = await supabase.rpc("regler_depenses_piece", { p_id: p.id, p_date: null });
                            if (!r.error) r = await supabase.from("versements").update({ supprime_le: new Date().toISOString() }).eq("id", v.id);
                            setErr(r.error ? messageErreur(r.error) : "");
                            await recharger();
                          },
                        )
                      }
                    >
                      Suppr.
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>Aucun versement enregistré.</Empty>
        )}
      </Card>
      {form && <VersementForm open onClose={() => setForm(false)} />}
      {confirm.node}
    </>
  );
}
