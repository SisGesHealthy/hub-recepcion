// Liberación de equipos (registro P.PRO.01 "Control de liberación de áreas,
// partes y piezas"), como se trabaja en planta:
//
//   1. Tablero del día: una tarjeta por OF de Odoo. Al tocar "Liberar equipos"
//      se abre la pantalla del producto con los equipos YA PREDEFINIDOS, por área
//      (Recepción, Fruta fresca, Pulpeado, Pasteurizado, Envasado):
//        - la última vez que se liberó ese producto, o si no
//        - la plantilla del cliente (Goya, Mérica), o si no
//        - se eligen de la lista (productos nacionales, rutas particulares).
//      Las áreas que entran salen de la ruta de la OF en Odoo.
//   2. Se marcan equipos y se les asigna una o varias personas (solo nombres,
//      quienes marcaron ingreso hoy en Hub Asistencia). La hora de inicio de cada
//      equipo es la de su primera asignación (automática).
//   3. Medición consolidada: se marcan los equipos que comparten una misma
//      lectura (URL del luminómetro, opcional) y se registra Liberado / No
//      liberado + la acción (Volver a lavar, enjuagar, Lavado total u Otro).
//      La hora se toma sola. Un "No liberado" deja el equipo para otra medición.
//   4. Con todos los equipos liberados, la limpieza queda liberada (hora = la del
//      último equipo liberado).
//
// Indicadores del día: hisopados realizados / aprobados (cada medición con
// lectura cuenta una vez, aunque cubra varios equipos), tiempo para arranque
// (paralelo: primer inicio → corte del último equipo liberado), estado del
// registro y tiempo de cambio de sabor (unión de intervalos).
//
// Datos: LiberacionEquipos (cabecera; equipos con área, personas e inicio en
// JSON) + HisopadosEquipos (una fila por equipo y medición; Grupo = medición
// compartida). Todo pasa por la cola de subida.

import { CONFIG } from "./config.js";
import { el, clear } from "./dom.js";
import * as st from "./store.js";
import { kv } from "./db.js";
import { toast, hoja, confirmar, campoNum } from "./ui.js";

// append() de DOM escribe "null" si recibe null: se filtran los vacíos.
const poner = (nodo, ...hijos) => nodo.append(...hijos.flat().filter((h) => h !== null && h !== undefined && h !== false));
const sinTildes = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
const fmtURL = (v) => (v === null || v === undefined ? "sin medición" : `${Number(v).toLocaleString("es-EC")} URL`);
const TIPOS = ["Arranque", "Cambio de sabor"];
const OTRO = "__otro";
const LIBERADO = (r) => r === "Liberado" || r === "Aprobado";

