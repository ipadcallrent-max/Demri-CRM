// Demri affiche des données financières : ce service worker ne garde AUCUNE page, réponse ou
// pièce de l'application sur l'appareil. Il ne range que la page « hors connexion », sans donnée.
const CACHE = "demri-hors-connexion-1";
const SECOURS = "/hors-connexion.html";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.add(new Request(SECOURS, { cache: "reload" }))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((noms) => Promise.all(noms.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  // Seules les ouvertures de page sont interceptées, et toujours servies par le réseau.
  if (e.request.mode !== "navigate" || e.request.method !== "GET") return;
  e.respondWith(fetch(e.request).catch(async () => (await caches.match(SECOURS)) ?? Response.error()));
});
