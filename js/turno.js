// Reporte de cambio de turno (Calidad → canal "Cambio de turno" de Teams).
//
// Reemplaza el Word "REPORTE TURNO 1 Y 2" que escriben a mano los supervisores
// de Calidad. Lo que ya está en la app se llena solo con lo registrado DENTRO
// del horario del turno (por la hora en que se guardó):
//   · Materia prima recibida: liberaciones de Calidad + lo que Bodega recibió.
//   · Maquinaria: averías de Hub Averías reportadas o atendidas en el turno.
//   · Productos liberados y mediciones (incluye PCC 2 pernos): paradas de Calidad - Planta.
//   · Control de pesos: muestras tomadas en el turno.
//   · Temperaturas de contenedores fuera de rango.
// Lo demás (limpieza, micro, reproceso, despacho, encartonado, mano de obra,
// medio ambiente) lo completa la analista. Sin los campos obligatorios no se
// puede copiar (ver faltantes()).
// Un solo botón: «Copiar para correo» copia el reporte Y lo publica en el canal
// de Teams. La publicación no se muestra en pantalla (pedido de Sistemas): si
// falla queda pendiente y se reintenta sola; su estado solo lo ve Sistemas.
// El enlace del webhook se guarda en configuracion.json (Configuración), no aquí.

import { CONFIG } from "./config.js";
import { el, clear } from "./dom.js";
import * as st from "./store.js";
import { toast, hoja, vacio } from "./ui.js";

const TZ = "America/Guayaquil";
const R = () => CONFIG.reporteTurno;
const K_ENVIADOS = "turno:enviados";
const kBorrador = (dia, turno) => `turno:borrador:${dia}|${turno}`;

const aMin = (s) => String(s).split(":").reduce((h, m) => Number(h) * 60 + Number(m));
const isoLocal = (dia, hhmm) => new Date(`${dia}T${hhmm}:00-05:00`).toISOString();
const horaDe = (x) => new Date(x).toLocaleTimeString("es-EC", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });
const fechaHora = (x) => `${st.fmtDia(st.diaISO(new Date(x).toISOString()))} ${horaDe(x)}`;
const minLocal = (d) => {
  const l = new Date(d.toLocaleString("en-US", { timeZone: TZ }));
  return l.getHours() * 60 + l.getMinutes();
};
const num = (v, dec = 2) => (v === null || v === undefined || v === "" || isNaN(v) ? "—" : Number(v).toLocaleString("es-EC", { maximumFractionDigits: dec }));
// "MANGO-MP00232" → "MP00232 MANGO" (como lo escriben en el reporte)
const frutaCorta = (f) => {
  const m = String(f || "").match(/^(.*?)\s*-\s*([A-Z]+\d+)\s*$/);
  return m ? `${m[2]} ${m[1]}` : String(f || "—");
};
// Para el datetime-local: "2026-12-09T14:30" en hora de Ecuador.
const aInputLocal = (iso) => {
  const d = new Date(new Date(iso).getTime() - 5 * 3600000);
  return d.toISOString().slice(0, 16);
};
const deInputLocal = (v) => (v ? new Date(`${v}:00-05:00`).toISOString() : null);

// ---------------- turno y horario ----------------

// Turno 1: desde inicioDia hasta finTurno1. Turno 2: desde finTurno1 hasta el
// momento de enviar (máximo inicioDia del día siguiente).
export function ventana(dia, turno, ahora = new Date()) {
  const r = R();
  const desde = isoLocal(dia, turno === 1 ? r.inicioDia : r.finTurno1);
  const finNominal = turno === 1 ? isoLocal(dia, r.finTurno1) : isoLocal(st.sumarDias(dia, 1), r.inicioDia);
  const hasta = Math.min(ahora.getTime(), new Date(finNominal).getTime());
  return { desde, hasta: hasta > new Date(desde).getTime() ? new Date(hasta).toISOString() : finNominal };
}

function turnoSugerido(enviados, ahora = new Date()) {
  const hoy = st.hoyISO();
  const m = minLocal(ahora);
  if (m < aMin(R().inicioDia)) return { dia: st.sumarDias(hoy, -1), turno: 2 };
  // El reporte del turno 1 se suele enviar un poco después de las 14:30.
  const t1Enviado = enviados.some((e) => e.dia === hoy && e.turno === 1);
  if (m < aMin(R().finTurno1) + 150 && !t1Enviado) return { dia: hoy, turno: 1 };
  return { dia: hoy, turno: 2 };
}

// ---------------- datos del sistema ----------------

async function materiaPrima(enVentana) {
  const hist = await st.historialLiberaciones(3);
  return hist
    .filter((h) => enVentana(h.lib.HoraCierre || h.lib.Created) || h.recepciones.some((r) => enVentana(r.HoraLlegada) || enVentana(r.HoraCierre)))
    .sort((a, b) => new Date(a.lib.HoraCierre || a.lib.Created) - new Date(b.lib.HoraCierre || b.lib.Created))
    .map((h) => {
      const l = h.lib;
      const rechazo = l.Estado === "Rechazado";
      return {
        fruta: frutaCorta(l.Fruta),
        proveedor: l.Proveedor || "",
        lote: [...new Set(h.recepciones.map((r) => r.Lote).filter(Boolean))].join(", "),
        estado: rechazo ? (h.netoRecibido ? "Rechazado · se recibió lo conforme" : "Rechazado") : l.Condicionado === "Sí" ? "Liberado con condición" : l.Estado || "—",
        color: rechazo ? "malo" : l.Condicionado === "Sí" ? "atencion" : "bueno",
        recepcion: h.estadoRecepcion === "Recibida" ? `Recibida ${num(h.netoRecibido, 0)} kg` : h.estadoRecepcion,
        analisis: `${num(l.OData__x00b0_Brix)} / ${num(l.PH)} / ${num(l.Acidez)}`,
        nota: [l.Observaciones, l.DetalleRechazo].filter(Boolean).join(" · "),
        hora: l.HoraCierre || l.Created,
      };
    });
}

const tipoProducto = (cod) => (/^MPI/i.test(cod) ? "Intermedio" : /^MP/i.test(cod) ? "MP" : "PT");
const NOMBRE_PARAM = { brix: "°Bx", ph: "pH", acidez: "Acidez" };

async function planta(enVentana, dIni, dFin) {
  const filas = await st.reporteLiberaciones(st.sumarDias(dIni, -3), dFin);
  const regs = filas.map((f) => f.meta).filter((m) => m && enVentana(m.creado));
  const grupos = new Map();
  const fuera = [];
  const pcc2 = {};
  let aprob = 0;
  for (const m of regs) {
    const k = `${m.cod}|${m.lote}|${m.fechaProd}`;
    let g = grupos.get(k);
    if (!g) grupos.set(k, (g = { k, cod: m.cod, nombre: m.nombre, cliente: m.cliente, lote: m.lote, paradas: [], n: 0, aprob: 0, pcc2: {}, lib: {} }));
    if (!g.paradas.includes(m.etiqueta)) g.paradas.push(m.etiqueta);
    g.n++;
    const malos = Object.entries(m.ev || {}).filter(([, v]) => v === "bajo" || v === "alto");
    const ok = !malos.length && m.liberacion !== "No liberado";
    if (ok) {
      g.aprob++;
      aprob++;
    } else {
      fuera.push(`${m.lote} · parada ${m.etiqueta}: ${malos.map(([p, v]) => `${NOMBRE_PARAM[p] || p} ${num(m[p])} (${v})`).join(", ") || m.liberacion}${m.incidente ? ` · ${m.incidente}` : ""}`);
    }
    const p2 = m.pcc2 || "Sin dato";
    g.pcc2[p2] = (g.pcc2[p2] || 0) + 1;
    pcc2[p2] = (pcc2[p2] || 0) + 1;
    const lb = m.liberacion || "Sin dato";
    g.lib[lb] = (g.lib[lb] || 0) + 1;
  }
  return { n: regs.length, aprob, fuera, pcc2, lotes: [...grupos.values()] };
}

