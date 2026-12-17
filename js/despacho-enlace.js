// Check Packing · despachos manuales y su enlace con Odoo.
//
// Bodega puede crear un despacho antes de que exista en Odoo (Unilever sale por
// traslado, sin pedido de venta, y los datos llegan cada hora). Cuando el
// traslado llega se ENLAZA al check: queda un solo registro, con lo cargado y
// firmado intacto, y el traslado deja de salir como pendiente. Siempre lo
// confirma una persona: puede haber dos camiones al mismo destino el mismo día.
//
//   c.manual      creado a mano (c.base = lo que escribió Bodega)
//   c.enlaces     [{ clave, orden, por, fecha, despacho }] salidas de Odoo unidas
//   c.sustituye   los enlaces reemplazan a la base (manual); si es false se suman
//                 (un camión que lleva dos traslados)
//   c.noEs        claves que Bodega dijo que no son este despacho
//   c.historialEnlaces   quién enlazó y desenlazó
//   c.anulado     { por, fecha, motivo, reemplazo }  (no se borra nada)

import { CONFIG } from "./config.js";
import * as st from "./store.js";

const CP = () => CONFIG.checkPacking;
export const claveLote = (t) => String(t || "").toUpperCase().replace(/\s+/g, "");
export const activo = (c) => !!c && c.estado !== "Anulado";
const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const yo = () => st.getUsuario()?.correo || "";

// clave de Odoo → check activo que la tiene enlazada.
export function mapaEnlaces(checks) {
  const m = new Map();
  for (const c of Object.values(checks)) if (activo(c)) for (const e of c.enlaces || []) m.set(e.clave, c);
  return m;
}

// ¿Le falta su documento de Odoo? Los manuales y los que se iniciaron sobre el
// pedido cuando todavía no había traslado (y Odoo lo despachó por traslados).
export function porEnlazar(c, lista) {
  if (!activo(c) || (c.enlaces || []).length) return false;
  if (c.manual) return true;
  return !lista.some((d) => d.pedido === c.pedido) && lista.some((d) => d.tipo === "traslado" && d.orden === c.pedido);
}
export const horasSinEnlazar = (c) => (Date.now() - new Date(c.creado).getTime()) / 3600000;

const dias = (a, b) => Math.abs(new Date(`${st.diaISO(a)}T12:00:00Z`) - new Date(`${st.diaISO(b)}T12:00:00Z`)) / 86400000;
const codigos = (d) => new Set(d.lineas.map((l) => String(l.codigo).toUpperCase()));

// Puntaje de parecido entre un check y una salida de Odoo (0 = no se parece).
function parecido(c, d) {
  const a = c.base || c.despacho;
  const mios = codigos(a);
  const comunes = [...codigos(d)].filter((k) => mios.has(k)).length;
  if (!comunes) return 0;
  const n = comunes / Math.max(mios.size, d.lineas.length);
  const orden = a.orden || (c.manual ? "" : c.pedido);
  if (orden && d.orden) return orden === d.orden ? 2 + n : 0;
  if ((a.destino_codigo || "") !== (d.destino_codigo || "")) return 0;
  const cli = [st.norm(a.cliente), st.norm(d.cliente)];
  if (cli[0] && cli[1] && cli[0] !== cli[1]) return 0;
  const dd = dias(a.fecha, d.fecha);
  return dd > CP().diasEnlace ? 0 : 1 + n - dd / 100;
}

// Salidas de Odoo que se pueden enlazar a un check (libres o con su propio check).
export function enlazables(c, lista, checks) {
  const tomadas = mapaEnlaces(checks);
  return lista
    .filter((d) => d.tipo !== "programado" && d.pedido !== c.pedido && !tomadas.has(d.pedido))
    .map((d) => ({ d, puntaje: parecido(c, d), otro: activo(checks[d.pedido]) ? checks[d.pedido] : null }))
    .sort((a, b) => b.puntaje - a.puntaje || dias(a.d.fecha, c.despacho.fecha) - dias(b.d.fecha, c.despacho.fecha));
}
export const sugeridas = (c, lista, checks) => (porEnlazar(c, lista) ? enlazables(c, lista, checks).filter((x) => x.puntaje && !(c.noEs || []).includes(x.d.pedido)) : []);
// Al revés: checks sin enlazar que parecen ser esta salida de Odoo.
export const checksParecidos = (d, lista, checks) =>
  mapaEnlaces(checks).has(d.pedido) ? [] : Object.values(checks).filter((c) => c.pedido !== d.pedido && porEnlazar(c, lista) && !(c.noEs || []).includes(d.pedido) && parecido(c, d));