function fmtDur(ms) {
  if (ms === null || ms === undefined || isNaN(ms) || ms < 0) return "—";
  const s = Math.round(ms / 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}
function fmtDurCorta(ms) {
  if (ms === null || ms === undefined || isNaN(ms) || ms < 0) return "—";
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

// ======================= catálogo por área =======================

const idEquipo = (area, nombre) => `${area}:${sinTildes(nombre)}`;
const vistos = []; // equipos de limpiezas guardadas que ya no están en el catálogo
function areas() {
  return CONFIG.limpieza.areas.map((a) => {
    const nombres = [...a.equipos];
    for (const e of [...(CONFIG.limpieza.extra || []), ...vistos]) if (e.area === a.id && !nombres.some((n) => sinTildes(n) === sinTildes(e.nombre))) nombres.push(e.nombre);
    return { ...a, equipos: nombres };
  });
}
const nombreArea = (id) => CONFIG.limpieza.areas.find((a) => a.id === id)?.nombre || (id === "otros" ? "Registro anterior (equipos P.ASC.12)" : id);
const ordenArea = (id) => {
  const i = CONFIG.limpieza.areas.findIndex((a) => a.id === id);
  return i < 0 ? 99 : i;
};
const nuevoEquipo = (area, nombre) => ({ id: idEquipo(area, nombre), nombre, area, personas: [], inicio: null, piezas: null, hisopados: [] });

// Áreas de la ruta de la OF (centros de trabajo de Odoo).
function areasDeRuta(centros) {
  const mapa = Object.fromEntries(Object.entries(CONFIG.limpieza.centroArea).map(([k, v]) => [sinTildes(k), v]));
  const out = [];
  for (const c of centros || []) {
    const a = mapa[sinTildes(c)];
    if (a && !out.includes(a)) out.push(a);
  }
  return out.sort((x, y) => ordenArea(x) - ordenArea(y));
}

function plantillaDe(of) {
  const t = sinTildes(`${of?.cliente || ""} ${of?.producto || ""}`);
  return Object.keys(CONFIG.limpieza.plantillas).find((k) => t.includes(k)) || null;
}

// Equipos con los que arranca la pantalla del producto.
function equiposIniciales(of, previa) {
  const rutaAreas = areasDeRuta(of?.centrosRuta);
  if (previa?.equipos?.length && previa.equipos.every((e) => CONFIG.limpieza.areas.some((a) => a.id === e.area))) {
    return {
      origen: `Equipos de la última liberación de este producto (${st.fmtDia(previa.dia)})`,
      areas: [...new Set([...previa.areas, ...rutaAreas])].sort((x, y) => ordenArea(x) - ordenArea(y)),
      equipos: previa.equipos.map((e) => nuevoEquipo(e.area, e.nombre)),
    };
  }
  const k = plantillaDe(of);
  if (k) {
    const p = CONFIG.limpieza.plantillas[k];
    // Áreas de la ruta (las que la plantilla no cubre quedan vacías para elegir).
    const usar = (rutaAreas.length ? rutaAreas : Object.keys(p)).sort((x, y) => ordenArea(x) - ordenArea(y));
    return {
      origen: `Plantilla ${k === "MERICA" ? "Mérica" : k.charAt(0) + k.slice(1).toLowerCase()}`,
      areas: usar,
      equipos: usar.flatMap((a) => (p[a] || []).map((n) => nuevoEquipo(a, n))),
    };
  }
  return { origen: "Sin plantilla: elige los equipos de cada área", areas: rutaAreas, equipos: [] };
}

// "Otro": se escribe el nombre; queda en el catálogo del área (configuracion.json).
function pedirEquipoNuevo(area) {
  return new Promise((resolve) => {
    let r = null;
    const input = el("input", { type: "text", class: "obs", placeholder: "Nombre del equipo o utensilio", maxlength: "60" });
    const btn = el("button", { class: "btn btn-verde btn-xl" }, "Agregar");
    const h = hoja(`Otro equipo · ${nombreArea(area)}`, [el("p", { class: "nota" }, "Queda guardado en la lista del área para las próximas liberaciones."), input, el("div", { style: "height:12px" }), btn], { ancho: 460, onCerrar: () => resolve(r) });
    const listo = async () => {
      const nombre = input.value.trim().replace(/\s+/g, " ");
      if (nombre.length < 2) return toast("Escribe el nombre del equipo.", "err");
      const igual = areas().find((a) => a.id === area)?.equipos.find((n) => sinTildes(n) === sinTildes(nombre));
      if (igual) {
        r = igual;
        return h.cerrar();
      }
      btn.disabled = true;
      try {
        r = (await st.agregarEquipoLimpieza(nombre, area)).nombre;
        toast(`«${r}» agregado a ${nombreArea(area)}`);
      } catch (e) {
        console.warn("Equipo nuevo:", e);
        r = nombre;
        vistos.push({ area, nombre });
        toast("Sin conexión: se usa en esta liberación; no se pudo agregar a la lista compartida.", "err");
      }
      h.cerrar();
    };
    btn.addEventListener("click", listo);
    input.addEventListener("keydown", (e) => e.key === "Enter" && (e.preventDefault(), listo()));
    setTimeout(() => input.focus(), 60);
  });
}

// Semana ISO del día (como "SEMANA" de la hoja).
function semanaISO(dia) {
  const d = new Date(`${dia}T12:00:00Z`);
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
}

// Lote de la OF: el que asignó Calidad - Planta (lista Lotes, columna de la OF) o el de Odoo.
async function loteDeOF(of) {
  try {
    const { lotes, prop } = await st.lotesDelDia(of.fecha);
    const xs = [...new Set(lotes.filter((x) => prop && x[prop] === of.of).map((x) => x.Title).filter(Boolean))];
    if (xs.length) return xs.join(" / ");
  } catch (e) {
    console.warn("Lote de la OF:", e);
  }
  return of.lote_odoo || "";
}

const iniciales = (n) => String(n || "").split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join("");
// ✓ todo bien · ✗ alguna pieza con novedad · — sin registrar
const marcaPiezas = (r) => (!r ? "—" : Object.values(r.v || {}).includes("✗") ? "✗" : "✓");

// ======================= estado y cálculos =======================

// pend = sin personas · limpiando = con personas, sin medición · ok · rehacer
function estadoEquipo(eq) {
  const u = eq.hisopados[eq.hisopados.length - 1];
  if (u) return { clave: LIBERADO(u.resultado) ? "ok" : "rehacer", ultimo: u };
  return { clave: eq.personas.length ? "limpiando" : "pend" };
}

function recalcular(l) {
  const inicios = l.equipos.map((e) => e.inicio).filter(Boolean).sort();
  l.inicio = inicios[0] || null;
  const est = l.equipos.map(estadoEquipo);
  const lista = l.equipos.length > 0 && est.every((e) => e.clave === "ok");
  l.liberacion = lista ? est.map((e) => e.ultimo.hora).sort().pop() : null;
  return l;
}

// Mediciones (grupos) de una limpieza: una lectura compartida por varios equipos cuenta una vez.
function mediciones(l) {
  const g = new Map();
  for (const eq of l.equipos)
    for (const h of eq.hisopados) {
      const k = h.grupo || h.id;
      if (!g.has(k)) g.set(k, { ...h, equipos: [] });
      g.get(k).equipos.push(eq);
    }
  return [...g.values()].sort((a, b) => String(a.hora).localeCompare(String(b.hora)));
}

function resumen(l) {
  const est = l.equipos.map(estadoEquipo);
  const ms = mediciones(l).filter((m) => m.valor !== null && m.valor !== undefined);
  return {
    total: l.equipos.length,
    liberados: est.filter((e) => e.clave === "ok").length,
    rehacer: est.filter((e) => e.clave === "rehacer").length,
    sinPersonas: est.filter((e) => e.clave === "pend").length,
    realizados: ms.length,
    hisopadosOk: ms.filter((m) => LIBERADO(m.resultado)).length,
    duracion: l.liberacion && l.inicio ? Date.parse(l.liberacion) - Date.parse(l.inicio) : null,
  };
}

function tiempoUnion(ls) {
  const iv = ls.map((l) => [Date.parse(l.inicio), Date.parse(l.liberacion)]).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let cur = null;
  for (const [a, b] of iv) {
    if (!cur || a > cur[1]) {
      if (cur) total += cur[1] - cur[0];
      cur = [a, b];
    } else cur[1] = Math.max(cur[1], b);
  }
  return cur ? total + cur[1] - cur[0] : null;
}

// Arranque en PARALELO: del primer inicio al corte (último equipo liberado de
// todas las limpiezas de arranque), nunca la suma.
function indicadoresDia(limpiezas) {
  const r = limpiezas.map((l) => ({ l, ...resumen(l) }));
  const arr = limpiezas.filter((l) => l.tipo === "Arranque" && l.inicio);
  const arrListo = arr.length > 0 && arr.every((l) => l.liberacion);
  const inicioArr = arr.length ? arr.map((l) => l.inicio).sort()[0] : null;
  const corte = arrListo ? arr.map((l) => l.liberacion).sort().pop() : null;
  const cambiosListos = limpiezas.filter((l) => l.tipo === "Cambio de sabor" && l.liberacion && l.inicio);
  return {
    realizados: r.reduce((a, x) => a + x.realizados, 0),
    aprobados: r.reduce((a, x) => a + x.hisopadosOk, 0),
    arranque: corte ? Date.parse(corte) - Date.parse(inicioArr) : null,
    arranqueEnCurso: arr.length > 0 && !arrListo,
    inicioArranque: inicioArr,
    corte,
    cambio: cambiosListos.length ? tiempoUnion(cambiosListos) : null,
    cambios: limpiezas.filter((l) => l.tipo === "Cambio de sabor").length,
    estado: !r.length ? "—" : r.every((x) => registroCompleto(x.l)) ? "OK" : "Pendiente",
  };
}
const textoArranque = (k) => (k.arranqueEnCurso ? "En curso" : fmtDur(k.arranque));

// Registro completo (columna "Estado de registro de limpieza y control de
// piezas"): equipos liberados + zonas de cada área liberadas + control de
// piezas inicial y final de cada equipo.
const ZONA_OK = (z) => z?.v === "✓";
function pendientesRegistro(l) {
  const out = [];
  const sinLib = l.equipos.filter((e) => estadoEquipo(e).clave !== "ok");
  if (sinLib.length) out.push(`liberar ${sinLib.map((e) => e.nombre).join(", ")}`);
  for (const a of l.areas) {
    if (!l.equipos.some((e) => e.area === a) && a === "otros") continue;
    const faltan = CONFIG.limpieza.zonas.filter((z) => !ZONA_OK(l.zonas?.[a]?.[z]));
    if (faltan.length && a !== "otros") out.push(`zonas de ${nombreArea(a)} (${faltan.join(", ").toLowerCase()})`);
  }
  const eqs = l.equipos.filter((e) => e.area !== "otros");
  const sinIni = eqs.filter((e) => !e.piezas?.inicial);
  const sinFin = eqs.filter((e) => !e.piezas?.final);
  if (sinIni.length) out.push(`piezas iniciales de ${sinIni.map((e) => e.nombre).join(", ")}`);
  if (sinFin.length) out.push(`piezas finales de ${sinFin.map((e) => e.nombre).join(", ")}`);
  return out;
}
const registroCompleto = (l) => !!l.liberacion && !pendientesRegistro(l).length;

// Mientras el arranque siga abierto, lo nuevo también es arranque.
function tipoSugerido(limpiezas) {
  const vivas = limpiezas.filter((l) => !l.anulada);
  if (!vivas.length) return "Arranque";
  return vivas.every((l) => l.tipo === "Arranque") && vivas.some((l) => !l.liberacion) ? "Arranque" : "Cambio de sabor";
}

// ======================= datos (SharePoint + cola) =======================

const K = "equipos:limpiezas";
const todas = async () => (await kv.get(K, {})) || {};
async function guardarLocal(l) {
  const m = await todas();
  m[l.id] = l;
  await kv.set(K, m);
}
const nuevoId = (p) => `${p}-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
const parseJSON = (s, d) => {
  try {
    return JSON.parse(s) ?? d;
  } catch {
    return d;
  }
};
const personasDe = (l) => [...new Set(l.equipos.flatMap((e) => e.personas))];

function cabecera(l) {
  const r = resumen(l);
  return {
    Title: l.id,
    Dia: l.dia,
    OrdenFabricacion: l.of || "",
    CodigoProducto: l.codigo || "",
    Producto: l.producto,
    Cliente: l.cliente || "",
    Tipo: l.tipo,
    Personas: personasDe(l).join(", "),
    Inicio: l.inicio || null,
    Liberacion: l.liberacion || null,
    Estado: l.anulada ? "Anulado" : l.liberacion ? "Liberado" : "En curso",
    Equipos: JSON.stringify({ origen: l.origen || "", areas: l.areas, zonas: l.zonas || {}, equipos: l.equipos.map(({ id, nombre, area, personas, inicio, piezas }) => ({ id, nombre, area, personas, inicio, piezas: piezas || null })) }),
    Supervisor1: l.supervisor1 || "",
    Supervisor2: l.supervisor2 || "",
    Lote: l.lote || "",
    RegistroCompleto: registroCompleto(l),
    Cambios: JSON.stringify(l.cambios || []),
    AsignadoPor: l.asignadoPor || "",
    CorreoAsignador: l.correo || "",
    DuracionMin: r.duracion !== null ? Math.round(r.duracion / 6000) / 10 : null,
    HisopadosRealizados: r.realizados,
    HisopadosAprobados: r.hisopadosOk,
  };
}

function filaHisopado(l, eq, h, intento) {
  return {
    Title: h.id,
    LimpiezaId: l.id,
    Dia: l.dia,
    OrdenFabricacion: l.of || "",
    Producto: l.producto,
    Area: nombreArea(eq.area),
    EquipoId: eq.id,
    Equipo: eq.nombre,
    Operadores: eq.personas.join(", "),
    Grupo: h.grupo || "",
    Intento: intento,
    Hora: h.hora,
    LecturaRLU: h.valor ?? null,
    Resultado: h.resultado,
    Recomendacion: h.recomendacion || "",
    Observacion: h.observacion || "",
    Analista: h.analista || "",
    CorreoAnalista: h.correo || "",
  };
}

async function persistir(l, { nueva = false, hisopados = [] } = {}) {
  recalcular(l);
  await guardarLocal(l);
  const ref = l.id;
  if (nueva) await st.encolarOperacion({ tipo: "add", lista: "limpiezasEq", clave: [["Title", "eq", l.id]], campos: cabecera(l), ref });
  for (const x of hisopados) await st.encolarOperacion({ tipo: "add", lista: "hisopadosEq", clave: [["Title", "eq", x.h.id]], campos: filaHisopado(l, x.eq, x.h, x.intento), ref });
  if (!nueva) await st.encolarOperacion({ tipo: "updateWhere", lista: "limpiezasEq", where: [["Title", "eq", l.id]], campos: cabecera(l), ref });
}

const hisopadoDeSP = (h) => ({ id: h.Title, grupo: h.Grupo || "", hora: h.Hora, valor: h.LecturaRLU ?? null, resultado: h.Resultado, recomendacion: h.Recomendacion || null, observacion: h.Observacion || null, analista: h.Analista || "", correo: h.CorreoAnalista || "" });

function equipoDeHisopado(l, h) {
  let eq = l.equipos.find((e) => e.id === h.EquipoId);
  if (!eq) {
    const area = CONFIG.limpieza.areas.find((a) => a.nombre === h.Area)?.id || String(h.EquipoId || "").split(":")[0] || "otros";
    l.equipos.push((eq = nuevoEquipo(area, h.Equipo)));
    eq.id = h.EquipoId;
  }
  return eq;
}

function desdeSP(c, hs) {
  const j = parseJSON(c.Equipos, {});
  const lista = Array.isArray(j) ? j : j.equipos || [];
  // Formato anterior (26–27/11/2026): lista simple sin área ni personas por equipo.
  if (Array.isArray(j)) {
    const personas = String(c.Personas || "").split(",").map((s) => s.trim()).filter(Boolean);
    for (const e of lista) Object.assign(e, { area: "otros", personas, inicio: c.Inicio || null });
  }
  const l = {
    id: c.Title,
    dia: c.Dia,
    of: c.OrdenFabricacion || "",
    codigo: c.CodigoProducto || "",
    producto: c.Producto || "",
    cliente: c.Cliente || "",
    tipo: c.Tipo || "Cambio de sabor",
    origen: j.origen || "",
    areas: j.areas || [...new Set(lista.map((e) => e.area))],
    zonas: j.zonas || {},
    supervisor1: c.Supervisor1 || "",
    supervisor2: c.Supervisor2 || "",
    lote: c.Lote || "",
    anulada: c.Estado === "Anulado",
    asignadoPor: c.AsignadoPor || "",
    correo: c.CorreoAsignador || "",
    cambios: parseJSON(c.Cambios, []),
    equipos: lista.map((e) => ({ id: e.id, nombre: e.nombre, area: e.area || "otros", personas: e.personas || [], inicio: e.inicio || null, piezas: e.piezas || null, hisopados: [] })),
  };
  for (const h of hs.filter((x) => x.LimpiezaId === c.Title).sort((a, b) => String(a.Hora).localeCompare(String(b.Hora)))) equipoDeHisopado(l, h).hisopados.push(hisopadoDeSP(h));
  return recalcular(l);
}

// Lo pendiente de subir manda sobre lo leído, pero los hisopados que otro
// equipo ya subió se suman: nunca se pierde uno.
function unirHisopados(l, hs) {
  for (const h of hs.filter((x) => x.LimpiezaId === l.id)) {
    if (l.equipos.some((e) => e.hisopados.some((x) => x.id === h.Title))) continue;
    const eq = equipoDeHisopado(l, h);
    eq.hisopados.push(hisopadoDeSP(h));
    eq.hisopados.sort((a, b) => String(a.hora).localeCompare(String(b.hora)));
  }
  return recalcular(l);
}

async function pendientesIds() {
  return new Set((await st.operacionesPendientes()).filter((o) => o.lista === "limpiezasEq" || o.lista === "hisopadosEq").map((o) => o.ref));
}

async function refrescarRango(desde, hasta) {
  const api = st.getApi();
  try {
    const rango = [["Dia", "ge", desde], ["Dia", "le", hasta]];
    const [cabs, hs] = await Promise.all([api.items("limpiezasEq", { where: rango, top: 5000 }), api.items("hisopadosEq", { where: rango, top: 5000 })]);
    const pend = await pendientesIds();
    const local = await todas();
    const remotos = new Set(cabs.map((c) => c.Title));
    for (const c of cabs) local[c.Title] = pend.has(c.Title) && local[c.Title] ? unirHisopados(local[c.Title], hs) : desdeSP(c, hs);
    for (const [id, l] of Object.entries(local)) if (l.dia >= desde && l.dia <= hasta && !remotos.has(id) && !pend.has(id)) delete local[id];
    await kv.set(K, local);
    return null;
  } catch (e) {
    console.warn("Liberación de equipos:", e);
    return e.status === 403 || e.status === 401 ? "Sin permiso en las listas de Liberación de equipos: se muestra lo guardado en este equipo." : "Sin conexión con SharePoint: se muestra lo guardado en este equipo.";
  }
}

async function refrescarUna(id) {
  const api = st.getApi();
  try {
    const [c] = await api.items("limpiezasEq", { where: [["Title", "eq", id]], top: 1 });
    if (!c) return;
    const hs = await api.items("hisopadosEq", { where: [["LimpiezaId", "eq", id]], top: 500 });
    const local = await todas();
    local[id] = (await pendientesIds()).has(id) && local[id] ? unirHisopados(local[id], hs) : desdeSP(c, hs);
    await kv.set(K, local);
  } catch (e) {
    console.warn("Liberación de equipos:", e);
  }
}

// Última liberación del mismo producto (para predefinir sus equipos).
async function liberacionPrevia(codigo) {
  if (!codigo) return null;
  const locales = Object.values(await todas()).filter((l) => l.codigo === codigo && !l.anulada && l.equipos.length).sort((a, b) => String(b.dia).localeCompare(String(a.dia)));
  try {
    const [c] = await st.getApi().items("limpiezasEq", { where: [["CodigoProducto", "eq", codigo]], orderby: "ID desc", top: 1 });
    if (c && c.Estado !== "Anulado") {
      const r = desdeSP(c, []);
      if (r.equipos.length && (!locales[0] || r.dia >= locales[0].dia)) return r;
    }
  } catch (e) {
    console.warn("Liberación previa:", e);
  }
  return locales[0] || null;
}

let errorLectura = null;
async function limpiezasRango(desde, hasta, { remoto = true } = {}) {
  if (remoto) errorLectura = await refrescarRango(desde, hasta);
  const local = Object.values(await todas());
  for (const l of local)
    for (const e of l.equipos)
      if (!areas().find((a) => a.id === e.area)?.equipos.some((n) => sinTildes(n) === sinTildes(e.nombre)) && CONFIG.limpieza.areas.some((a) => a.id === e.area)) vistos.push({ area: e.area, nombre: e.nombre });
  return local.filter((l) => !l.anulada && l.dia >= desde && l.dia <= hasta).sort((a, b) => String(a.inicio || a.creado || "").localeCompare(String(b.inicio || b.creado || "")));
}
async function getLimpieza(id) {
  await refrescarUna(id);
  return (await todas())[id] || null;
}

// Personas que marcaron hoy en Hub Asistencia (RegistrosAsistencia, solo
// lectura). La lista pasa de 5.000 y Jornada no está indexada: se leen las
// últimas por ID y se filtra el día aquí. En planta = última marcación ≠ Salida.
async function personasDelDia(dia) {
  const api = st.getApi();
  if (CONFIG.useMock) await (await import("./mock.js")).sembrarAsistencia(dia);
  try {
    const rows = (await api.items("asistencia", { orderby: "ID desc", select: ["ID", "EmpleadoID", "Nombre", "Accion", "FechaHora", "Jornada"], top: 800 })).filter((r) => r.Jornada === dia);
    const por = new Map();
    for (const r of rows.sort((a, b) => String(a.FechaHora).localeCompare(String(b.FechaHora)))) {
      const nombre = String(r.Nombre || "").trim().replace(/\s+/g, " ");
      if (!nombre) continue;
      const k = r.EmpleadoID || nombre;
      const p = por.get(k) || { id: r.EmpleadoID || "", nombre, ingreso: null, ultima: null };
      if (r.Accion === "Ingreso" && !p.ingreso) p.ingreso = r.FechaHora;
      p.ultima = r.Accion;
      por.set(k, p);
    }
    const lista = [...por.values()].map((p) => ({ ...p, enPlanta: p.ultima !== "Salida" })).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
    await kv.set("cache:asistencia:" + dia, lista);
    return { lista };
  } catch (e) {
    console.warn("Asistencia:", e);
    return {
      lista: (await kv.get("cache:asistencia:" + dia, [])) || [],
      error: e.status === 403 || e.status === 401 ? "Esta cuenta no tiene permiso para leer la asistencia (lista RegistrosAsistencia). Puedes escribir los nombres." : "No se pudo leer la asistencia de hoy. Puedes escribir los nombres.",
    };
  }
}

// ======================= pantallas =======================

export function render(vista, resto) {
  if (resto[0] === "l" && resto[1]) return detalle(vista, decodeURIComponent(resto[1]));
  if (resto[0] === "registro") return registro(vista);
  const dia = /^\d{4}-\d{2}-\d{2}$/.test(resto[0] || "") ? resto[0] : st.hoyISO();
  return tablero(vista, dia);
}

// ---------------- tablero del día ----------------

async function tablero(vista, dia) {
  const fecha = el("input", { type: "date", class: "dias", value: dia, max: st.sumarDias(st.hoyISO(), 2) });
  fecha.addEventListener("change", () => fecha.value && (location.hash = `#/equipos/${fecha.value}`));
  const kpis = el("div", { class: "hist-kpis" });
  const lista = el("div", { class: "eq-lista" }, el("div", { class: "cargando" }, "Cargando órdenes del día…"));
  const avisos = el("div");
  poner(vista,
    el("div", { class: "cab" }, [
      el("div", {}, [el("h1", { class: "titulo" }, "Liberación de equipos"), el("p", { class: "sub" }, `Áreas, equipos y mediciones · ${dia === st.hoyISO() ? "hoy, " : ""}${st.fmtDia(dia)}`)]),
      el("div", { class: "cab-botones" }, [fecha, el("a", { class: "btn btn-sec", href: "#/equipos/registro" }, "📋 Registro")]),
    ]),
    avisos,
    kpis,
    lista
  );

  const [datosOF, limpiezas] = await Promise.all([st.cargarOF(), limpiezasRango(dia, dia)]);
  if (datosOF.error) poner(avisos, el("div", { class: "aviso" }, datosOF.error));
  if (errorLectura) poner(avisos, el("div", { class: "aviso" }, errorLectura));
  pintarKpis(kpis, limpiezas);

  const rutaProducto = {};
  for (const o of datosOF.ofs || []) if (o.centros?.length && !rutaProducto[o.codigo]) rutaProducto[o.codigo] = o.centros;
  const ofs = (datosOF.ofs || [])
    .filter((o) => o.fecha === dia)
    .map((o) => {
      const centros = o.centros?.length ? o.centros : rutaProducto[o.codigo] || [];
      // Encartonado y similares: la ruta no tiene limpieza ni áreas de proceso.
      const requiere = !centros.length || centros.some((c) => sinTildes(c) === "LIMPIEZA") || areasDeRuta(centros).length > 0;
      return { ...o, centrosRuta: centros, requiere };
    })
    .sort((a, b) => String(a.inicio || "").localeCompare(String(b.inicio || "")) || a.of.localeCompare(b.of));

  clear(lista);
  const usadas = new Set();
  for (const o of ofs.filter((x) => x.requiere)) {
    const ls = limpiezas.filter((l) => l.of === o.of);
    ls.forEach((l) => usadas.add(l.id));
    lista.appendChild(tarjeta(o, ls));
  }
  for (const l of limpiezas.filter((x) => !usadas.has(x.id))) lista.appendChild(tarjeta(null, [l]));
  if (!lista.children.length) lista.appendChild(el("div", { class: "vacio chico" }, "No hay órdenes de fabricación con limpieza para este día."));

  const otras = ofs.filter((o) => !o.requiere);
  poner(vista,
    el("div", { class: "fila-botones izq" }, [el("button", { class: "btn btn-sec", onclick: () => abrirLiberacion(null, dia, limpiezas) }, "+ Otra liberación (sin OF)")]),
    otras.length
      ? el("details", { class: "eq-otras" }, [
          el("summary", {}, `${otras.length} orden${otras.length > 1 ? "es" : ""} sin limpieza de equipos (encartonado, etc.)`),
          el("ul", {}, otras.map((o) => el("li", {}, `${o.producto} · ${o.of}${o.centrosRuta.length ? ` · ${o.centrosRuta.join(", ")}` : ""}`))),
        ])
      : null
  );

  function tarjeta(o, ls) {
    const l = ls[ls.length - 1] || null;
    const card = el("article", { class: "eq-card" });
    const meta = [o?.cliente || l?.cliente, o?.of || l?.of || "Sin OF", o?.inicio ? `plan ${st.fmtHora(o.inicio)}` : null].filter(Boolean).join(" · ");
    poner(card, el("div", { class: "eq-card-cab" }, [
      el("div", {}, [el("strong", { class: "eq-prod" }, o?.producto || l?.producto || ""), el("small", { class: "eq-meta" }, meta)]),
      l ? el("span", { class: `eq-tipo ${l.tipo === "Arranque" ? "arranque" : ""}` }, l.tipo) : null,
    ]));
    if (!l) {
      card.classList.add("libre");
      const pl = plantillaDe(o);
      const ar = areasDeRuta(o.centrosRuta);
      poner(card,
        el("div", { class: "eq-sug" }, [ar.length ? `Áreas: ${ar.map(nombreArea).join(", ")}` : "Sin ruta en Odoo", pl ? ` · plantilla ${pl === "MERICA" ? "Mérica" : "Goya"}` : ""].join("")),
        el("div", { class: "fila-botones izq" }, [el("button", { class: "btn btn-verde", onclick: (e) => abrirLiberacion(o, dia, limpiezas, e.currentTarget) }, "Liberar equipos")])
      );
      return card;
    }
    const r = resumen(l);
    card.classList.add(l.liberacion ? "liberada" : "en-curso");
    card.addEventListener("click", () => (location.hash = `#/equipos/l/${encodeURIComponent(l.id)}`));
    const porArea = l.areas.map((a) => {
      const eqs = l.equipos.filter((e) => e.area === a);
      const ok = eqs.filter((e) => estadoEquipo(e).clave === "ok").length;
      return `${nombreArea(a)} ${eqs.length && ok === eqs.length ? "✓" : `${ok}/${eqs.length}`}`;
    });
    poner(card,
      el("div", { class: "eq-personas" }, personasDe(l).length ? `🧽 ${personasDe(l).join(", ")}` : "🧽 Sin personas asignadas"),
      l.liberacion
        ? el("div", { class: "eq-estado ok" }, [
            el("b", {}, `✓ Liberado ${st.fmtHora(l.liberacion)}`),
            el("span", {}, `${fmtDurCorta(r.duracion)} · ${r.realizados} medición${r.realizados !== 1 ? "es" : ""}`),
            registroCompleto(l) ? el("span", {}, "Registro completo ✓") : el("span", { class: "texto-rojo" }, "Registro pendiente: zonas o control de piezas"),
          ])
        : el("div", { class: "eq-estado curso" }, [
            el("b", {}, l.inicio ? `Limpiando desde ${st.fmtHora(l.inicio)}` : "Por asignar personas"),
            el("span", {}, porArea.join(" · ")),
            el("div", { class: "avance-barra" }, el("div", { class: "avance-fill", style: `width:${r.total ? Math.round((100 * r.liberados) / r.total) : 0}%` })),
          ])
    );
    return card;
  }
}

function pintarKpis(nodo, limpiezas) {
  const k = indicadoresDia(limpiezas);
  clear(nodo);
  const kpi = (v, t, clase = "") => el("div", { class: `hist-kpi ${clase}` }, [el("b", {}, String(v)), el("span", {}, t)]);
  poner(nodo,
    kpi(k.realizados, "Hisopados realizados"),
    kpi(k.aprobados, "Hisopados aprobados", k.realizados > k.aprobados ? "ambar" : ""),
    kpi(textoArranque(k), k.corte ? `Tiempo para arranque de planta · ${st.fmtHora(k.inicioArranque)} → ${st.fmtHora(k.corte)}` : "Tiempo para arranque de planta", k.arranqueEnCurso ? "ambar" : ""),
    kpi(k.estado, "Estado del registro", k.estado === "Pendiente" ? "ambar" : ""),
    kpi(fmtDur(k.cambio), `Tiempo de cambio de sabor${k.cambios > 1 ? ` (${k.cambios})` : ""}`)
  );
}

// Abre (crea) la liberación del producto con sus equipos predefinidos.
async function abrirLiberacion(of, dia, limpiezasDia, boton) {
  let desc = "";
  if (!of) {
    desc = await pedirTexto("Otra liberación (sin OF)", "¿Qué se libera? (producto o motivo)");
    if (!desc) return;
  }
  if (boton) boton.disabled = true;
  const previa = of ? await liberacionPrevia(of.codigo) : null;
  const ini = equiposIniciales(of, previa);
  const u = st.getUsuario();
  const sup = (await kv.get("equipos:supervisores", null)) || {};
  const lote = of ? await loteDeOF(of) : "";
  const l = {
    id: nuevoId("LE"),
    dia,
    of: of?.of || "",
    codigo: of?.codigo || "",
    producto: of ? of.producto : desc,
    cliente: of?.cliente || "",
    tipo: tipoSugerido(limpiezasDia),
    origen: ini.origen,
    areas: ini.areas,
    zonas: {},
    supervisor1: sup.s1 || "",
    supervisor2: sup.s2 || "",
    lote,
    inicio: null,
    liberacion: null,
    asignadoPor: u.nombre,
    correo: u.correo,
    creado: new Date().toISOString(),
    equipos: ini.equipos,
    cambios: [{ hora: new Date().toISOString(), por: u.nombre, texto: `Abrió la liberación · ${ini.origen}` }],
  };
  await persistir(l, { nueva: true });
  location.hash = `#/equipos/l/${encodeURIComponent(l.id)}`;
}

function pedirTexto(titulo, placeholder) {
  return new Promise((resolve) => {
    let r = "";
    const input = el("input", { type: "text", class: "obs", placeholder });
    const btn = el("button", { class: "btn btn-verde btn-xl" }, "Continuar");
    const h = hoja(titulo, [input, el("div", { style: "height:12px" }), btn], { ancho: 460, onCerrar: () => resolve(r) });
    const ok = () => {
      if (!input.value.trim()) return toast("Escribe la descripción.", "err");
      r = input.value.trim();
      h.cerrar();
    };
    btn.addEventListener("click", ok);
    input.addEventListener("keydown", (e) => e.key === "Enter" && (e.preventDefault(), ok()));
    setTimeout(() => input.focus(), 60);
  });
}

// Equipos marcados, arriba de cada ventana: etiquetas si son pocos, una línea por área si son muchos.
function listaEquipos(eqs) {
  if (eqs.length <= 4) return el("div", { class: "eq-med-eqs" }, eqs.map((e) => el("span", { class: "chip" }, `${e.nombre} · ${nombreArea(e.area)}`)));
  const porArea = [...new Set(eqs.map((e) => e.area))].map((a) => `${nombreArea(a)}: ${eqs.filter((e) => e.area === a).map((e) => e.nombre).join(", ")}`);
  return el("div", { class: "eq-med-res" }, [el("b", {}, `${eqs.length} equipos · `), porArea.join(" · ")]);
}

// ---------- operadores (Odoo hr.employee, puesto OPERADOR DE PRODUCCIÓN) ----------

const tituloNombre = (t) => t.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
// Odoo guarda "APELLIDO APELLIDO NOMBRE NOMBRE": orden por apellido = orden del nombre.
function persona(o) {
  const t = o.nombre.trim().split(/\s+/);
  const ap = t.length >= 3 ? t.slice(0, 2) : t.slice(0, 1);
  const no = t.length >= 3 ? t.slice(2) : t.slice(1);
  return {
    ...o,
    apellidos: tituloNombre(ap.join(" ")),
    nombres: tituloNombre(no.join(" ")),
    corto: tituloNombre(`${no[0] || ""} ${ap[0]}`).trim(), // lo que se guarda: "Jorge Pumalpa"
    tokens: new Set(sinTildes(o.nombre).split(" ")),
  };
}
let operadores = null;
async function listaOperadores() {
  if (!operadores) operadores = (await st.cargarOperadores()).map(persona).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  return operadores;
}
const operadorDe = (corto) => (operadores || []).find((o) => o.corto === corto || o.nombre === corto) || null;
// La asistencia guarda el nombre de otra lista (Empleados): coincide si todas las
// palabras de uno están en el otro (sin tildes, en cualquier orden).
function coincide(op, nombreAsistencia) {
  const t = new Set(sinTildes(nombreAsistencia).split(" ").filter(Boolean));
  if (t.size < 2) return false;
  return [...t].every((x) => op.tokens.has(x)) || [...op.tokens].every((x) => t.has(x));
}
const COLORES = ["#849e4d", "#3a63c4", "#b6791a", "#5f7a2e", "#8a4fa3", "#b3261e", "#2f7f86"];
function avatar(p, clase = "") {
  if (p?.foto) return el("img", { class: `eq-av ${clase}`, src: p.foto, alt: "" });
  const nombre = p?.corto || p?.nombre || "?";
  const ini = nombre.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join("").toUpperCase();
  const color = COLORES[[...nombre].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORES.length];
  return el("span", { class: `eq-av ini ${clase}`, style: `background:${color}` }, ini);
}

// Selector: operadores de producción en orden por apellido, con foto; marca
// quién registró ingreso hoy en Hub Asistencia. "Solo en planta" filtra.
function selectorPersonas(dia, iniciales = [], { alCambiar = () => {} } = {}) {
  let elegidas = iniciales instanceof Set ? iniciales : new Set(iniciales);
  const buscar = el("input", { type: "search", class: "obs eq-buscar", placeholder: "Buscar por apellido o nombre…" });
  const filtro = el("div", { class: "opts" });
  const grilla = el("div", { class: "eq-ops" }, el("small", { class: "nota" }, "Cargando operadores…"));
  const resumenSel = el("div", { class: "eq-sel-res" });
  const aviso = el("div");
  const otro = el("input", { type: "text", class: "obs", placeholder: "Otra persona (escribir el nombre)" });
  const agregarOtro = el("button", { class: "btn btn-sec btn-sm", type: "button" }, "Agregar");
  let gente = [];
  let soloPlanta = false;
  const pintar = () => {
    clear(grilla);
    clear(filtro);
    const enPlanta = gente.filter((p) => p.enPlanta).length;
    for (const [v, t] of [[false, `Todos (${gente.length})`], [true, `Solo en planta hoy (${enPlanta})`]])
      filtro.appendChild(el("button", { type: "button", class: `opt ${soloPlanta === v ? "on ok" : ""}`, onclick: () => ((soloPlanta = v), pintar()) }, t));
    const q = sinTildes(buscar.value);
    const extra = [...elegidas].filter((n) => !gente.some((p) => p.corto === n)).map((n) => persona({ id: n, nombre: n, foto: "" })).map((p) => ({ ...p, corto: p.nombre, apellidos: p.nombre, nombres: "", enPlanta: true, manual: true }));
    const visibles = [...extra, ...gente].filter((p) => (!soloPlanta || p.enPlanta || elegidas.has(p.corto)) && (!q || sinTildes(`${p.nombre} ${p.corto}`).includes(q)));
    if (!visibles.length) grilla.appendChild(el("small", { class: "nota" }, gente.length ? "Nadie coincide." : "No se pudo cargar la lista de operadores: escribe el nombre abajo."));
    for (const p of visibles) {
      const on = elegidas.has(p.corto);
      grilla.appendChild(
        el("button", { type: "button", class: `eq-op ${on ? "on" : ""} ${p.enPlanta ? "" : "fuera"}`, onclick: () => (on ? elegidas.delete(p.corto) : elegidas.add(p.corto), pintar(), alCambiar()) }, [
          avatar(p),
          el("span", { class: "eq-op-txt" }, [el("b", {}, p.apellidos), el("small", {}, p.nombres), el("small", { class: `eq-op-est ${p.enPlanta ? "si" : ""}` }, p.manual ? "agregado" : p.enPlanta ? `● en planta${p.ingreso ? ` desde ${st.fmtHora(p.ingreso)}` : ""}` : "sin marcación hoy")]),
          on ? el("span", { class: "eq-op-check" }, "✓") : null,
        ])
      );
    }
    clear(resumenSel);
    if (elegidas.size) resumenSel.append(el("b", {}, `${elegidas.size} elegida${elegidas.size > 1 ? "s" : ""}: `), [...elegidas].join(", "));
  };
  const sumar = () => {
    const n = tituloNombre(otro.value.trim().replace(/\s+/g, " "));
    if (!n) return;
    elegidas.add(n);
    otro.value = "";
    pintar();
    alCambiar();
  };
  agregarOtro.addEventListener("click", sumar);
  otro.addEventListener("keydown", (e) => e.key === "Enter" && (e.preventDefault(), sumar()));
  buscar.addEventListener("input", pintar);
  Promise.all([listaOperadores(), personasDelDia(dia)]).then(([ops, asis]) => {
    const presentes = asis.lista.filter((a) => a.enPlanta);
    gente = ops.map((o) => {
      const a = presentes.find((x) => coincide(o, x.nombre)) || null;
      return { ...o, enPlanta: !!a, ingreso: a?.ingreso || null };
    });
    soloPlanta = false;
    if (asis.error) aviso.appendChild(el("div", { class: "aviso" }, asis.error));
    pintar();
  });
  return {
    nodo: el("div", {}, [aviso, el("div", { class: "eq-sel-filtros" }, [buscar, filtro]), resumenSel, grilla, el("div", { class: "eq-otro" }, [otro, agregarOtro])]),
    valor: () => [...elegidas],
    // Cambia el conjunto que se está editando (otro equipo).
    usar: (conjunto) => {
      elegidas = conjunto;
      pintar();
    },
  };
}

// ---------------- pantalla del producto ----------------

async function detalle(vista, id) {
  const l = await getLimpieza(id);
  if (!l) {
    poner(vista, el("a", { class: "volver", href: "#/equipos" }, "← Liberación de equipos"), el("div", { class: "vacio" }, "No se encontró esa liberación."));
    return;
  }
  const sel = new Set();
  let sugerida = null; // acción que la guía sugiere para los equipos marcados
  const cuerpo = el("div");
  const barra = el("div", { class: "eq-barra-sel" });
  poner(vista, el("a", { class: "volver", href: `#/equipos/${l.dia}` }, "← Liberación de equipos"), cuerpo, barra);

  const reloj = setInterval(() => {
    if (!document.body.contains(cuerpo)) return clearInterval(reloj);
    const t = cuerpo.querySelector("[data-transcurrido]");
    if (t && l.inicio && !l.liberacion) t.textContent = fmtDurCorta(Date.now() - Date.parse(l.inicio));
  }, 30000);

  const usuario = () => st.getUsuario().nombre;
  // Analista responsable (la cuenta de Calidad es compartida): se recuerda en este equipo.
  let analista = (await kv.get("equipos:analista", "")) || "";
  const quien = () => analista || usuario();
  const cambio = (texto) => l.cambios.push({ hora: new Date().toISOString(), por: quien(), texto });
  const elegidos = () => l.equipos.filter((e) => sel.has(e.id));
  await listaOperadores().catch(() => []);
  pintar();

  function pintar() {
    for (const k of [...sel]) if (!l.equipos.some((e) => e.id === k)) sel.delete(k);
    clear(cuerpo);
    const r = resumen(l);
    const opsTipo = el("div", { class: "opts" }, TIPOS.map((t) =>
      el("button", { type: "button", class: `opt ${t === l.tipo ? "on ok" : ""}`, onclick: async () => {
        if (t === l.tipo) return;
        cambio(`Tipo: ${l.tipo} → ${t}`);
        l.tipo = t;
        await persistir(l);
        pintar();
      } }, t)
    ));
    poner(cuerpo,
      el("div", { class: "cab eq-det-cab" }, [
        el("div", {}, [el("h1", { class: "titulo eq-det-prod" }, l.producto), el("p", { class: "sub" }, [l.cliente, l.of || "Sin OF", st.fmtDia(l.dia)].filter(Boolean).join(" · "))]),
        opsTipo,
      ]),
      el("div", { class: "eq-datos" }, [
        dato("Inicio (automático)", l.inicio ? st.fmtHora(l.inicio) : "—"),
        l.liberacion ? dato("Liberación", st.fmtHora(l.liberacion)) : dato("Tiempo transcurrido", el("span", { "data-transcurrido": "" }, l.inicio ? fmtDurCorta(Date.now() - Date.parse(l.inicio)) : "—")),
        l.liberacion ? dato("Tiempo de limpieza", fmtDur(r.duracion)) : dato("Equipos liberados", `${r.liberados} de ${r.total}`),
        dato("Mediciones", `${r.realizados} (${r.hisopadosOk} liberadas)`),
      ]),
      datosHoja(),
      l.liberacion
        ? el("div", { class: "estado estado-verde eq-banner" }, `✓ Equipos liberados a las ${st.fmtHora(l.liberacion)}`)
        : guia(),
      (() => {
        if (!l.liberacion) return null; // mientras se trabaja, la guía ya dice qué falta
        const pend = pendientesRegistro(l);
        return pend.length
          ? el("div", { class: "eq-pend" }, [el("b", {}, "Para completar el registro falta: "), pend.join(" · ")])
          : el("div", { class: "estado estado-verde eq-banner" }, "✓ Registro completo (equipos, zonas y control de piezas)");
      })(),
      ...l.areas.map(bloqueArea),
      agregarArea(),
      historial(),
      !l.equipos.some((e) => e.hisopados.length || e.personas.length) ? el("div", { class: "fila-botones izq" }, [el("button", { class: "btn btn-sec rojo", onclick: anular }, "Anular esta liberación")]) : null
    );
    pintarBarra();
  }

  // Cabecera de la hoja P.PRO.01: semana, lote, supervisores y analista responsable.
  function datosHoja() {
    const lote = el("input", { type: "text", class: "obs eq-inp", value: l.lote || "", placeholder: "Lote" });
    lote.addEventListener("change", async () => {
      const v = lote.value.trim().replace(/\s+/g, " ");
      if (v === (l.lote || "")) return;
      cambio(`Lote: ${l.lote || "—"} → ${v || "—"}`);
      l.lote = v;
      await persistir(l);
    });
    const selSup = (k) => {
      const ops = [...new Set([...CONFIG.limpieza.supervisores, l[k]].filter(Boolean))];
      const s = el("select", { class: "dias" }, [el("option", { value: "" }, "—"), ...ops.map((n) => el("option", { value: n }, n)), el("option", { value: OTRO }, "✎ Otro…")]);
      s.value = l[k] || "";
      s.addEventListener("change", async () => {
        let v = s.value;
        if (v === OTRO) v = await pedirTexto("Supervisor", "Nombre del supervisor");
        if (v === OTRO || v === (l[k] || "")) return pintar();
        cambio(`${k === "supervisor1" ? "Supervisor 1" : "Supervisor 2"}: ${v || "—"}`);
        l[k] = v;
        await kv.set("equipos:supervisores", { s1: l.supervisor1 || "", s2: l.supervisor2 || "" });
        await persistir(l);
        pintar();
      });
      return s;
    };
    const an = el("select", { class: "dias" }, [el("option", { value: "" }, "Elegir…"), ...CONFIG.responsablesPlanta.filter((n) => !/^producci[oó]n\s*:/i.test(n)).map((n) => el("option", { value: n }, n))]);
    an.value = analista;
    an.addEventListener("change", async () => {
      analista = an.value;
      await kv.set("equipos:analista", analista);
      pintar();
    });
    const c = (t, n) => el("label", { class: "eq-hoja-campo" }, [el("small", {}, t), n]);
    return el("div", { class: "eq-hoja" }, [c("Semana", el("b", {}, String(semanaISO(l.dia)))), c("Lote", lote), c("Supervisor 1", selSup("supervisor1")), c("Supervisor 2", selSup("supervisor2")), c("Analista responsable", an)]);
  }

  function dato(t, v) {
    return el("div", { class: "eq-dato" }, [el("small", {}, t), el("div", {}, [].concat(v).map((x) => (typeof x === "string" ? el("b", {}, x) : x)))]);
  }

  function bloqueArea(a) {
    const eqs = l.equipos.filter((e) => e.area === a);
    const ini = eqs.map((e) => e.inicio).filter(Boolean).sort()[0];
    const okAll = eqs.length && eqs.every((e) => estadoEquipo(e).clave === "ok");
    const fin = okAll ? eqs.map((e) => estadoEquipo(e).ultimo.hora).sort().pop() : null;
    const todosSel = eqs.length && eqs.every((e) => sel.has(e.id));
    const cbArea = el("input", { type: "checkbox", ...(todosSel ? { checked: "" } : {}), ...(eqs.length ? {} : { disabled: "" }) });
    cbArea.addEventListener("change", () => {
      eqs.forEach((e) => (cbArea.checked ? sel.add(e.id) : sel.delete(e.id)));
      pintar();
    });
    const select = el("select", { class: "dias eq-add" }, [
      el("option", { value: "" }, "+ Equipo…"),
      ...(areas().find((x) => x.id === a)?.equipos || []).filter((n) => !eqs.some((e) => sinTildes(e.nombre) === sinTildes(n))).map((n) => el("option", { value: n }, n)),
      el("option", { value: OTRO }, "✎ Otro (escribir)…"),
    ]);
    select.addEventListener("change", async () => {
      let n = select.value;
      if (n === OTRO) n = await pedirEquipoNuevo(a);
      if (!n || eqs.some((e) => sinTildes(e.nombre) === sinTildes(n))) return pintar();
      l.equipos.push(nuevoEquipo(a, n));
      cambio(`Agregó ${n} (${nombreArea(a)})`);
      await persistir(l);
      pintar();
    });
    // Liberación de área: Pisos / Paredes. Toque: sin registrar → ✓ → ✗ → sin registrar.
    const zonas = a === "otros" ? null : el("div", { class: "eq-zonas" }, CONFIG.limpieza.zonas.map((z) => {
      const r = l.zonas?.[a]?.[z];
      const v = r?.v || "";
      return el("button", { type: "button", class: `eq-zona ${v === "✓" ? "ok" : v === "✗" ? "mal" : ""}`, title: r ? `${st.fmtHora(r.hora)} · ${r.por}` : "Tocar para liberar", onclick: async () => {
        const sig = v === "" ? "✓" : v === "✓" ? "✗" : "";
        l.zonas ||= {};
        l.zonas[a] ||= {};
        if (sig) l.zonas[a][z] = { v: sig, hora: new Date().toISOString(), por: quien() };
        else delete l.zonas[a][z];
        cambio(`${nombreArea(a)} · ${z}: ${sig === "✓" ? "liberado" : sig === "✗" ? "no liberado" : "sin registrar"}`);
        await persistir(l);
        pintar();
      } }, `${z} ${v || "·"}`);
    }));
    return el("section", { class: `eq-area ${okAll ? "ok" : ""}` }, [
      el("div", { class: "eq-area-cab" }, [
        el("label", { class: "eq-area-tit" }, [cbArea, el("b", {}, nombreArea(a))]),
        zonas,
        el("small", {}, [ini ? `Arranque ${st.fmtHora(ini)}` : "", fin ? ` · Liberación ${st.fmtHora(fin)}` : ""].join("") || "Sin iniciar"),
      ]),
      eqs.length ? el("div", { class: "eq-filas" }, eqs.map(filaEquipo)) : el("p", { class: "nota" }, "Sin equipos: agrégalos de la lista."),
      select,
    ]);
  }

  function filaEquipo(eq) {
    const e = estadoEquipo(eq);
    const u = e.ultimo;
    const marcado = sel.has(eq.id);
    const fila = el("div", { class: `eq-fila2 ${e.clave} ${marcado ? "sel" : ""}`, role: "button", onclick: () => (marcado ? sel.delete(eq.id) : sel.add(eq.id), pintar()) });
    const estadoTxt =
      e.clave === "ok"
        ? `✓ Liberado · ${fmtURL(u.valor)} · ${st.fmtHora(u.hora)}`
        : e.clave === "rehacer"
          ? `✗ No liberado (${fmtURL(u.valor)} · ${st.fmtHora(u.hora)}) → ${u.recomendacion}`
          : e.clave === "limpiando"
            ? `Limpiando desde ${st.fmtHora(eq.inicio)}`
            : "Sin personas";
    poner(fila,
      el("span", { class: "eq-check2" }, marcado ? "☑" : "☐"),
      el("span", { class: "eq-fila-txt" }, [
        el("b", {}, eq.nombre),
        eq.personas.length ? el("span", { class: "eq-quien" }, [el("span", { class: "eq-avs" }, eq.personas.slice(0, 4).map((n) => avatar(operadorDe(n) || { corto: n }, "mini"))), el("small", {}, eq.personas.join(", "))]) : null,
        el("small", { class: `eq-est ${e.clave}` }, estadoTxt + (eq.hisopados.length > 1 ? ` · intento ${eq.hisopados.length}` : "")),
        eq.area === "otros" ? null : el("small", { class: "eq-piezas" }, [
          "Piezas: ",
          el("span", { class: `pz ${marcaPiezas(eq.piezas?.inicial) === "✗" ? "mal" : eq.piezas?.inicial ? "ok" : ""}` }, `I ${marcaPiezas(eq.piezas?.inicial)}${eq.piezas?.inicial ? ` ${iniciales(eq.piezas.inicial.por)}` : ""}`),
          " · ",
          el("span", { class: `pz ${marcaPiezas(eq.piezas?.final) === "✗" ? "mal" : eq.piezas?.final ? "ok" : ""}` }, `F ${marcaPiezas(eq.piezas?.final)}${eq.piezas?.final ? ` ${iniciales(eq.piezas.final.por)}` : ""}`),
        ]),
      ])
    );
    if (!eq.hisopados.length && !eq.personas.length) {
      const quitar = el("span", { class: "eq-quitar", title: "Quitar este equipo", role: "button" }, "✕");
      quitar.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        l.equipos = l.equipos.filter((x) => x !== eq);
        sel.delete(eq.id);
        cambio(`Quitó ${eq.nombre} (${nombreArea(eq.area)})`);
        await persistir(l);
        pintar();
      });
      fila.appendChild(quitar);
    }
    return fila;
  }

  function agregarArea() {
    const libres = CONFIG.limpieza.areas.filter((a) => !l.areas.includes(a.id));
    if (!libres.length) return null;
    const s = el("select", { class: "dias" }, [el("option", { value: "" }, "+ Agregar área…"), ...libres.map((a) => el("option", { value: a.id }, a.nombre))]);
    s.addEventListener("change", async () => {
      if (!s.value) return;
      l.areas = [...l.areas, s.value].sort((x, y) => ordenArea(x) - ordenArea(y));
      cambio(`Agregó el área ${nombreArea(s.value)}`);
      await persistir(l);
      pintar();
    });
    return el("div", { class: "eq-acciones" }, [s]);
  }

  // Guía de 4 pasos con lo que falta; "Marcar" deja marcados esos equipos y la
  // barra resalta la acción que sigue.
  function pasos() {
    const clave = (e) => estadoEquipo(e).clave;
    const conPiezas = (e) => e.area !== "otros";
    const zonasPend = l.areas.filter((a) => a !== "otros" && CONFIG.limpieza.zonas.some((z) => !ZONA_OK(l.zonas?.[a]?.[z])));
    return [
      { n: 1, t: "Quién limpia", d: "Marca los equipos y en 👥 Personas elige quién limpió CADA uno.", pend: l.equipos.filter((e) => !e.personas.length && clave(e) !== "ok"), accion: "personas", txt: "sin personas" },
      { n: 2, t: "Piezas al desarmar", d: "Con los equipos marcados, 🔩 Piezas → Estado inicial.", pend: l.equipos.filter((e) => conPiezas(e) && !e.piezas?.inicial), accion: "piezas", txt: "sin estado inicial" },
      { n: 3, t: "Medición", d: "Marca TODOS los equipos que tienen la misma lectura y registra el valor una sola vez en 🧪 Medición.", pend: l.equipos.filter((e) => ["limpiando", "rehacer"].includes(clave(e))), accion: "medicion", txt: "por medir", hecho: l.equipos.length > 0 && l.equipos.every((e) => clave(e) === "ok") },
      { n: 4, t: "Cierre", d: `🔩 Piezas → Estado final${zonasPend.length ? `, y toca Pisos/Paredes en ${zonasPend.map(nombreArea).join(", ")}` : ""}.`, pend: l.equipos.filter((e) => conPiezas(e) && clave(e) === "ok" && !e.piezas?.final), accion: "piezas", txt: "sin estado final", extra: zonasPend.length, hecho: registroCompleto(l) },
    ];
  }
  function guia() {
    const ps = pasos();
    for (const p of ps) if (p.hecho === undefined) p.hecho = !p.pend.length;
    const actual = ps.find((p) => !p.hecho) || null;
    return el("div", { class: "eq-guia" }, [
      l.origen ? el("small", { class: "eq-guia-origen" }, l.origen) : null,
      el("div", { class: "eq-pasos" }, ps.map((p) =>
        el("div", { class: `eq-paso ${p === actual ? "actual" : p.hecho ? "hecho" : ""}` }, [
          el("span", { class: "eq-paso-n" }, p.hecho ? "✓" : String(p.n)),
          el("div", {}, [
            el("b", {}, p.t),
            el("small", {}, p.d),
            p.pend.length
              ? el("button", { class: `btn btn-sm ${p === actual ? "btn-azul" : "btn-sec"}`, onclick: () => {
                  sel.clear();
                  p.pend.forEach((e) => sel.add(e.id));
                  sugerida = p.accion;
                  pintar();
                  barra.scrollIntoView({ behavior: "smooth", block: "end" });
                } }, `Marcar los ${p.pend.length} ${p.txt}`)
              : null,
          ]),
        ])
      )),
    ].filter(Boolean));
  }

  // Barra fija con lo que se puede hacer con los equipos marcados.
  function pintarBarra() {
    clear(barra);
    const n = sel.size;
    barra.classList.toggle("activa", n > 0);
    if (!n) {
      sugerida = null;
      if (!l.liberacion || pendientesRegistro(l).length)
        barra.appendChild(el("small", { class: "eq-barra-ayuda" }, "💡 Toca uno o varios equipos para marcarlos. Con varios marcados registras personas, piezas o UNA medición para todos a la vez."));
      return;
    }
    const b = (accion, clase, texto, fn) => el("button", { class: `btn ${clase} ${sugerida === accion ? "sugerido" : ""}`, onclick: fn }, texto);
    poner(barra,
      el("div", { class: "eq-barra-n" }, [el("b", {}, `${n} equipo${n > 1 ? "s" : ""} marcado${n > 1 ? "s" : ""}`), el("small", {}, elegidos().map((e) => e.nombre).join(", "))]),
      b("personas", "btn-azul", "👥 Personas", asignarPersonas),
      b("piezas", "btn-sec", "🔩 Piezas", controlPiezas),
      b("medicion", "btn-verde", n > 1 ? `🧪 Una medición para los ${n}` : "🧪 Medición", medicion),
      el("button", { class: "btn btn-sec btn-sm", onclick: () => (sel.clear(), pintar()) }, "Quitar marca")
    );
  }

  // Personas POR EQUIPO: arriba los equipos marcados (pestañas); las personas
  // que se tocan van solo al equipo activo. "Mismas que <anterior>" copia a
  // propósito, nunca se aplica a todos sin que lo pidan.
  function asignarPersonas() {
    const eqs = elegidos();
    const corto = (n) => operadorDe(n)?.corto || n; // registros viejos guardaron el nombre completo
    const mapa = new Map(eqs.map((e) => [e.id, new Set(e.personas.map(corto))]));
    let i = 0;
    const tabs = el("div", { class: "eq-tabs" });
    const nav = el("div", { class: "eq-tab-nav" });
    const titulo = el("div", { class: "eq-tab-tit" });
    const selector = selectorPersonas(l.dia, mapa.get(eqs[0].id), { alCambiar: () => (pintarTabs(), pintarNav()) });
    const ir = (k) => {
      i = k;
      selector.usar(mapa.get(eqs[i].id));
      pintarTabs();
      pintarNav();
    };
    function pintarTabs() {
      clear(tabs);
      eqs.forEach((e, k) => {
        const n = mapa.get(e.id).size;
        tabs.appendChild(el("button", { type: "button", class: `eq-tab ${k === i ? "on" : ""} ${n ? "lleno" : ""}`, onclick: () => ir(k) }, [el("b", {}, e.nombre), el("small", {}, n ? `${n} persona${n > 1 ? "s" : ""}` : "sin personas")]));
      });
    }
    function pintarNav() {
      clear(titulo);
      titulo.append("Personas para ", el("b", {}, `${eqs[i].nombre} · ${nombreArea(eqs[i].area)}`), eqs.length > 1 ? ` (${i + 1} de ${eqs.length})` : "");
      clear(nav);
      const prev = i > 0 ? eqs[i - 1] : null;
      if (prev && mapa.get(prev.id).size)
        nav.appendChild(el("button", { type: "button", class: "btn btn-sec btn-sm", onclick: () => (mapa.set(eqs[i].id, new Set(mapa.get(prev.id))), ir(i)) }, `Mismas que ${prev.nombre}`));
      if (i < eqs.length - 1) nav.appendChild(el("button", { type: "button", class: "btn btn-azul btn-sm", onclick: () => ir(i + 1) }, `Siguiente: ${eqs[i + 1].nombre} →`));
    }
    pintarTabs();
    pintarNav();
    const btn = el("button", { class: "btn btn-verde btn-xl" }, "Guardar");
    const h = hoja(
      "¿Quién limpió cada equipo?",
      [
        eqs.length > 1 ? el("p", { class: "nota" }, "Toca un equipo y elige sus personas; cada equipo tiene las suyas. La hora de inicio de cada equipo se registra con su primera asignación.") : el("p", { class: "nota" }, "La hora de inicio se registra con la primera asignación."),
        eqs.length > 1 ? tabs : null,
        titulo,
        selector.nodo,
        nav,
        el("div", { style: "height:10px" }),
        btn,
      ].filter(Boolean),
      { ancho: 760 }
    );
    btn.addEventListener("click", async () => {
      const ahora = new Date().toISOString();
      const cambios = [];
      for (const e of eqs) {
        const nuevas = [...mapa.get(e.id)];
        if (nuevas.join("|") === e.personas.join("|")) continue;
        cambios.push(`${e.nombre}: ${nuevas.length ? nuevas.join(", ") : "sin personas"}`);
        e.personas = nuevas;
        if (nuevas.length && !e.inicio) e.inicio = ahora;
      }
      if (!cambios.length) return h.cerrar();
      const sinNadie = eqs.filter((e) => !e.personas.length);
      cambio(`Personas · ${cambios.join(" · ")}`);
      await persistir(l);
      sel.clear();
      h.cerrar();
      toast(sinNadie.length ? `Guardado · faltan personas en ${sinNadie.map((e) => e.nombre).join(", ")}` : "Personas guardadas");
      pintar();
    });
  }

  // Control de piezas y materiales (estado inicial / final) para los equipos marcados.
  async function controlPiezas() {
    const eqs = elegidos().filter((e) => e.area !== "otros");
    if (!eqs.length) return toast("Esos equipos no llevan control de piezas.", "err");
    const memoria = (await kv.get("equipos:piezas", {})) || {};
    let etapa = eqs.some((e) => !e.piezas?.inicial) ? "inicial" : "final";
    let valores = {};
    const precargar = () => {
      const e0 = eqs[0];
      const base = e0.piezas?.[etapa]?.v || (etapa === "final" ? e0.piezas?.inicial?.v : null) || memoria[e0.id] || {};
      valores = Object.fromEntries(CONFIG.limpieza.piezas.map((p) => [p.k, base[p.k] || "—"]));
    };
    precargar();
    const seg = el("div", { class: "opts" });
    const tabla = el("div", { class: "eq-pz-tabla" });
    const corr = el("input", { type: "text", class: "obs", placeholder: "Correcciones (opcional)" });
    const pintarSeg = () => {
      clear(seg);
      for (const [k, t] of [["inicial", "Estado inicial"], ["final", "Estado final"]])
        seg.appendChild(el("button", { type: "button", class: `opt ${k === etapa ? "on ok" : ""}`, onclick: () => ((etapa = k), precargar(), pintarSeg(), pintarTabla()) }, t));
    };
    const pintarTabla = () => {
      clear(tabla);
      for (const p of CONFIG.limpieza.piezas)
        tabla.appendChild(el("div", { class: "eq-pz-fila" }, [
          el("span", {}, p.t),
          el("div", { class: "opts" }, [["✓", "ok", "Bien"], ["✗", "mal", "Novedad"], ["—", "na", "No aplica"]].map(([v, c, t]) =>
            el("button", { type: "button", class: `opt ${valores[p.k] === v ? `on ${c}` : ""}`, title: t, onclick: () => ((valores[p.k] = v), pintarTabla()) }, v)
          )),
        ]));
    };
    pintarSeg();
    pintarTabla();
    const btn = el("button", { class: "btn btn-verde btn-xl" }, "Guardar");
    const h = hoja("Control de piezas y materiales", [
      listaEquipos(eqs),
      seg,
      el("p", { class: "nota" }, "✓ = pieza completa y en buen estado · ✗ = falta o tiene novedad · — = el equipo no la tiene."),
      tabla,
      corr,
      el("div", { style: "height:10px" }),
      btn,
    ], { ancho: 560 });
    btn.addEventListener("click", async () => {
      if (Object.values(valores).includes("✗") && !corr.value.trim()) return toast("Escribe la corrección para las piezas con novedad.", "err");
      const r = { v: { ...valores }, hora: new Date().toISOString(), por: quien(), correccion: corr.value.trim() || null };
      for (const e of eqs) {
        e.piezas ||= {};
        e.piezas[etapa] = { ...r, v: { ...r.v } };
        if (etapa === "inicial") memoria[e.id] = Object.fromEntries(Object.entries(r.v).map(([k, v]) => [k, v === "✗" ? "✓" : v]));
      }
      await kv.set("equipos:piezas", memoria);
      cambio(`Piezas ${etapa}: ${eqs.map((e) => e.nombre).join(", ")}${r.correccion ? ` · ${r.correccion}` : ""}`);
      await persistir(l);
      sel.clear();
      h.cerrar();
      toast(`Piezas · estado ${etapa} registrado`);
      pintar();
    });
  }

  // Medición consolidada para los equipos marcados.
  function medicion() {
    const eqs = elegidos();
    const sinPersonas = eqs.filter((e) => !e.personas.length);
    const lectura = campoNum("Liberación URL (luminómetro)", { sufijo: "URL", paso: "1" });
    const obs = el("textarea", { class: "obs", rows: "2", placeholder: "Observación (opcional)" });
    let rec = null;
    const chips = el("div", { class: "chips-motivo" });
    const otroTxt = el("input", { type: "text", class: "obs hidden", placeholder: "Escribe la acción" });
    const pintarChips = () => {
      clear(chips);
      for (const c of [...CONFIG.limpieza.recomendaciones, "Otro"])
        chips.appendChild(el("button", { type: "button", class: `chip-motivo ${rec === c ? "on" : ""}`, onclick: () => ((rec = c), otroTxt.classList.toggle("hidden", c !== "Otro"), c === "Otro" && otroTxt.focus(), pintarChips()) }, c));
    };
    pintarChips();
    const bloqueNo = el("div", { class: "eq-no hidden" }, [el("b", {}, "Acción"), chips, otroTxt, el("button", { class: "btn btn-rojo btn-xl", onclick: () => guardar("No liberado") }, "Guardar · No liberado")]);
    const btnSi = el("button", { class: "btn btn-verde eq-decision", onclick: () => guardar("Liberado") }, "✓ Liberado");
    const btnNo = el("button", { class: "btn eq-decision no", onclick: () => (bloqueNo.classList.remove("hidden"), btnNo.classList.add("on")) }, "✗ No liberado");
    const h = hoja(
      "Medición",
      [
        listaEquipos(eqs),
        sinPersonas.length ? el("div", { class: "aviso" }, `Sin personas asignadas: ${sinPersonas.map((e) => e.nombre).join(", ")}.`) : null,
        el("p", { class: "nota" }, "La lectura es opcional (se puede liberar sin medición). La hora se registra al guardar."),
        lectura.wrap,
        el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "Observación"), obs]),
        el("div", { class: "fila-botones" }, [btnNo, btnSi]),
        bloqueNo,
      ].filter(Boolean),
      { ancho: 560 }
    );
    setTimeout(() => lectura.input.focus(), 60);

    async function guardar(resultado) {
      const valor = lectura.val();
      let recomendacion = null;
      if (resultado !== "Liberado") {
        recomendacion = rec === "Otro" ? otroTxt.value.trim() : rec;
        if (!recomendacion) return toast(rec === "Otro" ? "Escribe la acción." : "Elige la acción a seguir.", "err");
      }
      const estabaLiberada = !!l.liberacion;
      const hora = new Date().toISOString();
      const grupo = nuevoId("M");
      const nuevos = eqs.map((eq) => {
        const h1 = { id: nuevoId("H"), grupo, hora, valor, resultado, recomendacion, observacion: obs.value.trim() || null, analista: quien(), correo: st.getUsuario().correo };
        eq.hisopados.push(h1);
        return { eq, h: h1, intento: eq.hisopados.length };
      });
      await persistir(l, { hisopados: nuevos });
      sel.clear();
      h.cerrar();
      if (l.liberacion && !estabaLiberada) toast(`✓ Equipos liberados · ${fmtDurCorta(Date.parse(l.liberacion) - Date.parse(l.inicio || l.liberacion))}`);
      else toast(resultado === "Liberado" ? `${eqs.length} equipo${eqs.length > 1 ? "s" : ""} liberado${eqs.length > 1 ? "s" : ""}` : `No liberado → ${recomendacion}`, resultado === "Liberado" ? "ok" : "err");
      pintar();
    }
  }

  function historial() {
    const ms = mediciones(l);
    const eventos = [
      ...l.cambios.map((c) => ({ hora: c.hora, txt: `${c.texto} · ${c.por}` })),
      ...ms.map((m) => ({ hora: m.hora, txt: `${m.equipos.map((e) => e.nombre).join(", ")}: ${fmtURL(m.valor)} · ${m.resultado}${m.recomendacion ? ` → ${m.recomendacion}` : ""}${m.observacion ? ` · ${m.observacion}` : ""} · ${m.analista}`, mal: !LIBERADO(m.resultado) })),
      ...(l.liberacion ? [{ hora: l.liberacion, txt: "✓ Equipos liberados", ok: true }] : []),
    ].sort((a, b) => String(a.hora).localeCompare(String(b.hora)));
    return el("details", { class: "eq-historial" }, [
      el("summary", {}, `Trazabilidad (${eventos.length})`),
      el("ol", {}, eventos.map((e) => el("li", { class: e.mal ? "mal" : e.ok ? "ok" : "" }, [el("b", {}, st.fmtHora(e.hora)), " ", e.txt]))),
    ]);
  }

  async function anular() {
    if (!(await confirmar("Anular liberación", "Se quita del tablero (no tiene personas ni mediciones). ¿Continuar?", { si: "Anular", peligro: true }))) return;
    l.anulada = true;
    cambio("Anuló la liberación");
    await persistir(l);
    location.hash = `#/equipos/${l.dia}`;
  }
}

