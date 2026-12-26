import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Demri · Suivi financier",
    short_name: "Demri",
    description: "Dossiers, dépenses communes et solde entre CELAVIV et GROUPE PNC",
    lang: "fr",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f4f5f1",
    theme_color: "#f4f5f1",
    icons: [
      { src: "/icones/icone-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icones/icone-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icones/icone-512-masque.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
