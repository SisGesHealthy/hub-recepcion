// Pantalla de captura: producto → lote y fechas → calculadora → guardar.
import { A } from "./ajustes.js";
import { el, poner, aviso, confirmar } from "./ui.js";
import { kv, conteos } from "./db.js";
import { D } from "./datos.js";
import { S } from "./estado.js";
import { guardarConteos, editarConteo } from "./sync.js";
import { buscar, evaluar, totalFila, leerNumero, nombreUM, palabras, num, redondo, normLote, casiIgual, fechasSugeridas, fechaLeible, conBarras, leerFecha, sinRep, esCodigoRep, puedeSerReproceso } from "./calculo.js";

const filaVacia = () => ({ paquetes: "", contenido: "" });
const nuevo = () => ({ prodId: null, lote: "", sinLote: false, reproceso: false, elab: "", cad: "", noElab: false, noCad: false, origen: {}, filas: [filaVacia()], sueltas: [""], parada: "", obs: "" });
export const SIN_LOTE_VISIBLE = "SIN LOTE VISIBLE";
const hoyISO = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);

let B = null; // borrador en pantalla
let editando = null; // conteo que se está corrigiendo
const guardarBorrador = () => !editando && kv.set("borrador", B);
const aTexto = (n) => (n ? String(n).replace(".", ",") : "");

export async function pantallaContar(vista, idEditar) {
  editando = idEditar ? await conteos.get(idEditar) : null;
  if (editando) {
    const c = editando;
    const igual = c.umConteo === c.um;
    const sinLote = c.lote === SIN_LOTE_VISIBLE;
    B = {
      ...nuevo(), prodId: c.prodId, reproceso: !!c.reproceso, lote: sinLote ? "" : c.lote, sinLote, elab: c.elab, cad: c.cad, noElab: !c.elab, noCad: !c.cad,
      filas: [igual ? { paquetes: aTexto(c.paquetes), contenido: aTexto(c.contenido) } : filaVacia()], sueltas: [aTexto(igual ? c.sueltas : c.total)], parada: c.parada, obs: c.obs,
    };
  } else B = { ...nuevo(), ...(await kv.get("borrador", {})) };
  if (B.prodId && !D.productos.has(B.prodId)) B = nuevo();
  pintar(vista);
}

function pintar(vista) {
  const p = D.productos.get(B.prodId);
  const franja = editando ? el("div", { class: "franja" }, ["✏️ Corrigiendo un conteo ya guardado", el("a", { href: "#/registros", class: "enlace" }, "Salir sin cambiar")]) : null;
  poner(vista, franja, ubicacion(), p ? formulario(vista, p) : buscador(vista));
}

// ---------- dónde ----------
function ubicacion() {
  const caja = el("section", { class: "tarjeta" });
  const actual = () => (editando ? editando.ubicacion : S.ubicacion);
  // Si el supervisor quitó el lugar, hay que elegir otro.
  if (!editando && S.ubicacion && !A.ubicaciones.includes(S.ubicacion)) S.ubicacion = "";
  let abierta = !actual();
  const elegir = (u) => {
    if (editando) editando = { ...editando, ubicacion: u };
    else {
      S.ubicacion = u;
      kv.set("ubicacion", u);
    }
    abierta = false;
    dibujar();
  };
  const dibujar = () => {
    caja.classList.toggle("baja", !abierta);
    if (!abierta) return poner(caja, el("div", { class: "linea" }, [el("span", {}, ["📍 Contando en ", el("b", {}, actual())]), el("button", { class: "btn sec chico", onclick: () => ((abierta = true), dibujar()) }, "Cambiar lugar")]));
    poner(
      caja,
      el("h3", {}, "¿Dónde estás contando?"),
      el("div", { class: "chips" }, [
        ...A.ubicaciones.map((u) => el("button", { class: "chip" + (u === actual() ? " on" : ""), "aria-pressed": String(u === actual()), onclick: () => elegir(u) }, u)),
      ])
    );
  };
  dibujar();
  return caja;
}