// ---------------- registro (formato P.PRO.01) ----------------

async function registro(vista) {
  const hoy = st.hoyISO();
  const desde = el("input", { type: "date", class: "dias", value: st.sumarDias(hoy, -6) });
  const hasta = el("input", { type: "date", class: "dias", value: hoy });
  const cuerpo = el("div");
  poner(vista,
    el("a", { class: "volver", href: "#/equipos" }, "← Liberación de equipos"),
    el("div", { class: "cab" }, [
      el("div", {}, [el("h1", { class: "titulo" }, "Registro de liberación de equipos"), el("p", { class: "sub" }, "P.PRO.01 · áreas, equipos y mediciones")]),
      el("div", { class: "cab-botones" }, [el("label", { class: "eq-rango" }, ["Desde", desde]), el("label", { class: "eq-rango" }, ["Hasta", hasta])]),
    ]),
    cuerpo
  );
  desde.addEventListener("change", cargar);
  hasta.addEventListener("change", cargar);
  cargar();

  async function cargar() {
    const ls = await limpiezasRango(desde.value, hasta.value);
    clear(cuerpo);
    if (!ls.length) return cuerpo.appendChild(el("div", { class: "vacio" }, "No hay liberaciones registradas en esas fechas."));
    const dias = [...new Set(ls.map((l) => l.dia))].sort().reverse();
    const filasDia = dias.map((d) => {
      const k = indicadoresDia(ls.filter((l) => l.dia === d));
      return [st.fmtDia(d), k.realizados, k.aprobados, textoArranque(k), k.estado, fmtDur(k.cambio), k.corte ? st.fmtHora(k.corte) : ""];
    });
    const encDia = ["Fecha", "Cantidad de hisopados de superficie realizados", "Cantidad de hisopados de superficie aprobados", "Tiempo para arranque de planta", "Estado de registro de limpieza y control de piezas", "Tiempo de cambio de sabor", "Hora de arranque (último equipo liberado)"];
    // Una fila por equipo y medición, con las columnas de la hoja P.PRO.01.
    const PZ = CONFIG.limpieza.piezas;
    const encDet = [
      "Semana", "Fecha", "Producto", "Cliente", "Lote", "Supervisor 1", "Supervisor 2", "OF", "Tipo",
      "Hora de arranque de proceso", "Hora liberación", "Operadores", "Área",
      ...CONFIG.limpieza.zonas.map((z) => `Zona ${z}`),
      "Equipo", "Limpieza y desinfección", "Liberación URL",
      ...PZ.map((p) => `Inicial ${p.t}`), ...PZ.map((p) => `Final ${p.t}`),
      "Correcciones", "Observación", "Responsable I", "Responsable F", "Analista medición", "Medición", "Registro completo",
    ];
    const filasDet = [];
    for (const l of [...ls].reverse())
      for (const a of l.areas)
        for (const eq of l.equipos.filter((e) => e.area === a)) {
          const zonas = CONFIG.limpieza.zonas.map((z) => l.zonas?.[a]?.[z]?.v || "");
          const pi = PZ.map((p) => eq.piezas?.inicial?.v?.[p.k] || "");
          const pf = PZ.map((p) => eq.piezas?.final?.v?.[p.k] || "");
          const corrPz = [eq.piezas?.inicial?.correccion, eq.piezas?.final?.correccion].filter(Boolean);
          const fila = (h) => [
            semanaISO(l.dia), st.fmtDia(l.dia), l.producto, l.cliente, l.lote || "", l.supervisor1 || "", l.supervisor2 || "", l.of || "Sin OF", l.tipo,
            eq.inicio ? st.fmtHora(eq.inicio) : "", h ? st.fmtHora(h.hora) : "", eq.personas.join(", "), nombreArea(a),
            ...zonas,
            eq.nombre, h ? (LIBERADO(h.resultado) ? "✓" : "✗") : "Pendiente", h?.valor ?? "",
            ...pi, ...pf,
            [h?.recomendacion, ...corrPz].filter(Boolean).join(" · "), h?.observacion || "",
            eq.piezas?.inicial ? iniciales(eq.piezas.inicial.por) : "", eq.piezas?.final ? iniciales(eq.piezas.final.por) : "",
            h?.analista || "", h?.grupo || "", registroCompleto(l) ? "OK" : "Pendiente",
          ];
          if (!eq.hisopados.length) filasDet.push(fila(null));
          for (const h of eq.hisopados) filasDet.push(fila(h));
        }
    poner(cuerpo,
      seccion("Método / medición · limpieza y control de piezas", encDia, filasDia, "liberacion_equipos_resumen"),
      seccion(`Detalle por equipo (${filasDet.length})`, encDet, filasDet, "liberacion_equipos_PPRO01")
    );
  }

  function seccion(titulo, enc, filas, archivo) {
    const tsv = (conEnc) => [...(conEnc ? [enc] : []), ...filas].map((f) => f.map((c) => String(c ?? "").replace(/[\t\r\n]+/g, " ")).join("\t")).join("\r\n");
    const copiar = async (conEnc) => {
      try {
        await navigator.clipboard.writeText(tsv(conEnc));
        toast("Copiado: pégalo en Excel.");
      } catch {
        toast("No se pudo copiar.", "err");
      }
    };
    const csv = () => {
      const q = (c) => `"${String(c ?? "").replace(/"/g, '""')}"`;
      const txt = "﻿" + [enc, ...filas].map((f) => f.map(q).join(";")).join("\r\n");
      const a = el("a", { href: URL.createObjectURL(new Blob([txt], { type: "text/csv;charset=utf-8" })), download: `${archivo}.csv` });
      document.body.appendChild(a);
      a.click();
      a.remove();
    };
    return el("section", { class: "card eq-reg" }, [
      el("div", { class: "eq-reg-cab" }, [
        el("h2", {}, titulo),
        el("div", { class: "cab-botones" }, [
          el("button", { class: "btn btn-sec btn-sm", onclick: () => copiar(true) }, "Copiar con encabezados"),
          el("button", { class: "btn btn-sec btn-sm", onclick: () => copiar(false) }, "Copiar filas"),
          el("button", { class: "btn btn-sec btn-sm", onclick: csv }, "CSV"),
        ]),
      ]),
      el("div", { class: "tabla-scroll" }, el("table", { class: "hist-tabla eq-tabla" }, [
        el("thead", {}, el("tr", {}, enc.map((h) => el("th", {}, h)))),
        el("tbody", {}, filas.map((f) => el("tr", { class: f.includes("✗") ? "mal" : "" }, f.map((c) => el("td", {}, String(c ?? "")))))),
      ])),
    ]);
  }
}
