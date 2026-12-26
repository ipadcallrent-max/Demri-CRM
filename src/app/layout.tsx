import type { Metadata, Viewport } from "next";
// Polices servies par le site lui-même (aucun appel à un service extérieur).
import "@fontsource-variable/inter";
import "@fontsource-variable/space-grotesk";
import "./globals.css";
import { ServiceWorker } from "@/components/Pwa";
import { ECRANS, nomDemarrage } from "@/lib/ecrans.mjs";

export const metadata: Metadata = {
  title: "Suivi financier CELAVIV × GROUPE PNC",
  description: "Dossiers, dépenses communes et solde entre CELAVIV et GROUPE PNC",
  applicationName: "Demri",
  robots: { index: false, follow: false },
  icons: { apple: "/icones/apple-touch-icon.png" },
  appleWebApp: {
    capable: true,
    title: "Demri",
    statusBarStyle: "default",
    startupImage: ECRANS.flatMap(([l, h, r]) =>
      (["clair", "sombre"] as const).map((theme) => ({
        url: nomDemarrage(l, h, r, theme),
        media: `(device-width: ${l}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${r}) and (orientation: portrait) and (prefers-color-scheme: ${theme === "clair" ? "light" : "dark"})`,
      })),
    ),
  },
  // Next n'écrit que « mobile-web-app-capable » ; iOS lit encore l'ancien nom pour l'image de démarrage.
  other: { "apple-mobile-web-app-capable": "yes" },
  // Sans quoi iOS transforme les montants et les numéros de facture en liens de téléphone.
  formatDetection: { telephone: false, date: false, address: false, email: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f5f1" },
    { media: "(prefers-color-scheme: dark)", color: "#0f1512" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr">
      <body>
        {children}
        <ServiceWorker />
      </body>
    </html>
  );
}
