"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { synchroniserPaiements } from "@/app/(app)/facturation/actions";
import type { Depense, Dossier, Facture, FacturePaiement, Journal, Piece, PieceJointe, Profil, Solde, Versement } from "@/lib/types";

type Data = {
  dossiers: Dossier[];
  factures: Facture[];
  depenses: Depense[];
  versements: Versement[];
  journal: Journal[];
  profils: Profil[];
  solde: Solde | null;
  pieces: Piece[];
  paiements: FacturePaiement[];
  jointes: PieceJointe[];
};

type Ctx = Data & {
  moi: Profil;
  peutEcrire: boolean;
  estAdmin: boolean;
  charge: boolean;
  /** Le dernier chargement a échoué : les chiffres affichés datent de `majLe`. */
  echec: boolean;
  majLe: Date | null;
  supabase: ReturnType<typeof createClient>;
  recharger: () => Promise<void>;
  nom: (id: string | null) => string;
};

const DataContext = createContext<Ctx | null>(null);

const VIDE: Data = { dossiers: [], factures: [], depenses: [], versements: [], journal: [], profils: [], solde: null, pieces: [], paiements: [], jointes: [] };

const num = <T,>(rows: T[] | null, keys: (keyof T)[]): T[] =>
  (rows ?? []).map((r) => {
    const o = { ...r };
    keys.forEach((k) => ((o as Record<keyof T, unknown>)[k] = Number(o[k])));
    return o;
  });

