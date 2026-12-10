// KR CM-04 «Cumplimiento de proveedores completo y a tiempo» (Compras).
// Se calcula solo con las mismas listas (órdenes, liberaciones, recepciones):
// nadie digita nada. Las semanas cerradas se suben a la lista Seguimiento de
// Planificación Estratégica (st.sincronizarSeguimiento).

import { el, clear } from "./dom.js";
import * as st from "./store.js";
import { CONFIG } from "./config.js";
import { vacio } from "./ui.js";

const C = CONFIG.cumplimiento;
const pct = (x) => (x === null || x === undefined ? "—" : `${(x * 100).toLocaleString("es-EC", { maximumFractionDigits: 1 })} %`);
const hora = (ms) => new Date(ms).toLocaleTimeString("es-EC", { timeZone: "America/Guayaquil", hour: "2-digit", minute: "2-digit", hour12: false });
const punto = (banda) => el("span", { class: `cump-punto ${banda}`, role: "img", "aria-label": { verde: "verde", ambar: "amarillo", rojo: "rojo" }[banda] });
const fechaHora = (iso) => `${st.fmtDia(st.diaISO(iso))} ${hora(new Date(iso).getTime())}`;

export async function render(vista) {
  const cuerpo = el("div", {}, el("div", { class: "cargando" }, "Calculando cumplimiento…"));
  const estadoSync = el("p", { class: "nota" });
  vista.append(
    el("div", { class: "cab" }, [
      el("div", {}, [
        el("h1", { class: "titulo" }, "Cumplimiento de proveedores"),
        el("p", { class: "sub" }, `KR CM-04 · cumple si llega a tiempo (hasta ${C.toleranciaMin / 60} h después de la hora programada) y completa (${Math.round(C.cantidadMin * 100)} % o más de lo programado) · meta ${pct(C.meta)}`),
        el("p", { class: "nota cump-leyenda" }, [
          "Hora: ", punto("verde"), ` hasta ${C.verdeMin} min · `, punto("ambar"), ` ${C.verdeMin} min a ${C.toleranciaMin / 60} h (cumple con holgura) · `, punto("rojo"), ` más de ${C.toleranciaMin / 60} h (no cumple)`,
          el("br"),
          "Cantidad: ", punto("verde"), ` ${Math.round(C.cantidadMin * 100)}–${Math.round(C.cantidadVerdeMax * 100)} % · `, punto("ambar"), ` más de ${Math.round(C.cantidadVerdeMax * 100)} % (de más, no penaliza) · `, punto("rojo"), ` menos de ${Math.round(C.cantidadMin * 100)} % (no cumple)`,
        ]),
      ]),
      el("div", { class: "cab-botones" }, [
        el("a", { class: "btn btn-sec", href: "#/compras" }, "← Órdenes de recepción"),
        el("button", { class: "btn btn-sec", onclick: () => cargar() }, "↻ Actualizar"),
      ]),
    ]),
    cuerpo,
    estadoSync
  );

  let evals = [];
  let semanas = [];
  let sync = null;
  let sel = null; // lunes de la semana elegida

  async function cargar() {
    cuerpo.replaceChildren(el("div", { class: "cargando" }, "Calculando cumplimiento…"));
    try {
      evals = await st.cumplimientoProveedores();
    } catch (e) {
      return vacio(cuerpo, st.explicarError(e));
    }
    semanas = st.semanasCumplimiento(evals);
    const cerradas = semanas.filter((s) => s.cerrada && s.n);
    sel = sel && semanas.some((s) => s.lunes === sel) ? sel : (cerradas.at(-1) || semanas.at(-1))?.lunes;
    sync = await import("./db.js").then(({ kv }) => kv.get("cumplimiento:sync", null));
    pintar();
    mostrarSync();
    subir();
  }

  // Envío a Seguimiento: automático una vez por semana (desde el lunes, ver
  // st.sincronizarSeguimientoSiToca); «Enviar ahora» lo fuerza.
  const fmtCuando = (iso) => new Date(iso).toLocaleString("es-EC", { timeZone: "America/Guayaquil", dateStyle: "short", timeStyle: "short" });
  function mostrarSync() {
    if (CONFIG.useMock) return estadoSync.replaceChildren("Modo demo: no se envía a Seguimiento.");
    let txt = "Seguimiento de OKR: todavía no se ha enviado desde este equipo.";
    if (sync?.error) txt = sync.error === "sin permiso" ? "Tu cuenta no puede escribir en Seguimiento de OKR: los valores se ven aquí, pero los sube una cuenta con permiso." : `No se pudo enviar a Seguimiento de OKR: ${sync.error}`;
    else if (sync?.cuando) txt = `Seguimiento de OKR: último envío ${fmtCuando(sync.cuando)}${sync.creadas + sync.actualizadas ? ` (${sync.creadas} semanas nuevas, ${sync.actualizadas} actualizadas)` : " (sin cambios)"}. Se envía solo una vez por semana, desde el lunes.`;
    estadoSync.replaceChildren(txt, " ", el("button", { class: "btn btn-sec btn-mini", onclick: () => subir(true) }, "Enviar ahora"));
  }
  async function subir(forzar = false) {
    if (CONFIG.useMock) return mostrarSync();
    if (forzar) estadoSync.replaceChildren("Enviando las semanas cerradas a Seguimiento de OKR…");
    try {
      sync = forzar ? await st.sincronizarSeguimiento(semanas) : (await st.sincronizarSeguimientoSiToca()) || sync;
    } catch (e) {
      sync = { ...(sync || {}), error: e.status === 403 ? "sin permiso" : e.message };
    }
    mostrarSync();
    pintar();
  }

  function pintar() {
    clear(cuerpo);
    if (!semanas.length) return vacio(cuerpo, "Todavía no hay órdenes desde el inicio de la medición.");
    const cerradas = semanas.filter((s) => s.cerrada && s.n);
    const ultima = cerradas.at(-1);
    const actual = semanas.find((s) => !s.cerrada);
    const tot = cerradas.reduce((a, s) => ({ n: a.n + s.n, ok: a.ok + s.ok }), { n: 0, ok: 0 });
    const clase = (x) => (x === null ? "" : x >= C.meta ? "" : x >= C.lineaBase ? "ambar" : "rojo");
    cuerpo.append(
      el("div", { class: "hist-kpis" }, [
        kpi(ultima ? pct(ultima.pct) : "—", ultima ? `Última semana cerrada (${ultima.etiqueta})` : "Sin semanas cerradas", clase(ultima?.pct ?? null)),
        kpi(actual ? pct(actual.pct) : "—", actual ? `Semana en curso (${actual.etiqueta}, ${actual.n} evaluadas, ${actual.pendientes} pendientes)` : "Semana en curso"),
        kpi(tot.n ? pct(tot.ok / tot.n) : "—", `Acumulado desde ${st.fmtDia(C.desde)} (${tot.ok} de ${tot.n})`, clase(tot.n ? tot.ok / tot.n : null)),
        kpi(pct(C.meta), `Meta · línea base ${pct(C.lineaBase)}`),
      ]),
      grafica(),
      tablaSemanas(),
      detalleSemana()
    );
  }

  const kpi = (valor, texto, clase = "") => el("div", { class: `hist-kpi ${clase}` }, [el("b", {}, valor), el("span", {}, texto)]);

  // Barras por semana (una sola serie, % de órdenes) con la meta como línea.
  function grafica() {
    const W = 760, H = 220, PL = 40, PR = 12, PT = 14, PB = 34;
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("class", "cump-grafica");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Cumplimiento semanal de proveedores");
    const mk = (tag, attrs, txt) => {
      const n = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      if (txt !== undefined) n.textContent = txt;
      svg.appendChild(n);
      return n;
    };
    const y = (v) => PT + (1 - v) * (H - PT - PB);
    for (const v of [0, 0.25, 0.5, 0.75, 1]) {
      mk("line", { x1: PL, x2: W - PR, y1: y(v), y2: y(v), class: "cump-grid" });
      mk("text", { x: PL - 6, y: y(v) + 4, class: "cump-eje", "text-anchor": "end" }, `${v * 100}`);
    }
    const n = semanas.length;
    const paso = (W - PL - PR) / n;
    const ancho = Math.min(46, paso * 0.6);
    semanas.forEach((s, i) => {
      const cx = PL + paso * (i + 0.5);
      const v = s.pct ?? 0;
      const top = y(v);
      const alto = Math.max(0, y(0) - top);
      const r = Math.min(4, alto / 2);
      if (s.pct !== null) {
        mk("path", {
          d: `M${cx - ancho / 2},${y(0)} V${top + r} Q${cx - ancho / 2},${top} ${cx - ancho / 2 + r},${top} H${cx + ancho / 2 - r} Q${cx + ancho / 2},${top} ${cx + ancho / 2},${top + r} V${y(0)} Z`,
          class: `cump-barra ${s.cerrada ? "" : "parcial"} ${s.lunes === sel ? "sel" : ""}`,
        });
        mk("text", { x: cx, y: top - 4, class: "cump-valor", "text-anchor": "middle" }, `${Math.round(v * 100)}`);
      }
      mk("text", { x: cx, y: H - PB + 16, class: "cump-eje", "text-anchor": "middle" }, `S${s.num}`);
      mk("text", { x: cx, y: H - PB + 29, class: "cump-eje chico", "text-anchor": "middle" }, s.cerrada ? st.fmtDia(s.lunes).slice(0, 5) : "en curso");
      const hit = mk("rect", { x: cx - paso / 2, y: PT, width: paso, height: H - PT - PB, class: "cump-hit" });
      const t = document.createElementNS(ns, "title");
      t.textContent = `${s.etiqueta}: ${s.ok} de ${s.n} (${pct(s.pct)}) · kg ${pct(s.pctKg)}${s.pendientes ? ` · ${s.pendientes} pendientes` : ""}`;
      hit.appendChild(t);
      hit.addEventListener("click", () => ((sel = s.lunes), pintar()));
    });
    mk("line", { x1: PL, x2: W - PR, y1: y(C.meta), y2: y(C.meta), class: "cump-meta" });
    mk("text", { x: W - PR, y: y(C.meta) - 5, class: "cump-eje meta", "text-anchor": "end" }, `Meta ${Math.round(C.meta * 100)} %`);
    return el("div", { class: "cump-tarjeta" }, [el("h3", { class: "grupo" }, "% de órdenes a tiempo y completas por semana"), svg]);
  }

  function tablaSemanas() {
    const filaSync = (s) => {
      const f = sync?.filas?.[s.lunes];
      if (!s.cerrada) return "En curso";
      if (!f) return "—";
      if (f.estado === "manual") return el("span", { class: "estado estado-ambar", title: `Fila ${f.id} cargada a mano (${f.periodo}: ${f.valor}); la app no la reemplaza` }, "Fila manual");
      return el("span", { class: "estado estado-verde" }, "✓ Enviado");
    };
    const thead = el("tr", {}, ["Semana", "Órdenes", "Cumplen", "Con holgura", "%", "% kg", "Tarde", "Incompletas", "No llegó", "Rechazadas", "Pendientes", "Seguimiento"].map((t) => el("th", {}, t)));
    const filas = [...semanas].reverse().map((s) =>
      el("tr", { class: `fila-click ${s.lunes === sel ? "fila-sel" : ""}`, onclick: () => ((sel = s.lunes), pintar()) }, [
        el("td", {}, [el("b", {}, s.etiqueta), el("small", { class: "nota-celda" }, ` ${st.fmtDia(s.lunes).slice(0, 5)}–${st.fmtDia(s.domingo).slice(0, 5)}`)]),
        el("td", {}, String(s.n)),
        el("td", {}, String(s.ok)),
        el("td", {}, String(s.holgura)),
        el("td", {}, el("b", {}, pct(s.pct))),
        el("td", {}, pct(s.pctKg)),
        el("td", {}, String(s.tarde)),
        el("td", {}, String(s.incompleta)),
        el("td", {}, String(s.noLlego)),
        el("td", {}, String(s.rechazada)),
        el("td", {}, s.pendientes ? `${s.pendientes}${s.sinCerrar ? ` (${s.sinCerrar} sin cerrar)` : ""}` : "0"),
        el("td", {}, filaSync(s)),
      ])
    );
    return el("div", { class: "cump-tarjeta" }, [
      el("h3", { class: "grupo" }, "Por semana (lunes a domingo, fecha programada)"),
      el("div", { class: "tabla-scroll-x" }, el("table", { class: "doc-tabla" }, [el("thead", {}, thead), el("tbody", {}, filas)])),
      el("p", { class: "nota" }, `Con holgura = cumplen, pero llegaron entre ${C.verdeMin} min y ${C.toleranciaMin / 60} h tarde. Tarde e incompleta pueden darse en la misma orden. Pendientes = por llegar o con recepción sin cerrar en Bodega: no cuentan hasta cerrarse.`),
    ]);
  }

  function detalleSemana() {
    const s = semanas.find((x) => x.lunes === sel);
    if (!s) return el("div");
    const es = evals.filter((e) => e.semana === sel);
    // Ranking de proveedores de la semana (peor primero).
    // Mismo proveedor escrito con o sin tilde ("Pedro Diaz" / "Pedro Díaz").
    const clave = (n) => st.norm(n).normalize("NFD").replace(/\p{M}/gu, "");
    const por = new Map();
    for (const e of es.filter((x) => x.estado === "cumple" || x.estado === "falla")) {
      const p = por.get(clave(e.proveedor)) || { nombre: e.proveedor, n: 0, ok: 0, prog: 0, neto: 0 };
      p.n++;
      p.prog += e.prog;
      p.neto += e.neto;
      if (e.estado === "cumple") p.ok++;
      por.set(clave(e.proveedor), p);
    }
    const ranking = [...por.values()].sort((a, b) => a.ok / a.n - b.ok / b.n || b.n - a.n);
    const orden = { falla: 0, pendiente: 1, cumple: 2, excluida: 3 };
    const lista = [...es].sort((a, b) => orden[a.estado] - orden[b.estado] || String(a.orden.FechaProgramada).localeCompare(String(b.orden.FechaProgramada)));
    const chip = (e) =>
      el("span", { class: `estado ${e.estado === "cumple" ? "estado-verde" : e.estado === "falla" ? "estado-rojo" : e.estado === "pendiente" ? "estado-ambar" : "estado-gris"}` },
        { cumple: "✓ Cumple", falla: "✗ No cumple", pendiente: "⏳ Pendiente", excluida: "No cuenta" }[e.estado]);
    return el("div", { class: "cump-tarjeta" }, [
      el("h3", { class: "grupo" }, `${s.etiqueta} · proveedores`),
      el("div", { class: "tabla-scroll-x" }, el("table", { class: "doc-tabla" }, [
        el("thead", {}, el("tr", {}, ["Proveedor", "Órdenes", "Cumplen", "%", "Kg programados", "Kg recibidos"].map((t) => el("th", {}, t)))),
        el("tbody", {}, ranking.map((p) => el("tr", {}, [
          el("td", {}, p.nombre),
          el("td", {}, String(p.n)),
          el("td", {}, String(p.ok)),
          el("td", {}, el("b", {}, pct(p.ok / p.n))),
          el("td", {}, st.fmtKg(p.prog)),
          el("td", {}, st.fmtKg(p.neto)),
        ]))),
      ])),
      el("h3", { class: "grupo" }, `${s.etiqueta} · órdenes (${es.length})`),
      el("div", { class: "tabla-scroll-x" }, el("table", { class: "doc-tabla" }, [
        el("thead", {}, el("tr", {}, ["Programada", "N.º", "Proveedor", "Fruta", "Programado", "Recibido", "Llegada", "Resultado", "Motivo"].map((t) => el("th", {}, t)))),
        el("tbody", {}, lista.map((e) => el("tr", {}, [
          el("td", {}, fechaHora(e.orden.FechaProgramada)),
          el("td", {}, `#${e.idn}`),
          el("td", {}, e.proveedor),
          el("td", {}, (e.orden.Fruta || "").replace(/-MP\d+$/, "")),
          el("td", {}, `${st.fmtKg(e.prog)} kg`),
          el("td", {}, e.neto ? [e.bandaQ ? punto(e.bandaQ) : null, ` ${st.fmtKg(e.neto)} kg (${e.pct !== null ? Math.round(e.pct * 100) : "—"} %)`] : "—"),
          el("td", {}, e.llegada ? [e.bandaT ? punto(e.bandaT) : null, ` ${hora(e.llegada)} (${e.minTarde > 0 ? "+" : ""}${e.minTarde} min)`] : "—"),
          el("td", {}, chip(e)),
          el("td", {}, e.motivos.join(" · ")),
        ]))),
      ])),
    ]);
  }

  cargar();
}
