// Compras: crea las órdenes de recepción de fruta (lista RECEPCIONES) de las
// que parte todo el flujo (Calidad libera, Bodega recibe). El ID_N, que vincula
// liberación, recepción y pallets, se genera solo: n.º de orden del día + día +
// mes de la fecha programada (ej. 20112 = 2.ª orden del 01/12). Los proveedores
// y sus frutas habituales salen del historial de órdenes.

import { el, clear } from "./dom.js";
import * as st from "./store.js";
import { toast, hoja, confirmar, campoNum, vacio } from "./ui.js";
import { btnSolicitudes } from "./solicitudes.js";

const hora = (iso) => new Date(iso).toLocaleTimeString("es-EC", { timeZone: "America/Guayaquil", hour: "2-digit", minute: "2-digit", hour12: false });

export async function render(vista, resto = []) {
  if (resto[0] === "cumplimiento") return (await import("./cumplimiento.js")).render(vista);
  if (resto[0] === "solicitudes") return (await import("./solicitudes.js")).render(vista, "compras", ["#/compras", "← Órdenes de recepción"]);
  const lista = el("div", { class: "ordenes" }, el("div", { class: "cargando" }, "Cargando órdenes…"));
  const buscar = el("input", { type: "search", class: "obs buscar", placeholder: "Buscar proveedor, fruta o n.º de orden…" });
  vista.append(
    el("div", { class: "cab" }, [
      el("div", {}, [el("h1", { class: "titulo" }, "Órdenes de recepción"), el("p", { class: "sub" }, "Compras programa la fruta; Calidad la libera y Bodega la recibe con el mismo n.º de orden")]),
      el("div", { class: "cab-botones" }, [
        el("button", { class: "btn btn-sec", onclick: () => cargar() }, "↻ Actualizar"),
        el("a", { class: "btn btn-sec", href: "#/compras/cumplimiento", title: "KR CM-04: proveedores a tiempo y completos, por semana" }, "📊 Cumplimiento"),
        btnSolicitudes("compras", "#/compras/solicitudes"),
        el("button", { class: "btn btn-sec", onclick: () => imagenDelDia() }, "📷 Imagen para WhatsApp"),
        el("button", { class: "btn btn-verde btn-xl", onclick: () => formOrden({ alTerminar: cargar }) }, "+ Nueva orden"),
      ]),
    ]),
    buscar,
    lista
  );

  let filas = [];
  const pintar = () => {
    const q = st.norm(buscar.value);
    const vis = filas.filter((o) => !q || st.norm(`${o.Proveedor} ${o.Fruta} ${st.idnDe(o)}`).includes(q));
    clear(lista);
    if (!vis.length) return vacio(lista, q ? "Nada coincide con la búsqueda." : "No hay órdenes en estos días. Crea una con «+ Nueva orden».");
    const hoy = st.hoyISO();
    const dia = (o) => st.diaISO(o.FechaProgramada);
    const grupos = [
      ["Atrasadas (programadas, sin recibir)", vis.filter((o) => dia(o) < hoy && o.Estado === "Programada")],
      ["Hoy", vis.filter((o) => dia(o) === hoy)],
      ["Mañana", vis.filter((o) => dia(o) === st.sumarDias(hoy, 1))],
      ["Próximos días", vis.filter((o) => dia(o) > st.sumarDias(hoy, 1))],
      ["Días anteriores", vis.filter((o) => dia(o) < hoy && o.Estado !== "Programada")],
    ];
    for (const [titulo, os] of grupos) {
      if (!os.length) continue;
      lista.appendChild(el("h3", { class: "grupo" }, `${titulo} · ${os.length}`));
      for (const o of os.sort((a, b) => String(a.FechaProgramada).localeCompare(String(b.FechaProgramada)))) lista.appendChild(tarjeta(o));
    }
  };
  const tarjeta = (o) => {
    const programada = o.Estado === "Programada";
    const cal = o.Estado_calidad || "Pendiente";
    return el("article", { class: `orden ${o.Estado === "Cancelada" ? "cancelada" : ""}` }, [
      el("div", { class: "orden-info" }, [
        el("strong", { class: "orden-prov" }, (o.Proveedor || "").trim()),
        el("span", {}, o.Fruta || ""),
        el("span", { class: "orden-fecha" }, `${st.fmtDia(st.diaISO(o.FechaProgramada))} ${hora(o.FechaProgramada)} · #${st.idnDe(o)}${o.ObservacionesCompras ? ` · ${o.ObservacionesCompras}` : ""}`),
        el("div", { class: "chips" }, [
          el("span", { class: `estado ${o.Estado === "Cancelada" ? "estado-rojo" : programada ? "estado-ambar" : "estado-verde"}` }, o.Estado === "Programada" ? "Programada" : o.Estado === "Completada" ? "Recibida" : o.Estado),
          el("span", { class: `estado ${cal === "Liberado" ? "estado-verde" : cal === "Rechazado" ? "estado-rojo" : "estado-gris"}` }, `Calidad: ${cal}`),
        ]),
      ]),
      el("div", { class: "orden-cant" }, [el("b", {}, st.fmtKg(o.CantidadProgramada)), el("small", {}, o.Unidad || "KG")]),
      el("div", { class: "fila-botones orden-acciones" }, [
        solPend.has(o.ID)
          ? el("a", { class: "btn btn-sec btn-mini", href: "#/compras/solicitudes", title: solPend.get(o.ID).Resumen || "" }, "⏳ Cambio pendiente")
          : o.Estado !== "Cancelada"
            ? el("button", { class: "btn btn-sec btn-mini", onclick: () => editarOSolicitar(o) }, o.Estado === "Programada" || st.esAprobador("compras") ? "✎ Editar" : "Solicitar cambio")
            : null,
        el("button", { class: "btn btn-sec btn-mini", title: "Nueva orden con los mismos datos", onclick: () => formOrden({ base: o, alTerminar: cargar }) }, "⧉ Duplicar"),
        programada && cal === "Pendiente"
          ? el("button", {
              class: "btn btn-sec btn-mini btn-borrar",
              onclick: async () => {
                const motivo = await motivoCancelacion(o);
                if (!motivo) return;
                await st.cancelarOrden(o, motivo);
                await st.subirAhora();
                toast("Orden cancelada");
                cargar();
              },
            }, "Cancelar")
          : null,
      ]),
    ]);
  };

  // Antes de la recepción se edita libre; ya recibida, con solicitud (o directo
  // con constancia si la cuenta es aprobadora de Compras).
  let solPend = new Map();
  async function editarOSolicitar(o) {
    if (!(await st.ordenRecibida(o))) return formOrden({ orden: o, alTerminar: cargar });
    formOrden({ orden: o, recibida: true, alTerminar: cargar });
  }

  async function cargar() {
    lista.replaceChildren(el("div", { class: "cargando" }, "Cargando órdenes…"));
    solPend = new Map((await st.solicitudesPendientes("compras").catch(() => [])).filter((x) => x.Lista === "ordenes").map((x) => [x.ItemID, x]));
    try {
      filas = await st.ordenesCompras(st.sumarDias(st.hoyISO(), -7), st.sumarDias(st.hoyISO(), 30));
    } catch (e) {
      return vacio(lista, "No se pudo leer SharePoint: " + e.message);
    }
    pintar();
    st.sincronizarSeguimientoSiToca(); // KR CM-04 a Seguimiento de OKR, en silencio
  }
  buscar.addEventListener("input", pintar);
  cargar();
}

