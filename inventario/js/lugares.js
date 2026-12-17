// Configuración (solo supervisores): lugares donde se cuenta.
import { CONFIG } from "./config.js";
import { el, poner, aviso } from "./ui.js";
import { S } from "./estado.js";
import { A, bajarAjustes, guardarAjustes } from "./ajustes.js";
import { norm } from "./calculo.js";

export const esSupervisor = () => CONFIG.demo || CONFIG.supervisores.includes(S.usuario?.correo);

export async function pantallaLugares(vista) {
  if (!esSupervisor()) return poner(vista, el("section", { class: "tarjeta" }, [el("h3", {}, "Configuración"), el("p", {}, "Solo la cuenta del supervisor puede cambiar los lugares de conteo.")]));
  poner(vista, el("p", { class: "cargando" }, "Abriendo…"));
  let sinRed = "";
  await bajarAjustes().catch((e) => (sinRed = e.message));
  let lista = [...A.ubicaciones], cambiado = false;
  const caja = el("div"), pie = el("button", { class: "btn verde ancho grande" }, "Guardar lugares");
  const i = el("input", { maxlength: 40, placeholder: "Ej.: Cámara 9", autocomplete: "off", "aria-label": "Lugar nuevo", onkeydown: (e) => e.key === "Enter" && agregar() });

  const cambiar = (nueva) => {
    lista = nueva;
    cambiado = true;
    dibujar();
  };
  const agregar = () => {
    const n = i.value.trim().replace(/\s+/g, " ");
    if (!n) return true;
    if (lista.some((x) => norm(x) === norm(n))) return aviso(`«${n}» ya está en la lista.`, "mal"), false;
    i.value = "";
    cambiar([...lista, n]);
    i.focus();
    return true;
  };
  const subir = (k) => {
    const n = [...lista];
    [n[k - 1], n[k]] = [n[k], n[k - 1]];
    cambiar(n);
  };
  const dibujar = () =>
    poner(
      caja,
      lista.length
        ? lista.map((x, k) =>
            el("div", { class: "persona" }, [
              el("b", {}, x),
              el("span", {}, [
                k ? el("button", { class: "x", "aria-label": `Subir ${x}`, onclick: () => subir(k) }, "↑") : null,
                el("button", { class: "x", "aria-label": `Quitar ${x}`, onclick: () => cambiar(lista.filter((y) => y !== x)) }, "✕"),
              ]),
            ])
          )
        : el("p", { class: "nota" }, "Todavía no hay lugares. Agrega al menos uno."),
      cambiado ? el("p", { class: "alerta suave" }, "Hay cambios sin guardar.") : null
    );
  pie.addEventListener("click", async () => {
    if (!agregar()) return; // lo escrito y no agregado también cuenta
    if (!lista.length) return aviso("Agrega al menos un lugar.", "mal");
    pie.disabled = true;
    try {
      await guardarAjustes(lista, S.usuario?.nombre || "");
      cambiado = false;
      dibujar();
      aviso("Lugares guardados");
    } catch (e) {
      aviso("NO se guardó: " + e.message, "mal");
    } finally {
      pie.disabled = false;
    }
  });
  poner(
    vista,
    el("section", { class: "tarjeta" }, [
      el("h3", {}, "Lugares de conteo"),
      el("p", { class: "nota" }, "Son los botones de «¿Dónde estás contando?». Los demás dispositivos los reciben al abrir la app o en unos 10 minutos, con internet. Quitar un lugar no borra lo que ya se contó ahí."),
      sinRed ? el("p", { class: "alerta suave" }, `No se pudo leer la lista más reciente (${sinRed}). Para guardar necesitas internet.`) : null,
      el("div", { class: "con-boton" }, [i, el("button", { class: "btn sec", onclick: agregar }, "Agregar")]),
      caja,
    ]),
    el("div", { class: "guardar" }, pie)
  );
  dibujar();
}
