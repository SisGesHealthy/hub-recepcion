// Check Packing (registro P.BOD.01.R07 «Check packing · despacho producto
// terminado»). Bodega arma el despacho a partir de:
//   · las SALIDAS de planta de Odoo, una por camión: entrega directa al cliente
//     o traslado a Unilever, Emergent Cold… (scripts/exportar_of.py), o un
//     despacho creado a mano que después se enlaza (despacho-enlace.js), y
//   · los lotes y paradas que liberó Calidad - Planta (listas Lotes y Registros).
// Navegación: despachos programados por fecha (como Bodega con la fruta) →
// producto → elegir lote → se despliegan sus paradas → Bodega confirma cuáles
// salen y cuántas cajas/tachos → transporte, inspección del camión y firmas.
//
// Se guarda en este equipo (kv "despacho:checks", con las firmas) y se sube
// por la cola a SharePoint: CheckPacking (una fila por pedido; Datos = el check
// completo en JSON para seguirlo en otro equipo) y, al cerrar,
// CheckPackingLineas (una fila por producto · lote · parada) y las 3 firmas.
// El empaque de cada producto (cajas, tachos… y cuánto lleva) no existe en
// Odoo: se configura en «Empaques por producto» (configuracion.json).

import { CONFIG } from "./config.js";
import { el, clear } from "./dom.js";
import * as st from "./store.js";
import { toast, hoja, confirmar, campoNum, vacio, panelFirma, imagen } from "./ui.js";
import * as en from "./despacho-enlace.js";

const { claveLote } = en;

const K_CHECKS = "despacho:checks";
const CP = () => CONFIG.checkPacking;
const TZ = "America/Guayaquil";
const num = (n, dec = 1) => (n === null || n === undefined || n === "" ? "" : Number(n).toLocaleString("es-EC", { maximumFractionDigits: dec }));
const horaAhora = () => new Date().toLocaleTimeString("es-EC", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });
const diaSemana = (d) => new Date(`${d}T12:00:00-05:00`).toLocaleDateString("es-EC", { timeZone: TZ, weekday: "long", day: "2-digit", month: "2-digit" });

export async function render(vista, resto = []) {
  if (CONFIG.useMock) {
    await (await import("./mock.js")).sembrarDespachoDemo();
    await st.cargarConfig({ esperar: true });
  }
  if (resto[0] === "cp" && resto[1]) return pantallaCheck(vista, decodeURIComponent(resto[1]));
  if (resto[0] === "ver" && resto[1]) return verCheck(vista, decodeURIComponent(resto[1]));
  if (resto[0] === "nuevo") return pantallaNuevo(vista, resto[1] ? decodeURIComponent(resto[1]) : "");
  if (resto[0] === "empaques") return pantallaEmpaques(vista);
  if (resto[0] === "historial") return pantallaHistorial(vista);
  return pantallaDespachos(vista);
}

// ---------------- datos ----------------

async function despachosOdoo() {
  const d = await st.cargarOF();
  return { lista: d.despachos || [], generado: d.generado, error: d.error, productos: d.productos || [], clientes: d.clientes || [] };
}
const LISTA = "checkPacking";
const LINEAS = "checkPackingLineas";
const FIRMAS = [["bodega", "FirmaBodega"], ["conductor", "FirmaConductor"], ["calidad", "FirmaCalidad"]];
const r3 = (n) => (n === null || n === undefined || n === "" ? null : Math.round(Number(n) * 1000) / 1000);

const leerChecks = () => st.kvGet(K_CHECKS, {});
async function guardarLocal(c) {
  const m = await leerChecks();
  c.actualizado = new Date().toISOString();
  m[c.pedido] = c;
  await st.kvSet(K_CHECKS, m);
}
// Cada cambio se guarda al instante en el equipo; a SharePoint sube la cabecera
// unos segundos después del último cambio (o al «Guardar avance» / cerrar).
let tSubir = null;
async function guardarCheck(c, { subirYa = false } = {}) {
  await guardarLocal(c);
  clearTimeout(tSubir);
  if (subirYa) return subirCabecera(c);
  tSubir = setTimeout(() => subirCabecera(c), 8000);
}
const donde = (c) => [["Title", "eq", c.pedido]];
async function subirCabecera(c, extra = {}) {
  clearTimeout(tSubir);
  tSubir = null;
  await st.encolarOperacion({ tipo: "upsertWhere", lista: LISTA, where: donde(c), campos: { ...cabecera(c), ...extra }, ref: c.pedido });
}

// Fila de CheckPacking. Datos lleva el check completo sin las imágenes.
function cabecera(c) {
  const d = c.despacho;
  const tr = c.transporte || {};
  const t = totales(c);
  const firmas = Object.fromEntries(Object.entries(c.firmas || {}).map(([k, v]) => [k, v ? { nombre: v.nombre } : null]));
  return {
    Title: c.pedido,
    Dia: st.diaISO(d.fecha),
    FechaEntrega: d.fecha || null,
    Cliente: d.cliente || "",
    RefCliente: d.ref_cliente || "",
    Estado: c.estado,
    TipoDespacho: c.manual ? "Manual" : d.tipo === "traslado" ? "Traslado" : "Venta",
    OrdenVenta: en.ordenes(d, c).join(", "),
    Traslado: [...new Set([...(d.tipo === "traslado" ? [d.pedido] : []), ...(c.enlaces || []).map((e) => e.clave)])].join(", "),
    TotalKg: r3(t.kg),
    TotalBultos: t.totalBultos,
    DetalleBultos: textoBultos(t),
    Pallets: c.pallets ?? null,
    HoraLlegada: tr.llegada || "",
    HoraSalida: tr.salida || "",
    Placa: tr.placa || "",
    Conductor: tr.conductor || "",
    Transportista: tr.proveedor || "",
    Destino: tr.destino || "",
    TempRequerida: tr.tempReq || "",
    TempCarga: tr.tempCarga ?? null,
    Inspeccion: JSON.stringify(c.inspeccion || {}),
    Observaciones: c.observaciones || "",
    ResponsableCalidad: c.firmas?.calidad?.nombre || "",
    ResponsableBodega: c.firmas?.bodega?.nombre || "",
    CreadoPor: c.por || "",
    CerradoPor: c.estado === "Cerrado" ? c.cerradoPor || "" : "",
    FechaCierre: c.estado === "Cerrado" ? c.cerrado || null : null,
    Datos: JSON.stringify({ ...c, firmas }),
  };
}
// Filas de CheckPackingLineas: una por producto · lote · parada.
function filasLineas(c) {
  const d = c.despacho;
  const out = [];
  d.lineas.forEach((l, i) =>
    asignadas(c, i).forEach((a) =>
      out.push({
        Title: `${c.pedido}|${i + 1}|${a.lote}|${a.parada}`,
        Pedido: c.pedido,
        Dia: st.diaISO(d.fecha),
        Cliente: d.cliente || "",
        Linea: i + 1,
        CodigoProducto: l.codigo,
        Producto: l.producto,
        Lote: a.lote,
        LoteId: a.loteId ?? null,
        FechaProduccion: a.fechaProd || "",
        Parada: String(a.parada),
        Cantidad: r3(a.cantidad),
        UnidadVenta: l.uom || "",
        Bultos: a.bultos ?? null,
        TipoBulto: a.unidad || "",
        Kg: r3(kgDe(l, a.cantidad)),
        Origen: a.origen || "Calidad - Planta",
      })
    )
  );
  return out;
}
// Cierre: cabecera, firmas (una imagen por operación), líneas (las que ya no
// están se borran si se reabrió) y al final Estado = Cerrado, para que en
// SharePoint no quede «Cerrado» un registro a medio subir.
async function subirCierre(c) {
  await guardarLocal(c);
  await subirCabecera(c, { Estado: "En proceso", CerradoPor: "", FechaCierre: null });
  for (const [k, campo] of FIRMAS) {
    const f = c.firmas?.[k];
    if (f?.blob) await st.encolarOperacion({ tipo: "updateWhere", lista: LISTA, where: donde(c), campos: {}, foto: { campo, ext: "png" }, ref: c.pedido }, f.blob);
  }
  const filas = filasLineas(c);
  const ids = new Set(filas.map((f) => f.Title));
  for (const id of c.lineasSubidas || []) if (!ids.has(id)) await st.encolarOperacion({ tipo: "removeWhere", lista: LINEAS, where: [["Title", "eq", id]], ref: c.pedido });
  for (const f of filas) await st.encolarOperacion({ tipo: "upsertWhere", lista: LINEAS, where: [["Title", "eq", f.Title]], campos: f, ref: c.pedido });
  c.lineasSubidas = [...ids];
  await guardarLocal(c);
  await subirCabecera(c);
}

// Anular: no se borra el registro, solo sus líneas de detalle (para que el
// producto no se cuente dos veces). Se puede restaurar.
async function anularCheck(c, motivo, reemplazo = "") {
  c.estadoPrevio = c.estado;
  c.estado = "Anulado";
  c.anulado = { por: st.getUsuario()?.correo || "", fecha: new Date().toISOString(), motivo, reemplazo };
  for (const id of c.lineasSubidas || []) await st.encolarOperacion({ tipo: "removeWhere", lista: LINEAS, where: [["Title", "eq", id]], ref: c.pedido });
  c.lineasSubidas = [];
  await guardarCheck(c, { subirYa: true });
}
async function restaurarCheck(c) {
  const tomadas = en.mapaEnlaces(await leerChecks());
  const choca = [c.pedido, ...(c.enlaces || []).map((e) => e.clave)].find((k) => tomadas.has(k));
  if (choca) throw new Error(`${choca} está enlazado al check ${tomadas.get(choca).pedido}. Desenlázalo primero.`);
  c.restaurado = [...(c.restaurado || []), { ...c.anulado, restauro: st.getUsuario()?.correo || "", el: new Date().toISOString() }];
  c.estado = c.estadoPrevio || "En proceso";
  delete c.anulado;
  if (c.estado === "Cerrado") return subirCierre(c);
  return guardarCheck(c, { subirYa: true });
}

// Check guardado en SharePoint → mismo objeto que el local. Las firmas se
// muestran desde la lista (columna de imagen).
function desdeSP(r) {
  let c;
  try {
    c = JSON.parse(r.Datos || "{}");
  } catch {
    c = {};
  }
  if (!c.pedido || !c.despacho) return null;
  c.firmas = c.firmas || {};
  for (const [k, campo] of FIRMAS) if (c.firmas[k] && r[campo]) c.firmas[k] = { ...c.firmas[k], remota: { lista: LISTA, id: r.ID, valor: r[campo] } };
  return c;
}
async function pendientes() {
  return new Set((await st.operacionesPendientes()).filter((o) => o.lista === LISTA || o.lista === LINEAS).map((o) => o.ref));
}
// Lee de SharePoint y lo une a lo local: manda lo que tenga cambios en cola o
// sea más reciente en este equipo (así no se pierden las firmas recién tomadas).
let errorSP = null;
async function refrescar(where, top = 1000) {
  try {
    const rows = await st.getApi().items(LISTA, { where, top, orderby: "ID desc" });
    const pend = await pendientes();
    const local = await leerChecks();
    for (const r of rows) {
      const c = desdeSP(r);
      if (!c) continue;
      const l = local[c.pedido];
      if (l && (pend.has(c.pedido) || String(l.actualizado || "") >= String(c.actualizado || ""))) continue;
      local[c.pedido] = c;
    }
    await st.kvSet(K_CHECKS, local);
    errorSP = null;
  } catch (e) {
    console.warn("Check packing:", e);
    errorSP = e.status === 403 || e.status === 401 ? "Tu cuenta no tiene acceso a esta información (se muestra lo guardado en este equipo). Avisa a Sistemas." : "Sin conexión: se muestra lo guardado en este equipo.";
  }
  return errorSP;
}

// Unidad de la venta en Odoo, corta: kg, uds, cajas.
function uomCorta(uom) {
  const u = (uom || "").toLowerCase();
  if (u === "kg") return "kg";
  if (u.startsWith("caja")) return "cajas";
  if (u === "units" || u.startsWith("unid")) return "uds";
  return uom || "";
}
// Kilos de una cantidad en la unidad de la venta (Units → peso del producto en Odoo).
function kgDe(linea, cant) {
  if (!cant) return 0;
  return (linea.uom || "").toLowerCase() === "kg" ? cant : cant * (linea.peso_kg || 0);
}
const pal = (unidad, n) => {
  const u = (unidad || "Cajas").toLowerCase();
  return n === 1 ? u.replace(/es$/, "").replace(/s$/, "") : u;
};

// Empaque del producto: el configurado o, si no hay, el que se deduce del
// nombre (14KG, CAJAS 10 UDS, 12 X 14 OZ) o de la unidad de venta (Caja de 12).
export function empaqueDe(linea) {
  const cfg = CP().empaques[linea.codigo] || {};
  if (cfg.contenido) return { unidad: cfg.unidad || "Cajas", contenido: Number(cfg.contenido), conservacion: cfg.conservacion || "", origen: "config" };
  const nombre = linea.producto || "";
  const uom = (linea.uom || "").toLowerCase();
  const base = { unidad: cfg.unidad || "Cajas", conservacion: cfg.conservacion || "" };
  let m;
  if (uom.startsWith("caja")) return { ...base, contenido: 1, origen: "nombre" };
  if (uom !== "kg" && (m = /caja?s?\s*(?:de\s*)?(\d+)\s*ud/i.exec(nombre))) return { ...base, contenido: Number(m[1]), origen: "nombre" };
  if (uom !== "kg" && (m = /\b(\d+)\s*X\s*\d/i.exec(nombre))) return { ...base, contenido: Number(m[1]), origen: "nombre" };
  if (uom === "kg" && (m = /(\d+(?:[.,]\d+)?)\s*KG\b/i.exec(nombre))) return { ...base, contenido: Number(m[1].replace(",", ".")), origen: "nombre" };
  return { ...base, contenido: null, origen: "falta" };
}
const textoEmpaque = (linea, e = empaqueDe(linea)) => (e.contenido ? `${e.unidad} de ${num(e.contenido, 3)} ${uomCorta(linea.uom)}` : "Empaque sin configurar");

