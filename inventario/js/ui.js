export function el(tag, props = {}, hijos = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k !== "value") n.setAttribute(k, v === true ? "" : v);
  }
  n.append(...[hijos].flat(3).filter((h) => h !== null && h !== undefined && h !== false && h !== ""));
  if (props?.value !== undefined && props.value !== null) tag === "option" ? n.setAttribute("value", props.value) : (n.value = props.value);
  return n;
}
export const poner = (n, ...hijos) => (n.replaceChildren(...hijos.flat(3).filter(Boolean)), n);
export function aviso(msg, tipo = "ok") {
  document.querySelector(".toast")?.remove();
  const t = el("div", { class: "toast " + tipo, role: "status" }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), tipo === "mal" ? 5000 : 2600);
}
export function hoja(titulo, cuerpo, alCerrar) {
  const d = el("dialog", { class: "hoja" }, [el("header", {}, [el("h2", {}, titulo), el("button", { class: "x", "aria-label": "Cerrar", onclick: () => d.close() }, "✕")]), el("div", { class: "hoja-cuerpo" }, cuerpo)]);
  d.addEventListener("close", () => (d.remove(), alCerrar?.()));
  d.addEventListener("click", (e) => e.target === d && d.close());
  document.body.append(d);
  d.showModal();
  return d;
}
export const confirmar = (titulo, texto, si = "Sí", no = "Cancelar", peligro = false) =>
  new Promise((ok) => {
    let r = false;
    const d = hoja(titulo, [el("p", { class: "texto" }, texto), el("div", { class: "botones" }, [el("button", { class: "btn sec", onclick: () => d.close() }, no), el("button", { class: "btn " + (peligro ? "rojo" : "verde"), onclick: () => ((r = true), d.close()) }, si)])], () => ok(r));
  });
export const pedirTexto = (titulo, etiqueta, si = "Guardar") =>
  new Promise((ok) => {
    let r = null;
    const t = el("textarea", { rows: 3, "aria-label": etiqueta });
    const d = hoja(titulo, [el("label", { class: "campo" }, [el("span", {}, etiqueta), t]), el("div", { class: "botones" }, [el("button", { class: "btn sec", onclick: () => d.close() }, "Cancelar"), el("button", { class: "btn verde", onclick: () => t.value.trim() && ((r = t.value.trim()), d.close()) }, si)])], () => ok(r));
    t.focus();
  });
