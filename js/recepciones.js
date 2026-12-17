// Consulta de recepciones cerradas: lista de los últimos días y el resumen
// completo de cada una (lo que el bodeguero pasa al registro en papel), con
// botón para imprimir y para reenviar el correo.

import { el, clear } from "./dom.js";
import * as st from "./store.js";
import { CONFIG } from "./config.js";
import { toast, confirmar, imagen, vacio, hoja, campoNum } from "./ui.js";

const campoDe = (t, x) => el("label", { class: "campo" }, [el("span", { class: "campo-label" }, t), x]);
const selBodeguero = (v) => el("select", {}, [...new Set(["", ...CONFIG.bodegueros, v || ""])].map((b) => el("option", { value: b, ...(b === (v || "") ? { selected: "" } : {}) }, b || "—")));

// Sistemas corrige una recepción ya cerrada (con justificación y constancia).
async function editarCerrada(d) {
  const { rec, orden, liberacion } = d;
  const frutas = [...new Set([...(await st.opcionesFruta()), rec.Fruta, orden?.Fruta, liberacion?.Fruta].filter(Boolean))];
  const txt = (v) => el("input", { type: "text", value: v || "", autocomplete: "off" });
  const prov = txt((rec.Proveedor || "").trim());
  const fruta = el("select", {}, frutas.map((f) => el("option", { value: f, ...(f === rec.Fruta ? { selected: "" } : {}) }, f)));
  const bruto = campoNum("Bruto", { sufijo: "kg", valor: rec.TotalBruto ?? "" });
  const tara = campoNum("Tara", { sufijo: "kg", valor: rec.TotalTara ?? "" });
  const neto = campoNum("Neto recibido", { sufijo: "kg", valor: rec.TotalNeto ?? "" });
  const bod = selBodeguero(rec.Bodeguero), cond = txt(rec.Conductor), placa = txt(rec.Placa);
  const com = el("textarea", { rows: "2" }, rec.ObservacionesProveedor || "");
  const just = el("textarea", { rows: "3", placeholder: "¿Por qué se corrige?" });
  const btn = el("button", { class: "btn btn-verde btn-xl" }, "Guardar corrección");
  const dif = [["orden", orden], ["liberación de Calidad", liberacion]].filter(([, x]) => x && x.Fruta !== rec.Fruta).map(([n, x]) => `${n}: ${x.Fruta}`);
  const h = hoja(`Editar recepción #${rec.ID_1}`, [
    dif.length ? el("p", { class: "aviso" }, `La fruta no coincide. Recepción: ${rec.Fruta} · ${dif.join(" · ")}. Al guardar, las tres quedan con la que elijas abajo.`) : null,
    campoDe("Proveedor", prov),
    campoDe("Fruta", fruta),
    el("p", { class: "nota" }, "El proveedor y la fruta se corrigen también en la orden y en la liberación de Calidad."),
    el("div", { class: "campos-3" }, [bruto.wrap, tara.wrap, neto.wrap]),
    el("p", { class: "nota" }, "Cambia solo los totales: el detalle de pallets pesados queda como se registró."),
    campoDe("Bodeguero", bod),
    el("div", { class: "campos-2" }, [campoDe("Conductor", cond), campoDe("Placa", placa)]),
    campoDe("Comentarios", com),
    campoDe("Justificación (obligatoria)", just),
    btn,
  ]);
  btn.addEventListener("click", async () => {
    if (!prov.value.trim()) return toast("Escribe el proveedor", "err"), prov.focus();
    if (!neto.val() || neto.val() <= 0) return toast("Escribe el neto recibido", "err"), neto.input.focus();
    if (bruto.val() !== null && bruto.val() < neto.val()) return toast("El bruto no puede ser menor que el neto", "err"), bruto.input.focus();
    if (just.value.trim().length < 10) return toast("Escribe la justificación", "err"), just.focus();
    btn.disabled = true;
    try {
      await st.editarRecepcionCerrada(d, {
        Proveedor: prov.value.trim().replace(/\s+/g, " "), Fruta: fruta.value, TotalBruto: bruto.val(), TotalTara: tara.val(), TotalNeto: neto.val(),
        Bodeguero: bod.value || null, Conductor: cond.value.trim() || null, Placa: placa.value.trim() || null, ObservacionesProveedor: com.value.trim() || null,
      }, just.value.trim());
      await st.subirAhora();
    } catch (e) {
      btn.disabled = false;
      return toast(e.message, "err");
    }
    h.cerrar();
    toast("Recepción corregida: quedó la constancia");
    setTimeout(() => location.reload(), 900);
  });
}