function nuevoCheck(d) {
  return {
    pedido: d.pedido,
    despacho: d, // copia de lo que dijo Odoo al iniciar (para verlo aunque salga del archivo)
    estado: "En proceso",
    creado: new Date().toISOString(),
    por: st.getUsuario()?.correo || "",
    lineas: {},
    transporte: { llegada: "", salida: "", placa: "", conductor: "", proveedor: "", destino: d.entrega || d.cliente || "", tempReq: tempSugerida(d), tempCarga: null },
    inspeccion: {},
    observaciones: "",
    pallets: null,
    firmas: {},
  };
}
function tempSugerida(d) {
  const cons = d.lineas.map((l) => empaqueDe(l).conservacion).filter(Boolean);
  return cons.length && cons.every((c) => c === "Congelado") ? "Congelado" : "Refrigerado";
}
const asignadas = (c, i) => c.lineas[i] || [];
const sumaCant = (c, i) => asignadas(c, i).reduce((s, a) => s + (a.cantidad || 0), 0);
const sumaBultos = (c, i) => asignadas(c, i).reduce((s, a) => s + (a.bultos || 0), 0);
function totales(c) {
  const d = c.despacho;
  let kg = 0;
  const bultos = {};
  d.lineas.forEach((l, i) => {
    for (const a of asignadas(c, i)) {
      kg += kgDe(l, a.cantidad);
      bultos[a.unidad || "Cajas"] = (bultos[a.unidad || "Cajas"] || 0) + (a.bultos || 0);
    }
  });
  return { kg, bultos, totalBultos: Object.values(bultos).reduce((s, n) => s + n, 0) };
}
const textoBultos = (t) => Object.entries(t.bultos).filter(([, n]) => n).map(([u, n]) => `${n} ${pal(u, n)}`).join(" · ");
const rango = (req) => CP().temperaturas[req] || null;
const textoRango = (req) => {
  const r = rango(req);
  return r ? `${num(r.min)} °C a ${num(r.max)} °C` : "";
};
const enRango = (t, req) => {
  const r = rango(req);
  return t === null || t === undefined || !r ? null : t >= r.min && t <= r.max;
};
// Producto de un despacho manual sin enlazar: no hay cantidad contra qué comparar.
// (cantidad 0 es otra cosa: se cargó, pero no está en Odoo → diferencia).
const sinPrevisto = (l) => l.cantidad === null || l.cantidad === undefined;
const estadoLinea = (c, i, l) => {
  const s = sumaCant(c, i);
  if (l.sinOdoo && (c.enlaces || []).length) return { cls: "falta", txt: "No está en el traslado de Odoo" };
  if (!s) return { cls: "pend", txt: "Sin lote" };
  if (sinPrevisto(l)) return { cls: "ok", txt: "Con lote" }; // manual: vale lo que se carga
  const dif = Math.round((s - l.cantidad) * 1000) / 1000;
  if (!dif) return { cls: "ok", txt: "Completo" };
  return dif < 0 ? { cls: "falta", txt: `Faltan ${num(-dif, 3)} ${uomCorta(l.uom)}` } : { cls: "excede", txt: `Excede ${num(dif, 3)} ${uomCorta(l.uom)}` };
};

// Ya despachado de un lote · parada en OTROS check packing (informativo).
function despachadoEnOtros(checks, pedido, lote, etiqueta) {
  const out = [];
  for (const c of Object.values(checks)) {
    if (c.pedido === pedido || !en.activo(c)) continue;
    c.despacho.lineas.forEach((l, i) => {
      for (const a of asignadas(c, i)) if (a.lote === lote && a.parada === etiqueta) out.push(`${c.pedido}: ${num(a.cantidad, 3)} ${uomCorta(l.uom)}`);
    });
  }
  return out;
}

// Una caja de exportación (PTEXP002) se libera en Calidad con el código de su
// unidad (PTEC002): así está en las listas de materiales de Odoo.
const codigosDe = (cod) => {
  const c = String(cod || "").toUpperCase();
  const m = /^PTEXP(\d{3})/.exec(c);
  return m ? [c, `PTEC${m[1]}`] : [c];
};

// Lotes de Calidad - Planta candidatos para una línea: los que Odoo reservó o
// despachó (por código de lote, sirve también para cajas de exportación cuyo
// lote se liberó como pulpa) + los del mismo producto en el catálogo.
async function lotesCandidatos(linea, buscar = "") {
  const api = st.getApi();
  const cat = await st.catalogo();
  const codigos = codigosDe(linea.codigo);
  const nombreCat = (id) => cat.find((c) => c.ID === id)?.field_1 || "";
  const porId = new Map();
  const odoo = new Map((linea.lotes_odoo || []).map((x) => [claveLote(x.lote), x.cantidad]));
  const agregar = (rows) => rows.forEach((l) => porId.set(l.ID, l));
  try {
    if (buscar) agregar(await api.items("lotes", { where: [["Title", "eq", buscar.trim().toUpperCase()]], top: 20 }));
    else {
      for (const t of odoo.keys()) agregar(await api.items("lotes", { where: [["Title", "eq", t]], top: 20 }));
      for (const c of cat.filter((c) => codigos.includes(String(c.Title || "").trim().toUpperCase()))) agregar(await api.items("lotes", { where: [["Producto_x002d_CODId", "eq", c.ID]], orderby: "ID desc", top: 25 }));
    }
  } catch (e) {
    console.warn("Lotes:", e);
  }
  const lotes = [...porId.values()].map((l) => ({
    lote: l,
    titulo: l.Title,
    producto: nombreCat(l.Producto_x002d_CODId),
    fechaProd: st.diaISO(l.Fechadeproducci_x00f3_n || l.field_2),
    odoo: odoo.get(claveLote(l.Title)) ?? null,
  }));
  // Lotes liberados en el Excel M.ASC.02R05 (antes de la app) que no están en
  // Calidad - Planta: se eligen igual, marcados con su origen.
  const enApp = new Set(lotes.map((x) => claveLote(x.titulo)));
  const hist = await st.historialParadas().catch(() => ({}));
  const claves = buscar ? [claveLote(buscar)] : [...odoo.keys(), ...Object.keys(hist).filter((k) => hist[k].some((e) => codigos.includes(e.cod)))];
  const excel = new Map();
  for (const k of claves) {
    if (enApp.has(k) || excel.has(k) || !hist[k]) continue;
    const propias = hist[k].filter((e) => codigos.includes(e.cod));
    // Si el lote es de otro código (ej. caja de exportación liberada como pulpa) se muestran todas.
    const es = (propias.length ? propias : hist[k]).slice().sort((a, b) => String(a.fp).localeCompare(String(b.fp)) || String(a.p).localeCompare(String(b.p), "es", { numeric: true }));
    excel.set(k, { excel: true, titulo: es[0].lote, producto: es[es.length - 1].prod, fechaProd: es[es.length - 1].fp, odoo: odoo.get(k) ?? null, paradas: es });
  }
  // Del Excel se sugieren los de Odoo y los 15 más recientes del producto.
  const delExcel = [...excel.values()].sort((a, b) => (b.odoo !== null) - (a.odoo !== null) || String(b.fechaProd).localeCompare(String(a.fechaProd)));
  lotes.push(...delExcel.filter((x, n) => buscar || x.odoo !== null || n < 15));
  lotes.sort((a, b) => (b.odoo !== null) - (a.odoo !== null) || String(b.fechaProd).localeCompare(String(a.fechaProd)));
  // Lotes de Odoo que no están ni en Calidad - Planta ni en el Excel: se muestran, sin poder elegirse.
  const sinCalidad = buscar ? [] : [...odoo.entries()].filter(([t]) => !lotes.some((x) => claveLote(x.titulo) === t)).map(([t, c]) => ({ titulo: (linea.lotes_odoo || []).find((x) => claveLote(x.lote) === t)?.lote || t, odoo: c }));
  return { lotes, sinCalidad };
}
// Notas al pie del formato para paradas liberadas en el Excel R05.
function notasOrigen(c) {
  const as = Object.values(c.lineas || {}).flat();
  const out = [];
  if (as.some((a) => a.origen === ORIGEN_EXCEL)) out.push("* Parada liberada en el Excel M.ASC.02R05 (antes de la app).");
  if (as.some((a) => a.origen === SIN_DICTAMEN)) out.push("** Parada del Excel M.ASC.02R05 sin dictamen de liberación escrito.");
  return out;
}
const ORIGEN_EXCEL = "Excel R05";
const SIN_DICTAMEN = "Excel R05 · sin dictamen escrito";

// Paradas de un lote del Excel: se despacha lo «Liberado» y lo que no tiene
// dictamen escrito (decisión del usuario, 10/12/2026: opción A, queda marcado).
function paradasExcel(x) {
  return x.paradas.map((e) => ({
    etiqueta: e.p,
    liberacion: e.lib || SIN_DICTAMEN,
    apta: !e.lib || e.lib === "Liberado",
    sinDictamen: !e.lib,
    excel: true,
    brix: e.bx,
    dia: e.fp,
    correcciones: 0,
    responsable: e.resp,
    incidente: e.inc,
  }));
}

// Paradas del lote agrupadas como en Calidad - Planta (día.parada[.encime]);
// las correcciones (-C1…) cuentan como la misma parada y manda la última.
async function paradasDeLote(lote) {
  const rows = (await st.registrosDeLote(lote)).sort((a, b) => a.ID - b.ID);
  const dia = await st.diaDeLote(lote);
  const grupos = new Map();
  for (const r of rows) {
    const ex = await st.extrasDe(r);
    const et = st.etiquetaParada({ ...r, Repeticion: false }, null, dia, ex.numEncime);
    const g = grupos.get(et) || { etiqueta: et, n: r.field_1 || 0, enc: ex.numEncime || 0, filas: [] };
    g.filas.push({ r, ex });
    grupos.set(et, g);
  }
  return [...grupos.values()]
    .sort((a, b) => a.n - b.n || a.enc - b.enc)
    .map((g) => {
      const u = g.filas[g.filas.length - 1];
      const lib = u.ex.liberacion || "";
      return { etiqueta: g.etiqueta, liberacion: lib, apta: lib === "Liberado", brix: u.r.field_2, hora: u.r.Created, correcciones: g.filas.length - 1, responsable: st.nombreResponsable(u.r.field_9) };
    });
}

// ---------------- despachos programados ----------------

function avisoSP() {
  return el("div", { class: errorSP ? "aviso" : "aviso hidden" }, errorSP || "");
}

async function pantallaDespachos(vista) {
  const cont = el("div", { class: "ordenes" }, el("div", { class: "cargando" }, "Cargando despachos de Odoo…"));
  const aviso = el("div", { class: "aviso hidden" });
  const buscar = el("input", { type: "search", class: "obs buscar", placeholder: "Buscar cliente, pedido, producto o lote…" });
  vista.append(
    el("div", { class: "cab" }, [
      el("div", {}, [el("h1", { class: "titulo" }, "Despachos programados"), el("p", { class: "sub" }, "Un check packing por cada camión que sale de planta")]),
      el("div", { class: "cab-botones" }, [
        el("a", { class: "btn btn-verde", href: "#/despacho/nuevo" }, "＋ Despacho sin Odoo"),
        el("a", { class: "btn btn-sec", href: "#/despacho/empaques" }, "📦 Empaques por producto"),
        el("a", { class: "btn btn-sec", href: "#/despacho/historial" }, "📋 Checks cerrados"),
        el("button", { class: "btn btn-sec", onclick: () => cargar() }, "↻ Actualizar"),
      ]),
    ]),
    aviso,
    ...(CONFIG.useMock ? [await barraDemo(() => cargar())] : []),
    buscar,
    cont
  );
  let datos = null;
  let checks = {};
  buscar.addEventListener("input", () => pintar());

  async function cargar() {
    const desde = st.sumarDias(st.hoyISO(), -(CP().diasAnteriores + 15));
    [datos] = await Promise.all([despachosOdoo(), refrescar([["Dia", "ge", desde]])]);
    checks = await leerChecks();
    const viejo = datos.generado && Date.now() - new Date(datos.generado).getTime() > CONFIG.of.horasVigencia * 3600000;
    const msg = [datos.error || (viejo ? `Datos de Odoo del ${st.fmtFecha(datos.generado)}: pueden estar desactualizados.` : ""), errorSP].filter(Boolean).join(" · ");
    aviso.className = msg ? "aviso" : "aviso hidden";
    aviso.textContent = msg;
    pintar();
  }

  function pintar() {
    const q = st.norm(buscar.value);
    const coincide = (d) => !q || st.norm(`${d.cliente} ${d.pedido} ${d.orden || ""} ${d.entrega} ${d.albaranes.join(" ")} ${d.ref_cliente} ${d.lineas.map((l) => `${l.codigo} ${l.producto} ${(l.lotes_odoo || []).map((x) => x.lote).join(" ")}`).join(" ")}`).includes(q);
    // Lo que ya está enlazado a otro check no se repite. Los manuales (y los
    // iniciados sobre un pedido que Odoo despachó por traslado) entran aparte.
    const tomadas = en.mapaEnlaces(checks);
    const desde = st.sumarDias(st.hoyISO(), -CP().diasAnteriores);
    const todos = Object.values(checks);
    const sinEnlazar = todos.filter((c) => en.porEnlazar(c, datos.lista)).sort((a, b) => String(a.creado).localeCompare(String(b.creado)));
    const propios = todos
      .filter((c) => en.activo(c) && (c.manual || c.sustituye) && (c.enlaces || []).length && st.diaISO(c.despacho.fecha) >= desde)
      .map((c) => ({ ...c.despacho, pedido: c.pedido, estado: en.estadoOdoo(c, datos.lista) }));
    const base = [...datos.lista.filter((d) => !tomadas.has(d.pedido)), ...propios];
    const lista = base.filter(coincide);
    const porEnl = sinEnlazar.filter((c) => coincide({ ...c.despacho, pedido: c.pedido }));
    clear(cont);
    if (!base.length && !sinEnlazar.length) return vacio(cont, "No hay despachos programados en Odoo en estos días.");
    if (!lista.length && !porEnl.length) return vacio(cont, "Nada coincide con la búsqueda.");
    const hoy = st.hoyISO();
    const dia = (d) => st.diaISO(d.fecha);
    const cerrado = (d) => checks[d.pedido]?.estado === "Cerrado";
    const orden = (a, b) => String(a.fecha).localeCompare(String(b.fecha));
    const delDia = lista.filter((d) => dia(d) === hoy).sort(orden);
    const futuros = lista.filter((d) => dia(d) > hoy).sort(orden);
    const atrasados = lista.filter((d) => dia(d) < hoy && !cerrado(d) && d.estado !== "Despachado").sort(orden);
    const sinCheck = lista.filter((d) => dia(d) < hoy && !cerrado(d) && d.estado === "Despachado").sort(orden).reverse();
    const anteriores = lista.filter((d) => dia(d) < hoy && cerrado(d)).sort(orden).reverse();
    const ctx = { lista: datos.lista, checks, recargar: cargar };
    const tarjeta = (d) => tarjetaDespacho(d, checks[d.pedido], ctx);
    if (porEnl.length)
      cont.append(
        el("h3", { class: "grupo" }, `Pendientes de enlazar con Odoo · ${porEnl.length}`),
        ...porEnl.map((c) => el("div", { class: "cp-porenlazar" }, [tarjetaDespacho({ ...c.despacho, pedido: c.pedido }, c, ctx), avisoEnlace(c, ctx)]))
      );
    if (atrasados.length) cont.append(el("h3", { class: "grupo texto-rojo" }, `Atrasados (sin despachar) · ${atrasados.length}`), ...atrasados.map(tarjeta));
    cont.append(el("h3", { class: "grupo" }, `Hoy · ${delDia.length}`), ...(delDia.length ? delDia.map(tarjeta) : [el("p", { class: "nota" }, "No hay despachos programados para hoy.")]));
    const dias = [...new Set(futuros.map(dia))];
    for (const d of dias) {
      const xs = futuros.filter((x) => dia(x) === d);
      cont.append(el("h3", { class: "grupo" }, `${d === st.sumarDias(hoy, 1) ? "Mañana" : diaSemana(d)} · ${xs.length}`), ...xs.map(tarjeta));
    }
    if (sinCheck.length)
      cont.append(
        el("details", { class: "atrasadas" }, [
          el("summary", {}, `Despachados en Odoo sin check packing · ${sinCheck.length}`),
          el("p", { class: "nota" }, "Odoo ya marcó la salida pero no hay check packing registrado. Si el camión ya salió, regístralo con los datos que se tengan."),
          ...sinCheck.map(tarjeta),
        ])
      );
    if (anteriores.length)
      cont.append(el("details", { class: "atrasadas" }, [el("summary", {}, `Días anteriores con check cerrado · ${anteriores.length}`), ...anteriores.map(tarjeta)]));
  }

  await cargar();
}

