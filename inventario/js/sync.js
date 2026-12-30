// Subida y bajada de conteos. No es una cola de operaciones: cada conteo lleva
// la marca `pend` (número de cambio) hasta que SharePoint lo confirma. Antes de
// crear se busca su IdLocal, así un reintento nunca duplica la fila.
import { CONFIG } from "./config.js";
import { kv, conteos } from "./db.js";
import * as sp from "./sp.js";
import { SesionVencida } from "./auth.js";

const oyentes = new Set();
export const estado = { pend: 0, subiendo: false, error: "", sesionVencida: false, ultima: null, fallas: 0 };
export const alCambiar = (f) => (oyentes.add(f), () => oyentes.delete(f));
const avisar = (datos = false) => oyentes.forEach((f) => f(estado, datos));

const txt = (n) => (n == null ? "" : String(n).replace(".", ","));
const dia = (iso) => (iso ? iso + "T12:00:00Z" : null);
const hora = (iso) => new Date(iso).toLocaleString("es-EC", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).replace(",", "");

// Columnas de la lista: las de siempre (las lee la Power App) + las nuevas.
export function aLista(c) {
  return {
    Title: c.sesion, field_1: c.codigo, ProductoNombre: c.nombre, field_2: c.lote || "SIN_LOTE",
    field_3: txt(c.paquetes ?? 0), field_4: txt(c.contenido ?? 0), field_5: txt(c.total),
    field_6: c.responsable, field_7: hora(c.hora), OperariosConteo: c.operarios,
    Parada: c.parada || "", Ubicacion: c.ubicacion || "",
    EstadoVerificacion: c.estado, ObservacionVerificacion: c.obsVer || "",
    IdLocal: c.id, CantidadOdooUM: c.total, Unidad: c.um, UnidadConteo: c.umConteo, Sueltas: c.sueltas ?? 0, Calculo: c.calculo,
    FechaElaboracion: dia(c.elab), FechaCaducidad: dia(c.cad), CaducidadOdoo: dia(c.cadOdoo),
    ProductoIdOdoo: c.prodId, LoteIdOdoo: c.loteId || null, LoteEnOdoo: c.conLote ? (c.loteId ? "SI" : "NO") : "NO APLICA",
    Reproceso: c.reproceso ? "SI" : "NO", Observacion: c.obs || "", HoraConteo: c.hora, Dispositivo: c.disp,
  };
}
export function deLista(i) {
  const n = (v) => (v == null || v === "" ? null : Number(String(v).replace(",", ".")));
  return {
    id: i.IdLocal, sesion: i.Title, codigo: i.field_1, nombre: i.ProductoNombre, prodId: i.ProductoIdOdoo, um: i.Unidad, umConteo: i.UnidadConteo,
    conLote: i.LoteEnOdoo !== "NO APLICA", lote: i.LoteEnOdoo === "NO APLICA" ? "" : i.field_2, loteId: i.LoteIdOdoo || 0,
    paquetes: n(i.field_3), contenido: n(i.field_4), sueltas: i.Sueltas || 0, total: i.CantidadOdooUM, calculo: i.Calculo,
    elab: (i.FechaElaboracion || "").slice(0, 10), cad: (i.FechaCaducidad || "").slice(0, 10), cadOdoo: (i.CaducidadOdoo || "").slice(0, 10),
    parada: i.Parada || "", ubicacion: i.Ubicacion || "", operarios: i.OperariosConteo || "", responsable: i.field_6 || "", reproceso: i.Reproceso === "SI", obs: i.Observacion || "",
    hora: i.HoraConteo, disp: i.Dispositivo, estado: i.EstadoVerificacion || "PENDIENTE", obsVer: i.ObservacionVerificacion || "", verificadoPor: i.VerificadoPor || "",
    spId: i.ID, pend: 0,
  };
}

async function contarPend() {
  estado.pend = (await conteos.todos()).filter((c) => c.pend).length;
}
async function subirUno(c) {
  const campos = aLista(c);
  let spId = c.spId;
  if (!spId) spId = (await sp.items(CONFIG.sp.detalle, { filtro: `IdLocal eq ${sp.comillas(c.id)}`, campos: ["ID"] }))[0]?.ID;
  if (spId) {
    // Una corrección vuelve a "PENDIENTE"; se limpia quién verificó.
    await sp.cambiar(CONFIG.sp.detalle, spId, { ...campos, VerificadoPor: c.verificadoPor || "" });
  } else spId = (await sp.agregar(CONFIG.sp.detalle, campos)).ID;
  // Si la persona lo corrigió mientras subía, sigue pendiente.
  await conteos.cambiar(c.id, (x) => ({ ...x, spId, falla: "", pend: x.pend === c.pend ? 0 : x.pend }));
}

