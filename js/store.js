// Lógica de negocio sobre las listas existentes de la Power App.
//
// Enlace entre listas (igual que la Power App): el número ID_N de la orden
// (propiedad OData__x0049_D2, ej. 20510 = orden 2 del 05/10) se copia en
//   Liberaciones.ID_1 · PalletsRecepcion.RecepcionID · Recepciones.ID_1
//
// Toda escritura pasa por una cola (outbox) en IndexedDB y se sube en orden:
// si el wifi de la bodega se cae, el bodeguero sigue pesando pallets y todo
// sube solo al volver la señal. Cada operación es idempotente (antes de
// crear, busca si ya existe por su clave) para que un reintento no duplique.

import { CONFIG } from "./config.js";
import { idb, kv } from "./db.js";

let api = null;
let usuario = null;
const oyentes = new Set();
let estadoSync = { pendientes: 0, error: null, sincronizando: false };

export async function initStore() {
  api = CONFIG.useMock ? (await import("./mock.js")).api : (await import("./sp.js")).api;
  if (CONFIG.useMock) await (await import("./mock.js")).sembrarDemo();
  await refrescarEstadoSync();
  window.addEventListener("online", () => sincronizar());
  setInterval(() => sincronizar(), 30000);
  sincronizar();
}

export function getApi() {
  return api;
}

// ---------------- usuario y accesos ----------------

export const MODULOS = ["compras", "bodega", "despacho", "inventario", "calidad", "planta", "equipos", "pesos", "temp", "averias", "config", "r04", "r05", "turno"];
const accesosDe = (c) => (c === CONFIG.administrador ? [...MODULOS] : CONFIG.accesos[c] || []);

export function setUsuario(nombre, correo) {
  const c = (correo || "").toLowerCase();
  usuario = { nombre, correo: c, accesos: accesosDe(c) };
  return usuario;
}
export const getUsuario = () => usuario;

// "Ver como" (solo Sistemas): la app muestra los módulos y botones que vería
// otra cuenta, para revisar accesos. Lo que se guarde sigue siendo con la
// cuenta real (es solo la vista).
export function verComo(correo) {
  if (!usuario) return;
  usuario.verComo = correo ? correo.toLowerCase() : null;
  usuario.accesos = accesosDe(usuario.verComo || usuario.correo);
}
const correoVista = () => usuario?.verComo || usuario?.correo;

// ---------------- utilidades ----------------

const TZ = "America/Guayaquil";
const EMPAQUES_BASE = { ...CONFIG.checkPacking.empaques }; // empaques de config.js (Bodega, 10/12/2026)
export function fmtFecha(iso, conHora = true) {
  if (!iso) return "";
  const o = { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" };
  if (conHora) Object.assign(o, { hour: "2-digit", minute: "2-digit", hour12: false });
  return new Date(iso).toLocaleString("es-EC", o).replace(",", "");
}
export function fmtHora(iso) {
  return iso ? new Date(iso).toLocaleTimeString("es-EC", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }) : "";
}
export function fmtKg(n) {
  return (Math.round((n || 0) * 10) / 10).toLocaleString("es-EC", { maximumFractionDigits: 1 });
}
export const norm = (s) => (s || "").trim().replace(/\s+/g, " ").toLowerCase();
const r2 = (n) => Math.round(n * 100) / 100;
export const idnDe = (orden) => orden.OData__x0049_D2;

// ---------------- outbox ----------------

export function onSync(fn) {
  oyentes.add(fn);
  fn(estadoSync);
  return () => oyentes.delete(fn);
}
async function refrescarEstadoSync(extra = {}) {
  const ops = await idb.getAll("outbox");
  estadoSync = { ...estadoSync, ...extra, pendientes: ops.length };
  oyentes.forEach((f) => f(estadoSync));
}

async function encolar(op, blob) {
  if (blob) {
    op.blobId = crypto.randomUUID();
    await idb.put("blobs", { id: op.blobId, blob });
  }
  op.creado = Date.now();
  await idb.put("outbox", op);
  await refrescarEstadoSync();
  sincronizar();
}

async function buscarUno(lista, where) {
  const r = await api.items(lista, { where, top: 1, orderby: "ID desc" });
  return r[0] || null;
}

// Cierre (o vuelta a "Finalizada") de una recepción cuya fila "En Proceso" ya
// no existe porque en SharePoint ya quedó Finalizada con sus totales (ej. se
// cerró dos veces, o desde otro equipo): el objetivo ya se cumplió, se omite.
async function yaCerrada(op) {
  if (op.lista !== "recepciones" || op.tipo !== "updateWhere") return false;
  const quiere = op.camposFinales?.Estado || op.campos?.Estado;
  const idn = op.where?.find((w) => w[0] === "ID_1")?.[2];
  if (quiere !== "Finalizada" || !idn) return false;
  const desde = new Date((op.creado || Date.now()) - 2 * 86400000);
  const r = await buscarUno("recepciones", [["ID_1", "eq", idn], ["Estado", "eq", "Finalizada"], ["HoraLlegada", "ge", desde]]);
  return !!(r && r.TotalNeto != null);
}

// Texto corto del registro que falla (para el aviso y para soporte).
function detalleOp(op) {
  const donde = op.tipo === "update" ? `ID ${op.id ?? "—"}` : (op.where || op.clave || []).map((w) => `${w[0]}=${w[2]}`).join(" · ");
  const cuando = op.creado ? new Date(op.creado).toLocaleString("es-EC", { timeZone: TZ, dateStyle: "short", timeStyle: "short" }) : "";
  return `${op.tipo} ${op.lista}${donde ? ` (${donde})` : ""}${cuando ? ` · registrado ${cuando}` : ""}`;
}

async function ejecutar(op) {
  const blob = op.blobId ? (await idb.get("blobs", op.blobId))?.blob : null;
  if (op.tipo === "add") {
    let item = op.clave ? await buscarUno(op.lista, op.clave) : null;
    if (!item) item = await api.add(op.lista, op.campos);
    if (op.foto && blob) await api.attachImage(op.lista, item.ID, op.foto.campo, blob, op.foto.ext);
    if (op.camposFinales) await api.update(op.lista, item.ID, op.camposFinales);
  } else if (op.tipo === "update" || op.tipo === "updateWhere") {
    const id = op.tipo === "update" ? op.id : (await buscarUno(op.lista, op.where))?.ID;
    if (!id && (await yaCerrada(op))) return console.info("Ya estaba cerrada en SharePoint, se omite:", op);
    if (!id && op.opcional) return console.info("Registro opcional no encontrado, se omite:", op);
    if (!id) throw Object.assign(new Error(`No se encontró en ${op.lista} el registro a actualizar.`), { status: 404 });
    // Imagen primero y luego UNA sola escritura con todos los campos: cada
    // escritura dispara un aviso al flujo de Power Automate, y varias seguidas
    // en el mismo segundo pueden hacer que el correo salga dos veces.
    if (op.foto && blob) await api.attachImage(op.lista, id, op.foto.campo, blob, op.foto.ext);
    const todos = { ...(op.campos || {}), ...(op.camposFinales || {}) };
    if (Object.keys(todos).length) await api.update(op.lista, id, todos);
  } else if (op.tipo === "upsertWhere") {
    // Actualiza si ya existe (por op.where) y si no lo crea (Check packing: líneas).
    const it = await buscarUno(op.lista, op.where);
    if (it) await api.update(op.lista, it.ID, op.campos);
    else await api.add(op.lista, op.campos);
  } else if (op.tipo === "removeWhere") {
    const it = await buscarUno(op.lista, op.where);
    if (it) await api.remove(op.lista, it.ID);
  }
  if (op.blobId) await idb.delete("blobs", op.blobId);
}

let corriendo = null;
let repetir = false;
// Grupos independientes de la cola: un registro que falla solo detiene a los
// de su grupo (el orden importa dentro de una recepción), no a los demás.
// Ej. una temperatura con error ya no deja trabados los pallets.
const GRUPO = { temperaturas: "Temperaturas", controlPesos: "Control de pesos", parametrosPeso: "Control de pesos", lotes: "Calidad - Planta", registros: "Calidad - Planta", solicitudes: "Solicitudes de modificación", limpiezasEq: "Liberación de equipos", hisopadosEq: "Liberación de equipos", checkPacking: "Check packing", checkPackingLineas: "Check packing" };
const grupoDe = (op) => GRUPO[op.lista] || "Recepción y liberación";

// Para módulos con su propia capa de datos (Liberación de equipos): misma cola.
export const encolarOperacion = (op, blob) => encolar(op, blob);
export const operacionesPendientes = () => idb.getAll("outbox");

export function sincronizar() {
  if (corriendo) {
    // Lo encolado mientras se sube se procesa al terminar esta vuelta.
    repetir = true;
    return corriendo;
  }
  corriendo = (async () => {
    if (!navigator.onLine && !CONFIG.useMock) return;
    const ops = (await idb.getAll("outbox")).sort((a, b) => a.seq - b.seq);
    if (!ops.length) return refrescarEstadoSync({ error: null, fallas: [] });
    await refrescarEstadoSync({ sincronizando: true });
    const trabados = new Map(); // grupo → { seq, error }
    for (const op of ops) {
      const g = grupoDe(op);
      if (trabados.has(g)) continue;
      try {
        await ejecutar(op);
        await idb.delete("outbox", op.seq);
      } catch (e) {
        // Se detiene ESE grupo para no subir algo fuera de orden (ej. un pallet
        // antes que su recepción). Reintenta en el próximo ciclo.
        console.warn("Sync detenido:", g, op, e);
        trabados.set(g, { seq: op.seq, lista: op.lista, error: e.status === 403 ? "tu cuenta no tiene permiso para guardar. Avisa a Sistemas." : `${e.message || String(e)}\n[${detalleOp(op)}]` });
      }
    }
    const fallas = [...trabados.entries()].map(([grupo, x]) => ({ grupo, ...x }));
    await refrescarEstadoSync({ fallas, error: fallas.length ? fallas.map((f) => `${f.grupo}: ${f.error}`).join("\n\n") : null });
  })().finally(async () => {
    corriendo = null;
    await refrescarEstadoSync({ sincronizando: false });
    if (repetir && !estadoSync.error) {
      repetir = false;
      sincronizar();
    }
    repetir = false;
  });
  return corriendo;
}

// Descarta el registro que está trabando la cola (el primero que falló).
export async function descartarPrimeraOperacion() {
  const seq = estadoSync.fallas?.[0]?.seq;
  const ops = (await idb.getAll("outbox")).sort((a, b) => a.seq - b.seq);
  const op = ops.find((o) => o.seq === seq) || ops[0];
  if (op) await idb.delete("outbox", op.seq);
  await refrescarEstadoSync({ error: null, fallas: [] });
  sincronizar();
}

// ---------------- órdenes ----------------

// Lee de SharePoint y deja copia local; sin red devuelve la copia.
export async function listarOrdenes() {
  try {
    const rows = await api.items("ordenes", { where: [["Estado", "eq", "Programada"]], orderby: "FechaProgramada asc", top: 500 });
    await kv.set("cache:ordenes", rows);
    return { rows: await conPendientes(rows), offline: false };
  } catch (e) {
    console.warn(e);
    return { rows: await kv.get("cache:ordenes", []), offline: true };
  }
}

// Lo que SharePoint todavía no tiene (cambios en cola) se superpone a lo
// leído, para que una orden liberada/completada sin señal no "vuelva".
async function conPendientes(rows) {
  const ops = (await idb.getAll("outbox")).filter((o) => o.lista === "ordenes" && o.tipo === "update");
  if (!ops.length) return rows;
  return rows.map((r) => ops.filter((o) => o.id === r.ID).reduce((acc, o) => ({ ...acc, ...o.campos }), r));
}

// Paradas de un lote registradas pero aún en cola (mismo lote Y producto).
export async function paradasPendientes(lote) {
  const cod = await codDeLote(lote);
  return (await idb.getAll("outbox"))
    .filter((o) => o.lista === "registros" && o.tipo === "add" && o.campos?.Title === lote.Title && (!cod || !o.campos.COD_Producto || String(o.campos.COD_Producto).trim() === cod))
    .map((o) => ({ ...o.campos, pendiente: true }));
}

// Aplica en la copia local un cambio que todavía está en la cola.
async function parcharOrdenLocal(id, campos) {
  const rows = await kv.get("cache:ordenes", []);
  await kv.set("cache:ordenes", rows.map((o) => (o.ID === id ? { ...o, ...campos } : o)));
}

export function clasificarOrdenes(rows) {
  const limite = Date.now() - CONFIG.diasAtraso * 86400000;
  const finHoy = new Date();
  finHoy.setHours(23, 59, 59, 999);
  const g = { atrasadas: [], hoy: [], proximas: [] };
  for (const o of rows) {
    const t = new Date(o.FechaProgramada).getTime();
    if (t < limite) g.atrasadas.push(o);
    else if (t <= finHoy.getTime()) g.hoy.push(o);
    else g.proximas.push(o);
  }
  return g;
}

// ---------------- compras: órdenes de recepción ----------------

// Parámetros internos de la fruta de una orden (CONFIG.parametrosMP) o null.
export function parametrosDeFruta(fruta) {
  const m = String(fruta || "").toUpperCase().match(/-\s*([A-Z]+\d+)\s*$/);
  return (m && CONFIG.parametrosMP?.[m[1]]) || null;
}
// "bajo" | "alto" | "ok" | null (sin dato o sin rango)
export function enRango(v, r) {
  if (v === null || v === undefined || isNaN(v) || !r) return null;
  if (r[0] !== null && r[0] !== undefined && v < r[0]) return "bajo";
  if (r[1] !== null && r[1] !== undefined && v > r[1]) return "alto";
  return "ok";
}
export const textoRango = (r) => (!r ? "—" : r[1] === null || r[1] === undefined ? `mín ${r[0]}` : r[0] === null || r[0] === undefined ? `máx ${r[1]}` : `${r[0]} – ${r[1]}`).replace(/\./g, ",");

export async function opcionesFruta() {
  try {
    const xs = await api.opcionesDe("ordenes", "Fruta");
    if (xs.length) {
      await kv.set("cache:frutas", xs);
      return xs;
    }
  } catch {}
  return (await kv.get("cache:frutas", null)) || CONFIG.frutasCompras;
}