async function pesos(enVentana, dias) {
  const ctrls = (await Promise.all(dias.map((d) => st.controlesDelDia(d)))).flat();
  const filas = [];
  for (const c of ctrls) {
    const esp = { min: c.PesoMinimo ?? null, max: c.PesoMaximo ?? null, unidad: c.Unidad || "g" };
    const ms = st.muestrasDeTexto(c.Muestras, st.diaISO(c.Fecha), esp).filter((x) => enVentana(x.hora));
    if (!ms.length) continue;
    const f = ms.filter((x) => x.estado === "bajo" || x.estado === "alto").length;
    filas.push({
      producto: [c.CodigoProducto, c.Producto].filter(Boolean).join(" "),
      lote: c.Lote || "",
      n: ms.length,
      fuera: f,
      promedio: ms.reduce((s, x) => s + x.peso, 0) / ms.length,
      unidad: esp.unidad,
      rango: esp.min !== null || esp.max !== null ? `${num(esp.min, 1)}–${num(esp.max, 1)} ${esp.unidad}` : "sin rango",
      resultado: c.Resultado || (c.pendiente ? "Subiendo…" : ""),
      sellado: c.EstadoSellado || "",
    });
  }
  return { filas, n: filas.reduce((s, x) => s + x.n, 0), fuera: filas.reduce((s, x) => s + x.fuera, 0) };
}

// «Apagado» es lo que Bodega encontró en UNA lectura, no el estado actual del
// contenedor: se dice en qué lectura fue y qué marcó la siguiente.
async function temperaturas(enVentana, dias) {
  const ts = (await Promise.all(dias.map((d) => st.temperaturasDelDia(d))))
    .flat()
    .filter((t) => enVentana(t.HoraRegistro))
    .sort((a, b) => new Date(a.HoraRegistro) - new Date(b.HoraRegistro));
  const nombre = (t) => t.Contenedor || t.ContenedorId;
  const apagadas = ts.filter((t) => t.Estado === "Apagado");
  const fuera = ts.filter((t) => t.Estado === "Alto" || t.Estado === "Bajo");
  const apagados = [...new Set(apagadas.map((t) => t.ContenedorId))].map((id) => {
    const suyas = ts.filter((t) => t.ContenedorId === id);
    const off = suyas.filter((t) => t.Estado === "Apagado");
    const ultima = off.at(-1);
    const despues = suyas.slice(suyas.indexOf(ultima) + 1)[0];
    const notas = [...new Set(off.map((t) => t.Observaciones).filter(Boolean))].join(" · ");
    return `${nombre(ultima)}: se encontró apagado en la lectura de las ${off.map((t) => t.Turno).join(" y de las ")}${
      despues ? `; en la siguiente (${despues.Turno}) ya marcó ${num(despues.Temperatura, 1)} °C` : "; no hay otra lectura después en este turno"
    }${notas ? ` · ${notas}` : ""}`;
  });
  return {
    n: ts.length,
    enRango: ts.length - apagadas.length - fuera.length,
    nApagadas: apagadas.length,
    apagados,
    fuera: fuera.map((t) => `${nombre(t)} (lectura de las ${t.Turno}): ${num(t.Temperatura, 1)} °C, ${t.Estado === "Alto" ? "por encima" : "por debajo"} del rango${t.Observaciones ? ` · ${t.Observaciones}` : ""}`),
  };
}
const resumenTemp = (tp) =>
  tp.n ? `${tp.n} lecturas en el turno: ${tp.enRango} en rango, ${tp.fuera.length} fuera de rango${tp.nApagadas ? ` y ${tp.nApagadas} con el contenedor apagado` : ""}.` : "Sin lecturas en el turno.";

async function averias(t0, t1) {
  const res = await fetch(`${CONFIG.averias.url}api/averias?desde=${t0}&hasta=${t1}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Averías respondió ${res.status}`);
  const xs = await res.json();
  return xs
    .filter((a) => a.codigo)
    .sort((a, b) => new Date(a.creado) - new Date(b.creado))
    .map((a) => ({
      id: String(a.id),
      codigo: a.codigo,
      equipo: `${a.equipoNombre || "—"}${a.equipoCodigo ? ` (${a.equipoCodigo})` : ""}`,
      incidencia: [(a.sintomas || []).join(", "), a.descripcion].filter(Boolean).join(" · ") || "—",
      estado: a.resuelto || a.cerrado ? "Atendida" : a.tomado ? "En atención" : "Pendiente",
      parado: !!a.parado,
      hora: a.creado,
    }));
}

async function datosDelSistema(desde, hasta) {
  const t0 = new Date(desde).getTime();
  const t1 = new Date(hasta).getTime();
  const enVentana = (x) => {
    if (!x) return false;
    const t = new Date(x).getTime();
    return t >= t0 && t <= t1;
  };
  const dIni = st.diaISO(desde);
  const dFin = st.diaISO(hasta);
  const dias = dIni === dFin ? [dIni] : [dIni, dFin];
  const out = { errores: {} };
  const paso = async (k, fn) => {
    try {
      out[k] = await fn();
    } catch (e) {
      console.warn("Reporte de turno", k, e);
      out.errores[k] = k === "averias" ? "No se pudo leer Hub Averías: agrega las incidencias a mano." : st.explicarError(e);
    }
  };
  await Promise.all([
    paso("mp", () => materiaPrima(enVentana)),
    paso("planta", () => planta(enVentana, dIni, dFin)),
    paso("pesos", () => pesos(enVentana, dias)),
    paso("temp", () => temperaturas(enVentana, dias)),
    paso("averias", () => averias(t0, t1)),
  ]);
  return out;
}

// ---------------- lo que completa la analista ----------------

const MANUAL = () => ({
  responsable: "",
  mpQueda: "", // "Sí" (se detalla en la tabla) | "No" (no queda MP en planta)
  mpPlanta: [],
  maquinaria: [],
  excluirAverias: [],
  limpieza: { realizados: "", aprobados: "", arranque: "", registro: "", cambioSabor: "" },
  ubicaciones: {},
  micro: { sembrados: "", esterilizar: "", pendientes: "" },
  reproceso: [],
  despacho: [],
  encartonado: [],
  manoObra: [],
  ambiente: { pediluvio: "", banos: "", limpieza: "", patio: "", cerradas: "", pendientes: "", nota: "" },
  observaciones: "",
});

const AMBIENTE = [
  ["pediluvio", "Control de pediluvio", ["OK", "No OK"]],
  ["banos", "Control de baños", ["OK", "No OK"]],
  ["limpieza", "Limpieza y orden en planta", ["OK", "No OK"]],
  ["patio", "Patio de contenedores / bodega / desechos", ["OK", "No OK"]],
  ["cerradas", "Correcciones cerradas", ["Sí", "No", "N/A"]],
  ["pendientes", "Correcciones pendientes de cierre", ["Sí", "No"]],
];
const LIMPIEZA = [
  ["realizados", "Hisopados de superficie realizados"],
  ["aprobados", "Hisopados de superficie aprobados"],
  ["arranque", "Tiempo para arranque de planta (hh:mm)"],
  ["registro", "Estado del registro de limpieza y control de piezas"],
  ["cambioSabor", "Tiempo de cambio de sabor (hh:mm)"],
];
const vacia = (f) => !Object.values(f || {}).some((v) => String(v ?? "").trim());
const lleno = (v) => !!String(v ?? "").trim();

