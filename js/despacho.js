// Check Packing (registro P.BOD.01.R07 «Check packing · despacho producto
// terminado»). Bodega arma el despacho a partir de:
//   · los pedidos de venta de Odoo (fecha de entrega comprometida, productos y
//     cantidades; los exporta scripts/exportar_of.py junto con las OF), y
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
  if (resto[0] === "empaques") return pantallaEmpaques(vista);
  if (resto[0] === "historial") return pantallaHistorial(vista);
  return pantallaDespachos(vista);
}

// ---------------- datos ----------------

async function despachosOdoo() {
  const d = await st.cargarOF();
  return { lista: d.despachos || [], generado: d.generado, error: d.error, productos: d.productos || [] };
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
const estadoLinea = (c, i, l) => {
  const s = sumaCant(c, i);
  if (!s) return { cls: "pend", txt: "Sin lote" };
  const dif = Math.round((s - l.cantidad) * 1000) / 1000;
  if (!dif) return { cls: "ok", txt: "Completo" };
  return dif < 0 ? { cls: "falta", txt: `Faltan ${num(-dif, 3)} ${uomCorta(l.uom)}` } : { cls: "excede", txt: `Excede ${num(dif, 3)} ${uomCorta(l.uom)}` };
};

// Ya despachado de un lote · parada en OTROS check packing (informativo).
function despachadoEnOtros(checks, pedido, lote, etiqueta) {
  const out = [];
  for (const c of Object.values(checks)) {
    if (c.pedido === pedido) continue;
    c.despacho.lineas.forEach((l, i) => {
      for (const a of asignadas(c, i)) if (a.lote === lote && a.parada === etiqueta) out.push(`${c.pedido}: ${num(a.cantidad, 3)} ${uomCorta(l.uom)}`);
    });
  }
  return out;
}

// Lotes de Calidad - Planta candidatos para una línea: los que Odoo reservó o
// despachó (por código de lote, sirve también para cajas de exportación cuyo
// lote se liberó como pulpa) + los del mismo producto en el catálogo.
async function lotesCandidatos(linea, buscar = "") {
  const api = st.getApi();
  const cat = await st.catalogo();
  const nombreCat = (id) => cat.find((c) => c.ID === id)?.field_1 || "";
  const porId = new Map();
  const odoo = new Map((linea.lotes_odoo || []).map((x) => [claveLote(x.lote), x.cantidad]));
  const agregar = (rows) => rows.forEach((l) => porId.set(l.ID, l));
  try {
    if (buscar) agregar(await api.items("lotes", { where: [["Title", "eq", buscar.trim().toUpperCase()]], top: 20 }));
    else {
      for (const t of odoo.keys()) agregar(await api.items("lotes", { where: [["Title", "eq", t]], top: 20 }));
      for (const c of cat.filter((c) => st.norm(c.Title) === st.norm(linea.codigo))) agregar(await api.items("lotes", { where: [["Producto_x002d_CODId", "eq", c.ID]], orderby: "ID desc", top: 25 }));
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
  const claves = buscar ? [claveLote(buscar)] : [...odoo.keys(), ...Object.keys(hist).filter((k) => hist[k].some((e) => e.cod === String(linea.codigo).toUpperCase()))];
  const excel = new Map();
  for (const k of claves) {
    if (enApp.has(k) || excel.has(k) || !hist[k]) continue;
    const propias = hist[k].filter((e) => e.cod === String(linea.codigo).toUpperCase());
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
const claveLote = (t) => String(t || "").toUpperCase().replace(/\s+/g, "");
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
      el("div", {}, [el("h1", { class: "titulo" }, "Despachos programados"), el("p", { class: "sub" }, "Pedidos de venta de Odoo · check packing de producto terminado")]),
      el("div", { class: "cab-botones" }, [
        el("a", { class: "btn btn-sec", href: "#/despacho/empaques" }, "📦 Empaques por producto"),
        el("a", { class: "btn btn-sec", href: "#/despacho/historial" }, "📋 Checks cerrados"),
        el("button", { class: "btn btn-sec", onclick: () => cargar() }, "↻ Actualizar"),
      ]),
    ]),
    aviso,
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
    const coincide = (d) => !q || st.norm(`${d.cliente} ${d.pedido} ${d.ref_cliente} ${d.lineas.map((l) => `${l.codigo} ${l.producto} ${(l.lotes_odoo || []).map((x) => x.lote).join(" ")}`).join(" ")}`).includes(q);
    const lista = datos.lista.filter(coincide);
    clear(cont);
    if (!datos.lista.length) return vacio(cont, "No hay pedidos de venta con entrega en estos días.");
    if (!lista.length) return vacio(cont, "Nada coincide con la búsqueda.");
    const hoy = st.hoyISO();
    const dia = (d) => st.diaISO(d.fecha);
    const cerrado = (d) => checks[d.pedido]?.estado === "Cerrado";
    const orden = (a, b) => String(a.fecha).localeCompare(String(b.fecha));
    const delDia = lista.filter((d) => dia(d) === hoy).sort(orden);
    const futuros = lista.filter((d) => dia(d) > hoy).sort(orden);
    const atrasados = lista.filter((d) => dia(d) < hoy && !cerrado(d) && d.estado !== "Despachado").sort(orden);
    const sinCheck = lista.filter((d) => dia(d) < hoy && !cerrado(d) && d.estado === "Despachado").sort(orden).reverse();
    const anteriores = lista.filter((d) => dia(d) < hoy && cerrado(d)).sort(orden).reverse();
    const tarjeta = (d) => tarjetaDespacho(d, checks[d.pedido]);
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

function tarjetaDespacho(d, c) {
  const kg = d.lineas.reduce((s, l) => s + kgDe(l, l.cantidad), 0);
  const hechas = c ? d.lineas.filter((l, i) => estadoLinea(c, i, l).cls === "ok").length : 0;
  let accion;
  let cls = "pend";
  if (c?.estado === "Cerrado") {
    cls = "ok";
    accion = el("a", { class: "btn btn-sec", href: `#/despacho/ver/${encodeURIComponent(d.pedido)}` }, `✓ Check cerrado ${c.transporte?.salida ? `· salió ${c.transporte.salida}` : ""}`);
  } else if (c) {
    cls = "curso";
    accion = el("a", { class: "btn btn-azul", href: `#/despacho/cp/${encodeURIComponent(d.pedido)}` }, `Continuar · ${hechas}/${d.lineas.length} productos`);
  } else {
    accion = el("a", { class: d.estado === "Despachado" ? "btn btn-ambar" : "btn btn-verde", href: `#/despacho/cp/${encodeURIComponent(d.pedido)}` }, d.estado === "Despachado" ? "Registrar check packing" : "Iniciar check packing");
  }
  return el("article", { class: `orden cp-card cp-${cls}` }, [
    el("div", { class: "orden-info" }, [
      el("strong", { class: "orden-prov" }, d.cliente),
      el("span", { class: "orden-fruta" }, d.lineas.map((l) => l.codigo).join(" · ")),
      el("span", { class: "orden-fecha" }, [
        `${st.fmtFecha(d.fecha)} · Pedido ${d.pedido}${d.ref_cliente ? ` · ${d.ref_cliente}` : ""}`,
        d.estado === "Despachado" ? el("span", { class: "chip cp-chip-odoo" }, `Odoo: despachado ${d.albaranes.join(", ")}`) : null,
      ]),
    ]),
    el("div", { class: "orden-cant" }, [el("b", {}, st.fmtKg(kg)), el("small", {}, `kg · ${d.lineas.length} producto${d.lineas.length > 1 ? "s" : ""}`)]),
    el("div", { class: "orden-accion" }, accion),
  ]);
}

// ---------------- check packing de un pedido ----------------

async function pantallaCheck(vista, pedido) {
  vista.append(el("div", { class: "cargando" }, "Abriendo el pedido…"));
  const [datos] = await Promise.all([despachosOdoo(), refrescar([["Title", "eq", pedido]], 1)]);
  const checks = await leerChecks();
  let c = checks[pedido];
  const d = datos.lista.find((x) => x.pedido === pedido) || c?.despacho;
  clear(vista);
  if (!d) return vacio(vista, `No se encontró el pedido ${pedido} en los datos de Odoo.`);
  if (c?.estado === "Cerrado") return location.replace(`#/despacho/ver/${encodeURIComponent(pedido)}`);
  if (!c) {
    c = nuevoCheck(d);
    await guardarCheck(c, { subirYa: true });
  } else if (datos.lista.some((x) => x.pedido === pedido)) {
    c.despacho = d; // Odoo puede haber cambiado algo (lotes reservados, albarán)
  }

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

  vista.append(
    el("a", { href: "#/despacho", class: "volver" }, "← Despachos programados"),
    el("div", { class: "cab cp-cab" }, [
      el("div", {}, [
        el("h1", { class: "titulo" }, d.cliente),
        el("p", { class: "sub" }, [
          `Pedido ${d.pedido}${d.ref_cliente ? ` · ${d.ref_cliente}` : ""} · entrega ${st.fmtFecha(d.fecha)}`,
          d.albaranes.length ? ` · ${d.albaranes.join(", ")}` : "",
          d.estado === "Despachado" ? el("span", { class: "chip cp-chip-odoo" }, "Odoo: despachado") : null,
        ]),
      ]),
      resumen,
    ]),
    avisoSP(),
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
    pintarResumen();
  };

  const tarjetaLinea = (l, i) => {
    const emp = empaqueDe(l);
    const est = estadoLinea(c, i, l);
    const as = asignadas(c, i);
    const u = uomCorta(l.uom);
    return el("article", { class: `cp-linea cp-${est.cls}` }, [
      el("div", { class: "cp-linea-cab" }, [
        el("div", {}, [el("span", { class: "cp-cod" }, l.codigo), el("strong", {}, l.producto)]),
        el("div", { class: "cp-pedido" }, [el("small", {}, "Pedido"), el("b", {}, `${num(l.cantidad, 3)} ${u}`)]),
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
  const elegirLote = async (l, i) => {
    const cuerpo = el("div", { class: "cp-elegir" }, el("div", { class: "cargando" }, "Buscando lotes liberados…"));
    const h = hoja(`${l.codigo} · ${l.producto}`, cuerpo, { ancho: 720 });
    const todos = await leerChecks();
    const pasoLotes = async (buscar = "") => {
      clear(cuerpo);
      const q = el("input", { type: "search", class: "obs", placeholder: "Buscar otro lote por su código (ej. L1272609)", value: buscar });
      const form = el("form", { class: "cp-buscar", onsubmit: (e) => (e.preventDefault(), pasoLotes(q.value)) }, [q, el("button", { class: "btn btn-sec", type: "submit" }, "Buscar")]);
      cuerpo.append(form, el("div", { class: "cargando" }, "Buscando…"));
      const { lotes, sinCalidad } = await lotesCandidatos(l, buscar);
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
      clear(cuerpo);
      cuerpo.append(el("div", { class: "cargando" }, `Leyendo las paradas del lote ${x.titulo}…`));
      const paradas = x.excel ? paradasExcel(x) : await paradasDeLote(x.lote);
      clear(cuerpo);
      const emp = empaqueDe(l);
      const u = uomCorta(l.uom);
      const falta = () => l.cantidad - sumaCant(c, i) - filas.reduce((s, f) => s + (f.chk.checked ? f.fc.val() || 0 : 0), 0);
      const info = el("div", { class: "cp-falta" });
      const pintarFalta = () => {
        const f = Math.round(falta() * 1000) / 1000;
        info.className = `cp-falta ${f === 0 ? "ok" : f < 0 ? "excede" : ""}`;
        info.textContent = f === 0 ? "✓ Con esto se completa el pedido" : f > 0 ? `Faltan ${num(f, 3)} ${u} para completar el pedido` : `Se pasa ${num(-f, 3)} ${u} del pedido`;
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
          el("button", { class: "btn btn-sec", onclick: () => h.cerrar() }, "Cancelar"),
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
              h.cerrar();
              pintarProductos();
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
  const checks = Object.values(await leerChecks()).filter((c) => c.estado === "Cerrado").sort((a, b) => String(b.cerrado).localeCompare(String(a.cerrado)));
  vista.append(
    el("a", { href: "#/despacho", class: "volver" }, "← Despachos programados"),
    el("div", { class: "cab" }, [el("div", {}, [el("h1", { class: "titulo" }, "Checks cerrados"), el("p", { class: "sub" }, "Registro P.BOD.01.R07")])]),
    avisoSP()
  );
  if (!checks.length) return vista.append(el("div", { class: "vacio" }, "Todavía no hay check packing cerrados."));
  vista.append(
    el("div", { class: "card tabla-scroll-x" }, el("table", { class: "doc-tabla" }, [
      el("tr", {}, ["Cierre", "Pedido", "Cliente", "Kilos", "Cajas / tachos", "Placa", "Conductor", "Salida"].map((x) => el("th", {}, x))),
      ...checks.map((c) => {
        const t = totales(c);
        return el("tr", { class: "fila-click", onclick: () => (location.hash = `#/despacho/ver/${encodeURIComponent(c.pedido)}`) }, [
          el("td", {}, st.fmtFecha(c.cerrado)),
          el("td", {}, el("b", {}, c.pedido)),
          el("td", {}, c.despacho.cliente),
          el("td", { class: "num" }, st.fmtKg(t.kg)),
          el("td", {}, `${t.totalBultos} (${textoBultos(t)})`),
          el("td", {}, c.transporte.placa),
          el("td", {}, c.transporte.conductor),
          el("td", {}, c.transporte.salida),
        ]);
      }),
    ]))
  );
}

// ---------------- formato impreso P.BOD.01.R07 ----------------

async function verCheck(vista, pedido) {
  await refrescar([["Title", "eq", pedido]], 1);
  const c = (await leerChecks())[pedido];
  if (!c) return vacio(vista, `No hay check packing del pedido ${pedido}.${errorSP ? ` ${errorSP}` : ""}`);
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
          j === 0 ? el("td", { rowspan: String(filas.length), class: "num cp-d-ped" }, `${num(l.cantidad, 3)}${u === "kg" ? "" : ` ${u}`}`) : null,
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
        st.esAdministrador() || CONFIG.useMock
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
    el("article", { class: "resumen-doc cp-doc" }, [
      el("header", { class: "cp-doc-cab" }, [
        el("img", { src: "icons/logo.png", alt: "Healthy Food" }),
        el("div", { class: "cp-doc-tit" }, [el("h1", {}, "CHECK PACKING"), el("h2", {}, "DESPACHO PRODUCTO TERMINADO")]),
        el("div", { class: "doc-formato" }, [el("span", {}, f.codigo), el("span", {}, `Versión ${f.version}`), el("span", {}, f.fecha)]),
      ]),
      el("table", { class: "cp-d-tabla cp-d-fecha" }, [el("tr", {}, [el("td", { class: "cp-d-k" }, "FECHA"), el("td", {}, st.fmtFecha(c.cerrado || c.creado, false)), el("td", { class: "cp-d-k" }, "PEDIDO"), el("td", {}, `${d.pedido}${d.ref_cliente ? ` · ${d.ref_cliente}` : ""}${d.albaranes.length ? ` · ${d.albaranes.join(", ")}` : ""}`)])]),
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