// Entrada manual: fruta liberada que llegó pero no se pesó en la app.
async function formManual(alTerminar) {
  let xs;
  try {
    xs = await st.ordenesSinPesaje(30);
  } catch (e) {
    return toast("No se pudo leer SharePoint: " + e.message, "err");
  }
  if (!xs.length) return toast("No hay órdenes liberadas sin pesaje en los últimos 30 días", "err");
  const sel = el("select", {}, [el("option", { value: "" }, "— Elige la orden —"), ...xs.map((x, i) => el("option", { value: String(i) }, `#${x.lib.ID_1} · ${(x.lib.Proveedor || "").trim()} · ${x.lib.Fruta} · liberada ${st.fmtFecha(x.lib.HoraCierre || x.lib.Created)}`))]);
  const neto = campoNum("Neto recibido", { sufijo: "kg" });
  const fecha = el("input", { type: "date" }), hora = el("input", { type: "time" });
  const bod = selBodeguero("");
  const just = el("textarea", { rows: "3", placeholder: "¿Por qué no se pesó en la app y de dónde sale este peso? (ej. ticket de balanza)" });
  const info = el("p", { class: "nota" }, "Solo aparecen órdenes liberadas por Calidad que no tienen pallets pesados.");
  sel.addEventListener("change", () => {
    const x = xs[sel.value];
    if (!x) return;
    const f = new Date(x.lib.HoraCierre || x.lib.Created);
    fecha.value = st.diaISO(f);
    hora.value = f.toLocaleTimeString("en-GB", { timeZone: "America/Guayaquil", hour: "2-digit", minute: "2-digit" });
    info.textContent = `Programado: ${st.fmtKg(x.orden.CantidadProgramada)} ${x.orden.Unidad || "KG"}.${x.orden.Fruta !== x.lib.Fruta ? ` Ojo: la orden dice ${x.orden.Fruta} y Calidad analizó ${x.lib.Fruta}; se registra lo que analizó Calidad.` : ""}`;
  });
  const btn = el("button", { class: "btn btn-verde btn-xl" }, "Registrar entrada manual");
  const h = hoja("Entrada manual (sin pesaje)", [
    campoDe("Orden", sel),
    info,
    neto.wrap,
    el("div", { class: "campos-2" }, [campoDe("Fecha de llegada", fecha), campoDe("Hora", hora)]),
    campoDe("Bodeguero", bod),
    campoDe("Justificación (obligatoria)", just),
    el("p", { class: "nota" }, "Queda como recepción cerrada, marcada «Entrada manual». No se envía correo al proveedor. Después asigna el lote y el número de ingreso como siempre."),
    btn,
  ]);
  btn.addEventListener("click", async () => {
    const x = xs[sel.value];
    if (!x) return toast("Elige la orden", "err");
    if (!neto.val() || neto.val() <= 0) return toast("Escribe el neto recibido", "err"), neto.input.focus();
    if (!fecha.value || !hora.value) return toast("Indica fecha y hora de llegada", "err");
    const llegada = new Date(`${fecha.value}T${hora.value}:00-05:00`);
    const t = llegada.getTime() - new Date(x.lib.HoraCierre || x.lib.Created).getTime();
    if (llegada > new Date()) return toast("La llegada no puede ser en el futuro", "err");
    if (t < -86400000 || t > 30 * 86400000) return toast("La llegada está muy lejos de la liberación de Calidad: revisa la fecha", "err");
    if (just.value.trim().length < 10) return toast("Escribe la justificación", "err"), just.focus();
    btn.disabled = true;
    try {
      await st.entradaManual({ orden: x.orden, liberacion: x.lib }, { neto: neto.val(), llegada: llegada.toISOString(), bodeguero: bod.value }, just.value.trim());
      await st.subirAhora();
    } catch (e) {
      btn.disabled = false;
      return toast(e.message, "err");
    }
    h.cerrar();
    toast("Entrada manual registrada");
    alTerminar?.();
  });
}