// Proveedores del historial (último año): nombre más reciente, frutas en orden
// de frecuencia y la última cantidad/unidad/hora por fruta (para proponer).
export async function historialCompras(dias = 365) {
  const desde = new Date(Date.now() - dias * 86400000);
  let rows;
  try {
    rows = await api.items("ordenes", { where: [["Created", "ge", desde]], orderby: "ID asc", top: 5000, select: ["ID", "Proveedor", "Fruta", "CantidadProgramada", "Unidad", "FechaProgramada", "Estado"] });
    await kv.set("cache:histCompras", rows);
  } catch {
    rows = await kv.get("cache:histCompras", []);
  }
  const por = new Map();
  for (const r of rows) {
    const nombre = (r.Proveedor || "").trim().replace(/\s+/g, " ");
    if (!nombre || r.Estado === "Cancelada") continue;
    const k = norm(nombre);
    const p = por.get(k) || { nombre, n: 0, cuenta: {}, ultimas: {} };
    p.nombre = nombre;
    p.n++;
    if (r.Fruta) {
      p.cuenta[r.Fruta] = (p.cuenta[r.Fruta] || 0) + 1;
      p.ultimas[r.Fruta] = {
        cantidad: r.CantidadProgramada,
        unidad: r.Unidad,
        hora: r.FechaProgramada ? new Date(r.FechaProgramada).toLocaleTimeString("es-EC", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }) : null,
      };
    }
    por.set(k, p);
  }
  const proveedores = [...por.values()]
    .map((p) => ({ ...p, frutas: Object.entries(p.cuenta).sort((a, b) => b[1] - a[1]).map(([f]) => f) }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  return { proveedores };
}

export async function ordenesCompras(desde, hasta) {
  return api.items("ordenes", {
    where: [["FechaProgramada", "ge", new Date(diaASP(desde))], ["FechaProgramada", "lt", new Date(diaASP(sumarDias(hasta, 1)))]],
    orderby: "FechaProgramada asc",
    top: 1000,
  });
}

// ---------------- KR CM-04: cumplimiento de proveedores ----------------
// Cada orden no cancelada es un caso. Cumple si llegó a tiempo (hora de la
// liberación de Calidad ≤ hora programada + tolerancia) Y completa (neto de sus
// recepciones finalizadas ≥ cantidadMin × programado; traer de más NO penaliza)
// Y no fue rechazada. La llegada es la liberación y no la recepción porque el
// proveedor a veces espera a que Bodega tenga capacidad (usuario, 2026-12-09);
// la recepción solo se usa si la orden no tiene liberación.
// Cancelada con motivo «proveedor no entregó» = falla; otra cancelada no cuenta.
export const MOTIVO_NO_ENTREGO = "[Cancelada: proveedor no entregó]";
export const MOTIVO_HF = "[Cancelada: HF reprogramó o ya no la necesita]";

export function lunesDe(d) {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x.toISOString().slice(0, 10);
}
// Semana ISO 8601 (la de jueves decide el año): "2026-S45".
export function semanaISO(d) {
  const x = new Date(`${lunesDe(d)}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 3);
  const anio = x.getUTCFullYear();
  const num = 1 + Math.floor((x - Date.UTC(anio, 0, 1, 12)) / 864e5 / 7);
  return { anio, num, etiqueta: `${anio}-S${String(num).padStart(2, "0")}` };
}

export async function cumplimientoProveedores(desde = CONFIG.cumplimiento.desde, hasta = hoyISO()) {
  const c = CONFIG.cumplimiento;
  const ini = new Date(diaASP(sumarDias(desde, -3)));
  const [ordenes, recs, libs] = await Promise.all([
    api.items("ordenes", {
      where: [["FechaProgramada", "ge", new Date(diaASP(desde))], ["FechaProgramada", "lt", new Date(diaASP(sumarDias(hasta, 1)))]],
      orderby: "FechaProgramada asc",
      top: 5000,
      select: ["ID", "Proveedor", "Fruta", "CantidadProgramada", "Unidad", "FechaProgramada", "Estado", "Estado_calidad", "OData__x0049_D2", "ObservacionesCompras"],
    }),
    api.items("recepciones", { where: [["HoraLlegada", "ge", ini]], top: 5000, select: ["ID", "ID_1", "TotalNeto", "HoraLlegada", "HoraCierre", "Estado"] }),
    api.items("liberaciones", { where: [["Created", "ge", ini]], top: 5000, select: ["ID", "ID_1", "HoraLlegada", "Created", "Estado"] }),
  ]);
  const agrupar = (xs) => xs.reduce((m, x) => (m.get(x.ID_1)?.push(x) || m.set(x.ID_1, [x]), m), new Map());
  const recPor = agrupar(recs);
  const libPor = agrupar(libs);
  const hoy = hoyISO();
  return ordenes.map((o) => {
    const idn = o.OData__x0049_D2;
    const R = recPor.get(idn) || [];
    const L = libPor.get(idn) || [];
    const dia = diaISO(o.FechaProgramada);
    const prog = Number(o.CantidadProgramada) || 0;
    const deLib = L.map((l) => l.HoraLlegada || l.Created).filter(Boolean);
    const marcas = (deLib.length ? deLib : R.map((r) => r.HoraLlegada).filter(Boolean)).map((x) => new Date(x).getTime());
    const llegada = marcas.length ? Math.min(...marcas) : null;
    const fin = R.filter((r) => r.Estado === "Finalizada");
    const neto = fin.reduce((a, r) => a + (Number(r.TotalNeto) || 0), 0);
    const minTarde = llegada !== null ? Math.round((llegada - new Date(o.FechaProgramada).getTime()) / 60000) : null;
    const ev = { orden: o, idn, dia, semana: lunesDe(dia), proveedor: (o.Proveedor || "").trim().replace(/\s+/g, " "), prog, neto, llegada, minTarde, pct: prog ? neto / prog : null };
    const obs = o.ObservacionesCompras || "";
    if (o.Estado === "Cancelada") {
      if (obs.includes(MOTIVO_NO_ENTREGO)) return { ...ev, estado: "falla", motivos: ["No entregó (cancelada)"], noLlego: true };
      return { ...ev, estado: "excluida", motivos: ["Cancelada"] };
    }
    if ((o.Unidad || "KG").toUpperCase() !== "KG") return { ...ev, estado: "excluida", motivos: [`Unidad ${o.Unidad}`] };
    if (o.Estado_calidad === "Rechazado" || L.some((l) => l.Estado === "Rechazado")) return { ...ev, estado: "falla", motivos: ["Rechazada por Calidad"], rechazada: true };
    if (llegada === null) return dia < hoy ? { ...ev, estado: "falla", motivos: ["No llegó"], noLlego: true } : { ...ev, estado: "pendiente", motivos: ["Por llegar"] };
    if (!fin.length || R.some((r) => r.Estado !== "Finalizada")) return { ...ev, estado: "pendiente", motivos: [dia < hoy ? "Recepción sin cerrar en Bodega" : "En recepción"], sinCerrar: dia < hoy };
    const tarde = minTarde > c.toleranciaMin;
    const incompleta = !(prog > 0 && neto >= c.cantidadMin * prog);
    const bandaT = tarde ? "rojo" : minTarde > c.verdeMin ? "ambar" : "verde";
    const bandaQ = incompleta ? "rojo" : neto > c.cantidadVerdeMax * prog ? "ambar" : "verde";
    const motivos = [];
    if (tarde) motivos.push(`Llegó ${fmtMin(minTarde)} tarde`);
    else if (bandaT === "ambar") motivos.push(`Llegó ${fmtMin(minTarde)} tarde (dentro de la holgura)`);
    if (incompleta) motivos.push(`Entregó ${prog ? Math.round((neto / prog) * 100) : 0} % (faltaron ${fmtKg(prog - neto)} kg)`);
    else if (bandaQ === "ambar") motivos.push(`Trajo ${Math.round((neto / prog) * 100)} % (de más, no penaliza)`);
    const estado = tarde || incompleta ? "falla" : "cumple";
    return { ...ev, estado, motivos, tarde, incompleta, bandaT, bandaQ, holgura: estado === "cumple" && bandaT === "ambar" };
  });
}
const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, "0")}` : ""}` : `${m} min`);

// Resumen por semana ISO (lunes a domingo, fecha programada en hora de Ecuador).
export function semanasCumplimiento(evals) {
  const hoy = hoyISO();
  const por = new Map();
  for (const e of evals) {
    const s = por.get(e.semana) || { lunes: e.semana, domingo: sumarDias(e.semana, 6), ...semanaISO(e.semana), n: 0, ok: 0, holgura: 0, kg: 0, kgOk: 0, tarde: 0, incompleta: 0, noLlego: 0, rechazada: 0, pendientes: 0, sinCerrar: 0, excluidas: 0 };
    if (e.estado === "excluida") s.excluidas++;
    else if (e.estado === "pendiente") (s.pendientes++, e.sinCerrar && s.sinCerrar++);
    else {
      s.n++;
      s.kg += e.prog;
      if (e.estado === "cumple") (s.ok++, (s.kgOk += e.prog));
      if (e.holgura) s.holgura++;
      if (e.tarde) s.tarde++;
      if (e.incompleta) s.incompleta++;
      if (e.noLlego) s.noLlego++;
      if (e.rechazada) s.rechazada++;
    }
    por.set(e.semana, s);
  }
  return [...por.values()]
    .map((s) => ({ ...s, pct: s.n ? s.ok / s.n : null, pctKg: s.kg ? s.kgOk / s.kg : null, cerrada: s.domingo < hoy }))
    .sort((a, b) => a.lunes.localeCompare(b.lunes));
}

// Medianoche de un día en la zona del sitio de OKR, en UTC (fechas solo-día).
function medianocheSitio(d) {
  const z = CONFIG.cumplimiento.zonaSitio;
  const off = new Intl.DateTimeFormat("en-US", { timeZone: z, timeZoneName: "longOffset" }).formatToParts(new Date(`${d}T12:00:00Z`)).find((p) => p.type === "timeZoneName")?.value || "";
  const m = off.match(/GMT([+-]\d{2}):?(\d{2})?/);
  return new Date(m ? `${d}T00:00:00${m[1]}:${m[2] || "00"}` : `${d}T08:00:00Z`).toISOString();
}
const diaSitio = (iso) => (iso ? new Date(iso).toLocaleDateString("en-CA", { timeZone: CONFIG.cumplimiento.zonaSitio }) : "");
const pctTxt = (x) => (x === null ? "—" : `${(x * 100).toLocaleString("es-EC", { maximumFractionDigits: 1 })} %`);

export function comentarioSemana(s) {
  const c = CONFIG.cumplimiento;
  const fallas = [
    s.tarde && `${s.tarde} tarde (más de ${fmtMin(c.toleranciaMin)})`,
    s.incompleta && `${s.incompleta} incompletas (menos del ${Math.round(c.cantidadMin * 100)} %)`,
    s.noLlego && `${s.noLlego} no llegaron`,
    s.rechazada && `${s.rechazada} rechazadas por Calidad`,
  ].filter(Boolean);
  return (
    `${s.etiqueta} (${fmtDia(s.lunes)}–${fmtDia(s.domingo)}): ${s.ok} de ${s.n} órdenes a tiempo y completas (${pctTxt(s.pct)}). ` +
    `Ponderado por kg programados: ${pctTxt(s.pctKg)}.` +
    (s.holgura ? ` ${s.holgura} de las que cumplen llegaron con holgura (${fmtMin(c.verdeMin)} a ${fmtMin(c.toleranciaMin)} tarde).` : "") +
    (fallas.length ? ` Fallas: ${fallas.join(", ")}.` : "") +
    (s.sinCerrar ? ` ${s.sinCerrar} con recepción sin cerrar en Bodega (no cuentan).` : "") +
    ` ${c.marca}.`
  );
}

// Sube las semanas CERRADAS a la lista Seguimiento (sitio PlanificacinEstratgica).
// Solo crea o actualiza filas propias (marca en el comentario): una fila del
// mismo KR y semana cargada a mano no se toca y se informa como «manual».
export async function sincronizarSeguimiento(semanas) {
  if (CONFIG.useMock) return { demo: true, filas: {} };
  const c = CONFIG.cumplimiento;
  const existentes = await api.items("seguimientoOkr", {
    where: [["Resultadoclave_x0028_KR_x0029_Id", "eq", c.krId]],
    top: 1000,
    select: ["ID", "field_5", "field_6", "field_9", "field_14"],
  });
  const filas = {};
  let creadas = 0, actualizadas = 0;
  for (const s of semanas.filter((x) => x.cerrada && x.n > 0)) {
    const valor = Math.round(s.pct * 1000) / 1000;
    const comentario = comentarioSemana(s);
    const mismas = existentes.filter((x) => diaSitio(x.field_6) === s.lunes);
    const propia = mismas.find((x) => (x.field_14 || "").includes(c.marca));
    const campos = {
      Title: `CM-04 ${s.etiqueta}`,
      field_5: s.etiqueta,
      field_6: medianocheSitio(s.lunes),
      field_7: medianocheSitio(s.domingo),
      field_8: medianocheSitio(hoyISO()),
      field_9: valor,
      field_14: comentario,
      Enlaceevidencia: { Description: "Detalle por orden en Hub Recepción", Url: c.enlace },
      Resultadoclave_x0028_KR_x0029_Id: c.krId,
    };
    if (propia) {
      if (propia.field_9 !== valor || propia.field_14 !== comentario) {
        await api.update("seguimientoOkr", propia.ID, campos);
        actualizadas++;
      }
      filas[s.lunes] = { estado: "ok", id: propia.ID };
    } else if (mismas.length) {
      filas[s.lunes] = { estado: "manual", id: mismas[0].ID, valor: mismas[0].field_9, periodo: mismas[0].field_5 };
    } else {
      const it = await api.add("seguimientoOkr", campos);
      creadas++;
      filas[s.lunes] = { estado: "ok", id: it?.ID };
    }
  }
  const r = { filas, creadas, actualizadas, cuando: new Date().toISOString(), semana: lunesDe(hoyISO()) };
  await kv.set("cumplimiento:sync", r);
  return r;
}

// Una vez por semana: la primera vez que se abre Compras desde el lunes (si
// el lunes nadie entra, el martes). Ese envío recalcula todas las semanas
// cerradas, así que también recoge correcciones de semanas anteriores. Si
// falla, reintenta en la siguiente apertura con al menos 2 h de espera.
// Cada equipo lo hace como mucho una vez por semana; si otro ya envió esos
// valores, solo lee Seguimiento y no escribe nada (únicamente escribe cambios).
export async function sincronizarSeguimientoSiToca() {
  if (CONFIG.useMock) return null;
  const semana = lunesDe(hoyISO());
  const prev = await kv.get("cumplimiento:sync", null);
  if (prev?.semana === semana && !prev.error) return prev;
  if (prev?.error && Date.now() - new Date(prev.cuando).getTime() < 2 * 3600e3) return prev;
  try {
    const r = await sincronizarSeguimiento(semanasCumplimiento(await cumplimientoProveedores()));
    const final = { ...r, semana };
    await kv.set("cumplimiento:sync", final);
    return final;
  } catch (e) {
    const err = { ...(prev || {}), error: e.status === 403 ? "sin permiso" : e.message, cuando: new Date().toISOString() };
    await kv.set("cumplimiento:sync", err);
    return err;
  }
}

// ID_N = n.º de orden del día + día + mes de la fecha programada (20112 = 2.ª del 01/12).
const sufijoIdn = (dia) => dia.slice(8, 10) + dia.slice(5, 7);
async function ordenesDelDia(dia) {
  return api.items("ordenes", { where: [["FechaProgramada", "ge", new Date(diaASP(dia))], ["FechaProgramada", "lt", new Date(diaASP(sumarDias(dia, 1)))]], top: 500, select: ["ID", "OData__x0049_D2", "Estado"] });
}
export async function siguienteIdn(dia, excluirId = null) {
  const suf = sufijoIdn(dia);
  const ns = (await ordenesDelDia(dia))
    .filter((o) => o.ID !== excluirId && String(o.OData__x0049_D2 || "").endsWith(suf))
    .map((o) => Number(String(o.OData__x0049_D2).slice(0, -4)) || 0);
  // El n.º se repite cada año (1 + 10/12 = 11012 también en 2025) y ID_N es
  // único en SharePoint: se salta al siguiente libre.
  let n = Math.max(0, ...ns) + 1;
  for (let i = 0; i < 30; i++, n++) {
    const cand = `${n}${suf}`;
    let usado = [];
    try {
      usado = await api.items("ordenes", { where: [["OData__x0049_D2", "eq", Number(cand)]], top: 2 });
    } catch {}
    if (!usado.some((o) => o.ID !== excluirId)) return cand;
  }
  return `${n}${suf}`;
}
async function siguienteIdnDesde(dia, cand) {
  const suf = cand.slice(-4);
  for (let n = Number(cand.slice(0, -4)), i = 0; i < 30; i++, n++) {
    const c = `${n}${suf}`;
    const usado = await api.items("ordenes", { where: [["OData__x0049_D2", "eq", Number(c)]], top: 1 }).catch(() => []);
    if (!usado.length) return c;
  }
  return cand;
}
const fechaHora = (dia, hora) => new Date(`${dia}T${hora}:00-05:00`).toISOString();

// Se guarda en línea (no en la cola): el n.º de orden debe ser único y lo ven
// Calidad y Bodega al instante. Si dos se crean a la vez, la segunda se renumera.
export async function crearOrdenCompras({ proveedor, fruta, cantidad, unidad, fecha, hora, obs }) {
  let idn = await siguienteIdn(fecha);
  const crear = (n) => api.add("ordenes", {
    Proveedor: proveedor,
    Fruta: fruta,
    CantidadProgramada: cantidad,
    Unidad: unidad || "KG",
    FechaProgramada: fechaHora(fecha, hora),
    ObservacionesCompras: obs || null,
    Estado: "Programada",
    Estado_calidad: "Pendiente",
    OData__x0049_D2: Number(n),
  });
  let item = null;
  for (let i = 0; !item; i++) {
    try {
      item = await crear(idn);
    } catch (e) {
      // Otro lo tomó en el mismo instante (o existe de otro año): siguiente.
      if (i >= 5 || !/Duplicate|duplicad/i.test(String(e?.message || e))) throw e;
      idn = String(Number(idn.slice(0, -4)) + 1) + idn.slice(-4);
      idn = await siguienteIdnDesde(fecha, idn);
    }
  }
  const choque = (await ordenesDelDia(fecha)).filter((o) => String(o.OData__x0049_D2) === idn && o.ID !== item.ID && o.ID < item.ID);
  if (choque.length) {
    const otro = await siguienteIdn(fecha, item.ID);
    await api.update("ordenes", item.ID, { OData__x0049_D2: Number(otro) });
    return otro;
  }
  return idn;
}

// ¿Bodega ya recibió (o está recibiendo) esta orden? Entonces los cambios van
// por solicitud; antes, Compras corrige libremente.
export async function ordenRecibida(orden) {
  if (orden.Estado === "Completada") return true;
  try {
    return (await api.items("recepciones", { where: [["ID_1", "eq", orden.OData__x0049_D2]], top: 1 })).length > 0;
  } catch {
    return false;
  }
}

// Editar una orden aún no recibida. Si cambia el día y Calidad no la analizó,
// toma el n.º del nuevo día; si ya hay liberación, el n.º se mantiene (es el
// que la vincula) y la liberación se corrige si cambió proveedor o fruta.
// La FRUTA queda fija desde que Calidad la analiza (los °Brix/pH son de esa
// fruta): después solo la cambia Sistemas, con justificación.
export const MSG_FRUTA_FIJA = "Calidad ya analizó esta orden con esa fruta: no se puede cambiar. Si llegó otra fruta, crea una orden nueva; si fue un error, pide la corrección a Sistemas.";
export async function editarOrdenCompras(orden, { proveedor, fruta, cantidad, unidad, fecha, hora, obs }, justificacion = "") {
  // Estado actual: Calidad pudo analizarla mientras el formulario estaba abierto.
  orden = (await itemPorId("ordenes", orden.ID)) || orden;
  if (await ordenRecibida(orden)) throw new Error("Bodega ya recibió esta orden: el cambio va por solicitud.");
  const cambiaFruta = fruta !== orden.Fruta;
  if (cambiaFruta && (orden.Estado_calidad || "Pendiente") !== "Pendiente") {
    if (!esAdministrador()) throw new Error(MSG_FRUTA_FIJA);
    if (justificacion.trim().length < 10) throw new Error("Escribe la justificación del cambio de fruta.");
  }
  const liberada = (orden.Estado_calidad || "Pendiente") !== "Pendiente";
  const diaAntes = diaISO(orden.FechaProgramada);
  const campos = {
    Proveedor: proveedor,
    Fruta: fruta,
    CantidadProgramada: cantidad,
    Unidad: unidad || "KG",
    FechaProgramada: fechaHora(fecha, hora),
    ObservacionesCompras: obs || null,
  };
  let idn = String(orden.OData__x0049_D2);
  if (fecha !== diaAntes && !liberada) {
    idn = await siguienteIdn(fecha, orden.ID);
    campos.OData__x0049_D2 = Number(idn);
  }
  await api.update("ordenes", orden.ID, campos);
  if (liberada && (proveedor !== (orden.Proveedor || "").trim() || fruta !== orden.Fruta)) {
    const lib = (await api.items("liberaciones", { where: [["ID_1", "eq", orden.OData__x0049_D2]], orderby: "ID desc", top: 1 }))[0];
    if (lib) await api.update("liberaciones", lib.ID, { Proveedor: proveedor, Fruta: fruta });
    if (cambiaFruta) await dejarConstancia({ modulo: "compras", lista: "ordenes", itemId: orden.ID, referencia: `Orden #${idn} · ${proveedor} · ya analizada por Calidad`, cambios: [{ campo: "Fruta", etiqueta: "Fruta (orden y liberación)", antes: orden.Fruta, despues: fruta }], justificacion });
  }
  return idn;
}

// Cambios a una orden YA recibida: lista [{campo, etiqueta, antes, despues}].
export function cambiosOrden(orden, { proveedor, fruta, cantidad, unidad, fecha, hora, obs }) {
  const iso = fechaHora(fecha, hora);
  const mismaFecha = orden.FechaProgramada && new Date(orden.FechaProgramada).getTime() === new Date(iso).getTime();
  const fmt = (x) => new Date(x).toLocaleString("es-EC", { timeZone: TZ, dateStyle: "short", timeStyle: "short" });
  return [
    { campo: "Proveedor", etiqueta: "Proveedor", antes: (orden.Proveedor || "").trim() || null, despues: proveedor },
    { campo: "Fruta", etiqueta: "Fruta", antes: orden.Fruta || null, despues: fruta, idn: idnDe(orden), desde: orden.Created || null },
    { campo: "CantidadProgramada", etiqueta: "Cantidad programada", antes: orden.CantidadProgramada ?? null, despues: cantidad },
    { campo: "Unidad", etiqueta: "Unidad", antes: orden.Unidad || null, despues: unidad },
    ...(mismaFecha ? [] : [{ campo: "FechaProgramada", etiqueta: `Fecha programada (${orden.FechaProgramada ? fmt(orden.FechaProgramada) : "—"} → ${fmt(iso)})`, antes: orden.FechaProgramada || null, despues: iso }]),
    { campo: "ObservacionesCompras", etiqueta: "Observaciones", antes: orden.ObservacionesCompras || null, despues: obs || null },
  ].filter((c) => c.campo === "FechaProgramada" || (c.antes ?? null) !== (c.despues ?? null));
}

// El motivo queda al final de ObservacionesCompras (sin columnas nuevas): el
// KR CM-04 cuenta como falla la cancelada con MOTIVO_NO_ENTREGO.
export async function cancelarOrden(orden, motivo = null) {
  const campos = { Estado: "Cancelada" };
  if (motivo) campos.ObservacionesCompras = [(orden.ObservacionesCompras || "").trim(), motivo].filter(Boolean).join(" ");
  await parcharOrdenLocal(orden.ID, campos);
  await encolar({ tipo: "update", lista: "ordenes", id: orden.ID, campos });
}

// ---------------- recepción (bodega) ----------------

// Recepciones "En Proceso" en SharePoint → botón "Continuar" en vez de crear
// una segunda recepción para la misma orden (la Power App dejaba 6 colgadas).
// Órdenes por número (ID_N), cualquier estado: para mostrar en Bodega las que
// tienen una recepción abierta aunque la orden figure como Completada.
export async function ordenesPorIdn(idns) {
  const out = [];
  for (const idn of idns) {
    try {
      out.push(...(await api.items("ordenes", { where: [["OData__x0049_D2", "eq", idn]], orderby: "ID desc", top: 1 })));
    } catch {}
  }
  return out;
}

export async function recepcionesEnProceso() {
  try {
    const rows = await api.items("recepciones", { where: [["Estado", "eq", "En Proceso"]], top: 200 });
    const set = rows.map((r) => r.ID_1);
    await kv.set("cache:enproceso", set);
    // Una recepción cancelada cuyo cambio aún está en la cola ya no cuenta
    // como "en proceso" (si no, la orden mostraría "Continuar" unos segundos).
    const cerrandose = new Set(
      (await idb.getAll("outbox"))
        .filter((o) => o.lista === "recepciones" && (o.tipo === "removeWhere" || o.campos?.Estado === "Finalizada" || o.camposFinales?.Estado === "Finalizada"))
        .map((o) => o.where?.find((w) => w[0] === "ID_1")?.[2])
    );
    return new Set(set.filter((idn) => !cerrandose.has(idn)));
  } catch {
    return new Set(await kv.get("cache:enproceso", []));
  }
}

const kRec = (idn) => `rec:${idn}`;

export async function getRecepcionLocal(idn) {
  return kv.get(kRec(idn));
}

// Copia local de una recepción que ya no está abierta en SharePoint (se
// finalizó o borró desde otro equipo): se descarta para no retomarla. Sin
// red, o con cambios aún en cola, se conserva.
export async function recepcionLocalVigente(idn) {
  const rec = await kv.get(kRec(idn));
  if (!rec) return null;
  const enCola = (await idb.getAll("outbox")).some((o) =>
    [...(o.where || []), ...(o.clave || [])].some((w) => (w[0] === "ID_1" || w[0] === "RecepcionID_Num_x002c_") && w[2] === idn) ||
    o.campos?.RecepcionID_Num_x002c_ === idn
  );
  if (enCola) return rec;
  try {
    const abierta = await buscarUno("recepciones", [["ID_1", "eq", idn], ["Estado", "eq", "En Proceso"]]);
    if (abierta) return rec;
  } catch {
    return rec;
  }
  for (const p of rec.pallets) if (p.fotoLocal) await idb.delete("blobs", p.fotoLocal);
  await kv.del(kRec(idn));
  return null;
}

export async function listarRecepcionesLocales() {
  const all = await idb.getAll("kv");
  return all.filter((x) => x.k.startsWith("rec:")).map((x) => x.v);
}

// Recepción ya FINALIZADA de esta misma orden. Pasa cuando Bodega devuelve la
// orden a "Programada" para agregar pallets (llegó otro viaje, faltó pesar
// algo). Solo cuenta si empezó después de creada la orden: el mismo ID_N del
// año anterior no se confunde.
export async function recepcionPrevia(orden) {
  const idn = idnDe(orden);
  await esperarColaDe(idn);
  const desde = new Date(new Date(orden.Created || 0).getTime() - 86400000);
  let previa = null;
  try {
    previa = await buscarUno("recepciones", [["ID_1", "eq", idn], ["Estado", "eq", "Finalizada"], ["HoraLlegada", "ge", desde]]);
  } catch {
    return null;
  }
  if (!previa) return null;
  const pallets = await palletsDelServidor(idn, previa.HoraLlegada);
  return { item: previa, pallets, neto: r2(pallets.reduce((a, p) => a + (+p.neto || 0), 0)) };
}

// Antes de buscar en SharePoint qué recepción tiene esta orden, se deja subir
// lo que esté en cola para ella (ej. una cancelación recién hecha); si no,
// se podría retomar la fila que se está borrando. Sin red se sigue igual.
async function esperarColaDe(idn, maxMs = 15000) {
  const t0 = Date.now();
  const pendiente = async () =>
    (await idb.getAll("outbox")).some((o) => o.lista === "recepciones" && o.where?.some((w) => w[0] === "ID_1" && w[2] === idn));
  while ((await pendiente()) && Date.now() - t0 < maxMs && (navigator.onLine || CONFIG.useMock)) {
    await sincronizar();
    if (estadoSync.error) break;
    await new Promise((r) => setTimeout(r, 500));
  }
}

