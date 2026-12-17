// Guardado en el equipo (IndexedDB). Todo conteo se escribe aquí primero y
// solo después se sube: sin señal la app trabaja igual.
import { CONFIG } from "./config.js";
let p = null;
function abrir() {
  return (p ||= new Promise((ok, mal) => {
    const r = indexedDB.open(CONFIG.demo ? "hub-inventario-demo" : "hub-inventario", 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("kv", { keyPath: "k" });
      r.result.createObjectStore("conteos", { keyPath: "id" }).createIndex("sesion", "sesion");
    };
    r.onsuccess = () => {
      r.result.onversionchange = () => (r.result.close(), (p = null));
      ok(r.result);
    };
    r.onerror = () => ((p = null), mal(r.error));
  }));
}
async function tx(tabla, modo, fn) {
  const db = await abrir();
  return new Promise((ok, mal) => {
    const t = db.transaction(tabla, modo, modo === "readwrite" ? { durability: "strict" } : undefined);
    const r = fn(t.objectStore(tabla));
    t.oncomplete = () => ok(r?.result);
    t.onerror = t.onabort = () => mal(t.error || new Error("No se pudo guardar en el equipo"));
  });
}
export const kv = {
  get: async (k, def = null) => (await tx("kv", "readonly", (s) => s.get(k)))?.v ?? def,
  set: (k, v) => tx("kv", "readwrite", (s) => s.put({ k, v })),
  del: (k) => tx("kv", "readwrite", (s) => s.delete(k)),
};
export const conteos = {
  get: (id) => tx("conteos", "readonly", (s) => s.get(id)),
  todos: () => tx("conteos", "readonly", (s) => s.getAll()),
  deSesion: (ses) => tx("conteos", "readonly", (s) => s.index("sesion").getAll(ses)),
  // Varios a la vez en una sola transacción: o entran todos o ninguno.
  guardar: (lista) => tx("conteos", "readwrite", (s) => void [].concat(lista).forEach((c) => s.put(c))),
  // Lo que baja de SharePoint nunca pisa un cambio local que aún no sube.
  fusionar: (c) =>
    tx("conteos", "readwrite", (s) => {
      const r = s.get(c.id);
      r.onsuccess = () => !r.result?.pend && s.put(c);
    }),
  // Cambio atómico sobre la versión más reciente.
  cambiar: (id, fn) =>
    tx("conteos", "readwrite", (s) => {
      const r = s.get(id);
      r.onsuccess = () => r.result && s.put(fn(r.result));
    }),
};
