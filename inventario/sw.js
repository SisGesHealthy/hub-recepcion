// Abre sin señal y al instante: la app se sirve SIEMPRE desde el equipo y la
// versión nueva se baja por detrás. Al publicar cambios hay que subir VERSION.
const VERSION = "hub-inventario-v2";
const MODULOS = ["ajustes", "app", "auth", "calculo", "config", "contar", "datos", "db", "equipo", "estado", "lugares", "registros", "resumen", "sp", "sync", "ui", "xlsx"];
const ARCHIVOS = ["./", "./manifest.json", "./css/estilos.css", "../vendor/msal-browser.min.js", "../icons/logo.png", "../icons/icon-192.png", ...MODULOS.map((n) => `./js/${n}.js`)];
const PROPIOS = new Set(ARCHIVOS.map((u) => new URL(u, self.location).pathname));
const llenar = async () => (await caches.open(VERSION)).addAll(ARCHIVOS.map((u) => new Request(u, { cache: "reload" })));

self.addEventListener("install", (e) => e.waitUntil(llenar().then(() => self.skipWaiting())));
self.addEventListener("activate", (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith("hub-inventario-") && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  )
);
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== self.location.origin) return;
  const pagina = e.request.mode === "navigate";
  if (!pagina && !PROPIOS.has(u.pathname)) return; // datos de Odoo: los maneja la app
  const clave = pagina ? new URL("./", self.location).href : u.origin + u.pathname;
  e.respondWith(
    caches.match(clave, { cacheName: VERSION }).then((guardado) => {
      if (guardado) return guardado;
      // Otra app del mismo dominio pudo borrar la copia: se vuelve a llenar.
      e.waitUntil(llenar().catch(() => {}));
      return fetch(e.request);
    })
  );
});