// previa: resultado de recepcionPrevia() si el usuario eligió continuarla.
export async function iniciarRecepcion(orden, previa = null) {
  const idn = idnDe(orden);
  const existente = await recepcionLocalVigente(idn);
  if (existente) return existente;
  await esperarColaDe(idn);
  const ahora = new Date().toISOString();
  const rec = { idn, orden, inicio: ahora, pallets: [] };

  // ¿Ya se había empezado en otro dispositivo / en la Power App?
  let enServidor = null;
  try {
    enServidor = await buscarUno("recepciones", [["ID_1", "eq", idn], ["Estado", "eq", "En Proceso"]]);
  } catch {}
  if (enServidor) {
    rec.inicio = enServidor.HoraLlegada || ahora;
    rec.pallets = await palletsDelServidor(idn, rec.inicio);
    if (enServidor.EstadoAnterior === "Reabierta") {
      rec.reabierta = true;
      rec.nPrevios = rec.pallets.length;
    }
  } else if (previa) {
    // Reabrir: misma fila de Recepciones, mismos pallets, numeración sigue.
    // Al finalizar se reescriben totales/firma y el flujo reenvía el resumen
    // completo (su filtro HoraLlegada–HoraCierre abarca todos los pallets).
    rec.inicio = previa.item.HoraLlegada;
    rec.pallets = previa.pallets;
    rec.reabierta = true;
    rec.nPrevios = previa.pallets.length;
    await encolar({ tipo: "update", lista: "recepciones", id: previa.item.ID, campos: { Estado: "En Proceso", EstadoAnterior: "Reabierta" } });
    // La orden vuelve a "Programada" mientras se reabre (si se entró por el
    // botón Atrás o un enlace con la orden ya Completada, quedaba oculta a Bodega).
    if (orden.Estado !== "Programada") {
      await encolar({ tipo: "update", lista: "ordenes", id: orden.ID, campos: { Estado: "Programada" } });
      await parcharOrdenLocal(orden.ID, { Estado: "Programada" });
    }
  } else {
    await encolar({
      tipo: "add",
      lista: "recepciones",
      clave: [["ID_1", "eq", idn], ["Estado", "eq", "En Proceso"]],
      campos: {
        Title: `Recepción ${fmtFecha(ahora)}`,
        ID_1: idn,
        Proveedor: orden.Proveedor,
        Fruta: orden.Fruta,
        HoraLlegada: ahora,
        Estado: "En Proceso",
        Operario: usuario?.nombre || "",
      },
    });
  }
  await kv.set(kRec(idn), rec);
  return rec;
}

// El ID_N no es único en el tiempo: una orden recibida dos veces, o el mismo
// número al año siguiente (n + día + mes), comparten RecepcionID. Por eso se
// toman solo los pallets registrados desde que empezó ESTA recepción.
async function palletsDelServidor(idn, desde) {
  const inicio = new Date(new Date(desde).getTime() - 60000); // 1 min de margen por reloj
  const rows = await api.items("pallets", {
    where: [["RecepcionID_Num_x002c_", "eq", idn], ["HoraRegistro", "ge", inicio]],
    orderby: "NumeroPallet asc",
  });
  return rows.map((p) => ({
    idLocal: p.Title || `sp-${p.ID}`,
    spId: p.ID,
    numero: p.NumeroPallet,
    bruto: p.PesoBruto || 0,
    taraPallet: p.PesoTara || 0,
    envases: p.Envases || 0,
    pUnit: p.P_unitario || 0,
    neto: p.PesoNeto || 0,
    obs: p.Observaciones || "",
    hora: p.HoraRegistro,
    fotoRemota: p.FotoPallet ? { lista: "pallets", id: p.ID, valor: p.FotoPallet } : null,
  }));
}

export function calcNeto({ bruto = 0, taraPallet = 0, envases = 0, pUnit = 0 }) {
  return r2((+bruto || 0) - (+taraPallet || 0) - (+envases || 0) * (+pUnit || 0));
}

export function totales(rec) {
  const t = { bruto: 0, tara: 0, neto: 0, envases: 0, n: rec.pallets.length };
  for (const p of rec.pallets) {
    t.bruto += +p.bruto || 0;
    t.tara += (+p.taraPallet || 0) + (+p.envases || 0) * (+p.pUnit || 0);
    t.neto += +p.neto || 0;
    t.envases += +p.envases || 0;
  }
  t.bruto = r2(t.bruto);
  t.tara = r2(t.tara);
  // El neto TOTAL se trunca al kilo inferior (366,5 → 366): así lo procesa
  // producción/Odoo. Cada pallet conserva su neto exacto; netoPesado es la
  // suma sin truncar, solo para mostrar.
  t.netoPesado = r2(t.neto);
  t.neto = Math.floor(t.netoPesado + 1e-9);
  const prog = +rec.orden.CantidadProgramada || 0;
  t.programado = prog;
  t.restante = r2(prog - t.neto);
  t.desvio = prog ? (t.neto - prog) / prog : 0;
  return t;
}

// Recuerda tara/peso de envase por proveedor+fruta: el siguiente pallet (y
// la siguiente recepción del mismo proveedor) los trae precargados.
const kTara = (orden) => `tara:${norm(orden.Proveedor)}|${orden.Fruta}`;
export async function getTaraRecordada(orden) {
  return kv.get(kTara(orden), { taraPallet: 0, pUnit: 0 });
}

export async function guardarPallet(rec, datos, fotoBlob) {
  const editando = datos.idLocal && rec.pallets.find((p) => p.idLocal === datos.idLocal);
  const neto = calcNeto(datos);
  const ahora = new Date().toISOString();
  const pallet = editando
    ? { ...editando, ...datos, neto }
    : { ...datos, idLocal: crypto.randomUUID(), numero: Math.max(0, ...rec.pallets.map((p) => p.numero || 0)) + 1, neto, hora: ahora };
  if (fotoBlob) {
    pallet.fotoLocal = crypto.randomUUID();
    await idb.put("blobs", { id: pallet.fotoLocal, blob: fotoBlob });
  }
  rec.pallets = editando ? rec.pallets.map((p) => (p.idLocal === pallet.idLocal ? pallet : p)) : [...rec.pallets, pallet];
  rec.modificada = true;
  await kv.set(kRec(rec.idn), rec);
  await kv.set(kTara(rec.orden), { taraPallet: +datos.taraPallet || 0, pUnit: +datos.pUnit || 0 });

  const campos = {
    NumeroPallet: pallet.numero,
    PesoBruto: +pallet.bruto || 0,
    PesoTara: +pallet.taraPallet || 0,
    Envases: +pallet.envases || 0,
    P_unitario: +pallet.pUnit || 0,
    PesoNeto: neto,
    Observaciones: pallet.obs || null,
  };
  const foto = fotoBlob ? { campo: "FotoPallet", ext: "jpg" } : null;
  if (editando) {
    const where = pallet.spId ? [["ID", "eq", pallet.spId]] : [["Title", "eq", pallet.idLocal]];
    await encolar({ tipo: "updateWhere", lista: "pallets", where, campos, foto }, fotoBlob);
  } else {
    await encolar(
      {
        tipo: "add",
        lista: "pallets",
        clave: [["Title", "eq", pallet.idLocal]],
        campos: { ...campos, Title: pallet.idLocal, RecepcionID_Num_x002c_: rec.idn, HoraRegistro: ahora, Operario: usuario?.nombre || "" },
        foto,
      },
      fotoBlob
    );
  }
  return pallet;
}

export async function eliminarPallet(rec, idLocal) {
  const p = rec.pallets.find((x) => x.idLocal === idLocal);
  if (!p) return;
  rec.pallets = rec.pallets.filter((x) => x.idLocal !== idLocal);
  rec.modificada = true;
  await kv.set(kRec(rec.idn), rec);
  const where = p.spId ? [["ID", "eq", p.spId]] : [["Title", "eq", p.idLocal]];
  await encolar({ tipo: "removeWhere", lista: "pallets", where });
}

// Último correo/conductor/placa usados con cada proveedor. Hoy el correo se
// escribe a mano en cada recepción y el historial tiene decenas de errores
// (gmaio.com, yahooo.com, "Jp"...).
export async function historialProveedores() {
  try {
    const rows = await api.items("recepciones", {
      where: [["Estado", "eq", "Finalizada"]],
      orderby: "ID desc",
      top: 800,
      select: ["Proveedor", "Correo", "Conductor", "Placa", "ID"],
    });
    const mapa = {};
    for (const r of rows) {
      const k = norm(r.Proveedor);
      if (!k) continue;
      const m = (mapa[k] ||= {});
      const correo = (r.Correo || "").trim().toLowerCase();
      if (!m.correo && correoValido(correo) && !CONFIG.correosRelleno.includes(correo)) m.correo = correo;
      if (!m.conductor && r.Conductor) m.conductor = r.Conductor.trim();
      if (!m.placa && r.Placa) m.placa = r.Placa.trim().toUpperCase();
    }
    await kv.set("cache:proveedores", mapa);
    return mapa;
  } catch {
    return kv.get("cache:proveedores", {});
  }
}

export function correoValido(c) {
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}(\.[a-z]{2,})?$/i.test(c || "");
}

