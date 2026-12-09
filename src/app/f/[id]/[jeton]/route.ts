import { jetonValide, pdf } from "@/lib/facturation";

export const dynamic = "force-dynamic";

/**
 * Le PDF d'une facture émise, pour son destinataire : pas de compte, mais un jeton signé dans
 * l'adresse. C'est ce lien qui part par e-mail ou par WhatsApp.
 */
export async function GET(_: Request, { params }: { params: Promise<{ id: string; jeton: string }> }) {
  const { id, jeton } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !jetonValide(id, jeton)) return new Response("Lien invalide.", { status: 404 });
  try {
    const r = await pdf(id);
    if (!r.ok) return new Response("Facture indisponible pour l'instant.", { status: 502 });
    return new Response(r.body, {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": r.headers.get("content-disposition") ?? "inline",
        "cache-control": "private, no-store",
        "x-robots-tag": "noindex",
      },
    });
  } catch {
    return new Response("Facture indisponible pour l'instant.", { status: 502 });
  }
}
