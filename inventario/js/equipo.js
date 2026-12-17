// Quiénes cuentan y en qué inventario. La cuenta de Microsoft es compartida
// (bodega2@), así que las personas se identifican aquí.
import { el, poner, aviso } from "./ui.js";
import { kv } from "./db.js";
import { D } from "./datos.js";
import { S } from "./estado.js";
import { sesiones, crearSesion, sincronizar } from "./sync.js";
import { norm, fechaLeible } from "./calculo.js";
import { esSupervisor } from "./lugares.js";

export async function pantallaEquipo(vista) {
  // Solo personal activo de Odoo; los de Bodega salen primero.
  const deBodega = (p) => /bodega/i.test(p.puesto);
  const gente = [...D.personas].sort((a, b) => deBodega(b) - deBodega(a) || a.nombre.localeCompare(b.nombre));
  const existe = (n) => gente.some((p) => p.nombre === n);
  let ses = S.sesion, pers = S.equipo.personas.filter(existe), digita = existe(S.equipo.digita) ? S.equipo.digita : pers[0] || "";
  const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  const cajaS = el("div"), cajaP = el("div"), res = el("div", { class: "resultados lista-larga" });
  const lista = await sesiones();
  // Las sesiones abiertas del año pasado no se ofrecen.
  const reciente = (s) => (Date.parse(hoy) - Date.parse(s.inicio)) / 864e5 <= 45;

  const crear = async (n) => {
    n = n.trim().replace(/\s+/g, " ");
    if (!n) return;
    const ya = lista.find((s) => norm(s.nombre) === norm(n));
    if (!ya) {
      await crearSesion(n, hoy, digita);
      lista.unshift({ nombre: n, inicio: hoy });
    }
    ses = ya?.nombre || n;
    pintarS();
  };
  const pintarS = () => {
    const op = lista.filter((s) => reciente(s) || s.nombre === ses);
    const sugerido = `Inventario ${fechaLeible(hoy)}`;
    const i = el("input", { value: op.some((s) => s.nombre === sugerido) ? "" : sugerido, maxlength: 100, "aria-label": "Nombre del inventario" });
    poner(
      cajaS,
      op.map((s) => el("button", { class: "opcion" + (s.nombre === ses ? " on" : ""), "aria-pressed": String(s.nombre === ses), onclick: () => ((ses = s.nombre), pintarS()) }, [el("b", {}, s.nombre), el("small", {}, `desde ${fechaLeible(s.inicio)}`)])),
      el("details", { class: "ya", open: !op.length }, [el("summary", {}, "Crear un inventario nuevo"), el("div", { class: "con-boton" }, [i, el("button", { class: "btn sec", onclick: () => crear(i.value) }, "Crear")]), el("p", { class: "nota" }, "Se crea una sola vez: los demás equipos lo eligen de la lista.")])
    );
  };

  const q = el("input", { type: "search", class: "buscar", placeholder: "Toca para ver la lista o escribe un nombre", autocomplete: "off", "aria-label": "Buscar persona", oninput: () => buscarP(), onfocus: () => buscarP(), onclick: () => buscarP(), onblur: () => setTimeout(() => document.activeElement !== q && poner(res), 250), onkeydown: (e) => e.key === "Enter" && res.querySelector("button")?.click() });
  const sumar = (n) => {
    if (!pers.includes(n)) pers.push(n);
    digita ||= n;
    q.value = "";
    pintarP();
    if (document.activeElement === q) buscarP();
    else poner(res);
  };
  const buscarP = () => {
    const t = norm(q.value).split(/\s+/).filter(Boolean);
    const r = gente.filter((p) => !pers.includes(p.nombre) && t.every((x) => norm(p.nombre).includes(x)));
    poner(
      res,
      r.map((p) => el("button", { class: "res", onpointerdown: (e) => e.preventDefault(), onclick: () => sumar(p.nombre) }, [el("b", {}, p.nombre), el("small", {}, p.puesto)])),
      r.length ? null : el("p", { class: "nota" }, "No hay nadie con ese nombre en Odoo. Si es una persona nueva, hay que crearla en Odoo como empleado; aparece aquí en la siguiente actualización (cada hora).")
    );
  };
  const quitar = (n) => {
    pers = pers.filter((x) => x !== n);
    if (digita === n) digita = pers[0] || "";
    pintarP();
  };
  const pintarP = () =>
    poner(
      cajaP,
      pers.length ? el("p", { class: "nota" }, "Marca quién escribe en este dispositivo:") : null,
      pers.map((n) => el("div", { class: "persona" }, [el("label", { class: "check" }, [el("input", { type: "radio", name: "digita", checked: n === digita, onchange: () => (digita = n) }), n]), el("button", { class: "x", "aria-label": `Quitar a ${n}`, onclick: () => quitar(n) }, "✕")]))
    );
  const empezar = async () => {
    if (!ses) return aviso("Elige o crea el inventario.", "mal");
    if (!pers.length) return aviso("Agrega al menos una persona.", "mal");
    S.sesion = ses;
    S.equipo = { personas: pers, digita: digita || pers[0] };
    await kv.set("sesion", ses);
    await kv.set("equipo", S.equipo);
    sincronizar();
    location.hash = "#/";
  };
  poner(
    vista,
    el("section", { class: "tarjeta" }, [el("h3", {}, "1. ¿Qué inventario?"), cajaS]),
    el("section", { class: "tarjeta" }, [el("h3", {}, "2. ¿Quiénes cuentan con este dispositivo?"), q, res, cajaP]),
    esSupervisor() ? el("a", { class: "btn sec ancho", href: "#/config" }, "⚙️ Configurar lugares de conteo") : null,
    el("a", { class: "enlace volver", href: "../" }, "← Volver al Hub Recepción"),
    el("div", { class: "guardar" }, el("button", { class: "btn verde ancho grande", onclick: empezar }, S.sesion ? "Guardar y contar" : "Empezar a contar"))
  );
  pintarS();
  pintarP();
}
