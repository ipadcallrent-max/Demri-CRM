"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button, ErrorMsg } from "./ui";
import { estInstallee } from "./Pwa";

/**
 * Sur téléphone, un fichier s'ouvre dans Demri : l'application installée n'a ni onglets ni bouton
 * « retour », un PDF ouvert à la place de la page y bloquerait l'utilisateur.
 */
export const ouvreDansDemri = () => estInstallee() || matchMedia("(pointer: coarse)").matches;

type Source = { nom: string; charger: () => Promise<Blob> };

export function Visionneuse({ nom, charger, onClose }: Source & { onClose: () => void }) {
  const dlg = useRef<HTMLDialogElement>(null);
  const pages = useRef<HTMLDivElement>(null);
  const source = useRef(charger);
  const [fichier, setFichier] = useState<File | null>(null);
  const [image, setImage] = useState("");
  const [etat, setEtat] = useState<"charge" | "pret" | "sans-apercu">("charge");
  const [err, setErr] = useState("");

  useEffect(() => {
    const d = dlg.current;
    if (d && !d.open) d.showModal();
  }, []);

  useEffect(() => {
    let fini = false;
    let adresse = "";
    let fermerPdf: (() => void) | undefined;
    const conteneur = pages.current;
    (async () => {
      let blob: Blob;
      try {
        blob = await source.current();
      } catch (e) {
        if (!fini) setErr(e instanceof TypeError ? "Pas de connexion : réessayez." : e instanceof Error ? e.message : "Fichier indisponible.");
        return;
      }
      if (fini) return;
      const type = blob.type.split(";")[0];
      setFichier(new File([blob], nom, { type }));
      if (type.startsWith("image/")) {
        adresse = URL.createObjectURL(blob);
        setImage(adresse);
        return setEtat("pret");
      }
      if (type !== "application/pdf" || !conteneur) return setEtat("sans-apercu");
      try {
        const pdfjs = await import("pdfjs-dist/legacy/build/pdf.min.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
        const tache = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
        fermerPdf = () => void tache.destroy();
        const doc = await tache.promise;
        conteneur.replaceChildren();
        for (let n = 1; n <= doc.numPages && !fini; n++) {
          const page = await doc.getPage(n);
          const base = page.getViewport({ scale: 1 });
          // Assez net pour zoomer, sans dépasser la mémoire que Safari accorde aux canvas.
          const viewport = page.getViewport({ scale: Math.min(1600, Math.max(1000, conteneur.clientWidth * devicePixelRatio * 1.5)) / base.width });
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          canvas.setAttribute("role", "img");
          canvas.setAttribute("aria-label", `Page ${n} sur ${doc.numPages}`);
          if (fini) return;
          conteneur.append(canvas);
          await page.render({ canvas, viewport }).promise;
          if (n === 1) setEtat("pret");
        }
      } catch {
        if (!fini) {
          conteneur.replaceChildren();
          setEtat("sans-apercu");
        }
      }
    })();
    return () => {
      fini = true;
      fermerPdf?.();
      if (adresse) URL.revokeObjectURL(adresse);
    };
  }, [nom]);

  const partager = async () => {
    if (!fichier) return;
    if (navigator.canShare?.({ files: [fichier] })) {
      try {
        await navigator.share({ files: [fichier] });
      } catch (e) {
        if ((e as Error).name !== "AbortError") setErr("Partage impossible, réessayez.");
      }
      return;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(fichier);
    a.download = nom;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  };

  return createPortal(
    <dialog
      ref={dlg}
      onClose={(e) => {
        e.stopPropagation(); // sinon la fenêtre qui a ouvert le fichier se fermerait aussi
        onClose();
      }}
      onClick={(e) => e.stopPropagation()} className="visio" aria-label={nom}>
      <header className="visio-tete">
        <Button small onClick={() => dlg.current?.close()}>
          Fermer
        </Button>
        <b className="min-w-0 flex-1 truncate text-center text-sm font-semibold">{nom}</b>
        <Button small variant="primary" disabled={!fichier} onClick={partager}>
          Partager
        </Button>
      </header>
      <div className="visio-corps">
        <ErrorMsg>{err}</ErrorMsg>
        {etat === "charge" && !err && <p className="py-10 text-center text-mut">Ouverture…</p>}
        {etat === "sans-apercu" && <p className="py-10 text-center text-mut">Le fichier est prêt. Touchez « Partager » pour l’enregistrer dans Fichiers ou l’envoyer.</p>}
        {/* Image privée, lue en mémoire : next/image n'a rien à optimiser ici. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {image && <img src={image} alt={nom} />}
        <div ref={pages} className="visio-pages" />
      </div>
    </dialog>,
    document.body,
  );
}

/** Télécharge un fichier de Demri ; une session expirée renvoie la page de connexion, pas le fichier. */
async function telecharger(href: string) {
  const r = await fetch(href, { cache: "no-store" });
  if (r.redirected || r.headers.get("content-type")?.startsWith("text/html")) throw new Error("Votre session a expiré : reconnectez-vous.");
  if (!r.ok) throw new Error((r.headers.get("content-type") ?? "").startsWith("text/plain") ? await r.text() : "Fichier indisponible, réessayez.");
  return r.blob();
}

/** Lien vers un fichier de Demri (PDF, CSV) : onglet ou téléchargement sur ordinateur, visionneuse sur téléphone. */
export function LienFichier({ href, nom, className, telechargement, children }: { href: string; nom: string; className?: string; telechargement?: boolean; children: React.ReactNode }) {
  const [ouvert, setOuvert] = useState(false);
  return (
    <>
      <a
        className={className}
        href={href}
        {...(telechargement ? { download: true } : { target: "_blank", rel: "noopener" })}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || !ouvreDansDemri()) return;
          e.preventDefault();
          setOuvert(true);
        }}
      >
        {children}
      </a>
      {ouvert && <Visionneuse nom={nom} charger={() => telecharger(href)} onClose={() => setOuvert(false)} />}
    </>
  );
}