function tarjetaDespacho(d, c, { lista, checks }) {
  // Con check iniciado mandan sus líneas (puede llevar más de un traslado).
  if (en.activo(c)) d = { ...d, lineas: c.despacho.lineas };
  const kg = d.lineas.reduce((s, l, i) => s + kgDe(l, l.cantidad ?? (c ? sumaCant(c, i) : 0)), 0);
  const hechas = c ? d.lineas.filter((l, i) => estadoLinea(c, i, l).cls === "ok").length : 0;
  const dif = c?.estado === "Cerrado" ? en.diferencias(c, lista) : null;
  const parecidos = !c && d.tipo !== "programado" ? en.checksParecidos(d, lista, checks) : [];
  const ir = (r, k) => `#/despacho/${r}/${encodeURIComponent(k)}`;
  let accion;
  let cls = "pend";
  if (d.tipo === "programado") {
    accion = el("a", { class: "btn btn-sec", href: ir("nuevo", d.pedido) }, "Crear despacho manual");
  } else if (c?.estado === "Anulado") {
    accion = el("a", { class: "btn btn-sec", href: ir("ver", d.pedido) }, "Check anulado · ver");
  } else if (c?.estado === "Cerrado") {
    cls = "ok";
    accion = el("a", { class: "btn btn-sec", href: ir("ver", d.pedido) }, `✓ Check cerrado ${c.transporte?.salida ? `· salió ${c.transporte.salida}` : ""}`);
  } else if (c) {
    cls = "curso";
    accion = el("a", { class: "btn btn-azul", href: ir("cp", d.pedido) }, `Continuar · ${hechas}/${d.lineas.length} productos`);
  } else {
    accion = el("a", { class: d.estado === "Despachado" ? "btn btn-ambar" : "btn btn-verde", href: ir("cp", d.pedido) }, d.estado === "Despachado" ? "Registrar check packing" : "Iniciar check packing");
  }
  return el("article", { class: `orden cp-card cp-${cls}` }, [
    el("div", { class: "orden-info" }, [
      el("strong", { class: "orden-prov" }, [d.cliente, d.entrega && st.norm(d.entrega) !== st.norm(d.cliente) ? el("small", { class: "cp-destino" }, ` → ${d.entrega}`) : null]),
      el("span", { class: "orden-fruta" }, d.lineas.map((l) => l.codigo).join(" · ")),
      el("span", { class: "orden-fecha" }, [
        `${st.fmtFecha(d.fecha)} · ${en.refs(d, c)}${d.ref_cliente ? ` · ${d.ref_cliente}` : ""}`,
        d.tipo === "programado" ? el("span", { class: "chip cp-chip-prog" }, "Programado: falta crear el traslado en Odoo") : null,
        d.borrador ? el("span", { class: "chip cp-chip-prog" }, "Borrador en Odoo") : null,
        d.estado === "Despachado" ? el("span", { class: "chip cp-chip-odoo" }, `Odoo: despachado${d.tipo === "venta" || !d.tipo ? ` ${d.albaranes.join(", ")}` : ""}`) : null,
        dif?.length ? el("span", { class: "chip cp-chip-dif" }, "Diferencia con Odoo") : null,
        parecidos.length ? el("span", { class: "chip cp-chip-dif" }, `¿Es el ${parecidos.map((x) => x.pedido).join(" o ")}?`) : null,
      ]),
    ]),
    el("div", { class: "orden-cant" }, [el("b", {}, st.fmtKg(kg)), el("small", {}, `kg · ${d.lineas.length} producto${d.lineas.length > 1 ? "s" : ""}`)]),
    el("div", { class: "orden-accion" }, accion),
  ]);
}

// ---------------- enlace con Odoo ----------------

const resumenSalida = (d) => d.lineas.map((l) => sinPrevisto(l) ? l.codigo : `${l.codigo} ${num(l.cantidad, 3)} ${uomCorta(l.uom)}`).join(" · ");
const resumenCheck = (c) => {
  const t = totales(c);
  return `${c.estado} · ${st.fmtKg(t.kg)} kg · ${textoBultos(t) || "sin cajas todavía"} · placa ${c.transporte?.placa || "—"}`;
};

// Un traslado que ya tiene su propio check: hay dos registros del mismo camión.
// Pregunta cuál queda; el otro se anula con motivo (no se borra).
function elegirCheck(c, otro) {
  return new Promise((ok) => {
    let resp = null;
    const motivo = el("textarea", { class: "obs", rows: "2", placeholder: "Ej.: se registró dos veces el mismo camión" });
    const ficha = (x) =>
      el("div", { class: "cp-ficha" }, [
        el("strong", {}, x.pedido),
        el("small", {}, resumenCheck(x)),
        el("small", {}, `Creado ${st.fmtFecha(x.creado)} por ${x.por || "—"}`),
        el("button", {
          class: "btn btn-verde",
          onclick: () => {
            if (!motivo.value.trim()) return toast("Escribe por qué se anula el otro", "err");
            resp = { queda: x, motivo: motivo.value.trim() };
            h.cerrar();
          },
        }, `Queda ${x.pedido}`),
      ]);
    const h = hoja("Hay dos check packing para este traslado", [
      el("p", { class: "nota" }, "Elige cuál queda. El otro se anula con el motivo que escribas; no se borra y se puede restaurar."),
      el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "Motivo *"), motivo]),
      el("div", { class: "cp-fichas" }, [ficha(c), ficha(otro)]),
    ], { ancho: 620, onCerrar: () => ok(resp) });
  });
}

// Enlaza y guarda. Devuelve la clave del check que quedó, o null si se canceló.
async function hacerEnlace(c, ds, { lista, checks }) {
  for (const d of ds) {
    const otro = checks[d.pedido];
    if (!en.activo(otro) || otro === c) continue;
    const r = await elegirCheck(c, otro);
    if (!r) return null;
    if (r.queda === otro) {
      await anularCheck(c, r.motivo, otro.pedido);
      toast(`Queda ${otro.pedido}; ${c.pedido} quedó anulado`);
      return otro.pedido;
    }
    await anularCheck(otro, r.motivo, c.pedido);
  }
  en.enlazar(c, ds, lista);
  await guardarCheck(c, { subirYa: true });
  toast(`${c.pedido} enlazado con ${ds.map((d) => d.pedido).join(", ")}`);
  return c.pedido;
}

// Buscar a mano entre las salidas de Odoo; permite marcar varias (un camión
// que lleva dos traslados).
function buscarSalida(c, ctx, alEnlazar) {
  const q = el("input", { type: "search", class: "obs", placeholder: "Buscar traslado, pedido, cliente o producto…" });
  const lista = el("div", { class: "cp-elegir" });
  const marcadas = new Map();
  const opciones = en.enlazables(c, ctx.lista, ctx.checks);
  const btn = el("button", {
    class: "btn btn-verde",
    disabled: "",
    onclick: async () => {
      const ds = [...marcadas.values()];
      h.cerrar();
      const r = await hacerEnlace(c, ds, ctx);
      if (r) alEnlazar(r);
    },
  }, "Enlazar");
  const pintar = () => {
    clear(lista);
    const t = st.norm(q.value);
    const vis = opciones.filter(({ d }) => !t || st.norm(`${d.pedido} ${d.orden || ""} ${d.cliente} ${d.entrega} ${d.lineas.map((l) => `${l.codigo} ${l.producto}`).join(" ")}`).includes(t));
    if (!vis.length) return lista.append(el("div", { class: "vacio" }, "No hay salidas de Odoo libres que coincidan. Los datos de Odoo se actualizan cada hora."));
    for (const { d, puntaje, otro } of vis) {
      const chk = el("input", { type: "checkbox", ...(marcadas.has(d.pedido) ? { checked: "" } : {}) });
      chk.addEventListener("change", () => {
        if (chk.checked) marcadas.set(d.pedido, d);
        else marcadas.delete(d.pedido);
        btn.disabled = !marcadas.size;
        btn.textContent = marcadas.size > 1 ? `Enlazar ${marcadas.size} salidas` : "Enlazar";
      });
      lista.append(
        el("label", { class: `cp-lote ${puntaje ? "sug" : ""}` }, [
          el("div", {}, [
            el("strong", {}, `${d.pedido} · ${d.cliente}`),
            el("small", {}, `${st.fmtFecha(d.fecha)} · ${d.entrega}${d.orden && d.orden !== d.pedido ? ` · Pedido ${d.orden}` : ""}`),
            el("small", {}, resumenSalida(d)),
            otro ? el("small", { class: "cp-otros" }, `Ya tiene un check packing (${otro.estado.toLowerCase()})`) : null,
          ]),
          chk,
        ])
      );
    }
  };
  q.addEventListener("input", pintar);
  const h = hoja(`Enlazar ${c.pedido} con Odoo`, [
    el("p", { class: "nota" }, "Marca la salida de Odoo que corresponde a este camión. Si el camión llevó dos traslados, marca los dos."),
    q,
    lista,
    el("div", { class: "fila-botones" }, [el("button", { class: "btn btn-sec", onclick: () => h.cerrar() }, "Cancelar"), btn]),
  ], { ancho: 720 });
  pintar();
}

// Aviso de un check sin enlazar: salidas de Odoo que parecen ser la suya.
function avisoEnlace(c, ctx, alCambiar = () => ctx.recargar()) {
  const sug = en.sugeridas(c, ctx.lista, ctx.checks);
  const horas = en.horasSinEnlazar(c);
  const tarde = horas > CP().horasEnlace;
  return el("div", { class: `cp-enlace ${tarde ? "tarde" : ""}` }, [
    ...sug.map(({ d, otro }) =>
      el("div", { class: "cp-sug" }, [
        el("div", {}, [
          el("b", {}, `${d.pedido} parece ser este despacho. ¿Es el mismo?`),
          el("small", {}, `${st.fmtFecha(d.fecha)} · ${d.entrega} · ${resumenSalida(d)}`),
          otro ? el("small", { class: "cp-otros" }, "Ese traslado ya tiene su propio check packing") : null,
        ]),
        el("div", { class: "cp-sug-btn" }, [
          el("button", {
            class: "btn btn-sec btn-sm",
            onclick: async () => {
              c.noEs = [...(c.noEs || []), d.pedido];
              await guardarCheck(c, { subirYa: true });
              alCambiar(c.pedido);
            },
          }, "No es"),
          el("button", {
            class: "btn btn-verde btn-sm",
            onclick: async () => {
              const r = await hacerEnlace(c, [d], ctx);
              if (r) alCambiar(r);
            },
          }, "Sí, es el mismo"),
        ]),
      ])
    ),
    el("div", { class: "cp-sug" }, [
      el(
        "span",
        { class: tarde ? "texto-rojo" : "cp-espera" },
        tarde
          ? `Lleva ${horas >= 48 ? `${Math.floor(horas / 24)} días` : `${Math.floor(horas)} horas`} sin enlazar con Odoo. Si el traslado no existe, el inventario de Odoo todavía tiene este producto.`
          : sug.length
            ? "¿No es ninguno de estos?"
            : "Todavía no llega su traslado de Odoo (se actualiza cada hora)."
      ),
      el("button", { class: "btn btn-sec btn-sm", onclick: () => buscarSalida(c, ctx, alCambiar) }, "Buscar en Odoo"),
    ]),
  ]);
}

// Sección «Odoo» dentro del check y del formato: enlaces y diferencias.
function panelEnlace(c, ctx, alCambiar) {
  const enl = c.enlaces || [];
  if (en.porEnlazar(c, ctx.lista)) return el("section", { class: "card cp-sec no-print" }, [el("h2", {}, "Enlace con Odoo"), avisoEnlace(c, ctx, alCambiar)]);
  const otro = el("button", { class: "btn btn-sec btn-sm", onclick: () => buscarSalida(c, ctx, alCambiar) }, "＋ Este camión lleva otro traslado");
  if (!enl.length) return el("div", { class: "cp-otro-tras no-print" }, otro);
  const dif = en.diferencias(c, ctx.lista);
  const quitar = async (e) => {
    if (!(await confirmar("Desenlazar", `¿Quitar ${e.clave} de este check? Lo cargado y las firmas no cambian. ${e.clave} vuelve a salir como pendiente.`, { si: "Desenlazar", peligro: true }))) return;
    en.desenlazar(c, e.clave, ctx.lista);
    await guardarCheck(c, { subirYa: true });
    toast(`${e.clave} desenlazado`);
    alCambiar(c.pedido);
  };
  const filaDif = (f) => [
    el("tr", {}, [
      el("td", {}, [el("b", {}, f.codigo), ` ${f.producto}`]),
      el("td", { class: "num" }, `${num(f.check, 3)} ${uomCorta(f.uom)}`),
      el("td", { class: "num" }, `${num(f.odoo, 3)} ${uomCorta(f.uom)}`),
      el("td", { class: `num ${f.dif ? "texto-rojo" : ""}` }, f.dif ? `${f.dif > 0 ? "+" : ""}${num(f.dif, 3)}` : "0"),
    ]),
    ...f.lotes.map((l) =>
      el("tr", { class: "cp-dif-lote" }, [
        el("td", {}, `Lote ${l.lote}`),
        el("td", { class: "num" }, l.check ? num(l.check, 3) : "—"),
        el("td", { class: "num" }, l.odoo ? num(l.odoo, 3) : "—"),
        el("td", { class: "num" }, `${l.check > l.odoo ? "+" : ""}${num(l.check - l.odoo, 3)}`),
      ])
    ),
  ];
  let detalle;
  if (dif === null) detalle = [el("p", { class: "nota" }, "Cuando elijas los lotes se compara lo cargado con lo que dice Odoo.")];
  else if (!dif.length) detalle = [el("div", { class: "cp-falta ok" }, "✓ Lo cargado coincide con Odoo")];
  else
    detalle = [
      c.estado === "Cerrado" ? el("div", { class: "cp-falta excede" }, "Lo cargado no coincide con Odoo") : el("div", { class: "cp-falta" }, "Lo que falta o sobra hasta ahora, según Odoo"),
      el("div", { class: "tabla-scroll-x" }, el("table", { class: "doc-tabla cp-dif" }, [el("tr", {}, ["Producto / lote", "Check", "Odoo", "Diferencia"].map((x) => el("th", {}, x))), ...dif.flatMap(filaDif)])),
      ...(c.estado === "Cerrado" ? [el("p", { class: "nota" }, "El check no se cambia: es lo que se cargó y se firmó. Corrige donde esté el error: en Odoo, o reabriendo el check.")] : []),
    ];
  return el("section", { class: "card cp-sec no-print" }, [
    el("div", { class: "cp-sec-cab" }, [el("h2", {}, "Enlace con Odoo"), otro]),
    ...enl.map((e) =>
      el("div", { class: "cp-sug" }, [
        el("div", {}, [el("b", {}, `${e.clave}${e.orden && e.orden !== e.clave ? ` · Pedido ${e.orden}` : ""}`), el("small", {}, `Enlazado por ${e.por || "—"} el ${st.fmtFecha(e.fecha)}`)]),
        el("button", { class: "btn btn-sec btn-sm", onclick: () => quitar(e) }, "Desenlazar"),
      ])
    ),
    ...detalle,
  ]);
}

// ---------------- despacho sin Odoo ----------------