// Campos obligatorios sin llenar: [{ id, t }]. id = atributo data-req del campo
// en pantalla (para marcarlo en rojo y llevar a la analista hasta él).
// Opcionales: maquinaria, micro, reproceso, despacho, encartonado, mano de obra
// y observaciones.
function faltantes(sis, man) {
  const f = [];
  const req = (ok, id, t) => ok || f.push({ id, t });
  req(lleno(man.responsable), "responsable", "Responsable");
  if (man.mpQueda !== "No") {
    const filas = man.mpPlanta.filter((x) => !vacia(x));
    if (!man.mpQueda) req(false, "mpPlanta", "Materia prima en planta: indica si queda o no");
    else if (!filas.length) req(false, "mpPlanta", "Materia prima en planta: detalla qué queda");
    else req(filas.every((x) => lleno(x.producto) && lleno(x.lote) && lleno(x.estado)), "mpPlanta", "Materia prima en planta: completa materia prima, lote y estado en cada fila");
  }
  for (const [k, t] of LIMPIEZA) req(lleno(man.limpieza[k]), `limpieza-${k}`, t);
  if (!sis.planta) req(false, "ubicaciones", "Productos liberados: no se pudieron leer, pulsa «Actualizar datos»");
  else {
    const sin = sis.planta.lotes.filter((g) => !lleno(man.ubicaciones[g.k]));
    req(!sin.length, "ubicaciones", `Ubicación de productos liberados (${sin.map((g) => g.lote).join(", ")})`);
  }
  for (const [k, t] of AMBIENTE) req(lleno(man.ambiente[k]), `ambiente-${k}`, t);
  return f;
}

// ---------------- modelo del reporte (lo usan la tarjeta y la vista HTML) ----------------
// celda: texto | { t, color: "bueno" | "malo" | "atencion" }
// bloque: { tipo: "tabla", titulo, cols, pesos, filas, vacio } | { tipo: "hechos", titulo, hechos: [[k, v]] } | { tipo: "texto", titulo, texto, color }

const colorEstado = (v) => (/^(ok|cumple|s[ií]|liberado|atendida)$/i.test(v) ? "bueno" : /no ok|no cumple|pendiente|rechaz|no liberado|bloqueo/i.test(v) ? "malo" : null);
const conColor = (v) => (colorEstado(v) ? { t: v, color: colorEstado(v) } : v);

function modelo(sis, man, ctx) {
  const secciones = [];
  const err = (k) => (sis.errores[k] ? { tipo: "texto", texto: `⚠ ${sis.errores[k]}`, color: "atencion" } : null);

  const tablaManual = (titulo, cols, claves, filas, pesosCols) => ({
    tipo: "tabla",
    titulo,
    cols,
    pesos: pesosCols,
    filas: filas.filter((f) => !vacia(f)).map((f) => claves.map((k) => conColor(f[k] || ""))),
    enBlanco: true, // sin datos: la tabla queda con una fila vacía para llenar
  });

  // 1 · Materia prima
  const mp = sis.mp || [];
  secciones.push({
    titulo: "1. Materia prima",
    bloques: [
      err("mp"),
      {
        tipo: "tabla",
        titulo: "Materia prima en recepción",
        cols: ["Materia prima", "Proveedor", "Lote", "°Bx / pH / Acidez", "Estado", "Recepción"],
        pesos: [3, 3, 2, 2, 3, 2],
        filas: mp.map((x) => [x.fruta, x.proveedor, x.lote || "por asignar", x.analisis, { t: x.estado, color: x.color }, x.recepcion]),
        vacio: "Sin recepciones de materia prima en el turno",
      },
      mp.some((x) => x.nota) ? { tipo: "texto", titulo: "Novedades de recepción", texto: mp.filter((x) => x.nota).map((x) => `• ${x.fruta} (${x.proveedor}): ${x.nota}`).join("\n") } : null,
      man.mpQueda === "No"
        ? { tipo: "texto", titulo: "Materia prima en planta", texto: "No queda materia prima en planta." }
        : tablaManual("Materia prima en planta", ["Materia prima", "Lote", "Estado"], ["producto", "lote", "estado"], man.mpPlanta, [4, 2, 2]),
    ],
  });

  // 2 · Maquinaria
  const avs = (sis.averias || []).filter((a) => !man.excluirAverias.includes(a.id));
  secciones.push({
    titulo: "2. Maquinaria",
    bloques: [
      err("averias"),
      {
        tipo: "tabla",
        cols: ["Equipo", "Tipo de incidencia", "Atendida / Pendiente"],
        pesos: [2, 5, 2],
        filas: [
          ...avs.map((a) => [`${a.equipo}${a.parado ? " · PARADO" : ""}`, `${a.codigo} · ${horaDe(a.hora)} · ${a.incidencia}`, conColor(a.estado)]),
          ...man.maquinaria.filter((f) => !vacia(f)).map((f) => [f.equipo || "", f.incidencia || "", conColor(f.estado || "")]),
        ],
        enBlanco: true,
      },
    ],
  });

  // 3 · Método / medición
  const pl = sis.planta;
  const ps = sis.pesos;
  const lim = man.limpieza;
  const m3 = [];
  m3.push({ tipo: "hechos", titulo: "Limpieza y control de piezas", hechos: LIMPIEZA.map(([k, t]) => [t, conColor(lim[k] || "")]) });
  m3.push(err("planta"));
  if (pl) {
    m3.push({
      tipo: "tabla",
      titulo: "Productos liberados",
      cols: ["Producto", "Cliente", "Lote", "Paradas", "Mediciones en rango", "PCC 2 pernos", "Tipo", "Ubicación"],
      pesos: [4, 2, 2, 3, 2, 2, 1, 2],
      filas: pl.lotes.map((g) => {
        const noLib = Object.entries(g.lib).filter(([k]) => k !== "Liberado" && k !== "Sin dato");
        const p2 = Object.entries(g.pcc2).map(([k, v]) => (Object.keys(g.pcc2).length > 1 ? `${k} ${v}` : k)).join(" · ");
        return [
          g.nombre || g.cod || "—",
          g.cliente || "—",
          g.lote,
          g.paradas.join(", ") + (noLib.length ? ` (${noLib.map(([k, v]) => `${k}: ${v}`).join(", ")})` : ""),
          { t: `${g.aprob} de ${g.n}`, color: g.aprob === g.n ? "bueno" : "malo" },
          { t: p2, color: g.pcc2["No cumple"] ? "malo" : g.pcc2["Cumple"] === g.n ? "bueno" : null },
          tipoProducto(g.cod),
          man.ubicaciones[g.k] || "",
        ];
      }),
      vacio: "Sin paradas registradas en el turno",
    });
    m3.push({
      tipo: "hechos",
      titulo: "Mediciones de liberación",
      hechos: [
        ["Total de mediciones", String(pl.n)],
        ["Mediciones aprobadas", { t: String(pl.aprob), color: pl.n && pl.aprob === pl.n ? "bueno" : pl.n ? "atencion" : null }],
        ["PCC 2 control de pernos y tuercas", Object.entries(pl.pcc2).map(([k, v]) => `${k}: ${v}`).join(" · ") || "—"],
      ],
    });
    if (pl.fuera.length) m3.push({ tipo: "texto", titulo: "Mediciones fuera de rango o no liberadas", texto: pl.fuera.map((x) => `• ${x}`).join("\n"), color: "atencion" });
  }
  m3.push(err("pesos"));
  if (ps) {
    m3.push({
      tipo: "hechos",
      titulo: "Control de pesos",
      hechos: [
        ["Unidades muestreadas", String(ps.n)],
        ["Pesos fuera de límites", { t: String(ps.fuera), color: ps.n ? (ps.fuera ? "malo" : "bueno") : null }],
      ],
    });
    if (ps.filas.length)
      m3.push({
        tipo: "tabla",
        cols: ["Producto", "Lote", "Muestras", "Fuera", "Promedio", "Rango", "Resultado"],
        pesos: [4, 2, 1, 1, 2, 2, 2],
        filas: ps.filas.map((f) => [f.producto, f.lote, String(f.n), { t: String(f.fuera), color: f.fuera ? "malo" : "bueno" }, `${num(f.promedio, 1)} ${f.unidad}`, f.rango, conColor(f.resultado)]),
      });
  }
  const mi = man.micro;
  m3.push({
    tipo: "hechos",
    titulo: "Microbiología",
    hechos: [
      ["Productos sembrados", mi.sembrados || ""],
      ["Requiere esterilizar material", mi.esterilizar || ""],
      ["Productos pendientes de siembra", mi.pendientes || ""],
    ],
  });
  m3.push(tablaManual("Reproceso", ["Producto", "Lote", "Cantidad", "Destino", "Registro destrucción de empaques revisado"], ["producto", "lote", "cantidad", "destino", "revisado"], man.reproceso, [3, 2, 1, 2, 2]));
  m3.push(tablaManual("Despacho", ["Cliente", "Novedades"], ["cliente", "novedades"], man.despacho, [2, 5]));
  m3.push(tablaManual("Encartonado", ["Pallets", "Desviación"], ["pallets", "desviacion"], man.encartonado, [2, 5]));
  secciones.push({ titulo: "3. Método / medición", bloques: m3 });

  // 4 · Mano de obra
  secciones.push({ titulo: "4. Mano de obra", bloques: [tablaManual(null, ["Nombre", "Desviación"], ["nombre", "desviacion"], man.manoObra, [2, 5])] });

  // 5 · Medio ambiente
  const tp = sis.temp;
  secciones.push({
    titulo: "5. Medio ambiente",
    bloques: [
      { tipo: "hechos", hechos: AMBIENTE.map(([k, t]) => [t, conColor(man.ambiente[k] || "")]) },
      man.ambiente.nota ? { tipo: "texto", texto: man.ambiente.nota } : null,
      err("temp"),
      tp ? { tipo: "texto", titulo: "Temperaturas de contenedores", texto: resumenTemp(tp) } : null,
      tp && tp.fuera.length ? { tipo: "texto", titulo: "Lecturas fuera de rango", texto: tp.fuera.map((x) => `• ${x}`).join("\n"), color: "malo" } : null,
      tp && tp.apagados.length ? { tipo: "texto", titulo: "Contenedores que se encontraron apagados en una lectura", texto: tp.apagados.map((x) => `• ${x}`).join("\n") } : null,
    ],
  });
  if (man.observaciones.trim()) secciones.push({ titulo: "Observaciones", bloques: [{ tipo: "texto", texto: man.observaciones.trim() }] });

  return {
    titulo: `${ctx.demo ? "🧪 PRUEBA (demo) · " : ""}Reporte de cambio de turno · Turno ${ctx.turno} · ${st.fmtDia(ctx.dia)}`,
    responsable: man.responsable || "",
    sub: [`Responsable: ${man.responsable || "—"} · Supervisor de calidad`, `Periodo: ${fechaHora(ctx.desde)} a ${fechaHora(ctx.hasta)}`],
    secciones: secciones.map((s) => ({ ...s, bloques: s.bloques.filter(Boolean).map((b) => (b.tipo === "tabla" && b.enBlanco && !b.filas.length ? { ...b, filas: [b.cols.map(() => "")] } : b)) })),
    pie: `Generado en Hub Recepción por ${ctx.por} · ${fechaHora(new Date())}. Lo marcado con datos de la app sale de los registros guardados en el turno.`,
  };
}