// Después de cerrar la recepción, Bodega asigna el lote (sugerido: L + día del año + año + número del
// proveedor para esa fruta) y el número de ingreso (sugerido: el siguiente correlativo).
export async function asignarLoteIngreso(rec, alTerminar) {
  const [sug, sigIng] = await Promise.all([st.sugerirLoteMP(rec), st.siguienteIngreso()]);
  const lote = el("input", { type: "text", value: rec.Lote || sug.lote, style: "text-transform:uppercase;font-size:20px;font-weight:700" });
  const ingreso = el("input", { type: "text", inputmode: "numeric", value: rec.NumeroIngreso ?? sigIng, style: "font-size:20px;font-weight:700" });
  // N.º de ingreso ya usado en otra hoja (mismo proveedor y día = misma hoja, se permite).
  const numIngreso = () => Number(String(ingreso.value).replace(/\D/g, ""));
  const usadoEn = async (n) => (n ? (await st.mismaHojaFisica({ ...rec, NumeroIngreso: n })).repetidas : []);
  const describir = (xs) => xs.map((x) => `${(x.Proveedor || "").trim() || "sin proveedor"} · ${x.Fruta || ""}${x.TotalNeto ? ` · ${st.fmtKg(x.TotalNeto)} kg` : ""} · ${st.fmtDia(st.diaISO(x.HoraLlegada))} (orden #${x.ID_1})`).join(" — ");
  const avisoIng = el("div", { class: "aviso hidden" });
  const revisar = async () => {
    const n = numIngreso();
    let txt = "";
    try {
      const xs = await usadoEn(n);
      if (xs.length) txt = `⚠ El N.º ${n} ya está usado en: ${describir(xs)}. Revisa el número en la hoja física.`;
    } catch {
      txt = "No se pudo comprobar si el número ya está usado (sin conexión).";
    }
    if (n !== numIngreso()) return; // siguió escribiendo
    avisoIng.textContent = txt;
    avisoIng.classList.toggle("hidden", !txt);
  };
  let espera = null;
  ingreso.addEventListener("input", () => (clearTimeout(espera), (espera = setTimeout(revisar, 400))));
  revisar();
  // Ya asignado: es un CAMBIO (solo Calidad), con justificación y constancia.
  const yaAsignado = !!rec.Lote || (rec.NumeroIngreso !== null && rec.NumeroIngreso !== undefined);
  const just = el("textarea", { rows: "3", placeholder: "¿Por qué se cambia? (ej. Bodega asignó el número del proveedor equivocado)" });
  const h = hoja(`Lote e ingreso · ${(rec.Proveedor || "").trim()}`, [
    el("p", { class: "sub" }, `${rec.Fruta} · #${rec.ID_1} · cerrada ${st.fmtFecha(rec.HoraCierre)} · ${st.fmtKg(rec.TotalNeto)} kg`),
    el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "Lote"), lote,
      el("small", { class: "dim" }, sug.sufijo ? `Sugerido: día ${sug.base.slice(1, 4)} del año + número ${sug.sufijo} de este proveedor para esta fruta. Revísalo.` : "Sin número anterior para este proveedor y fruta: completa el número después del guion.")]),
    el("label", { class: "campo" }, [el("span", { class: "campo-label" }, "Número de ingreso"), ingreso, el("small", { class: "dim" }, `Sugerido el siguiente: ${sigIng}`)]),
    avisoIng,
    yaAsignado
      ? el("label", { class: "campo" }, [el("span", { class: "campo-label" }, `Justificación del cambio (obligatoria) · antes: ${rec.Lote || "—"} · ing. ${rec.NumeroIngreso ?? "—"}`), just])
      : null,
    el("button", { class: "btn btn-verde btn-xl", onclick: async () => {
      const l = lote.value.trim().toUpperCase(), n = numIngreso();
      if (!/^L\d{5}-\d+$/.test(l) && !(await confirmar("¿Lote correcto?", `"${l}" no tiene la forma L32326-21. ¿Guardar igual?`, { si: "Sí, guardar" }))) return;
      if (!n) return toast("Falta el número de ingreso", "err");
      const cambia = yaAsignado && (l !== (rec.Lote || "") || n !== rec.NumeroIngreso);
      if (cambia && just.value.trim().length < 10) return toast("Escribe la justificación del cambio", "err"), just.focus();
      const usados = n !== rec.NumeroIngreso ? await usadoEn(n).catch(() => []) : [];
      if (usados.length && !(await confirmar(`El N.º ${n} ya está usado`, `Está en: ${describir(usados)}. Cada hoja física tiene un número distinto: revisa la tuya antes de guardar.`, { si: "Guardar repetido", no: "Corregir número", peligro: true }))) return ingreso.focus();
      try {
        await st.asignarLoteIngreso(rec, { lote: l, ingreso: n }, just.value.trim());
      } catch (e) {
        return toast(e.message, "err");
      }
      h.cerrar(); toast(`Lote ${l} · ingreso ${n} guardados`); alTerminar?.();
    } }, "Guardar lote e ingreso"),
  ]);
}

