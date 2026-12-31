"use client";

import { useState } from "react";
import { useData } from "@/components/DataProvider";
import { DepenseForm } from "@/components/forms";
import { LienFichier } from "@/components/Fichier";
import { PiecesJointes } from "@/components/PiecesJointes";
import {
  Button,
  Card,
  Empty,
  ErrorMsg,
  Kpi,
  Table,
  Tag,
  useConfirm,
  ExportLink,
} from "@/components/ui";
import { eur, date as fdate, messageErreur, moitie, SOCIETE } from "@/lib/format";
import type { Depense } from "@/lib/types";

export default function Depenses() {
  const {
    depenses,
    pieces,
    solde,
    charge,
    peutEcrire,
    estAdmin,
    supabase,
    recharger,
    nom,
  } = useData();
  const [filtre, setFiltre] = useState<
    "en_cours" | "a_refacturer" | "refacturees" | "archivees" | "toutes"
  >("en_cours");
  const [page, setPage] = useState(0);
  const [form, setForm] = useState<Depense | "new" | null>(null);
  const [err, setErr] = useState("");
  const confirm = useConfirm();
  if (!charge) return <Empty>Chargement…</Empty>;
  const s = solde!;

  const parCat = Object.entries(
    depenses.reduce<Record<string, number>>(
      (a, x) => ((a[x.categorie] = (a[x.categorie] ?? 0) + x.montant), a),
      {},
    ),
  ).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...parCat.map((x) => x[1]));
  // Refacturée = sa moitié figure sur une facture émise à GROUPE PNC.
  const emise = (x: Depense) =>
    x.piece_id
      ? (pieces.find((p) => p.id === x.piece_id && p.statut === "emise") ??
        null)
      : null;
  const aRefacturer = depenses.filter(
    (x) => x.paye_par === "CELAVIV" && !emise(x),
  );
  // Archivée = sa part refacturée a été réglée par GROUPE PNC.
  const reglee = (x: Depense) => emise(x)?.depenses_reglees_le ?? null;
  const refacturees = depenses.filter((x) => emise(x) && !reglee(x));
  const archivees = depenses.filter((x) => reglee(x));
  const enCours = depenses.filter((x) => !reglee(x));
  const choix =
    filtre === "a_refacturer"
      ? aRefacturer
      : filtre === "refacturees"
        ? refacturees
        : filtre === "archivees"
          ? archivees
          : filtre === "en_cours"
            ? enCours
            : depenses;
  const liste = [...choix].sort(
    (a, b) =>
      b.date.localeCompare(a.date) || b.cree_le.localeCompare(a.cree_le),
  );
  const PAR_PAGE = 25;
  const pages = Math.max(1, Math.ceil(liste.length / PAR_PAGE));
  const p = Math.min(page, pages - 1);
  const visibles = liste.slice(p * PAR_PAGE, (p + 1) * PAR_PAGE);
  const FILTRES = [
    ["en_cours", `En cours (${enCours.length})`],
    ["a_refacturer", `À refacturer (${aRefacturer.length})`],
    ["refacturees", `Refacturées, à régler (${refacturees.length})`],
    ["archivees", `Archivées, réglées (${archivees.length})`],
    ["toutes", `Toutes (${depenses.length})`],
  ] as const;

  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        {peutEcrire && (
          <Button variant="primary" onClick={() => setForm("new")}>
            Nouvelle dépense
          </Button>
        )}
        <ExportLink table="depenses">Export CSV</ExportLink>
      </div>
      <div className="mb-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <Kpi label="Total des dépenses" value={eur(s.depenses_total)} />
        <Kpi label="Payé par CELAVIV" value={eur(s.depenses_celaviv)} />
        <Kpi label="Payé par GROUPE PNC" value={eur(s.depenses_pnc)} />
        <Kpi label="Part de chacun (50 %)" value={eur(depenses.reduce((t, x) => t + moitie(x.montant), 0))} />
      </div>
      {parCat.length > 0 && (
        <Card title="Par catégorie">
          <ul className="space-y-1.5">
            {parCat.map(([c, m]) => (
              <li key={c} className="flex items-center gap-2 text-sm">
                <span className="w-28 shrink-0">{c}</span>
                <span
                  className="h-2 rounded bg-gold"
                  style={{ width: `${Math.max(3, (m / max) * 55)}%` }}
                  aria-hidden
                />
                <span className="tabular-nums">{eur(m)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card>
        <div
          className="filtres no-print"
          role="group"
          aria-label="Filtrer les dépenses"
        >
          {FILTRES.map(([k, l]) => (
            <button
              key={k}
              type="button"
              className={`navlink ${filtre === k ? "on" : ""}`}
              aria-pressed={filtre === k}
              onClick={() => {
                setFiltre(k);
                setPage(0);
              }}
            >
              {l}
            </button>
          ))}
        </div>
        <ErrorMsg>{err}</ErrorMsg>
        {liste.length ? (
          <Table
            pile
            heads={["Date", "Catégorie", "Libellé", "Payé par", "Montant", ""]}
            nums={[4]}
          >
            {visibles.map((x) => {
              const fac = emise(x);
              return (
                <tr key={x.id} className={fac ? "text-mut" : ""}>
                  <td className="c-info whitespace-nowrap">{fdate(x.date)}</td>
                  <td className="c-info">
                    <Tag>{x.categorie}</Tag>
                  </td>
                  <td className="c-titre">
                    {x.libelle}
                    <div className="text-xs text-mut">{nom(x.cree_par)}</div>
                    {fac && (
                      <LienFichier
                        className="text-xs underline"
                        href={`/facturation/${fac.id}/pdf`}
                        nom={`${fac.numero}.pdf`}
                      >
                        Refacturée à 50 % sur {fac.numero}
                        {fac.depenses_reglees_le
                          ? `, réglée le ${fdate(fac.depenses_reglees_le)}`
                          : ""}
                      </LienFichier>
                    )}
                  </td>
                  <td className="c-info whitespace-nowrap" data-l="par">{SOCIETE[x.paye_par]}</td>
                  <td className="n c-mt">{eur(x.montant)}</td>
                  <td className="n c-act whitespace-nowrap">
                    <PiecesJointes
                      type="depense"
                      cible={x.id}
                      titre={`dépense « ${x.libelle} »`}
                    />
                    {peutEcrire && !fac && (
                      <span className="ml-1.5 inline-flex gap-1.5">
                        <Button small onClick={() => setForm(x)}>
                          Modifier
                        </Button>
                        {estAdmin && (
                          <Button
                            small
                            variant="danger"
                            onClick={() =>
                              confirm.ask(
                                `Supprimer la dépense « ${x.libelle} » ?`,
                                async () => {
                                  const { error } = await supabase
                                    .from("depenses")
                                    .update({
                                      supprime_le: new Date().toISOString(),
                                    })
                                    .eq("id", x.id);
                                  setErr(error ? messageErreur(error) : "");
                                  await recharger();
                                },
                              )
                            }
                          >
                            Suppr.
                          </Button>
                        )}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </Table>
        ) : (
          <Empty>
            {filtre === "toutes" || filtre === "en_cours"
              ? "Aucune dépense en cours."
              : filtre === "a_refacturer"
                ? "Tout est refacturé."
                : filtre === "archivees"
                  ? "Aucune dépense réglée pour l’instant."
                  : "Aucune dépense refacturée en attente de règlement."}
          </Empty>
        )}
        {pages > 1 && (
          <div className="no-print mt-3 flex items-center justify-between gap-2 text-sm">
            <Button small disabled={p === 0} onClick={() => setPage(p - 1)}>
              ← Précédentes
            </Button>
            <span className="text-mut">
              Page {p + 1} sur {pages}
            </span>
            <Button
              small
              disabled={p >= pages - 1}
              onClick={() => setPage(p + 1)}
            >
              Suivantes →
            </Button>
          </div>
        )}
      </Card>
      {form && (
        <DepenseForm
          open
          depense={form === "new" ? undefined : form}
          onClose={() => setForm(null)}
        />
      )}
      {confirm.node}
    </>
  );
}
