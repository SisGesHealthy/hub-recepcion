// Consolidado por producto y lote: suma todos los paquetes contados y, para
// supervisores, lo compara con la existencia de Odoo en la misma unidad.
import { CONFIG } from "./config.js";
import { el, poner, aviso, confirmar } from "./ui.js";
import { conteos, kv } from "./db.js";
import { S } from "./estado.js";
import { D, leerCorte, fijarCorte, datosDeCorte } from "./datos.js";
import { sesiones, bajarTomas } from "./sync.js";
import { consolidar, tomasDelTotal, textoObs, bodegaDe, num, norm, fechaLeible } from "./calculo.js";
import { libro } from "./xlsx.js";

const f = { q: "", estado: "", fuera: new Set(CONFIG.bodegasFuera) };
const ESTADOS = ["Cuadra", "Falta", "Sobra", "No está en Odoo", "Sin contar"];
const CLASE = { Cuadra: "ok", Falta: "falta", Sobra: "sobra", "No está en Odoo": "sobra", "Sin contar": "sin" };
const cuando = (iso) => new Date(iso).toLocaleString("es-EC", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const fechas = (s) => [...s].map(fechaLeible).join(", ");

export async function pantallaResumen(vista) {
  const sup = CONFIG.demo || CONFIG.supervisores.includes(S.usuario?.correo);
  // Una toma (la de este equipo) o el total de todas las cámaras.
  let total = sup && (await kv.get("resumen:total", false));
  let elegidas = await kv.get("resumen:tomas", {});
  f.fuera = new Set(await kv.get("resumen:fuera", CONFIG.bodegasFuera));
  let tomas = [], cuentas = new Map(), falta = "", cargando = false;
  const sumadas = () => (total ? tomas.filter((t) => t.suma).map((t) => t.nombre) : [S.sesion]);
  const registros = async () => (await Promise.all(sumadas().map((n) => conteos.deSesion(n)))).flat();
  const claveCorte = () => (total ? `Total ${tomas[0]?.inicio.slice(0, 7) || ""}` : S.sesion);
  let corte = null;
  const datosActuales = () => (sup ? datosDeCorte(corte) : { ...D, existencias: [] });
  let datos = datosActuales();
  let filas = [];
  const tabla = el("div", { class: "tabla-caja" }), chips = el("div", { class: "chips" }), info = el("div", { class: "info" }), cajaT = el("div", { class: "info" });
  const q = el("input", { class: "buscar", type: "search", placeholder: "Código, nombre, lote u observación", value: f.q, "aria-label": "Buscar en el consolidado", oninput: () => ((f.q = q.value), dibujar()) });

  const visibles = () => {
    const t = norm(f.q).split(/\s+/).filter(Boolean);
    return filas.filter((x) => (!f.estado || x.estado === f.estado) && t.every((w) => norm(`${x.codigo} ${x.nombre} ${x.lote} ${textoObs(x.obs)}`).includes(w)));
  };
  const calcular = async () => {
    if (cargando) return;
    datos = datosActuales();
    filas = consolidar(await registros(), datos, [...f.fuera]);
    if (total) {
      cuentas = new Map(await Promise.all(tomas.map(async (t) => [t.nombre, (await conteos.deSesion(t.nombre)).filter((c) => c.estado !== "ANULADO")])));
      pintarTomas();
    }
    dibujar();
  };
  // Trae lo último de cada toma. Si algo no se pudo leer, se avisa en rojo.
  const traer = async () => {
    try {
      tomas = tomasDelTotal(await sesiones(true), elegidas);
      await bajarTomas(tomas.map((t) => t.nombre));
      falta = "";
    } catch (e) {
      falta = e.message;
    }
  };
  const cargar = async () => {
    cargando = true;
    if (total) {
      poner(chips);
      poner(info);
      poner(tabla, el("p", { class: "nota" }, "Juntando todas las tomas…"));
      pintarTomas();
      await traer();
    }
    corte = sup ? await leerCorte(claveCorte()) : null;
    cargando = false;
    datos = datosActuales();
    pintarTomas();
    pintarInfo();
    await calcular();
  };
  const pintarTomas = () => {
    if (!sup) return;
    const modo = (t) => {
      if (cargando || t === total) return;
      total = t;
      kv.set("resumen:total", t);
      cargar();
    };
    const marcar = async (t) => {
      t.suma = !t.suma;
      await kv.set("resumen:tomas", (elegidas = { ...elegidas, [t.nombre]: t.suma }));
      calcular();
    };
    const abierto = cajaT.querySelector("details")?.open;
    const n = tomas.filter((t) => t.suma).length;
    poner(
      cajaT,
      el("div", { class: "chips" }, [
        el("button", { class: "chip" + (total ? "" : " on"), "aria-pressed": String(!total), onclick: () => modo(false) }, "Solo esta toma"),
        el("button", { class: "chip" + (total ? " on" : ""), "aria-pressed": String(total), onclick: () => modo(true) }, "Total de todas las tomas"),
      ]),
      total && falta ? el("p", { class: "alerta" }, `El total puede estar incompleto: no se pudo traer lo último de las tomas (${falta}).`) : null,
      total && !cargando
        ? el("details", { class: "ya", open: abierto }, [
            el("summary", {}, `Suma ${n} de ${tomas.length} tomas · ${tomas.reduce((a, t) => a + (t.suma ? cuentas.get(t.nombre)?.length || 0 : 0), 0)} conteos`),
            tomas.map((t) => {
              const cs = cuentas.get(t.nombre) || [];
              const ult = cs.reduce((m, c) => (c.hora > m ? c.hora : m), "");
              return el("label", { class: "check" }, [el("input", { type: "checkbox", checked: t.suma, onchange: () => marcar(t) }), el("span", {}, [t.nombre, el("small", { class: "nota" }, cs.length ? ` · ${cs.length} ${cs.length === 1 ? "conteo" : "conteos"}, último ${cuando(ult)}` : " · sin conteos válidos")])]);
            }),
            el("p", { class: "nota" }, "Incluye lo que cada equipo ya subió. Los conteos anulados no suman."),
          ])
        : null
    );
  };
  const fila = (x) => {
    const sin = x.estado === "Sin contar";
    const comparado = sup
      ? [
          el("td", { class: "n" }, num(x.odoo)),
          el("td", { class: "n" + (x.estado === "Cuadra" || sin ? "" : x.dif < 0 ? " neg" : " pos") }, sin ? "–" : (x.dif > 0 ? "+" : "") + num(x.dif)),
          el("td", {}, el("span", { class: "est " + CLASE[x.estado] }, x.estado)),
        ]
      : [el("td", { class: "n" }, String(x.mediciones))];
    return el("tr", {}, [
      el("td", {}, [el("b", {}, x.codigo), el("small", {}, x.nombre), x.obs.size ? el("small", {}, "📝 " + textoObs(x.obs)) : null]),
      el("td", {}, [x.lote || "–", x.cad.size ? el("small", {}, "cad. " + fechas(x.cad)) : null, x.tomas.size > 1 ? el("small", {}, `en ${x.tomas.size} tomas`) : null]),
      el("td", { class: "n" }, [sin ? "–" : num(x.contado), el("small", {}, x.um), x.reproceso ? el("small", {}, `♻️ ${num(x.reproceso)} de reproceso`) : null]),
      ...comparado,
    ]);
  };
  const dibujar = () => {
    if (sup) {
      const op = [["", "Todo", filas.length], ...ESTADOS.map((e) => [e, e, filas.filter((x) => x.estado === e).length])];
      poner(chips, op.map(([k, t, c]) => el("button", { class: "chip" + (f.estado === k ? " on" : ""), onclick: () => ((f.estado = k), dibujar()) }, `${t} (${c})`)));
    }
    const v = visibles();
    if (!v.length) return poner(tabla, el("p", { class: "nota" }, "Todavía no hay nada que mostrar."));
    const cab = ["Producto", "Lote", "Contado", ...(sup ? ["Odoo", "Diferencia", "Estado"] : ["Mediciones"])];
    poner(
      tabla,
      el("table", {}, [el("thead", {}, el("tr", {}, cab.map((t, i) => el("th", { class: i > 1 && t !== "Estado" ? "n" : "" }, t)))), el("tbody", {}, v.slice(0, 400).map(fila))]),
      v.length > 400 ? el("p", { class: "nota" }, `Se muestran 400 de ${v.length}. El Excel los trae todos.`) : null
    );
  };
  const fijar = async () => {
    const texto = `La comparación usará la existencia de Odoo de ${cuando(D.generado)}, aunque después haya movimientos. Hazlo justo antes de empezar a contar.${corte ? " Reemplaza el corte anterior." : ""}`;
    if (!(await confirmar(corte ? "Cambiar el corte" : "Fijar el corte", texto, "Fijar"))) return;
    try {
      corte = await fijarCorte(claveCorte(), S.usuario?.nombre || "");
      await calcular();
      pintarInfo();
      aviso("Corte fijado");
    } catch (e) {
      aviso("No se pudo fijar: " + e.message, "mal");
    }
  };
  const nombreB = (b) => CONFIG.nombresBodega[b] || b;
  // Bodegas de Odoo con existencia: [código, cuántos lotes o productos].
  const bodegas = () => {
    const m = new Map();
    for (const e of datos.existencias) if (Math.abs(e.cant) > 1e-5) m.set(bodegaDe(e.ubic), (m.get(bodegaDe(e.ubic)) || 0) + 1);
    return [...m].sort((a, b) => nombreB(a[0]).localeCompare(nombreB(b[0])));
  };
  const pintarInfo = () => {
    if (!sup) return poner(info, el("p", { class: "nota" }, "Suma de todos los paquetes por lote, en la unidad de Odoo."));
    const alternar = (b) => {
      if (!f.fuera.delete(b)) f.fuera.add(b);
      kv.set("resumen:fuera", [...f.fuera]);
      pintarInfo();
      calcular();
    };
    poner(
      info,
      el("p", { class: "nota" }, corte
        ? `Comparado con la existencia de Odoo de ${cuando(corte.generado)}, fijada por ${corte.quien}.`
        : `Comparado con la existencia de Odoo del ${cuando(D.generado)} (se actualiza cada hora). ${total ? "Lo que se movió después de contar una cámara sale como diferencia." : "Si hay movimientos mientras cuentan, la diferencia cambia. Fija el corte justo antes de empezar."}`),
      el("button", { class: "btn sec chico", onclick: fijar }, corte ? "Cambiar corte" : "📌 Fijar corte de Odoo"),
      el("b", {}, "Bodegas de Odoo que se comparan"),
      el("p", { class: "nota" }, "Toca una para incluirla o quitarla. Las que tienen ✕ no se toman en cuenta."),
      el("div", { class: "chips" }, bodegas().map(([b]) => el("button", { class: "chip" + (f.fuera.has(b) ? "" : " on"), "aria-pressed": String(!f.fuera.has(b)), onclick: () => alternar(b) }, `${f.fuera.has(b) ? "✕" : "✓"} ${nombreB(b)}`)))
    );
  };
  const exportar = async () => {
    if (cargando) return aviso("Espera a que termine de juntar las tomas", "mal");
    if (total) {
      aviso("Trayendo lo último de cada toma…");
      await traer();
      await calcular();
      if (falta && !(await confirmar("Total incompleto", `No se pudo traer lo último de todas las tomas (${falta}). El Excel saldría con lo que hay en este equipo.`, "Descargar así"))) return;
    }
    const v = visibles();
    if (!v.length) return aviso("No hay filas para exportar", "mal");
    const si = (...c) => (sup ? c : []);
    const cab = ["Código", "Producto", "Unidad Odoo", "Lote", "Contado", "De eso, reproceso", ...si("Odoo", "Diferencia", "% diferencia", "Estado"), "Paquetes", "Mediciones", "Observaciones", "Ubicación", "Elaboración", "Caducidad contada", "Caducidad Odoo", "Personas", ...si("Ubicación Odoo"), ...(total ? ["N.º de tomas", "Tomas"] : [])];
    const cons = v.map((x) => {
      const m = x.mediciones;
      return [x.codigo, x.nombre, x.um, x.lote, m ? x.contado : null, x.reproceso || null, ...si(x.odoo, m ? x.dif : null, m && x.pct != null ? Math.round(x.pct * 1e4) / 100 : null, x.estado), x.paquetes || null, m, textoObs(x.obs), [...x.ubicaciones].join(", "), fechas(x.elab), fechas(x.cad), fechaLeible(x.cadOdoo), [...x.equipos].join(" | "), ...si([...x.ubicOdoo].join(", ")), ...(total ? [x.tomas.size || null, [...x.tomas].join(" | ")] : [])];
    });
    const cabD = ["Toma", "Hora", "Código", "Producto", "Lote", "Reproceso", "Paquetes", "Cada uno trae", "Sueltas", "Contado en", "Cálculo", "Total", "Unidad Odoo", "Ubicación", "Parada", "Elaboración", "Caducidad", "Registró", "Equipo", "Estado", "Observación", "Verificación / anulación"];
    const det = (await registros())
      .sort((a, b) => a.hora.localeCompare(b.hora))
      .map((c) => [c.sesion, cuando(c.hora), c.codigo, c.nombre, c.lote, c.reproceso ? "SI" : "", c.paquetes, c.contenido, c.sueltas, c.umConteo, c.calculo, c.total, c.um, c.ubicacion, c.parada, fechaLeible(c.elab), fechaLeible(c.cad), c.responsable, c.operarios, c.estado, c.obs, c.obsVer]);
    const ancho = (c) => (c === "Producto" ? 42 : ["Personas", "Ubicación Odoo", "Toma", "Tomas", "Equipo", "Observación", "Observaciones", "Verificación / anulación"].includes(c) ? 34 : 16);
    const hojas = [{ nombre: "Consolidado por lote", filas: [cab, ...cons], anchos: cab.map(ancho) }, { nombre: "Detalle de conteos", filas: [cabD, ...det], anchos: cabD.map(ancho) }];
    if (sup) {
      const cabB = ["Bodega de Odoo", "Código", "Se compara", "Existencias (lotes o productos)"];
      hojas.push({ nombre: "Bodegas de Odoo", anchos: [34, 16, 16, 34], filas: [cabB, ...bodegas().map(([b, n]) => [nombreB(b), b, f.fuera.has(b) ? "NO" : "SI", n])] });
    }
    if (total) {
      const cabT = ["Toma", "Desde", "Sumada", "Conteos válidos", "Último conteo"];
      hojas.push({ nombre: "Tomas", anchos: cabT.map(ancho), filas: [cabT, ...tomas.map((t) => {
        const cs = cuentas.get(t.nombre) || [];
        return [t.nombre, fechaLeible(t.inicio), t.suma ? "SI" : "NO", cs.length, cs.length ? cuando(cs.reduce((m, c) => (c.hora > m ? c.hora : m), "")) : ""];
      })] });
    }
    const blob = libro(hojas);
    const archivo = total ? `Inventario total ${cuando(new Date().toISOString())}` : S.sesion;
    const a = el("a", { href: URL.createObjectURL(blob), download: `${archivo.replace(/[\\/:*?"<>|]+/g, "-")}.xlsx` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  };
  poner(vista, el("section", { class: "tarjeta" }, [el("div", { class: "linea" }, [el("h3", {}, "Consolidado por lote"), el("button", { class: "btn verde chico", onclick: exportar }, "⬇ Excel")]), cajaT, info, q, chips]), tabla);
  await cargar();
  return calcular;
}
