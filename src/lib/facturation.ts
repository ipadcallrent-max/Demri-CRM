import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Client du service de facturation central : c'est lui qui numérote, calcule la TVA et archive
 * les factures de CELAVIV à GROUPE PNC. Demri n'y envoie que des lignes et des encaissements.
 */

export class FacturationError extends Error {
  constructor(message: string, readonly status = 0, readonly code = "") {
    super(message);
  }
}

export type DocumentService = {
  id: string;
  status: string;
  number: string | null;
  issue_date: string | null;
  due_date?: string | null;
  total_gross: string;
  total_net: string;
  total_tax: string;
};

const base = () => (process.env.FACTURATION_URL ?? "").trim().replace(/\/+$/, "");
const cle = () => (process.env.FACTURATION_API_KEY ?? "").trim();

export const configure = () => Boolean(base() && cle());
/** L'adresse du service, pour y envoyer l'utilisateur régler une société. */
export const adresseService = () => base();

export async function appel<T>(method: "GET" | "POST" | "DELETE", chemin: string, corps?: unknown, cleUnique?: string): Promise<T> {
  if (!configure()) throw new FacturationError("Le service de facturation n'est pas encore relié à ce CRM (réglages FACTURATION_URL et FACTURATION_API_KEY).");
  let r: Response;
  try {
    r = await fetch(`${base()}/api/v1${chemin}`, {
      method,
      headers: {
        authorization: `Bearer ${cle()}`,
        ...(corps === undefined ? {} : { "content-type": "application/json" }),
        ...(cleUnique ? { "idempotency-key": cleUnique } : {}),
      },
      body: corps === undefined ? undefined : JSON.stringify(corps),
      cache: "no-store",
      signal: AbortSignal.timeout(45_000),
    });
  } catch {
    throw new FacturationError("Le service de facturation ne répond pas. Réessayez dans un instant.");
  }
  if (r.status === 204) return null as T;
  if (!r.ok) {
    const e = (await r.json().catch(() => null)) as { error?: { code?: string; message?: string; details?: unknown } } | null;
    const details = Array.isArray(e?.error?.details) ? ` (${(e!.error!.details as unknown[]).join(" ; ")})` : "";
    throw new FacturationError(`${e?.error?.message ?? `Le service de facturation a répondu ${r.status}.`}${details}`, r.status, e?.error?.code ?? "");
  }
  return (await r.json()) as T;
}

type Emetteur = { id: string; name: string; ready: boolean; missing: string[]; next_invoice_number?: string | null };
let parties: { emetteur: Emetteur; client: string; lu: number } | null = null;

const pareil = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** La société émettrice (CELAVIV) et le client (GROUPE PNC) dans le service. */
export async function lireParties(frais = false): Promise<{ emetteur: Emetteur; client: string }> {
  if (!frais && parties && Date.now() - parties.lu < 60_000) return parties;
  const nomEmetteur = process.env.FACTURATION_EMETTEUR ?? "CELAVIV";
  const nomClient = process.env.FACTURATION_CLIENT ?? "GROUPE PNC";
  const [emetteurs, clients] = await Promise.all([
    appel<{ data: Emetteur[] }>("GET", "/issuers"),
    appel<{ data: { id: string; name: string }[] }>("GET", `/customers?q=${encodeURIComponent(nomClient)}`),
  ]);
  const emetteur = emetteurs.data.find((e) => pareil(e.name, nomEmetteur));
  const client = clients.data.find((c) => pareil(c.name, nomClient));
  if (!emetteur) throw new FacturationError(`La société ${nomEmetteur} n'existe pas dans le service de facturation.`);
  if (!client) throw new FacturationError(`Le client ${nomClient} n'existe pas dans le service de facturation.`);
  parties = { emetteur, client: client.id, lu: Date.now() };
  return parties;
}

export type LigneService = { description: string; unit_price: string; service_date?: string; source_ref: string };

export async function creerBrouillon(p: { titre: string; lignes: LigneService[]; debut?: string; fin?: string; cleUnique: string }): Promise<DocumentService> {
  const { emetteur, client } = await lireParties();
  return appel<DocumentService>("POST", "/documents", {
    issuer_id: emetteur.id,
    customer_id: client,
    type: "invoice",
    currency: "EUR",
    // Les montants de Demri sont ceux que GROUPE PNC paie : le service en déduit le hors taxes.
    prices_include_tax: true,
    title: p.titre,
    period_start: p.debut ?? null,
    period_end: p.fin ?? null,
    idempotency_key: p.cleUnique,
    lines: p.lignes.map((l) => ({ ...l, quantity: 1, nature: "services" })),
  });
}

export const lireDocument = (id: string) => appel<DocumentService>("GET", `/documents/${id}`);
export const emettreDocument = (id: string) => appel<DocumentService>("POST", `/documents/${id}/issue`, {});
/** Émet l'avoir qui annule une facture émise. Rejouable : la même clé rend le même avoir. */
export const emettreAvoir = (id: string) => appel<DocumentService>("POST", `/documents/${id}/credit-note`, { issue: true, idempotency_key: `demri:avoir:${id}` });
export const supprimerBrouillon = (id: string) => appel<null>("DELETE", `/documents/${id}`);

export async function declarerPaiement(p: { document: string; montant: number; date: string; cleUnique: string; reference: string }): Promise<string> {
  const { emetteur, client } = await lireParties();
  const r = await appel<{ payment: { id: string } }>("POST", "/payments", {
    issuer_id: emetteur.id,
    customer_id: client,
    amount: p.montant.toFixed(2),
    currency: "EUR",
    paid_on: p.date,
    method: "transfer",
    source_ref: p.reference,
    idempotency_key: p.cleUnique,
    allocations: [{ document_id: p.document, amount: p.montant.toFixed(2) }],
    auto_allocate: false,
  });
  return r.payment.id;
}

export async function annulerPaiement(id: string): Promise<void> {
  try {
    await appel("DELETE", `/payments/${id}`);
  } catch (e) {
    if (e instanceof FacturationError && e.status === 404) return; // déjà annulé
    throw e;
  }
}

export async function pdf(id: string): Promise<Response> {
  if (!configure()) throw new FacturationError("Service de facturation non relié.");
  return fetch(`${base()}/api/v1/documents/${id}/pdf`, { headers: { authorization: `Bearer ${cle()}` }, cache: "no-store", signal: AbortSignal.timeout(45_000) });
}

/**
 * Jeton du lien public d'une facture : il permet à GROUPE PNC d'ouvrir le PDF sans compte.
 * Signé avec la clé du service, donc impossible à deviner et propre à chaque facture.
 */
export function jetonPdf(id: string): string {
  if (!configure()) throw new FacturationError("Service de facturation non relié.");
  return createHmac("sha256", cle()).update(`pdf:${id}`).digest("base64url").slice(0, 32);
}

export function jetonValide(id: string, jeton: string): boolean {
  if (!configure()) return false;
  const attendu = Buffer.from(jetonPdf(id));
  const recu = Buffer.from(jeton);
  return attendu.length === recu.length && timingSafeEqual(attendu, recu);
}
