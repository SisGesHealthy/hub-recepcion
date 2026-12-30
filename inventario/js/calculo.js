// Lógica pura (sin pantalla ni red): calculadora, búsqueda, fechas de lote y
// consolidado por lote. Se prueba con inventario/pruebas.mjs.

export const norm = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
export const normLote = (s) => String(s ?? "").toUpperCase().replace(/\s+/g, "");
export const redondo = (n) => Math.round((n + Number.EPSILON) * 1e5) / 1e5;
export const num = (n, dec = 5) => (n == null || !isFinite(n) ? "–" : redondo(n).toLocaleString("es-EC", { maximumFractionDigits: dec }));

// Evalúa "5*12+3", "2,5 x 4", "(10-1)*25". La coma y el punto son decimales.
// Devuelve null si está vacío y NaN si no se entiende.
export function evaluar(texto) {
  const s = String(texto ?? "").replace(/\s+/g, "").replace(/,/g, ".").replace(/[x×X]/g, "*").replace(/÷/g, "/");
  if (!s) return null;
  if (!/^[\d.+\-*/()]+$/.test(s)) return NaN;
  let i = 0;
  const factor = () => {
    if (s[i] === "-") return i++, -factor();
    if (s[i] === "(") {
      i++;
      const v = suma();
      return s[i] === ")" ? (i++, v) : NaN;
    }
    const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
    if (!m) return NaN;
    i += m[0].length;
    return Number(m[0]);
  };
  const prod = () => {
    let v = factor();
    while (s[i] === "*" || s[i] === "/") v = s[i++] === "*" ? v * factor() : v / factor();
    return v;
  };
  const suma = () => {
    let v = prod();
    while (s[i] === "+" || s[i] === "-") v = s[i++] === "+" ? v + prod() : v - prod();
    return v;
  };
  const r = suma();
  return i === s.length && isFinite(r) ? redondo(r) : NaN;
}

// Una fila de la calculadora: paquetes × contenido + sueltas.
export function totalFila(f) {
  const [p, c, s] = [evaluar(f.paquetes), evaluar(f.contenido), evaluar(f.sueltas)];
  if ([p, c, s].some((v) => Number.isNaN(v) || v < 0)) return NaN;
  if (p == null && c == null && s == null) return null;
  if ((p == null) !== (c == null)) return NaN; // falta uno de los dos
  return redondo((p ?? 0) * (c ?? 0) + (s ?? 0));
}

// ---------- unidades ----------
const NOMBRE_UM = { Units: "unidades", Dozens: "docenas", kg: "kg", g: "g", lb: "lb", oz: "oz" };
export const nombreUM = (n) => NOMBRE_UM[n] || n;
// Palabras de la pantalla de cantidad según la unidad del producto en Odoo.
export function palabras(um) {
  const caja = /^Caja de (\d+)/.exec(um);
  if (caja)
    return {
      medida: `cajas de ${caja[1]}`, corto: "cajas", cuantos: "Cuántas cajas", sueltos: "sueltas", grupo: "pallet", grupos: "pallets", Grupos: "Pallets",
      ayudaGrupo: "Pallets o arrumes iguales. Si solo hay cajas, déjalo vacío.", ayudaSuelto: "Cajas que no están en un pallet completo. Media caja se escribe 0,5.",
    };
  const u = nombreUM(um), fem = /^(unidades|docenas|lb|oz)$/.test(u);
  return {
    medida: u, corto: u, cuantos: `${fem ? "Cuántas" : "Cuántos"} ${u}`, sueltos: fem ? "sueltas" : "sueltos", grupo: "paquete", grupos: "paquetes", Grupos: "Paquetes",
    ayudaGrupo: "Cajas, sacos o fundas cerradas que traen lo mismo.", ayudaSuelto: "Lo que está fuera de un paquete completo o en un paquete abierto. Si no hay, déjalo vacío.",
  };
}
// Lee un número escrito por el operador y explica el error en palabras.
// "1.500" se entendería como 1,5: donde no puede ser decimal, se pide sin punto.
export function leerNumero(texto, { entero = false, sinMiles = entero } = {}) {
  const t = String(texto ?? "").trim();
  if (!t) return { v: null };
  if (sinMiles && /^\d{1,3}([.,]\d{3})+$/.test(t)) return { error: `Escribe ${t.replace(/[.,]/g, "")} sin punto ni coma` };
  const v = evaluar(t);
  if (Number.isNaN(v) || v < 0) return { error: "Escribe solo números" };
  if (entero && !Number.isInteger(v)) return { error: "Aquí van solo los completos. Lo abierto va en «Suelto»" };
  return { v };
}

// ---------- fechas ----------
export const sumarDias = (iso, d) => {
  const f = new Date(iso + "T12:00:00Z");
  f.setUTCDate(f.getUTCDate() + d);
  return f.toISOString().slice(0, 10);
};
export const fechaLeible = (iso) => (iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4) : "");