// Cancelar pide el motivo: si el proveedor no entregó, la orden cuenta como
// incumplida en el KR CM-04; si HF la reprograma o ya no la necesita, no cuenta.
function motivoCancelacion(o) {
  return new Promise((resolve) => {
    let r = null;
    const elegir = (m) => () => ((r = m), h.cerrar());
    const h = hoja(
      "Cancelar orden",
      [
        el("p", { class: "conf-texto" }, `#${st.idnDe(o)} · ${(o.Proveedor || "").trim()} · ${o.Fruta}. Deja de aparecer en Calidad y Bodega. ¿Por qué se cancela?`),
        el("div", { class: "fila-botones fila-col" }, [
          el("button", { class: "btn btn-rojo", onclick: elegir(st.MOTIVO_NO_ENTREGO) }, "El proveedor no entregó"),
          el("button", { class: "btn btn-sec", onclick: elegir(st.MOTIVO_HF) }, "HF la reprogramó o ya no la necesita"),
          el("button", { class: "btn btn-sec", onclick: () => h.cerrar() }, "No cancelar"),
        ]),
        el("p", { class: "nota" }, "«El proveedor no entregó» cuenta como incumplimiento en el indicador de cumplimiento de proveedores."),
      ],
      { ancho: 440, onCerrar: () => resolve(r) }
    );
  });
}