export async function lista(vista) {
  const cont = el("div", { class: "ordenes" }, el("div", { class: "cargando" }, "Cargando recepciones…"));
  const buscar = el("input", { type: "search", class: "obs buscar", placeholder: "Buscar proveedor, fruta u orden…" });
  const dias = el("select", { class: "dias" }, [["1", "Hoy"], ["7", "Últimos 7 días"], ["30", "Últimos 30 días"]].map(([v, t]) => el("option", { value: v, ...(v === "7" ? { selected: "" } : {}) }, t)));
  vista.append(
    el("div", { class: "cab" }, [
      el("div", {}, [
        el("a", { href: "#/bodega", class: "volver" }, "← Órdenes"),
        el("h1", { class: "titulo" }, "Recepciones cerradas"),
        el("p", { class: "sub" }, "Resumen de cada recepción para el registro"),
      ]),
      el("div", { class: "cab-botones" }, [
        st.esAdministrador() ? el("button", { class: "btn btn-sec", onclick: () => formManual(cargar) }, "+ Entrada manual") : null,
        dias,
      ]),
    ]),
    buscar,
    cont
  );
  let filas = [];
  const pintar = () => {
    const q = st.norm(buscar.value);
    const vis = filas.filter((r) => !q || st.norm(`${r.Proveedor} ${r.Fruta} ${r.ID_1}`).includes(q));
    clear(cont);
    if (!vis.length) return vacio(cont, "No hay recepciones cerradas en ese período.");
    for (const r of vis) {
      cont.appendChild(
        el("a", { class: "orden cerrada", href: `#/bodega/ver/${r.ID}` }, [
          el("div", { class: "orden-info" }, [
            el("strong", { class: "orden-prov" }, (r.Proveedor || "").trim()),
            el("span", { class: "orden-fruta" }, r.Fruta),
            el("span", { class: "orden-fecha" }, `Cerrada ${st.fmtFecha(r.HoraCierre)} · #${r.ID_1}${r.Bodeguero ? ` · ${r.Bodeguero}` : ""}`),
          ]),
          el("div", { class: "orden-cant" }, [el("b", {}, st.fmtKg(r.TotalNeto)), el("small", {}, "KG neto")]),
          el("div", { class: "orden-accion" }, [
            r.Lote && r.NumeroIngreso
              ? el("span", { class: "estado estado-verde" }, `${r.Lote} · ing. ${r.NumeroIngreso}`)
              : el("button", { class: "btn btn-ambar", onclick: (e) => { e.preventDefault(); e.stopPropagation(); asignarLoteIngreso(r, cargar); } }, "Asignar lote e ingreso"),
            el("span", { class: "btn btn-sec" }, "Ver resumen"),
          ]),
        ])
      );
    }
  };
  async function cargar() {
    cont.replaceChildren(el("div", { class: "cargando" }, "Cargando recepciones…"));
    try {
      filas = await st.listarRecepcionesCerradas(Number(dias.value));
    } catch (e) {
      return vacio(cont, "No se pudo leer SharePoint: " + e.message);
    }
    pintar();
  }
  buscar.addEventListener("input", pintar);
  dias.addEventListener("change", cargar);
  cargar();
}