// ---------------- tarjeta adaptable (Teams) ----------------

// compacta = cada fila de tabla en una sola línea de texto (para reportes que
// con columnas pasarían el límite de tamaño de Teams).
function tarjeta(m, { actualizado = false, compacta = false } = {}) {
  const T = (text, o = {}) => ({ type: "TextBlock", text: String(text ?? ""), wrap: true, ...o });
  const COLOR = { bueno: "Good", malo: "Attention", atencion: "Warning" };
  const celda = (c) => (c && typeof c === "object" ? T(c.t || "—", { size: "Small", ...(c.color ? { color: COLOR[c.color], weight: "Bolder" } : {}) }) : T(c === "" || c == null ? "—" : c, { size: "Small" }));
  const fila = (cells, pesos, enc) => ({
    type: "ColumnSet",
    spacing: enc ? "Small" : "None",
    separator: !enc,
    ...(enc ? { style: "emphasis" } : {}),
    columns: cells.map((c, i) => ({ type: "Column", width: pesos?.[i] || "stretch", items: [enc ? T(c, { size: "Small", weight: "Bolder" }) : celda(c)] })),
  });
  const bloque = (b) => {
    const out = [];
    const plano = (c) => (c && typeof c === "object" ? c.t : c) || "—";
    if (b.titulo) out.push(T(b.titulo, { weight: "Bolder", spacing: "Medium" }));
    if (compacta && b.tipo === "tabla" && b.filas.length) {
      out.push(T([b.cols.join(" | "), ...b.filas.map((f) => `• ${f.map(plano).join(" | ")}`)].join("\n\n"), { size: "Small", spacing: "Small" }));
    } else if (compacta && b.tipo === "hechos") {
      out.push(T(b.hechos.map(([k, v]) => `${k}: ${plano(v)}`).join("\n\n"), { size: "Small", spacing: "Small" }));
    } else if (b.tipo === "tabla") {
      if (!b.filas.length) out.push(T(b.vacio || "Sin novedades", { isSubtle: true, size: "Small", spacing: "Small" }));
      else out.push({ type: "Container", spacing: "Small", items: [fila(b.cols, b.pesos, true), ...b.filas.map((f) => fila(f, b.pesos, false))] });
    } else if (b.tipo === "hechos") {
      out.push({ type: "Container", spacing: "Small", items: b.hechos.map(([k, v]) => fila([k, v], [3, 2], false)) });
    } else {
      out.push(T(b.texto, { size: "Small", spacing: "Small", ...(b.color ? { color: COLOR[b.color] } : {}) }));
    }
    return out;
  };
  const body = [
    {
      type: "Container",
      style: "emphasis",
      bleed: true,
      items: [T(m.titulo + (actualizado ? " (actualizado)" : ""), { size: "Large", weight: "Bolder" }), ...m.sub.map((s) => T(s, { spacing: "None", isSubtle: true }))],
    },
    ...m.secciones.flatMap((s) => [T(s.titulo.toUpperCase(), { size: "Medium", weight: "Bolder", color: "Accent", spacing: "Large", separator: true }), ...s.bloques.flatMap(bloque)]),
    T(m.pie, { size: "Small", isSubtle: true, spacing: "Large" }),
  ];
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: { $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4", msteams: { width: "Full" }, body },
      },
    ],
  };
}

const LIMITE_TEAMS = 27000; // Teams rechaza mensajes de más de ~28 KB
const bytes = (s) => new TextEncoder().encode(s).length;

async function enviarATeams(m, actualizado) {
  const url = R().webhook;
  if (!url) throw new Error("Falta pegar el enlace del canal en Configuración");
  let cuerpo = JSON.stringify(tarjeta(m, { actualizado }));
  if (bytes(cuerpo) > LIMITE_TEAMS) cuerpo = JSON.stringify(tarjeta(m, { actualizado, compacta: true }));
  if (bytes(cuerpo) > LIMITE_TEAMS) throw new Error(`El reporte pesa ${Math.round(bytes(cuerpo) / 1024)} KB y Teams no lo acepta`);
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: cuerpo });
  if (!res.ok) throw new Error(`Teams respondió ${res.status}${res.statusText ? " " + res.statusText : ""}`);
}

// Lo que identifica el contenido (sin la hora de corte ni la del pie): copiar
// dos veces lo mismo publica una sola vez.
const huellaDe = (m) => JSON.stringify([m.titulo, m.responsable, m.secciones]);

// Deja el reporte copiado en la lista de este equipo y lo manda al canal.
async function registrarCopia(m, ctx) {
  const lista = await st.kvGet(K_ENVIADOS, []);
  const mismos = lista.filter((e) => e.dia === ctx.dia && e.turno === ctx.turno);
  if (mismos[0] && huellaDe(mismos[0].modelo) === huellaDe(m)) return subirPendientes();
  const reg = { id: Date.now().toString(36), dia: ctx.dia, turno: ctx.turno, enviado: new Date().toISOString(), por: ctx.por, modelo: m, pendiente: true, actualizado: mismos.some((e) => !e.pendiente) };
  // Una versión anterior del mismo turno que aún no salió ya no hace falta.
  await st.kvSet(K_ENVIADOS, [reg, ...lista.filter((e) => !(e.pendiente && e.dia === ctx.dia && e.turno === ctx.turno))].slice(0, 40));
  return subirPendientes();
}

