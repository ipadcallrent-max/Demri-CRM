/**
 * Écrans des iPhone (largeur, hauteur, densité). iOS n'affiche une image de démarrage que si
 * elle correspond exactement à l'écran ; sans elle, l'application s'ouvre sur un écran blanc.
 * @type {[number, number, number][]}
 */
export const ECRANS = [
  [440, 956, 3],
  [430, 932, 3],
  [428, 926, 3],
  [420, 912, 3],
  [414, 896, 3],
  [414, 896, 2],
  [414, 736, 3],
  [402, 874, 3],
  [393, 852, 3],
  [390, 844, 3],
  [375, 812, 3],
  [375, 667, 2],
];

/**
 * @param {number} l
 * @param {number} h
 * @param {number} r
 * @param {"clair" | "sombre"} theme
 */
export const nomDemarrage = (l, h, r, theme) => `/demarrage/${l * r}x${h * r}-${theme}.png`;