// Misma disposición que la hoja física «Recepción de fruta», para cotejar
// casillero por casillero. Lo que la app no registra queda sombreado.
function hojaFisica({ rec, orden, liberacion: lib, pallets }) {
  const kg = (n) => (n === null || n === undefined ? "" : st.fmtKg(n));
  const dia = (x) => (x ? st.fmtDia(st.diaISO(x)) : "");
  const tinta = (v, cls = "") => el("span", { class: `hf-tinta ${cls}` }, v === null || v === undefined ? "" : String(v));
  const linea = (k, v) => el("div", { class: "hf-linea" }, [el("span", {}, k), tinta(v)]);
  const casilla = (t, x) => el("div", { class: "hf-casilla" }, [el("span", {}, t), el("i", {}, x ? "X" : "")]);
  const filaFruta = (r) => {
    const m = (r.Fruta || "").match(/^(.*?)[\s-]*(MP\d+)\s*$/i);
    return el("tr", {}, [m ? m[2].toUpperCase() : "", m ? m[1] : r.Fruta, kg(r.TotalNeto), "Kg", r.Lote].map((v) => el("td", {}, tinta(v))).concat([el("td", { class: "hf-no" }), el("td", { class: "hf-no" })]));
  };
  const envases = pallets.reduce((a, p) => a + (+p.envases || 0), 0);
  const tabla = el("table", { class: "hf-tabla" }, [
    el("colgroup", {}, [12, 34, 14, 9, 13, 7, 11].map((w) => el("col", { style: `width:${w}%` }))),
    el("thead", {}, el("tr", {}, ["CÓDIGO", "FRUTA", "CANTIDAD", "UNIDAD", "LOTE", "ENVASES", "ALMACENAMIENTO"].map((x) => el("th", {}, x)))),
  ]);
  const cuerpo = el("tbody", {});
  const pintar = (otras) => {
    clear(cuerpo);
    const filas = [rec, ...otras];
    cuerpo.append(...filas.map(filaFruta), ...Array.from({ length: Math.max(0, 4 - filas.length) }, () => el("tr", {}, Array.from({ length: 7 }, () => el("td", {}, "")))));
  };
  pintar([]);
  tabla.append(cuerpo);
  const aviso = el("div", { class: "hf-aviso hidden" });
  st.mismaHojaFisica(rec).then(({ lineas, repetidas }) => {
    if (lineas.length) pintar(lineas);
    if (!repetidas.length) return;
    aviso.classList.remove("hidden");
    aviso.textContent = `⚠ El N.º ${rec.NumeroIngreso} también está en: ${repetidas.map((r) => `${(r.Proveedor || "").trim() || "sin proveedor"} · ${r.Fruta || ""}${r.TotalNeto ? ` · ${kg(r.TotalNeto)} kg` : ""} · ${dia(r.HoraLlegada)}`).join(" — ")}. Verifica con la hoja física cuál es el correcto.`;
  }).catch(() => {});
  const prog = orden?.CantidadProgramada;
  return el("article", { class: "hoja-fisica" }, [
    aviso,
    el("div", { class: "hf-scroll" }, el("div", { class: "hf-papel" }, [
      el("header", { class: "hf-cab" }, [
        el("img", { src: "icons/logo.png", alt: "Healthy Food" }),
        el("div", { class: "hf-emp" }, [el("b", {}, "HEALTHY FOOD MARCALMAN ECUADOR S.A.S"), el("small", {}, "Pifo, Pintag Km 4,8 E 36-21 Autopista E35 · Quito-Ecuador"), el("small", {}, `Orden #${rec.ID_1} en la app`)]),
        el("div", { class: "hf-num" }, [el("b", {}, "RECEPCIÓN DE FRUTA"), el("span", {}, rec.NumeroIngreso != null ? `Nº ${String(rec.NumeroIngreso).padStart(7, "0")}` : "Nº sin asignar")]),
      ]),
      el("div", { class: "hf-datos" }, [
        el("div", {}, [linea("PROVEEDOR:", (rec.Proveedor || "").trim()), linea("FECHA:", dia(rec.HoraLlegada)), linea("HORA PROGRAMADA:", orden?.FechaProgramada ? st.fmtHora(orden.FechaProgramada) : ""), linea("HORA LLEGADA:", st.fmtHora(rec.HoraLlegada))]),
        el("div", {}, [el("div", { class: "hf-linea" }, [el("span", {}, "CIUDAD:"), el("span", { class: "hf-tinta hf-no" })]), linea("PLACA:", rec.Placa), linea("CONDUCTOR:", rec.Conductor)]),
      ]),
      tabla,
      el("div", { class: "hf-pie" }, [
        el("section", {}, [
          el("h3", {}, "BODEGA"),
          el("div", { class: "hf-env" }, [
            el("span", {}, "# ENVASES"), tinta(envases || ""),
            el("span", {}, "HEALTHY"), el("span", { class: "hf-tinta hf-no" }),
            el("span", {}, "PROVEEDOR"), el("span", { class: "hf-tinta hf-no" }),
          ]),
        ]),
        el("section", {}, [
          el("h3", {}, "ASEGURAMIENTO DE CALIDAD"),
          el("div", { class: "hf-cal" }, [
            el("div", {}, [el("small", {}, "CUMPLE CARACTERÍSTICAS"), casilla("SI", lib?.Estado === "Liberado"), casilla("NO", lib?.Estado === "Rechazado")]),
            el("div", { class: "hf-no" }, [el("small", {}, "ETIQUETADO"), casilla("SI"), casilla("NO")]),
          ]),
        ]),
        el("section", {}, [
          el("h3", {}, "COMPRAS"),
          el("div", { class: "hf-com" }, [
            el("span", {}, "Cumple precio"), el("span", { class: "hf-tinta hf-no" }),
            el("span", {}, "Cumple cantidad"), tinta(prog != null ? `${kg(rec.TotalNeto)} de ${kg(prog)}` : ""),
            el("span", {}, "Cumple fecha de entrega"), tinta(orden?.FechaProgramada ? `prog. ${dia(orden.FechaProgramada)}` : ""),
            el("span", {}, "N° OC"), el("span", { class: "hf-tinta hf-no" }),
          ]),
        ]),
      ]),
      el("div", { class: "hf-firmas" }, [
        ...[rec.Bodeguero, lib?.Operario].map((n) => el("div", {}, [el("div", { class: "hf-espacio" }, tinta(n)), el("small", {}, "FIRMA AUTORIZADA")])),
        el("div", {}, [el("div", { class: "hf-espacio hf-no" }), el("small", {}, "FIRMA AUTORIZADA")]),
      ]),
      el("div", { class: "hf-obs" }, [
        el("span", {}, "OBSERVACIONES:"),
        el("div", { class: "hf-renglones" }, tinta(rec.ObservacionesProveedor)),
        el("div", { class: "hf-cont" }, [el("div", { class: "hf-no" }), el("small", {}, "FIRMA CONTABILIDAD"), el("small", {}, "FECHA:")]),
      ]),
      el("p", { class: "hf-nota" }, "Los casilleros sombreados no se registran en la app: revísalos solo en la hoja física."),
    ])),
  ]);
}

