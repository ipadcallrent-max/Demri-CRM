"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useData } from "@/components/DataProvider";
import { PiecesJointes } from "@/components/PiecesJointes";
import { Big, Button, Card, Empty, ErrorMsg, ExportLink, Field, Table, Tag, useConfirm } from "@/components/ui";
import { eur, date as fdate, today } from "@/lib/format";
import { partDepenses, type Piece } from "@/lib/types";
import { abandonner, annuler, emettre, etatService, preparer, reglerDepenses, type Etat, type Retour } from "./actions";
import { Envoi, Reglement } from "./Envoi";

const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const nomMois = (m: string) => `${MOIS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;

function Facturation() {
  const { dossiers, depenses, factures, pieces, charge, peutEcrire, recharger } = useData();
  const voulu = useSearchParams().get("dossier");
  const [mois, setMois] = useState("");
  const [coche, setCoche] = useState<Set<string>>(new Set());
  const [titre, setTitre] = useState("");
  const [msg, setMsg] = useState<Retour | null>(null);
  const [occupe, setOccupe] = useState("");
  const [etat, setEtat] = useState<Etat | null>(null);
  const [envoi, setEnvoi] = useState<{ piece: Piece; relance: boolean; reste: number } | null>(null);
  const [reglement, setReglement] = useState<Piece | null>(null);
  const confirm = useConfirm();

  useEffect(() => {
    etatService().then(setEtat);
  }, []);

  // Ce qui est déjà retenu dans un brouillon ne se propose pas une seconde fois.
  const pris = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pieces) if (p.statut === "brouillon") for (const l of p.lignes) m.set(`${l.type}:${l.id}`, (m.get(`${l.type}:${l.id}`) ?? 0) + Number(l.montant));
    return m;
  }, [pieces]);

  const aFacturer = useMemo(
    () =>
      dossiers
        .filter((d) => d.statut !== "annule")
        .map((d) => ({ d, reste: Math.round((d.montant - d.facture - (pris.get(`dossier:${d.id}`) ?? 0)) * 100) / 100 }))
        .filter((x) => x.reste > 0)
        .sort((a, b) => a.d.cree_le.localeCompare(b.d.cree_le)),
    [dossiers, pris],
  );
  const aRefacturer = useMemo(
    () =>
      depenses
        .filter((d) => d.paye_par === "CELAVIV" && !d.piece_id && !pris.has(`depense:${d.id}`))
        .map((d) => ({ d, part: Math.round(d.montant * 50) / 100 }))
        .sort((a, b) => a.d.date.localeCompare(b.d.date)),
    [depenses, pris],
  );
  const listeMois = useMemo(
    () => [...new Set([...aFacturer.map((x) => x.d.cree_le.slice(0, 7)), ...aRefacturer.map((x) => x.d.date.slice(0, 7))])].sort().reverse(),
    [aFacturer, aRefacturer],
  );

  // Arrivée depuis une fiche dossier : ce dossier seul est coché.
  useEffect(() => {
    if (voulu && charge) setCoche(new Set([`dossier:${voulu}`]));
  }, [voulu, charge]);

  if (!charge) return <Empty>Chargement…</Empty>;

  const dos = aFacturer.filter((x) => !mois || x.d.cree_le.slice(0, 7) === mois);
  const dep = aRefacturer.filter((x) => !mois || x.d.date.slice(0, 7) === mois);
  const visibles = new Set([...dos.map((x) => `dossier:${x.d.id}`), ...dep.map((x) => `depense:${x.d.id}`)]);
  const retenus = [...coche].filter((k) => visibles.has(k));
  const total = dos.filter((x) => coche.has(`dossier:${x.d.id}`)).reduce((s, x) => s + x.reste, 0) + dep.filter((x) => coche.has(`depense:${x.d.id}`)).reduce((s, x) => s + x.part, 0);
  const bascule = (k: string) =>
    setCoche((c) => {
      const n = new Set(c);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const toutCocher = () => setCoche(retenus.length === visibles.size ? new Set() : new Set(visibles));

  const unSeul = retenus.length === 1 && retenus[0].startsWith("dossier:") ? dos.find((x) => `dossier:${x.d.id}` === retenus[0]) : null;
  const titreDefaut = unSeul ? `Dossier ${unSeul.d.client}` : mois ? `Prestations et frais de ${nomMois(mois)}` : "Prestations et frais";

  const lancer = async (cle: string, f: () => Promise<Retour>) => {
    setOccupe(cle);
    setMsg(null);
    try {
      const r = await f();
      setMsg(r);
      await recharger();
      etatService().then(setEtat);
      return r;
    } finally {
      setOccupe("");
    }
  };

  const libelle = (p: Piece) =>
    p.lignes
      .map((l) => (l.type === "dossier" ? (dossiers.find((d) => d.id === l.id)?.client ?? "dossier") : `50 % ${depenses.find((d) => d.id === l.id)?.libelle ?? "dépense"}`))
      .join(", ");
  const brouillons = pieces.filter((p) => p.statut === "brouillon");
  const emises = pieces.filter((p) => p.statut !== "brouillon").sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || (b.numero ?? "").localeCompare(a.numero ?? ""));
  // Encaissé = factures de dossier payées + part de dépenses si elle est marquée réglée.
  const encaisse = (p: Piece) => Math.round((factures.filter((f) => f.piece_id === p.id && f.payee).reduce((s, f) => s + f.montant, 0) + (p.depenses_reglees_le ? partDepenses(p) : 0)) * 100) / 100;

  // L'en-tête : ce que GROUPE PNC doit sur les factures émises, et ce qu'il y a à faire.
  const ouvertes = emises
    .filter((p) => p.statut === "emise")
    .map((p) => ({ p, reste: Math.round((p.total - encaisse(p)) * 100) / 100 }))
    .filter((x) => x.reste > 0);
  const enRetard = ouvertes.filter((x) => x.p.echeance && x.p.echeance < today()).sort((a, b) => (a.p.echeance ?? "").localeCompare(b.p.echeance ?? ""));
  const somme = (l: { reste: number }[]) => l.reduce((s, x) => s + x.reste, 0);
  const resteAFacturer = aFacturer.reduce((s, x) => s + x.reste, 0) + aRefacturer.reduce((s, x) => s + x.part, 0);
  const pire = enRetard[0];

  return (
    <>
      <Big
        label="GROUPE PNC doit sur les factures émises"
        sub={
          ouvertes.length ? (
            <>
              sur {ouvertes.length} facture{ouvertes.length > 1 ? "s" : ""}
              {enRetard.length > 0 && (
                <>
                  , dont <b className="font-semibold text-bad">{eur(somme(enRetard))} en retard</b>
                </>
              )}
            </>
          ) : (
            "Aucune facture en attente de règlement."
          )
        }
      >
        {eur(somme(ouvertes))}
      </Big>
      {(pire || brouillons.length > 0 || resteAFacturer > 0) && (
        <div className="mb-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {pire && (
            <div className="kpi">
              <span className="block text-sm text-mut">À relancer</span>
              <b className="mt-1.5 block text-lg font-semibold">{pire.p.numero}</b>
              <span className="block text-[15px] text-mut">
                {eur(pire.reste)}, échue depuis {Math.round((Date.parse(today()) - Date.parse(pire.p.echeance!)) / 86400000)} j
              </span>
              <Button small className="mt-3" variant="danger" onClick={() => setEnvoi({ piece: pire.p, relance: true, reste: pire.reste })}>
                Relancer
              </Button>
            </div>
          )}
          {brouillons.length > 0 && (
            <div className="kpi">
              <span className="block text-sm text-mut">{brouillons.length > 1 ? `${brouillons.length} brouillons à relire` : "Brouillon à relire"}</span>
              <b className="mt-1.5 block text-lg font-semibold">{brouillons[0].titre}</b>
              <span className="block text-[15px] text-mut">{eur(brouillons[0].total)}</span>
              <a className="btn btn-s mt-3 inline-flex items-center" href="#brouillons">
                Relire et émettre
              </a>
            </div>
          )}
          {resteAFacturer > 0 && (
            <div className="kpi">
              <span className="block text-sm text-mut">Reste à facturer</span>
              <b className="mt-1.5 block text-lg font-semibold tabular-nums">{eur(resteAFacturer)}</b>
              <span className="block text-[15px] text-mut">
                {aFacturer.length} dossier{aFacturer.length > 1 ? "s" : ""}, {aRefacturer.length} dépense{aRefacturer.length > 1 ? "s" : ""} à 50 %
              </span>
              <a className="btn btn-s mt-3 inline-flex items-center" href="#preparer">
                Préparer
              </a>
            </div>
          )}
        </div>
      )}
      {etat && etat.message && <p className="mb-3 rounded-lg bg-soft px-3 py-2 text-sm">{etat.message}</p>}
      {etat?.relie && (
        <p className="mb-3 text-sm text-mut">
          {etat.prochain && (
            <>
              La prochaine facture émise portera le numéro <b className="text-tx">{etat.prochain}</b>, attribué automatiquement.{" "}
            </>
          )}
          {etat.reglages && (
            <a className="underline" href={etat.reglages} target="_blank" rel="noopener">
              Changer le numéro de départ, le préfixe ou la fiche de la société
            </a>
          )}
        </p>
      )}
      {msg && (msg.ok ? msg.message && <p className="mb-3 rounded-lg bg-soft px-3 py-2 text-sm font-semibold">{msg.message}</p> : <ErrorMsg>{msg.message}</ErrorMsg>)}

      {brouillons.length > 0 && (
        <div id="brouillons" className="scroll-mt-4" />
      )}
      {brouillons.length > 0 && (
        <Card title="Brouillons à relire">
          <p className="mb-2 text-sm text-mut">Un brouillon n’a pas de numéro : ouvrez l’aperçu, puis émettez ou abandonnez.</p>
          <ul className="divide-y divide-bd">
            {brouillons.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
                <b>{p.titre}</b>
                <span className="tabular-nums">{eur(p.total)}</span>
                <span className="text-sm text-mut">{libelle(p)}</span>
                <span className="ml-auto flex flex-wrap gap-1.5">
                  <a className="btn btn-s inline-flex items-center" href={`/facturation/${p.id}/pdf`} target="_blank" rel="noopener">
                    Aperçu PDF
                  </a>
                  {peutEcrire && (
                    <>
                      <Button
                        small
                        variant="primary"
                        disabled={!!occupe}
                        onClick={() => confirm.ask(`Émettre la facture « ${p.titre} » de ${eur(p.total)} à GROUPE PNC ? Elle recevra son numéro définitif et ne pourra plus être modifiée ni supprimée.`, async () => void (await lancer(p.id, () => emettre(p.id))))}
                      >
                        {occupe === p.id ? "Émission…" : "Émettre"}
                      </Button>
                      <Button small disabled={!!occupe} onClick={() => lancer(p.id, () => abandonner(p.id))}>
                        Abandonner
                      </Button>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div id="preparer" className="scroll-mt-4" />
      <Card title="Préparer une facture pour GROUPE PNC">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1 block text-sm font-semibold">Mois</span>
            <select className="inp" value={mois} onChange={(e) => setMois(e.target.value)}>
              <option value="">Tous les mois</option>
              {listeMois.map((m) => (
                <option key={m} value={m}>
                  {nomMois(m)}
                </option>
              ))}
            </select>
          </label>
          {visibles.size > 0 && <Button onClick={toutCocher}>{retenus.length === visibles.size ? "Tout décocher" : "Tout cocher"}</Button>}
        </div>

        <h3 className="mt-4 mb-1 text-sm font-bold">Dossiers à facturer</h3>
        {dos.length ? (
          <ul className="divide-y divide-bd">
            {dos.map(({ d, reste }) => (
              <li key={d.id}>
                <label className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <input type="checkbox" checked={coche.has(`dossier:${d.id}`)} onChange={() => bascule(`dossier:${d.id}`)} />
                  <b>{d.client}</b>
                  <span className="text-sm text-mut">créé le {fdate(d.cree_le)}</span>
                  {d.facture > 0 && <span className="text-sm text-mut">déjà facturé {eur(d.facture)}</span>}
                  <span className="ml-auto tabular-nums">{eur(reste)}</span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>Aucun dossier à facturer{mois ? " ce mois-ci" : ""}.</Empty>
        )}

        <h3 className="mt-4 mb-1 text-sm font-bold">Dépenses payées par CELAVIV, à refacturer à 50 %</h3>
        {dep.length ? (
          <ul className="divide-y divide-bd">
            {dep.map(({ d, part }) => (
              <li key={d.id}>
                <label className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <input type="checkbox" checked={coche.has(`depense:${d.id}`)} onChange={() => bascule(`depense:${d.id}`)} />
                  <b>{d.libelle}</b>
                  <span className="text-sm text-mut">
                    {d.categorie} · {fdate(d.date)} · dépense de {eur(d.montant)}
                  </span>
                  <span className="ml-auto tabular-nums">{eur(part)}</span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>Aucune dépense à refacturer{mois ? " ce mois-ci" : ""}.</Empty>
        )}

        {peutEcrire && retenus.length > 0 && (
          <div className="mt-4 border-t border-bd pt-3">
            <Field label="Titre de la facture">
              <input className="inp w-full" value={titre} placeholder={titreDefaut} maxLength={300} onChange={(e) => setTitre(e.target.value)} />
            </Field>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <span>
                {retenus.length} ligne{retenus.length > 1 ? "s" : ""} · total <b className="tabular-nums">{eur(total)}</b>
              </span>
              <Button
                variant="primary"
                disabled={!!occupe || etat?.relie === false}
                onClick={async () => {
                  const r = await lancer("preparer", () =>
                    preparer({
                      dossiers: retenus.filter((k) => k.startsWith("dossier:")).map((k) => k.slice(8)),
                      depenses: retenus.filter((k) => k.startsWith("depense:")).map((k) => k.slice(8)),
                      titre: titre.trim() || titreDefaut,
                      mois: mois || undefined,
                    }),
                  );
                  if (r.ok) {
                    setCoche(new Set());
                    setTitre("");
                  }
                }}
              >
                {occupe === "preparer" ? "Préparation…" : "Préparer le brouillon"}
              </Button>
            </div>
            <p className="mt-2 text-sm text-mut">Rien n’est émis à cette étape : vous relirez l’aperçu avant d’émettre.</p>
          </div>
        )}
      </Card>

      <Card title="Factures émises" action={emises.length > 0 && <ExportLink table="factures-emises" small>Export CSV</ExportLink>}>
        {emises.length ? (
          <Table heads={["Numéro", "Date", "Objet", "Total", "État", ""]} nums={[3]}>
            {emises.map((p) => {
              const e = encaisse(p);
              const annulee = p.statut === "annulee";
              const part = partDepenses(p);
              const soldee = e >= p.total;
              const reste = Math.round((p.total - e) * 100) / 100;
              const retard = !annulee && !soldee && p.echeance && p.echeance < today() ? Math.round((Date.parse(today()) - Date.parse(p.echeance)) / 86400000) : 0;
              return (
                <tr key={p.id} className={annulee || soldee ? "text-mut" : ""}>
                  <td>
                    <b className={annulee ? "line-through" : ""}>{p.numero}</b>
                  </td>
                  <td className="whitespace-nowrap">
                    {fdate(p.date)}
                    {p.echeance && !annulee && <span className="block text-xs text-mut">échéance {fdate(p.echeance)}</span>}
                  </td>
                  <td>
                    {p.titre}
                    <span className="block text-xs text-mut">{libelle(p)}</span>
                  </td>
                  <td className="n">{eur(p.total)}</td>
                  <td>
                    {annulee ? (
                      <Tag>Annulée par l’avoir {p.avoir_numero}</Tag>
                    ) : soldee ? (
                      <Tag ton="ok">Payée</Tag>
                    ) : (
                      <>
                        {retard > 0 ? <Tag ton="bad">En retard de {retard} j</Tag> : <Tag ton="info">{e > 0 ? `${eur(e)} reçus sur ${eur(p.total)}` : "À encaisser"}</Tag>}
                        {retard > 0 && e > 0 && <span className="ml-1.5 text-sm text-mut">{eur(e)} reçus</span>}
                      </>
                    )}
                    {!annulee && part > 0 && (
                      <span className="mt-0.5 block text-xs text-mut">
                        {p.depenses_reglees_le ? `Dépenses (${eur(part)}) réglées le ${fdate(p.depenses_reglees_le)}` : `Dépenses (${eur(part)}) à régler`}
                      </span>
                    )}
                    {!annulee && (p.envoyee_le || p.relances > 0) && (
                      <span className="block text-xs text-mut">
                        {p.envoyee_le && `Envoyée le ${fdate(p.envoyee_le)}`}
                        {p.envoyee_le && p.relances > 0 && " · "}
                        {p.relances > 0 && `${p.relances} relance${p.relances > 1 ? "s" : ""}, la dernière le ${fdate(p.relancee_le)}`}
                      </span>
                    )}
                  </td>
                  <td className="n">
                    <a className="underline" href={`/facturation/${p.id}/pdf`} target="_blank" rel="noopener">
                      PDF
                    </a>
                    <span className="ml-2 inline-block">
                      <PiecesJointes type="piece" cible={p.id} titre={`facture ${p.numero}`} />
                    </span>
                    {!annulee && (
                      <Button small className="ml-2" disabled={!!occupe} onClick={() => setEnvoi({ piece: p, relance: false, reste })}>
                        Envoyer
                      </Button>
                    )}
                    {!annulee && retard > 0 && (
                      <Button small className="ml-2" disabled={!!occupe} onClick={() => setEnvoi({ piece: p, relance: true, reste })}>
                        Relancer
                      </Button>
                    )}
                    {peutEcrire && !annulee && part > 0 && !p.depenses_reglees_le && (
                      <Button small className="ml-2" disabled={!!occupe} onClick={() => setReglement(p)}>
                        Dépenses réglées
                      </Button>
                    )}
                    {peutEcrire && !annulee && part > 0 && p.depenses_reglees_le && (
                      <Button
                        small
                        className="ml-2"
                        disabled={!!occupe}
                        onClick={() => confirm.ask(`Annuler le règlement des dépenses de la facture ${p.numero} (${eur(part)}) ? Elles redeviendront dues et compteront de nouveau dans le solde.`, async () => void (await lancer(p.id, () => reglerDepenses(p.id, null))))}
                      >
                        Annuler le règlement
                      </Button>
                    )}
                    {peutEcrire && !annulee && (
                      <Button
                        small
                        className="ml-2"
                        disabled={!!occupe}
                        onClick={() => confirm.ask(`Annuler la facture ${p.numero} par un avoir ? L’avoir est définitif. Les dossiers et dépenses de cette facture redeviendront à facturer.`, async () => void (await lancer(p.id, () => annuler(p.id))))}
                      >
                        {occupe === p.id ? "Annulation…" : "Annuler par un avoir"}
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </Table>
        ) : (
          <Empty>Aucune facture émise depuis ce CRM pour l’instant.</Empty>
        )}
        <p className="mt-3 text-sm text-mut">
          Le paiement d’une facture se marque sur la fiche du <Link href="/dossiers" className="underline">dossier</Link> ou par un versement : il est reporté tout seul sur la facture. La part de dépenses refacturée se marque réglée ici, avec « Dépenses réglées » : ces dépenses passent alors en archivé et sortent du solde.
        </p>
      </Card>
      {envoi && <Envoi {...envoi} peutEcrire={peutEcrire} onClose={() => setEnvoi(null)} onFait={recharger} />}
      {reglement && (
        <Reglement
          piece={reglement}
          part={partDepenses(reglement)}
          onClose={() => setReglement(null)}
          onFait={async (r) => {
            setReglement(null);
            setMsg(r);
            await recharger();
          }}
        />
      )}
      {confirm.node}
    </>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<Empty>Chargement…</Empty>}>
      <Facturation />
    </Suspense>
  );
}
