// Arranque, barra, navegación y estado de subida.
import { CONFIG } from "./config.js";
import { el, poner, aviso } from "./ui.js";
import { kv } from "./db.js";
import { S } from "./estado.js";
import * as datos from "./datos.js";
import * as sync from "./sync.js";
import { cargarAjustes, bajarAjustes } from "./ajustes.js";

const vista = document.getElementById("vista"), barra = document.getElementById("barra"), nav = document.getElementById("nav");
const entrar = async (elegir = true) => {
  try {
    await (await import("./auth.js")).entrar(elegir);
  } catch (e) {
    aviso("No se pudo abrir Microsoft: " + e.message, "mal");
  }
};
const franja = el("div", { class: "franja", role: "alert", hidden: true });
barra.after(franja);
let refrescar = null;
let versionNueva = false; // llegó otra versión: se aplica al cambiar de pantalla

// Salida al inicio del Hub Recepción, como en los otros módulos.
const salir = (clase, hijos) =>
  el("a", { class: clase, href: "../", title: "Volver al inicio del Hub", onclick: async (e) => {
    if (navigator.onLine) return;
    e.preventDefault(); // sin señal solo se sale si el Hub está guardado en el equipo
    if ((await caches.keys()).some((k) => k.startsWith("hub-recepcion-"))) location.href = "../";
    else aviso("Sin internet no se puede abrir el inicio. Puedes seguir contando.", "mal");
  } }, hijos);

async function main() {
  navigator.storage?.persist?.().catch(() => {});
  if (!CONFIG.demo && "serviceWorker" in navigator) {
    if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener("controllerchange", () => (versionNueva = true));
    navigator.serviceWorker
      .register("sw.js", { updateViaCache: "none" })
      .then((r) => setInterval(() => r.update().catch(() => {}), 10 * 60000))
      .catch((e) => console.warn("Sin modo sin conexión:", e));
  }
  S.disp = await kv.get("disp");
  if (!S.disp) await kv.set("disp", (S.disp = "EQ-" + crypto.randomUUID().slice(0, 4).toUpperCase()));
  S.sesion = await kv.get("sesion", "");
  S.equipo = await kv.get("equipo", S.equipo);
  S.ubicacion = await kv.get("ubicacion", "");
  S.usuario = await kv.get("usuario");
  await cargarAjustes();
  await datos.cargarLocal();

  // Con datos y cuenta ya guardados abre de inmediato (con o sin señal);
  // Microsoft se revisa por detrás.
  const listo = datos.D && (S.usuario || CONFIG.demo);
  if (listo) empezar();
  let cuenta = CONFIG.demo ? { nombre: "Demo", correo: "demo" } : null;
  if (!CONFIG.demo)
    try {
      cuenta = await (await import("./auth.js")).iniciar();
    } catch (e) {
      console.warn("Microsoft:", e);
    }
  if (cuenta) {
    const otra = S.usuario?.correo !== cuenta.correo;
    S.usuario = cuenta;
    await kv.set("usuario", cuenta);
    if (listo && otra) rutear();
  } else if (!listo) return pantallaEntrar();
  if (!listo) {
    poner(vista, el("p", { class: "cargando" }, "Descargando productos y lotes de Odoo…"));
    try {
      await datos.actualizar();
      await bajarAjustes().catch((e) => console.warn("Ajustes:", e));
    } catch (e) {
      console.error(e);
      return pantallaSinDatos(e);
    }
    empezar();
  }
  const refrescarDatos = () => {
    if (!navigator.onLine) return;
    datos.actualizar().catch((e) => console.warn("Datos de Odoo:", e));
    bajarAjustes().catch((e) => console.warn("Ajustes:", e));
  };
  if (listo) refrescarDatos();
  setInterval(refrescarDatos, 10 * 60000);
  addEventListener("online", refrescarDatos);
}

function pantallaEntrar() {
  poner(vista, el("section", { class: "tarjeta centro" }, [
    el("img", { src: "../icons/logo.png", alt: "Healthy Food", height: 70 }),
    el("h1", {}, "Toma de inventario"),
    el("p", {}, "Entra con la cuenta de bodega. Después puedes contar sin internet."),
    el("button", { class: "btn verde ancho grande", onclick: () => entrar() }, "Entrar con Microsoft"),
    salir("enlace volver", "← Volver al inicio"),
  ]));
}
function pantallaSinDatos(e) {
  poner(vista, el("section", { class: "tarjeta centro" }, [
    el("h2", {}, "No se pudieron descargar los datos"),
    el("p", {}, e.message),
    el("p", { class: "nota" }, "La primera vez se necesita internet. Después la app funciona sin señal."),
    el("button", { class: "btn verde ancho", onclick: () => location.reload() }, "Reintentar"),
    el("button", { class: "btn sec ancho", onclick: () => entrar() }, "Entrar con otra cuenta"),
    salir("enlace volver", "← Volver al inicio"),
  ]));
}