// Vista elegida (hoja física / detalle) y paso a la hoja anterior o siguiente.
function barraHoja(id, hoja, doc, porDefecto, ver) {
  const clave = "hub-recepcion:vistaRecepcion";
  const btns = [["hoja", "📄 Hoja física"], ["detalle", "📋 Detalle completo"]].map(([v, t]) => [v, el("button", { type: "button", class: "btn", onclick: () => (localStorage.setItem(clave, v), mostrar(v)) }, t)]);
  const mostrar = (v) => {
    hoja.classList.toggle("hidden", v !== "hoja");
    doc.classList.toggle("hidden", v === "hoja");
    for (const [k, b] of btns) b.className = `btn btn-mini ${k === v ? "btn-verde" : "btn-sec"}`;
  };
  mostrar(localStorage.getItem(clave) || porDefecto);
  let hojas = [];
  if (ver) try { hojas = JSON.parse(sessionStorage.getItem("hub-recepcion:hojas") || "[]"); } catch {}
  const i = hojas.findIndex(([x]) => x === id);
  const ir = (h, t) => (h ? el("a", { class: "btn btn-sec btn-mini", href: `${ver}${h[0]}` }, t(h[1])) : null);
  return el("div", { class: "no-print hf-barra" }, [
    el("div", { class: "fila-botones izq" }, btns.map(([, b]) => b)),
    i < 0 ? null : el("div", { class: "fila-botones izq" }, [ir(hojas[i - 1], (n) => `← Nº ${n}`), el("span", { class: "dim" }, `${i + 1} de ${hojas.length}`), ir(hojas[i + 1], (n) => `Nº ${n} →`)]),
  ]);
}