// Suma líneas de varias salidas por producto.
function sumar(lineas) {
  const m = new Map();
  for (const l of lineas) {
    const x = m.get(l.codigo);
    if (!x) m.set(l.codigo, { ...l, lotes_odoo: (l.lotes_odoo || []).map((y) => ({ ...y })) });
    else {
      x.cantidad = r3(x.cantidad + l.cantidad);
      for (const y of l.lotes_odoo || []) {
        const z = x.lotes_odoo.find((w) => claveLote(w.lote) === claveLote(y.lote));
        if (z) z.cantidad = r3(z.cantidad + y.cantidad);
        else x.lotes_odoo.push({ ...y });
      }
    }
  }
  return [...m.values()];
}
const fresca = (lista, clave) => lista.find((d) => d.pedido === clave);
const deEnlaces = (c, lista) => (c.enlaces || []).map((e) => fresca(lista, e.clave) || e.despacho);

// Recalcula c.despacho con lo último de Odoo (solo checks en proceso). Lo
// asignado (lotes y paradas) se conserva y sigue a su producto aunque Odoo
// cambie el orden o agregue productos.
export function actualizarDesdeOdoo(c, lista) {
  if (c.estado !== "En proceso") return;
  c.base = (c.manual ? null : fresca(lista, c.pedido)) || c.base || c.despacho;
  const base = c.base;
  const extra = deEnlaces(c, lista);
  let lineas = base.lineas;
  if (extra.length && c.sustituye) {
    const odoo = sumar(extra.flatMap((d) => d.lineas));
    const usados = new Set();
    lineas = base.lineas.map((l) => {
      const o = odoo.find((x) => x.codigo === l.codigo && !usados.has(x.codigo));
      if (!o) return { ...l, cantidad: l.cantidad ?? 0, sinOdoo: true };
      usados.add(o.codigo);
      return { ...o, cantidad_manual: l.cantidad };
    });
    lineas.push(...odoo.filter((o) => !usados.has(o.codigo)));
  } else if (extra.length) lineas = sumar([...base.lineas, ...extra.flatMap((d) => d.lineas)]);

  // Cada asignación sigue a su producto (código + repetición), no a su posición.
  const claves = (ls) => {
    const n = {};
    return ls.map((l) => `${l.codigo}#${(n[l.codigo] = (n[l.codigo] || 0) + 1)}`);
  };
  const antes = claves(c.despacho.lineas);
  const ahora = claves(lineas);
  const asign = {};
  antes.forEach((k, i) => {
    const as = c.lineas[i];
    if (!as?.length) return;
    let j = ahora.indexOf(k);
    if (j < 0) {
      // El producto ya no está en Odoo, pero se cargó: se mantiene a la vista.
      lineas = [...lineas, { ...c.despacho.lineas[i], cantidad: 0, sinOdoo: true }];
      ahora.push(k);
      j = lineas.length - 1;
    }
    asign[j] = as;
  });
  c.lineas = asign;
  c.despacho = {
    ...base,
    lineas,
    albaranes: [...new Set([...(base.albaranes || []), ...extra.flatMap((d) => d.albaranes)])],
    orden: [...new Set([base.orden, ...extra.map((d) => d.orden)].filter(Boolean))].join(", "),
    estado: estadoOdoo(c, lista, base),
  };
}
export function estadoOdoo(c, lista, base = c.despacho) {
  const extra = deEnlaces(c, lista);
  const todas = c.sustituye ? extra : [fresca(lista, c.pedido) || base, ...extra];
  return todas.length && todas.every((d) => d.estado === "Despachado") ? "Despachado" : "Por despachar";
}

