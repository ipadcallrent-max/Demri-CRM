// Fabrique les icônes et les écrans de démarrage de l'application installée : node scripts/icones.mjs
// (à relancer seulement si le logo ou les couleurs changent ; les images produites sont versionnées).
import { writeFileSync } from "node:fs";
import sharp from "sharp";
import { ECRANS, nomDemarrage } from "../src/lib/ecrans.mjs";

const VERT = "#0f6b4a";
// Le « D » de Demri, dessiné dans un carré de 100, centré.
const D = `M32 25h17c15.5 0 26 10 26 25s-10.5 25-26 25H32zM43.5 35.5v29H49c8.700 0 14.300-5.500 14.300-14.500S57.700 35.500 49 35.500z`;

const icone = (taille, echelle = 1) => {
  const d = (100 - 100 * echelle) / 2;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${taille}" height="${taille}" viewBox="0 0 100 100"><rect width="100" height="100" fill="${VERT}"/><path transform="translate(${d} ${d}) scale(${echelle})" fill="#fff" fill-rule="evenodd" d="${D}"/></svg>`,
  );
};
const png = (svg) => sharp(svg).flatten({ background: VERT }).png({ palette: true });

await png(icone(180)).toFile("public/icones/apple-touch-icon.png");
await png(icone(192)).toFile("public/icones/icone-192.png");
await png(icone(512)).toFile("public/icones/icone-512.png");
// Icône « maskable » : le dessin reste dans la zone sûre quand le système la découpe en rond.
await png(icone(512, 0.8)).toFile("public/icones/icone-512-masque.png");

for (const [l, h, r] of ECRANS)
  for (const [theme, fond] of [["clair", "#f4f5f1"], ["sombre", "#0f1512"]]) {
    const [L, H, c] = [l * r, h * r, 88 * r];
    const [x, y] = [(L - c) / 2, (H - c) / 2];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${L}" height="${H}"><rect width="${L}" height="${H}" fill="${fond}"/><rect x="${x}" y="${y}" width="${c}" height="${c}" rx="${c * 0.225}" fill="${VERT}"/><path transform="translate(${x} ${y}) scale(${c / 100})" fill="#fff" fill-rule="evenodd" d="${D}"/></svg>`;
    writeFileSync(`public${nomDemarrage(l, h, r, theme)}`, await sharp(Buffer.from(svg)).png({ palette: true, colours: 32 }).toBuffer());
  }