// Nueva orden, edición o duplicado. Proveedor con lista (historial) y frutas
// habituales primero; cantidad/unidad/hora se proponen de su última orden.
async function formOrden({ orden = null, base = null, recibida = false, alTerminar }) {
  const [frutas, hist] = await Promise.all([st.opcionesFruta(), st.historialCompras().catch(() => ({ proveedores: [] }))]);
  const editando = !!orden;
  const datos = orden || base || {};
  const liberada = editando && (orden.Estado_calidad || "Pendiente") !== "Pendiente";
  const aprobador = st.esAprobador("compras");
  // Ya analizada o recibida: la fruta queda fija (solo Sistemas la corrige).
  const analizada = liberada || recibida;
  const frutaFija = analizada && !st.esAdministrador();
  const just = el("textarea", { rows: "3", placeholder: "¿Por qué se cambia? (ej. la cantidad programada estaba mal digitada)" });
  const manana = st.sumarDias(st.hoyISO(), 1);

  const dl = el("datalist", { id: "dl-proveedores" }, hist.proveedores.map((p) => el("option", { value: p.nombre })));
  const prov = el("input", { type: "text", list: "dl-proveedores", value: (datos.Proveedor || "").trim(), placeholder: "Escribe para buscar…", autocomplete: "off" });
  const fruta = el("select");
  const cant = campoNum("Cantidad", { valor: datos.CantidadProgramada ?? "" });
  const unidad = el("select", {}, ["KG", "Sacos", "Gavetas"].map((u) => el("option", { value: u }, u)));
  unidad.value = datos.Unidad || "KG";
  const fecha = el("input", { type: "date", value: editando ? st.diaISO(orden.FechaProgramada) : manana });
  const horaI = el("input", { type: "time", value: datos.FechaProgramada ? hora(datos.FechaProgramada) : "07:00" });
  const obs = el("input", { type: "text", value: datos.ObservacionesCompras || "", placeholder: "Opcional" });
  const idInfo = el("p", { class: "nota id-orden" });

  const delProveedor = () => hist.proveedores.find((p) => st.norm(p.nombre) === st.norm(prov.value)) || null;
  const pintarFrutas = () => {
    const p = delProveedor();
    const actual = fruta.value || datos.Fruta || "";
    const habituales = p ? p.frutas.filter((f) => frutas.includes(f)) : [];
    clear(fruta);
    fruta.append(el("option", { value: "" }, "— Elige la fruta —"));
    if (habituales.length) fruta.append(el("optgroup", { label: "Habituales de este proveedor" }, habituales.map((f) => el("option", { value: f }, f))));
    fruta.append(el("optgroup", { label: habituales.length ? "Todas las frutas" : "Frutas" }, frutas.filter((f) => !habituales.includes(f)).map((f) => el("option", { value: f }, f))));
    if (analizada && actual && !frutas.includes(actual)) fruta.append(el("option", { value: actual }, actual));
    fruta.value = actual && (analizada || frutas.includes(actual)) ? actual : habituales.length === 1 ? habituales[0] : "";
    fruta.disabled = frutaFija;
  };
  // Al elegir proveedor/fruta (orden nueva): propone cantidad, unidad y hora de su última orden.
  const proponer = () => {
    if (editando || base) return;
    const p = delProveedor();
    const u = p?.ultimas[fruta.value] || null;
    if (u) {
      if (!cant.input.value) cant.input.value = String(u.cantidad ?? "");
      unidad.value = u.unidad || unidad.value;
      horaI.value = u.hora || horaI.value;
    }
  };
  const pintarId = async () => {
    if (editando && st.diaISO(orden.FechaProgramada) === fecha.value) return (idInfo.textContent = `N.º de orden: #${st.idnDe(orden)}`);
    if (liberada || recibida) return (idInfo.textContent = `N.º de orden: #${st.idnDe(orden)} (se mantiene: ya tiene ${recibida ? "recepción" : "liberación de Calidad"})`);
    idInfo.textContent = "Calculando n.º de orden…";
    try {
      const n = await st.siguienteIdn(fecha.value);
      idInfo.textContent = `${editando ? "Pasará a ser" : "Se creará como"} la orden #${n} (${n.slice(0, -4)}.ª del ${st.fmtDia(fecha.value)})`;
    } catch {
      idInfo.textContent = "El n.º de orden se asigna al guardar (se necesita conexión).";
    }
  };
  prov.addEventListener("change", () => (pintarFrutas(), proponer()));
  fruta.addEventListener("change", proponer);
  fecha.addEventListener("change", pintarId);
  pintarFrutas();
  pintarId();

  const textoBtn = recibida ? (aprobador ? "Guardar cambio" : "Enviar solicitud") : editando ? "Guardar cambios" : "Crear orden";
  const btn = el("button", { class: "btn btn-verde btn-xl" }, textoBtn);
  const campo = (l, x) => el("label", { class: "campo" }, [el("span", { class: "campo-label" }, l), x]);
  const h = hoja(recibida ? (aprobador ? `Editar orden #${st.idnDe(orden)} (ya recibida)` : `Solicitar cambio · orden #${st.idnDe(orden)}`) : editando ? `Editar orden #${st.idnDe(orden)}` : base ? "Duplicar orden" : "Nueva orden de recepción", [
    recibida
      ? el("p", { class: "aviso" }, aprobador
          ? "Bodega ya recibió esta orden: el cambio se aplica al guardar y queda registrado con tu justificación."
          : "Bodega ya recibió esta orden: el cambio NO se aplica todavía, se envía para aprobación con tu justificación.")
      : liberada
        ? el("p", { class: "nota" }, "Calidad ya analizó esta orden: si corriges el proveedor, se corrige también en su liberación. El n.º de orden no cambia.")
        : null,
    campo("Proveedor", el("div", {}, [prov, dl])),
    el("p", { class: "nota" }, "Si el proveedor es nuevo, escríbelo completo: queda en la lista para la próxima vez."),
    campo("Fruta", fruta),
    frutaFija ? el("p", { class: "nota" }, `🔒 ${st.MSG_FRUTA_FIJA}`) : analizada ? el("p", { class: "nota" }, "Solo Sistemas: al cambiar la fruta se corrige también en la liberación de Calidad y en la recepción.") : null,
    el("div", { class: "campos-2" }, [cant.wrap, campo("Unidad", unidad)]),
    el("div", { class: "campos-2" }, [campo("Fecha de llegada", fecha), campo("Hora", horaI)]),
    campo("Observaciones", obs),
    idInfo,
    recibida ? campo("Justificación (obligatoria)", just) : analizada && !frutaFija ? campo("Justificación (obligatoria si cambias la fruta)", just) : null,
    btn,
  ]);
  setTimeout(() => (prov.value ? cant.input : prov).focus(), 250);

  btn.addEventListener("click", async () => {
    const proveedor = prov.value.trim().replace(/\s+/g, " ");
    const cantidad = cant.val();
    if (!proveedor) return toast("Escribe el proveedor", "err"), prov.focus();
    if (!fruta.value) return toast("Elige la fruta", "err");
    if (!cantidad || cantidad <= 0) return toast("Escribe la cantidad", "err");
    if (!fecha.value || !horaI.value) return toast("Indica fecha y hora de llegada", "err");
    if (!editando && fecha.value < st.hoyISO() && !(await confirmar("Fecha pasada", `La orden queda programada para el ${st.fmtDia(fecha.value)}, que ya pasó. ¿Es correcto?`, { si: "Sí" }))) return;
    btn.disabled = true;
    btn.textContent = "Guardando…";
    const v = { proveedor, fruta: fruta.value, cantidad, unidad: unidad.value, fecha: fecha.value, hora: horaI.value, obs: obs.value.trim() };
    if (recibida) {
      const cambios = st.cambiosOrden(orden, v);
      if (!cambios.length) return (btn.disabled = false), (btn.textContent = textoBtn), toast("No cambiaste ningún dato", "err");
      if (just.value.trim().length < 10) return (btn.disabled = false), (btn.textContent = textoBtn), toast("Escribe la justificación", "err"), just.focus();
      const datosSol = { modulo: "compras", lista: "ordenes", item: orden, referencia: `Orden #${st.idnDe(orden)} · ${(orden.Proveedor || "").trim()} · ${orden.Fruta}`, cambios, justificacion: just.value.trim() };
      try {
        if (aprobador) await st.editarDirecto(datosSol);
        else await st.solicitarModificacion(datosSol);
        await st.subirAhora();
      } catch (e) {
        btn.disabled = false;
        btn.textContent = textoBtn;
        return toast(e.message, "err");
      }
      h.cerrar();
      toast(aprobador ? "Cambio guardado y registrado" : "Solicitud enviada para aprobación");
      return alTerminar?.();
    }
    try {
      const r = editando ? await st.editarOrdenCompras(orden, v, just.value.trim()) : await st.crearOrdenCompras(v);
      h.cerrar();
      toast(editando ? `Orden #${r} actualizada` : `Orden #${r} creada: ya la ven Calidad y Bodega`);
      alTerminar?.();
    } catch (e) {
      btn.disabled = false;
      btn.textContent = textoBtn;
      toast(e.message.includes("conexión") || e.message.includes("SharePoint") ? `No se pudo guardar (se necesita conexión): ${e.message}` : e.message, "err");
    }
  });
}

