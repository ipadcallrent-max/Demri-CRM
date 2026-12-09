"use server";

import { randomUUID } from "node:crypto";
import { adresseService, annulerPaiement, configure, creerBrouillon, declarerPaiement, emettreAvoir, emettreDocument, FacturationError, lireDocument, lireParties, supprimerBrouillon, type LigneService } from "@/lib/facturation";
import { createClient } from "@/lib/supabase/server";
import type { Depense, Dossier, Facture, FacturePaiement, LignePiece, Piece } from "@/lib/types";

export type Retour = { ok: boolean; message: string; id?: string };

const cents = (n: number | string) => Math.round(Number(n) * 100);
const fr = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");
const eur = (c: number) => `${(c / 100).toFixed(2).replace(".", ",")} €`;

async function session(ecrire = true) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new FacturationError("Vous n'êtes plus connecté.");
  const { data } = await supabase.from("profils").select("role").eq("id", user.id).single();
  if (!data) throw new FacturationError("Accès non autorisé.");
  if (ecrire && data.role === "lecture") throw new FacturationError("Vous êtes en lecture seule.");
  return supabase;
}

const echec = (e: unknown): Retour => {
  if (!(e instanceof FacturationError)) console.error("facturation", e);
  return { ok: false, message: e instanceof FacturationError ? e.message : "Erreur inattendue, réessayez." };
};

type Db = Awaited<ReturnType<typeof createClient>>;

/** Ce qui reste à facturer, hors lignes déjà retenues dans un autre brouillon. */
async function disponible(db: Db, sauf?: string) {
  const [dos, dep, bro] = await Promise.all([
    db.from("vue_dossiers").select("*").neq("statut", "annule"),
    db.from("depenses").select("*").is("supprime_le", null).is("piece_id", null).eq("paye_par", "CELAVIV"),
    db.from("pieces").select("id, lignes").eq("statut", "brouillon"),
  ]);
  if (dos.error || dep.error || bro.error) throw new FacturationError("Lecture des données impossible.");
  const pris = new Map<string, number>();
  for (const b of (bro.data ?? []) as Pick<Piece, "id" | "lignes">[]) {
    if (b.id === sauf) continue;
    for (const l of b.lignes) pris.set(`${l.type}:${l.id}`, (pris.get(`${l.type}:${l.id}`) ?? 0) + cents(l.montant));
  }
  const dossiers = new Map<string, { d: Dossier; reste: number }>();
  for (const d of (dos.data ?? []) as Dossier[]) {
    const reste = cents(d.montant) - cents(d.facture) - (pris.get(`dossier:${d.id}`) ?? 0);
    if (reste > 0) dossiers.set(d.id, { d, reste });
  }
  const depenses = new Map<string, { d: Depense; part: number }>();
  for (const d of (dep.data ?? []) as Depense[]) {
    const part = Math.round(cents(d.montant) / 2);
    if (part > 0 && !pris.has(`depense:${d.id}`)) depenses.set(d.id, { d, part });
  }
  return { dossiers, depenses };
}

/** Prépare un brouillon de facture dans le service : rien n'est émis, tout peut encore être abandonné. */
export async function preparer(p: { dossiers: string[]; depenses: string[]; titre: string; mois?: string }): Promise<Retour> {
  try {
    const db = await session();
    if (!p.dossiers.length && !p.depenses.length) return { ok: false, message: "Cochez au moins un dossier ou une dépense." };
    const dispo = await disponible(db);
    const lignes: LignePiece[] = [];
    const envoi: LigneService[] = [];
    for (const id of new Set(p.dossiers)) {
      const x = dispo.dossiers.get(id);
      if (!x) return { ok: false, message: "Un des dossiers cochés n'a plus rien à facturer. Rechargez la page." };
      lignes.push({ type: "dossier", id, montant: x.reste / 100 });
      envoi.push({ description: `Dossier ${x.d.client}`, unit_price: (x.reste / 100).toFixed(2), source_ref: `dossier:${id}` });
    }
    for (const id of new Set(p.depenses)) {
      const x = dispo.depenses.get(id);
      if (!x) return { ok: false, message: "Une des dépenses cochées est déjà refacturée. Rechargez la page." };
      lignes.push({ type: "depense", id, montant: x.part / 100 });
      envoi.push({
        description: `Refacturation de 50 % : ${x.d.libelle} (${x.d.categorie}, ${fr(x.d.date)}, dépense de ${eur(cents(x.d.montant))})`,
        unit_price: (x.part / 100).toFixed(2),
        service_date: x.d.date,
        source_ref: `depense:${id}`,
      });
    }
    const mois = /^\d{4}-\d{2}$/.test(p.mois ?? "") ? p.mois! : undefined;
    const fin = mois ? new Date(Date.UTC(Number(mois.slice(0, 4)), Number(mois.slice(5)), 0)).toISOString().slice(0, 10) : undefined;
    const doc = await creerBrouillon({ titre: p.titre.trim().slice(0, 300) || "Facture", lignes: envoi, debut: mois ? `${mois}-01` : undefined, fin, cleUnique: `demri:${randomUUID()}` });
    const total = lignes.reduce((s, l) => s + cents(l.montant), 0);
    const { error } = await db.from("pieces").insert({ id: doc.id, titre: p.titre.trim().slice(0, 300) || "Facture", total: total / 100, lignes });
    if (error) {
      await supprimerBrouillon(doc.id).catch(() => {});
      return { ok: false, message: "Le brouillon n'a pas pu être enregistré. Réessayez." };
    }
    return { ok: true, message: "Brouillon préparé. Relisez l'aperçu, puis émettez la facture.", id: doc.id };
  } catch (e) {
    return echec(e);
  }
}