// ---------- buscador por código o nombre ----------
function buscador(vista) {
  const lista = el("div", { class: "resultados", "aria-label": "Productos" });
  const elegir = (p) => {
    B = { ...nuevo(), prodId: p.id };
    guardarBorrador();
    pintar(vista);
    window.scrollTo(0, 0);
    vista.querySelector("#lote, .celda")?.focus();
  };
  const boton = (p) =>
    el("button", { class: "res", onclick: () => elegir(p) }, [el("b", {}, p.codigo || "sin código"), el("span", {}, p.nombre), el("small", {}, nombreUM(p.um) + (p.lote ? " · con lote" : ""))]);
  const dibujar = async () => {
    if (i.value.trim()) {
      const r = buscar(D.indice, i.value);
      return poner(lista, r.length ? r.map(boton) : el("p", { class: "nota" }, "Ningún producto de Odoo coincide. Prueba con otra palabra o solo el número del código."));
    }
    const rec = (await conteos.deSesion(S.sesion)).filter((c) => c.disp === S.disp).sort((a, b) => b.hora.localeCompare(a.hora));
    if (i.value.trim()) return; // escribieron mientras se leía
    const ult = [...new Set(rec.map((c) => c.prodId))].slice(0, 5).map((id) => D.productos.get(id)).filter(Boolean);
    poner(lista, el("p", { class: "nota" }, ult.length ? "Últimos que contaste" : "Empieza a escribir: por ejemplo «ptec015», «015» o «pulpa mora»."), ult.map(boton));
  };
  const i = el("input", {
    class: "buscar", type: "search", placeholder: "Código o nombre del producto", autocomplete: "off", autocapitalize: "off", spellcheck: "false", "aria-label": "Buscar producto por código o nombre",
    oninput: dibujar,
    onkeydown: (e) => e.key === "Enter" && lista.querySelector("button")?.click(),
  });
  dibujar();
  setTimeout(() => i.isConnected && i.focus(), 50);
  return el("section", { class: "tarjeta" }, [el("h3", {}, "¿Qué producto?"), i, lista]);
}