const DOMINIOS = ["gmail.com", "hotmail.com", "yahoo.com", "outlook.com", "live.com", "icloud.com", "healthyfood.com.ec", "yahoo.es", "hotmail.es"];
function distancia(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
// "juan@gmaio.com" → "juan@gmail.com"
export function sugerirCorreo(c) {
  const m = (c || "").trim().toLowerCase().match(/^([^@\s]+)@([^@\s]+)$/);
  if (!m) return null;
  let dom = m[2].replace(/\.con$/, ".com").replace(/\.comm$/, ".com");
  if (DOMINIOS.includes(dom)) return dom === m[2] ? null : `${m[1]}@${dom}`;
  let mejor = null;
  for (const d of DOMINIOS) {
    const dist = distancia(dom, d);
    if (dist <= 2 && (!mejor || dist < mejor.dist)) mejor = { d, dist };
  }
  return mejor ? `${m[1]}@${mejor.d}` : null;
}

export async function finalizarRecepcion(rec, datos, firmaBlob) {
  const t = totales(rec);
  const ahora = new Date().toISOString();
  await encolar(
    {
      tipo: "updateWhere",
      lista: "recepciones",
      where: [["ID_1", "eq", rec.idn], ["Estado", "eq", "En Proceso"]],
      campos: {
        TotalBruto: t.bruto,
        TotalTara: t.tara, // la Power App lo dejaba siempre en 0
        TotalNeto: t.neto, // truncado al kilo inferior (ver totales())
        HoraCierre: ahora,
        Correo: datos.correo,
        Conductor: datos.conductor,
        Placa: datos.placa,
        Bodeguero: datos.bodeguero,
        ObservacionesProveedor: datos.observaciones || null,
        Operario: usuario?.nombre || "",
      },
      foto: firmaBlob ? { campo: "FirmaProveedor", ext: "png" } : null,
      // Al final y por separado: el flujo de correo se dispara con este
      // cambio, cuando la firma y los totales ya están guardados.
      camposFinales: { Estado: "Finalizada", EstadoAnterior: "En Proceso" },
    },
    firmaBlob
  );
  await encolar({ tipo: "update", lista: "ordenes", id: rec.orden.ID, campos: { Estado: "Completada" } });
  await parcharOrdenLocal(rec.orden.ID, { Estado: "Completada" });
  const prov = await kv.get("cache:proveedores", {});
  prov[norm(rec.orden.Proveedor)] = { correo: datos.correo, conductor: datos.conductor, placa: datos.placa };
  await kv.set("cache:proveedores", prov);
  await kv.set("ultimoBodeguero", datos.bodeguero);
  for (const p of rec.pallets) if (p.fotoLocal) await idb.delete("blobs", p.fotoLocal);
  await kv.del(kRec(rec.idn));
  return t;
}

// Se puede cancelar solo si no se tocó ningún pallet (nueva: 0 pallets;
// reabierta: los mismos que tenía y sin cambios pendientes en la cola).
export function puedeCancelar(rec) {
  if (!rec.reabierta) return rec.pallets.length === 0;
  return rec.pallets.length === (rec.nPrevios || 0) && !rec.modificada;
}

// "Cancelar" una recepción abierta por error y sin pallets: quita la fila
// vacía de Recepciones (va a la papelera del sitio) y la orden vuelve a
// mostrar "Iniciar recepción".
export async function cancelarRecepcionVacia(rec) {
  if (!puedeCancelar(rec)) throw new Error("La recepción ya tiene cambios en sus pallets: finalízala.");
  if (rec.reabierta) {
    // Vuelve a quedar como estaba (EstadoAnterior Finalizada: no reenvía correo)
    // y la orden, que Bodega había devuelto a "Programada", vuelve a Completada.
    await encolar({ tipo: "updateWhere", lista: "recepciones", where: [["ID_1", "eq", rec.idn], ["Estado", "eq", "En Proceso"]], campos: { Estado: "Finalizada", EstadoAnterior: "Finalizada" } });
    await encolar({ tipo: "update", lista: "ordenes", id: rec.orden.ID, campos: { Estado: "Completada" } });
    await parcharOrdenLocal(rec.orden.ID, { Estado: "Completada" });
  } else {
    await encolar({ tipo: "removeWhere", lista: "recepciones", where: [["ID_1", "eq", rec.idn], ["Estado", "eq", "En Proceso"]] });
  }
  await kv.del(kRec(rec.idn));
}

// ---------------- consulta de recepciones cerradas ----------------

export async function listarRecepcionesCerradas(dias = 7) {
  const desde = new Date(Date.now() - dias * 86400000);
  desde.setHours(0, 0, 0, 0);
  return api.items("recepciones", {
    where: [["Estado", "eq", "Finalizada"], ["HoraCierre", "ge", desde]],
    orderby: "HoraCierre desc",
    top: 300,
    select: ["ID", "ID_1", "Proveedor", "Fruta", "TotalNeto", "HoraLlegada", "HoraCierre", "Bodeguero", "Correo", "EstadoAnterior", "Lote", "NumeroIngreso"],
  });
}

// Todo lo que el operador pasa a papel: recepción + orden + liberación +
// pallets (los de ESTA recepción: mismo ID_N y pesados entre llegada y cierre).
export async function detalleRecepcion(id) {
  const rec = (await api.items("recepciones", { where: [["ID", "eq", id]], top: 1 }))[0];
  if (!rec) return null;
  const idn = rec.ID_1;
  const [ordenes, libs, pallets] = await Promise.all([
    api.items("ordenes", { where: [["OData__x0049_D2", "eq", idn]], orderby: "ID desc", top: 1 }),
    api.items("liberaciones", { where: [["ID_1", "eq", idn]], orderby: "ID desc", top: 5 }),
    palletsDelServidor(idn, rec.HoraLlegada),
  ]);
  const fin = rec.HoraCierre ? new Date(rec.HoraCierre).getTime() + 60000 : Infinity;
  const enRango = pallets.filter((p) => !p.hora || new Date(p.hora).getTime() <= fin);
  const pendiente = (await idb.getAll("outbox")).some((o) => o.lista === "recepciones" && o.where?.some((w) => w[0] === "ID_1" && w[2] === idn));
  return { rec, orden: ordenes[0] || null, liberacion: libs[0] || null, liberaciones: libs, pallets: enRango, pendiente };
}

// Otras recepciones con el mismo número de ingreso (hoja física «Recepción de
// fruta»). Mismo proveedor y día = otra línea de la misma hoja; si no, el
// número está repetido.
export async function mismaHojaFisica(rec) {
  if (rec.NumeroIngreso === null || rec.NumeroIngreso === undefined) return { lineas: [], repetidas: [] };
  const xs = (await api.items("recepciones", { where: [["NumeroIngreso", "eq", rec.NumeroIngreso]], orderby: "ID asc", top: 10 })).filter((r) => r.ID !== rec.ID);
  const misma = (r) => norm(r.Proveedor) === norm(rec.Proveedor) && diaISO(r.HoraLlegada) === diaISO(rec.HoraLlegada);
  return { lineas: xs.filter(misma), repetidas: xs.filter((r) => !misma(r)) };
}

// ---- correcciones de Sistemas sobre recepciones cerradas ----
// Edita una recepción finalizada. La fruta y el proveedor se corrigen también
// en la orden y en la liberación, para que las tres digan lo mismo. No reenvía
// el correo al proveedor (EstadoAnterior no se toca).
export async function editarRecepcionCerrada({ rec, orden, liberacion }, v, justificacion) {
  if (!esAdministrador()) throw new Error("Solo Sistemas puede editar una recepción cerrada.");
  const cambios = [
    ["Proveedor", "Proveedor", (rec.Proveedor || "").trim()], ["Fruta", "Fruta", rec.Fruta],
    ["TotalBruto", "Bruto (kg)", rec.TotalBruto], ["TotalTara", "Tara (kg)", rec.TotalTara], ["TotalNeto", "Neto (kg)", rec.TotalNeto],
    ["Bodeguero", "Bodeguero", rec.Bodeguero], ["Conductor", "Conductor", rec.Conductor], ["Placa", "Placa", rec.Placa],
    ["ObservacionesProveedor", "Comentarios", rec.ObservacionesProveedor],
  ].map(([campo, etiqueta, antes]) => ({ campo, etiqueta, antes: antes ?? null, despues: v[campo] ?? null })).filter((c) => (c.antes === "" ? null : c.antes) !== (c.despues === "" ? null : c.despues));
  const ligados = [];
  for (const [lista, it, nombre] of [["ordenes", orden, "orden"], ["liberaciones", liberacion, "liberación"]]) {
    if (!it) continue;
    const campos = {};
    for (const k of ["Proveedor", "Fruta"])
      if ((it[k] || "").trim() !== (v[k] || "").trim()) {
        campos[k] = v[k];
        ligados.push({ campo: `${lista}.${k}`, etiqueta: `${k} en la ${nombre}`, antes: it[k] || null, despues: v[k] });
      }
    if (Object.keys(campos).length) await encolar({ tipo: "update", lista, id: it.ID, campos });
  }
  if (!cambios.length && !ligados.length) throw new Error("No cambiaste ningún dato");
  if (cambios.length) await encolar({ tipo: "update", lista: "recepciones", id: rec.ID, campos: Object.fromEntries(cambios.map((c) => [c.campo, c.despues])) });
  await dejarConstancia({ modulo: "recepcion", lista: "recepciones", itemId: rec.ID, referencia: `Recepción #${rec.ID_1} · ${(rec.Proveedor || "").trim()} · ${rec.Fruta || ""} · ${fmtFecha(rec.HoraCierre, false)}`, cambios: [...cambios, ...ligados], justificacion });
}

// Órdenes liberadas por Calidad que no tienen pesaje: sin recepción, o con una
// abierta en la que no se pesó ningún pallet.
export async function ordenesSinPesaje(dias = 30) {
  return (await historialLiberaciones(dias)).filter((h) => h.lib.Estado === "Liberado" && h.orden && h.orden.Estado !== "Cancelada" && h.estadoRecepcion !== "Recibida" && !h.pallets);
}

// Entrada manual (Sistemas): la fruta llegó pero no se pesó en la app. Crea la
// recepción ya finalizada, marcada como manual y con su justificación. Va en
// línea: se necesita el ID para dejar la constancia. No envía correo.
export async function entradaManual({ orden, liberacion }, v, justificacion) {
  if (!esAdministrador()) throw new Error("Solo Sistemas puede registrar una entrada manual.");
  const idn = idnDe(orden);
  const desde = new Date(new Date(orden.Created || 0).getTime() - 86400000);
  const ya = await api.items("recepciones", { where: [["ID_1", "eq", idn], ["HoraLlegada", "ge", desde]], orderby: "ID desc", top: 5 });
  if (ya.some((r) => r.Estado === "Finalizada")) throw new Error("Esta orden ya tiene una recepción cerrada: edítala en Recepciones cerradas.");
  const abierta = ya.find((r) => r.Estado === "En Proceso");
  if (abierta && (await palletsDelServidor(idn, abierta.HoraLlegada)).length) throw new Error("Bodega tiene esta recepción abierta con pallets pesados: debe finalizarla.");
  const campos = {
    ID_1: idn,
    Proveedor: orden.Proveedor,
    Fruta: liberacion.Fruta || orden.Fruta,
    HoraLlegada: v.llegada,
    HoraCierre: v.llegada,
    TotalNeto: v.neto,
    TotalBruto: null, // no se pesó: solo se conoce el neto
    TotalTara: null,
    Bodeguero: v.bodeguero || null,
    ObservacionesProveedor: `[Entrada manual, sin pesaje en la app] ${justificacion}`,
    Operario: usuario?.nombre || "",
    Estado: "Finalizada",
    EstadoAnterior: "Finalizada", // no dispara el correo al proveedor
  };
  const item = abierta ? abierta : await api.add("recepciones", { Title: `Recepción ${fmtFecha(v.llegada)}`, ...campos });
  if (abierta) await api.update("recepciones", abierta.ID, campos);
  await kv.del(kRec(idn));
  await encolar({ tipo: "update", lista: "ordenes", id: orden.ID, campos: { Estado: "Completada" } });
  await parcharOrdenLocal(orden.ID, { Estado: "Completada" });
  await dejarConstancia({ modulo: "recepcion", lista: "recepciones", itemId: item.ID, referencia: `ENTRADA MANUAL · Recepción #${idn} · ${(orden.Proveedor || "").trim()} · ${campos.Fruta}`, cambios: [{ campo: "TotalNeto", etiqueta: "Neto (kg), sin pesaje", antes: null, despues: v.neto }], justificacion });
  return item.ID;
}

// Vuelve a disparar el flujo de correo de una recepción ya cerrada: el
// disparador se activa con Estado = Finalizada y EstadoAnterior = En Proceso.
export async function reenviarResumen(rec) {
  await encolar({ tipo: "update", lista: "recepciones", id: rec.ID, campos: { EstadoAnterior: "En Proceso" } });
}

// ---------------- calidad: liberación de MP ----------------

// PUNTO DE CONTROL del procedimiento: Bodega solo recibe si existe el análisis
// de Calidad (registro "Liberado" en Liberaciones). No basta con que la orden
// diga Estado_calidad = Liberado: la Power App a veces lo marca sin crear el
// registro (orden 30610, 06/10) y el resumen salía sin °Brix/pH/acidez.
// Devuelve { ID_N: fecha de la última liberación }. Sin red usa la última
// copia; si nunca se descargó queda vacío → no se habilita nada.
export async function ordenesLiberadas() {
  try {
    const rows = await api.items("liberaciones", { where: [["Estado", "eq", "Liberado"]], orderby: "ID desc", top: 400, select: ["ID_1", "Created"] });
    const mapa = {};
    for (const r of rows) if (!mapa[r.ID_1]) mapa[r.ID_1] = r.Created;
    // Liberaciones hechas en este equipo y aún en cola también cuentan.
    for (const o of await idb.getAll("outbox"))
      if (o.lista === "liberaciones" && o.campos?.Estado === "Liberado") mapa[o.campos.ID_1] = new Date(o.creado).toISOString();
    await kv.set("cache:liberadas", mapa);
    return mapa;
  } catch {
    return kv.get("cache:liberadas", {});
  }
}

// El ID_N se repite cada año: solo vale una liberación posterior a la orden.
export function liberadaSegun(mapa, orden) {
  const f = mapa[idnDe(orden)];
  if (!f) return false;
  return new Date(f).getTime() >= new Date(orden.Created || 0).getTime() - 86400000;
}

export async function tieneLiberacion(orden) {
  return liberadaSegun(await ordenesLiberadas(), orden);
}

export async function ultimasLiberaciones(fruta, n = 3) {
  try {
    return await api.items("liberaciones", { where: [["Fruta", "eq", fruta], ["Estado", "eq", "Liberado"]], orderby: "ID desc", top: n });
  } catch {
    return [];
  }
}

// Formato M.ASC.02R04: además de °Bx/pH/acidez, la inspección del camión (al llegar), madurez 1–5,
// insectos/pudrición, liberación CON CONDICIÓN (sigue siendo "Liberado", con Condicionado = "Sí"),
// detalle solo en rechazos y análisis micro opcional (queda pendiente de resultado).
// i = { madurez, insectos, pudricion, danos, olor, contaminacion, seguridad, plagas, transporte,
//       condicionado, detalle, micro, responsable }
export async function registrarLiberacion(orden, { brix, ph, acidez, obs, inicio, i = {} }, decision) {
  const ahora = new Date().toISOString();
  const titulo = `Liberación ${fmtFecha(ahora)}`;
  await encolar({
    tipo: "add",
    lista: "liberaciones",
    clave: [["ID_1", "eq", idnDe(orden)], ["Title", "eq", titulo]],
    campos: {
      Title: titulo,
      ID_1: idnDe(orden),
      Proveedor: orden.Proveedor,
      Fruta: orden.Fruta,
      HoraLlegada: inicio || ahora,
      HoraCierre: ahora,
      Estado: decision,
      Operario: usuario?.nombre || "",
      OData__x00b0_Brix: brix,
      PH: ph,
      Acidez: acidez,
      Observaciones: obs || null,
      ...camposInspeccion(i, decision),
    },
  });
  await encolar({ tipo: "update", lista: "ordenes", id: orden.ID, campos: { Estado_calidad: decision } });
  await parcharOrdenLocal(orden.ID, { Estado_calidad: decision });
}

// Historial para Calidad: cada liberación con lo que Bodega recibió después
// (trazabilidad). Se lee por ID desc y se filtra en el equipo: así no depende
// de columnas indexadas aunque las listas pasen los 5.000 ítems.
// Enlace liberación → recepción: mismo ID_N y llegada desde 1 día antes de
// la liberación (el ID_N se repite cada año). Pallets: mismo ID_N y pesados
// entre la llegada y el cierre de esa recepción (igual que detalleRecepcion).
// Solo cuentan recepciones hasta 30 días después de la liberación.
export async function historialLiberaciones(dias = 30) {
  const desde = new Date(Date.now() - dias * 86400000);
  desde.setHours(0, 0, 0, 0);
  const t0 = desde.getTime();
  const fechaLib = (l) => new Date(l.HoraCierre || l.Created).getTime();
  const libs = (await api.items("liberaciones", { orderby: "ID desc", top: Math.max(600, dias * 15) })).filter((l) => fechaLib(l) >= t0);
  if (!libs.length) return [];
  const margen = new Date(t0 - 2 * 86400000);
  const [recs, ordenes, pallets] = await Promise.all([
    api.items("recepciones", {
      where: [["HoraLlegada", "ge", margen]],
      orderby: "HoraLlegada asc",
      top: 3000,
      select: ["ID", "ID_1", "Estado", "TotalNeto", "TotalBruto", "TotalTara", "HoraLlegada", "HoraCierre", "Bodeguero", "Conductor", "Placa", "ObservacionesProveedor", "Lote", "NumeroIngreso"],
    }),
    api.items("ordenes", { orderby: "ID desc", top: Math.max(800, dias * 20), select: ["ID", "OData__x0049_D2", "Created", "FechaProgramada", "CantidadProgramada", "Unidad", "Estado"] }),
    api.items("pallets", {
      where: [["HoraRegistro", "ge", margen]],
      orderby: "HoraRegistro asc",
      top: 5000,
      select: ["ID", "RecepcionID_Num_x002c_", "HoraRegistro", "PesoBruto", "PesoNeto", "Envases", "P_unitario"],
    }),
  ]);
  const por = (rows, k) => rows.reduce((m, r) => ((m[r[k]] ??= []).push(r), m), {});
  const recsDe = por(recs, "ID_1"), ordDe = por(ordenes, "OData__x0049_D2"), palDe = por(pallets, "RecepcionID_Num_x002c_");
  libs.sort((a, b) => fechaLib(b) - fechaLib(a));
  return libs.map((l) => {
    const tl = fechaLib(l);
    const ords = ordDe[l.ID_1] || [];
    const orden = ords.find((o) => new Date(o.Created).getTime() <= tl + 3600000) || ords.find((o) => Math.abs(new Date(o.Created).getTime() - tl) < 30 * 86400000) || null;
    const recepciones = (recsDe[l.ID_1] || []).filter((r) => {
      const t = new Date(r.HoraLlegada).getTime();
      return t >= tl - 86400000 && t <= tl + 30 * 86400000;
    });
    const pals = recepciones.flatMap((r) => {
      const a = new Date(r.HoraLlegada).getTime() - 60000;
      const b = r.HoraCierre ? new Date(r.HoraCierre).getTime() + 60000 : Infinity;
      return (palDe[l.ID_1] || []).filter((p) => {
        const t = new Date(p.HoraRegistro).getTime();
        return t >= a && t <= b;
      });
    });
    const fin = recepciones.filter((r) => r.Estado === "Finalizada");
    const pesosEnv = [...new Set(pals.map((p) => +p.P_unitario || 0).filter(Boolean))];
    return {
      lib: l,
      orden,
      recepciones,
      estadoRecepcion: !recepciones.length ? "Sin recibir" : fin.length === recepciones.length ? "Recibida" : "En proceso",
      netoRecibido: fin.length ? fin.reduce((s, r) => s + (+r.TotalNeto || 0), 0) : null,
      bruto: pals.reduce((s, p) => s + (+p.PesoBruto || 0), 0),
      pallets: pals.length,
      envases: pals.reduce((s, p) => s + (+p.Envases || 0), 0),
      pesoEnvase: pesosEnv.map((x) => x.toLocaleString("es-EC", { maximumFractionDigits: 3 })).join(" / "),
      llegada: recepciones[0]?.HoraLlegada || null,
      cierre: fin.at(-1)?.HoraCierre || null,
      bodeguero: [...new Set(recepciones.map((r) => r.Bodeguero).filter(Boolean))].join(", "),
      conductor: [...new Set(recepciones.map((r) => r.Conductor).filter(Boolean))].join(", "),
      placa: [...new Set(recepciones.map((r) => r.Placa).filter(Boolean))].join(", "),
    };
  });
}

// Columnas nuevas de Liberaciones (formato M.ASC.02R04). Sí/No en texto para que se lean igual en Excel.
export const COLUMNAS_LIBERACION_MP = {
  Responsable: "Text", Madurez: "Number", Insectos: "Text", Pudricion: "Text", DanosMecanicos: "Text",
  OlorPesticida: "Text", ContaminacionFisica: "Text", SeguridadIndustrial: "Text", PlagasTransporte: "Text",
  CondicionesTransporte: "Text", Condicionado: "Text", DetalleRechazo: "Note", AnalisisMicro: "Text",
  MicroAerobios: "Number", MicroMohosLevaduras: "Number", MicroColiformes: "Number", MicroEColi: "Number",
  MicroSalmonella: "Text", MicroFecha: "DateTime", MicroPor: "Text",
};
// Fruta conforme / no conforme NO se guardan: se deducen (recibido = conforme; rechazo de Calidad = no conforme).
export const COLUMNAS_RECEPCION_MP = { Lote: "Text", NumeroIngreso: "Number" };
const sino = (v) => (v === true ? "Sí" : v === false ? "No" : null);
function camposInspeccion(i, decision) {
  return {
    Responsable: i.responsable || null,
    Madurez: i.madurez ?? null,
    Insectos: sino(i.insectos),
    Pudricion: sino(i.pudricion),
    DanosMecanicos: sino(i.danos),
    OlorPesticida: sino(i.olor),
    ContaminacionFisica: sino(i.contaminacion),
    SeguridadIndustrial: i.seguridad === true ? "Cumple" : i.seguridad === false ? "No cumple" : null,
    PlagasTransporte: sino(i.plagas),
    CondicionesTransporte: i.transporte === true ? "OK" : i.transporte === false ? "No OK" : null,
    Condicionado: decision === "Liberado" && i.condicionado ? "Sí" : "No",
    DetalleRechazo: decision === "Rechazado" ? i.detalle || null : null,
    AnalisisMicro: i.micro ? "Sí" : "No",
  };
}

// ---- Bodega: lo conforme de una carga rechazada, lote e ingreso ----
// Calidad rechaza la carga completa; Bodega puede recibir solo la fruta conforme.
export async function tieneRechazo(orden) {
  try {
    const rows = await api.items("liberaciones", { where: [["ID_1", "eq", idnDe(orden)], ["Estado", "eq", "Rechazado"]], top: 1, orderby: "ID desc" });
    if (rows.length) return true;
  } catch {}
  return (await idb.getAll("outbox")).some((o) => o.lista === "liberaciones" && o.campos?.ID_1 === idnDe(orden) && o.campos?.Estado === "Rechazado");
}

// Datos de apoyo del registro M.ASC.02R04 (historial y números de lote por proveedor): llevan nombres de
// proveedores y análisis, así que NO se publican en GitHub Pages; viven en SharePoint junto a
// configuracion.json y se leen con la sesión del usuario (copia en el equipo para trabajar sin señal).
// En el modo demo salen de data/ local (fuera de git).
async function archivoApoyo(nombre) {
  const k = "cache:apoyo:" + nombre;
  try {
    const j = JSON.parse(await api.leerTexto(`${CONFIG.archivoConfig.carpeta}/${nombre}`));
    await kv.set(k, j);
    return j;
  } catch {
    const c = await kv.get(k, null);
    if (c) return c;
    try { return await (await fetch("data/" + nombre, { cache: "no-cache" })).json(); } catch { return null; }
  }
}

// Check Packing: paradas del Excel M.ASC.02R05 (liberaciones antes de la app),
// por lote sin espacios. Vive en SharePoint (no en Pages): historial_paradas.json.
let HIST_PARADAS = null;
export async function historialParadas() {
  if (!HIST_PARADAS) HIST_PARADAS = (await archivoApoyo("historial_paradas.json"))?.porLote || {};
  return HIST_PARADAS;
}

// Lote de MP: L + día del año (3) + año (2) + "-" + número del proveedor para esa fruta.
let SUFIJOS = null;
async function sufijos() {
  if (SUFIJOS) return SUFIJOS;
  SUFIJOS = (await archivoApoyo("sufijos_lote_mp.json")) || { porProveedorFruta: {}, porProveedor: {}, ultimoIngreso: 0 };
  return SUFIJOS;
}
const sinTildes = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
const codigoMP = (fruta) => { const m = /MP0*(\d+)/i.exec(fruta || ""); return m ? "MP" + m[1] : ""; };
const diaDelAnioFecha = (fecha) => { const d = new Date(fecha); return Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 0)) / 86400000); };
export async function sugerirLoteMP(rec) {
  const f = new Date(rec.HoraLlegada || rec.HoraCierre || Date.now());
  const base = `L${String(diaDelAnioFecha(f)).padStart(3, "0")}${String(f.getFullYear()).slice(-2)}`;
  const prov = sinTildes(rec.Proveedor), mp = codigoMP(rec.Fruta);
  let suf = null;
  // 1) el último lote que Bodega puso en el Hub para este proveedor y fruta
  try {
    const prev = await api.items("recepciones", { where: [["Proveedor", "eq", rec.Proveedor], ["Fruta", "eq", rec.Fruta], ["Lote", "ne", null]], orderby: "ID desc", top: 1, select: ["Lote"] });
    const m = prev[0] && /-(\d+)\s*$/.exec(prev[0].Lote || "");
    if (m) suf = m[1];
  } catch {}
  // 2) el registro M.ASC.02R04 de 2026
  if (!suf) { const t = await sufijos(); suf = t.porProveedorFruta[`${prov}|${mp}`] || t.porProveedor[prov] || null; }
  return { base, sufijo: suf, lote: suf ? `${base}-${suf}` : `${base}-` };
}
export async function siguienteIngreso() {
  let max = (await sufijos()).ultimoIngreso || 0;
  try {
    const r = await api.items("recepciones", { where: [["Estado", "eq", "Finalizada"]], orderby: "ID desc", top: 200, select: ["NumeroIngreso"] });
    for (const x of r) max = Math.max(max, +x.NumeroIngreso || 0);
  } catch {}
  return max + 1;
}
// La primera asignación (Bodega) es directa. Cambiar un lote / ingreso ya
// asignado solo lo hace Calidad (aprobadores "calidad") y queda la constancia
// en SolicitudesModificacion (antes → después, quién, cuándo y por qué).
export async function asignarLoteIngreso(rec, { lote, ingreso }, justificacion = "") {
  const cambios = [
    { campo: "Lote", etiqueta: "Lote", antes: rec.Lote || null, despues: lote || null },
    { campo: "NumeroIngreso", etiqueta: "Número de ingreso", antes: rec.NumeroIngreso ?? null, despues: ingreso ?? null },
  ].filter((c) => c.antes !== null && c.antes !== c.despues);
  if (!cambios.length) {
    await encolar({ tipo: "update", lista: "recepciones", id: rec.ID, campos: { Lote: lote || null, NumeroIngreso: ingreso ?? null } });
    return;
  }
  // Lo que estaba vacío también se escribe, en el mismo cambio.
  const extra = [
    { campo: "Lote", etiqueta: "Lote", antes: rec.Lote || null, despues: lote || null },
    { campo: "NumeroIngreso", etiqueta: "Número de ingreso", antes: rec.NumeroIngreso ?? null, despues: ingreso ?? null },
  ].filter((c) => c.antes === null && c.despues !== null);
  await editarDirecto({
    modulo: "recepcion",
    lista: "recepciones",
    item: rec,
    referencia: `Recepción #${rec.ID_1} · ${(rec.Proveedor || "").trim()} · ${rec.Fruta || ""} · ${fmtFecha(rec.HoraCierre, false)}`,
    cambios: [...cambios, ...extra],
    justificacion,
  });
}

// Cambios registrados de un ítem (para mostrar la trazabilidad).
export async function cambiosDe(lista, id) {
  try {
    return await api.items("solicitudes", { where: [["Lista", "eq", lista], ["ItemID", "eq", id]], orderby: "ID asc", top: 100 });
  } catch {
    return [];
  }
}

// Histórico de liberaciones de una fruta: las del Hub + las del Excel M.ASC.02R04 de 2026
// (data/historial_mp.json), lo más reciente primero.
let HIST_MP = null;
export async function historialFruta(orden) {
  const mp = codigoMP(orden.Fruta);
  const hub = await (async () => {
    try { return await api.items("liberaciones", { where: [["Fruta", "eq", orden.Fruta]], orderby: "ID desc", top: 15 }); } catch { return []; }
  })();
  if (!HIST_MP) HIST_MP = (await archivoApoyo("historial_mp.json"))?.porFruta || {};
  const iso = (d) => new Date(d).toISOString().slice(0, 10);
  const filas = hub.map((l) => ({
    iso: iso(l.HoraCierre || l.Created), proveedor: (l.Proveedor || "").trim(), bx: l.OData__x00b0_Brix, ph: l.PH, ac: l.Acidez, mad: l.Madurez,
    est: l.Estado === "Rechazado" ? "RECHAZADO" : l.Condicionado === "Sí" ? "CON CONDICIÓN" : "LIBERADO", obs: l.Observaciones || l.DetalleRechazo || "",
  })).concat((HIST_MP[mp] || []).map((x) => ({ iso: x.f, proveedor: x.p, bx: x.bx, ph: x.ph, ac: x.ac, mad: x.mad, est: x.est, obs: x.obs })));
  filas.sort((a, b) => b.iso.localeCompare(a.iso));
  return filas.map((f) => ({ ...f, fecha: f.iso.split("-").reverse().join("/") }));
}

// ---- Microbiología de materia prima (cuando se marcó "Análisis micro") ----
export async function microPendientesMP() {
  const rows = await api.items("liberaciones", { where: [["AnalisisMicro", "eq", "Sí"]], orderby: "ID desc", top: 400 });
  return rows.filter((r) => !r.MicroFecha);
}
export async function cargarMicroMP(lib, v) {
  await encolar({
    tipo: "update", lista: "liberaciones", id: lib.ID,
    campos: { MicroAerobios: v.aerobios, MicroMohosLevaduras: v.mohos, MicroColiformes: v.coliformes, MicroEColi: v.ecoli, MicroSalmonella: v.salmonella || null, MicroFecha: new Date().toISOString(), MicroPor: usuario?.nombre || "" },
  });
}

// ---- Registro M.ASC.02R04 armado desde el Hub (sin digitar dos veces) ----
// Correlativo R de cada liberación (ID → número), en orden de liberación.
async function numeracionLiberaciones() {
  const fecha = (l) => new Date(l.HoraCierre || l.Created).getTime();
  const libs = (await api.items("liberaciones", { select: ["ID", "HoraCierre", "Created"], orderby: "ID asc", top: 5000 })).sort((a, b) => fecha(a) - fecha(b) || a.ID - b.ID);
  // Cada ancla: índice de su primera liberación y número que le corresponde.
  const anclas = [...CONFIG.registroMP.anclas]
    .sort((a, b) => a.fecha.localeCompare(b.fecha))
    .map((a) => {
      const t = new Date(diaASP(a.fecha)).getTime();
      const i = libs.findIndex((l) => fecha(l) >= t);
      return { i: i < 0 ? libs.length : i, numero: a.numero };
    });
  // Antes de la primera ancla se cuenta hacia atrás desde ella.
  return new Map(libs.map((l, i) => {
    const a = anclas.filter((x) => x.i <= i).pop() || anclas[0];
    return [l.ID, a.numero + (i - a.i)];
  }));
}

// desde / hasta: días "AAAA-MM-DD" (fecha de liberación, hora de Ecuador).
export async function registroRecepcionMP(desde, hasta) {
  const dias = Math.max(1, Math.ceil((Date.now() - new Date(diaASP(desde)).getTime()) / 86400000) + 1);
  const [todas, numero] = await Promise.all([historialLiberaciones(dias), numeracionLiberaciones()]);
  const filas = todas.filter((h) => {
    const d = diaISO(h.lib.HoraCierre || h.lib.Created);
    return d >= desde && d <= hasta;
  });
  const x = (v) => (v === "Sí" ? "SÍ" : v === "No" ? "NO" : v ?? "");
  return filas.slice().reverse().map((h) => {
    const l = h.lib, r = h.recepciones.find((q) => q.Estado === "Finalizada") || h.recepciones[0] || {};
    const estatus = l.Estado === "Rechazado" ? (h.netoRecibido ? "RECHAZADO (SE RECIBIÓ LO CONFORME)" : "RECHAZADO") : l.Condicionado === "Sí" ? "LIBERADO CON CONDICIÓN" : "LIBERADO";
    const micro = l.AnalisisMicro !== "Sí" ? "N/A" : l.MicroFecha ? `Aer ${l.MicroAerobios ?? "-"} · M/L ${l.MicroMohosLevaduras ?? "-"} · Col ${l.MicroColiformes ?? "-"} · E.coli ${l.MicroEColi ?? "-"} · Salm ${l.MicroSalmonella ?? "-"}` : "PENDIENTE";
    // Automático: lo que Bodega recibió es fruta conforme; si Calidad rechazó, hubo fruta no conforme.
    return {
      R: numero.get(l.ID) ?? "",
      Fecha: fmtFecha(l.HoraCierre || l.Created, false),
      LOTE: r.Lote || "",
      "Cantidad en Kg": h.netoRecibido ?? "",
      KARDEX: l.Fruta || "",
      Proveedor: (l.Proveedor || "").trim(),
      "ESTATUS RECIBIDO": estatus,
      "RESPONSABLE RECEPCIÓN": l.Responsable || l.Operario || "",
      detalle: l.DetalleRechazo || "",
      "NÚMERO INGRESO": r.NumeroIngreso ?? "",
      "ºbx": l.OData__x00b0_Brix ?? "",
      pH: l.PH ?? "",
      Acidez: l.Acidez ?? "",
      "Hora liberación": l.HoraCierre ? new Date(l.HoraCierre).toLocaleTimeString("es-EC", { hour: "2-digit", minute: "2-digit", hour12: false }) : "",
      "ºmadurez": l.Madurez ?? "",
      "seguridad industrial": l.SeguridadIndustrial || "",
      Insectos: x(l.Insectos),
      "Daños mecánicos": x(l.DanosMecanicos),
      "Pudrición": x(l.Pudricion),
      "Olor a pesticida": x(l.OlorPesticida),
      "Contaminación física": x(l.ContaminacionFisica),
      "ANALISIS MICRO": micro,
      "FRUTA CONFORME": h.netoRecibido ? "SÍ" : "",
      "FRUTA NO CONFORME": l.Estado === "Rechazado" ? "SÍ" : "",
      "PLAGAS EN EL TRANSPORTE": x(l.PlagasTransporte),
      "CONDICIONES DE TRANSPORTE": l.CondicionesTransporte || "",
      "OBSERVACIONES o INCIDENCIAS": l.Observaciones || "",
    };
  });
}