/** Abandonne un brouillon : rien n'avait été émis. */
export async function abandonner(id: string): Promise<Retour> {
  try {
    const db = await session();
    const { data: piece } = await db.from("pieces").select("statut").eq("id", id).maybeSingle();
    if (!piece) return { ok: true, message: "Brouillon déjà abandonné." };
    if (piece.statut !== "brouillon") return { ok: false, message: "Cette facture est émise : elle ne s'abandonne plus." };
    const doc = await lireDocument(id).catch((e) => (e instanceof FacturationError && e.status === 404 ? null : Promise.reject(e)));
    if (doc && doc.status !== "draft") return { ok: false, message: "Le service a déjà émis cette facture : cliquez sur « Émettre » pour l'enregistrer ici." };
    if (doc) await supprimerBrouillon(id);
    const { error } = await db.from("pieces").delete().eq("id", id).eq("statut", "brouillon");
    if (error) return { ok: false, message: "Abandon impossible, réessayez." };
    return { ok: true, message: "Brouillon abandonné." };
  } catch (e) {
    return echec(e);
  }
}

/** Émet la facture : numéro définitif, sans retour possible. Rejouable si l'enregistrement s'est interrompu. */
export async function emettre(id: string): Promise<Retour> {
  try {
    const db = await session();
    const { data: piece } = await db.from("pieces").select("*").eq("id", id).maybeSingle<Piece>();
    if (!piece) return { ok: false, message: "Brouillon introuvable." };
    if (piece.statut === "emise") return { ok: true, message: `Facture ${piece.numero} déjà émise.` };
    let doc = await lireDocument(id);
    if (doc.status === "draft") {
      // Dernière vérification avant le point de non-retour : les montants de Demri n'ont pas bougé.
      const dispo = await disponible(db, id);
      for (const l of piece.lignes) {
        const reste = l.type === "dossier" ? dispo.dossiers.get(l.id)?.reste : dispo.depenses.get(l.id)?.part;
        if (reste === undefined || (l.type === "dossier" ? reste < cents(l.montant) : reste !== cents(l.montant))) {
          return { ok: false, message: "Un dossier ou une dépense de ce brouillon a changé depuis sa préparation. Abandonnez-le et préparez-le à nouveau." };
        }
      }
      if (cents(doc.total_gross) !== cents(piece.total)) return { ok: false, message: `Le total calculé par le service (${eur(cents(doc.total_gross))}) ne correspond pas à celui de Demri (${eur(cents(piece.total))}). Rien n'a été émis.` };
      const { emetteur } = await lireParties();
      if (!emetteur.ready) return { ok: false, message: `La fiche de ${emetteur.name} est incomplète dans le service de facturation : ${emetteur.missing.join(", ")}. Complétez-la, puis émettez.` };
      doc = await emettreDocument(id);
    }
    if (doc.status !== "issued" || !doc.number || !doc.issue_date) return { ok: false, message: "Le service n'a pas confirmé l'émission. Réessayez." };
    let { error } = await db.rpc("enregistrer_piece_emise", { p_id: id, p_numero: doc.number, p_date: doc.issue_date, p_echeance: doc.due_date ?? null });
    // Base pas encore passée à la version « échéance » : on enregistre sans elle plutôt que d'échouer.
    if (error?.code === "PGRST202") ({ error } = await db.rpc("enregistrer_piece_emise", { p_id: id, p_numero: doc.number, p_date: doc.issue_date }));
    if (error) return { ok: false, message: `La facture ${doc.number} est émise, mais son enregistrement dans Demri a échoué (${error.message}). Cliquez de nouveau sur « Émettre » pour le terminer.` };
    return { ok: true, message: `Facture ${doc.number} émise.`, id };
  } catch (e) {
    return echec(e);
  }
}