// Publica lo pendiente (también lo llama app.js al abrir la app, al volver la
// señal y cada cierto tiempo). Nunca dos a la vez, para no duplicar mensajes.
let enCurso = null;
export function subirPendientes() {
  enCurso = (enCurso || Promise.resolve()).then(async () => {
    if (!navigator.onLine) return;
    const limite = Date.now() - 3 * 86400000;
    const pend = (await st.kvGet(K_ENVIADOS, [])).filter((e) => e.pendiente && new Date(e.enviado).getTime() > limite).reverse();
    for (const e of pend) {
      const cambio = {};
      try {
        await enviarATeams(e.modelo, e.actualizado);
        Object.assign(cambio, { pendiente: false, publicado: new Date().toISOString(), error: null });
      } catch (err) {
        console.warn("Reporte de turno sin publicar:", err.message);
        cambio.error = err.message;
      }
      await st.kvSet(K_ENVIADOS, (await st.kvGet(K_ENVIADOS, [])).map((x) => (x.id === e.id ? { ...x, ...cambio } : x)));
    }
  }).catch((e) => console.warn("Reporte de turno:", e));
  return enCurso;
}

// ---------------- vista HTML del mismo modelo (vista previa e impresión) ----------------

function vistaHTML(m) {
  const celda = (c) => (c && typeof c === "object" ? el("td", { class: c.color ? `tr-${c.color}` : "" }, c.t || "") : el("td", {}, c == null ? "" : String(c)));
  const bloque = (b) => {
    const out = [];
    if (b.titulo) out.push(el("h4", {}, b.titulo));
    if (b.tipo === "tabla") {
      out.push(
        b.filas.length
          ? el("table", { class: "doc-tabla tr-tabla" }, [el("tr", {}, b.cols.map((c) => el("th", {}, c))), ...b.filas.map((f) => el("tr", {}, f.map(celda)))])
          : el("p", { class: "nota" }, b.vacio || "Sin novedades")
      );
    } else if (b.tipo === "hechos") {
      out.push(el("table", { class: "doc-tabla tr-tabla tr-hechos" }, b.hechos.map(([k, v]) => el("tr", {}, [el("th", {}, k), celda(v)]))));
    } else out.push(el("p", { class: `tr-texto ${b.color ? `tr-${b.color}` : ""}` }, b.texto));
    return out;
  };
  return el("div", { class: "resumen-doc tr-doc" }, [
    el("h2", {}, m.titulo),
    ...m.sub.map((s) => el("p", { class: "nota" }, s)),
    ...m.secciones.map((s) => el("section", { class: "doc-sec" }, [el("h3", {}, s.titulo), ...s.bloques.flatMap(bloque)])),
    el("p", { class: "nota" }, m.pie),
  ]);
}

// ---------------- copiar para correo ----------------
// HTML con estilos EN LÍNEA (Outlook ignora las clases) + texto plano de
// respaldo. Lo vacío queda en blanco para completarlo en el correo.

const esc = (x) => String(x ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");
const COLOR_CORREO = { bueno: "#2e7d32", malo: "#c62828", atencion: "#b26a00" };

function htmlCorreo(m) {
  const TD = "border:1px solid #9aa58f;padding:4px 6px;vertical-align:top;font-family:Calibri,Arial,sans-serif;font-size:10pt;";
  const TH = TD + "background:#e3ebd6;font-weight:bold;text-align:left;";
  const valor = (c) => (c && typeof c === "object" ? { t: c.t || "", color: COLOR_CORREO[c.color] } : { t: c ?? "" });
  const td = (c) => {
    const v = valor(c);
    return `<td style="${TD}${v.color ? `color:${v.color};font-weight:bold;` : ""}">${v.t === "" ? "&nbsp;" : esc(v.t)}</td>`;
  };
  const tabla = (filasHtml) => `<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;margin:2px 0 8px;">${filasHtml}</table>`;
  const bloque = (b) => {
    let h = b.titulo ? `<p style="margin:8px 0 2px;font-family:Calibri,Arial,sans-serif;font-size:11pt;font-weight:bold;">${esc(b.titulo)}</p>` : "";
    if (b.tipo === "tabla") {
      h += b.filas.length
        ? tabla(`<tr>${b.cols.map((c) => `<th style="${TH}">${esc(c)}</th>`).join("")}</tr>${b.filas.map((f) => `<tr>${f.map(td).join("")}</tr>`).join("")}`)
        : `<p style="margin:2px 0 8px;font-family:Calibri,Arial,sans-serif;font-size:10pt;color:#666;">${esc(b.vacio || "")}</p>`;
    } else if (b.tipo === "hechos") {
      h += tabla(b.hechos.map(([k, v]) => `<tr><th style="${TH}width:55%;">${esc(k)}</th>${td(v)}</tr>`).join(""));
    } else {
      h += `<p style="margin:2px 0 8px;font-family:Calibri,Arial,sans-serif;font-size:10pt;${b.color ? `color:${COLOR_CORREO[b.color]};` : ""}">${esc(b.texto)}</p>`;
    }
    return h;
  };
  return `<div style="font-family:Calibri,Arial,sans-serif;font-size:10pt;">
<p style="margin:0;font-size:14pt;font-weight:bold;">${esc(m.titulo)}</p>
${m.sub.map((s) => `<p style="margin:0;color:#444;">${esc(s)}</p>`).join("")}
${m.secciones.map((s) => `<p style="margin:14px 0 4px;font-size:12pt;font-weight:bold;color:#3d6b1f;border-bottom:2px solid #3d6b1f;">${esc(s.titulo.toUpperCase())}</p>${s.bloques.map(bloque).join("")}`).join("")}
<p style="margin:14px 0 0;">Saludos cordiales,</p>
<p style="margin:0;font-weight:bold;">${esc(m.responsable || "")}</p>
<p style="margin:0;">Supervisor de calidad</p>
</div>`;
}

function textoCorreo(m) {
  const v = (c) => (c && typeof c === "object" ? c.t || "" : c ?? "");
  const out = [m.titulo, ...m.sub];
  for (const s of m.secciones) {
    out.push("", s.titulo.toUpperCase());
    for (const b of s.bloques) {
      if (b.titulo) out.push(b.titulo);
      if (b.tipo === "tabla") b.filas.length ? out.push(b.cols.join("\t"), ...b.filas.map((f) => f.map(v).join("\t"))) : out.push(b.vacio || "");
      else if (b.tipo === "hechos") out.push(...b.hechos.map(([k, x]) => `${k}\t${v(x)}`));
      else out.push(b.texto);
    }
  }
  out.push("", "Saludos cordiales,", m.responsable || "", "Supervisor de calidad");
  return out.join("\n");
}

async function copiarParaCorreo(m) {
  const html = htmlCorreo(m);
  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([textoCorreo(m)], { type: "text/plain" }) })]);
  } catch {
    // Navegadores sin ClipboardItem: se copia la vista seleccionada.
    const caja = el("div", { html, style: "position:fixed;left:-9999px;top:0;background:#fff;" });
    document.body.appendChild(caja);
    const rango = document.createRange();
    rango.selectNodeContents(caja);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(rango);
    const ok = document.execCommand("copy");
    sel.removeAllRanges();
    caja.remove();
    if (!ok) {
      toast("No se pudo copiar en este navegador", "err");
      return false;
    }
  }
  toast("Reporte copiado: pégalo en el correo (Ctrl+V)");
  return true;
}

// ---------------- pantalla ----------------