// ---------------- calidad - planta ----------------

export async function catalogo() {
  try {
    const rows = await api.items("catalogo", { top: 1000 });
    await kv.set("cache:catalogo", rows);
    return rows;
  } catch {
    return kv.get("cache:catalogo", []);
  }
}

// ---- Órdenes de fabricación de Odoo (archivo cifrado junto a la app) ----

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function descifrar(sobre, claveB64) {
  const key = await crypto.subtle.importKey("raw", b64(claveB64), "AES-GCM", false, ["decrypt"]);
  const plano = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(sobre.iv) }, key, b64(sobre.data));
  return JSON.parse(new TextDecoder().decode(plano));
}

// { generado, ofs:[{of, fecha, codigo, producto, cantidad, unidad, estado, lote_odoo}], error? }
export async function cargarOF() {
  if (CONFIG.useMock) return (await import("./mock.js")).ofsDemo();
  try {
    const leer = async (u) => {
      const r = await fetch(`${u}?t=${Date.now()}`, { cache: "no-store" });
      if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
      return r.json();
    };
    // Se leen las dos copias (repositorio directo y Pages) y se usa la más
    // reciente: cada una tiene su propia caché (raw ~5 min, Pages ~10 min) y
    // cualquiera de las dos puede ir atrasada.
    const sobres = (await Promise.allSettled([leer(CONFIG.of.datosDirecto), leer(CONFIG.of.datos)])).filter((r) => r.status === "fulfilled").map((r) => r.value);
    if (!sobres.length) throw new Error("No se pudo descargar el archivo de órdenes");
    let clave = await kv.get("of:clave");
    const abrir = async (k) => (await Promise.all(sobres.map((sb) => descifrar(sb, k)))).sort((a, b) => String(b.generado).localeCompare(String(a.generado)))[0];
    let datos;
    try {
      if (!clave) throw new Error("sin clave");
      datos = await abrir(clave);
    } catch {
      // Clave nueva o aún no descargada: se pide a SharePoint (solo con sesión).
      clave = await api.leerTexto(CONFIG.of.clave);
      datos = await abrir(clave);
      await kv.set("of:clave", clave);
    }
    await kv.set("cache:of", datos);
    return datos;
  } catch (e) {
    console.warn("OF de Odoo:", e);
    const cache = await kv.get("cache:of");
    const msg = e.status === 404 ? "No se encontró la clave en SharePoint (Documentos compartidos/HubRecepcion/clave_of.txt)." : "No se pudieron leer las órdenes de Odoo.";
    return cache ? { ...cache, error: msg + " Se muestra la última copia." } : { ofs: [], error: msg };
  }
}

// Operadores de producción con foto (data/operadores.json, lo exporta el mismo
// script de las OF desde Odoo hr.employee, cifrado con la misma clave). Se lee
// una vez por sesión; sin red, la última copia.
let operadoresMem = null;
export async function cargarOperadores() {
  if (CONFIG.useMock) return (await import("./mock.js")).operadoresDemo();
  if (operadoresMem) return operadoresMem;
  try {
    let sobre = null;
    for (const u of [CONFIG.of.datosDirecto.replace("of_produccion.json", "operadores.json"), CONFIG.of.datos.replace("of_produccion.json", "operadores.json")]) {
      try {
        const r = await fetch(`${u}?t=${Date.now()}`, { cache: "no-store" });
        if (r.ok) {
          sobre = await r.json();
          break;
        }
      } catch {}
    }
    if (!sobre) throw new Error("No se pudo descargar operadores.json");
    let clave = await kv.get("of:clave");
    let datos;
    try {
      if (!clave) throw new Error("sin clave");
      datos = await descifrar(sobre, clave);
    } catch {
      clave = await api.leerTexto(CONFIG.of.clave);
      datos = await descifrar(sobre, clave);
      await kv.set("of:clave", clave);
    }
    operadoresMem = datos.operadores || [];
    await kv.set("cache:operadores", operadoresMem);
    return operadoresMem;
  } catch (e) {
    console.warn("Operadores:", e);
    return (await kv.get("cache:operadores", [])) || [];
  }
}

// ---- fechas "solo día" (Ecuador, UTC-5; SharePoint guarda medianoche local = 05:00Z) ----

export const hoyISO = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
export const diaISO = (iso) => (iso ? new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ }) : "");
export const diaASP = (d) => new Date(`${d}T00:00:00-05:00`).toISOString();
export function sumarDias(d, n) {
  const x = new Date(`${d}T12:00:00-05:00`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toLocaleDateString("en-CA", { timeZone: TZ });
}
export function diaDelAnio(d) {
  const [y, m, dd] = d.split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, dd) - Date.UTC(y, 0, 1)) / 86400000) + 1;
}
export const fmtDia = (d) => (d ? d.split("-").reverse().join("/") : "");

let propOF = null;
async function campoOF() {
  if (propOF === null) propOF = (await api.propiedadDeCampo("lotes", CONFIG.of.columnaLotes)) || "";
  return propOF;
}

// Columna de la cantidad del lote (null si no existe).
export const campoCantidad = () => api.propiedadDeCampo("lotes", CONFIG.of.columnaCantidad);

// Lotes con fecha de producción = ese día (cualquier estado) + nombre de la
// propiedad de la columna OF, para agrupar por orden.
export async function lotesDelDia(d) {
  const prop = await campoOF();
  try {
    const rows = await api.items("lotes", {
      where: [["Fechadeproducci_x00f3_n", "ge", new Date(diaASP(d))], ["Fechadeproducci_x00f3_n", "lt", new Date(diaASP(sumarDias(d, 1)))]],
      orderby: "ID asc",
      top: 500,
    });
    const pend = (await idb.getAll("outbox")).filter((o) => o.lista === "lotes" && o.tipo === "add" && diaISO(o.campos.Fechadeproducci_x00f3_n) === d).map((o) => ({ ...o.campos, ID: null, pendiente: true }));
    const todos = [...rows, ...pend.filter((p) => !rows.some((r) => r.Title === p.Title && (r[prop] || "") === (p[prop] || "")))];
    await kv.set(`cache:lotes:${d}`, todos);
    return { lotes: todos, prop };
  } catch {
    return { lotes: await kv.get(`cache:lotes:${d}`, []), prop };
  }
}

export async function getLote(id) {
  const r = await api.items("lotes", { where: [["ID", "eq", id]], top: 1 });
  return r[0] || null;
}

// Último lote del mismo producto (para sugerir código y mostrar su vida útil).
export async function ultimoLoteDeProducto(catId) {
  if (!catId) return null;
  try {
    return (await api.items("lotes", { where: [["Producto_x002d_CODId", "eq", catId]], orderby: "ID desc", top: 1 }))[0] || null;
  } catch {
    return null;
  }
}

// Regla del código: el último lote del producto con su día del año y año
// cambiados por los de la nueva fecha de elaboración.
//   L2642615 (elab. 21/09 = día 264) → L2782615 para el 05/10 (día 278)
//   HF PB 265 26 → HF PB 278 26
export function sugerirCodigoLote(prev, fechaElab) {
  if (!prev?.Title || !prev.field_2) return null;
  const pd = diaISO(prev.field_2);
  const viejo = [String(diaDelAnio(pd)).padStart(3, "0"), pd.slice(2, 4)];
  const nuevo = [String(diaDelAnio(fechaElab)).padStart(3, "0"), fechaElab.slice(2, 4)];
  const re = new RegExp(`${viejo[0]}(\\s?)${viejo[1]}`);
  if (!re.test(prev.Title)) return null;
  return prev.Title.replace(re, `${nuevo[0]}$1${nuevo[1]}`);
}

export async function crearLote({ codigo, of, fechaProduccion, fechaElab, fechaCad, catId, cantidad = null }) {
  const prop = await campoOF();
  const propCant = await campoCantidad();
  const campos = {
    Title: codigo,
    field_2: diaASP(fechaElab),
    field_3: diaASP(fechaCad),
    field_4: "Programado",
    Fechadeproducci_x00f3_n: diaASP(fechaProduccion),
    ...(catId ? { Producto_x002d_CODId: catId } : {}),
    ...(prop && of ? { [prop]: of } : {}),
    ...(propCant && cantidad ? { [propCant]: cantidad } : {}),
  };
  const clave = [["Title", "eq", codigo], ["Fechadeproducci_x00f3_n", "eq", new Date(diaASP(fechaProduccion))]];
  if (prop && of) clave.push([prop, "eq", of]);
  if (catId) clave.push(["Producto_x002d_CODId", "eq", catId]); // mismo código de lote, otro producto
  await encolar({ tipo: "add", lista: "lotes", clave, campos });
  return campos;
}

// fechaProduccion: la REAL que ratifica Calidad (puede diferir de la de Odoo).
// Si cambia y el lote ya tiene paradas, sus paradas pasan a esa fecha también
// (queda constancia en Solicitudes de modificación).
export async function editarLote(lote, { codigo, fechaElab, fechaCad, fechaProduccion, cantidad }) {
  const campos = { Title: codigo, field_2: diaASP(fechaElab), field_3: diaASP(fechaCad) };
  const propCant = await campoCantidad();
  if (propCant && cantidad !== undefined) campos[propCant] = cantidad;
  const antes = diaISO(lote.Fechadeproducci_x00f3_n);
  const cambiaFecha = fechaProduccion && fechaProduccion !== antes;
  let paradas = [];
  if (cambiaFecha) {
    paradas = await soloDeEsteLote(lote, await registrosCrudosDeLote(lote));
    campos.Fechadeproducci_x00f3_n = diaASP(fechaProduccion);
  }
  await encolar({ tipo: "update", lista: "lotes", id: lote.ID, campos });
  const nuevoTitulo = codigo !== lote.Title;
  for (const p of paradas) {
    const c = { Fecha_produccion: diaASP(fechaProduccion), ...(nuevoTitulo ? { Title: codigo } : {}) };
    await encolar({ tipo: "update", lista: "registros", id: p.ID, campos: c });
  }
  if (cambiaFecha) {
    const Title = nuevoCodigo();
    await encolar({
      tipo: "add",
      lista: "solicitudes",
      clave: [["Title", "eq", Title]],
      campos: {
        Title, Modulo: "planta", Lista: "lotes", ItemID: lote.ID,
        Referencia: `Lote ${lote.Title} · fecha de producción`,
        Cambios: JSON.stringify([{ campo: "Fechadeproducci_x00f3_n", etiqueta: "Fecha de producción", antes, despues: fechaProduccion }]),
        Resumen: `Fecha de producción: ${antes.split("-").reverse().join("/")} → ${fechaProduccion.split("-").reverse().join("/")}${paradas.length ? ` (y sus ${paradas.length} paradas)` : ""}`,
        Justificacion: "Fecha de producción real ratificada por Calidad (la de Odoo era otra).",
        Solicitante: usuario?.nombre || "", SolicitanteCorreo: usuario?.correo || "", Estado: "Aprobada",
        Resolutor: usuario?.nombre || usuario?.correo || "", FechaResolucion: new Date().toISOString(), Directa: true,
      },
    });
  }
}

// Lotes de un rango de fechas de producción (para ubicar las órdenes de Odoo
// cuyos lotes Calidad ratificó en otro día).
export async function lotesRango(desde, hasta) {
  try {
    return await api.items("lotes", {
      where: [["Fechadeproducci_x00f3_n", "ge", new Date(diaASP(desde))], ["Fechadeproducci_x00f3_n", "lt", new Date(diaASP(sumarDias(hasta, 1)))]],
      top: 1000,
    });
  } catch {
    return [];
  }
}

export async function listarLotes() {
  const desde = new Date(Date.now() - CONFIG.diasLotes * 86400000);
  desde.setHours(0, 0, 0, 0);
  try {
    const rows = await api.items("lotes", {
      where: [["field_4", "eq", "Programado"], ["Fechadeproducci_x00f3_n", "ge", desde]],
      orderby: "ID desc",
      top: 300,
    });
    await kv.set("cache:lotes", rows);
    return rows;
  } catch {
    return kv.get("cache:lotes", []);
  }
}

// Paradas del lote: mismo código de lote Y misma fecha de producción (un mismo
// código puede repetirse en otro día, ej. "HF PB 265 26").
// Eliminar un lote y sus paradas (solo Sistemas). Antes se guarda una copia
// completa en SolicitudesModificacion (constancia + respaldo para recuperarlo).
export const esAdministrador = () => !!usuario && usuario.correo === CONFIG.administrador && !usuario.verComo;
// ¿Puede eliminar lotes/paradas? Sistemas o las cuentas de Configuración → eliminadores.
export const puedeEliminar = () => {
  if (!usuario) return false;
  if (esAdministrador()) return true;
  const c = (correoVista() || "").toLowerCase();
  return c === CONFIG.administrador || (CONFIG.eliminadores || []).some((x) => x.toLowerCase() === c);
};

export async function paradasParaEliminar(lote) {
  // sin red: falla (no se borra a medias)
  return soloDeEsteLote(lote, await registrosCrudosDeLote(lote));
}

// Eliminar UNA parada (solo Sistemas): constancia + copia completa en Solicitudes.
export async function eliminarParada(lote, parada, etiqueta, justificacion) {
  if (!puedeEliminar()) throw new Error("Esta cuenta no tiene permiso para eliminar registros.");
  const limpio = Object.fromEntries(Object.entries(parada).filter(([k, v]) => !k.startsWith("odata") && !/^(AuthorId|EditorId|GUID|ComplianceAssetId|FileSystemObjectType|ServerRedirectedEmbedUri|ServerRedirectedEmbedUrl|ContentTypeId|Attachments|OData__UIVersionString)$/.test(k) && v !== null && v !== ""));
  const Title = nuevoCodigo();
  await encolar({
    tipo: "add",
    lista: "solicitudes",
    clave: [["Title", "eq", Title]],
    campos: {
      Title, Modulo: "planta", Lista: "registros", ItemID: parada.ID,
      Referencia: `ELIMINACIÓN · Lote ${lote.Title} · parada ${etiqueta} · producción ${fmtFecha(lote.Fechadeproducci_x00f3_n, false)}`,
      Cambios: JSON.stringify({ eliminado: { parada: limpio } }),
      Resumen: `Parada ${etiqueta} del lote ${lote.Title} eliminada (°Bx ${parada.field_2 ?? "—"} · pH ${parada.field_3 ?? "—"} · acidez ${parada.field_4 ?? "—"})`,
      Justificacion: justificacion,
      Solicitante: usuario?.nombre || "", SolicitanteCorreo: usuario?.correo || "", Estado: "Aprobada",
      Resolutor: usuario?.nombre || usuario?.correo || "", FechaResolucion: new Date().toISOString(), Directa: true,
    },
  });
  await encolar({ tipo: "removeWhere", lista: "registros", where: [["ID", "eq", parada.ID]] });
}

export async function eliminarLote(lote, paradas, justificacion) {
  if (!puedeEliminar()) throw new Error("Esta cuenta no tiene permiso para eliminar registros.");
  const limpio = (x) => Object.fromEntries(Object.entries(x).filter(([k, v]) => !k.startsWith("odata") && !/^(AuthorId|EditorId|GUID|ComplianceAssetId|FileSystemObjectType|ServerRedirectedEmbedUri|ServerRedirectedEmbedUrl|ContentTypeId|Attachments|OData__UIVersionString)$/.test(k) && v !== null && v !== ""));
  const Title = nuevoCodigo();
  await encolar({
    tipo: "add",
    lista: "solicitudes",
    clave: [["Title", "eq", Title]],
    campos: {
      Title, Modulo: "planta", Lista: "lotes", ItemID: lote.ID,
      Referencia: `ELIMINACIÓN · Lote ${lote.Title} · producción ${fmtFecha(lote.Fechadeproducci_x00f3_n, false)}`,
      Cambios: JSON.stringify({ eliminado: { lote: limpio(lote), paradas: paradas.map(limpio) } }),
      Resumen: `Lote ${lote.Title} eliminado con sus ${paradas.length} parada${paradas.length === 1 ? "" : "s"}`,
      Justificacion: justificacion,
      Solicitante: usuario?.nombre || "", SolicitanteCorreo: usuario?.correo || "", Estado: "Aprobada",
      Resolutor: usuario?.nombre || usuario?.correo || "", FechaResolucion: new Date().toISOString(), Directa: true,
    },
  });
  for (const p of paradas) await encolar({ tipo: "removeWhere", lista: "registros", where: [["ID", "eq", p.ID]] });
  await encolar({ tipo: "removeWhere", lista: "lotes", where: [["ID", "eq", lote.ID]] });
  const cache = await kv.get("cache:lotes", []);
  await kv.set("cache:lotes", cache.filter((l) => l.ID !== lote.ID));
}

// Código de producto (catálogo.Ordenamiento = Registros.COD_Producto) del lote.
export async function codDeLote(lote) {
  if (!lote?.Producto_x002d_CODId) return null;
  const p = (await catalogo()).find((c) => c.ID === lote.Producto_x002d_CODId);
  return p?.Ordenamiento ? String(p.Ordenamiento).trim() : null;
}

// Dos productos pueden compartir el código de lote (ej. L3312615 para la pulpa de
// guayaba y la de maracuyá): las paradas de un lote son las de su código, su
// fecha de producción Y su producto. Si ese día no hay otro lote con el mismo
// código, se toman todas (paradas antiguas sin producto siguen apareciendo).
async function soloDeEsteLote(lote, rows) {
  const f = lote.Fechadeproducci_x00f3_n;
  const where = [["Title", "eq", lote.Title]];
  if (f) where.push(["Fechadeproducci_x00f3_n", "ge", new Date(diaASP(diaISO(f)))], ["Fechadeproducci_x00f3_n", "lt", new Date(diaASP(sumarDias(diaISO(f), 1)))]);
  const hermanos = (await api.items("lotes", { where, top: 50 })).filter((l) => l.ID !== lote.ID);
  if (!hermanos.length) return rows;
  const cod = await codDeLote(lote);
  return rows.filter((r) => String(r.COD_Producto || "").trim() === (cod || ""));
}

async function registrosCrudosDeLote(lote) {
  const where = [["Title", "eq", lote.Title]];
  const f = lote.Fechadeproducci_x00f3_n;
  if (f) where.push(["Fecha_produccion", "ge", new Date(diaASP(diaISO(f)))], ["Fecha_produccion", "lt", new Date(diaASP(sumarDias(diaISO(f), 1)))]);
  return api.items("registros", { where, orderby: "ID asc", top: 500 });
}

export async function registrosDeLote(lote) {
  try {
    return await soloDeEsteLote(lote, await registrosCrudosDeLote(lote));
  } catch {
    return [];
  }
}

// Columnas agregadas a Registros (config.registrosExtra) → nombre de
// propiedad REST, o null si todavía no existe la columna en SharePoint.
let colsReg = null;
export async function columnasRegistros() {
  if (!colsReg) {
    colsReg = {};
    for (const [k, nombre] of Object.entries(CONFIG.registrosExtra)) {
      try {
        colsReg[k] = await api.propiedadDeCampo("registros", nombre);
      } catch {
        colsReg[k] = null;
      }
    }
  }
  return colsReg;
}

// Lee las columnas extra de un registro con claves lógicas.
export async function extrasDe(registro) {
  const cols = await columnasRegistros();
  const out = {};
  for (const [k, prop] of Object.entries(cols)) out[k] = prop ? registro[prop] ?? null : null;
  return out;
}

// Última parada registrada de este producto (para precargar sensorial y
// controles PPRO/PCC, que el analista debe CONFIRMAR o corregir).
export async function ultimoRegistroDeProducto(prod) {
  if (!prod?.Ordenamiento) return null;
  try {
    return (await api.items("registros", { where: [["COD_Producto", "eq", prod.Ordenamiento]], orderby: "ID desc", top: 1 }))[0] || null;
  } catch {
    return null;
  }
}

// Etiqueta de parada como en el Excel: 3 · repetición → 3.1, 3.2…
// Parada = «día.parada»: 1.1, 1.2 … el primer día de producción del lote;
// 2.1, 2.2 … si el mismo lote sigue otro día. Un encime de una parada suma un
// tercer dígito: 1.1.1, 1.1.2. Una corrección (re-medición fuera de rango)
// lleva -C: 1.2-C1, 1.1.1-C1.
export function etiquetaParada(r, numRep, dia = 1, numEncime = null) {
  const base = `${dia || 1}.${r.field_1 ?? ""}${numEncime ? `.${numEncime}` : ""}`;
  return r.Repeticion ? `${base}-C${numRep || 1}` : base;
}

// Cambiar el tipo de una parada ya guardada (ej. la 1.2 era la corrección de la
// 1.1) y cerrar el hueco que deja (la 1.3 pasa a ser la 1.2).
// filas: [{ id, n, rep, r, e }] · destino: { tipo: "cor"|"enc"|"nueva", n, e }
// Devuelve las filas con su nueva numeración, en el mismo orden.
export function renumerarParadas(filas, id, destino) {
  const x = filas.map((f) => ({ ...f }));
  const yo = x.find((f) => f.id === id);
  const otras = x.filter((f) => f !== yo);
  const antes = { ...yo };
  const max = (xs) => Math.max(0, ...xs);
  if (destino.tipo === "cor") Object.assign(yo, { n: destino.n, e: destino.e || 0, rep: true, r: max(otras.filter((f) => f.rep && f.n === destino.n && f.e === (destino.e || 0)).map((f) => f.r || 1)) + 1 });
  else if (destino.tipo === "enc") Object.assign(yo, { n: destino.n, e: max(otras.filter((f) => f.n === destino.n).map((f) => f.e)) + 1, rep: false, r: 0 });
  else Object.assign(yo, { n: max(otras.map((f) => f.n)) + 1, e: 0, rep: false, r: 0 });
  // Huecos: correcciones posteriores, encimes posteriores o paradas posteriores.
  if (antes.rep) x.forEach((f) => f !== yo && f.rep && f.n === antes.n && f.e === antes.e && f.r > antes.r && f.r--);
  else if (antes.e) x.forEach((f) => f.n === antes.n && f.e > antes.e && f.e--);
  else if (!x.some((f) => f.n === antes.n)) x.forEach((f) => f.n > antes.n && f.n--);
  return x;
}