// Productos que se despachan, con la unidad en que los maneja Odoo y quién los
// compra. vendido = se despacha de verdad (no es un producto intermedio).
function catalogoPT({ lista, productos }) {
  const m = new Map();
  const poner = (cod, x) => m.set(cod, { codigo: cod, clientes: new Set(), vendido: false, ...m.get(cod), ...x });
  for (const p of productos) poner(p.codigo, { producto: p.producto, uom: p.uom_producto, peso_kg: p.peso_kg, clientes: new Set(p.clientes || []), vendido: !!p.clientes?.length });
  for (const [cod, e] of Object.entries(CP().empaques)) poner(cod, { vendido: true, ...(m.has(cod) ? {} : { producto: e.producto || cod, uom: e.uom || "kg", peso_kg: (e.uom || "kg") === "kg" ? 1 : 0 }) });
  for (const d of lista)
    for (const l of d.lineas) {
      poner(l.codigo, { producto: l.producto, uom: l.uom, peso_kg: l.peso_kg, vendido: true });
      m.get(l.codigo).clientes.add(d.cliente);
    }
  return [...m.values()].sort((a, b) => a.codigo.localeCompare(b.codigo));
}
// Línea de un despacho manual: sin cantidad prevista, vale lo que se cargue.
const lineaManual = (p) => ({ codigo: p.codigo, producto: p.producto, uom: p.uom, peso_kg: p.peso_kg, cantidad: null, entregado: 0, lotes_odoo: [] });

// Botones de productos: se tocan todos los que salen. Arriba, lo que compra el
// cliente. elegidos = Map código → línea (en el orden en que se tocaron).
function selectorProductos(cat, elegidos, { cliente, alCambiar, bloqueado = () => "" }) {
  const q = el("input", { type: "search", class: "obs", placeholder: "Buscar por código o nombre…" });
  const caja = el("div", {});
  let verOtros = false;
  const boton = (p) =>
    el("button", {
      type: "button",
      class: `cp-tile ${elegidos.has(p.codigo) ? "sel" : ""}`,
      "aria-pressed": elegidos.has(p.codigo) ? "true" : "false",
      onclick: (ev) => {
        if (elegidos.has(p.codigo)) {
          const no = bloqueado(p.codigo);
          if (no) return toast(no, "err");
          elegidos.delete(p.codigo);
        } else elegidos.set(p.codigo, lineaManual(p));
        const si = elegidos.has(p.codigo);
        ev.currentTarget.classList.toggle("sel", si);
        ev.currentTarget.setAttribute("aria-pressed", String(si));
        alCambiar();
      },
    }, [el("b", {}, p.codigo), el("span", {}, p.producto)]);
  const grilla = (ps) => el("div", { class: "cp-tiles" }, ps.map(boton));
  const pintar = () => {
    clear(caja);
    const t = st.norm(q.value);
    if (t) {
      const ps = cat.filter((p) => st.norm(`${p.codigo} ${p.producto}`).includes(t));
      caja.append(ps.length ? grilla(ps) : el("div", { class: "vacio" }, "Ningún producto coincide."));
      return;
    }
    const cli = cliente();
    const suyo = (p) => elegidos.has(p.codigo) || (cli && p.clientes.has(cli));
    const suyos = cat.filter(suyo);
    const otros = cat.filter((p) => p.vendido && !suyo(p));
    if (suyos.length) {
      caja.append(el("h3", { class: "grupo" }, cli ? `Productos de ${cli}` : "Elegidos"), grilla(suyos));
      const det = el("details", { class: "atrasadas", ...(verOtros ? { open: "" } : {}) }, [el("summary", {}, `Otros productos · ${otros.length}`), grilla(otros)]);
      det.addEventListener("toggle", () => (verOtros = det.open));
      caja.append(det);
    } else caja.append(el("h3", { class: "grupo" }, `Todos los productos · ${otros.length}`), grilla(otros));
  };
  q.addEventListener("input", pintar);
  pintar();
  return { nodo: el("div", {}, [q, caja]), pintar };
}

// Check que debe abrirse directamente en la elección de lotes (recién creado).
let recorrer = "";

async function pantallaNuevo(vista, clave) {
  vista.append(el("div", { class: "cargando" }, "Cargando…"));
  const datos = await despachosOdoo();
  const desde = st.sumarDias(st.hoyISO(), -(CP().diasAnteriores + 15));
  const error = await refrescar([["Dia", "ge", desde]]);
  clear(vista);
  const pre = datos.lista.find((d) => d.pedido === clave); // lo que falta de un pedido programado
  const cat = catalogoPT(datos);
  const DIRECTO = "directo";
  const dest = el("select", { class: "obs" }, [
    el("option", { value: "" }, "— Elige el destino —"),
    ...CP().destinos.map((x) => el("option", { value: x.codigo }, x.corto || x.nombre)),
    el("option", { value: DIRECTO }, "Entrega directa a un cliente"),
  ]);
  // Cliente y pedido se eligen de Odoo (escritos a mano no coincidirían al
  // enlazar). Primero los que tienen despachos en estos días.
  const OTRO = "otro";
  const opcion = (v, t, marcada) => el("option", { value: v, ...(marcada ? { selected: "" } : {}) }, t);
  const abc = (a, b) => a.localeCompare(b, "es");
  const cli = el("select", { class: "obs" });
  const cliOtro = el("input", { type: "text", class: "obs", autocomplete: "off", placeholder: "Nombre del cliente" });
  const ord = el("select", { class: "obs" });
  const campoCli = el("label", { class: "campo hidden" }, [el("span", { class: "campo-label" }, "Cliente *"), cli]);
  const campoOtro = el("label", { class: "campo hidden" }, [el("span", { class: "campo-label" }, "Nombre del cliente *"), cliOtro]);
  const campoOrd = el("label", { class: "campo hidden" }, [el("span", { class: "campo-label" }, "Pedido de venta (opcional)"), ord]);
  const pintarClientes = (elegido) => {
    const externa = dest.value && dest.value !== DIRECTO;
    const fijos = new Set(CP().destinos.map((x) => x.cliente).filter(Boolean)); // Unilever tiene su propio destino
    const recientes = [...new Set(datos.lista.filter((d) => (externa ? d.destino_codigo === dest.value || d.tipo === "programado" : !d.destino_codigo && d.tipo !== "programado")).map((d) => d.cliente))].filter((x) => x && !fijos.has(x)).sort(abc);
    const resto = datos.clientes.filter((x) => !recientes.includes(x) && !fijos.has(x)).sort(abc);
    const op = (x) => opcion(x, x, x === elegido);
    clear(cli);
    cli.append(opcion("", "— Elige el cliente —", !elegido));
    if (recientes.length) cli.append(el("optgroup", { label: "Con despachos en estos días" }, recientes.map(op)));
    if (resto.length) cli.append(el("optgroup", { label: "Todos los clientes" }, resto.map(op)));
    cli.append(opcion(OTRO, "Otro: no está en la lista", elegido === OTRO));
  };
  const pintarOrdenes = (elegida) => {
    const os = new Map();
    for (const d of datos.lista) if (d.orden && d.cliente === cli.value && d.estado !== "Despachado" && (d.tipo === "programado" || !os.has(d.orden))) os.set(d.orden, d);
    clear(ord);
    ord.append(opcion("", os.size ? "— Sin pedido —" : cli.value ? "No tiene pendientes" : "Elige el cliente", !elegida));
    for (const [o, d] of [...os].sort((a, b) => abc(a[0], b[0]))) ord.append(opcion(o, `${o}${d.tipo === "traslado" ? "" : ` · entrega ${st.fmtFecha(d.fecha, false)}`}`, o === elegida));
  };
  const dia = el("input", { type: "date", class: "obs", value: st.hoyISO() });
  const hora = el("input", { type: "time", class: "obs", value: horaAhora() });
  const fijo = () => CP().destinos.find((x) => x.codigo === dest.value)?.cliente;
  const mostrar = () => {
    const oculto = !dest.value || !!fijo();
    [campoCli, campoOrd].forEach((x) => x.classList.toggle("hidden", oculto));
    campoOtro.classList.toggle("hidden", oculto || cli.value !== OTRO);
  };
  dest.addEventListener("change", () => {
    const antes = cli.value || pre?.cliente || "";
    pintarClientes(antes);
    pintarOrdenes(ord.value || pre?.orden || "");
    mostrar();
    prods.pintar();
  });
  cli.addEventListener("change", () => {
    pintarOrdenes("");
    mostrar();
    prods.pintar();
    if (cli.value === OTRO) cliOtro.focus();
  });

  const elegidos = new Map((pre?.lineas || []).map((l) => [l.codigo, l]));
  const resumen = el("div", { class: "cp-barra-txt" });
  const btnCrear = el("button", { class: "btn btn-verde", onclick: (ev) => crear(ev) }, "Elegir lotes y paradas →");
  const pintarBarra = () => {
    const n = elegidos.size;
    clear(resumen);
    resumen.append(el("b", {}, n ? `${n} producto${n > 1 ? "s" : ""} elegido${n > 1 ? "s" : ""}` : "Toca los productos que salen"), el("small", {}, [...elegidos.keys()].join(" · ")));
    btnCrear.disabled = !n;
  };
  const prods = selectorProductos(cat, elegidos, { cliente: () => fijo() || cli.value, alCambiar: pintarBarra });
  pintarBarra();

  const crear = async (ev) => {
    const boton = ev.currentTarget;
    const bodega = CP().destinos.find((x) => x.codigo === dest.value);
    const cliente = fijo() || (cli.value === OTRO ? cliOtro.value.trim().toUpperCase() : cli.value);
    if (!dest.value) return toast("Elige el destino", "err");
    if (!cliente) return toast(cli.value === OTRO ? "Escribe el nombre del cliente" : "Elige el cliente", "err");
    if (!dia.value || !hora.value) return toast("Indica la fecha y la hora", "err");
    const lineas = [...elegidos.values()];
    if (!lineas.length) return toast("Elige al menos un producto", "err");
    boton.disabled = true;
    const checks = await leerChecks();
    const d = {
      tipo: "manual", pedido: en.numeroManual(checks, !error), id: null, orden: fijo() ? "" : ord.value,
      destino_codigo: bodega?.codigo || "", cliente, entrega: bodega?.nombre || cliente, ref_cliente: "",
      fecha: new Date(`${dia.value}T${hora.value}:00-05:00`).toISOString(), bodega: "", albaranes: [], estado: "Por despachar", despachado_el: "", lineas,
    };
    const c = { ...nuevoCheck(d), manual: true, base: d };
    // Es lo que FALTA de un pedido: los traslados que ya existen son otros camiones.
    if (pre) c.noEs = datos.lista.filter((x) => x.tipo === "traslado" && x.orden === pre.orden).map((x) => x.pedido);
    // Si Odoo ya lo tiene, se avisa antes de crear otro registro.
    const ya = en.sugeridas(c, datos.lista, checks).filter((x) => x.d.estado !== "Despachado" || st.diaISO(x.d.fecha) === st.hoyISO());
    if (ya.length && !(await confirmar("Puede que ya esté en Odoo", `${ya.map((x) => x.d.pedido).join(", ")} tiene el mismo destino y productos. ¿Crear de todas formas el despacho manual?`, { si: "Crear manual", no: "Volver" }))) {
      boton.disabled = false;
      return;
    }
    await guardarCheck(c, { subirYa: true });
    toast(`Despacho ${d.pedido} creado`);
    recorrer = d.pedido;
    location.replace(`#/despacho/cp/${encodeURIComponent(d.pedido)}`);
  };

  vista.append(
    el("a", { href: "#/despacho", class: "volver" }, "← Despachos programados"),
    el("div", { class: "cab" }, [el("div", {}, [el("h1", { class: "titulo" }, "Despacho sin Odoo"), el("p", { class: "sub" }, "Para cuando el traslado o el pedido todavía no existe en Odoo. Cuando llegue, se enlaza a este registro.")])]),
    el("section", { class: "card cp-sec" }, [
      el("div", { class: "campos-grid" }, [
        el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "Destino *"), dest]),
        campoCli,
        campoOtro,
        campoOrd,
        el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "Fecha de salida *"), dia]),
        el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "Hora *"), hora]),
      ]),
    ]),
    el("section", { class: "card cp-sec" }, [
      el("h2", {}, "¿Qué productos salen?"),
      el("p", { class: "nota" }, "Toca todos los que van en el camión. Después eliges los lotes y paradas de cada uno."),
      prods.nodo,
    ]),
    el("div", { class: "cp-barra" }, [resumen, btnCrear])
  );
}

// Demo: hace llegar de a uno los traslados que Odoo entrega cada hora.
async function barraDemo(recargar) {
  const m = await import("./mock.js");
  const caja = el("div", { class: "cp-demo-sync" });
  const mover = (n) => () => {
    m.syncOdooDemo(n);
    pintar();
    recargar();
  };
  const pintar = () => {
    clear(caja);
    const n = m.syncOdooDemo();
    const textos = ["todavía no llega de Odoo el traslado a Unilever.", "ya llegó PDT/INT/00097 (Unilever).", "ya llegaron PDT/INT/00097 y PDT/INT/00098 (Unilever)."];
    caja.append(el("span", {}, [el("b", {}, "Demo: "), textos[n]]));
    if (n < 2) caja.append(el("button", { class: "btn btn-sec btn-sm", onclick: mover(n + 1) }, n ? "Simular un segundo traslado" : "Simular que Odoo sincroniza"));
    if (n) caja.append(el("button", { class: "btn btn-sec btn-sm", onclick: mover(0) }, "Volver al inicio"));
  };
  pintar();
  return caja;
}

// ---------------- check packing de un pedido ----------------

// Se va a iniciar un check sobre una salida de Odoo que se parece a uno manual.
function preguntarParecidos(d, parecidos) {
  return new Promise((ok) => {
    let r = null;
    const poner = (v) => () => ((r = v), h.cerrar());
    const h = hoja(`¿${d.pedido} ya se registró a mano?`, [
      el("p", { class: "nota" }, `${d.pedido} (${d.entrega}, ${resumenSalida(d)}) se parece a:`),
      ...parecidos.map((c) => el("div", { class: "cp-sug" }, [el("div", {}, [el("b", {}, c.pedido), el("small", {}, resumenCheck(c))]), el("button", { class: "btn btn-verde btn-sm", onclick: poner(c) }, "Es el mismo: enlazar")])),
      el("div", { class: "fila-botones" }, [el("button", { class: "btn btn-sec", onclick: poner("nuevo") }, "Es otro camión: iniciar check nuevo")]),
    ], { ancho: 640, onCerrar: () => ok(r) });
  });
}