// Diferencias entre lo cargado y lo que dice Odoo, por producto y lote.
// null = no hay con qué comparar todavía.
export function diferencias(c, lista) {
  if (!(c.enlaces || []).length) return null;
  const fuentes = [...(c.sustituye ? [] : [fresca(lista, c.pedido) || c.base || c.despacho]), ...deEnlaces(c, lista)];
  const odoo = new Map(sumar(fuentes.flatMap((d) => d.lineas)).map((l) => [l.codigo, l]));
  const carga = new Map();
  c.despacho.lineas.forEach((l, i) => {
    const x = carga.get(l.codigo) || { linea: l, total: 0, lotes: new Map() };
    for (const a of c.lineas[i] || []) {
      x.total = r3(x.total + (a.cantidad || 0));
      const k = claveLote(a.lote);
      x.lotes.set(k, { lote: a.lote, cantidad: r3((x.lotes.get(k)?.cantidad || 0) + (a.cantidad || 0)) });
    }
    carga.set(l.codigo, x);
  });
  if (![...carga.values()].some((x) => x.total)) return null;
  const out = [];
  for (const cod of new Set([...odoo.keys(), ...carga.keys()])) {
    const o = odoo.get(cod);
    const k = carga.get(cod);
    const check = k?.total || 0;
    const enOdoo = r3(o?.cantidad || 0);
    if (!check && !enOdoo) continue;
    const lotes = [];
    if (o?.lotes_odoo?.length) {
      const deOdoo = new Map(o.lotes_odoo.map((y) => [claveLote(y.lote), y]));
      for (const l of new Set([...deOdoo.keys(), ...(k?.lotes.keys() || [])])) {
        const a = r3(k?.lotes.get(l)?.cantidad);
        const b = r3(deOdoo.get(l)?.cantidad);
        if (a !== b) lotes.push({ lote: k?.lotes.get(l)?.lote || deOdoo.get(l).lote, check: a, odoo: b });
      }
    }
    const l = o || k.linea;
    if (r3(check - enOdoo) || lotes.length) out.push({ codigo: cod, producto: l.producto, uom: l.uom, peso_kg: l.peso_kg, check, odoo: enOdoo, dif: r3(check - enOdoo), lotes });
  }
  return out;
}

// ---- cambios (modifican el check en memoria; guardar es de quien llama) ----

const anotar = (c, accion, clave) => (c.historialEnlaces = [...(c.historialEnlaces || []), { accion, clave, por: yo(), fecha: new Date().toISOString() }]);

export function enlazar(c, ds, lista) {
  if (!(c.enlaces || []).length) c.sustituye = porEnlazar(c, lista);
  c.base = c.base || c.despacho;
  for (const d of ds) {
    if ((c.enlaces || []).some((e) => e.clave === d.pedido)) continue;
    c.enlaces = [...(c.enlaces || []), { clave: d.pedido, orden: d.orden || "", por: yo(), fecha: new Date().toISOString(), despacho: d }];
    anotar(c, "Enlazó", d.pedido);
  }
  actualizarDesdeOdoo(c, lista);
}
export function desenlazar(c, clave, lista) {
  c.enlaces = (c.enlaces || []).filter((e) => e.clave !== clave);
  anotar(c, "Desenlazó", clave);
  actualizarDesdeOdoo(c, lista);
  if (!c.enlaces.length) c.sustituye = false;
}

// MAN-171226-01. Sin conexión no se sabe qué número sigue: se usa un sufijo al
// azar para que dos equipos no escriban el mismo registro.
export function numeroManual(checks, enLinea) {
  const [a, m, d] = st.hoyISO().split("-");
  const pre = `MAN-${d}${m}${a.slice(2)}-`;
  if (!enLinea) return pre + [...crypto.getRandomValues(new Uint8Array(4))].map((n) => "ABCDEFGHJKMNPQRSTUVWXYZ"[n % 23]).join("");
  const n = Math.max(0, ...Object.keys(checks).filter((k) => k.startsWith(pre)).map((k) => Number(k.slice(pre.length)) || 0));
  return pre + String(n + 1).padStart(2, "0");
}

// Textos de identificación de un despacho.
const txtOrdenes = (d, c) => ordenes(d, c).map((o) => `Pedido ${o}`);
export function refs(d, c = null) {
  if (c?.manual || d.tipo === "manual") {
    const al = (c?.enlaces || []).map((e) => e.clave);
    return [`Despacho manual ${c?.pedido || d.pedido}`, ...al, ...txtOrdenes(d, c)].join(" · ");
  }
  const extra = (c?.enlaces || []).map((e) => e.clave);
  if (d.tipo === "traslado") return [`Traslado ${d.pedido}`, ...extra, ...txtOrdenes(d, c)].join(" · ");
  if (d.tipo === "programado") return `Pedido ${d.orden}`;
  return [`Pedido ${d.orden && d.orden !== d.pedido ? `${d.orden} (${d.pedido})` : d.pedido}`, ...extra].join(" · ");
}
export function ordenes(d, c = null) {
  const os = new Set([...String(d.orden || "").split(", "), ...(c?.enlaces || []).map((e) => e.orden)].filter(Boolean));
  return [...os];
}