export async function detalle(vista, id, { volver = ["#/bodega/recepciones", "← Recepciones cerradas"], reenviar = true } = {}) {
  vista.appendChild(el("div", { class: "cargando" }, "Cargando resumen…"));
  let d;
  try {
    d = await st.detalleRecepcion(id);
  } catch (e) {
    return vacio(vista, "No se pudo leer SharePoint: " + e.message);
  }
  clear(vista);
  if (!d) return vacio(vista, "Recepción no encontrada.");
  const { rec, orden, liberacion, pallets } = d;
  const kg = (n) => (n === null || n === undefined ? "—" : `${st.fmtKg(n)} kg`);
  const fila = (k, v) => el("div", { class: "dato" }, [el("span", {}, k), el("b", {}, v ?? "—")]);

  const sumBruto = pallets.reduce((a, p) => a + (+p.bruto || 0), 0);
  const sumNeto = pallets.reduce((a, p) => a + (+p.neto || 0), 0);
  const sumEnv = pallets.reduce((a, p) => a + (+p.envases || 0), 0);
  const prog = orden?.CantidadProgramada;
  const dif = prog ? (rec.TotalNeto ?? 0) - prog : null;

  let envio;
  if (d.pendiente) envio = el("span", { class: "estado estado-ambar" }, "Pendiente de subir: el correo sale al conectarse");
  else if (!rec.Correo) envio = el("span", { class: "estado estado-ambar" }, "Sin correo de proveedor registrado");
  else envio = el("span", { class: "estado estado-verde" }, `Resumen enviado a ${rec.Correo}`);

  const lib = liberacion;
  // Trazabilidad: cambios de lote / ingreso hechos después de la asignación.
  const cambiosBox = el("div", { class: "cambios-traza" });
  st.cambiosDe("recepciones", rec.ID).then((xs) => {
    if (!xs.length) return;
    cambiosBox.append(
      el("h3", {}, "Cambios registrados"),
      el("ul", { class: "lista-prod" }, xs.map((x) => el("li", {}, `${st.fmtFecha(x.FechaResolucion || x.Created)} · ${x.Resolutor || x.Solicitante || ""} · ${(x.Resumen || "").replace(/\n/g, " · ")} — ${x.Justificacion || ""}`)))
    );
  });
  const libEstado = lib ? lib.Estado : orden?.Estado_calidad || "Sin liberación registrada";

  const hojaF = hojaFisica(d);
  const doc = el("article", { class: "resumen-doc" });
  vista.append(
    el("div", { class: "no-print acciones-resumen" }, [
      el("a", { href: volver[0], class: "volver" }, volver[1]),
      el("div", { class: "fila-botones" }, [
        !reenviar ? null : el("button", {
          class: "btn btn-sec",
          onclick: async () => {
            if (!(await confirmar("Reenviar resumen", `Se vuelve a enviar el correo a ${rec.Correo || "(sin correo)"} y a los responsables internos.`, { si: "Reenviar" }))) return;
            await st.reenviarResumen(rec);
            toast("Reenvío solicitado: el correo sale en 1-2 minutos");
          },
        }, "✉ Reenviar correo"),
        // Bodega asigna la primera vez; cambiar lo ya asignado es de Calidad (con constancia).
        !rec.Lote && (reenviar || st.esAprobador("recepcion"))
          ? el("button", { class: "btn btn-ambar", onclick: () => asignarLoteIngreso(rec, () => location.reload()) }, "Asignar lote e ingreso")
          : rec.Lote && st.esAprobador("recepcion")
            ? el("button", { class: "btn btn-ambar", onclick: () => asignarLoteIngreso(rec, () => location.reload()) }, "✎ Cambiar lote / ingreso")
            : null,
        st.esAdministrador() && rec.Estado === "Finalizada" ? el("button", { class: "btn btn-sec", onclick: () => editarCerrada(d) }, "✎ Editar recepción") : null,
        el("button", { class: "btn btn-azul", onclick: () => window.print() }, "🖨 Imprimir"),
      ]),
    ]),
    barraHoja(rec.ID, hojaF, doc, reenviar ? "detalle" : "hoja", reenviar ? null : "#/calidad/ver/"),
    hojaF,
    doc
  );
  doc.append(
    ...[
      el("header", { class: "doc-cab" }, [
        el("img", { src: "icons/logo.png", alt: "Healthy Food" }),
        el("div", {}, [el("h1", {}, "Resumen de recepción de fruta"), el("span", {}, `Orden #${rec.ID_1} · ${rec.Title || ""}`)]),
      ]),
      el("section", { class: "doc-sec" }, [
        el("h2", {}, "Datos generales"),
        el("div", { class: "datos" }, [
          fila("Proveedor", (rec.Proveedor || "").trim()),
          fila("Fruta", rec.Fruta),
          fila("Fecha programada", orden ? st.fmtFecha(orden.FechaProgramada) : "—"),
          fila("Cantidad programada", prog != null ? `${st.fmtKg(prog)} ${orden.Unidad || "KG"}` : "—"),
          fila("Llegada", st.fmtFecha(rec.HoraLlegada)),
          fila("Cierre", st.fmtFecha(rec.HoraCierre)),
          fila("Conductor", rec.Conductor),
          fila("Placa", rec.Placa),
          fila("Bodeguero", rec.Bodeguero),
          fila("Lote", rec.Lote),
          fila("Número de ingreso", rec.NumeroIngreso != null ? String(rec.NumeroIngreso) : null),
          fila("Registrado por", rec.Operario),
        ]),
        cambiosBox,
      ]),
      el("section", { class: "doc-sec" }, [
        el("h2", {}, "Liberación de Calidad"),
        lib
          ? el("div", { class: "datos" }, [
              fila("Estado", lib.Estado),
              fila("°Brix", String(lib.OData__x00b0_Brix ?? "—")),
              fila("pH", String(lib.PH ?? "—")),
              fila("Acidez", String(lib.Acidez ?? "—")),
              fila("Analista", lib.Operario),
              fila("Fecha", st.fmtFecha(lib.HoraCierre || lib.Created)),
            ])
          : el("div", { class: "aviso" }, `No hay registro de liberación para la orden #${rec.ID_1} (estado de calidad en la orden: ${libEstado}).`),
      ]),
      el("section", { class: "doc-sec" }, [
        el("h2", {}, "Totales"),
        el("div", { class: "datos" }, [
          fila("Neto recibido", kg(rec.TotalNeto)),
          fila("Neto pesado (suma de pallets)", kg(sumNeto)),
          fila("Bruto", kg(rec.TotalBruto ?? (pallets.length ? sumBruto : null))),
          fila("Tara total", kg(rec.TotalTara)),
          fila("Pallets", String(pallets.length)),
          fila("Envases", String(sumEnv)),
          fila("Faltante (−) / excedente (+)", dif === null ? "—" : `${dif > 0 ? "+" : ""}${st.fmtKg(dif)} kg`),
        ]),
      ]),
      el("section", { class: "doc-sec" }, [
        el("h2", {}, "Detalle de pallets"),
        el("table", { class: "doc-tabla" }, [
          el("tr", {}, ["N°", "Foto", "Bruto kg", "Envases", "Peso env. kg", "Tara pallet", "Neto kg", "Hora", "Obs."].map((x) => el("th", {}, x))),
          ...pallets.map((p) =>
            el("tr", {}, [
              el("td", {}, String(p.numero ?? "")),
              el("td", {}, p.fotoRemota ? imagen({ remota: p.fotoRemota }, "doc-foto") : "—"),
              el("td", {}, st.fmtKg(p.bruto)),
              el("td", {}, String(p.envases || 0)),
              el("td", {}, st.fmtKg(p.pUnit)),
              el("td", {}, st.fmtKg(p.taraPallet)),
              el("td", {}, st.fmtKg(p.neto)),
              el("td", {}, st.fmtHora(p.hora)),
              el("td", {}, p.obs || ""),
            ])
          ),
        ]),
      ]),
      el("section", { class: "doc-sec" }, [
        el("h2", {}, "Comentarios"),
        el("p", {}, rec.ObservacionesProveedor || "—"),
      ]),
      el("section", { class: "doc-sec doc-firma" }, [
        el("h2", {}, "Firma del proveedor"),
        rec.FirmaProveedor ? imagen({ remota: { lista: "recepciones", id: rec.ID, valor: rec.FirmaProveedor } }, "firma-img") : el("p", {}, "Sin firma"),
      ]),
      reenviar ? el("section", { class: "doc-sec no-print" }, [el("h2", {}, "Correo"), envio]) : null,
    ].filter(Boolean)
  );
}