// Día de producción del lote: posición de su fecha entre las fechas de
// producción del mismo código de lote y producto.
function diaEnFechas(fechas, dia) {
  const i = [...new Set(fechas)].sort().indexOf(dia);
  return i < 0 ? 1 : i + 1;
}

// Histórico del Excel M.ASC.02R05 (hasta 25/11/2026, antes de la app):
// fechas de producción por «lote|código de producto». Solo cuentan las
// fechas ANTERIORES a la primera que tiene la app para ese lote y producto,
// para no contar dos veces la transición.
let HIST_LOTES = null;
async function historialLotes() {
  if (!HIST_LOTES) HIST_LOTES = (await archivoApoyo("historial_lotes.json"))?.porLote || {};
  return HIST_LOTES;
}
const claveHist = (titulo, codigo) => `${String(titulo || "").toUpperCase().replace(/\s+/g, "")}|${String(codigo || "").trim().toUpperCase()}`;
async function conHistorico(fechas, titulo, codigo) {
  const app = fechas.filter(Boolean);
  if (!codigo || !app.length) return app;
  const hist = (await historialLotes().catch(() => ({})))[claveHist(titulo, codigo)] || [];
  const primera = [...app].sort()[0];
  return [...app, ...hist.filter((d) => d < primera)];
}

// Para confirmar un lote: otras fechas de producción del mismo código y
// producto (app + Excel histórico) y qué día sería esta.
export async function historiaDeLote(codigo, catId, fechaProd, excluirId = null) {
  const out = { app: [], excel: [], dia: 1 };
  if (!codigo || !fechaProd) return out;
  try {
    const rows = await api.items("lotes", { where: [["Title", "eq", codigo]], top: 200, select: ["ID", "Title", "Producto_x002d_CODId", "Fechadeproducci_x00f3_n"] });
    out.app = [...new Set(rows.filter((l) => l.ID !== excluirId && (l.Producto_x002d_CODId || null) === (catId || null)).map((l) => diaISO(l.Fechadeproducci_x00f3_n)).filter((d) => d && d !== fechaProd))].sort();
  } catch {}
  const prod = catId ? (await catalogo().catch(() => [])).find((c) => c.ID === catId) : null;
  const todas = await conHistorico([...out.app, fechaProd], codigo, prod?.Title);
  out.excel = [...new Set(todas.filter((d) => d !== fechaProd && !out.app.includes(d)))].sort();
  out.dia = diaEnFechas(todas, fechaProd);
  return out;
}

export async function diaDeLote(lote) {
  try {
    const rows = await api.items("lotes", { where: [["Title", "eq", lote.Title]], top: 200 });
    const mismos = rows.filter((l) => (l.Producto_x002d_CODId || null) === (lote.Producto_x002d_CODId || null));
    const prod = lote.Producto_x002d_CODId ? (await catalogo()).find((c) => c.ID === lote.Producto_x002d_CODId) : null;
    const fechas = await conHistorico([...mismos, lote].map((l) => diaISO(l.Fechadeproducci_x00f3_n)), lote.Title, prod?.Title);
    return diaEnFechas(fechas, diaISO(lote.Fechadeproducci_x00f3_n));
  } catch {
    return 1;
  }
}

export function evaluarRango(prod, v) {
  // devuelve { campo: "ok" | "bajo" | "alto" | null }
  const chk = (val, min, max) => {
    if (val === null || val === undefined || val === "" || isNaN(val)) return null;
    if (min !== null && min !== undefined && val < min) return "bajo";
    if (max !== null && max !== undefined && val > max) return "alto";
    return min === null && max === null ? null : "ok";
  };
  if (!prod) return {};
  return {
    brix: chk(v.brix, prod.field_3, prod.field_4),
    ph: chk(v.ph, prod.field_5, prod.field_6),
    acidez: chk(v.acidez, prod.field_7, prod.field_8),
    ratio: chk(v.ratio, prod.field_9, prod.field_10),
  };
}

// v.extra = { color, olor, sabor, pproDesinf, pproFiltrado, pcc1, pcc2,
// liberacion, incidente, correcciones, numRep }. Las columnas que aún no
// existen en SharePoint se omiten y se devuelven en "faltan".
export async function registrarParada(lote, prod, v) {
  const cols = await columnasRegistros();
  const campos = {
    Title: lote.Title,
    field_1: v.parada,
    field_2: v.brix,
    field_3: v.ph,
    field_4: v.acidez,
    field_5: v.recorrido ?? null,
    field_6: v.viscosidad ?? null,
    field_7: v.fruta ?? null,
    field_8: v.ratio ?? null,
    field_9: v.responsable,
    Observaciones: v.obs || null,
    Repeticion: !!v.repeticion,
    Fecha_produccion: lote.Fechadeproducci_x00f3_n,
    COD_Producto: prod?.Ordenamiento || null,
  };
  const faltan = [];
  for (const [k, val] of Object.entries(v.extra || {})) {
    if (val === undefined || val === null || val === "") continue;
    if (cols[k]) campos[cols[k]] = val;
    else faltan.push(CONFIG.registrosExtra[k]);
  }
  const clave = [["Title", "eq", lote.Title], ["field_1", "eq", v.parada], ["Repeticion", "eq", !!v.repeticion], ["Fecha_produccion", "eq", new Date(lote.Fechadeproducci_x00f3_n)]];
  if (prod?.Ordenamiento) clave.push(["COD_Producto", "eq", prod.Ordenamiento]); // mismo código de lote, otro producto
  if (cols.numRep && v.extra?.numRep) clave.push([cols.numRep, "eq", v.extra.numRep]);
  if (cols.numEncime && v.extra?.numEncime) clave.push([cols.numEncime, "eq", v.extra.numEncime]);
  await encolar({ tipo: "add", lista: "registros", clave, campos });
  await kv.set("ultimoResponsablePlanta", v.responsable);
  return { campos, faltan };
}

// Microbiología: llega del laboratorio días después y en el 92 % de los lotes
// es igual en todas las paradas (Excel 2026) → se carga una vez por lote y se
// escribe en todas sus paradas.
export async function guardarMicroLote(registros, valores) {
  const cols = await columnasRegistros();
  const campos = {};
  for (const k of ["aerobios", "mohos", "coliformes", "ecoli", "salmonella"]) if (cols[k] && valores[k] !== null && valores[k] !== undefined && valores[k] !== "") campos[cols[k]] = valores[k];
  if (!Object.keys(campos).length) return 0;
  let n = 0;
  for (const r of registros) {
    if (!r.ID) continue;
    await encolar({ tipo: "update", lista: "registros", id: r.ID, campos });
    n++;
  }
  return n;
}

// La muestra de laboratorio se toma por PRODUCTO y FECHA DE FABRICACIÓN (no
// por lote): en un mismo día puede haber varios lotes del mismo producto y
// todos llevan el mismo resultado. Devuelve todas las paradas de ese grupo.
export async function registrosMicroGrupo(codProducto, dia) {
  if (!codProducto || !dia) return [];
  return api.items("registros", {
    where: [["COD_Producto", "eq", codProducto], ["Fecha_produccion", "ge", new Date(diaASP(dia))], ["Fecha_produccion", "lt", new Date(diaASP(sumarDias(dia, 1)))]],
    top: 1000,
  });
}

export async function guardarMicroGrupo(codProducto, dia, valores) {
  return guardarMicroLote(await registrosMicroGrupo(codProducto, dia), valores);
}

export async function cerrarLote(lote) {
  await encolar({ tipo: "update", lista: "lotes", id: lote.ID, campos: { field_4: "Finalizado" } });
  const rows = await kv.get("cache:lotes", []);
  await kv.set("cache:lotes", rows.filter((l) => l.ID !== lote.ID));
}

// ---------------- configuración editable (SharePoint) ----------------

// Responsables de liberación y bodegueros viven en un JSON en SharePoint
// (Documentos compartidos/HubRecepcion/configuracion.json) que Sistemas edita
// desde la app. Si no existe o no hay red, se usa lo de config.js / la copia.
function aplicarConfig(cfg) {
  if (cfg?.parametrosMP && typeof cfg.parametrosMP === "object") CONFIG.parametrosMP = { ...CONFIG.parametrosMP, ...cfg.parametrosMP };
  if (cfg?.accesos && Object.keys(cfg.accesos).length) {
    // La lista guardada reemplaza a la de config.js (así se pueden quitar cuentas).
    CONFIG.accesos = Object.fromEntries(
      Object.entries(cfg.accesos).map(([k, v]) => {
        let mods = v.filter((m) => MODULOS.includes(m));
        if (!(cfg.accesosVersion >= 2) && mods.includes("bodega") && !mods.includes("temp")) mods = [...mods, "temp"];
        // v3: Averías para todas las cuentas que ya tenían acceso (bodega reporta, Calidad libera).
        if (!(cfg.accesosVersion >= 3) && mods.length && !mods.includes("averias")) mods = [...mods, "averias"];
        // v4: Registros R04/R05 para quienes ya los veían (Calidad, Planta, Configuración).
        // (v5: módulo Compras para compras@, más abajo.)
        if (!(cfg.accesosVersion >= 4) && ["calidad", "planta", "config"].some((m) => mods.includes(m))) mods = [...new Set([...mods, "r04", "r05"])];
        // v5: Liberación de equipos para quienes tienen Calidad - Planta.
        if (!(cfg.accesosVersion >= 5) && mods.includes("planta") && !mods.includes("equipos")) mods = [...mods, "equipos"];
        // v6: Reporte de cambio de turno solo para calidad2 (lo envía la analista de Calidad).
        if (!(cfg.accesosVersion >= 6) && k.trim().toLowerCase() === "calidad2@healthyfood.com.ec" && !mods.includes("turno")) mods = [...mods, "turno"];
        // v7: Check Packing (despacho de PT) para las cuentas de Bodega.
        if (!(cfg.accesosVersion >= 7) && ["bodega@healthyfood.com.ec", "bodega2@healthyfood.com.ec"].includes(k.trim().toLowerCase()) && !mods.includes("despacho")) mods = [...mods, "despacho"];
        // v8: Inventario (toma física) para las cuentas de Bodega.
        if (!(cfg.accesosVersion >= 8) && ["bodega@healthyfood.com.ec", "bodega2@healthyfood.com.ec"].includes(k.trim().toLowerCase()) && !mods.includes("inventario")) mods = [...mods, "inventario"];
        return [k.trim().toLowerCase(), mods];
      })
    );
    if (!(cfg.accesosVersion >= 5) && !CONFIG.accesos["compras@healthyfood.com.ec"]) CONFIG.accesos["compras@healthyfood.com.ec"] = ["compras"];
    if (usuario) usuario.accesos = accesosDe(usuario.verComo || usuario.correo);
  }
  if (cfg?.responsablesPlanta?.length) CONFIG.responsablesPlanta = cfg.responsablesPlanta;
  if (cfg?.bodegueros?.length) CONFIG.bodegueros = cfg.bodegueros;
  if (cfg?.contenedores?.length) CONFIG.contenedores = cfg.contenedores;
  if (cfg?.turnosTemperatura?.length) CONFIG.turnosTemperatura = cfg.turnosTemperatura;
  if (cfg?.ventanasTemperatura) CONFIG.ventanasTemperatura = cfg.ventanasTemperatura;
  if (cfg?.aprobadores) CONFIG.aprobadores = { ...CONFIG.aprobadores, ...cfg.aprobadores };
  if (Array.isArray(cfg?.cuentasCalidad)) CONFIG.cuentasCalidad = cfg.cuentasCalidad;
  if (Array.isArray(cfg?.eliminadores)) CONFIG.eliminadores = cfg.eliminadores;
  if (cfg?.inicialesHistoricas) CONFIG.inicialesHistoricas = { ...CONFIG.inicialesHistoricas, ...cfg.inicialesHistoricas };
  // Equipos agregados con "Otro" en Liberación de equipos: [{ area, nombre }].
  // Reporte de cambio de turno: el enlace del webhook del canal de Teams vive SOLO aquí
  // (configuracion.json en SharePoint), nunca en el código publicado en GitHub.
  if (cfg?.reporteTurno) CONFIG.reporteTurno = { ...CONFIG.reporteTurno, ...cfg.reporteTurno };
  // Check Packing: empaque por producto (unidad, contenido por bulto, conservación).
  // Lo editado en la app (configuracion.json) se suma a la base de config.js.
  if (cfg?.empaquesDespacho && typeof cfg.empaquesDespacho === "object") {
    const emp = { ...EMPAQUES_BASE };
    for (const [cod, v] of Object.entries(cfg.empaquesDespacho)) if (v) emp[cod] = { ...(EMPAQUES_BASE[cod] || {}), ...v };
    CONFIG.checkPacking.empaques = emp;
  }
  if (Array.isArray(cfg?.limpiezaEquiposExtra)) CONFIG.limpieza.extra = cfg.limpiezaEquiposExtra.filter((e) => e?.area && e?.nombre);
}

// Liberación de equipos → "Otro": agrega un equipo al catálogo compartido
// (configuracion.json, clave limpiezaEquiposExtra). Se relee el archivo justo
// antes de escribir para no pisar cambios de otra cuenta; si no se puede leer
// (sin señal), NO se escribe (lanza el error).
export async function agregarEquipoLimpieza(nombre, area) {
  const { carpeta, nombre: archivo } = CONFIG.archivoConfig;
  let cfg;
  try {
    cfg = JSON.parse(await api.leerTexto(`${carpeta}/${archivo}`));
  } catch (e) {
    if (e.status !== 404) throw e;
    cfg = (await kv.get("cache:config")) || {};
  }
  const extra = (Array.isArray(cfg.limpiezaEquiposExtra) ? cfg.limpiezaEquiposExtra : []).filter((e) => e?.area);
  const clave = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
  const base = CONFIG.limpieza.areas.find((a) => a.id === area)?.equipos || [];
  const ya = [...base, ...extra.filter((e) => e.area === area).map((e) => e.nombre)].find((n) => clave(n) === clave(nombre));
  if (ya) return { area, nombre: ya };
  const eq = { area, nombre, por: usuario?.correo || "", fecha: new Date().toISOString() };
  cfg.limpiezaEquiposExtra = [...extra, eq];
  await api.escribirArchivo(carpeta, archivo, JSON.stringify(cfg, null, 2));
  await kv.set("cache:config", cfg);
  aplicarConfig(cfg);
  return eq;
}

// Check Packing → «Empaques por producto»: guarda en configuracion.json
// (clave empaquesDespacho) los productos cambiados. Se relee el archivo justo
// antes de escribir para no pisar cambios de otra cuenta; sin señal no se
// escribe (lanza el error). cambios = { CODIGO: {unidad, contenido, conservacion} | null }.
export async function guardarEmpaquesDespacho(cambios) {
  const { carpeta, nombre: archivo } = CONFIG.archivoConfig;
  let cfg;
  try {
    cfg = JSON.parse(await api.leerTexto(`${carpeta}/${archivo}`));
  } catch (e) {
    if (e.status !== 404) throw e;
    cfg = (await kv.get("cache:config")) || {};
  }
  const emp = { ...(cfg.empaquesDespacho || {}) };
  const marca = { por: usuario?.correo || "", fecha: new Date().toISOString() };
  for (const [cod, v] of Object.entries(cambios)) {
    if (v) emp[cod] = { ...v, ...marca };
    else delete emp[cod];
  }
  cfg.empaquesDespacho = emp;
  await api.escribirArchivo(carpeta, archivo, JSON.stringify(cfg, null, 2));
  await kv.set("cache:config", cfg);
  aplicarConfig(cfg);
  return emp;
}

// Al abrir la app NO se espera a SharePoint: se aplica al instante la última
// copia guardada y la versión actual se descarga en segundo plano (con mala
// señal, esperar el archivo dejaba la pantalla en blanco hasta 20 s).
// La pantalla de Configuración sí espera ({ esperar: true }).
// Error al leer configuracion.json (ej. 403: la cuenta no tiene permiso en el sitio).
export let errorConfig = null;

export async function cargarConfig({ esperar = false } = {}) {
  const cache = await kv.get("cache:config");
  // Primera vez en este equipo (sin copia): hay que esperar, porque de ahí
  // salen los accesos de las cuentas agregadas en Configuración.
  if (!cache) esperar = true;
  aplicarConfig(cache);
  // Accesos con los que se va a pintar (los de la copia, no los de config.js).
  const antes = usuario ? JSON.stringify(accesosDe(usuario.correo)) : null;
  const { carpeta, nombre } = CONFIG.archivoConfig;
  const descarga = api
    .leerTexto(`${carpeta}/${nombre}`)
    .then(async (txt) => {
      const cfg = JSON.parse(txt);
      await kv.set("cache:config", cfg);
      aplicarConfig(cfg);
      errorConfig = null;
      // Se pintó con la copia vieja y a esta cuenta le cambiaron los accesos: recargar.
      // Una sola vez por minuto, por si algo no cuadra (nunca en bucle).
      if (!esperar && usuario && antes !== JSON.stringify(accesosDe(usuario.correo))) {
        let ultima = 0;
        try { ultima = Number(sessionStorage.getItem("hub-recepcion:recargaAccesos")) || 0; } catch {}
        if (Date.now() - ultima > 60000) {
          try { sessionStorage.setItem("hub-recepcion:recargaAccesos", String(Date.now())); } catch {}
          location.reload();
        }
      }
      return cfg;
    })
    .catch((e) => {
      console.warn("configuracion.json:", e.message);
      errorConfig = e;
      return cache;
    });
  return esperar ? descarga : cache;
}

export async function guardarConfig(cfg) {
  const { carpeta, nombre } = CONFIG.archivoConfig;
  // Los equipos agregados con "Otro" (Liberación de equipos) los escribe Calidad
  // en el mismo archivo: se conservan los del archivo actual, no los de la pantalla.
  const previo = (await kv.get("cache:config")) || {};
  let extra = previo.limpiezaEquiposExtra;
  let reporteTurno = previo.reporteTurno;
  let empaques = previo.empaquesDespacho;
  try {
    const actual = JSON.parse(await api.leerTexto(`${carpeta}/${nombre}`));
    extra = actual.limpiezaEquiposExtra ?? extra;
    reporteTurno = actual.reporteTurno ?? reporteTurno;
    empaques = actual.empaquesDespacho ?? empaques;
  } catch {}
  // El canal del reporte de turno se conserva si la pantalla no lo manda.
  if (cfg.reporteTurno) reporteTurno = cfg.reporteTurno;
  const datos = { ...cfg, ...(extra ? { limpiezaEquiposExtra: extra } : {}), ...(reporteTurno ? { reporteTurno } : {}), ...(empaques ? { empaquesDespacho: empaques } : {}), accesosVersion: 8, actualizado: new Date().toISOString(), por: usuario?.correo || "" };
  await api.escribirArchivo(carpeta, nombre, JSON.stringify(datos, null, 2));
  await kv.set("cache:config", datos);
  await cargarConfig();
}

// "ET" → "Edwin Tulcán" para registros viejos.
export const nombreResponsable = (r) => CONFIG.inicialesHistoricas[(r || "").trim().toUpperCase()] || r || "";

// ---------------- reporte con las columnas del Excel ----------------

// Encabezados EXACTOS de "MODELO LIBERACIONES 2026" (A…AQ), para pegar con
// Ctrl+V sin mover nada. B y C (sistema anterior) quedan vacías.
export const COLUMNAS_EXCEL = [
  "No.", "CODIGO SISTEMA", "NOMBRE SISTEMA", "CÓDIGO OODO", "NUEVO NOMBRE", "CLIENTE ", "LOTE", "PARADA", "F. ELAB", "F. CAD",
  "ALERTA CONTRAMUESTRA", "RESPONSABLE DE LIBERACIÓN ", "BRIX", "pH", "ACIDEZ", "RATIO", "VISCOSIDAD ", "RECORRIDO ", "% FRUTA",
  "BRIX2", "pH3", "ACIDEZ4", "VISCOSIDAD 5", "RECORRIDO 6", "% FRUTA7", "COLOR", "OLOR", "SABOR", "Columna8", "AEROBIOS",
  "MOHOS Y LEVADURAS", "COLIFORMES", "E. COLI", "SALMONELLA", "PPROP (DESINFECCIÓN) ", "PPROP (FILTRADO) ", "PCC 1 (PASTEURIZADO) ",
  "PPC 2 (CONTROL DE PERNOS Y TUERCAS) ", "LIBERACIÓN", "DETALLE INCIDENTE", "CORRECCIONES", "OBSERVACIONES", "FECHA DE PRODUCCIÓN",
  // No está en el Excel: va al final para no mover las demás (se repite en cada parada del lote).
  "CANTIDAD DEL LOTE",
];