// ---------------- imagen para WhatsApp ----------------
// Lo programado de un día como imagen (PNG) para copiar y pegar en WhatsApp.
async function imagenDelDia() {
  const hoy = st.hoyISO();
  const dia = el("select", { class: "dias" }, [["man", "Mañana"], ["hoy", "Hoy"], ["fecha", "Otra fecha…"]].map(([v, t]) => el("option", { value: v }, t)));
  const fecha = el("input", { type: "date", class: "dias hidden", value: st.sumarDias(hoy, 2) });
  const prev = el("div", { class: "img-prev" }, el("div", { class: "cargando" }, "Armando imagen…"));
  const btnCopiar = el("button", { class: "btn btn-verde" }, "📋 Copiar imagen");
  const btnCompartir = el("button", { class: "btn btn-azul" }, "📤 Compartir");
  const btnBajar = el("button", { class: "btn btn-sec" }, "⬇ Descargar");
  let blob = null;
  let nombre = "";
  const elegido = () => (dia.value === "hoy" ? hoy : dia.value === "man" ? st.sumarDias(hoy, 1) : fecha.value);
  hoja("Imagen de lo programado", [
    el("div", { class: "fila-botones izq" }, [dia, fecha]),
    prev,
    el("div", { class: "fila-botones" }, [btnCopiar, navigator.share ? btnCompartir : null, btnBajar]),
    el("p", { class: "nota" }, "«Copiar imagen» y luego pegar (Ctrl+V) en el chat de WhatsApp Web. En el celular usa «Compartir» → WhatsApp."),
  ], { ancho: 720 });
  const armar = async () => {
    prev.replaceChildren(el("div", { class: "cargando" }, "Armando imagen…"));
    const d = elegido();
    let os = [];
    try {
      os = (await st.ordenesCompras(d, d)).filter((o) => o.Estado !== "Cancelada").sort((a, b) => String(a.FechaProgramada).localeCompare(String(b.FechaProgramada)));
    } catch (e) {
      return prev.replaceChildren(el("p", { class: "aviso" }, "No se pudo leer SharePoint: " + e.message));
    }
    const canvas = dibujarDia(d, os);
    nombre = `Recepcion_programada_${d}.png`;
    blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
    canvas.className = "img-canvas";
    prev.replaceChildren(canvas);
  };
  dia.addEventListener("change", () => (fecha.classList.toggle("hidden", dia.value !== "fecha"), armar()));
  fecha.addEventListener("change", armar);
  btnCopiar.addEventListener("click", async () => {
    if (!blob) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      toast("Imagen copiada: pégala en WhatsApp (Ctrl+V)");
    } catch {
      toast("Este navegador no deja copiar imágenes: usa «Descargar» o «Compartir»", "err");
    }
  });
  btnCompartir.addEventListener("click", async () => {
    if (!blob) return;
    const file = new File([blob], nombre, { type: "image/png" });
    try {
      if (navigator.canShare && !navigator.canShare({ files: [file] })) throw new Error("no se puede");
      await navigator.share({ files: [file], title: "Recepción programada" });
    } catch (e) {
      if (e?.name !== "AbortError") toast("No se pudo compartir: usa «Descargar»", "err");
    }
  });
  btnBajar.addEventListener("click", () => {
    if (!blob) return;
    const a = el("a", { href: URL.createObjectURL(blob), download: nombre });
    document.body.appendChild(a);
    a.click();
    a.remove();
  });
  armar();
}