export async function render(vista, resto = []) {
  if (resto[0] === "ver") return verEnviado(vista, resto[1]);
  let enviados = await st.kvGet(K_ENVIADOS, []);
  const u = st.getUsuario();
  const sug = turnoSugerido(enviados);
  const ctx = { dia: sug.dia, turno: sug.turno, ...ventana(sug.dia, sug.turno), por: u.nombre, demo: CONFIG.useMock, horaManual: false };
  let man = MANUAL();
  let sis = null;

  const cuerpo = el("div", {});
  vista.append(
    el("div", { class: "cab" }, [
      el("div", {}, [el("h1", { class: "titulo" }, "Reporte de cambio de turno"), el("p", { class: "sub" }, "Lo que ya está en la app se llena solo. Completa lo obligatorio y copia el reporte para el correo.")]),
      el("div", { class: "cab-botones" }, [el("a", { class: "btn btn-sec", href: "#/" }, "← Inicio"), el("button", { class: "btn btn-sec", onclick: () => actualizar() }, "↻ Actualizar datos")]),
    ]),
    cuerpo
  );

  const guardar = () => {
    refrescarFaltas();
    return st.kvSet(kBorrador(ctx.dia, ctx.turno), man);
  };
  // Trae lo registrado hasta ahora (el turno 2 sigue corriendo).
  const actualizar = () => {
    if (!ctx.horaManual) Object.assign(ctx, ventana(ctx.dia, ctx.turno));
    return cargarSistema();
  };

  async function cambiarTurno() {
    if (!ctx.horaManual) Object.assign(ctx, ventana(ctx.dia, ctx.turno));
    man = { ...MANUAL(), ...((await st.kvGet(kBorrador(ctx.dia, ctx.turno), null)) || {}) };
    // Borradores anteriores a la pregunta «¿queda materia prima?».
    if (!man.mpQueda && man.mpPlanta.some((f) => !vacia(f))) man.mpQueda = "Sí";
    if (!man.responsable) man.responsable = (await st.kvGet(`turno:responsable:${ctx.turno}`, "")) || "";
    await cargarSistema();
  }

  async function cargarSistema() {
    pintar(true);
    // Lo guardado en este equipo y aún sin subir también debe salir en el reporte.
    await st.subirAhora().catch(() => {});
    sis = await datosDelSistema(ctx.desde, ctx.hasta);
    pintar(false);
  }

  function pintar(cargando) {
    clear(cuerpo);
    cuerpo.append(cabecera());
    if (cargando || !sis) return cuerpo.append(el("div", { class: "cargando" }, "Leyendo lo registrado en el turno…"));
    cuerpo.append(...secciones(), pieCopia());
    refrescarFaltas();
  }

  // --- turno, horario y responsable
  function cabecera() {
    const ya = enviados.filter((e) => e.dia === ctx.dia && e.turno === ctx.turno);
    const fecha = el("input", { type: "date", value: ctx.dia, max: st.hoyISO() });
    fecha.addEventListener("change", () => {
      if (!fecha.value) return;
      ctx.dia = fecha.value;
      ctx.horaManual = false;
      cambiarTurno();
    });
    const btnT = (n) =>
      el("button", { type: "button", class: `btn ${ctx.turno === n ? "btn-verde" : "btn-sec"}`, onclick: () => { if (ctx.turno === n) return; ctx.turno = n; ctx.horaManual = false; cambiarTurno(); } }, `Turno ${n}`);
    const desde = el("input", { type: "datetime-local", value: aInputLocal(ctx.desde) });
    const hasta = el("input", { type: "datetime-local", value: aInputLocal(ctx.hasta) });
    const aplicarHoras = () => {
      const d = deInputLocal(desde.value), h = deInputLocal(hasta.value);
      if (!d || !h || h <= d) return toast("Revisa el horario: «hasta» debe ser después de «desde»", "err");
      Object.assign(ctx, { desde: d, hasta: h, horaManual: true });
      cargarSistema();
    };
    desde.addEventListener("change", aplicarHoras);
    hasta.addEventListener("change", aplicarHoras);
    const resp = el("select", {}, [el("option", { value: "" }, "— Elige —"), ...CONFIG.responsablesPlanta.map((r) => el("option", { value: r, ...(r === man.responsable ? { selected: "" } : {}) }, r))]);
    resp.addEventListener("change", () => {
      man.responsable = resp.value;
      st.kvSet(`turno:responsable:${ctx.turno}`, resp.value);
      guardar();
    });
    return el("section", { class: "card tr-card" }, [
      el("div", { class: "tr-cab-grid" }, [
        el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "Fecha del turno"), fecha]),
        el("div", { class: "campo" }, [el("span", { class: "campo-label" }, "Turno"), el("div", { class: "tr-turnos" }, [btnT(1), btnT(2)])]),
        el("label", { class: "campo", "data-req": "responsable" }, [el("span", { class: "campo-label" }, "Responsable *"), resp]),
        el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "Desde"), desde]),
        el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "Hasta"), hasta]),
      ]),
      el("p", { class: "nota" }, `Turno 1: ${R().inicioDia} a ${R().finTurno1}. Turno 2: desde las ${R().finTurno1} hasta ahora (en teoría ${R().finTurno2}): si el turno se alarga, pulsa «Actualizar datos» antes de copiar. Los campos con * son obligatorios.`),
      ya.length ? el("p", { class: "aviso" }, `El reporte de este turno ya se copió ${ya.map((e) => `a las ${horaDe(e.enviado)}`).join(" y ")}.`) : null,
      !R().webhook && st.esAdministrador() ? el("p", { class: "aviso" }, "Falta configurar el canal de Teams: Sistemas debe pegar el enlace del webhook en Configuración → Reporte de cambio de turno.") : null,
    ]);
  }

  // --- secciones
  const seccion = (titulo, hijos) => el("section", { class: "card tr-card" }, [el("h2", {}, titulo), ...hijos.filter(Boolean)]);
  const TAG = { app: ["datos de la app", ""], oblig: ["obligatorio", " oblig"], opc: ["opcional", " opc"] };
  const sub = (t, tipo) => el("h3", { class: "tr-sub" }, [t, el("span", { class: `tr-tag${TAG[tipo][1]}` }, TAG[tipo][0])]);
  const errBox = (k) => (sis.errores[k] ? el("p", { class: "aviso" }, sis.errores[k]) : null);
  const tablaSolo = (cols, filas, vacioTxt) =>
    filas.length
      ? el("div", { class: "reporte-wrap tr-wrap" }, el("table", { class: "doc-tabla tr-tabla" }, [el("tr", {}, cols.map((c) => el("th", {}, c))), ...filas.map((f) => el("tr", {}, f.map((c) => (c instanceof Node ? el("td", {}, c) : c && typeof c === "object" ? el("td", { class: c.color ? `tr-${c.color}` : "" }, c.t) : el("td", {}, String(c ?? "—"))))))]))
      : el("p", { class: "nota" }, vacioTxt);

  function secciones() {
    const out = [];
    // 1 · Materia prima
    const mp = sis.mp || [];
    out.push(
      seccion("1. Materia prima", [
        sub("Materia prima en recepción", "app"),
        errBox("mp"),
        tablaSolo(["Hora", "Materia prima", "Proveedor", "Lote", "°Bx / pH / Acidez", "Estado", "Recepción"], mp.map((x) => [horaDe(x.hora), x.fruta, x.proveedor, x.lote || "por asignar", x.analisis, { t: x.estado, color: x.color }, x.recepcion]), "Sin recepciones de materia prima en el turno."),
        sub("Materia prima en planta", "oblig"),
        mpEnPlanta(),
      ])
    );
    // 2 · Maquinaria
    const avs = sis.averias || [];
    out.push(
      seccion("2. Maquinaria", [
        sub("Averías reportadas o atendidas en el turno (Hub Averías)", "app"),
        errBox("averias"),
        tablaSolo(
          ["Incluir", "Avería", "Equipo", "Incidencia", "Estado"],
          avs.map((a) => {
            const cb = el("input", { type: "checkbox", ...(man.excluirAverias.includes(a.id) ? {} : { checked: "" }) });
            cb.addEventListener("change", () => {
              man.excluirAverias = cb.checked ? man.excluirAverias.filter((x) => x !== a.id) : [...man.excluirAverias, a.id];
              guardar();
            });
            return [cb, `${a.codigo} · ${horaDe(a.hora)}`, a.equipo + (a.parado ? " · PARADO" : ""), a.incidencia, conColor(a.estado)];
          }),
          sis.errores.averias ? "" : "Sin averías en el turno."
        ),
        sub("Otras incidencias", "opc"),
        tablaEditable([{ k: "equipo", t: "Equipo" }, { k: "incidencia", t: "Tipo de incidencia" }, { k: "estado", t: "Atendida / Pendiente", opciones: ["Atendida", "Pendiente"] }], man.maquinaria, guardar),
      ])
    );
    // 3 · Método / medición
    const pl = sis.planta;
    const ps = sis.pesos;
    const limGrid = el("div", { class: "tr-grid" }, LIMPIEZA.map(([k, t]) => requerido(`limpieza-${k}`, campoTexto(`${t} *`, man.limpieza[k], (v) => ((man.limpieza[k] = v), guardar()), k === "registro" ? ["OK", "Pendiente"] : null))));
    out.push(
      seccion("3. Método / medición", [
        sub("Limpieza y control de piezas", "oblig"),
        el("p", { class: "nota" }, "Si no hubo, escribe 0 (o 00:00 en los tiempos)."),
        limGrid,
        sub("Productos liberados", "app"),
        pl && pl.lotes.length ? el("p", { class: "nota" }, "Escribe la ubicación de cada lote (obligatorio).") : null,
        el("datalist", { id: "tr-ubicaciones" }, [...new Set([R().ubicacion, ...CONFIG.contenedores.filter((c) => c.activo !== false).map((c) => c.nombre)])].filter(Boolean).map((x) => el("option", { value: x }))),
        errBox("planta"),
        pl
          ? tablaSolo(
              ["Producto", "Cliente", "Lote", "Paradas", "En rango", "PCC 2 pernos", "Tipo", "Ubicación *"],
              pl.lotes.map((g) => {
                const ub = el("input", { type: "text", value: man.ubicaciones[g.k] || "", class: "tr-in-corto", list: "tr-ubicaciones", placeholder: "¿Dónde está?", "data-ubic": g.k });
                ub.addEventListener("input", () => ((man.ubicaciones[g.k] = ub.value.trim()), guardar()));
                return [g.nombre || g.cod || "—", g.cliente || "—", g.lote, g.paradas.join(", "), { t: `${g.aprob} de ${g.n}`, color: g.aprob === g.n ? "bueno" : "malo" }, Object.entries(g.pcc2).map(([k, v]) => `${k} ${v}`).join(" · "), tipoProducto(g.cod), ub];
              }),
              "Sin paradas registradas en el turno."
            )
          : null,
        pl ? el("p", { class: "nota" }, `Mediciones del turno: ${pl.n} · aprobadas: ${pl.aprob}${pl.fuera.length ? ` · fuera de rango o no liberadas: ${pl.fuera.length}` : ""}. PCC 2 pernos: ${Object.entries(pl.pcc2).map(([k, v]) => `${k} ${v}`).join(" · ") || "—"}.`) : null,
        pl && pl.fuera.length ? el("ul", { class: "lista-prod tr-malo" }, pl.fuera.map((x) => el("li", {}, x))) : null,
        sub("Control de pesos", "app"),
        errBox("pesos"),
        ps ? el("p", { class: "nota" }, `Unidades muestreadas: ${ps.n} · fuera de límites: ${ps.fuera}`) : null,
        ps ? tablaSolo(["Producto", "Lote", "Muestras", "Fuera", "Promedio", "Rango", "Resultado"], ps.filas.map((f) => [f.producto, f.lote, String(f.n), { t: String(f.fuera), color: f.fuera ? "malo" : "bueno" }, `${num(f.promedio, 1)} ${f.unidad}`, f.rango, conColor(f.resultado)]), "Sin muestras de peso en el turno.") : null,
        sub("Microbiología", "opc"),
        el("div", { class: "tr-grid" }, [
          campoTexto("Productos sembrados", man.micro.sembrados, (v) => ((man.micro.sembrados = v), guardar())),
          campoTexto("Requiere esterilizar material", man.micro.esterilizar, (v) => ((man.micro.esterilizar = v), guardar()), ["Sí", "No"]),
          campoTexto("Productos pendientes de siembra", man.micro.pendientes, (v) => ((man.micro.pendientes = v), guardar()), ["Sí", "No"]),
        ]),
        sub("Reproceso", "opc"),
        tablaEditable([{ k: "producto", t: "Producto" }, { k: "lote", t: "Lote" }, { k: "cantidad", t: "Cantidad" }, { k: "destino", t: "Destino" }, { k: "revisado", t: "Registro destrucción de empaques revisado", opciones: ["Sí", "No"] }], man.reproceso, guardar),
        sub("Despacho", "opc"),
        tablaEditable([{ k: "cliente", t: "Cliente" }, { k: "novedades", t: "Novedades" }], man.despacho, guardar),
        sub("Encartonado", "opc"),
        tablaEditable([{ k: "pallets", t: "Pallets" }, { k: "desviacion", t: "Desviación" }], man.encartonado, guardar),
      ])
    );
    // 4 · Mano de obra
    out.push(seccion("4. Mano de obra", [sub("Novedades del personal", "opc"), tablaEditable([{ k: "nombre", t: "Nombre" }, { k: "desviacion", t: "Desviación" }], man.manoObra, guardar)]));
    // 5 · Medio ambiente
    const tp = sis.temp;
    out.push(
      seccion("5. Medio ambiente", [
        sub("Controles del turno", "oblig"),
        el("div", { class: "tr-grid" }, AMBIENTE.map(([k, t, ops]) => requerido(`ambiente-${k}`, campoOpciones(`${t} *`, ops, man.ambiente[k], (v) => ((man.ambiente[k] = v), guardar()))))),
        campoArea("Notas de medio ambiente (opcional)", man.ambiente.nota, (v) => ((man.ambiente.nota = v), guardar())),
        sub("Temperaturas de contenedores", "app"),
        errBox("temp"),
        tp ? el("p", { class: "nota" }, resumenTemp(tp)) : null,
        tp && tp.fuera.length ? el("div", {}, [el("b", {}, "Lecturas fuera de rango"), el("ul", { class: "lista-prod tr-malo" }, tp.fuera.map((x) => el("li", {}, x)))]) : null,
        tp && tp.apagados.length ? el("div", {}, [el("b", {}, "Contenedores que se encontraron apagados en una lectura"), el("ul", { class: "lista-prod" }, tp.apagados.map((x) => el("li", {}, x)))]) : null,
      ])
    );
    out.push(seccion("Observaciones generales", [campoArea("Opcional · se agregan al final del reporte", man.observaciones, (v) => ((man.observaciones = v), guardar()))]));
    return out;
  }

  // ¿Queda materia prima en planta? «No queda» lo declara; «Sí» pide el detalle.
  function mpEnPlanta() {
    const detalle = el("div", {});
    const pintarDetalle = () => {
      clear(detalle);
      if (man.mpQueda === "Sí") detalle.append(tablaEditable([{ k: "producto", t: "Materia prima *" }, { k: "lote", t: "Lote *" }, { k: "estado", t: "Estado *", ph: "Ej. en proceso" }], man.mpPlanta, guardar));
    };
    const ETIQ = { "Sí, queda": "Sí", "No queda": "No" };
    const actual = Object.keys(ETIQ).find((k) => ETIQ[k] === man.mpQueda) || "";
    pintarDetalle();
    return requerido("mpPlanta", el("div", {}, [campoOpciones("¿Queda materia prima en planta al cerrar el turno? *", Object.keys(ETIQ), actual, (v) => ((man.mpQueda = ETIQ[v]), guardar(), pintarDetalle())), detalle]));
  }

  // --- campos obligatorios: marca en pantalla y lista de lo que falta
  function requerido(id, nodo) {
    nodo.setAttribute("data-req", id);
    return nodo;
  }
  const cajaFaltas = el("div", {});
  let btnCopiar = null;
  function refrescarFaltas() {
    if (!sis) return [];
    const f = faltantes(sis, man);
    const ids = new Set(f.map((x) => x.id));
    cuerpo.querySelectorAll("[data-req]").forEach((n) => n.classList.toggle("tr-falta", ids.has(n.getAttribute("data-req"))));
    cuerpo.querySelectorAll("[data-ubic]").forEach((n) => n.classList.toggle("tr-falta", !lleno(man.ubicaciones[n.getAttribute("data-ubic")])));
    clear(cajaFaltas);
    cajaFaltas.append(
      f.length
        ? el("div", { class: "card tr-card tr-pend" }, [
            el("b", {}, `Para copiar el reporte falta completar (${f.length}):`),
            el("ul", {}, f.map((x) => el("li", {}, el("button", { type: "button", class: "tr-ir", onclick: () => irA(x.id) }, x.t)))),
          ])
        : el("p", { class: "nota tr-listo" }, "✓ Todo lo obligatorio está completo.")
    );
    if (btnCopiar) btnCopiar.classList.toggle("tr-bloq", !!f.length);
    return f;
  }
  function irA(id) {
    const n = id === "ubicaciones" ? cuerpo.querySelector("[data-ubic].tr-falta") : cuerpo.querySelector(`[data-req="${id}"]`);
    if (!n) return;
    n.scrollIntoView({ block: "center" });
    (n.matches("input") ? n : n.querySelector("input, select, button"))?.focus({ preventScroll: true });
  }

  async function copiar() {
    const f = refrescarFaltas();
    if (f.length) {
      toast(`Falta completar: ${f[0].t}${f.length > 1 ? ` y ${f.length - 1} más` : ""}`, "err");
      irA(f[0].id);
      return false;
    }
    const m = modelo(sis, man, ctx);
    const ok = await copiarParaCorreo(m); // primero: el portapapeles exige el toque reciente
    await registrarCopia(m, ctx);
    enviados = await st.kvGet(K_ENVIADOS, []);
    if (cajaLista.isConnected) pintarLista();
    return ok;
  }

  const cajaLista = el("div", {});
  function pintarLista() {
    clear(cajaLista);
    if (!enviados.length) return;
    const admin = st.esAdministrador();
    const estado = (e) => (e.pendiente ? `Sin publicar${e.error ? `: ${e.error}` : ""}` : "Publicado");
    cajaLista.append(
      el("section", { class: "card tr-card" }, [
        el("h2", {}, "Reportes copiados desde este equipo"),
        el("table", { class: "doc-tabla" }, [
          el("tr", {}, ["Turno", "Copiado", "Responsable", ...(admin ? ["Canal de Teams (solo Sistemas)"] : []), ""].map((x) => el("th", {}, x))),
          ...enviados.slice(0, 12).map((e) =>
            el("tr", {}, [
              el("td", {}, `Turno ${e.turno} · ${st.fmtDia(e.dia)}`),
              el("td", {}, fechaHora(e.enviado)),
              el("td", {}, e.modelo?.responsable || e.por),
              admin ? el("td", {}, estado(e)) : null,
              el("td", {}, el("a", { class: "btn btn-sec btn-mini", href: `#/turno/ver/${e.id}` }, "Ver / imprimir")),
            ])
          ),
        ]),
      ])
    );
  }

  function pieCopia() {
    btnCopiar = el("button", { class: "btn btn-verde btn-xl", onclick: copiar }, "📋 Copiar para correo");
    pintarLista();
    return el("div", {}, [cajaFaltas, el("div", { class: "fila-botones" }, [el("button", { class: "btn btn-sec btn-xl", onclick: vistaPrevia }, "👁 Vista previa"), btnCopiar]), cajaLista]);
  }

  function vistaPrevia() {
    const h = hoja(
      "Vista previa del reporte",
      [
        el("div", { class: "tr-prev" }, vistaHTML(modelo(sis, man, ctx))),
        el("div", { class: "fila-botones" }, [
          el("button", { class: "btn btn-sec", onclick: () => h.cerrar() }, "Volver a editar"),
          el("button", { class: "btn btn-verde", onclick: async () => {
            if (faltantes(sis, man).length) h.cerrar();
            if (await copiar()) h.cerrar();
          } }, "📋 Copiar para correo"),
        ]),
      ],
      { ancho: 1000 }
    );
  }

  await cambiarTurno();
}