// Filas del reporte entre dos fechas de producción (inclusive). Cada valor
// queda tipado: { t: "n" número | "d" fecha YYYY-MM-DD | "s" texto, v }.
export async function reporteLiberaciones(desde, hasta) {
  const ini = new Date(diaASP(desde));
  const fin = new Date(diaASP(sumarDias(hasta, 1)));
  const [regs, lotes, cat, cols, ofData, propOFLote, propCant] = await Promise.all([
    api.items("registros", { where: [["Fecha_produccion", "ge", ini], ["Fecha_produccion", "lt", fin]], orderby: "ID asc", top: 5000 }),
    api.items("lotes", { where: [["Fechadeproducci_x00f3_n", "ge", ini], ["Fechadeproducci_x00f3_n", "lt", fin]], top: 2000 }),
    catalogo(),
    columnasRegistros(),
    cargarOF().catch(() => ({ ofs: [] })),
    campoOF().catch(() => ""),
    campoCantidad().catch(() => null),
  ]);
  // Producto que no está en el catálogo de liberación (ej. exportación): se
  // toma de la orden de Odoo del lote para que la fila no quede sin producto.
  const ofDelLote = (lote) => (lote && propOFLote ? (ofData.ofs || []).find((o) => o.of === lote[propOFLote]) || null : null);
  const ex = (r, k) => (cols[k] ? r[cols[k]] ?? null : null);
  const loteDe = (r) => {
    const cands = lotes.filter((l) => l.Title === r.Title && diaISO(l.Fechadeproducci_x00f3_n) === diaISO(r.Fecha_produccion));
    if (cands.length < 2) return cands[0] || null;
    const p = prodDe(r);
    return cands.find((l) => (l.Producto_x002d_CODId || null) === (p?.ID || null)) || cands[0];
  };
  const prodDe = (r) => cat.find((c) => (c.Ordenamiento || "").trim() === (r.COD_Producto || "").trim()) || null;
  // Fechas de producción de cada código de lote + producto (para «día.parada»).
  const titulos = [...new Set(regs.map((r) => r.Title).filter(Boolean))];
  const lotesPorTitulo = new Map(
    await Promise.all(titulos.map(async (t) => [t, await api.items("lotes", { where: [["Title", "eq", t]], top: 200, select: ["ID", "Title", "Producto_x002d_CODId", "Fechadeproducci_x00f3_n"] }).catch(() => [])]))
  );
  await historialLotes().catch(() => {});
  const diaDe = (r) => {
    const p = prodDe(r);
    const cat = p?.ID || null;
    const app = (lotesPorTitulo.get(r.Title) || []).filter((l) => (l.Producto_x002d_CODId || null) === cat).map((l) => diaISO(l.Fechadeproducci_x00f3_n)).filter(Boolean);
    const hist = p?.Title && app.length ? (HIST_LOTES || {})[claveHist(r.Title, p.Title)] || [] : [];
    const primera = [...app].sort()[0];
    return diaEnFechas([...app, ...hist.filter((d) => d < primera)], diaISO(r.Fecha_produccion));
  };

  // Orden: fecha de producción, lote, parada, repetición.
  regs.sort((a, b) =>
    (diaISO(a.Fecha_produccion) || "").localeCompare(diaISO(b.Fecha_produccion) || "") ||
    (a.Title || "").localeCompare(b.Title || "") ||
    String(a.COD_Producto || "").localeCompare(String(b.COD_Producto || "")) ||
    (a.field_1 || 0) - (b.field_1 || 0) ||
    (ex(a, "numEncime") || 0) - (ex(b, "numEncime") || 0) ||
    (a.Repeticion ? 1 : 0) - (b.Repeticion ? 1 : 0) ||
    (ex(a, "numRep") || 0) - (ex(b, "numRep") || 0) ||
    a.ID - b.ID
  );

  // T–Y "mediciones no liberadas": en la última medición de cada parada, cuántas
  // anteriores de esa misma parada salieron fuera de rango en cada parámetro.
  const grupos = {};
  for (const r of regs) (grupos[`${r.COD_Producto || ""}|${r.Title}|${diaISO(r.Fecha_produccion)}|${r.field_1}|${ex(r, "numEncime") || 0}`] ||= []).push(r);
  const noLib = new Map();
  for (const g of Object.values(grupos)) {
    if (g.length < 2) continue;
    const prod = prodDe(g[0]);
    const cuenta = { brix: 0, ph: 0, acidez: 0 };
    for (const r of g.slice(0, -1)) {
      const ev = evaluarRango(prod, { brix: r.field_2, ph: r.field_3, acidez: r.field_4 });
      for (const k of Object.keys(cuenta)) if (ev[k] === "bajo" || ev[k] === "alto") cuenta[k]++;
    }
    noLib.set(g[g.length - 1], cuenta);
  }

  const hoy = new Date(diaASP(hoyISO()));
  const N = (v) => ({ t: "n", v: v === null || v === undefined || v === "" ? null : Number(v) });
  const S = (v) => ({ t: "s", v: v === null || v === undefined ? "" : String(v) });
  const D = (iso) => ({ t: "d", v: iso ? diaISO(iso) : "" });
  return regs.map((r, i) => {
    const lote = loteDe(r);
    const prod = prodDe(r);
    const cad = lote?.field_3 || null;
    const alerta = cad ? (new Date(cad) < new Date(hoy.getTime() - 30 * 86400000) ? "ALERTA" : "PRODUCTO DENTRO DE VU") : "";
    const nl = noLib.get(r) || {};
    const cnt = (k) => N(nl[k] || null);
    const fila = [
      N(i + 1), S(""), S(""), S(prod?.Title || ofDelLote(lote)?.codigo || ""), S(prod?.field_1 || (ofDelLote(lote) ? `${ofDelLote(lote).producto} (sin catálogo)` : "")), S(prod?.field_2 || ""), S(r.Title),
      S(etiquetaParada(r, ex(r, "numRep"), diaDe(r), ex(r, "numEncime"))), D(lote?.field_2), D(cad), S(alerta), S(nombreResponsable(r.field_9)),
      N(r.field_2), N(r.field_3), N(r.field_4), N(r.field_8 != null ? Math.round(r.field_8 * 100) / 100 : null), N(r.field_6), N(r.field_5), N(r.field_7),
      cnt("brix"), cnt("ph"), cnt("acidez"), N(null), N(null), N(null),
      S(ex(r, "color")), S(ex(r, "olor")), S(ex(r, "sabor")), S(""),
      N(ex(r, "aerobios")), N(ex(r, "mohos")), N(ex(r, "coliformes")), N(ex(r, "ecoli")), S(ex(r, "salmonella")),
      S(ex(r, "pproDesinf")), S(ex(r, "pproFiltrado")), S(ex(r, "pcc1")), S(ex(r, "pcc2")),
      S(ex(r, "liberacion")), S(ex(r, "incidente")), S(ex(r, "correcciones")), S(r.Observaciones), D(r.Fecha_produccion),
      N(propCant ? lote?.[propCant] : null),
    ];
    // Datos de apoyo (no son columnas del Excel): para el reporte de cambio de turno.
    fila.meta = {
      id: r.ID, creado: r.Created, cod: prod?.Title || ofDelLote(lote)?.codigo || "", nombre: prod?.field_1 || ofDelLote(lote)?.producto || "", cliente: prod?.field_2 || "",
      lote: r.Title, fechaProd: diaISO(r.Fecha_produccion), etiqueta: etiquetaParada(r, ex(r, "numRep"), diaDe(r), ex(r, "numEncime")), correccion: !!r.Repeticion,
      brix: r.field_2, ph: r.field_3, acidez: r.field_4, ev: evaluarRango(prod, { brix: r.field_2, ph: r.field_3, acidez: r.field_4 }),
      pcc1: ex(r, "pcc1"), pcc2: ex(r, "pcc2"), liberacion: ex(r, "liberacion"), incidente: ex(r, "incidente"), responsable: nombreResponsable(r.field_9),
    };
    return fila;
  });
}

// Texto separado por tabulaciones para pegar en Excel. Decimales con coma
// (Excel en español de Ecuador) salvo que se pida punto; fechas dd/mm/aaaa.
export function filasATexto(filas, { encabezados = false, decimal = "," } = {}) {
  const cel = (c) => {
    if (c.t === "n") return c.v === null || isNaN(c.v) ? "" : String(c.v).replace(".", decimal);
    if (c.t === "d") return c.v ? c.v.split("-").reverse().join("/") : "";
    return String(c.v || "").replace(/[\t\r\n]+/g, " ").trim();
  };
  const lineas = filas.map((f) => f.map(cel).join("\t"));
  if (encabezados) lineas.unshift(COLUMNAS_EXCEL.join("\t"));
  return lineas.join("\r\n");
}

// Completar después sensorial / controles / liberación de una parada ya
// guardada (el analista registra primero la medición y luego lo demás).
export async function completarParada(registro, extra) {
  const cols = await columnasRegistros();
  const campos = {};
  for (const [k, val] of Object.entries(extra)) if (cols[k] && val !== undefined) campos[cols[k]] = val === "" ? null : val;
  if (!registro.ID || !Object.keys(campos).length) return false;
  await encolar({ tipo: "update", lista: "registros", id: registro.ID, campos });
  return true;
}

// ---------------- revisión de permisos de SharePoint ----------------
// Listas que necesita cada módulo y con qué nivel.
export const REQUISITOS = {
  compras: { ordenes: "editar" },
  bodega: { ordenes: "editar", liberaciones: "leer", pallets: "editar", recepciones: "editar" },
  calidad: { ordenes: "editar", liberaciones: "editar", recepciones: "leer", pallets: "leer" },
  planta: { lotes: "editar", registros: "editar", catalogo: "leer", solicitudes: "editar" },
  equipos: { limpiezasEq: "editar", hisopadosEq: "editar", asistencia: "leer" },
  despacho: { checkPacking: "editar", checkPackingLineas: "editar", lotes: "leer", registros: "leer", catalogo: "leer" },
  pesos: { controlPesos: "editar", parametrosPeso: "leer", lotes: "leer", catalogo: "leer" },
  temp: { temperaturas: "editar" },
  averias: {},
  config: { parametrosPeso: "editar", catalogo: "leer" },
  r04: { liberaciones: "leer", recepciones: "leer", pallets: "leer", ordenes: "leer" },
  r05: { registros: "leer", lotes: "leer", catalogo: "leer" },
};

// Mensaje de un error de lectura para quien usa la app. Sin permiso (403) no se
// nombran las listas de SharePoint: eso lo ve solo Sistemas.
export const explicarError = (e) => (e.status === 403 ? "Tu cuenta no tiene acceso a esta información. Avisa a Sistemas." : "No se pudo leer SharePoint: " + e.message);

// Para cada cuenta: lo que necesita según sus módulos y lo que tiene en SharePoint.
export async function revisarPermisos(cuentas) {
  const out = [];
  for (const correo of cuentas) {
    const mods = accesosDe(correo);
    const nec = { documentos: "leer" }; // configuración de accesos y clave de las OF
    for (const m of mods) for (const [l, n] of Object.entries(REQUISITOS[m] || {})) if (nec[l] !== "editar") nec[l] = n;
    const listas = {};
    for (const [l, n] of Object.entries(nec)) {
      try {
        const p = await api.permisosDe(l, correo);
        listas[l] = { necesita: n, ...p, ok: n === "editar" ? p.editar : p.leer };
      } catch (e) {
        // 403 = la APP no está autorizada a consultar permisos ajenos (su permiso
        // es AllSites.Write). No dice nada de la cuenta revisada.
        if (e.status === 403) throw new Error("SharePoint no deja consultar desde la app los permisos de otras cuentas");
        listas[l] = { necesita: n, error: e.status === 404 ? "cuenta no encontrada en el sitio" : e.message };
      }
    }
    out.push({ correo, mods, listas });
  }
  return out;
}

// ---------------- solicitudes de modificación ----------------
// Un registro ya guardado no se cambia libremente: quien no es aprobador del
// módulo pide el cambio con justificación (lista SolicitudesModificacion) y un
// aprobador lo aplica o lo rechaza. Los aprobadores pueden editar directo, pero
// igual queda la constancia (Directa = sí) con su justificación.

export async function itemPorId(lista, id) {
  return (await api.items(lista, { where: [["ID", "eq", id]], top: 1 }))[0] || null;
}

// Cambiar el estado de una liberación (Liberado ↔ Rechazado) también cambia el
// estado de Calidad en la orden, que es lo que controla a Bodega.
async function efectosColaterales(lista, cambios) {
  const e = lista === "liberaciones" && cambios.find((c) => c.campo === "Estado" && c.idn);
  // opcional: si la orden ya no existe, no se traba la cola por esto.
  if (e) await encolar({ tipo: "updateWhere", lista: "ordenes", where: [["OData__x0049_D2", "eq", e.idn]], campos: { Estado_calidad: e.despues }, opcional: true });
  // Corregir la fruta de una orden corrige también su liberación y su recepción.
  const f = lista === "ordenes" && cambios.find((c) => c.campo === "Fruta" && c.idn);
  if (f) {
    const desde = new Date(new Date(f.desde || 0).getTime() - 86400000); // el ID_N se repite cada año
    await encolar({ tipo: "updateWhere", lista: "liberaciones", where: [["ID_1", "eq", f.idn], ["HoraCierre", "ge", desde]], campos: { Fruta: f.despues }, opcional: true });
    await encolar({ tipo: "updateWhere", lista: "recepciones", where: [["ID_1", "eq", f.idn], ["HoraLlegada", "ge", desde]], campos: { Fruta: f.despues }, opcional: true });
  }
}
const tocaFruta = (lista, cambios) => lista === "ordenes" && cambios.some((c) => c.campo === "Fruta");

// Constancia de un cambio ya aplicado (antes → después, quién, cuándo y por qué).
async function dejarConstancia({ modulo, lista, itemId, referencia, cambios, justificacion }) {
  const Title = nuevoCodigo();
  await encolar({
    tipo: "add",
    lista: "solicitudes",
    clave: [["Title", "eq", Title]],
    campos: {
      Title, Modulo: modulo, Lista: lista, ItemID: itemId, Referencia: referencia,
      Cambios: JSON.stringify(cambios), Resumen: resumenCambios(cambios), Justificacion: justificacion,
      Solicitante: usuario?.nombre || "", SolicitanteCorreo: usuario?.correo || "", Estado: "Aprobada",
      Resolutor: usuario?.nombre || usuario?.correo || "", FechaResolucion: new Date().toISOString(), Directa: true,
    },
  });
}

export const NOMBRES_MODULO = { planta: "Calidad - Planta", calidad: "Calidad (MP) · liberaciones", recepcion: "Lote e ingreso de recepciones", compras: "Compras · órdenes de recepción" };

export function esAprobador(modulo, correo = correoVista()) {
  const c = (correo || "").toLowerCase();
  return c === CONFIG.administrador || (CONFIG.aprobadores?.[modulo] || []).some((x) => x.toLowerCase() === c);
}

const fmtValor = (v) => (v === null || v === undefined || v === "" ? "—" : typeof v === "number" ? String(Math.round(v * 1000) / 1000).replace(".", ",") : String(v));
export const resumenCambios = (cambios) => cambios.map((c) => `${c.etiqueta}: ${fmtValor(c.antes)} → ${fmtValor(c.despues)}`).join("\n");

async function solicitudesLocales() {
  return (await idb.getAll("outbox")).filter((o) => o.lista === "solicitudes" && o.tipo === "add").map((o) => ({ ...o.campos, pendienteSubir: true }));
}

export async function solicitudesPendientes(modulo) {
  let rows = [];
  try {
    rows = await api.items("solicitudes", { where: [["Modulo", "eq", modulo], ["Estado", "eq", "Pendiente"]], orderby: "ID asc", top: 500 });
    await kv.set(`cache:solicitudes:${modulo}`, rows);
  } catch {
    rows = await kv.get(`cache:solicitudes:${modulo}`, []);
  }
  const resueltas = new Set((await idb.getAll("outbox")).filter((o) => o.lista === "solicitudes" && o.tipo === "update").map((o) => o.id));
  const locales = (await solicitudesLocales()).filter((s) => s.Modulo === modulo && s.Estado === "Pendiente" && !rows.some((r) => r.Title === s.Title));
  return [...rows.filter((r) => !resueltas.has(r.ID)), ...locales];
}

export async function solicitudesRecientes(modulo, dias = 45) {
  const desde = new Date(Date.now() - dias * 86400000);
  return api.items("solicitudes", { where: [["Modulo", "eq", modulo], ["Created", "ge", desde]], orderby: "ID desc", top: 500 });
}

const nuevoCodigo = () => `SM-${Date.now().toString(36).toUpperCase()}`;

// cambios: [{ campo (propiedad SharePoint), etiqueta, antes, despues }]
export async function solicitarModificacion({ modulo, lista, item, referencia, cambios, justificacion, resumen }) {
  const Title = nuevoCodigo();
  await encolar({
    tipo: "add",
    lista: "solicitudes",
    clave: [["Title", "eq", Title]],
    campos: {
      Title, Modulo: modulo, Lista: lista, ItemID: item.ID, Referencia: referencia,
      Cambios: JSON.stringify(cambios), Resumen: resumen || resumenCambios(cambios), Justificacion: justificacion,
      Solicitante: usuario?.nombre || "", SolicitanteCorreo: usuario?.correo || "", Estado: "Pendiente",
    },
  });
  return Title;
}

// Aprobar aplica los valores "después" sobre el registro; rechazar no lo toca.
export async function resolverSolicitud(sol, aprobar, comentario = "") {
  if (!esAprobador(sol.Modulo)) throw new Error("Esta cuenta no puede aprobar cambios de este módulo.");
  if (aprobar) {
    const cambios = JSON.parse(sol.Cambios || "[]");
    if (tocaFruta(sol.Lista, cambios) && !esAdministrador()) throw new Error("El cambio de fruta de una orden ya recibida solo lo aprueba Sistemas.");
    await aplicarCambios(sol.Lista, sol.ItemID, cambios);
  }
  await encolar({
    tipo: "update",
    lista: "solicitudes",
    id: sol.ID,
    campos: { Estado: aprobar ? "Aprobada" : "Rechazada", Resolutor: usuario?.nombre || usuario?.correo || "", FechaResolucion: new Date().toISOString(), ComentarioResolucion: comentario || null },
  });
}

// Aplica los valores "después". Un cambio puede ser de otro registro de la
// misma lista (c.id): ej. al renumerar las paradas de un lote.
async function aplicarCambios(lista, itemId, cambios) {
  const por = new Map();
  for (const c of cambios) {
    const id = c.id ?? itemId;
    if (!por.has(id)) por.set(id, {});
    por.get(id)[c.campo] = c.despues === "" ? null : c.despues;
  }
  for (const [id, campos] of por) await encolar({ tipo: "update", lista, id, campos });
  await efectosColaterales(lista, cambios);
}

// Edición directa de un aprobador: se aplica y queda la constancia.
export async function editarDirecto({ modulo, lista, item, referencia, cambios, justificacion, resumen }) {
  if (!esAprobador(modulo)) throw new Error("Esta cuenta no puede editar directamente: envía una solicitud.");
  if (tocaFruta(lista, cambios) && !esAdministrador()) throw new Error(MSG_FRUTA_FIJA);
  await aplicarCambios(lista, item.ID, cambios);
  const Title = nuevoCodigo();
  await encolar({
    tipo: "add",
    lista: "solicitudes",
    clave: [["Title", "eq", Title]],
    campos: {
      Title, Modulo: modulo, Lista: lista, ItemID: item.ID, Referencia: referencia,
      Cambios: JSON.stringify(cambios), Resumen: resumen || resumenCambios(cambios), Justificacion: justificacion,
      Solicitante: usuario?.nombre || "", SolicitanteCorreo: usuario?.correo || "", Estado: "Aprobada",
      Resolutor: usuario?.nombre || usuario?.correo || "", FechaResolucion: new Date().toISOString(), Directa: true,
    },
  });
}

// ¿Es una cuenta de Calidad (o Sistemas)? Ver CONFIG.cuentasCalidad.
export function esCalidad(correo = correoVista()) {
  const c = (correo || "").toLowerCase();
  return c === CONFIG.administrador || (CONFIG.cuentasCalidad || []).some((x) => x.toLowerCase() === c);
}

// Parada registrada sin sensorial/controles (la llenó Producción): Calidad los completa.
export const pendienteCalidad = (ex) => !ex || !ex.color || !ex.pproDesinf || !ex.pproFiltrado || !ex.pcc1 || !ex.pcc2;

// ¿Le faltan sensorial/controles a esta parada?
export const paradaIncompleta = (ex) => !ex || !ex.color || !ex.pproDesinf || !ex.pproFiltrado || !ex.pcc1 || !ex.pcc2 || !ex.liberacion;

// Lotes de los últimos N días cuyas paradas aún no tienen microbiología
// (los resultados llegan del laboratorio días después).
export async function lotesMicroPendiente(dias = 21) {
  const cols = await columnasRegistros();
  if (!cols.aerobios) return [];
  const desde = new Date(diaASP(sumarDias(hoyISO(), -dias)));
  const [regs, lotes, ofData, prop] = await Promise.all([
    api.items("registros", { where: [["Fecha_produccion", "ge", desde]], top: 5000 }),
    api.items("lotes", { where: [["Fechadeproducci_x00f3_n", "ge", desde]], top: 2000 }),
    cargarOF().catch(() => ({ ofs: [] })),
    campoOF().catch(() => ""),
  ]);
  // Producto que no está en el catálogo de liberación: sus paradas no tienen
  // código, así que el nombre sale de la orden de Odoo del lote.
  const nombreOF = (titulo, fecha) => {
    const l = lotes.find((x) => x.Title === titulo && !x.Producto_x002d_CODId && diaISO(x.Fechadeproducci_x00f3_n) === fecha);
    const o = l && prop ? (ofData.ofs || []).find((x) => x.of === l[prop]) : null;
    return o ? `${o.codigo} · ${o.producto}` : null;
  };
  // Un grupo = producto + fecha de fabricación (puede abarcar varios lotes).
  const grupos = {};
  for (const r of regs) {
    const fecha = diaISO(r.Fecha_produccion);
    const k = `${r.COD_Producto || r.Title}|${fecha}`;
    const g = (grupos[k] ||= { codProducto: r.COD_Producto || null, nombre: r.COD_Producto ? null : nombreOF(r.Title, fecha), fecha, lotes: [], regs: [], paradas: 0, conMicro: 0 });
    g.paradas++;
    g.regs.push(r);
    if (!g.lotes.some((l) => l.lote === r.Title)) g.lotes.push({ lote: r.Title, id: lotes.find((l) => l.Title === r.Title && diaISO(l.Fechadeproducci_x00f3_n) === fecha)?.ID || null });
    if (r[cols.aerobios] !== null && r[cols.aerobios] !== undefined) g.conMicro++;
  }
  return Object.values(grupos)
    .filter((g) => g.conMicro < g.paradas)
    .sort((a, b) => a.fecha.localeCompare(b.fecha));
}