// "MORA DE CASTILLA-MP00016" → "MORA DE CASTILLA" (más legible en el celular).
const sinCodigo = (f) => String(f || "").replace(/\s*-\s*[A-Z]+\d+\s*$/, "");

function dibujarDia(dia, os) {
  const W = 1080;
  const PAD = 40;
  const FILA = 64;
  const totales = {};
  for (const o of os) {
    const k = `${o.Fruta}|${o.Unidad || "KG"}`;
    totales[k] = (totales[k] || 0) + (Number(o.CantidadProgramada) || 0);
  }
  const nTot = Object.keys(totales).length;
  const c = document.createElement("canvas");
  c.width = W;
  let g = c.getContext("2d");
  const F = (peso, t) => `${peso} ${t}px Segoe UI, Roboto, Arial, sans-serif`;
  // Observaciones de Compras: debajo de la fila, hasta 2 líneas.
  const OBS_X = PAD + 100, OBS_W = W - PAD - OBS_X, OBS_L = 32;
  g.font = F(400, 22);
  const partir = (t) => {
    const lineas = [];
    let act = "";
    for (const w of String(t || "").trim().split(/\s+/).filter(Boolean)) {
      const prueba = act ? `${act} ${w}` : w;
      if (g.measureText(prueba).width > OBS_W && act) (lineas.push(act), (act = w));
      else act = prueba;
    }
    if (act) lineas.push(act);
    if (lineas.length > 2) lineas.splice(1, lineas.length, lineas.slice(1).join(" "));
    return lineas;
  };
  const obsDe = os.map((o) => partir(o.ObservacionesCompras));
  const altoFila = (i) => FILA + (obsDe[i].length ? obsDe[i].length * OBS_L + 4 : 0);
  const H = 210 + (os.length ? os.reduce((a, _, i) => a + altoFila(i), 0) : FILA) + (nTot ? 70 + nTot * 40 : 0) + 60;
  c.height = H;
  g = c.getContext("2d");
  const corta = (t, max) => {
    t = String(t || "");
    while (g.measureText(t).width > max && t.length > 3) t = t.slice(0, -2);
    return t;
  };
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, W, H);
  // cabecera
  g.fillStyle = "#849e4d";
  g.fillRect(0, 0, W, 130);
  g.fillStyle = "#ffffff";
  g.font = F(700, 40);
  g.fillText("Recepción de fruta programada", PAD, 62);
  const f = new Date(`${dia}T12:00:00-05:00`).toLocaleDateString("es-EC", { timeZone: "America/Guayaquil", weekday: "long", day: "2-digit", month: "long", year: "numeric" });
  g.font = F(500, 28);
  g.fillText(`${f.charAt(0).toUpperCase()}${f.slice(1)} · ${os.length} orden${os.length === 1 ? "" : "es"}`, PAD, 105);
  // encabezados
  const cols = [["Hora", PAD], ["Proveedor", PAD + 100], ["Fruta", PAD + 390], ["Cantidad", W - PAD - 165]];
  let y = 175;
  g.fillStyle = "#5f7a2e";
  g.font = F(700, 24);
  for (const [t, x] of cols) g.fillText(t, x, y);
  g.fillStyle = "#e3e8d9";
  g.fillRect(PAD, y + 14, W - 2 * PAD, 2);
  y += 20;
  if (!os.length) {
    g.fillStyle = "#6b7562";
    g.font = F(500, 28);
    g.fillText("Sin órdenes programadas para este día.", PAD, y + 48);
  }
  os.forEach((o, i) => {
    if (i % 2 === 0) {
      g.fillStyle = "#f5f7f0";
      g.fillRect(PAD - 10, y + 6, W - 2 * PAD + 20, altoFila(i));
    }
    const base = y + 46;
    g.fillStyle = "#1d2318";
    g.font = F(700, 28);
    g.fillText(new Date(o.FechaProgramada).toLocaleTimeString("es-EC", { timeZone: "America/Guayaquil", hour: "2-digit", minute: "2-digit", hour12: false }), cols[0][1], base);
    g.font = F(600, 26);
    g.fillText(corta((o.Proveedor || "").trim(), 275), cols[1][1], base);
    g.font = F(400, 21);
    g.fillText(corta(sinCodigo(o.Fruta), cols[3][1] - cols[2][1] - 20), cols[2][1], base);
    g.font = F(700, 28);
    g.fillText(`${Number(o.CantidadProgramada || 0).toLocaleString("es-EC")} ${o.Unidad || "KG"}`, cols[3][1], base);
    if (obsDe[i].length) {
      g.fillStyle = "#4a5a3a";
      g.font = F(400, 22);
      obsDe[i].forEach((l, j) => g.fillText(corta(j === 0 ? `📝 ${l}` : l, OBS_W), OBS_X, base + 34 + j * OBS_L));
    }
    y += altoFila(i);
  });
  // totales por fruta
  if (nTot) {
    y += 30;
    g.fillStyle = "#5f7a2e";
    g.font = F(700, 26);
    g.fillText("Total por fruta", PAD, y + 20);
    y += 30;
    for (const [k, v] of Object.entries(totales).sort((a, b) => b[1] - a[1])) {
      const [fr, u] = k.split("|");
      g.fillStyle = "#1d2318";
      g.font = F(500, 24);
      g.fillText(corta(sinCodigo(fr), 640), PAD, y + 30);
      g.font = F(700, 24);
      g.fillText(`${v.toLocaleString("es-EC")} ${u}`, W - PAD - 165, y + 30);
      y += 40;
    }
  }
  g.fillStyle = "#6b7562";
  g.font = F(400, 18);
  g.fillText(`Healthy Food · generado ${new Date().toLocaleString("es-EC", { timeZone: "America/Guayaquil", dateStyle: "short", timeStyle: "short" })}`, PAD, H - 24);
  return c;
}
