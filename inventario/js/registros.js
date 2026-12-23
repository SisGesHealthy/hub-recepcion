// Lo contado en el inventario por todos los equipos: buscar, corregir y anular.
import { el, poner, pedirTexto, aviso } from "./ui.js";
import { conteos } from "./db.js";
import { S } from "./estado.js";
import { editarConteo } from "./sync.js";
import { num, norm, fechaLeible } from "./calculo.js";

const filtro = { q: "", solo: "equipo" };
const OPCIONES = [
  ["equipo", "Este dispositivo", (c) => c.disp === S.disp],
  ["todos", "Todos", () => true],
  ["observado", "Por recontar", (c) => c.estado === "OBSERVADO"],
  ["pend", "Sin subir", (c) => c.pend],
];

export async function pantallaRegistros(vista) {
  const lista = el("div", { class: "registros" }), chips = el("div", { class: "chips" });
  const q = el("input", { class: "buscar", type: "search", placeholder: "Código, nombre o lote", value: filtro.q, "aria-label": "Buscar en los registros", oninput: () => ((filtro.q = q.value), dibujar()) });

  const dibujar = async () => {
    const todos = (await conteos.deSesion(S.sesion)).sort((a, b) => b.hora.localeCompare(a.hora));
    poner(chips, OPCIONES.map(([k, t, es]) => el("button", { class: "chip" + (filtro.solo === k ? " on" : ""), onclick: () => ((filtro.solo = k), dibujar()) }, `${t} (${todos.filter(es).length})`)));
    const es = OPCIONES.find(([k]) => k === filtro.solo)[2];
    const t = norm(filtro.q).split(/\s+/).filter(Boolean);
    const r = todos.filter(es).filter((c) => t.every((x) => norm(`${c.codigo} ${c.nombre} ${c.lote}`).includes(x)));
    poner(lista, r.length ? r.slice(0, 200).map(tarjeta) : el("p", { class: "nota" }, "No hay registros con este filtro."), r.length > 200 ? el("p", { class: "nota" }, `Se muestran 200 de ${r.length}. Usa el buscador.`) : null);
  };
  const anular = async (c) => {
    const m = await pedirTexto("Anular conteo", "¿Por qué se anula? Deja de sumar, pero queda el registro.", "Anular");
    if (!m) return;
    await editarConteo(c.id, { estado: "ANULADO", obsVer: `${m} (${S.equipo.digita})` });
    aviso("Conteo anulado");
  };
  const tarjeta = (c) => {
    const an = c.estado === "ANULADO";
    const situacion = c.falla ? "⚠ " + c.falla : c.pend ? "⏳ sin subir" : c.estado === "VERIFICADO" ? "✔ verificado" : "✓ subido";
    const cuando = new Date(c.hora).toLocaleString("es-EC", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    const detalle = [c.reproceso ? "♻️ Reproceso" : "", c.lote ? `Lote ${c.lote}` : "Sin lote", c.cad ? `caduca ${fechaLeible(c.cad)}` : "", c.ubicacion, c.parada ? `parada ${c.parada}` : "", c.calculo];
    return el("article", { class: "reg" + (an ? " anulado" : c.estado === "OBSERVADO" ? " observado" : "") }, [
      el("div", { class: "linea" }, [el("b", {}, c.codigo), el("strong", {}, `${num(c.total)} ${c.um}`)]),
      el("div", { class: "reg-nom" }, c.nombre),
      el("div", { class: "reg-det" }, detalle.filter(Boolean).join(" · ")),
      c.obs ? el("div", { class: "reg-det" }, `“${c.obs}”`) : null,
      c.obsVer ? el("p", { class: "alerta suave" }, `${an ? "Anulado" : "Verificación"}: ${c.obsVer}`) : null,
      el("div", { class: "linea pie" }, [
        el("small", {}, `${cuando} · ${c.responsable} · ${situacion}`),
        an ? null : el("span", { class: "acciones" }, [el("a", { class: "btn sec chico", href: "#/editar/" + c.id }, "Corregir"), el("button", { class: "btn sec chico", onclick: () => anular(c) }, "Anular")]),
      ]),
    ]);
  };
  poner(vista, el("section", { class: "tarjeta" }, [q, chips]), lista);
  await dibujar();
  return dibujar;
}