// Sube lo pendiente y espera a que termine (incluida la vuelta extra para lo
// encolado mientras subía). Sin red regresa enseguida.
export async function subirAhora() {
  await sincronizar();
  await sincronizar();
}

// ---------------- Control de pesos ----------------

// Parámetros por producto (lista ParametrosPeso, Title = código de Odoo).
export async function parametrosPeso() {
  try {
    const rows = await api.items("parametrosPeso", { top: 2000 });
    await kv.set("cache:paramPeso", rows);
    return rows;
  } catch {
    return kv.get("cache:paramPeso", []);
  }
}

// Presentación del producto según Odoo o su nombre (sin parámetros):
// { nominal, unidad } o null.
//  - productos por unidad: "weight" de Odoo es la presentación (0,397 kg → 397 g);
//  - granel (weight = 1 "por kilo") y cajas de exportación: del nombre
//    ("PULPA DE MORA 14KG" → 14 kg; "12 X 14 OZ" → 396,9 g por unidad).
export function presentacionDe(of) {
  let gramos = null;
  const uom = of.uom_producto || "";
  if (/^unit|^unidad/i.test(uom) && of.peso_kg > 0) gramos = of.peso_kg * 1000;
  if (!gramos) {
    const oz = (of.producto || "").match(/(\d+(?:[.,]\d+)?)\s*OZ\b/i);
    const m = (of.producto || "").match(/(\d+(?:[.,]\d+)?)\s*(KG|KL|KILOS?|G|GR|GRAMOS?)\b/i);
    if (oz) gramos = Math.round(parseFloat(oz[1].replace(",", ".")) * 28.3495 * 10) / 10;
    else if (m) gramos = parseFloat(m[1].replace(",", ".")) * (/^g/i.test(m[2]) ? 1 : 1000);
  }
  if (!gramos && of.peso_kg > 0 && of.peso_kg !== 1) gramos = of.peso_kg * 1000;
  if (!gramos) return null;
  const unidad = gramos >= 2000 ? "kg" : "g";
  return { nominal: unidad === "kg" ? gramos / 1000 : gramos, unidad };
}

// Clave de la presentación en ParametrosPeso: "PRESENTACION 397 G". En gramos
// se redondea al entero (14 oz = 396,9 g → la misma presentación que 397 g).
export function clavePresentacion(pres) {
  if (!pres) return null;
  const n = pres.unidad === "g" ? Math.round(pres.nominal) : Math.round(pres.nominal * 100) / 100;
  return `PRESENTACION ${n} ${pres.unidad}`.toUpperCase();
}
export const etiquetaPresentacion = (clave) => clave.replace(/^PRESENTACION /, "").replace(/ G$/, " g").replace(/ KG$/, " kg");

// Peso que se espera del producto, en este orden:
//  1) excepción configurada para ese producto (Title = código);
//  2) parámetro de su PRESENTACIÓN (Title = "PRESENTACION 397 G"), que
//     comparten todos los productos de igual peso;
//  3) solo el nominal (Odoo o nombre), sin rango.
// Devuelve { nominal, min, max, unidad, origen, param, clave }.
// Presentación efectiva: la ASIGNADA a mano en ParametrosPeso (fila con el
// código del producto, peso nominal y SIN mínimo/máximo; para productos cuyo
// nombre no dice el peso y que Odoo tiene "por kilo", ej. SALS009 = 5 kg) o la
// deducida de Odoo / del nombre.
const esAsignacion = (p) => p?.PesoNominal && p.PesoMinimo == null && p.PesoMaximo == null;
export function presentacionEfectiva(of, params) {
  const propio = params.find((p) => (p.Title || "").trim().toUpperCase() === (of.codigo || "").trim().toUpperCase());
  if (esAsignacion(propio)) return { nominal: propio.PesoNominal, unidad: propio.Unidad || "g", asignada: true };
  return presentacionDe(of);
}

// Peso que se espera del producto, en este orden:
//  1) excepción del producto (Title = código, CON mínimo/máximo);
//  2) parámetro de su PRESENTACIÓN (Title = "PRESENTACION 397 G"), que
//     comparten todos los productos de igual peso;
//  3) solo el nominal (Odoo, nombre o asignado), sin rango.
// Devuelve { nominal, min, max, unidad, origen, param, clave }.
export function especPeso(of, params) {
  const buscar = (t) => params.find((p) => (p.Title || "").trim().toUpperCase() === t) || null;
  const propio = buscar((of.codigo || "").trim().toUpperCase());
  const pres = presentacionEfectiva(of, params);
  const clave = clavePresentacion(pres);
  if (propio?.PesoNominal && !esAsignacion(propio)) return { nominal: propio.PesoNominal, min: propio.PesoMinimo ?? null, max: propio.PesoMaximo ?? null, unidad: propio.Unidad || "g", origen: "producto", param: propio, clave };
  const dePres = clave ? buscar(clave) : null;
  if (dePres?.PesoNominal) return { nominal: dePres.PesoNominal, min: dePres.PesoMinimo ?? null, max: dePres.PesoMaximo ?? null, unidad: dePres.Unidad || pres.unidad, origen: "presentación", param: dePres, clave };
  if (!pres) return { nominal: null, min: null, max: null, unidad: "g", origen: "sin dato", param: null, clave };
  return { nominal: pres.nominal, unidad: pres.unidad, min: null, max: null, origen: pres.asignada ? "asignada" : "Odoo", param: null, clave };
}

export function estadoPeso(valor, esp) {
  if (valor === null || valor === undefined || isNaN(valor)) return null;
  if (esp.min !== null && esp.min !== undefined && valor < esp.min) return "bajo";
  if (esp.max !== null && esp.max !== undefined && valor > esp.max) return "alto";
  return esp.min === null && esp.max === null ? "sinrango" : "ok";
}

// Alta o cambio de un parámetro (solo administrador).
export async function guardarParametroPeso(p) {
  const campos = {
    Title: p.codigo.trim().toUpperCase(),
    Producto: p.producto || "",
    Cliente: p.cliente || "",
    PesoNominal: p.nominal,
    PesoMinimo: p.min,
    PesoMaximo: p.max,
    Unidad: p.unidad,
    Activo: true,
    Notas: p.notas || null,
  };
  if (p.id) await encolar({ tipo: "update", lista: "parametrosPeso", id: p.id, campos });
  else await encolar({ tipo: "add", lista: "parametrosPeso", clave: [["Title", "eq", campos.Title]], campos });
  await subirAhora();
}

export async function controlesDelDia(d) {
  try {
    const rows = await api.items("controlPesos", {
      where: [["Fecha", "ge", new Date(diaASP(d))], ["Fecha", "lt", new Date(diaASP(sumarDias(d, 1)))]],
      orderby: "HoraInicio asc",
      top: 1000,
    });
    const pend = (await idb.getAll("outbox")).filter((o) => o.lista === "controlPesos" && o.tipo === "add" && diaISO(o.campos.Fecha) === d).map((o) => ({ ...o.campos, pendiente: true }));
    return [...rows, ...pend.filter((p) => !rows.some((r) => r.Title === p.Title))];
  } catch {
    return (await idb.getAll("outbox")).filter((o) => o.lista === "controlPesos" && o.tipo === "add" && diaISO(o.campos.Fecha) === d).map((o) => ({ ...o.campos, pendiente: true }));
  }
}

// Visita en curso: se guarda en el dispositivo mientras se toman muestras
// (si se cierra la app o se va la señal no se pierde nada).
// Puede haber varios controles abiertos a la vez (ej. dos líneas dosificando):
// se guardan por id en "pesos:visitas".
async function mapaVisitas() {
  const m = (await kv.get("pesos:visitas")) || {};
  const vieja = await kv.get("pesos:visita"); // formato anterior: uno solo
  if (vieja?.id) {
    m[vieja.id] = vieja;
    await kv.set("pesos:visitas", m);
    await kv.del("pesos:visita");
  }
  return m;
}
export const visitasEnCurso = async () => Object.values(await mapaVisitas()).sort((a, b) => String(a.inicio).localeCompare(String(b.inicio)));
export const getVisita = async (id) => (await mapaVisitas())[id] || null;
export async function guardarVisitaLocal(v) {
  const m = await mapaVisitas();
  m[v.id] = v;
  await kv.set("pesos:visitas", m);
}
export async function descartarVisita(id) {
  const m = await mapaVisitas();
  delete m[id];
  await kv.set("pesos:visitas", m);
}

export function resumenMuestras(muestras, esp) {
  const pesos = muestras.map((m) => m.peso);
  const n = pesos.length;
  const prom = n ? pesos.reduce((a, b) => a + b, 0) / n : null;
  const fuera = muestras.filter((m) => ["bajo", "alto"].includes(estadoPeso(m.peso, esp))).length;
  return { n, promedio: prom === null ? null : Math.round(prom * 100) / 100, menor: n ? Math.min(...pesos) : null, mayor: n ? Math.max(...pesos) : null, fuera };
}

export async function finalizarVisita(v, { resultado, recomendaciones, estadoSellado }, fotoBlob) {
  const r = resumenMuestras(v.muestras, v.esp);
  const campos = {
    Title: v.id,
    Fecha: diaASP(v.dia),
    HoraInicio: v.inicio,
    HoraFin: new Date().toISOString(),
    OrdenFabricacion: v.of.of,
    CodigoProducto: v.of.codigo,
    Producto: v.of.producto,
    Cliente: v.cliente || "",
    Lote: v.lote || "",
    Parada: v.parada || "",
    Equipo: v.equipo || "",
    Analista: v.analista || usuario?.nombre || "",
    PesoNominal: v.esp.nominal,
    PesoMinimo: v.esp.min,
    PesoMaximo: v.esp.max,
    Unidad: v.esp.unidad,
    NMuestras: r.n,
    Promedio: r.promedio,
    PesoMenor: r.menor,
    PesoMayor: r.mayor,
    FueraDeRango: r.fuera,
    // Detalle legible y ordenado: "1. 10:32 · 398,5 g · OK"
    Muestras: v.muestras.map((m, i) => `${i + 1}. ${fmtHora(m.hora)} · ${String(m.peso).replace(".", ",")} ${v.esp.unidad} · ${m.estado === "ok" ? "OK" : m.estado === "bajo" ? "BAJO" : m.estado === "alto" ? "ALTO" : "—"}`).join("\n"),
    Recomendaciones: recomendaciones || null,
    Resultado: resultado,
    // Opcional: solo en productos donde se verifica el sellado.
    TipoSellado: v.sellado || null,
    EstadoSellado: v.sellado ? estadoSellado || v.estadoSellado || null : null,
  };
  const foto = fotoBlob ? { campo: "Foto", ext: "jpg" } : null;
  // Control reabierto (ya existía en SharePoint): se actualiza la misma fila.
  if (v.spId) await encolar({ tipo: "update", lista: "controlPesos", id: v.spId, campos, foto }, fotoBlob);
  else await encolar({ tipo: "add", lista: "controlPesos", clave: [["Title", "eq", v.id]], campos, foto }, fotoBlob);
  await kv.set("pesos:ultimoEquipo", v.equipo || "");
  await kv.set(`pesos:sellado:${v.of.codigo}`, v.sellado || "");
  await descartarVisita(v.id);
  return campos;
}

export async function getControl(id) {
  return (await api.items("controlPesos", { where: [["ID", "eq", id]], top: 1 }))[0] || null;
}

// "1. 10:32 · 398,5 g · OK" → { peso, hora (ISO del día del control), estado }
export function muestrasDeTexto(texto, dia, esp) {
  return (texto || "")
    .split("\n")
    .map((l) => l.match(/^\s*\d+\.\s*(\d{1,2}:\d{2})\s*·\s*([\d.,]+)\s*\S*\s*·/))
    .filter(Boolean)
    .map((m) => {
      const peso = Number(m[2].replace(",", "."));
      return { peso, hora: new Date(`${dia}T${m[1].padStart(5, "0")}:00-05:00`).toISOString(), estado: estadoPeso(peso, esp) };
    });
}

// Retomar un control ya guardado para seguir tomando muestras: se arma la
// visita local con sus muestras; al terminar se actualiza la MISMA fila.
export async function reabrirControl(c) {
  const dia = diaISO(c.Fecha);
  const esp = { nominal: c.PesoNominal, min: c.PesoMinimo ?? null, max: c.PesoMaximo ?? null, unidad: c.Unidad || "g", origen: "registro" };
  const v = {
    id: c.Title,
    spId: c.ID,
    dia,
    inicio: c.HoraInicio,
    of: { of: c.OrdenFabricacion, codigo: c.CodigoProducto, producto: c.Producto },
    esp,
    cliente: c.Cliente || "",
    parada: c.Parada || "",
    lote: c.Lote || "",
    equipo: c.Equipo || "",
    analista: c.Analista || "",
    recomendaciones: c.Recomendaciones || "",
    resultado: c.Resultado || "",
    sellado: c.TipoSellado || "",
    estadoSellado: c.EstadoSellado || "",
    muestras: muestrasDeTexto(c.Muestras, dia, esp),
  };
  await guardarVisitaLocal(v);
  return v;
}

// Corregir datos de un control guardado (sin tocar las muestras).
export async function editarControl(c, cambios) {
  const campos = {};
  for (const [k, v] of Object.entries({ Parada: cambios.parada, Lote: cambios.lote, Equipo: cambios.equipo, Analista: cambios.analista, Resultado: cambios.resultado, Recomendaciones: cambios.recomendaciones, TipoSellado: cambios.sellado, EstadoSellado: cambios.sellado === "" ? "" : cambios.estadoSellado }))
    if (v !== undefined) campos[k] = v === "" ? null : v;
  await encolar({ tipo: "update", lista: "controlPesos", id: c.ID, campos });
  await subirAhora();
}

// Resultado sugerido de un control: sin muestras fuera → Conforme; hubo fuera
// pero las 2 últimas ya están en rango → Con ajustes; si no → No conforme.
export function resultadoSugerido(muestras, esp) {
  const r = resumenMuestras(muestras, esp);
  if (!r.fuera) return "Conforme";
  const ult = muestras.slice(-2);
  return ult.length === 2 && ult.every((m) => !["bajo", "alto"].includes(estadoPeso(m.peso, esp))) ? "Con ajustes" : "No conforme";
}

const lineaMuestra = (m, i, unidad) =>
  `${i + 1}. ${fmtHora(m.hora)} · ${String(m.peso).replace(".", ",")} ${unidad} · ${m.estado === "ok" ? "OK" : m.estado === "bajo" ? "BAJO" : m.estado === "alto" ? "ALTO" : "—"}`;

// Control hecho SIN rango: aplica el rango configurado hoy, recalcula estado
// de cada muestra, fuera de rango y resultado, y deja constancia en
// Recomendaciones de que el rango se aplicó después (trazabilidad).
export async function aplicarRangoActual(c, nuevo) {
  const dia = diaISO(c.Fecha);
  const esp = { nominal: c.PesoNominal, min: nuevo.min, max: nuevo.max, unidad: c.Unidad || nuevo.unidad || "g" };
  const muestras = muestrasDeTexto(c.Muestras, dia, esp);
  const r = resumenMuestras(muestras, esp);
  const resultado = resultadoSugerido(muestras, esp);
  const nota = `[Rango ${String(nuevo.min).replace(".", ",")}–${String(nuevo.max).replace(".", ",")} ${esp.unidad} aplicado después del control el ${fmtFecha(new Date().toISOString())} por ${usuario?.nombre || ""}; resultado anterior: ${c.Resultado || "—"}]`;
  const campos = {
    PesoMinimo: nuevo.min,
    PesoMaximo: nuevo.max,
    FueraDeRango: r.fuera,
    Resultado: resultado,
    Muestras: muestras.map((m, i) => lineaMuestra(m, i, esp.unidad)).join("\n"),
    Recomendaciones: [c.Recomendaciones, nota].filter(Boolean).join("\n"),
  };
  await encolar({ tipo: "update", lista: "controlPesos", id: c.ID, campos });
  await subirAhora();
  return { ...r, resultado };
}

// Último tipo de sellado usado con este producto (se precarga, opcional).
export const selladoRecordado = (codigo) => kv.get(`pesos:sellado:${codigo}`, "");

export async function eliminarParametroPeso(p) {
  await encolar({ tipo: "removeWhere", lista: "parametrosPeso", where: [["ID", "eq", p.ID]] });
  await subirAhora();
}

// ---------------- Temperaturas de contenedores ----------------
// Una fila por contenedor y turno: Title = "AAAA-MM-DD|06:00|C3" (único), así
// un reintento o una corrección del mismo turno nunca duplica.

export const claveTemp = (dia, turno, id) => `${dia}|${turno}|${id}`;

export function estadoTemp(t, c) {
  if (t === null || t === undefined || isNaN(t)) return null;
  if (c.min != null && t < c.min) return "Bajo";
  if (c.max != null && t > c.max) return "Alto";
  return "OK";
}

// Turno que corresponde a la hora actual: el más cercano (entre 22:00 y las
// 02:00 del día siguiente sigue contando como el de las 22:00 del día anterior).
const aMin = (s) => s.split(":").reduce((h, m) => Number(h) * 60 + Number(m));
export const aMinutos = aMin;
// Hasta qué hora se puede registrar un turno (sin configurar: 2 horas).
export function finTurno(t) {
  const f = CONFIG.ventanasTemperatura?.[t];
  if (f && /^\d{2}:\d{2}$/.test(f)) return f;
  const m = (aMin(t) + 120) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

// Turno que se puede registrar ahora. abierto=false si la hora está fuera de
// todos los horarios: entonces turno/dia apuntan al PRÓXIMO turno (para avisar).
// Un horario que pasa la medianoche pertenece al día en que empezó.
export function turnoActual(ahora = new Date()) {
  const local = new Date(ahora.toLocaleString("en-US", { timeZone: TZ }));
  const min = local.getHours() * 60 + local.getMinutes();
  const hoy = ahora.toLocaleDateString("en-CA", { timeZone: TZ });
  const turnos = [...CONFIG.turnosTemperatura].sort();
  for (const t of turnos) {
    const ini = aMin(t), fin = aMin(finTurno(t));
    const cruza = fin <= ini;
    if (!cruza && min >= ini && min < fin) return { dia: hoy, turno: t, abierto: true, fin: finTurno(t) };
    if (cruza && min >= ini) return { dia: hoy, turno: t, abierto: true, fin: finTurno(t) };
    if (cruza && min < fin) return { dia: sumarDias(hoy, -1), turno: t, abierto: true, fin: finTurno(t) };
  }
  const prox = turnos.find((t) => aMin(t) > min);
  return prox ? { dia: hoy, turno: prox, abierto: false, fin: finTurno(prox) } : { dia: sumarDias(hoy, 1), turno: turnos[0], abierto: false, fin: finTurno(turnos[0]) };
}

export async function temperaturasDelDia(dia) {
  const pend = (await idb.getAll("outbox"))
    .filter((o) => o.lista === "temperaturas" && (o.campos?.Title || o.where?.[0]?.[2] || "").startsWith(dia + "|"))
    .map((o) => ({ ...(o.campos || {}), Title: o.campos?.Title || o.where[0][2], pendiente: true }));
  let rows = [];
  try {
    rows = await api.items("temperaturas", {
      where: [["Fecha", "ge", new Date(diaASP(dia))], ["Fecha", "lt", new Date(diaASP(sumarDias(dia, 1)))]],
      top: 1000,
    });
    await kv.set(`cache:temp:${dia}`, rows);
  } catch {
    rows = await kv.get(`cache:temp:${dia}`, []);
  }
  // lo pendiente (aún sin subir) manda sobre lo leído
  const mapa = new Map(rows.map((r) => [r.Title, r]));
  for (const p of pend) mapa.set(p.Title, { ...(mapa.get(p.Title) || {}), ...p });
  return [...mapa.values()];
}

// apagado: el contenedor estaba apagado en ese turno → sin temperatura, Estado "Apagado".
export async function registrarTemperatura({ dia, turno, contenedor, temperatura, apagado = false, observaciones, bodeguero, existente }, fotoBlob) {
  const titulo = claveTemp(dia, turno, contenedor.id);
  if (apagado) temperatura = null;
  const estado = apagado ? "Apagado" : estadoTemp(temperatura, contenedor);
  const campos = {
    Title: titulo,
    Fecha: diaASP(dia),
    Turno: turno,
    ContenedorId: contenedor.id,
    Contenedor: contenedor.nombre,
    Tipo: contenedor.tipo,
    Temperatura: temperatura,
    Minimo: contenedor.min ?? null,
    Maximo: contenedor.max ?? null,
    Estado: estado,
    Observaciones: observaciones || null,
    Bodeguero: bodeguero || "",
    Operario: usuario?.nombre || "",
    HoraRegistro: new Date().toISOString(),
  };
  const foto = fotoBlob ? { campo: "Foto", ext: "jpg" } : null;
  if (existente) await encolar({ tipo: "updateWhere", lista: "temperaturas", where: [["Title", "eq", titulo]], campos, foto }, fotoBlob);
  else await encolar({ tipo: "add", lista: "temperaturas", clave: [["Title", "eq", titulo]], campos, foto }, fotoBlob);
  await kv.set("ultimoBodeguero", bodeguero || "");
  return { ...campos, pendiente: true };
}

// Lecturas de los últimos N días (para el historial / tendencia).
export async function temperaturasRango(desde, hasta) {
  return api.items("temperaturas", {
    where: [["Fecha", "ge", new Date(diaASP(desde))], ["Fecha", "lt", new Date(diaASP(sumarDias(hasta, 1)))]],
    top: 5000,
  });
}

// Preferencias simples del equipo (p. ej. la última analista que liberó).
export const kvGet = (k, d = null) => kv.get(k, d);
export const kvSet = (k, v) => kv.set(k, v);
