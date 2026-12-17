// Datos de Odoo (productos, unidades, lotes, existencias y personas). Se bajan
// cifrados cuando hay señal y quedan en el equipo para trabajar sin internet.
import { CONFIG } from "./config.js";
import { kv } from "./db.js";
import { leerTexto, escribirTexto } from "./sp.js";
import { prepararBusqueda, normLote } from "./calculo.js";

export let D = null; // datos ya indexados

export function indexar(j) {
  const unidades = j.unidades.map(([id, nombre, cat, factor]) => ({ id, nombre, cat, factor }));
  const um = new Map(unidades.map((u) => [u.id, u.nombre]));
  const productos = new Map(j.productos.map(([id, codigo, nombre, umId, lote, caduca, vida, cat]) => [id, { id, codigo, nombre, umId, um: um.get(umId), lote: !!lote, caduca: !!caduca, vida, cat }]));
  const existencias = j.existencias.map(([prodId, loteId, ubic, cant]) => ({ prodId, loteId, ubic, cant }));
  const saldo = new Map();
  for (const e of existencias) if (!CONFIG.bodegasFuera.includes(e.ubic.split("/")[0])) saldo.set(e.loteId, (saldo.get(e.loteId) || 0) + e.cant);
  const lotes = new Map(), porProducto = new Map(), porNombre = new Map();
  for (const [id, prodId, nombre, cad, cadAuto, of] of j.lotes) {
    const l = { id, prodId, nombre, cad, cadAuto: !!cadAuto, of, stock: (saldo.get(id) || 0) > 1e-5 };
    lotes.set(id, l);
    porProducto.set(prodId, [...(porProducto.get(prodId) || []), l]);
    const k = normLote(nombre);
    porNombre.set(k, [...(porNombre.get(k) || []), l]);
  }
  for (const ls of porProducto.values()) ls.sort((a, b) => b.stock - a.stock || b.id - a.id);
  const conStock = new Set(existencias.filter((e) => e.cant > 0 && !CONFIG.bodegasFuera.includes(e.ubic.split("/")[0])).map((e) => e.prodId));
  const lista = [...productos.values()];
  return { generado: j.generado, unidades, productos, lotes, porProducto, porNombre, existencias, personas: j.personas.map(([id, nombre, puesto]) => ({ id, nombre, puesto })), indice: prepararBusqueda(lista, conStock), crudo: j };
}

async function descifrar(sobre, clave64) {
  const b = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const k = await crypto.subtle.importKey("raw", b(clave64.trim()), "AES-GCM", false, ["decrypt"]);
  const plano = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b(sobre.iv) }, k, b(sobre.data));
  const flujo = sobre.gz ? new Blob([plano]).stream().pipeThrough(new DecompressionStream("gzip")) : new Blob([plano]).stream();
  return JSON.parse(await new Response(flujo).text());
}

export async function cargarLocal() {
  const j = await kv.get("odoo");
  if (j) D = indexar(j);
  return D;
}
// Baja la versión más reciente; devuelve true si cambió.
export async function actualizar() {
  if (CONFIG.demo) {
    if (D) return false;
    const j = await (await fetch("demo.json")).json();
    D = indexar(j);
    await kv.set("odoo", j);
    return true;
  }
  const r = await fetch(`${CONFIG.datos}?t=${Date.now()}`, { cache: "no-store" });
  if (!r.ok) throw new Error(`Datos de Odoo no disponibles (${r.status})`);
  const sobre = await r.json();
  if (D && sobre.huella && sobre.huella === (await kv.get("odoo:huella"))) return false;
  let clave = await kv.get("clave"), j = null;
  if (clave) j = await descifrar(sobre, clave).catch(() => null);
  if (!j) {
    clave = await leerTexto(`${CONFIG.sp.carpeta}/clave_of.txt`);
    j = await descifrar(sobre, clave);
    await kv.set("clave", clave);
  }
  D = indexar(j);
  await kv.set("odoo", j);
  await kv.set("odoo:huella", sobre.huella || "");
  return true;
}

// ---------- corte: existencia de Odoo fijada para comparar ----------
const archivoCorte = (sesion) => `inventario_corte_${sesion.normalize("NFD").replace(/[^a-zA-Z0-9]+/g, "_")}.json`;
export async function fijarCorte(sesion, quien) {
  const c = { sesion, quien, fijado: new Date().toISOString(), generado: D.generado, existencias: D.crudo.existencias, lotes: D.crudo.lotes };
  if (!CONFIG.demo) await escribirTexto(CONFIG.sp.carpeta, archivoCorte(sesion), JSON.stringify(c));
  await kv.set("corte:" + sesion, c);
  return c;
}
export async function leerCorte(sesion) {
  if (!CONFIG.demo && navigator.onLine)
    try {
      const c = JSON.parse(await leerTexto(`${CONFIG.sp.carpeta}/${archivoCorte(sesion)}`));
      await kv.set("corte:" + sesion, c);
      return c;
    } catch {}
  return kv.get("corte:" + sesion);
}
export function datosDeCorte(c) {
  if (!c) return D;
  const d = indexar({ ...D.crudo, existencias: c.existencias, lotes: c.lotes, generado: c.generado });
  return d;
}