/** Annule une facture émise par un avoir : la facture reste dans les comptes, l'avoir la solde. */
export async function annuler(id: string): Promise<Retour> {
  try {
    const db = await session();
    const { data: piece } = await db.from("pieces").select("*").eq("id", id).maybeSingle<Piece>();
    if (!piece) return { ok: false, message: "Facture introuvable." };
    if (piece.statut === "annulee") return { ok: true, message: `Facture ${piece.numero} déjà annulée par l'avoir ${piece.avoir_numero}.` };
    if (piece.statut !== "emise") return { ok: false, message: "Un brouillon s'abandonne, il ne s'annule pas." };
    const { data: payees } = await db.from("factures").select("id").eq("piece_id", id).is("supprime_le", null).eq("payee", true).limit(1);
    if (payees?.length) return { ok: false, message: "Une facture de cette pièce est marquée payée : repassez-la d'abord à « non payée » sur la fiche du dossier, puis annulez." };
    const avoir = await emettreAvoir(id);
    if (avoir.status !== "issued" || !avoir.number) return { ok: false, message: "Le service n'a pas confirmé l'avoir. Réessayez." };
    const { error } = await db.rpc("enregistrer_piece_annulee", { p_id: id, p_avoir: avoir.number });
    if (error) return { ok: false, message: `L'avoir ${avoir.number} est émis, mais son enregistrement dans Demri a échoué (${error.message}). Cliquez de nouveau sur « Annuler par un avoir » pour le terminer.` };
    return { ok: true, message: `Facture ${piece.numero} annulée par l'avoir ${avoir.number}. Ses dossiers et dépenses sont de nouveau à facturer.` };
  } catch (e) {
    return echec(e);
  }
}

/**
 * Aligne les encaissements du service sur Demri : une facture émise marquée payée y est déclarée
 * encaissée, une facture repassée à « non payée » y redevient due.
 */
export async function synchroniserPaiements(): Promise<Retour> {
  try {
    if (!configure()) return { ok: true, message: "" };
    const db = await session();
    const [fac, pai] = await Promise.all([db.from("factures").select("*").not("piece_id", "is", null), db.from("facture_paiements").select("*")]);
    if (fac.error || pai.error) throw new FacturationError("Lecture des paiements impossible.");
    const declares = new Map(((pai.data ?? []) as FacturePaiement[]).map((p) => [p.facture_id, p]));
    let n = 0;
    for (const f of (fac.data ?? []) as Facture[]) {
      const d = declares.get(f.id);
      const due = f.payee && !f.supprime_le;
      const date = f.date_paiement ?? new Date().toISOString().slice(0, 10);
      if (d && (!due || d.date !== date)) {
        await annulerPaiement(d.paiement_id);
        await db.from("facture_paiements").delete().eq("facture_id", f.id);
        n++;
      }
      if (due && (!d || d.date !== date)) {
        const paiement = await declarerPaiement({ document: f.piece_id!, montant: Number(f.montant), date, cleUnique: `demri:facture:${f.id}:${f.modifie_le ?? f.cree_le}`, reference: `facture:${f.id}` });
        const { error } = await db.from("facture_paiements").insert({ facture_id: f.id, paiement_id: paiement, montant: f.montant, date });
        if (error && error.code !== "23505") throw new FacturationError("Enregistrement du paiement impossible.");
        n++;
      }
    }
    return { ok: true, message: n ? `${n} paiement(s) reporté(s) sur les factures.` : "" };
  } catch (e) {
    return echec(e);
  }
}

export type Etat = { relie: boolean; pret: boolean; message: string; prochain?: string | null; reglages?: string };

export async function etatService(): Promise<Etat> {
  try {
    await session(false);
    if (!configure()) return { relie: false, pret: false, message: "Le service de facturation n'est pas encore relié à ce CRM." };
    const { emetteur } = await lireParties(true);
    const reglages = `${adresseService()}/societes/${emetteur.id}`;
    return emetteur.ready
      ? { relie: true, pret: true, message: "", prochain: emetteur.next_invoice_number ?? null, reglages }
      : { relie: true, pret: false, message: `La fiche de ${emetteur.name} est incomplète dans le service de facturation (${emetteur.missing.join(", ")}) : les brouillons se préparent, mais l'émission attendra.`, prochain: emetteur.next_invoice_number ?? null, reglages };
  } catch (e) {
    return { relie: false, pret: false, message: e instanceof FacturationError ? e.message : "Service de facturation injoignable." };
  }
}