async function pantallaCheck(vista, pedido) {
  vista.append(el("div", { class: "cargando" }, "Abriendo el pedido…"));
  const [datos] = await Promise.all([despachosOdoo(), refrescar([["Title", "eq", pedido]], 1)]);
  const checks = await leerChecks();
  let c = checks[pedido];
  const ver = (k) => location.replace(`#/despacho/${checks[k]?.estado === "En proceso" ? "cp" : "ver"}/${encodeURIComponent(k)}`);
  const deOdoo = datos.lista.find((x) => x.pedido === pedido);
  clear(vista);
  if (!deOdoo && !c?.despacho) return vacio(vista, `No se encontró ${pedido} en los datos de Odoo.`);
  if (deOdoo?.tipo === "programado") return location.replace(`#/despacho/nuevo/${encodeURIComponent(pedido)}`);
  const tomada = en.mapaEnlaces(checks).get(pedido);
  if (tomada && !en.activo(c)) return ver(tomada.pedido); // ya está dentro de otro check
  if (c && c.estado !== "En proceso") return ver(pedido);
  const ctx = { lista: datos.lista, checks };
  if (!c) {
    const parecidos = en.checksParecidos(deOdoo, datos.lista, checks);
    if (parecidos.length) {
      const r = await preguntarParecidos(deOdoo, parecidos);
      if (!r) return location.replace("#/despacho");
      if (r !== "nuevo") {
        const k = await hacerEnlace(r, [deOdoo], ctx);
        return k ? ver(k) : location.replace("#/despacho");
      }
      for (const x of parecidos) {
        x.noEs = [...(x.noEs || []), pedido];
        await guardarCheck(x, { subirYa: true });
      }
    }
    c = nuevoCheck(deOdoo);
    await guardarCheck(c, { subirYa: true });
  } else en.actualizarDesdeOdoo(c, datos.lista); // Odoo puede haber cambiado algo (lotes, cantidades, albarán)
  const d = c.despacho;
  // Tras enlazar o cambiar productos se vuelve a armar la pantalla.
  const recargar = async (k = pedido) => {
    clearTimeout(tGuardar);
    if (k !== pedido) return ver(k);
    clear(vista);
    return pantallaCheck(vista, pedido);
  };

  let tGuardar = null;
  const guardar = () => {
    clearTimeout(tGuardar);
    tGuardar = setTimeout(() => guardarCheck(c), 300);
  };

  const secProductos = el("section", { class: "card cp-sec" });
  const secTransporte = el("section", { class: "card cp-sec" });
  const secInspeccion = el("section", { class: "card cp-sec" });
  const secCierre = el("section", { class: "card cp-sec" });
  const resumen = el("div", { class: "cp-resumen" });
  const cajaEnlace = el("div", {});
  const pintarEnlace = () => {
    clear(cajaEnlace);
    cajaEnlace.append(panelEnlace(c, ctx, recargar));
  };

  vista.append(
    el("a", { href: "#/despacho", class: "volver" }, "← Despachos programados"),
    el("div", { class: "cab cp-cab" }, [
      el("div", {}, [
        el("h1", { class: "titulo" }, d.cliente),
        el("p", { class: "sub" }, [
          `${textoRefs(d, c)} · ${d.entrega && st.norm(d.entrega) !== st.norm(d.cliente) ? `${d.entrega} · ` : ""}${st.fmtFecha(d.fecha)}`,
          d.estado === "Despachado" ? el("span", { class: "chip cp-chip-odoo" }, "Odoo: despachado") : null,
        ]),
      ]),
      resumen,
    ]),
    avisoSP(),
    cajaEnlace,
    secProductos,
    secTransporte,
    secInspeccion,
    secCierre
  );

  const pintarResumen = () => {
    const t = totales(c);
    const listos = d.lineas.filter((l, i) => estadoLinea(c, i, l).cls === "ok").length;
    clear(resumen);
    resumen.append(
      el("div", { class: "cp-kpi" }, [el("b", {}, `${listos}/${d.lineas.length}`), el("small", {}, "productos completos")]),
      el("div", { class: "cp-kpi" }, [el("b", {}, st.fmtKg(t.kg)), el("small", {}, "kg despachados")]),
      el("div", { class: "cp-kpi" }, [el("b", {}, String(t.totalBultos)), el("small", {}, textoBultos(t) || "cajas / tachos")])
    );
  };

  // ---- 1 · productos, lotes y paradas ----
  const pintarProductos = () => {
    clear(secProductos);
    secProductos.append(el("h2", {}, "1 · Productos, lotes y paradas"), el("p", { class: "nota" }, "Elige el lote de cada producto y confirma de qué paradas sale y cuántas cajas o tachos."));
    d.lineas.forEach((l, i) => secProductos.append(tarjetaLinea(l, i)));
    if (c.manual)
      secProductos.append(
        el("div", { class: "fila-botones izq" }, [
          el("button", { class: "btn btn-sec btn-sm", onclick: () => cambiarProductos() }, "＋ Agregar o quitar productos"),
          el("button", { class: "btn btn-sec btn-sm", onclick: anularManual }, "Anular este despacho"),
        ])
      );
    pintarEnlace();
    pintarResumen();
  };

  // Productos de un despacho manual, con los mismos botones del inicio.
  const cambiarProductos = () => {
    const elegidos = new Map(c.base.lineas.map((l) => [l.codigo, l]));
    const btn = el("button", {
      class: "btn btn-verde",
      onclick: async () => {
        if (!elegidos.size) return toast("El despacho necesita al menos un producto", "err");
        c.base = { ...c.base, lineas: [...elegidos.values()] };
        en.actualizarDesdeOdoo(c, datos.lista);
        await guardarCheck(c);
        h.cerrar();
        recargar();
      },
    }, "Guardar");
    const prods = selectorProductos(catalogoPT(datos), elegidos, {
      cliente: () => d.cliente,
      alCambiar: () => (btn.textContent = `Guardar (${elegidos.size})`),
      bloqueado: (cod) => (d.lineas.some((l, i) => l.codigo === cod && asignadas(c, i).length) ? `${cod} ya tiene lotes: quítalos primero` : ""),
    });
    const h = hoja("Productos del camión", [prods.nodo, el("div", { class: "fila-botones" }, [el("button", { class: "btn btn-sec", onclick: () => h.cerrar() }, "Cancelar"), btn])], { ancho: 760 });
  };
  const anularManual = () => {
    const motivo = el("textarea", { class: "obs", rows: "2", placeholder: "Ej.: no salió el camión" });
    const h = hoja(`Anular ${c.pedido}`, [
      el("p", { class: "nota" }, "El registro queda guardado como anulado y se puede restaurar."),
      el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "Motivo *"), motivo]),
      el("div", { class: "fila-botones" }, [
        el("button", { class: "btn btn-sec", onclick: () => h.cerrar() }, "Cancelar"),
        el("button", {
          class: "btn btn-rojo",
          onclick: async () => {
            if (!motivo.value.trim()) return toast("Escribe el motivo", "err");
            clearTimeout(tGuardar);
            await anularCheck(c, motivo.value.trim());
            h.cerrar();
            toast(`${c.pedido} anulado`);
            location.hash = "#/despacho";
          },
        }, "Anular"),
      ]),
    ], { ancho: 480 });
  };

  const tarjetaLinea = (l, i) => {
    const emp = empaqueDe(l);
    const est = estadoLinea(c, i, l);
    const as = asignadas(c, i);
    const u = uomCorta(l.uom);
    const enlazado = !!(c.enlaces || []).length && c.manual;
    return el("article", { class: `cp-linea cp-${est.cls}` }, [
      el("div", { class: "cp-linea-cab" }, [
        el("div", {}, [el("span", { class: "cp-cod" }, l.codigo), el("strong", {}, l.producto)]),
        el("div", { class: "cp-pedido" }, [
          el("small", {}, sinPrevisto(l) ? "Cargado" : d.tipo === "traslado" || enlazado ? "Odoo" : c.manual ? "Previsto" : "Pedido"),
          el("b", {}, `${num(l.cantidad ?? sumaCant(c, i), 3)} ${u}`),
          enlazado && l.cantidad_manual && l.cantidad_manual !== l.cantidad ? el("small", {}, `Previsto: ${num(l.cantidad_manual, 3)}`) : null,
        ]),
      ]),
      el("div", { class: "cp-linea-sub" }, [
        el("button", { class: `cp-emp ${emp.origen === "falta" ? "falta" : ""}`, title: "Configurar el empaque de este producto", onclick: () => editarEmpaque(l, pintarProductos) }, [
          emp.origen === "falta" ? "⚠ " : "📦 ",
          textoEmpaque(l, emp),
          emp.origen === "nombre" ? el("small", {}, " (del nombre)") : null,
          emp.conservacion ? el("small", {}, ` · ${emp.conservacion}`) : null,
          " ✎",
        ]),
        (l.lotes_odoo || []).length ? el("span", { class: "cp-odoo-lotes" }, `Odoo reservó: ${l.lotes_odoo.map((x) => `${x.lote} (${num(x.cantidad, 3)})`).join(", ")}`) : null,
        el("span", { class: `cp-est ${est.cls}` }, est.txt),
      ]),
      as.length
        ? el("table", { class: "doc-tabla cp-asig" }, [
            el("tr", {}, ["Lote", "Parada", `Cant. desp (${u})`, "Cajas / tachos", ""].map((x) => el("th", {}, x))),
            ...as.map((a, j) =>
              el("tr", {}, [
                el("td", {}, [el("b", {}, a.lote), a.producto && st.norm(a.producto) !== st.norm(l.producto) ? el("small", { class: "cp-prod-cal" }, a.producto) : null]),
                el("td", {}, [a.parada, a.origen ? el("small", { class: `cp-origen ${a.origen === SIN_DICTAMEN ? "sin" : ""}` }, a.origen) : null]),
                el("td", { class: "num" }, num(a.cantidad, 3)),
                el("td", { class: "num" }, `${a.bultos ?? ""} ${a.bultos ? pal(a.unidad, a.bultos) : ""}`),
                el("td", {}, [
                  el("button", { class: "icon-btn", title: "Cambiar cantidad", onclick: () => editarAsignacion(l, i, j) }, "✎"),
                  el("button", { class: "icon-btn", title: "Quitar", onclick: () => quitar(i, j) }, "🗑"),
                ]),
              ])
            ),
            as.length > 1 ? el("tr", { class: "cp-tot" }, [el("td", { colspan: "2" }, "Total"), el("td", { class: "num" }, num(sumaCant(c, i), 3)), el("td", { class: "num" }, String(sumaBultos(c, i))), el("td", {})]) : null,
          ])
        : null,
      el("div", { class: "cp-linea-acc" }, [el("button", { class: `btn ${as.length ? "btn-sec" : "btn-azul"} btn-sm`, onclick: () => elegirLote(l, i) }, as.length ? "+ Otro lote" : "Elegir lote")]),
    ]);
  };

  const quitar = async (i, j) => {
    const a = c.lineas[i][j];
    if (!(await confirmar("Quitar del despacho", `¿Quitar el lote ${a.lote}, parada ${a.parada}?`, { si: "Quitar", peligro: true }))) return;
    c.lineas[i].splice(j, 1);
    guardar();
    pintarProductos();
  };

  const editarAsignacion = (l, i, j) => {
    const a = c.lineas[i][j];
    const emp = empaqueDe(l);
    const fb = campoNum(`${a.unidad || "Cajas"}`, { valor: a.bultos ?? "", paso: "1" });
    const fc = campoNum(`Cantidad (${uomCorta(l.uom)})`, { valor: a.cantidad ?? "" });
    fb.input.addEventListener("input", () => emp.contenido && fb.val() !== null && (fc.input.value = String(Math.round(fb.val() * emp.contenido * 1000) / 1000)));
    const h = hoja(`Lote ${a.lote} · parada ${a.parada}`, [
      el("div", { class: "campos-grid" }, [fb.wrap, fc.wrap]),
      el("div", { class: "fila-botones" }, [
        el("button", { class: "btn btn-sec", onclick: () => h.cerrar() }, "Cancelar"),
        el("button", {
          class: "btn btn-verde",
          onclick: () => {
            if (!fc.val()) return toast("Indica la cantidad", "err");
            Object.assign(a, { bultos: fb.val(), cantidad: fc.val() });
            guardar();
            h.cerrar();
            pintarProductos();
          },
        }, "Guardar"),
      ]),
    ], { ancho: 460 });
  };

  // Elegir lote → se despliegan sus paradas → confirmar paradas y cantidades.
  // La hoja queda abierta y se recorren todos los productos del despacho.
  const elegirLote = async (l, i) => {
    const cuerpo = el("div", { class: "cp-elegir" }, el("div", { class: "cargando" }, "Buscando lotes liberados…"));
    const pasos = el("div", { class: "cp-pasos" });
    const pie = el("div", { class: "fila-botones cp-pie" });
    const h = hoja("Lotes y paradas", [pasos, cuerpo, pie], { ancho: 720 });
    const varios = d.lineas.length > 1;
    const arriba = () => h.panel.parentElement.scrollTo({ top: 0 });
    let turno = 0; // si se cambia de producto mientras carga, lo viejo se descarta
    const irA = (j) => {
      l = d.lineas[j];
      i = j;
      pasoLotes();
      arriba();
    };
    const pintarPasos = () => {
      clear(pasos);
      clear(pie);
      pie.classList.remove("hidden");
      if (varios)
        pasos.append(
          el("div", { class: "cp-pasos-fila" }, d.lineas.map((x, j) => {
            const e = estadoLinea(c, j, x).cls;
            return el("button", { class: `cp-paso ${j === i ? "act" : ""} ${e}`, title: x.producto, onclick: () => irA(j) }, `${e === "ok" ? "✓ " : ""}${x.codigo}`);
          }))
        );
      const est = estadoLinea(c, i, l);
      const u = uomCorta(l.uom);
      pasos.append(
        el("div", { class: "cp-paso-prod" }, [
          el("div", {}, [varios ? el("small", {}, `Producto ${i + 1} de ${d.lineas.length}`) : null, el("strong", {}, `${l.codigo} · ${l.producto}`)]),
          el("span", { class: `cp-est ${est.cls}` }, !sinPrevisto(l) ? est.txt : sumaCant(c, i) ? `${num(sumaCant(c, i), 3)} ${u}` : est.txt),
        ]),
        ...asignadas(c, i).map((a, j) =>
          el("div", { class: "cp-elegida" }, [
            el("span", {}, [el("b", {}, a.lote), ` · parada ${a.parada} · ${[...new Set([`${num(a.bultos, 3)} ${pal(a.unidad, a.bultos)}`, `${num(a.cantidad, 3)} ${u}`])].join(" · ")}`]),
            el("button", { class: "icon-btn", title: "Quitar", onclick: () => {
              c.lineas[i].splice(j, 1);
              guardar();
              pintarProductos();
              pasoLotes();
            } }, "🗑"),
          ])
        )
      );
      // Siguiente: el próximo producto sin lotes (dando la vuelta); si no queda, Listo.
      const orden = d.lineas.map((_, k) => (i + 1 + k) % d.lineas.length).filter((j) => j !== i);
      const sig = orden.find((j) => estadoLinea(c, j, d.lineas[j]).cls === "pend");
      const tiene = !!asignadas(c, i).length;
      if (sig !== undefined) pie.append(el("button", { class: "btn btn-sec", onclick: () => h.cerrar() }, "Seguir después"), el("button", { class: `btn ${tiene ? "btn-verde" : "btn-sec"}`, onclick: () => irA(sig) }, `${tiene ? "Siguiente" : "Saltar"}: ${d.lineas[sig].codigo} →`));
      else pie.append(el("button", { class: `btn ${tiene ? "btn-verde" : "btn-sec"}`, onclick: () => h.cerrar() }, tiene ? "Listo" : "Cerrar"));
    };
    const todos = await leerChecks();
    const pasoLotes = async (buscar = "") => {
      const mio = ++turno;
      pintarPasos();
      clear(cuerpo);
      const q = el("input", { type: "search", class: "obs", placeholder: "Buscar otro lote por su código (ej. L1272609)", value: buscar });
      const form = el("form", { class: "cp-buscar", onsubmit: (e) => (e.preventDefault(), pasoLotes(q.value)) }, [q, el("button", { class: "btn btn-sec", type: "submit" }, "Buscar")]);
      cuerpo.append(form, el("div", { class: "cargando" }, "Buscando…"));
      const { lotes, sinCalidad } = await lotesCandidatos(l, buscar);
      if (mio !== turno) return;
      cuerpo.lastChild.remove();
      if (buscar) cuerpo.append(el("button", { class: "volver cp-link", onclick: () => pasoLotes() }, "← Lotes sugeridos"));
      if (!lotes.length && !sinCalidad.length) cuerpo.append(el("div", { class: "vacio" }, buscar ? `No hay un lote ${buscar.toUpperCase()} en Calidad - Planta ni en el Excel de liberaciones.` : "No hay lotes de este producto registrados en Calidad - Planta. Busca el lote por su código."));
      const ya = new Set(asignadas(c, i).map((a) => a.lote));
      for (const x of lotes)
        cuerpo.append(
          el("button", { class: `cp-lote ${x.odoo !== null ? "sug" : ""}`, onclick: () => pasoParadas(x) }, [
            el("div", {}, [el("strong", {}, x.titulo), el("small", {}, [x.producto || "", x.fechaProd ? ` · producido el ${st.fmtDia(x.fechaProd)}` : ""])]),
            el("div", { class: "cp-lote-tags" }, [
              x.excel ? el("span", { class: "chip cp-chip-excel", title: "Liberado en el Excel M.ASC.02R05, antes de la app" }, ORIGEN_EXCEL) : null,
              x.odoo !== null ? el("span", { class: "chip cp-chip-odoo" }, `Odoo: ${num(x.odoo, 3)} ${uomCorta(l.uom)}`) : null,
              ya.has(x.titulo) ? el("span", { class: "chip" }, "ya en este despacho") : null,
              el("span", { class: "cp-flecha" }, "›"),
            ]),
          ])
        );
      for (const x of sinCalidad)
        cuerpo.append(
          el("div", { class: "cp-lote bloq" }, [
            el("div", {}, [el("strong", {}, x.titulo), el("small", {}, "Odoo lo reservó, pero no tiene liberación registrada ni en Calidad - Planta ni en el Excel")]),
            el("span", { class: "chip cp-chip-odoo" }, `Odoo: ${num(x.odoo, 3)} ${uomCorta(l.uom)}`),
          ])
        );
    };

    const pasoParadas = async (x) => {
      const mio = ++turno;
      pie.classList.add("hidden");
      clear(cuerpo);
      cuerpo.append(el("div", { class: "cargando" }, `Leyendo las paradas del lote ${x.titulo}…`));
      const paradas = x.excel ? paradasExcel(x) : await paradasDeLote(x.lote);
      if (mio !== turno) return;
      clear(cuerpo);
      const emp = empaqueDe(l);
      const u = uomCorta(l.uom);
      const falta = () => l.cantidad - sumaCant(c, i) - filas.reduce((s, f) => s + (f.chk.checked ? f.fc.val() || 0 : 0), 0);
      const info = el("div", { class: "cp-falta" });
      const pintarFalta = () => {
        const f = Math.round(falta() * 1000) / 1000;
        if (sinPrevisto(l)) {
          info.className = "cp-falta ok";
          info.textContent = `Total de este producto en el camión: ${num(-f || 0, 3)} ${u}`;
          return;
        }
        info.className = `cp-falta ${f === 0 ? "ok" : f < 0 ? "excede" : ""}`;
        info.textContent = f === 0 ? "✓ Con esto se completa el producto" : f > 0 ? `Faltan ${num(f, 3)} ${u} para completar el producto` : `Se pasa ${num(-f, 3)} ${u} de lo previsto`;
      };
      const yaEnEste = new Set(asignadas(c, i).filter((a) => a.lote === x.titulo).map((a) => a.parada));
      const filas = paradas.map((p) => {
        const bloqueada = !p.apta || yaEnEste.has(p.etiqueta);
        const chk = el("input", { type: "checkbox", ...(bloqueada ? { disabled: "" } : {}) });
        const fb = campoNum(emp.unidad, { paso: "1" });
        const fc = campoNum(`Cant. (${u})`);
        fb.input.addEventListener("input", () => {
          if (emp.contenido && fb.val() !== null) fc.input.value = String(Math.round(fb.val() * emp.contenido * 1000) / 1000).replace(".", ",");
          if (fb.val()) chk.checked = true;
          pintarFalta();
        });
        fc.input.addEventListener("input", () => {
          if (fc.val()) chk.checked = true;
          pintarFalta();
        });
        const inputs = el("div", { class: "cp-par-inputs" }, [fb.wrap, fc.wrap]);
        const sync = () => {
          inputs.classList.toggle("hidden", !chk.checked);
          if (chk.checked && !fc.val()) {
            // Sugerencia: lo que falta del pedido (en bultos enteros si se conoce el empaque).
            const f = Math.max(0, falta());
            if (f > 0 && emp.contenido) {
              const b = Math.ceil(f / emp.contenido - 1e-9);
              fb.input.value = String(b);
              fc.input.value = String(Math.round(Math.min(f, b * emp.contenido) * 1000) / 1000).replace(".", ",");
            } else if (f > 0) fc.input.value = String(f).replace(".", ",");
            setTimeout(() => fb.input.focus(), 30);
          }
          pintarFalta();
        };
        chk.addEventListener("change", sync);
        inputs.classList.add("hidden");
        const otros = despachadoEnOtros(todos, c.pedido, x.titulo, p.etiqueta);
        const estado = yaEnEste.has(p.etiqueta)
          ? el("span", { class: "chip" }, "ya agregada")
          : p.sinDictamen
            ? el("span", { class: "cp-lib pend", title: "En el Excel la columna LIBERACIÓN está vacía" }, "Sin dictamen escrito")
          : p.apta
            ? el("span", { class: "cp-lib ok" }, "Liberado")
            : el("span", { class: `cp-lib ${p.liberacion ? "mal" : "pend"}` }, p.liberacion || "Pendiente de liberación");
        const nodo = el("div", { class: `cp-parada ${bloqueada ? "bloq" : ""}` }, [
          el("label", { class: "cp-par-cab" }, [
            chk,
            el("div", { class: "cp-par-txt" }, [
              el("strong", {}, `Parada ${p.etiqueta}`),
              el("small", {}, [p.brix != null ? `°Bx ${num(p.brix, 2)}` : "", p.hora ? ` · ${st.fmtFecha(p.hora)}` : "", p.dia ? ` · ${st.fmtDia(p.dia)}` : "", p.incidente ? ` · ${p.incidente}` : "", p.responsable ? ` · ${p.responsable}` : "", p.correcciones ? ` · ${p.correcciones} corrección(es)` : ""]),
              otros.length ? el("small", { class: "cp-otros" }, `Ya despachado: ${otros.join(" · ")}`) : null,
            ]),
            estado,
          ]),
          inputs,
        ]);
        return { p, chk, fb, fc, nodo };
      });
      cuerpo.append(
        ...[
        el("button", { class: "volver cp-link", onclick: () => pasoLotes() }, "← Otros lotes"),
        el("div", { class: "cp-lote-sel" }, [el("strong", {}, `Lote ${x.titulo}`), el("small", {}, [x.producto || "", x.fechaProd ? ` · producido el ${st.fmtDia(x.fechaProd)}` : ""])]),
        !emp.contenido ? el("div", { class: "aviso" }, "Este producto no tiene configurado el empaque: escribe las cajas/tachos y la cantidad de cada parada.") : null,
        x.excel ? el("div", { class: "aviso cp-aviso-excel" }, "Lote liberado en el Excel M.ASC.02R05 (antes de la app). Las paradas sin dictamen escrito se pueden despachar y quedan marcadas así en el registro.") : null,
        paradas.length ? el("p", { class: "nota" }, "Marca las paradas que salen en este despacho. Solo se pueden despachar las paradas liberadas por Calidad.") : el("div", { class: "vacio" }, "Este lote no tiene paradas registradas en Calidad - Planta."),
        ...filas.map((f) => f.nodo),
        info,
        el("div", { class: "fila-botones" }, [
          el("button", { class: "btn btn-sec", onclick: () => pasoLotes() }, "Cancelar"),
          el("button", {
            class: "btn btn-verde",
            onclick: () => {
              const sel = filas.filter((f) => f.chk.checked);
              if (!sel.length) return toast("Marca al menos una parada", "err");
              const sinCant = sel.filter((f) => !f.fc.val());
              if (sinCant.length) return toast(`Falta la cantidad de la parada ${sinCant.map((f) => f.p.etiqueta).join(", ")}`, "err");
              const sinBultos = sel.filter((f) => !f.fb.val());
              if (sinBultos.length) return toast(`Faltan las ${emp.unidad.toLowerCase()} de la parada ${sinBultos.map((f) => f.p.etiqueta).join(", ")}`, "err");
              c.lineas[i] = [
                ...asignadas(c, i),
                ...sel.map((f) => ({ lote: x.titulo, loteId: x.lote?.ID ?? null, producto: x.producto, fechaProd: x.excel ? f.p.dia : x.fechaProd, parada: f.p.etiqueta, cantidad: f.fc.val(), bultos: f.fb.val(), unidad: emp.unidad, ...(x.excel ? { origen: f.p.sinDictamen ? SIN_DICTAMEN : ORIGEN_EXCEL } : {}) })),
              ];
              guardar();
              pintarProductos();
              if (!varios && l.cantidad && estadoLinea(c, i, l).cls === "ok") h.cerrar();
              else {
                pasoLotes();
                arriba();
              }
              toast(`Lote ${x.titulo}: ${sel.length} parada${sel.length > 1 ? "s" : ""} agregada${sel.length > 1 ? "s" : ""}`);
            },
          }, "Agregar al despacho"),
        ]),
        ].filter(Boolean)
      );
      pintarFalta();
    };
    pasoLotes();
  };

  // ---- 2 · datos del transporte ----
  const historial = Object.values(checks).filter((x) => x.estado === "Cerrado" && x.pedido !== pedido);
  const sugerencias = (k) => [...new Set(historial.map((x) => x.transporte?.[k]).filter(Boolean))];
  const pintarTransporte = () => {
    const t = c.transporte;
    clear(secTransporte);
    const texto = (k, label, { lista, mayus, ph } = {}) => {
      const id = `cp-dl-${k}`;
      const inp = el("input", { type: "text", value: t[k] || "", placeholder: ph || "", ...(lista ? { list: id } : {}), autocomplete: "off" });
      inp.addEventListener("input", () => {
        t[k] = mayus ? inp.value.toUpperCase() : inp.value;
        if (mayus) inp.value = t[k];
        guardar();
      });
      // Placa conocida → conductor y transporte de la última vez (si están vacíos).
      if (k === "placa")
        inp.addEventListener("change", () => {
          const prev = historial.filter((x) => x.transporte?.placa === t.placa).sort((a, b) => String(b.cerrado).localeCompare(String(a.cerrado)))[0];
          if (prev && (!t.conductor || !t.proveedor)) {
            t.conductor = t.conductor || prev.transporte.conductor;
            t.proveedor = t.proveedor || prev.transporte.proveedor;
            guardar();
            pintarTransporte();
          }
        });
      return el("label", { class: "campo" }, [el("span", { class: "campo-label" }, `* ${label}`), inp, lista ? el("datalist", { id }, sugerencias(k).map((v) => el("option", { value: v }))) : null]);
    };
    const hora = (k, label) => {
      const inp = el("input", { type: "time", value: t[k] || "" });
      inp.addEventListener("input", () => ((t[k] = inp.value), guardar()));
      return el("label", { class: "campo" }, [
        el("span", { class: "campo-label" }, `* ${label}`),
        el("div", { class: "cp-hora" }, [inp, el("button", { class: "btn btn-sec btn-sm", type: "button", onclick: () => ((t[k] = horaAhora()), (inp.value = t[k]), guardar()) }, "Ahora")]),
      ]);
    };
    const tc = campoTemp("Temp. de carga (°C)", t.tempCarga, (v) => {
      t.tempCarga = v;
      guardar();
      pintarCheckTemp();
    });
    const checkTemp = el("div", { class: "cp-check-temp" });
    const pintarCheckTemp = () => {
      const ok = enRango(t.tempCarga, t.tempReq);
      checkTemp.className = `cp-check-temp ${ok === null ? "" : ok ? "ok" : "mal"}`;
      checkTemp.textContent = ok === null ? "Check: falta la temperatura" : ok ? "✓ Check: dentro del rango" : "✗ Check: fuera del rango requerido";
    };
    const reqs = Object.keys(CP().temperaturas).map((k) =>
      el("button", { type: "button", class: `opt ${t.tempReq === k ? "on ok" : ""}`, onclick: () => ((t.tempReq = k), guardar(), pintarTransporte(), pintarInspeccion()) }, `${k} · ${textoRango(k)}`)
    );
    secTransporte.append(
      el("h2", {}, "2 · Datos del transporte"),
      el("div", { class: "campos-grid cp-grid3" }, [
        hora("llegada", "Hora de llegada a planta"),
        texto("placa", "Placa del camión", { lista: true, mayus: true, ph: "PCH-6490" }),
        texto("conductor", "Conductor asignado responsable", { lista: true }),
        texto("proveedor", "Proveedor de transporte", { lista: true }),
        texto("destino", "Destino cliente"),
      ]),
      el("div", { class: "cp-temp" }, [
        el("div", {}, [el("span", { class: "campo-label" }, "Temperatura requerida"), el("div", { class: "opts" }, reqs)]),
        tc,
        checkTemp,
      ])
    );
    pintarCheckTemp();
  };

  // ---- 3 · inspección del transporte ----
  const pintarInspeccion = () => {
    clear(secInspeccion);
    const insp = c.inspeccion;
    const req = c.transporte.tempReq;
    const filas = CP().inspeccion.map((it) => {
      const v = (insp[it.k] = insp[it.k] || {});
      const corr = el("input", { type: "text", class: "obs cp-corr", placeholder: "Corrección (obligatoria si no es conforme)", value: v.correccion || "" });
      corr.addEventListener("input", () => ((v.correccion = corr.value), guardar()));
      const mostrarCorr = () => corr.classList.toggle("hidden", !(v.v === "No conforme" || (it.tipo === "temp" && v.valor != null && enRango(v.valor, req) === false)));
      let ctrl;
      if (it.tipo === "ok") {
        ctrl = el("div", { class: "opts" }, ["Conforme", "No conforme", "N/A"].map((o) =>
          el("button", {
            type: "button",
            class: `opt ${v.v === o ? `on ${o === "No conforme" ? "mal" : "ok"}` : ""}`,
            onclick: () => {
              v.v = o;
              guardar();
              pintarInspeccion();
            },
          }, o)
        ));
      } else if (it.tipo === "temp") {
        const estadoT = el("span", { class: `cp-t-est ${v.v === "Conforme" ? "ok" : "mal"}` }, v.v ? (v.v === "Conforme" ? "✓ en rango" : "✗ fuera de rango") : "");
        ctrl = el("div", { class: "cp-insp-temp" }, [
          campoTemp("", v.valor ?? null, (x) => {
            v.valor = x;
            v.v = x === null ? "" : enRango(x, req) ? "Conforme" : "No conforme";
            guardar();
            estadoT.textContent = v.v ? (v.v === "Conforme" ? "✓ en rango" : "✗ fuera de rango") : "";
            estadoT.className = `cp-t-est ${v.v === "Conforme" ? "ok" : "mal"}`;
            mostrarCorr();
          }),
          estadoT,
        ]);
      } else {
        const inp = el("input", { type: "text", class: "obs cp-docnum", placeholder: "N.°", value: v.valor || "" });
        inp.addEventListener("input", () => {
          v.valor = inp.value.trim();
          v.v = v.valor ? "Conforme" : v.v === "N/A" ? "N/A" : "";
          guardar();
        });
        ctrl = el("div", { class: "cp-doc-wrap" }, [
          inp,
          el("button", { type: "button", class: `opt ${v.v === "N/A" ? "on ok" : ""}`, onclick: () => ((v.v = v.v === "N/A" ? "" : "N/A"), v.v === "N/A" && ((v.valor = ""), (inp.value = "")), guardar(), pintarInspeccion()) }, "N/A"),
        ]);
      }
      mostrarCorr();
      return el("div", { class: "preg cp-preg" }, [el("span", {}, it.t), el("div", { class: "cp-preg-der" }, [ctrl, corr])]);
    });
    secInspeccion.append(
      el("div", { class: "cp-sec-cab" }, [
        el("h2", {}, "3 · Inspección del transporte"),
        el("button", {
          class: "btn btn-sec btn-sm",
          onclick: () => {
            for (const it of CP().inspeccion) if (it.tipo === "ok" && !insp[it.k]?.v) insp[it.k] = { ...insp[it.k], v: "Conforme" };
            guardar();
            pintarInspeccion();
          },
        }, "✓ Marcar lo pendiente como conforme"),
      ]),
      el("div", { class: "bloque-insp bloque-transporte" }, filas)
    );
  };

  // ---- 4 · cierre ----
  const pintarCierre = () => {
    clear(secCierre);
    const obs = el("textarea", { class: "obs", rows: "3", placeholder: "Novedades del despacho, diferencias con lo pedido…" }, c.observaciones || "");
    obs.addEventListener("input", () => ((c.observaciones = obs.value), guardar()));
    const fPal = campoNum("Total pallets despachados", { valor: c.pallets ?? "", paso: "1" });
    fPal.input.addEventListener("input", () => ((c.pallets = fPal.val()), guardar()));
    secCierre.append(
      el("h2", {}, "4 · Observaciones y cierre"),
      el("div", { class: "campos-grid" }, [el("label", { class: "campo cp-obs" }, [el("span", { class: "campo-label" }, "Observaciones"), obs]), fPal.wrap]),
      el("div", { class: "fila-botones" }, [
        el("button", { class: "btn btn-sec", onclick: async () => (await guardarCheck(c, { subirYa: true }), toast("Avance guardado")) }, "Guardar avance"),
        el("button", { class: "btn btn-verde btn-xl", onclick: () => cerrar() }, "Firmas y cierre →"),
      ])
    );
  };

  // Validación del registro antes de las firmas.
  const faltantes = () => {
    const f = [];
    const difs = [];
    d.lineas.forEach((l, i) => {
      const e = estadoLinea(c, i, l);
      if (l.sinOdoo && !sumaCant(c, i)) return; // ni se cargó ni está en Odoo: no salió
      if (e.cls === "pend") f.push(`${l.codigo}: falta elegir lote y paradas`);
      else if (e.cls !== "ok") difs.push(`${l.codigo}: ${e.txt.toLowerCase()}`);
    });
    const t = c.transporte;
    const nombres = { llegada: "hora de llegada", placa: "placa", conductor: "conductor", proveedor: "proveedor de transporte", destino: "destino" };
    const vacios = Object.entries(nombres).filter(([k]) => !String(t[k] || "").trim()).map(([, n]) => n);
    if (vacios.length) f.push(`Transporte: ${vacios.join(", ")}`);
    if (t.tempCarga === null || t.tempCarga === undefined) f.push("Transporte: temperatura de carga");
    const insp = CP().inspeccion.filter((it) => !c.inspeccion[it.k]?.v);
    if (insp.length) f.push(`Inspección sin responder: ${insp.map((it) => it.t.toLowerCase()).join(", ")}`);
    const sinCorr = CP().inspeccion.filter((it) => c.inspeccion[it.k]?.v === "No conforme" && !String(c.inspeccion[it.k].correccion || "").trim());
    if (sinCorr.length) f.push(`Falta la corrección de: ${sinCorr.map((it) => it.t.toLowerCase()).join(", ")}`);
    if (difs.length && !String(c.observaciones || "").trim()) f.push(`Hay diferencias con lo pedido (${difs.join("; ")}): explica el motivo en Observaciones`);
    return { f, difs };
  };

  const cerrar = async () => {
    await guardarCheck(c);
    const { f, difs } = faltantes();
    if (f.length) {
      const hf = hoja("Falta completar el registro", [el("ul", { class: "cp-faltas" }, f.map((x) => el("li", {}, x))), el("div", { class: "fila-botones" }, [el("button", { class: "btn btn-verde", onclick: () => hf.cerrar() }, "Entendido")])], { ancho: 520 });
      return;
    }
    if (difs.length && !(await confirmar("Despacho con diferencias", `${difs.join("\n")}\n\n¿Cerrar el check packing igual? Queda la observación: «${c.observaciones}».`, { si: "Sí, continuar" }))) return;
    // Firmas: analista de Calidad, responsable de Bodega y conductor.
    const fCal = panelFirma("Firma analista de Calidad");
    const fBod = panelFirma("Firma responsable de Bodega");
    const fCon = panelFirma("Firma responsable conductor");
    const nCal = el("select", { class: "obs" }, [el("option", { value: "" }, "— Analista de Calidad —"), ...CONFIG.responsablesPlanta.map((n) => el("option", { value: n }, n))]);
    const nBod = el("input", { type: "text", class: "obs", placeholder: "Nombre del responsable de Bodega", list: "cp-dl-bod", value: (await st.kvGet("despacho:bodeguero", "")) || "" });
    const salida = el("input", { type: "time", value: c.transporte.salida || horaAhora() });
    const t = totales(c);
    const h = hoja("Firmas y cierre del check packing", [
      el("div", { class: "cp-cierre-res" }, [
        el("div", {}, [el("small", {}, "Total kilos despachados"), el("b", {}, `${st.fmtKg(t.kg)} kg`)]),
        el("div", {}, [el("small", {}, "Total cajas / tachos"), el("b", {}, `${t.totalBultos}`), el("small", {}, textoBultos(t))]),
        el("div", {}, [el("small", {}, "Pallets"), el("b", {}, c.pallets != null ? String(c.pallets) : "—")]),
      ]),
      el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "* Hora de salida de planta"), salida]),
      el("div", { class: "cp-firmas-form" }, [
        el("div", {}, [el("span", { class: "campo-label" }, "Analista de Calidad"), nCal, fCal.nodo]),
        el("div", {}, [el("span", { class: "campo-label" }, "* Responsable de Bodega"), nBod, el("datalist", { id: "cp-dl-bod" }, CONFIG.bodegueros.map((b) => el("option", { value: b }))), fBod.nodo]),
        el("div", {}, [el("span", { class: "campo-label" }, `* Conductor: ${c.transporte.conductor}`), fCon.nodo]),
      ]),
      el("div", { class: "fila-botones" }, [
        el("button", { class: "btn btn-sec", onclick: () => h.cerrar() }, "Volver"),
        el("button", {
          class: "btn btn-verde",
          onclick: async (e) => {
            if (!salida.value) return toast("Falta la hora de salida", "err");
            if (!nBod.value.trim() || fBod.vacio()) return toast("Falta el nombre y la firma del responsable de Bodega", "err");
            if (fCon.vacio()) return toast("Falta la firma del conductor", "err");
            if (fCal.vacio() !== !nCal.value) return toast("Analista de Calidad: elige el nombre y firma (o deja ambos vacíos si no está presente)", "err");
            e.target.disabled = true;
            c.transporte.salida = salida.value;
            c.firmas = {
              calidad: nCal.value ? { nombre: nCal.value, blob: await fCal.blob() } : null,
              bodega: { nombre: nBod.value.trim(), blob: await fBod.blob() },
              conductor: { nombre: c.transporte.conductor, blob: await fCon.blob() },
            };
            await st.kvSet("despacho:bodeguero", nBod.value.trim());
            c.estado = "Cerrado";
            c.cerrado = new Date().toISOString();
            c.cerradoPor = st.getUsuario()?.correo || "";
            await subirCierre(c);
            h.cerrar();
            toast("Check packing cerrado");
            location.hash = `#/despacho/ver/${encodeURIComponent(c.pedido)}`;
          },
        }, "Cerrar check packing"),
      ]),
    ], { ancho: 760 });
  };

  pintarProductos();
  pintarTransporte();
  pintarInspeccion();
  pintarCierre();
  if (recorrer === pedido) elegirLote(d.lineas[0], 0);
  recorrer = "";
}