export function DataProvider({ moi, children }: { moi: Profil; children: React.ReactNode }) {
  const supabase = useMemo(() => createClient(), []);
  const [data, setData] = useState<Data>(VIDE);
  const [charge, setCharge] = useState(false);
  const [echec, setEchec] = useState(false);
  const [majLe, setMajLe] = useState<Date | null>(null);
  const essai = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const recharger = useCallback(async () => {
    const n = ++essai.current;
    // Sans session, la base répondrait « rien » : mieux vaut se reconnecter que montrer un solde à zéro.
    const { data: s, error: sansSession } = await supabase.auth.getSession();
    if (!s.session) {
      if (!sansSession && navigator.onLine) location.href = "/login";
      else setEchec(true);
      return;
    }
    const [dos, fac, dep, ver, jou, pro, sol, pie, pai, joi] = await Promise.all([
      supabase.from("vue_dossiers").select("*"),
      supabase.from("factures").select("*").is("supprime_le", null),
      supabase.from("depenses").select("*").is("supprime_le", null),
      supabase.from("vue_versements").select("*"),
      supabase.from("journal").select("id, le, utilisateur, description").order("id", { ascending: false }).limit(200),
      supabase.from("profils").select("*").order("nom"),
      supabase.from("vue_solde").select("*").single(),
      supabase.from("pieces").select("*").order("cree_le", { ascending: false }),
      supabase.from("facture_paiements").select("facture_id, paiement_id, montant, date"),
      supabase.from("pieces_jointes").select("*"),
    ]);
    if (n !== essai.current) return; // un chargement plus récent est parti entre-temps
    // Réseau coupé : on garde les derniers chiffres reçus, jamais des zéros.
    if ([dos, fac, dep, ver, sol].some((r) => r.error)) return setEchec(true);
    setEchec(false);
    setMajLe(new Date());
    setData((avant) => ({
      dossiers: num<Dossier>(dos.data, ["montant", "facture", "encaisse", "reste_du"]),
      factures: num<Facture>(fac.data, ["montant"]),
      depenses: num<Depense>(dep.data, ["montant"]),
      versements: num<Versement>(ver.data, ["montant", "affecte", "libre"]).map((v) => ({ ...v, depenses_affectees: Number(v.depenses_affectees ?? 0) })),
      journal: jou.error ? avant.journal : (jou.data as Journal[]),
      profils: pro.error ? avant.profils : (pro.data as Profil[]),
      solde: sol.data
        ? (Object.fromEntries(Object.entries(sol.data).map(([k, v]) => [k, Number(v)])) as Solde)
        : null,
      pieces: pie.error ? avant.pieces : num<Piece>(pie.data, ["total"]).map((p) => ({ ...p, relances: Number(p.relances ?? 0) })),
      paiements: pai.error ? avant.paiements : num<FacturePaiement>(pai.data, ["montant"]),
      jointes: joi.error ? avant.jointes : num<PieceJointe>(joi.data, ["taille"]),
    }));
    setCharge(true);
  }, [supabase]);

  useEffect(() => {
    recharger();
    // Mise à jour en direct : toute modification d'un associé recharge les données.
    const rafraichir = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(recharger, 250);
    };
    const canal = supabase.channel("donnees");
    ["dossiers", "factures", "depenses", "versements", "journal", "pieces", "facture_paiements", "pieces_jointes"].forEach((table) =>
      canal.on("postgres_changes", { event: "*", schema: "public", table }, rafraichir),
    );
    canal.subscribe();
    // iOS coupe le direct dès que l'application passe en arrière-plan : on recharge au retour.
    const retour = () => {
      if (document.visibilityState === "visible") rafraichir();
    };
    document.addEventListener("visibilitychange", retour);
    window.addEventListener("online", retour);
    return () => {
      document.removeEventListener("visibilitychange", retour);
      window.removeEventListener("online", retour);
      supabase.removeChannel(canal);
    };
  }, [supabase, recharger]);

  // Une facture émise par le service vient d'être marquée payée (ou non payée) : on le lui reporte.
  const ecart = data.factures
    .filter((f) => f.piece_id)
    .map((f) => {
      const p = data.paiements.find((x) => x.facture_id === f.id);
      return f.payee ? (p && p.date === f.date_paiement ? "" : `+${f.id}:${f.date_paiement}`) : p ? `-${f.id}` : "";
    })
    .join("") +
    data.pieces
      .filter((p) => p.statut === "emise" && (p.depenses_reglees_le ?? null) !== (p.depenses_paiement_id ? (p.depenses_paiement_date ?? null) : null))
      .map((p) => `d${p.id}:${p.depenses_reglees_le}`)
      .join("");
  const reporte = useRef("");
  useEffect(() => {
    if (!ecart || moi.role === "lecture" || reporte.current === ecart) return;
    reporte.current = ecart; // un seul essai par état : pas de boucle si le service est injoignable
    synchroniserPaiements().then(
      () => recharger(),
      () => {}, // réseau coupé : le report repartira au prochain changement
    );
  }, [ecart, moi.role, recharger]);

  const nom = useCallback(
    (id: string | null) => (id ? (data.profils.find((p) => p.id === id)?.nom ?? "Un associé") : "Système"),
    [data.profils],
  );

  const value: Ctx = {
    ...data,
    moi,
    peutEcrire: moi.role !== "lecture",
    estAdmin: moi.role === "admin",
    charge,
    echec,
    majLe,
    supabase,
    recharger,
    nom,
  };
  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

export function useData() {
  const c = useContext(DataContext);
  if (!c) throw new Error("useData hors DataProvider");
  return c;
}

/** Bandeau affiché quand les données n'ont pas pu être rechargées. */
export function EtatConnexion() {
  const { echec, majLe, recharger } = useData();
  if (!echec) return null;
  return (
    <div role="status" className="no-print mb-4 flex items-center justify-between gap-3 rounded-2xl bg-soft px-4 py-2.5 text-sm">
      <span>{majLe ? `Pas de connexion : chiffres de ${majLe.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}.` : "Pas de connexion : les données n’ont pas pu être chargées."}</span>
      <button type="button" className="btn btn-s btn-p shrink-0" onClick={() => void recharger()}>
        Réessayer
      </button>
    </div>
  );
}
