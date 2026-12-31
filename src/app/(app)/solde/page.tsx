"use client";

import Link from "next/link";
import { useData } from "@/components/DataProvider";
import { Big, Button, Card, Empty, Table } from "@/components/ui";
import { dateHeure, eur, titreSolde } from "@/lib/format";

export default function Solde() {
  const { solde, charge } = useData();
  if (!charge) return <Empty>Chargement…</Empty>;
  const s = solde!;
  const lignes: [string, string, number, string][] = [
    ["A", "Dossiers : reste dû par GROUPE PNC (à facturer − factures payées)", s.a_restes_dus, ""],
    ["B", "Dépenses payées par CELAVIV : part de GROUPE PNC (50 %), hors parts déjà réglées sur facture", s.b_part_pnc_depenses_celaviv, "+ "],
    ["C", "Dépenses payées par GROUPE PNC : part de CELAVIV (50 %)", s.c_part_celaviv_depenses_pnc, "− "],
    ["D", "Versements de GROUPE PNC non affectés à une facture", s.d_versements_pnc, "− "],
    ["E", "Versements de CELAVIV à GROUPE PNC", s.e_versements_celaviv, "+ "],
  ];

  return (
    <>
      <Big label={titreSolde(s.solde).qui} sub={`Résultat au ${dateHeure(new Date().toISOString())}`}>
        {titreSolde(s.solde).montant}
      </Big>
      <Card title="Détail du calcul" action={<Button className="no-print" small onClick={() => window.print()}>Imprimer ou PDF</Button>}>
        <Table heads={["", "Poste", "Montant"]} nums={[2]}>
          {lignes.map(([k, l, v, signe]) => (
            <tr key={k}>
              <td className="font-bold">{k}</td>
              <td>{l}</td>
              <td className="n">
                {signe}
                {eur(v)}
              </td>
            </tr>
          ))}
          <tr>
            <td />
            <td className="font-bold">Solde net (A + B − C − D + E)</td>
            <td className={`n font-bold ${s.solde >= 0 ? "text-ok" : "text-bad"}`}>{eur(s.solde)}</td>
          </tr>
        </Table>
        <p className="mt-2 text-sm text-mut">
          Les dépenses sont toujours partagées à 50 %. Elles s’ajoutent ou se déduisent de ce que GROUPE PNC doit sur les dossiers, sauf la part refacturée qu’une facture marque réglée (onglet Facturation), qui sort alors du solde. Un versement qui règle des factures, ou leur part de dépenses, les marque payées ; seule sa part non affectée apparaît en D.
        </p>
      </Card>
      <p className="no-print text-sm text-mut">
        Les versements s’enregistrent dans l’onglet{" "}
        <Link href="/reglements" className="underline">
          Règlements
        </Link>
        .
      </p>
    </>
  );
}