// Lote propio: L + día del año + año + sufijo (L3422615 → 08/12/2026) y
// fruta: L16226-42 → 11/06/2026 (recepción).
// ---------- fechas escritas a mano ----------
// Va poniendo las barras mientras se escribe: 08122026 → 08/12/2026, 8/ → 08/.
export function conBarras(texto) {
  const d = String(texto).replace(/(^|\D)(\d)(?=\D)/g, (_, a, b) => `${a}0${b}`).replace(/\D/g, "").slice(0, 8);
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join("/") + (/^\d{1,2}\D$|^\d{1,2}\D\d{1,2}\D$/.test(texto) ? "/" : "");
}
// Texto → {iso} | {error} | {} si está vacío. Con `final` (al salir del campo)
// acepta el año de dos cifras; mientras se escribe aún puede estar incompleto.
export function leerFecha(texto, final = false) {
  const t = String(texto ?? "").trim();
  if (!t) return {};
  const m = /^(\d{1,2})\D(\d{1,2})\D(\d{4}|\d{2})$/.exec(t) || /^(\d{2})(\d{2})(\d{4}|\d{2})$/.exec(t);
  if (!m || (m[3].length === 2 && !final)) return { error: "Fecha incompleta: escribe día, mes y año (08/12/2026)" };
  const [d, mes, a] = [+m[1], +m[2], m[3].length === 2 ? 2000 + +m[3] : +m[3]];
  const f = new Date(Date.UTC(a, mes - 1, d));
  if (f.getUTCDate() !== d || f.getUTCMonth() !== mes - 1) return { error: "Esa fecha no existe: revisa el día y el mes" };
  if (a < 2020 || a > 2040) return { error: "Revisa el año" };
  return { iso: f.toISOString().slice(0, 10) };
}

// ---------- reprocesos ----------
// En Odoo el reproceso es otro producto (REP-PTEC018) y su lote suele llevar REP-.
export const sinRep = (lote) => normLote(lote).replace(/^REP-?/, "");
export const esCodigoRep = (codigo) => /^REP-/i.test(codigo || "");
export const puedeSerReproceso = (p) => esCodigoRep(p.codigo) || /^(PTEC|PTEX|PTPC|PT\d|PULP|SALS|TOPP|SW|FRUTP)/.test(p.codigo) || /^VENTA /.test(p.cat || "");

export function fechaDeLote(lote, hoy) {
  const m = /^L(\d{3})(\d{2})(\d{2}|-\w+)$/.exec(sinRep(lote));
  if (!m) return "";
  const dia = +m[1], anio = 2000 + +m[2];
  if (dia < 1 || dia > 366) return "";
  const iso = new Date(Date.UTC(anio, 0, dia)).toISOString().slice(0, 10);
  return iso > sumarDias(hoy, 1) || anio < 2023 ? "" : iso;
}

// Fechas sugeridas para un lote. `origen` explica de dónde salió cada una.
export function fechasSugeridas(prod, lote, hoy) {
  const propio = /^(PTEC|PTEXP|PTPC|PULP|MPI|SALS|TOPP|SW|FRUTP|REP|PT\d|MP\d|DILU)/.test(prod.codigo);
  let elab = propio ? fechaDeLote(lote?.nombre ?? "", hoy) : "";
  let origenElab = elab ? "según el código del lote" : "";
  if (!elab && lote?.of) (elab = lote.of), (origenElab = "orden de fabricación en Odoo");
  let cad = "", origenCad = "";
  if (lote?.cad && !lote.cadAuto) (cad = lote.cad), (origenCad = "Odoo");
  else if (elab && prod.vida && !/^MP\d/.test(prod.codigo)) (cad = sumarDias(elab, prod.vida)), (origenCad = `elaboración + ${prod.vida} días`);
  return { elab, origenElab, cad, origenCad };
}

// ---------- búsqueda de productos ----------
export function prepararBusqueda(productos, conStock) {
  return productos.map((p) => ({ p, cod: norm(p.codigo), nom: norm(p.nombre), txt: norm(p.codigo + " " + p.nombre), stock: conStock.has(p.id), no: /no usar/i.test(p.nombre) }));
}
export function buscar(indice, texto, max = 30) {
  const q = norm(texto);
  if (!q) return [];
  const toks = q.split(/\s+/);
  const pegado = q.replace(/[\s-]/g, "");
  const out = [];
  for (const x of indice) {
    const codP = x.cod.replace(/[\s-]/g, "");
    if (!toks.every((t) => x.txt.includes(t)) && !codP.includes(pegado)) continue;
    let n = 0;
    if (codP === pegado) n += 1000;
    else if (codP.startsWith(pegado)) n += 500;
    if (x.nom.startsWith(q)) n += 200;
    for (const t of toks) if (new RegExp("(^|[^a-z0-9])" + t.replace(/[^a-z0-9]/g, "\\$&")).test(x.txt)) n += 20;
    if (x.stock) n += 60;
    if (x.no) n -= 400;
    out.push([n, x]);
  }
  return out.sort((a, b) => b[0] - a[0] || a[1].cod.localeCompare(b[1].cod)).slice(0, max).map(([, x]) => x.p);
}