async function verEnviado(vista, id) {
  const e = (await st.kvGet(K_ENVIADOS, [])).find((x) => x.id === id);
  if (!e) return vacio(vista, "No se encontró ese reporte en este equipo.");
  vista.append(
    el("div", { class: "cab no-print" }, [
      el("div", {}, [el("h1", { class: "titulo" }, `Reporte turno ${e.turno} · ${st.fmtDia(e.dia)}`), el("p", { class: "sub" }, `Copiado ${fechaHora(e.enviado)} por ${e.por}`)]),
      el("div", { class: "cab-botones" }, [el("a", { class: "btn btn-sec", href: "#/turno" }, "← Volver"), el("button", { class: "btn btn-azul", onclick: () => copiarParaCorreo(e.modelo) }, "📋 Copiar para correo"), el("button", { class: "btn btn-sec", onclick: () => window.print() }, "🖨 Imprimir")]),
    ]),
    vistaHTML(e.modelo)
  );
}

// ---------------- piezas de formulario ----------------

function tablaEditable(cols, filas, guardar) {
  const t = el("table", { class: "doc-tabla tr-edit" });
  const entrada = (c, f) => {
    if (c.opciones) {
      const s = el("select", {}, [el("option", { value: "" }, "—"), ...c.opciones.map((o) => el("option", { value: o, ...(o === f[c.k] ? { selected: "" } : {}) }, o))]);
      s.addEventListener("change", () => ((f[c.k] = s.value), guardar()));
      return s;
    }
    const i = el("input", { type: "text", value: f[c.k] || "", placeholder: c.ph || "" });
    i.addEventListener("input", () => ((f[c.k] = i.value), guardar()));
    return i;
  };
  const pintar = () => {
    clear(t);
    if (!filas.length) filas.push({});
    t.append(el("tr", {}, [...cols.map((c) => el("th", {}, c.t)), el("th", {}, "")]));
    filas.forEach((f, i) =>
      t.append(
        el("tr", {}, [
          ...cols.map((c) => el("td", {}, entrada(c, f))),
          el("td", {}, el("button", { class: "icon-btn rojo", type: "button", title: "Quitar fila", onclick: () => (filas.splice(i, 1), guardar(), pintar()) }, "✕")),
        ])
      )
    );
  };
  pintar();
  const add = el("button", { class: "btn btn-sec btn-mini", type: "button", onclick: () => (filas.push({}), guardar(), pintar(), t.querySelector("tr:last-child input, tr:last-child select")?.focus()) }, "+ Agregar fila");
  return el("div", {}, [el("div", { class: "tr-wrap" }, t), el("div", { class: "fila-botones izq" }, add)]);
}

function campoOpciones(label, opciones, valor, onv) {
  const caja = el("div", { class: "tr-opciones" });
  const pintar = (v) => {
    clear(caja);
    opciones.forEach((o) => caja.append(el("button", { type: "button", class: `tr-op${o === v ? " on" : ""}${o === v && /^no ok$/i.test(o) ? " mal" : ""}`, onclick: () => (onv(o), pintar(o)) }, o)));
  };
  pintar(valor);
  return el("div", { class: "campo" }, [el("span", { class: "campo-label" }, label), caja]);
}

function campoTexto(label, valor, onv, opciones = null) {
  if (opciones) return campoOpciones(label, opciones, valor, onv);
  const i = el("input", { type: "text", value: valor || "" });
  i.addEventListener("input", () => onv(i.value));
  return el("label", { class: "campo" }, [el("span", { class: "campo-label" }, label), i]);
}

function campoArea(label, valor, onv) {
  const t = el("textarea", { rows: "3" }, valor || "");
  t.addEventListener("input", () => onv(t.value));
  return el("label", { class: "campo" }, [el("span", { class: "campo-label" }, label), t]);
}