// Temperatura con signo (en congelado es negativa): texto + botón ±.
function campoTemp(label, valor, onChange) {
  const inp = el("input", { type: "text", inputmode: "decimal", autocomplete: "off", value: valor === null || valor === undefined ? "" : String(valor).replace(".", ","), placeholder: "°C" });
  const leer = () => {
    const s = inp.value.replace(/\s/g, "").replace(",", ".");
    return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
  };
  inp.addEventListener("input", () => {
    let v = inp.value.replace(/[^\d.,-]/g, "");
    v = (v.startsWith("-") ? "-" : "") + v.replace(/-/g, "");
    if (v !== inp.value) inp.value = v;
    onChange(leer());
  });
  const signo = el("button", {
    type: "button",
    class: "btn btn-sec btn-sm cp-signo",
    title: "Cambiar el signo",
    onclick: () => {
      inp.value = inp.value.startsWith("-") ? inp.value.slice(1) : `-${inp.value}`;
      onChange(leer());
    },
  }, "±");
  return el("label", { class: "campo cp-campo-temp" }, [label ? el("span", { class: "campo-label" }, label) : null, el("div", { class: "cp-hora" }, [signo, inp, el("span", { class: "sufijo-txt" }, "°C")])]);
}

// ---------------- empaque de un producto ----------------

