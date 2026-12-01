// Compras: crea las órdenes de recepción de fruta (lista RECEPCIONES) de las
// que parte todo el flujo (Calidad libera, Bodega recibe). El ID_N, que vincula
// liberación, recepción y pallets, se genera solo: n.º de orden del día + día +
// mes de la fecha programada (ej. 20112 = 2.ª orden del 01/12). Los proveedores
// y sus frutas habituales salen del historial de órdenes.

import { el, clear } from "./dom.js";
import * as st from "./store.js";
import { toast, hoja, confirmar, campoNum, vacio } from "./ui.js";

const hora = (iso) => new Date(iso).toLocaleTimeString("es-EC", { timeZone: "America/Guayaquil", hour: "2-digit", minute: "2-digit", hour12: false });

export async function render(vista) {
  const lista = el("div", { class: "ordenes" }, el("div", { class: "cargando" }, "Cargando órdenes…"));
  const buscar = el("input", { type: "search", class: "obs buscar", placeholder: "Buscar proveedor, fruta o n.º de orden…" });
  vista.append(
    el("div", { class: "cab" }, [
      el("div", {}, [el("h1", { class: "titulo" }, "Órdenes de recepción"), el("p", { class: "sub" }, "Compras programa la fruta; Calidad la libera y Bodega la recibe con el mismo n.º de orden")]),
      el("div", { class: "cab-botones" }, [
        el("button", { class: "btn btn-sec", onclick: () => cargar() }, "↻ Actualizar"),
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
        programada ? el("button", { class: "btn btn-sec btn-mini", onclick: () => formOrden({ orden: o, alTerminar: cargar }) }, "✎ Editar") : null,
        el("button", { class: "btn btn-sec btn-mini", title: "Nueva orden con los mismos datos", onclick: () => formOrden({ base: o, alTerminar: cargar }) }, "⧉ Duplicar"),
        programada && cal === "Pendiente"
          ? el("button", {
              class: "btn btn-sec btn-mini btn-borrar",
              onclick: async () => {
                if (!(await confirmar("Cancelar orden", `#${st.idnDe(o)} · ${(o.Proveedor || "").trim()} · ${o.Fruta}. Deja de aparecer en Calidad y Bodega.`, { si: "Cancelar orden", peligro: true }))) return;
                await st.cancelarOrden(o);
                await st.subirAhora();
                toast("Orden cancelada");
                cargar();
              },
            }, "Cancelar")
          : null,
      ]),
    ]);
  };

  async function cargar() {
    lista.replaceChildren(el("div", { class: "cargando" }, "Cargando órdenes…"));
    try {
      filas = await st.ordenesCompras(st.sumarDias(st.hoyISO(), -7), st.sumarDias(st.hoyISO(), 30));
    } catch (e) {
      return vacio(lista, "No se pudo leer SharePoint: " + e.message);
    }
    pintar();
  }
  buscar.addEventListener("input", pintar);
  cargar();
}

// Nueva orden, edición o duplicado. Proveedor con lista (historial) y frutas
// habituales primero; cantidad/unidad/hora se proponen de su última orden.
async function formOrden({ orden = null, base = null, alTerminar }) {
  const [frutas, hist] = await Promise.all([st.opcionesFruta(), st.historialCompras().catch(() => ({ proveedores: [] }))]);
  const editando = !!orden;
  const datos = orden || base || {};
  const liberada = editando && (orden.Estado_calidad || "Pendiente") !== "Pendiente";
  const manana = st.sumarDias(st.hoyISO(), 1);

  const dl = el("datalist", { id: "dl-proveedores" }, hist.proveedores.map((p) => el("option", { value: p.nombre })));
  const prov = el("input", { type: "text", list: "dl-proveedores", value: (datos.Proveedor || "").trim(), placeholder: "Escribe para buscar…", autocomplete: "off", ...(liberada ? { disabled: "" } : {}) });
  const fruta = el("select", liberada ? { disabled: "" } : {});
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
    fruta.value = actual && frutas.includes(actual) ? actual : habituales.length === 1 ? habituales[0] : "";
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
    if (liberada) return (idInfo.textContent = `N.º de orden: #${st.idnDe(orden)} (ya liberada: no se puede mover a otro día)`);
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

  const btn = el("button", { class: "btn btn-verde btn-xl" }, editando ? "Guardar cambios" : "Crear orden");
  const campo = (l, x) => el("label", { class: "campo" }, [el("span", { class: "campo-label" }, l), x]);
  const h = hoja(editando ? `Editar orden #${st.idnDe(orden)}` : base ? "Duplicar orden" : "Nueva orden de recepción", [
    campo("Proveedor", el("div", {}, [prov, dl])),
    el("p", { class: "nota" }, liberada ? "Calidad ya analizó esta orden: proveedor, fruta y día no se cambian (sí cantidad, hora y observación)." : "Si el proveedor es nuevo, escríbelo completo: queda en la lista para la próxima vez."),
    campo("Fruta", fruta),
    el("div", { class: "campos-2" }, [cant.wrap, campo("Unidad", unidad)]),
    el("div", { class: "campos-2" }, [campo("Fecha de llegada", fecha), campo("Hora", horaI)]),
    campo("Observaciones", obs),
    idInfo,
    btn,
  ]);
  if (liberada) fecha.disabled = true;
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
    try {
      const r = editando ? await st.editarOrdenCompras(orden, v) : await st.crearOrdenCompras(v);
      h.cerrar();
      toast(editando ? `Orden #${r} actualizada` : `Orden #${r} creada: ya la ven Calidad y Bodega`);
      alTerminar?.();
    } catch (e) {
      btn.disabled = false;
      btn.textContent = editando ? "Guardar cambios" : "Crear orden";
      toast(e.message.includes("conexión") || e.message.includes("SharePoint") ? `No se pudo guardar (se necesita conexión): ${e.message}` : e.message, "err");
    }
  });
}