// ---------- consolidado por producto y lote (igual que Odoo) ----------
// registros: conteos; datos: { productos: Map, lotes: Map, existencias }.
// Devuelve una fila por producto + lote con contado, Odoo y diferencia.
export const bodegaDe = (ubic) => String(ubic).split("/")[0];
export function consolidar(registros, datos, fuera = []) {
  const filas = new Map();
  const fila = (prodId, lote) => {
    const p = datos.productos.get(prodId);
    const conLote = p ? p.lote : !!lote;
    const k = prodId + "|" + (conLote ? normLote(lote) : "");
    if (!filas.has(k)) filas.set(k, { k, prodId, codigo: p?.codigo ?? "", nombre: p?.nombre ?? "", um: p ? nombreUM(p.um) : "", conLote, lote: conLote ? lote || "(sin lote)" : "", contado: 0, reproceso: 0, mediciones: 0, paquetes: 0, odoo: 0, ubicaciones: new Set(), ubicOdoo: new Set(), tomas: new Set(), obs: new Map(), equipos: new Set(), elab: new Set(), cad: new Set(), cadOdoo: "", enOdoo: false, rechazado: false });
    return filas.get(k);
  };
  for (const e of datos.existencias) {
    if (fuera.includes(bodegaDe(e.ubic))) continue;
    const l = e.loteId ? datos.lotes.get(e.loteId) : null;
    const f = fila(e.prodId, l?.nombre ?? "");
    f.odoo = redondo(f.odoo + e.cant);
    f.enOdoo = true;
    f.ubicOdoo.add(e.ubic);
    if (l?.cad) f.cadOdoo = l.cad;
  }
  for (const r of registros) {
    if (r.estado === "ANULADO") continue;
    const f = fila(r.prodId, r.lote);
    if (!f.codigo) (f.codigo = r.codigo), (f.nombre = r.nombre), (f.um = r.um);
    f.contado = redondo(f.contado + r.total);
    if (r.reproceso) f.reproceso = redondo(f.reproceso + r.total);
    f.mediciones++;
    f.paquetes = redondo(f.paquetes + (r.paquetes || 0));
    if (r.sesion) f.tomas.add(r.sesion);
    const o = String(r.obs ?? "").trim().replace(/\s+/g, " ").toUpperCase();
    if (o) f.obs.set(o, (f.obs.get(o) || 0) + 1);
    if (r.ubicacion) f.ubicaciones.add(r.ubicacion);
    if (r.operarios) f.equipos.add(r.operarios);
    if (r.elab) f.elab.add(r.elab);
    if (r.cad) f.cad.add(r.cad);
    if (r.estado === "OBSERVADO") f.rechazado = true;
  }
  return [...filas.values()]
    .filter((f) => f.mediciones || Math.abs(f.odoo) > 1e-5)
    .map((f) => {
      const dif = redondo(f.contado - f.odoo);
      const estado = !f.mediciones ? "Sin contar" : !f.enOdoo ? "No está en Odoo" : Math.abs(dif) < 0.005 ? "Cuadra" : dif > 0 ? "Sobra" : "Falta";
      return { ...f, dif, pct: f.odoo ? dif / f.odoo : null, estado };
    })
    .sort((a, b) => a.codigo.localeCompare(b.codigo) || a.lote.localeCompare(b.lote));
}

// Observaciones de un lote en una sola celda: "TOMMY (5 conteos) | CADUCADO".
export const textoObs = (obs) => [...obs].map(([t, n]) => (n > 1 ? `${t} (${n} conteos)` : t)).join(" | ");

// ---------- total de varias tomas ----------
// Se cuenta una toma por cámara: el total las junta. Entran solas las que
// empezaron hasta 20 días antes de la más reciente (las del inventario anterior
// quedan sin marcar); `elegidas` guarda lo que el supervisor cambió a mano.
export function tomasDelTotal(lista, elegidas = {}, dias = 20) {
  const ultima = lista.reduce((m, s) => (s.inicio > m ? s.inicio : m), "");
  return lista.filter((s) => s.inicio >= (ultima && sumarDias(ultima, -90))).map((s) => ({ ...s, suma: elegidas[s.nombre] ?? s.inicio >= sumarDias(ultima, -dias) }));
}

// Dos lotes que difieren en un solo carácter (cambiado, de más, de menos) o en
// dos vecinos invertidos: sirve para avisar de un error al digitar.
export function casiIgual(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1 || b.length < 4) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
  if (a.length < b.length) return b.slice(i + 1) === a.slice(i);
  return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}