// ---------- formulario ----------
function formulario(vista, p) {
  const unidad = nombreUM(p.um);
  const lotesProd = D.porProducto.get(p.id) || [];
  if (esCodigoRep(p.codigo)) B.reproceso = true; // en Odoo este producto ya es el reproceso
  const loteOdoo = () => {
    let ls = lotesProd.filter((l) => normLote(l.nombre) === normLote(B.lote));
    // La etiqueta puede decir L2442615 y Odoo tenerlo como REP-L2442615.
    if (B.reproceso && B.lote.trim() && !ls.some((l) => l.stock)) ls = [...lotesProd.filter((l) => sinRep(l.nombre) === sinRep(B.lote) && l.stock), ...ls, ...lotesProd.filter((l) => sinRep(l.nombre) === sinRep(B.lote))];
    return ls.find((l) => l.stock) || ls[0];
  };

  // --- cabecera del producto ---
  const ya = el("div");
  conteos.deSesion(S.sesion).then((todos) => {
    const cs = todos.filter((c) => c.prodId === p.id && c.estado !== "ANULADO" && c.id !== editando?.id);
    if (!cs.length) return;
    const m = new Map();
    for (const c of cs) m.set(c.lote, redondo((m.get(c.lote) || 0) + c.total));
    const suma = redondo(cs.reduce((a, c) => a + c.total, 0));
    poner(ya, el("details", { class: "ya" }, [el("summary", {}, `Ya contado en este inventario: ${num(suma)} ${unidad}`), el("ul", {}, [...m].map(([l, t]) => el("li", {}, `${l || "Total"}: ${num(t)} ${unidad}`)))]));
  });
  async function cambiarProducto() {
    const lleno = B.lote || B.filas.some((f) => f.paquetes || f.contenido) || B.sueltas.some(Boolean);
    if (lleno && !(await confirmar("Cambiar producto", "Se borra lo que escribiste de este producto (aún no está guardado).", "Cambiar", "Seguir aquí"))) return;
    B = nuevo();
    guardarBorrador();
    pintar(vista);
  }
  // Marca de reproceso (solo producto terminado): sin fecha de caducidad.
  const zonaRep = el("div", { class: "rep" });
  const prodRep = !esCodigoRep(p.codigo) && [...D.productos.values()].find((x) => x.codigo.toUpperCase() === "REP-" + p.codigo.toUpperCase());
  const pintarRep = () => {
    if (!puedeSerReproceso(p)) return poner(zonaRep);
    const fijo = esCodigoRep(p.codigo);
    const c = el("input", { type: "checkbox", checked: B.reproceso, disabled: fijo, onchange: () => {
      B.reproceso = c.checked;
      pintarRep();
      refrescarLote();
    } });
    const usarRep = () => {
      B.prodId = prodRep.id;
      guardarBorrador();
      pintar(vista);
    };
    poner(
      zonaRep,
      el("label", { class: "check marca-rep" + (B.reproceso ? " on" : "") }, [c, el("span", {}, [el("b", {}, "♻️ Es reproceso"), el("small", {}, fijo ? "En Odoo este producto ya es de reproceso" : "No pide fecha de caducidad")])]),
      B.reproceso && prodRep ? el("div", { class: "alerta suave linea" }, [el("span", {}, `En Odoo el reproceso se lleva como ${prodRep.codigo}.`), el("button", { class: "btn sec chico", onclick: usarRep }, `Usar ${prodRep.codigo}`)]) : null
    );
  };
  const cab = el("section", { class: "tarjeta" }, [
    el("div", { class: "prod-cab" }, [el("div", {}, [el("b", { class: "cod" }, p.codigo), el("h2", {}, p.nombre)]), editando ? null : el("button", { class: "btn sec chico", onclick: cambiarProducto }, "Cambiar")]),
    el("p", { class: "etiquetas" }, [el("span", { class: "et fuerte" }, `Unidad: ${unidad}`), el("span", { class: "et" }, p.lote ? "Necesita lote" : "Sin lote"), p.caduca && p.lote ? el("span", { class: "et" }, "Con caducidad") : null]),
    zonaRep,
    ya,
  ]);

  // --- lote y fechas ---
  const zonaFechas = el("div", { class: "fechas" }), estadoLote = el("div", { class: "estado-lote", "aria-live": "polite" }), sug = el("div", { class: "resultados" });
  const usarSugeridas = () => {
    const s = fechasSugeridas(p, loteOdoo() || { nombre: B.lote }, hoyISO());
    Object.assign(B, { elab: s.elab, cad: B.reproceso ? "" : s.cad, noElab: false, noCad: false, origen: s });
  };
  // Se escribe con el teclado de números (las barras se ponen solas) o se elige en el calendario.
  const fechaMal = { elab: "", cad: "" };
  const zonaAvisos = el("div", { class: "fechas" });
  const campoFecha = (k, titulo, no, origen, opcional) => {
    const pista = el("small", { class: "pista" }, origen && B[k] ? `Sugerida: ${origen}` : "");
    const aplicar = (r) => {
      fechaMal[k] = r.error || "";
      B[k] = r.iso || "";
      B.origen = {};
      pista.textContent = "";
      guardarBorrador();
      pintarAvisos();
    };
    const t = el("input", {
      type: "text", value: fechaLeible(B[k]), disabled: !opcional && B[no], inputmode: "numeric", autocomplete: "off", maxlength: 10, placeholder: "dd/mm/aaaa", "aria-label": titulo,
      oninput: (e) => {
        // Solo se ordena al escribir al final; si corrige en medio, no se le mueve el texto.
        if (!/^delete/.test(e.inputType || "") && t.selectionStart === t.value.length) t.value = conBarras(t.value);
        aplicar(leerFecha(t.value));
      },
      onblur: () => {
        const r = leerFecha(t.value, true);
        if ((r.iso || "") !== B[k] || (r.error || "") !== fechaMal[k]) aplicar(r);
        if (r.iso) t.value = fechaLeible(r.iso);
        t.classList.toggle("error", !!r.error);
      },
      onfocus: () => t.classList.remove("error"),
      onkeydown: (e) => e.key === "Enter" && t.blur(),
    });
    const cal = el("input", {
      type: "date", value: B[k], disabled: !opcional && B[no], tabindex: "-1", "aria-label": `Elegir ${titulo.toLowerCase()} en el calendario`,
      onclick: () => {
        try { cal.showPicker(); } catch {}
      },
      onchange: () => {
        t.value = fechaLeible(cal.value);
        t.classList.remove("error");
        aplicar(cal.value ? { iso: cal.value } : {});
      },
    });
    const casilla = el("input", { type: "checkbox", checked: B[no], onchange: (e) => {
      B[no] = e.target.checked;
      if (B[no]) (B[k] = ""), (fechaMal[k] = "");
      guardarBorrador();
      pintarFechas();
    } });
    return el("div", { class: "campo" }, [
      el("span", {}, titulo + (opcional ? " (opcional)" : "")),
      el("div", { class: "fecha" }, [t, el("span", { class: "cal" }, ["📅", cal])]),
      pista,
      opcional ? null : el("label", { class: "check" }, [casilla, "No se ve en la etiqueta"]),
    ]);
  };
  const pintarAvisos = () => {
    const l = loteOdoo(), calc = l?.cadAuto, conCad = !B.reproceso;
    // Mientras se escribe no se regaña por "incompleta"; al guardar sí.
    const malas = [fechaMal.elab, conCad && fechaMal.cad].filter((x) => x && !/incompleta/.test(x));
    poner(
      zonaAvisos,
      malas.map((x) => el("p", { class: "alerta" }, x)),
      conCad && B.cad && B.elab && B.cad <= B.elab ? el("p", { class: "alerta" }, "La caducidad debe ser posterior a la elaboración.") : null,
      conCad && B.cad && B.cad < hoyISO() ? el("p", { class: "alerta" }, "⚠ Producto VENCIDO según esta fecha.") : null,
      conCad && l?.cad && B.cad && l.cad !== B.cad ? el("p", { class: "nota" }, `En Odoo este lote caduca el ${fechaLeible(l.cad)}${calc ? " (la calculó al crear el lote, no es la de la etiqueta)" : ""}. Vale la fecha de la etiqueta.`) : null,
      conCad && l?.cad && !B.cad && !B.noCad ? el("p", { class: "nota" }, `Odoo tiene ${fechaLeible(l.cad)}${calc ? ", pero la calculó al crear el lote" : ""}. Escribe la de la etiqueta.`) : null
    );
  };
  const pintarFechas = () => {
    fechaMal.elab = fechaMal.cad = "";
    if (!p.lote || !p.caduca || B.sinLote) return poner(zonaFechas);
    const s = B.origen || {};
    poner(
      zonaFechas,
      el("div", { class: "dos" }, [campoFecha("elab", /^MP\d/.test(p.codigo) ? "Elaboración / recepción" : "Elaboración", "noElab", s.origenElab, B.reproceso), B.reproceso ? null : campoFecha("cad", "Caducidad", "noCad", s.origenCad)]),
      zonaAvisos
    );
    pintarAvisos();
  };
  const pintarLote = () => {
    const q = normLote(B.lote);
    if (B.sinLote) return poner(estadoLote, el("p", { class: "alerta suave" }, "Explica en la observación cómo reconocer este producto."));
    if (!q) return poner(estadoLote);
    if (loteOdoo()) return poner(estadoLote, el("p", { class: "bien" }, normLote(loteOdoo().nombre) === q ? "✓ Lote registrado en Odoo" : `✓ En Odoo está como ${loteOdoo().nombre}`));
    const otros = (D.porNombre.get(q) || []).map((x) => D.productos.get(x.prodId)).filter(Boolean).slice(0, 3);
    const parecidos = lotesProd.filter((x) => x.stock && casiIgual(normLote(x.nombre), q)).slice(0, 3);
    poner(
      estadoLote,
      el("p", { class: "alerta suave" }, "Lote nuevo: no está en Odoo para este producto. Revisa la etiqueta; si está bien, guárdalo así."),
      otros.length ? el("p", { class: "nota" }, `En Odoo ese lote es de: ${otros.map((o) => `${o.codigo} ${o.nombre}`).join(" · ")}`) : null,
      parecidos.length ? el("div", { class: "chips" }, ["¿Será?", ...parecidos.map((x) => el("button", { class: "chip", onclick: () => ponerLote(x.nombre) }, x.nombre))]) : null
    );
  };
  const refrescarLote = () => {
    if (/^REP/.test(normLote(B.lote)) && !B.reproceso && puedeSerReproceso(p)) {
      B.reproceso = true; // el propio lote lo dice
      pintarRep();
    }
    usarSugeridas();
    guardarBorrador();
    pintarLote();
    pintarFechas();
  };
  const ponerLote = (n) => {
    B.lote = iLote.value = n;
    poner(sug);
    refrescarLote();
  };
  const sugerir = () => {
    const q = normLote(B.lote);
    const ls = lotesProd.filter((l) => (q ? normLote(l.nombre).includes(q) : l.stock));
    if (ls.length === 1 && normLote(ls[0].nombre) === q) return poner(sug);
    poner(
      sug,
      ls.slice(0, 8).map((l) => el("button", { class: "res lote", onpointerdown: (e) => e.preventDefault(), onclick: () => (ponerLote(l.nombre), iLote.blur()) }, [el("b", {}, l.nombre), el("small", {}, l.cad && !l.cadAuto ? `caduca ${fechaLeible(l.cad)}` : "")])),
      ls.length > 8 ? el("p", { class: "nota" }, `${ls.length - 8} lotes más: escribe una parte para encontrarlo.`) : null,
      q && !loteOdoo() ? el("button", { class: "res lote nuevo", onpointerdown: (e) => e.preventDefault(), onclick: () => (ponerLote(q), iLote.blur()) }, [el("b", {}, `+ Usar «${q}»`), el("small", {}, "no está en Odoo")]) : null,
      q ? null : el("p", { class: "nota" }, "¿No está en la lista? Escríbelo tal como sale en la etiqueta.")
    );
  };
  const iLote = el("input", {
    id: "lote", value: B.lote, disabled: B.sinLote, autocomplete: "off", autocapitalize: "characters", spellcheck: "false", placeholder: "Elige uno de la lista o escribe otro", "aria-label": "Lote",
    oninput: () => {
      B.lote = iLote.value;
      sugerir();
      refrescarLote();
    },
    onfocus: sugerir,
    onblur: () => setTimeout(() => poner(sug), 250),
  });
  const casillaSinLote = el("input", { type: "checkbox", checked: B.sinLote, onchange: (e) => {
    B.sinLote = iLote.disabled = e.target.checked;
    if (B.sinLote) B.lote = iLote.value = "";
    refrescarLote();
  } });
  const secLote = p.lote ? el("section", { class: "tarjeta" }, [el("h3", {}, "Lote"), iLote, sug, estadoLote, el("label", { class: "check" }, [casillaSinLote, "No tiene lote visible"]), zonaFechas]) : null;

  // --- cantidad: preguntas sencillas, siempre en la unidad de Odoo ---
  const pal = palabras(p.um);
  const cant = (n) => `${num(n)} ${pal.medida}`;
  const soloMiles = unidad !== "kg"; // en kg, 24.750 sí es un decimal de balanza
  const leerFila = (f) => {
    const a = leerNumero(f.paquetes, { entero: true }), b = leerNumero(f.contenido, { sinMiles: soloMiles });
    const error = a.error || b.error;
    if (error) return { error };
    if (a.v == null && b.v == null) return {};
    if (a.v == null) return { falta: `Falta: cuántos ${pal.grupos} hay` };
    if (b.v == null) return { falta: "Falta: cuánto trae cada uno" };
    return { v: redondo(a.v * b.v), texto: `${num(a.v)} ${a.v === 1 ? pal.grupo : pal.grupos} de ${num(b.v)} ${pal.corto}` };
  };
  const leerSuelto = (t) => leerNumero(t, { sinMiles: soloMiles });
  const revision = () => {
    const todo = [...B.filas.map(leerFila), ...B.sueltas.map(leerSuelto)];
    const mal = todo.find((x) => x.error)?.error || todo.find((x) => x.falta)?.falta || "";
    return { mal, total: redondo(todo.reduce((a, x) => a + (x.v || 0), 0)) };
  };
  const zonaFilas = el("div", { class: "bloque-filas" }), zonaSueltas = el("div", { class: "bloque-filas" }), recibo = el("div", { class: "recibo", "aria-live": "polite" });
  const pintarRecibo = () => {
    const { mal, total } = revision();
    const lineas = B.filas.map(leerFila).filter((x) => x.v).map((x) => [x.texto, x.v]);
    const sueltos = B.sueltas.map((t) => leerSuelto(t).v).filter(Boolean);
    if (sueltos.length) lineas.push([sueltos.length > 1 ? `Suelto (${sueltos.map((x) => num(x)).join(" + ")})` : "Suelto", sueltos.reduce((a, b) => a + b, 0)]);
    poner(
      recibo,
      lineas.map(([t, v]) => el("div", { class: "linea" }, [el("span", {}, t), el("b", {}, num(v))])),
      el("div", { class: "linea total" }, [el("span", {}, "TOTAL"), el("strong", {}, cant(total))]),
      mal ? el("p", { class: "alerta suave" }, mal) : null
    );
  };
  // Campo numérico grande: la pregunta arriba y la unidad al lado.
  const campoNum = (pregunta, sufijo, valor, alCambiar, etiqueta) => {
    const i = el("input", {
      class: "celda", value: valor, inputmode: "decimal", autocomplete: "off", enterkeyhint: "next", "aria-label": etiqueta || pregunta,
      oninput: () => {
        alCambiar(i.value);
        guardarBorrador();
        pintarRecibo();
      },
      onkeydown: (e) => {
        if (e.key !== "Enter") return;
        const t = [...secCalc.querySelectorAll("input")];
        (t[t.indexOf(i) + 1] || { focus: () => i.blur() }).focus();
      },
    });
    return el("label", { class: "pregunta" }, [el("span", {}, pregunta), el("span", { class: "caja-num" }, [i, sufijo ? el("em", {}, sufijo) : null])]);
  };
  const botonQuitar = (texto, quitar) => el("button", { class: "x", "aria-label": texto, onclick: () => (quitar(), guardarBorrador(), pintarCantidad()) }, "✕");
  const pintarCantidad = () => {
    poner(
      zonaFilas,
      B.filas.map((f, n) => {
        const linea = el("output", { class: "linea-ok" });
        const ver = () => {
          const r = leerFila(f);
          linea.className = "linea-ok" + (r.error ? " mal" : r.falta ? " falta" : "");
          linea.textContent = r.error || r.falta || (r.v == null ? "" : `${r.texto} = ${cant(r.v)}`);
        };
        const de = B.filas.length > 1 ? `, grupo ${n + 1}` : "";
        const poner1 = (k) => (v) => ((f[k] = v), ver());
        ver();
        return el("div", { class: "grupo" }, [
          B.filas.length > 1 ? el("div", { class: "linea" }, [el("b", {}, `${pal.Grupos} · tamaño ${n + 1}`), botonQuitar(`Quitar tamaño ${n + 1}`, () => B.filas.splice(n, 1))]) : null,
          el("div", { class: "par" }, [
            campoNum(`¿Cuántos ${pal.grupos} hay?`, "", f.paquetes, poner1("paquetes"), `¿Cuántos ${pal.grupos} hay?${de}`),
            campoNum(`¿${pal.cuantos} trae cada uno?`, pal.corto, f.contenido, poner1("contenido"), `¿${pal.cuantos} trae cada uno?${de}`),
          ]),
          linea,
        ]);
      })
    );
    poner(
      zonaSueltas,
      B.sueltas.map((v, n) =>
        el("div", { class: "con-boton" }, [
          campoNum(n ? "" : `¿${pal.cuantos} ${pal.sueltos} hay?`, pal.corto, v, (x) => (B.sueltas[n] = x), `${pal.cuantos} ${pal.sueltos}, ${n + 1}`),
          n ? botonQuitar(`Quitar suelto ${n + 1}`, () => B.sueltas.splice(n, 1)) : null,
        ])
      )
    );
    pintarRecibo();
  };
  const agregarA = (lista, valor, zona) => () => {
    lista().push(valor());
    guardarBorrador();
    pintarCantidad();
    zona.lastChild.querySelector("input").focus();
  };
  const secCalc = el("section", { class: "tarjeta cantidad" }, [
    el("div", { class: "linea" }, [el("h2", {}, "¿Cuánto hay?"), el("span", { class: "et fuerte" }, `Se cuenta en ${pal.medida}`)]),
    el("div", { class: "bloque" }, [
      el("h3", {}, `📦 ${pal.Grupos} completos`),
      el("p", { class: "nota" }, pal.ayudaGrupo),
      zonaFilas,
      editando ? null : el("button", { class: "btn sec ancho", onclick: agregarA(() => B.filas, filaVacia, zonaFilas) }, `+ Hay ${pal.grupos} de otro tamaño`),
    ]),
    el("div", { class: "bloque" }, [
      el("h3", {}, "✋ Suelto"),
      el("p", { class: "nota" }, pal.ayudaSuelto),
      zonaSueltas,
      el("button", { class: "btn sec ancho", onclick: agregarA(() => B.sueltas, () => "", zonaSueltas) }, "+ Sumar otro suelto"),
    ]),
    recibo,
  ]);
  const iPar = el("input", { value: B.parada, inputmode: "numeric", autocomplete: "off", maxlength: 40, oninput: () => ((B.parada = iPar.value), guardarBorrador()) });
  const iObs = el("input", { value: B.obs, autocomplete: "off", maxlength: 250, oninput: () => ((B.obs = iObs.value), guardarBorrador()) });
  const secExtra = el("section", { class: "tarjeta dos" }, [el("label", { class: "campo" }, [el("span", {}, "N.º de parada (opcional)"), iPar]), el("label", { class: "campo" }, [el("span", {}, "Observación"), iObs])]);

  // --- guardar ---
  const validar = () => {
    if (!(editando ? editando.ubicacion : S.ubicacion)) return "Elige dónde estás contando.";
    if (p.lote && !B.sinLote && !B.lote.trim()) return "Escribe el lote o marca que no tiene lote visible.";
    if (p.lote && B.sinLote && !B.obs.trim()) return "Sin lote visible: escribe una observación para reconocerlo.";
    if (p.lote && p.caduca && !B.sinLote) {
      if (fechaMal.elab) return `Elaboración: ${fechaMal.elab}.`;
      if (!B.reproceso && fechaMal.cad) return `Caducidad: ${fechaMal.cad}.`;
      if (!B.reproceso && !B.elab && !B.noElab) return "Pon la fecha de elaboración o marca que no se ve.";
      if (!B.reproceso && !B.cad && !B.noCad) return "Pon la fecha de caducidad o marca que no se ve.";
      if (B.elab > hoyISO()) return "La fecha de elaboración no puede ser futura.";
      if (!B.reproceso && B.elab && B.cad && B.cad <= B.elab) return "La caducidad debe ser posterior a la elaboración.";
    }
    const { mal, total } = revision();
    if (mal) return mal;
    if (!total) return "Escribe la cantidad contada.";
    return "";
  };
  // Una fila por tamaño de paquete; lo suelto va con la última.
  const filasParaGuardar = () => {
    const fs = B.filas.filter((f) => leerFila(f).v).map((f) => ({ ...f, sueltas: "" }));
    const suelto = B.sueltas.map((t) => t.trim()).filter((t) => leerSuelto(t).v).join(" + ");
    if (suelto) fs.length ? (fs.at(-1).sueltas = suelto) : fs.push({ paquetes: "", contenido: "", sueltas: suelto });
    return fs.map((f) => {
      const [paquetes, contenido, sueltas] = [f.paquetes, f.contenido, f.sueltas].map((v) => evaluar(v) ?? 0);
      const partes = [paquetes ? `${f.paquetes.trim()} × ${f.contenido.trim()}` : "", f.sueltas].filter(Boolean);
      return { paquetes, contenido, sueltas, total: totalFila(f), calculo: `${partes.join(" + ")} ${unidad}` };
    });
  };
  let guardando = false;
  const guardar = async (seguir) => {
    if (guardando) return; // doble toque
    const mal = validar();
    if (mal) return aviso(mal, "mal");
    guardando = true;
    try {
      const l = p.lote && !B.sinLote ? loteOdoo() : null;
      const lote = !p.lote ? "" : B.sinLote ? SIN_LOTE_VISIBLE : l ? l.nombre : normLote(B.lote);
      const base = { prodId: p.id, codigo: p.codigo, nombre: p.nombre, um: unidad, umConteo: unidad, conLote: p.lote, lote, loteId: l?.id || 0, reproceso: !!B.reproceso, elab: B.elab, cad: B.reproceso ? "" : B.cad, cadOdoo: l?.cad || "", parada: B.parada.trim(), obs: B.obs.trim() };
      if (editando) {
        await editarConteo(editando.id, { ...base, ...filasParaGuardar()[0], ubicacion: editando.ubicacion, estado: "PENDIENTE", verificadoPor: "" });
        aviso("Conteo corregido");
        location.hash = "#/registros";
        return;
      }
      const rep = (await conteos.deSesion(S.sesion)).find((c) => c.estado !== "ANULADO" && c.prodId === p.id && normLote(c.lote) === normLote(lote) && c.ubicacion === S.ubicacion && c.parada === base.parada && !!c.reproceso === base.reproceso);
      if (rep) {
        const hora = new Date(rep.hora).toLocaleTimeString("es-EC", { hour: "2-digit", minute: "2-digit" });
        const texto = `Ya hay ${num(rep.total)} ${rep.um} de ${lote ? "este lote" : "este producto"} en ${rep.ubicacion}, registrado por ${rep.responsable} a las ${hora}. Si guardas, se SUMA.`;
        if (!(await confirmar("¿Es otra parte, distinta de la ya contada?", texto, "Sí, sumar", "No guardar"))) return;
      }
      const t0 = Date.now();
      await guardarConteos(
        filasParaGuardar().map((f, n) => ({
          id: crypto.randomUUID(), sesion: S.sesion, ...base, ...f, ubicacion: S.ubicacion, operarios: S.equipo.personas.join(";"), responsable: S.equipo.digita,
          hora: new Date(t0 + n).toISOString(), disp: S.disp, estado: "PENDIENTE", obsVer: "", verificadoPor: "", spId: 0, pend: 0,
        }))
      );
      aviso(`Guardado: ${cant(revision().total)}`);
      navigator.vibrate?.(40);
      B = seguir ? { ...nuevo(), prodId: p.id } : nuevo();
      await kv.set("borrador", B);
      pintar(vista);
      window.scrollTo(0, 0);
    } catch (e) {
      console.error(e);
      aviso("NO se guardó: " + e.message, "mal");
    } finally {
      guardando = false;
    }
  };
  const barra = el("div", { class: "guardar" }, editando
    ? el("button", { class: "btn verde grande ancho", onclick: () => guardar(false) }, "Guardar corrección")
    : [el("button", { class: "btn sec grande", onclick: () => guardar(true) }, p.lote ? "Guardar y otro lote" : "Guardar y repetir"), el("button", { class: "btn verde grande", onclick: () => guardar(false) }, "Guardar")]);
  pintarCantidad();
  pintarRep();
  pintarLote();
  pintarFechas();
  return [cab, secLote, secCalc, secExtra, barra];
}
