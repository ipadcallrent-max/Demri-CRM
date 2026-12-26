"use client";

import { useEffect, useState } from "react";
import { Button, Card } from "./ui";

/** Vrai quand Demri est ouvert depuis son icône, sans les barres du navigateur. */
export const estInstallee = () =>
  matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {});
  }, []);
  return null;
}

const VU = "demri-installation-vue";

/** iOS ne propose jamais l'installation de lui-même : on montre les gestes, une fois, sur iPhone et iPad. */
export function Installer() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    // Un iPad se présente comme un Mac, mais tactile.
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
    setVisible(ios && !estInstallee() && !localStorage.getItem(VU));
  }, []);
  if (!visible) return null;
  return (
    <Card
      title="Demri sur l’écran d’accueil"
      action={
        <Button
          small
          onClick={() => {
            localStorage.setItem(VU, "1");
            setVisible(false);
          }}
        >
          Masquer
        </Button>
      }
    >
      <ol className="list-decimal space-y-1 pl-5 text-[15px]">
        <li>Dans Safari, touchez le bouton Partager (le carré avec une flèche vers le haut).</li>
        <li>Choisissez « Sur l’écran d’accueil », puis « Ajouter ».</li>
        <li>Ouvrez Demri depuis son icône et connectez-vous une fois.</li>
      </ol>
    </Card>
  );
}