let enCurso = null;
// Dos pestañas abiertas comparten los conteos pendientes: si suben a la vez,
// ninguna encuentra la fila de la otra y queda repetida. Sube una a la vez; la
// que espera relee la cola cuando le toca y ya no encuentra lo que se subió.
const porTurno = (fn) => (navigator.locks ? navigator.locks.request("hub-inventario-subida", fn) : fn());
export function sincronizar() {
  return (enCurso ||= porTurno(async () => {
    try {
      await contarPend();
      if (CONFIG.demo || !navigator.onLine) {
        estado.error = CONFIG.demo ? "" : "Sin internet";
        return;
      }
      estado.subiendo = true;
      avisar();
      const cola = (await conteos.todos()).filter((c) => c.pend).sort((a, b) => a.hora.localeCompare(b.hora));
      let corte = null, fallas = 0;
      const trabajador = async () => {
        while (cola.length && !corte) {
          const c = cola.shift();
          try {
            await subirUno(c);
            estado.pend = Math.max(0, estado.pend - 1);
            avisar();
          } catch (e) {
            // 4xx = problema de ESA fila: se anota y siguen las demás. Red o sesión: se detiene.
            if (e.status >= 400 && e.status < 500 && ![401, 403, 408, 429].includes(e.status)) {
              fallas++;
              await conteos.cambiar(c.id, (x) => ({ ...x, falla: e.message }));
            } else corte = e;
          }
        }
      };
      await Promise.all([trabajador(), trabajador(), trabajador()]);
      estado.fallas = fallas;
      if (corte) throw corte;
      await subirSesiones();
      await bajar();
      estado.error = estado.fallas ? `${estado.fallas} con error` : "";
      estado.sesionVencida = false;
      estado.ultima = new Date().toISOString();
    } catch (e) {
      estado.error = e.message;
      estado.sesionVencida = e instanceof SesionVencida;
    } finally {
      estado.subiendo = false;
      await contarPend().catch(() => {});
      enCurso = null;
      avisar();
    }
  }));
}

// Trae lo que registraron los otros equipos en una toma (la actual si no se dice).
async function bajar(ses) {
  ses ||= await kv.get("sesion");
  if (!ses) return;
  const k = "bajada:" + ses;
  const desde = await kv.get(k);
  const filas = await sp.items(CONFIG.sp.detalle, { filtro: `Title eq ${sp.comillas(ses)}` + (desde ? ` and Modified ge datetime'${desde}'` : ""), orden: "Modified" });
  let nuevos = 0;
  for (const i of filas) {
    if (!i.IdLocal) continue;
    await conteos.fusionar(deLista(i));
    nuevos++;
  }
  // 2 min de margen por diferencias de reloj entre filas que se escriben a la vez.
  if (filas.length) await kv.set(k, new Date(Date.parse(filas.at(-1).Modified) - 120000).toISOString().slice(0, 19) + "Z");
  if (nuevos) avisar(true);
}

// Para el total: trae todas las tomas pedidas. Falla si alguna no se pudo leer,
// así un total incompleto nunca se muestra como completo.
export async function bajarTomas(nombres) {
  if (CONFIG.demo) return;
  if (!navigator.onLine) throw new Error("Sin internet");
  const cola = [...nombres];
  const uno = async () => {
    while (cola.length) await bajar(cola.shift());
  };
  await Promise.all([uno(), uno(), uno(), uno()]);
  if (estado.listaVieja) throw new Error(estado.listaVieja);
}

// ---------- sesiones de inventario ----------
export async function sesiones(conCerradas = false) {
  let remotas = null;
  if (!CONFIG.demo && navigator.onLine)
    try {
      remotas = (await sp.items(CONFIG.sp.sesiones)).filter((s) => s.Title).map((s) => ({ nombre: s.Title, inicio: (s.field_1 || s.Created).slice(0, 10), cerrada: s.field_3 !== "ABIERTA" }));
      await kv.set("sesiones", remotas);
      estado.listaVieja = "";
    } catch (e) {
      estado.listaVieja = e.message; // se usa la lista guardada; el total lo avisa
    }
  const propias = await kv.get("sesiones:nuevas", []);
  const todas = [...(remotas || (await kv.get("sesiones", []))), ...propias];
  return [...new Map(todas.filter((s) => conCerradas || !s.cerrada).map((s) => [s.nombre, s])).values()].sort((a, b) => b.inicio.localeCompare(a.inicio));
}
// Se puede crear sin señal: el nombre es la clave y varios equipos con el mismo
// nombre terminan en la misma sesión.
export async function crearSesion(nombre, inicio, responsable) {
  await kv.set("sesiones:nuevas", [...(await kv.get("sesiones:nuevas", [])).filter((s) => s.nombre !== nombre), { nombre, inicio, responsable }]);
  sincronizar();
}
async function subirSesiones() {
  const nuevas = await kv.get("sesiones:nuevas", []);
  for (const s of nuevas) {
    const ya = await sp.items(CONFIG.sp.sesiones, { filtro: `Title eq ${sp.comillas(s.nombre)}`, campos: ["ID"] });
    if (!ya.length) await sp.agregar(CONFIG.sp.sesiones, { Title: s.nombre, field_1: dia(s.inicio), field_3: "ABIERTA", field_4: s.responsable || "" });
  }
  if (nuevas.length) {
    await kv.set("sesiones", [...(await kv.get("sesiones", [])), ...nuevas]);
    await kv.set("sesiones:nuevas", []);
  }
}

// ---------- cambios a conteos ----------
export async function guardarConteos(lista) {
  await conteos.guardar(lista.map((c) => ({ ...c, pend: (c.pend || 0) + 1, falla: "" })));
  await contarPend();
  avisar(true);
  sincronizar();
}
export async function editarConteo(id, cambios) {
  await conteos.cambiar(id, (c) => ({ ...c, ...cambios, pend: (c.pend || 0) + 1, falla: "" }));
  await contarPend();
  avisar(true);
  sincronizar();
}
export function arrancar() {
  addEventListener("online", sincronizar);
  addEventListener("offline", () => ((estado.error = "Sin internet"), avisar()));
  document.addEventListener("visibilitychange", () => !document.hidden && sincronizar());
  setInterval(sincronizar, 30000);
  return sincronizar();
}
