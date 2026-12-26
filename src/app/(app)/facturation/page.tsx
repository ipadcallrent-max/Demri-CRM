"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useData } from "@/components/DataProvider";
import { LienFichier } from "@/components/Fichier";
import { PiecesJointes } from "@/components/PiecesJointes";
import { Big, Button, Card, Empty, ErrorMsg, ExportLink, Field, Kpi, Modal, Table, Tag, useConfirm } from "@/components/ui";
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
  const [filtre, setFiltre] = useState<"en_cours" | "payees" | "annulees" | "toutes">("en_cours");
  const [page, setPage] = useState(0);
  const [ouverte, setOuverte] = useState<string | null>(null);
  const [prepa, setPrepa] = useState(false);
  const confirm = useConfirm();

  useEffect(() => {
    etatService().then(setEtat, () => {});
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
    if (voulu && charge) {
      setCoche(new Set([`dossier:${voulu}`]));
      setPrepa(true);
    }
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
      etatService().then(setEtat, () => {});
      return r;
    } catch {
      // Coupure en route : l'action a pu aboutir, on ne propose pas de la refaire à l'aveugle.
      const r: Retour = { ok: false, message: "Connexion perdue avant la réponse. Vérifiez la liste des factures avant de recommencer." };
      setMsg(r);
      void recharger();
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

  // Une seule liste, brouillons compris, comme dans Dépenses : filtres en pilules, puis le tableau.
  const lignes = [...brouillons, ...emises].map((p) => {
    const e = p.statut === "brouillon" ? 0 : encaisse(p);
    const reste = Math.round((p.total - e) * 100) / 100;
    const retard = p.statut === "emise" && reste > 0 && p.echeance && p.echeance < today() ? Math.round((Date.parse(today()) - Date.parse(p.echeance)) / 86400000) : 0;
    const etatLigne = p.statut === "brouillon" ? "brouillon" : p.statut === "annulee" ? "annulee" : reste <= 0 ? "payee" : retard > 0 ? "retard" : "attente";
    return { p, e, reste, retard, etat: etatLigne as "brouillon" | "annulee" | "payee" | "retard" | "attente", part: partDepenses(p) };
  });
  type Ligne = (typeof lignes)[number];
  const enCours = lignes.filter((l) => l.etat === "brouillon" || l.etat === "retard" || l.etat === "attente");
  const payees = lignes.filter((l) => l.etat === "payee");
  const annulees = lignes.filter((l) => l.etat === "annulee");
  const choix = filtre === "payees" ? payees : filtre === "annulees" ? annulees : filtre === "toutes" ? lignes : enCours;
  const FILTRES = [
    ["en_cours", `En cours (${enCours.length})`],
    ["payees", `Payées (${payees.length})`],
    ["annulees", `Annulées (${annulees.length})`],
    ["toutes", `Toutes (${lignes.length})`],
  ] as const;
  const PAR_PAGE = 25;
  const pages = Math.max(1, Math.ceil(choix.length / PAR_PAGE));
  const pg = Math.min(page, pages - 1);
  const visiblesLignes = choix.slice(pg * PAR_PAGE, (pg + 1) * PAR_PAGE);
  const fiche = lignes.find((l) => l.p.id === ouverte) ?? null;

  const pastille = (l: Ligne) =>
    l.etat === "brouillon" ? (
      <Tag>Brouillon à relire</Tag>
    ) : l.etat === "annulee" ? (
      <Tag>Annulée</Tag>
    ) : l.etat === "payee" ? (
      <Tag ton="ok">Payée</Tag>
    ) : l.etat === "retard" ? (
      <Tag ton="bad">En retard de {l.retard} j</Tag>
    ) : (
      <Tag ton="info">{l.e > 0 ? `${eur(l.e)} reçus` : "À encaisser"}</Tag>
    );
  const emettreLigne = (p: Piece) =>
    confirm.ask(`Émettre la facture « ${p.titre} » de ${eur(p.total)} à GROUPE PNC ? Elle recevra son numéro définitif et ne pourra plus être modifiée ni supprimée.`, async () => void (await lancer(p.id, () => emettre(p.id))));

  return (
    <>
      <div className="mb-1 flex flex-wrap items-end justify-between gap-4">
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
        {peutEcrire && (
          <Button variant="primary" className="mb-6 !min-h-[52px] !px-6 !text-base" disabled={etat?.relie === false} onClick={() => setPrepa(true)}>
            Nouvelle facture
          </Button>
        )}
      </div>

      <div className="mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <Kpi label="Reste à facturer" value={eur(resteAFacturer)} />
        <Kpi label="En retard" value={<span className={enRetard.length ? "text-bad" : ""}>{eur(somme(enRetard))}</span>} />
        <Kpi label="Brouillons à relire" value={brouillons.length} />
        <Kpi label="Prochain numéro" value={<span className="text-base">{etat?.prochain ?? "…"}</span>} />
      </div>

      {etat && etat.message && <p className="mb-3 rounded-2xl bg-soft px-4 py-3 text-sm">{etat.message}</p>}
      {msg && (msg.ok ? msg.message && <p className="mb-3 rounded-2xl bg-soft px-4 py-3 text-sm font-semibold">{msg.message}</p> : <ErrorMsg>{msg.message}</ErrorMsg>)}

      <Card>
        <div className="filtres no-print" role="group" aria-label="Filtrer les factures">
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
          {emises.length > 0 && (
            <span className="sm:ml-auto">
              <ExportLink table="factures-emises" small>
                Export CSV
              </ExportLink>
            </span>
          )}
        </div>
        {choix.length ? (
          <Table pile heads={["Numéro", "Date", "Objet", "Total", "État", ""]} nums={[3]}>
            {visiblesLignes.map((l) => {
              const { p } = l;
              const terne = l.etat === "payee" || l.etat === "annulee";
              return (
                <tr key={p.id} className={terne ? "text-mut" : ""}>
                  <td className="c-titre">
                    <b className={l.etat === "annulee" ? "line-through" : l.etat === "brouillon" ? "font-medium text-mut" : ""}>{p.numero ?? "Brouillon"}</b>
                  </td>
                  <td className="c-info whitespace-nowrap">
                    {p.date ? fdate(p.date) : "à émettre"}
                    {p.echeance && !terne && <span className="block text-xs text-mut">échéance {fdate(p.echeance)}</span>}
                  </td>
                  <td className="c-ligne">
                    {p.titre}
                    <span className="block text-xs text-mut">{libelle(p)}</span>
                  </td>
                  <td className="n c-mt">{eur(p.total)}</td>
                  <td className="c-info">
                    {pastille(l)}
                    {l.etat === "annulee" && <span className="mt-0.5 block text-xs text-mut">avoir {p.avoir_numero}</span>}
                    {l.part > 0 && (l.etat === "attente" || l.etat === "retard") && (
                      <span className="mt-0.5 block text-xs text-mut">{p.depenses_reglees_le ? "dépenses réglées" : `dont ${eur(l.part)} de dépenses`}</span>
                    )}
                  </td>
                  <td className="n c-act">
                    <span className="inline-flex flex-wrap sm:justify-end gap-1.5">
                      {peutEcrire && l.etat === "brouillon" && (
                        <Button small variant="primary" disabled={!!occupe} onClick={() => emettreLigne(p)}>
                          {occupe === p.id ? "Émission…" : "Émettre"}
                        </Button>
                      )}
                      {l.etat === "retard" && (
                        <Button small variant="danger" disabled={!!occupe} onClick={() => setEnvoi({ piece: p, relance: true, reste: l.reste })}>
                          Relancer
                        </Button>
                      )}
                      {l.etat === "attente" && !p.envoyee_le && (
                        <Button small disabled={!!occupe} onClick={() => setEnvoi({ piece: p, relance: false, reste: l.reste })}>
                          Envoyer
                        </Button>
                      )}
                      <Button small onClick={() => setOuverte(p.id)}>
                        Ouvrir
                      </Button>
                    </span>
                  </td>
                </tr>
              );
            })}
          </Table>
        ) : (
          <Empty>{filtre === "en_cours" ? "Rien en cours : toutes les factures sont réglées." : lignes.length ? "Aucune facture dans cette liste." : "Aucune facture pour l’instant. Commencez par « Nouvelle facture »."}</Empty>
        )}
        {pages > 1 && (
          <div className="no-print mt-3 flex items-center justify-between gap-2 text-sm">
            <Button small disabled={pg === 0} onClick={() => setPage(pg - 1)}>
              ← Précédentes
            </Button>
            <span className="text-mut">
              Page {pg + 1} sur {pages}
            </span>
            <Button small disabled={pg >= pages - 1} onClick={() => setPage(pg + 1)}>
              Suivantes →
            </Button>
          </div>
        )}
      </Card>
      <p className="px-1 text-sm text-mut">
        Le paiement d’un dossier se marque sur sa fiche ou par un{" "}
        <Link href="/reglements" className="underline">
          règlement
        </Link>{" "}
        : il est reporté tout seul sur la facture.{" "}
        {etat?.reglages && (
          <a className="underline" href={etat.reglages} target="_blank" rel="noopener">
            Numérotation et fiche de la société
          </a>
        )}
      </p>

      {fiche && (
        <Modal open onClose={() => setOuverte(null)} title={fiche.p.numero ? `Facture ${fiche.p.numero}` : "Brouillon de facture"}>
          <p className="text-[15px]">
            <b className="font-semibold">{fiche.p.titre}</b>
            <span className="block text-sm text-mut">{libelle(fiche.p)}</span>
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
            <b className="text-2xl font-semibold tabular-nums">{eur(fiche.p.total)}</b>
            {pastille(fiche)}
          </div>
          <ul className="mt-3 space-y-1 text-sm text-mut">
            {fiche.p.date && (
              <li>
                Émise le {fdate(fiche.p.date)}
                {fiche.p.echeance && `, échéance le ${fdate(fiche.p.echeance)}`}
              </li>
            )}
            {fiche.p.statut === "emise" && fiche.e > 0 && fiche.reste > 0 && (
              <li>
                {eur(fiche.e)} reçus, reste {eur(fiche.reste)}
              </li>
            )}
            {fiche.p.statut === "emise" && fiche.part > 0 && <li>{fiche.p.depenses_reglees_le ? `Dépenses refacturées (${eur(fiche.part)}) réglées le ${fdate(fiche.p.depenses_reglees_le)}` : `Dépenses refacturées (${eur(fiche.part)}) à régler`}</li>}
            {fiche.p.envoyee_le && <li>Envoyée le {fdate(fiche.p.envoyee_le)}</li>}
            {fiche.p.relances > 0 && (
              <li>
                {fiche.p.relances} relance{fiche.p.relances > 1 ? "s" : ""}, la dernière le {fdate(fiche.p.relancee_le)}
              </li>
            )}
            {fiche.p.statut === "annulee" && <li>Annulée par l’avoir {fiche.p.avoir_numero}</li>}
          </ul>
          <div className="mt-5 flex flex-wrap gap-2">
            <LienFichier className="btn inline-flex items-center" href={`/facturation/${fiche.p.id}/pdf`} nom={`${fiche.p.numero ?? "brouillon"}.pdf`}>
              {fiche.p.statut === "brouillon" ? "Aperçu PDF" : "Voir le PDF"}
            </LienFichier>
            {fiche.p.statut !== "brouillon" && <PiecesJointes type="piece" cible={fiche.p.id} titre={`facture ${fiche.p.numero}`} />}
            {fiche.p.statut === "emise" && (
              <Button onClick={() => (setOuverte(null), setEnvoi({ piece: fiche.p, relance: false, reste: fiche.reste }))}>{fiche.p.envoyee_le ? "Renvoyer" : "Envoyer"}</Button>
            )}
            {fiche.etat === "retard" && (
              <Button variant="danger" onClick={() => (setOuverte(null), setEnvoi({ piece: fiche.p, relance: true, reste: fiche.reste }))}>
                Relancer
              </Button>
            )}
          </div>
          {peutEcrire && fiche.p.statut !== "annulee" && (
            <div className="mt-4 flex flex-wrap gap-2 border-t border-bd pt-4">
              {fiche.p.statut === "brouillon" && (
                <>
                  <Button variant="primary" disabled={!!occupe} onClick={() => (setOuverte(null), emettreLigne(fiche.p))}>
                    Émettre
                  </Button>
                  <Button disabled={!!occupe} onClick={() => (setOuverte(null), void lancer(fiche.p.id, () => abandonner(fiche.p.id)))}>
                    Abandonner le brouillon
                  </Button>
                </>
              )}
              {fiche.p.statut === "emise" && fiche.part > 0 && !fiche.p.depenses_reglees_le && (
                <Button variant="primary" disabled={!!occupe} onClick={() => (setOuverte(null), setReglement(fiche.p))}>
                  Dépenses réglées
                </Button>
              )}
              {fiche.p.statut === "emise" && fiche.part > 0 && fiche.p.depenses_reglees_le && (
                <Button
                  disabled={!!occupe}
                  onClick={() => (
                    setOuverte(null),
                    confirm.ask(`Annuler le règlement des dépenses de la facture ${fiche.p.numero} (${eur(fiche.part)}) ? Elles redeviendront dues et compteront de nouveau dans le solde.`, async () => void (await lancer(fiche.p.id, () => reglerDepenses(fiche.p.id, null))))
                  )}
                >
                  Annuler le règlement des dépenses
                </Button>
              )}
              {fiche.p.statut === "emise" && (
                <Button
                  variant="danger"
                  disabled={!!occupe}
                  onClick={() => (
                    setOuverte(null),
                    confirm.ask(`Annuler la facture ${fiche.p.numero} par un avoir ? L’avoir est définitif. Les dossiers et dépenses de cette facture redeviendront à facturer.`, async () => void (await lancer(fiche.p.id, () => annuler(fiche.p.id))))
                  )}
                >
                  Annuler par un avoir
                </Button>
              )}
            </div>
          )}
          <div className="mt-5 flex justify-end">
            <Button onClick={() => setOuverte(null)}>Fermer</Button>
          </div>
        </Modal>
      )}

      {prepa && (
        <Modal open onClose={() => setPrepa(false)} title="Nouvelle facture pour GROUPE PNC">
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
          {visibles.size > 0 && (
            <Button small className="mt-3" onClick={toutCocher}>
              {retenus.length === visibles.size ? "Tout décocher" : "Tout cocher"}
            </Button>
          )}

          <h3 className="mt-4 mb-1 text-sm font-semibold">Dossiers à facturer</h3>
          {dos.length ? (
            <ul className="divide-y divide-bd">
              {dos.map(({ d, reste }) => (
                <li key={d.id}>
                  <label className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 py-2">
                    <input type="checkbox" className="h-5 w-5 shrink-0" checked={coche.has(`dossier:${d.id}`)} onChange={() => bascule(`dossier:${d.id}`)} />
                    <span className="min-w-0 flex-1">
                      <b className="font-semibold">{d.client}</b>
                      <span className="block text-xs text-mut">
                        créé le {fdate(d.cree_le)}
                        {d.facture > 0 && `, déjà facturé ${eur(d.facture)}`}
                      </span>
                    </span>
                    <span className="tabular-nums">{eur(reste)}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Aucun dossier à facturer{mois ? " ce mois-ci" : ""}.</Empty>
          )}

          <h3 className="mt-4 mb-1 text-sm font-semibold">Dépenses payées par CELAVIV, refacturées à 50 %</h3>
          {dep.length ? (
            <ul className="divide-y divide-bd">
              {dep.map(({ d, part }) => (
                <li key={d.id}>
                  <label className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 py-2">
                    <input type="checkbox" className="h-5 w-5 shrink-0" checked={coche.has(`depense:${d.id}`)} onChange={() => bascule(`depense:${d.id}`)} />
                    <span className="min-w-0 flex-1">
                      <b className="font-semibold">{d.libelle}</b>
                      <span className="block text-xs text-mut">
                        {d.categorie} · {fdate(d.date)} · dépense de {eur(d.montant)}
                      </span>
                    </span>
                    <span className="tabular-nums">{eur(part)}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Aucune dépense à refacturer{mois ? " ce mois-ci" : ""}.</Empty>
          )}

          {retenus.length > 0 && (
            <Field label="Titre de la facture">
              <input className="inp w-full" value={titre} placeholder={titreDefaut} maxLength={300} onChange={(e) => setTitre(e.target.value)} />
            </Field>
          )}
          <p className="mt-3 text-sm text-mut">Rien n’est émis à cette étape : vous relirez l’aperçu du brouillon avant d’émettre.</p>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <span>
              {retenus.length} ligne{retenus.length > 1 ? "s" : ""} · <b className="tabular-nums">{eur(total)}</b>
            </span>
            <span className="flex gap-2">
              <Button onClick={() => setPrepa(false)}>Annuler</Button>
              <Button
                variant="primary"
                disabled={!!occupe || !retenus.length || etat?.relie === false}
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
                    setPrepa(false);
                    setFiltre("en_cours");
                    if (r.id) setOuverte(r.id);
                  }
                }}
              >
                {occupe === "preparer" ? "Préparation…" : "Préparer le brouillon"}
              </Button>
            </span>
          </div>
        </Modal>
      )}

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