function editarEmpaque(l, alGuardar) {
  const e = empaqueDe(l);
  const cfg = CP().empaques[l.codigo] || {};
  const unidad = el("select", { class: "obs" }, CP().unidades.map((u) => el("option", { value: u, ...(u === (cfg.unidad || e.unidad) ? { selected: "" } : {}) }, u)));
  const cont = campoNum(`Contenido de cada bulto (${uomCorta(l.uom)})`, { valor: cfg.contenido ?? e.contenido ?? "" });
  const cons = el("select", { class: "obs" }, ["", "Refrigerado", "Congelado", "Ambiente"].map((x) => el("option", { value: x, ...(x === (cfg.conservacion || "") ? { selected: "" } : {}) }, x || "— Conservación —")));
  const h = hoja(`Empaque · ${l.codigo}`, [
    el("p", { class: "nota" }, `${l.producto}. Se vende en ${l.uom || "—"}. Esta configuración vale para todos los despachos de este producto.`),
    el("div", { class: "campos-grid" }, [el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "Se despacha en"), unidad]), cont.wrap, el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "Conservación"), cons])]),
    e.origen === "nombre" && !cfg.contenido ? el("p", { class: "nota" }, `Ahora se deduce del nombre: ${textoEmpaque(l, e)}.`) : null,
    el("div", { class: "fila-botones" }, [
      el("button", { class: "btn btn-sec", onclick: () => h.cerrar() }, "Cancelar"),
      el("button", {
        class: "btn btn-verde",
        onclick: async (ev) => {
          if (!cont.val()) return toast("Indica cuánto lleva cada bulto", "err");
          ev.target.disabled = true;
          try {
            await st.guardarEmpaquesDespacho({ [l.codigo]: { unidad: unidad.value, contenido: cont.val(), conservacion: cons.value, ...(cfg.porCaja ? { porCaja: cfg.porCaja } : {}) } });
            toast("Empaque guardado");
            h.cerrar();
            alGuardar?.();
          } catch (err) {
            ev.target.disabled = false;
            toast("No se pudo guardar: " + err.message, "err");
          }
        },
      }, "Guardar"),
    ]),
  ], { ancho: 560 });
}

async function pantallaEmpaques(vista) {
  const cont = el("div", { class: "card" }, el("div", { class: "cargando" }, "Cargando productos…"));
  const buscar = el("input", { type: "search", class: "obs buscar", placeholder: "Buscar código o producto…" });
  const soloDesp = el("input", { type: "checkbox", checked: "" });
  vista.append(
    el("a", { href: "#/despacho", class: "volver" }, "← Despachos programados"),
    el("div", { class: "cab" }, [
      el("div", {}, [el("h1", { class: "titulo" }, "Empaques por producto"), el("p", { class: "sub" }, "En qué se despacha cada producto (cajas, tachos…) y cuánto lleva cada uno. Odoo no tiene este dato.")]),
    ]),
    el("div", { class: "cp-filtros" }, [buscar, el("label", { class: "cp-solo" }, [soloDesp, " Solo productos de los despachos"])]),
    cont
  );
  const { lista, productos } = await despachosOdoo();
  const mapa = new Map();
  for (const d of lista) for (const l of d.lineas) if (!mapa.has(l.codigo)) mapa.set(l.codigo, { ...l, enDespachos: true });
  for (const p of productos) if (!mapa.has(p.codigo)) mapa.set(p.codigo, { codigo: p.codigo, producto: p.producto, uom: p.uom_producto, peso_kg: p.peso_kg, enDespachos: false });
  for (const [cod, e] of Object.entries(CP().empaques)) if (!mapa.has(cod)) mapa.set(cod, { codigo: cod, producto: e.producto || "", uom: e.uom || "", enDespachos: false });
  const cambios = {};
  const btnGuardar = el("button", { class: "btn btn-verde", disabled: "", onclick: () => guardar() }, "Guardar cambios");
  const pintar = () => {
    const q = st.norm(buscar.value);
    const filas = [...mapa.values()].filter((l) => (!soloDesp.checked || l.enDespachos || CP().empaques[l.codigo]) && (!q || st.norm(`${l.codigo} ${l.producto}`).includes(q))).sort((a, b) => b.enDespachos - a.enDespachos || a.codigo.localeCompare(b.codigo));
    clear(cont);
    if (!filas.length) return vacio(cont, "No hay productos.");
    cont.append(
      el("div", { class: "tabla-scroll-x" }, el("table", { class: "doc-tabla cp-emp-tabla" }, [
        el("tr", {}, ["Código", "Producto", "Venta en", "Se despacha en", "Contenido por bulto", "Conservación", "Estado"].map((x) => el("th", {}, x))),
        ...filas.map((l) => {
          const cfg = { ...(CP().empaques[l.codigo] || {}), ...(cambios[l.codigo] || {}) };
          const e = empaqueDe(l);
          const marcar = (k, v) => {
            cambios[l.codigo] = { unidad: cfg.unidad || e.unidad, contenido: cfg.contenido ?? e.contenido, conservacion: cfg.conservacion || "", ...(cfg.porCaja ? { porCaja: cfg.porCaja } : {}), ...cambios[l.codigo], [k]: v };
            btnGuardar.disabled = false;
            btnGuardar.textContent = `Guardar cambios (${Object.keys(cambios).length})`;
          };
          const u = el("select", { onchange: (ev) => marcar("unidad", ev.target.value) }, CP().unidades.map((x) => el("option", { value: x, ...(x === (cfg.unidad || e.unidad) ? { selected: "" } : {}) }, x)));
          const c = el("input", { type: "text", inputmode: "decimal", class: "cp-num", value: cfg.contenido ?? e.contenido ?? "", placeholder: "—" });
          c.addEventListener("input", () => {
            const v = Number(c.value.replace(",", "."));
            marcar("contenido", c.value.trim() && v > 0 ? v : null);
          });
          const k = el("select", { onchange: (ev) => marcar("conservacion", ev.target.value) }, ["", "Refrigerado", "Congelado", "Ambiente"].map((x) => el("option", { value: x, ...(x === (cfg.conservacion || "") ? { selected: "" } : {}) }, x || "—")));
          const estado = cambios[l.codigo] ? el("span", { class: "chip" }, "sin guardar") : e.origen === "config" ? el("span", { class: "cp-lib ok" }, "Configurado") : e.origen === "nombre" ? el("span", { class: "cp-lib pend" }, "Del nombre: confirmar") : el("span", { class: "cp-lib mal" }, "Sin dato");
          return el("tr", {}, [el("td", {}, el("b", {}, l.codigo)), el("td", {}, l.producto), el("td", {}, l.uom || "—"), el("td", {}, u), el("td", {}, el("div", { class: "cp-hora" }, [c, el("span", { class: "sufijo-txt" }, cfg.porCaja ? `${uomCorta(l.uom)} (de ${cfg.porCaja} u.)` : uomCorta(l.uom))])), el("td", {}, k), el("td", {}, estado)]);
        }),
      ])),
      el("div", { class: "fila-botones izq" }, [btnGuardar])
    );
  };
  const guardar = async () => {
    const malos = Object.entries(cambios).filter(([, v]) => !v.contenido).map(([k]) => k);
    if (malos.length) return toast(`Falta el contenido por bulto de ${malos.join(", ")}`, "err");
    btnGuardar.disabled = true;
    try {
      await st.guardarEmpaquesDespacho(cambios);
      for (const k of Object.keys(cambios)) delete cambios[k];
      btnGuardar.textContent = "Guardar cambios";
      toast("Empaques guardados");
      pintar();
    } catch (e) {
      btnGuardar.disabled = false;
      toast("No se pudo guardar: " + e.message, "err");
    }
  };
  buscar.addEventListener("input", pintar);
  soloDesp.addEventListener("change", pintar);
  pintar();
}

