"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useData } from "./DataProvider";
import { SOCIETE } from "@/lib/format";

const ROLE = { admin: "Administrateur", editeur: "Éditeur", lecture: "Lecture seule" } as const;

export function Nav() {
  const path = usePathname();
  const { moi, estAdmin, peutEcrire } = useData();
  const liens: [string, string][] = [
    ["/", "Accueil"],
    ["/dossiers", "Dossiers"],
    ["/depenses", "Dépenses"],
    ["/facturation", "Facturation"],
    ["/reglements", "Règlements"],
    ["/solde", "Solde"],
    ["/journal", "Journal"],
    ...(estAdmin ? ([["/utilisateurs", "Utilisateurs"]] as [string, string][]) : []),
  ];
  const actif = (h: string) => (h === "/" ? path === "/" : path.startsWith(h));
  return (
    <>
      <header className="mb-6 flex flex-wrap items-center gap-x-6 gap-y-2">
        <Link href="/" className="text-xl font-semibold" style={{ fontFamily: "var(--font-titre), var(--font-texte), system-ui, sans-serif" }} title="Suivi financier CELAVIV × GROUPE PNC">
          Demri
        </Link>
        <nav className="no-print order-last -mx-1 flex min-w-0 basis-full gap-0.5 overflow-x-auto px-1 py-1 md:order-none md:flex-1 md:basis-0" aria-label="Navigation principale">
          {liens.map(([h, l]) => (
            <Link key={h} href={h} className={`navlink ${actif(h) ? "on" : ""}`} aria-current={actif(h) ? "page" : undefined}>
              {l}
            </Link>
          ))}
        </nav>
        <div className="no-print ml-auto flex items-center gap-3 text-sm text-mut">
          <Link href="/compte" className="underline-offset-2 hover:underline" title={`Mon compte (${SOCIETE[moi.societe]}) : changer de mot de passe`}>
            {moi.nom} · {ROLE[moi.role]}
          </Link>
          <form action="/auth/sortie" method="post">
            <button className="btn btn-s">Déconnexion</button>
          </form>
        </div>
      </header>
      {!peutEcrire && <p className="mb-3 rounded-lg bg-soft px-3 py-2 text-sm">Vous êtes en lecture seule : vous pouvez tout consulter, mais rien modifier.</p>}
    </>
  );
}