let empezado = false;
function empezar() {
  if (empezado) return;
  empezado = true;
  addEventListener("hashchange", rutear);
  sync.alCambiar((_, hayDatos) => {
    barraSync();
    if (hayDatos) refrescar?.();
  });
  rutear();
  sync.arrancar();
}

const RUTAS = { "": ["Contar", "🧮"], registros: ["Registros", "📋"], resumen: ["Consolidado", "📊"], equipo: ["Equipo", "👥"] };
async function rutear() {
  if (versionNueva) return location.reload(); // lo escrito está en el borrador
  const [ruta = "", id] = location.hash.replace(/^#\/?/, "").split("/");
  const faltaEquipo = !S.sesion || !S.equipo.personas.length;
  if (faltaEquipo && !["equipo", "config"].includes(ruta)) return location.replace("#/equipo");
  refrescar = null;
  window.scrollTo(0, 0);
  const otros = S.equipo.personas.length - 1;
  const quien = otros >= 0 ? `${S.equipo.digita}${otros ? ` y ${otros} más` : ""}` : "Elige el equipo";
  poner(
    barra,
    salir("salir", [el("img", { src: "../icons/logo.png", alt: "" }), "← Inicio"]),
    el("a", { class: "marca", href: "#/equipo", title: "Cambiar equipo o inventario" }, [el("span", {}, [el("b", {}, S.sesion || "Toma de inventario"), el("small", {}, "👥 " + quien)])]),
    el("button", { id: "sync", class: "sync", onclick: tocarSync })
  );
  barra.hidden = false;
  nav.hidden = faltaEquipo;
  const activa = { editar: "registros", config: "equipo" }[ruta] || ruta;
  poner(nav, Object.entries(RUTAS).map(([k, [t, i]]) => el("a", { href: "#/" + k, class: k === activa ? "on" : "", "aria-current": k === activa ? "page" : null }, [el("span", {}, i), t])));
  barraSync();
  try {
    if (ruta === "equipo") await (await import("./equipo.js")).pantallaEquipo(vista);
    else if (ruta === "config") await (await import("./lugares.js")).pantallaLugares(vista);
    else if (ruta === "registros") refrescar = await (await import("./registros.js")).pantallaRegistros(vista);
    else if (ruta === "resumen") refrescar = await (await import("./resumen.js")).pantallaResumen(vista);
    else await (await import("./contar.js")).pantallaContar(vista, ruta === "editar" ? id : null);
  } catch (e) {
    console.error(e);
    poner(vista, el("section", { class: "tarjeta" }, [el("h3", {}, "Algo falló en esta pantalla"), el("p", {}, e.message), el("p", { class: "nota" }, "Lo que ya guardaste sigue en el equipo."), el("button", { class: "btn verde", onclick: () => location.reload() }, "Volver a cargar")]));
  }
}

const sinSenal = (e) => /^Sin (internet|conexión)/.test(e.error);
function situacion() {
  const e = sync.estado, n = e.pend;
  if (CONFIG.demo) return ["pend", `Prueba · ${n}`];
  if (e.sesionVencida) return ["err", n ? `Entrar · ${n} sin subir` : "Entrar de nuevo"];
  if (e.fallas) return ["err", `⚠ ${n} sin subir`];
  if (n && e.error && !sinSenal(e)) return ["err", `⚠ ${n} sin subir`];
  if (n) return ["pend", e.subiendo ? `Subiendo ${n}…` : `${n} en el equipo`];
  if (e.error) return ["gris", sinSenal(e) ? "Sin internet" : "⚠ Revisar"];
  return ["ok", e.subiendo ? "Revisando…" : "✓ Todo subido"];
}
function barraSync() {
  const b = document.getElementById("sync");
  if (!b) return;
  const [c, t] = situacion();
  b.className = "sync " + c;
  b.textContent = t;
  // Conteos detenidos por la sesión: se dice claro y con el botón para resolverlo.
  const { sesionVencida, pend } = sync.estado;
  franja.hidden = !(sesionVencida && pend && navigator.onLine);
  if (!franja.hidden)
    poner(franja, el("p", {}, [el("b", {}, `${pend} ${pend === 1 ? "conteo no ha subido" : "conteos no han subido"}.`), " Están guardados en este equipo. La sesión de Microsoft venció (dura 24 horas)."]), el("button", { class: "btn verde", onclick: tocarSync }, "Entrar y subir"));
}
async function tocarSync() {
  const e = sync.estado;
  if (e.sesionVencida) return navigator.onLine ? entrar(false) : aviso("Sin internet. Los conteos están guardados; entra cuando haya señal.", "mal");
  if (e.fallas) location.hash = "#/registros";
  await sync.sincronizar();
  const al = new Date(datos.D.generado).toLocaleString("es-EC", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  aviso(e.error || `Todo al día. Datos de Odoo de ${al}`, e.error ? "mal" : "ok");
}

main().catch((e) => {
  console.error(e);
  poner(vista, el("section", { class: "tarjeta" }, [el("h3", {}, "No se pudo abrir la app"), el("p", {}, e.message)]));
});
