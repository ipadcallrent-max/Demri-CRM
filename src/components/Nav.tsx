"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { useData } from "./DataProvider";
import { initiales, SOCIETE } from "@/lib/format";

const ROLE = { admin: "Administrateur", editeur: "Éditeur", lecture: "Lecture seule" } as const;

/** Icônes de la barre du bas (traits de 24 × 24). */
const ICONES: Record<string, string> = {
  "/": "M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z",
  "/dossiers": "M3 7a2 2 0 0 1 2-2h4l2 2.500h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  "/depenses": "M6 3h12v18l-3-2-3 2-3-2-3 2zM9.500 8h5M9.500 12h5",
  "/facturation": "M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5M9.500 13h5M9.500 17h5",
  "/reglements": "M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4",
};

export function Nav() {
  const path = usePathname();
  const { moi, estAdmin, peutEcrire } = useData();
  const menu = useRef<HTMLDetailsElement>(null);
  const liens: [string, string][] = [
    ["/", "Accueil"],
    ["/dossiers", "Dossiers"],
    ["/depenses", "Dépenses"],
    ["/facturation", "Facturation"],
    ["/reglements", "Règlements"],
    ["/solde", "Solde"],
  ];
  // Les pages qu'on ouvre rarement vivent dans le menu du compte.
  const autres: [string, string][] = [["/journal", "Journal"], ...(estAdmin ? ([["/utilisateurs", "Utilisateurs"]] as [string, string][]) : []), ["/compte", "Mon compte"]];
  // Sur téléphone, la barre du bas porte cinq onglets ; Solde passe dans le menu du compte.
  const onglets = liens.filter(([h]) => ICONES[h]);
  const actif = (h: string) => (h === "/" ? path === "/" : path.startsWith(h));

  // Le menu se referme au changement de page, au clic ailleurs et à Échap.
  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [path]);
  useEffect(() => {
    const fermer = (e: Event) => {
      const d = menu.current;
      if (!d?.open) return;
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !d.contains(e.target as Node)) d.open = false;
    };
    document.addEventListener("click", fermer);
    document.addEventListener("keydown", fermer);
    return () => {
      document.removeEventListener("click", fermer);
      document.removeEventListener("keydown", fermer);
    };
  }, []);

  return (
    <>
      <header className="entete flex flex-wrap items-center gap-x-6 gap-y-2">
        <Link href="/" className="inline-flex min-h-11 items-center text-xl font-semibold" style={{ fontFamily: "var(--font-titre), var(--font-texte), system-ui, sans-serif" }} title="Suivi financier CELAVIV × GROUPE PNC">
          Demri
        </Link>
        <nav className="no-print order-last -mx-1 hidden min-w-0 basis-full gap-0.5 overflow-x-auto px-1 py-1 sm:flex md:order-none md:flex-1 md:basis-0" aria-label="Navigation principale">
          {liens.map(([h, l]) => (
            <Link key={h} href={h} className={`navlink ${actif(h) ? "on" : ""}`} aria-current={actif(h) ? "page" : undefined}>
              {l}
            </Link>
          ))}
        </nav>
        <details ref={menu} className="no-print relative ml-auto">
          <summary className={`badge ${autres.some(([h]) => actif(h)) ? "on" : ""}`} aria-label={`Menu du compte de ${moi.nom}`} title={moi.nom}>
            {initiales(moi.nom)}
          </summary>
          <div className="menu">
            <div className="px-3 pt-2 pb-3">
              <b className="block font-semibold">{moi.nom}</b>
              <span className="block text-sm text-mut">
                {ROLE[moi.role]} · {SOCIETE[moi.societe]}
              </span>
            </div>
            <div className="border-t border-bd pt-1.5">
              <Link href="/solde" className="menu-item sm:hidden" aria-current={actif("/solde") ? "page" : undefined}>
                Solde détaillé
              </Link>
              {autres.map(([h, l]) => (
                <Link key={h} href={h} className="menu-item" aria-current={actif(h) ? "page" : undefined}>
                  {l}
                </Link>
              ))}
            </div>
            <form action="/auth/sortie" method="post" className="mt-1.5 border-t border-bd pt-1.5">
              <button className="menu-item w-full text-left text-bad">Déconnexion</button>
            </form>
          </div>
        </details>
      </header>
      <nav className="onglets no-print" aria-label="Navigation principale">
        {onglets.map(([h, l]) => (
          <Link key={h} href={h} className="onglet" aria-current={actif(h) ? "page" : undefined}>
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d={ICONES[h]} />
            </svg>
            {h === "/facturation" ? "Factures" : l}
          </Link>
        ))}
      </nav>
      {!peutEcrire && <p className="mb-3 rounded-lg bg-soft px-3 py-2 text-sm">Vous êtes en lecture seule : vous pouvez tout consulter, mais rien modifier.</p>}
    </>
  );
}
