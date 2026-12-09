import { pdf } from "@/lib/facturation";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Le PDF d'une pièce (aperçu « brouillon » ou exemplaire émis), réservé aux associés connectés. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  // RLS : la pièce n'est lisible que par un associé qui a un profil.
  const { data: piece } = await supabase.from("pieces").select("id").eq("id", id).maybeSingle();
  if (!piece) return new Response("Introuvable.", { status: 404 });
  try {
    const r = await pdf(id);
    if (!r.ok) return new Response("PDF indisponible pour l'instant.", { status: 502 });
    return new Response(r.body, {
      headers: { "content-type": "application/pdf", "content-disposition": r.headers.get("content-disposition") ?? "inline", "cache-control": "private, no-store" },
    });
  } catch {
    return new Response("Le service de facturation ne répond pas.", { status: 502 });
  }
}