// ---------------- checks cerrados ----------------

async function pantallaHistorial(vista) {
  await refrescar([["Estado", "eq", "Cerrado"]], 500);
  await refrescar([["Estado", "eq", "Anulado"]], 200);
  const todos = Object.values(await leerChecks());
  const anulados = todos.filter((c) => c.estado === "Anulado").sort((a, b) => String(b.anulado?.fecha).localeCompare(String(a.anulado?.fecha)));
  const tablaAnulados = anulados.length
    ? [
        el("details", { class: "atrasadas" }, [
          el("summary", {}, `Anulados · ${anulados.length}`),
          el("div", { class: "card tabla-scroll-x" }, el("table", { class: "doc-tabla" }, [
            el("tr", {}, ["Anulado", "Despacho", "Cliente", "Motivo", "Quedó"].map((x) => el("th", {}, x))),
            ...anulados.map((c) =>
              el("tr", { class: "fila-click", onclick: () => (location.hash = `#/despacho/ver/${encodeURIComponent(c.pedido)}`) }, [
                el("td", {}, st.fmtFecha(c.anulado?.fecha)),
                el("td", {}, el("b", {}, c.pedido)),
                el("td", {}, c.despacho.cliente),
                el("td", {}, c.anulado?.motivo || ""),
                el("td", {}, c.anulado?.reemplazo || "—"),
              ])
            ),
          ])),
        ]),
      ]
    : [];
  const checks = todos.filter((c) => c.estado === "Cerrado").sort((a, b) => String(b.cerrado).localeCompare(String(a.cerrado)));
  vista.append(
    el("a", { href: "#/despacho", class: "volver" }, "← Despachos programados"),
    el("div", { class: "cab" }, [el("div", {}, [el("h1", { class: "titulo" }, "Checks cerrados"), el("p", { class: "sub" }, "Registro P.BOD.01.R07")])]),
    avisoSP()
  );
  if (!checks.length) return vista.append(el("div", { class: "vacio" }, "Todavía no hay check packing cerrados."), ...tablaAnulados);
  vista.append(
    el("div", { class: "card tabla-scroll-x" }, el("table", { class: "doc-tabla" }, [
      el("tr", {}, ["Cierre", "Despacho", "Cliente", "Kilos", "Cajas / tachos", "Placa", "Conductor", "Salida"].map((x) => el("th", {}, x))),
      ...checks.map((c) => {
        const t = totales(c);
        return el("tr", { class: "fila-click", onclick: () => (location.hash = `#/despacho/ver/${encodeURIComponent(c.pedido)}`) }, [
          el("td", {}, st.fmtFecha(c.cerrado)),
          el("td", {}, [el("b", {}, c.pedido), (c.enlaces || []).length ? el("small", { class: "cp-prod-cal" }, c.enlaces.map((e) => e.clave).join(", ")) : null]),
          el("td", {}, c.despacho.cliente),
          el("td", { class: "num" }, st.fmtKg(t.kg)),
          el("td", {}, `${t.totalBultos} (${textoBultos(t)})`),
          el("td", {}, c.transporte.placa),
          el("td", {}, c.transporte.conductor),
          el("td", {}, c.transporte.salida),
        ]);
      }),
    ])),
    ...tablaAnulados
  );
}

// ---------------- formato impreso P.BOD.01.R07 ----------------

// «Pedido S00306 · PO 123 · PDT/OUT/00231», «Traslado PDT/INT/00095 · Pedido S00312»…
const textoRefs = (d, c) => `${en.refs(d, c)}${d.ref_cliente ? ` · ${d.ref_cliente}` : ""}${d.tipo !== "traslado" && !c?.manual && d.albaranes.length ? ` · ${d.albaranes.filter((a) => !(c?.enlaces || []).some((e) => e.clave === a)).join(", ")}` : ""}`;

async function verCheck(vista, pedido) {
  await refrescar([["Title", "eq", pedido]], 1);
  const checks = await leerChecks();
  const c = checks[pedido];
  const { lista } = await despachosOdoo().catch(() => ({ lista: [] }));
  const ctx = { lista, checks };
  const recargar = (k = pedido) => {
    if (k !== pedido || c.estado === "En proceso") return (location.hash = `#/despacho/${checks[k]?.estado === "En proceso" ? "cp" : "ver"}/${encodeURIComponent(k)}`);
    clear(vista);
    return verCheck(vista, pedido);
  };
  if (!c) return vacio(vista, `No hay check packing de ${pedido}.${errorSP ? ` ${errorSP}` : ""}`);
  const d = c.despacho;
  const t = totales(c);
  const f = CP().formato;
  const img = (x) => (x?.blob || x?.remota ? imagen({ blob: x.blob, remota: x.remota }, "cp-firma-img") : null);
  // Filas del detalle: una por lote · parada, con el producto y el pedido combinados.
  const filasDetalle = [];
  d.lineas.forEach((l, i) => {
    const as = asignadas(c, i);
    const u = uomCorta(l.uom);
    const filas = as.length ? as : [null];
    filas.forEach((a, j) =>
      filasDetalle.push(
        el("tr", {}, [
          j === 0 ? el("td", { rowspan: String(filas.length), class: "cp-d-prod" }, [el("b", {}, l.codigo), ` - ${l.producto}`]) : null,
          j === 0 ? el("td", { rowspan: String(filas.length), class: "num cp-d-ped" }, `${num(l.cantidad ?? sumaCant(c, i), 3)}${u === "kg" ? "" : ` ${u}`}`) : null,
          el("td", {}, a ? a.lote : "—"),
          el("td", { class: "num" }, a ? `${a.parada}${a.origen ? (a.origen === SIN_DICTAMEN ? " **" : " *") : ""}` : ""),
          el("td", { class: "num" }, a ? `${num(a.cantidad, 3)}${u === "kg" ? "" : ` ${u}`}` : ""),
          el("td", { class: "num" }, a ? `${a.bultos ?? ""}${a.unidad && a.unidad !== "Cajas" && a.bultos ? ` ${pal(a.unidad, a.bultos)}` : ""}` : ""),
        ])
      )
    );
  });
  const tr = (k, v) => el("tr", {}, [el("td", { class: "cp-d-k" }, k), el("td", {}, v || "")]);
  const T = c.transporte;
  const okReq = enRango(T.tempCarga, T.tempReq);
  const valorInsp = (it) => {
    const v = c.inspeccion[it.k] || {};
    if (it.tipo === "temp") return v.valor != null ? `${num(v.valor)} °C · ${v.v || ""}` : v.v || "";
    if (it.tipo === "texto") return v.valor ? `N° ${v.valor}` : v.v || "";
    return v.v || "";
  };
  vista.append(
    el("div", { class: "no-print acciones-resumen" }, [
      el("a", { href: "#/despacho", class: "volver" }, "← Despachos programados"),
      el("div", { class: "fila-botones" }, [
        c.estado === "Anulado"
          ? el("button", {
              class: "btn btn-sec",
              onclick: async () => {
                try {
                  await restaurarCheck(c);
                  toast(`${c.pedido} restaurado`);
                  recargar();
                } catch (e) {
                  toast(e.message, "err");
                }
              },
            }, "↺ Restaurar")
          : null,
        (st.esAdministrador() || CONFIG.useMock) && c.estado === "Cerrado"
          ? el("button", {
              class: "btn btn-sec",
              onclick: async () => {
                if (!(await confirmar("Reabrir check packing", "Se quitan las firmas y el registro vuelve a quedar en proceso para corregirlo.", { si: "Reabrir", peligro: true }))) return;
                c.estado = "En proceso";
                c.firmas = {};
                c.reabierto = [...(c.reabierto || []), { por: st.getUsuario()?.correo, fecha: new Date().toISOString() }];
                await guardarCheck(c, { subirYa: true });
                location.hash = `#/despacho/cp/${encodeURIComponent(pedido)}`;
              },
            }, "↺ Reabrir")
          : null,
        el("button", { class: "btn btn-azul", onclick: () => window.print() }, "🖨 Imprimir"),
      ]),
    ]),
    c.estado === "Anulado"
      ? el("div", { class: "aviso cp-anulado" }, `ANULADO por ${c.anulado?.por || "—"} el ${st.fmtFecha(c.anulado?.fecha)}: ${c.anulado?.motivo || ""}${c.anulado?.reemplazo ? ` · Queda ${c.anulado.reemplazo}` : ""}`)
      : panelEnlace(c, ctx, recargar),
    el("article", { class: "resumen-doc cp-doc" }, [
      el("header", { class: "cp-doc-cab" }, [
        el("img", { src: "icons/logo.png", alt: "Healthy Food" }),
        el("div", { class: "cp-doc-tit" }, [el("h1", {}, "CHECK PACKING"), el("h2", {}, "DESPACHO PRODUCTO TERMINADO")]),
        el("div", { class: "doc-formato" }, [el("span", {}, f.codigo), el("span", {}, `Versión ${f.version}`), el("span", {}, f.fecha)]),
      ]),
      el("table", { class: "cp-d-tabla cp-d-fecha" }, [el("tr", {}, [el("td", { class: "cp-d-k" }, "FECHA"), el("td", {}, st.fmtFecha(c.cerrado || c.creado, false)), el("td", { class: "cp-d-k" }, "PEDIDO"), el("td", {}, textoRefs(d, c))])]),
      el("table", { class: "cp-d-tabla cp-d-det" }, [
        el("tr", {}, ["CÓDIGO - PRODUCTO", "CANT. TOTAL PEDIDO", "LOTE", "PARADA", "CANT. DESP", "CAJAS / TACHOS"].map((x) => el("th", {}, x))),
        ...filasDetalle,
      ]),
      el("div", { class: "cp-d-obs" }, [
        el("div", { class: "cp-d-obs-txt" }, [el("b", {}, "OBSERVACIONES: "), c.observaciones || "", ...notasOrigen(c).map((n) => el("div", { class: "cp-d-nota" }, n))]),
        el("table", { class: "cp-d-tabla" }, [
          tr("TOTAL KILOS DESPACHADOS", st.fmtKg(t.kg)),
          tr("TOTAL CAJAS / TACHOS DESPACHADOS", `${t.totalBultos}${Object.keys(t.bultos).length > 1 ? ` (${textoBultos(t)})` : ""}`),
          tr("TOTAL PALLETS DESPACHADOS", c.pallets != null ? String(c.pallets) : ""),
        ]),
      ]),
      el("h3", { class: "cp-d-sec" }, ["DATOS DEL TRANSPORTE", el("small", {}, "*REGISTRO OBLIGATORIO")]),
      el("table", { class: "cp-d-tabla" }, [
        tr("* HORA DE LLEGADA A PLANTA HEALTHY FOOD", T.llegada),
        tr("* HORA DE SALIDA DE PLANTA HEALTHY FOOD", T.salida),
        tr("* PLACA DEL CAMIÓN", T.placa),
        tr("* DESTINO CLIENTE", T.destino),
        tr("* NOMBRE CONDUCTOR ASIGNADO RESPONSABLE", T.conductor),
        tr("* PROVEEDOR DE TRANSPORTE", T.proveedor),
        el("tr", {}, [
          el("td", { class: "cp-d-k" }, `TEMPERATURA REQUERIDA ${textoRango(T.tempReq).toUpperCase()} (${(T.tempReq || "").toUpperCase()}) / TEMP. DE CARGA`),
          el("td", {}, [T.tempCarga != null ? `${num(T.tempCarga)} °C` : "", el("span", { class: `cp-d-check ${okReq ? "ok" : "mal"}` }, okReq === null ? "" : okReq ? " CHECK ✓" : " FUERA DE RANGO ✗")]),
        ]),
      ]),
      el("h3", { class: "cp-d-sec" }, "INSPECCIÓN DEL TRANSPORTE"),
      el("table", { class: "cp-d-tabla cp-d-insp" }, [
        el("tr", {}, [el("th", {}, ""), el("th", {}, "CONFORME"), el("th", {}, "CORRECCIÓN")]),
        ...CP().inspeccion.map((it) => {
          const v = c.inspeccion[it.k] || {};
          return el("tr", { class: v.v === "No conforme" ? "cp-d-mal" : "" }, [el("td", { class: "cp-d-k" }, it.t.toUpperCase()), el("td", {}, valorInsp(it)), el("td", {}, v.correccion || "")]);
        }),
      ]),
      el("div", { class: "cp-d-firmas" }, [
        el("div", {}, [img(c.firmas?.calidad), el("span", {}, c.firmas?.calidad?.nombre || ""), el("b", {}, "FIRMA ANALISTA DE CALIDAD")]),
        el("div", {}, [img(c.firmas?.bodega), el("span", {}, c.firmas?.bodega?.nombre || ""), el("b", {}, "FIRMA RESPONSABLE BODEGA")]),
        el("div", {}, [img(c.firmas?.conductor), el("span", {}, c.firmas?.conductor?.nombre || ""), el("b", {}, "FIRMA RESPONSABLE CONDUCTOR")]),
      ]),
      el("p", { class: "cp-d-pie" }, `Registrado en Hub Recepción por ${c.cerradoPor || c.por} · cerrado ${st.fmtFecha(c.cerrado)}${c.reabierto?.length ? ` · reabierto ${c.reabierto.length} vez/veces` : ""}`),
    ])
  );
}
