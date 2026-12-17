// Modo demo: misma interfaz que sp.js, guardando en IndexedDB del
// dispositivo. Los datos de ejemplo copian la forma real de las listas
// (mismos nombres de propiedad, mismo código ID_N) para que lo que se pruebe
// aquí se comporte igual contra SharePoint.

import { idb, kv } from "./db.js";

const S = (lista) => "m_" + lista;

function cumple(item, [c, op, v]) {
  let a = item[c];
  let b = v;
  if (b instanceof Date) {
    a = a ? new Date(a).getTime() : null;
    b = b.getTime();
  }
  switch (op) {
    case "eq": return a === b;
    case "ne": return a !== b;
    case "ge": return a !== null && a !== undefined && a >= b;
    case "le": return a !== null && a !== undefined && a <= b;
    case "gt": return a !== null && a !== undefined && a > b;
    case "lt": return a !== null && a !== undefined && a < b;
  }
  return true;
}

async function nextId(lista) {
  const k = "mockseq:" + lista;
  const n = (await kv.get(k, 1000)) + 1;
  await kv.set(k, n);
  return n;
}

export const api = {
  // Demo: todas las cuentas con permiso completo.
  async permisosDe() {
    return { leer: true, editar: true };
  },

  async items(lista, { where = [], orderby, top = 5000 } = {}) {
    let rows = (await idb.getAll(S(lista))).filter((it) => where.every((w) => cumple(it, w)));
    if (orderby) {
      const [campo, dir] = orderby.split(" ");
      rows.sort((x, y) => (x[campo] > y[campo] ? 1 : x[campo] < y[campo] ? -1 : 0) * (dir === "desc" ? -1 : 1));
    }
    return rows.slice(0, top);
  },
  async add(lista, campos) {
    const ID = await nextId(lista);
    const item = { ...campos, ID, Created: new Date().toISOString() };
    await idb.put(S(lista), item);
    return item;
  },
  async update(lista, id, campos) {
    const it = await idb.get(S(lista), id);
    if (!it) throw new Error(`Ítem ${id} no existe en ${lista}`);
    await idb.put(S(lista), { ...it, ...campos });
  },
  async remove(lista, id) {
    await idb.delete(S(lista), id);
  },
  async attachImage(lista, id, campo, blob) {
    const key = `img:${lista}:${id}:${campo}`;
    await idb.put("blobs", { id: key, blob });
    await this.update(lista, id, { [campo]: JSON.stringify({ mockKey: key }) });
    return key;
  },
  imageUrl(lista, id, valor) {
    try {
      return JSON.parse(valor).mockKey || null;
    } catch {
      return null;
    }
  },
  async leerTexto(ruta) {
    const r = await kv.get("mockfile:" + ruta);
    if (r === null) throw Object.assign(new Error("no existe"), { status: 404 });
    return r;
  },
  async escribirArchivo(carpeta, nombre, texto) {
    await kv.set(`mockfile:${carpeta}/${nombre}`, texto);
  },
  async opcionesDe() {
    const { CONFIG } = await import("./config.js");
    return CONFIG.frutasCompras;
  },
  async propiedadDeCampo(lista, nombre) {
    return nombre;
  },
  async fetchImage(key) {
    const r = await idb.get("blobs", key);
    if (!r) throw new Error("sin imagen");
    return r.blob;
  },
};

// ---------- datos de ejemplo ----------

function hoyA(h, m = 0, diasDelta = 0) {
  const d = new Date();
  d.setDate(d.getDate() + diasDelta);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}
function idn(n, diasDelta = 0) {
  const d = new Date();
  d.setDate(d.getDate() + diasDelta);
  return Number(`${n}${String(d.getDate()).padStart(2, "0")}${String(d.getMonth() + 1).padStart(2, "0")}`);
}

export async function sembrarDemo() {
  if (await kv.get("demoSembrado")) return;
  const ordenes = [
    ["CampoVivo", "MARACUYA-MP00014", 1200, 7, 0, 1, "Liberado"],
    ["Yoffre Noguera", "MARACUYA-MP00014", 13000, 6, 30, 2, "Liberado"],
    ["Luis Silva", "MORA DE CASTILLA-MP00016", 400, 9, 30, 3, "Pendiente"],
    ["Cesar Lisintuña", "MORA CATEGORIA 1-MP00242", 250, 11, 0, 4, "Pendiente"],
    ["Pedro Diaz", "MOTA GUANÁBANA-MP00028", 1100, 13, 0, 5, "Rechazado"],
    ["Marlene Chavez", "NARANJILLA-MP00019", 2000, 15, 30, 6, "Pendiente"],
  ];
  for (const [prov, fruta, cant, h, m, n, cal] of ordenes) {
    await api.add("ordenes", {
      Title: null, Proveedor: prov, Fruta: fruta, CantidadProgramada: cant, Unidad: "KG",
      EmailBodega: "bodega@healthyfood.com.ec", FechaProgramada: hoyA(h, m), Estado: "Programada",
      OData__x0049_D2: idn(n), Estado_calidad: cal,
    });
  }
  // Una orden atrasada (como las de agosto que hoy siguen en la lista).
  await api.add("ordenes", {
    Proveedor: "Pedro Diaz", Fruta: "TAMARINDO-MP00027", CantidadProgramada: 1800, Unidad: "KG",
    FechaProgramada: hoyA(8, 30, -40), Estado: "Programada", OData__x0049_D2: idn(1, -40), Estado_calidad: "Liberado",
  });
  // Historial: recepciones pasadas → correo/conductor/placa sugeridos.
  const hist = [
    ["CampoVivo", "Yoffre_noguera@hotmail.com", "Yoffre Noguera", "PCH-6490"],
    ["Yoffre Noguera", "yoffre_noguera@hotmail.com", "Jofe Noguera", "PCH-6490"],
    ["Luis Silva", "luissilv1984@gmail.com", "Luis Silva", "PBX-1123"],
    ["Pedro Diaz", "macanchamine2@hotmail.com", "Adonis Romero", "PFV-7054"],
  ];
  for (const [prov, correo, cond, placa] of hist) {
    await api.add("recepciones", {
      Title: "Recepción histórica", Proveedor: prov, Fruta: "MARACUYA-MP00014", Correo: correo, Conductor: cond,
      Placa: placa, Estado: "Finalizada", EstadoAnterior: "Finalizada", ID_1: 1, HoraLlegada: hoyA(9, 0, -7),
    });
  }
  // Liberaciones previas de la misma fruta (referencia para Calidad).
  for (const [bx, ph, ac, d] of [[13.8, 2.91, 3.41, -3], [14.2, 3.05, 3.3, -6], [9.1, 3.1, 2.4, -9]]) {
    await api.add("liberaciones", {
      Title: "Liberación demo", ID_1: 1, Proveedor: "Luis Silva", Fruta: d === -9 ? "MORA DE CASTILLA-MP00016" : "MARACUYA-MP00014",
      Estado: "Liberado", OData__x00b0_Brix: bx, PH: ph, Acidez: ac, HoraLlegada: hoyA(8, 0, d), HoraCierre: hoyA(8, 5, d),
      Operario: "Analista Calidad Healthy Food",
    });
  }
  // Calidad - Planta: catálogo + lotes + algunas paradas.
  const cat = [
    ["PTEC002", "PULPA DE GUANABANA GOYA USA UNIDAD 397 g", "GOYA USA", 11, 16, 3.3, 4.2, 0.6, 1.2, null, null],
    ["PTEC014", "PULPA DE MORA 150 g", "AXIONLOG ECUADOR S.A", 6, 10, 2.8, 3.6, 1.5, 2.6, null, null],
    ["PTEC015", "PULPA DE MARACUYA 150 g", "AXIONLOG ECUADOR S.A", 12, 16, 2.7, 3.4, 3, 5, null, null],
  ];
  const catIds = [];
  for (const [cod, nom, cli, b1, b2, p1, p2, a1, a2, r1, r2] of cat) {
    const it = await api.add("catalogo", {
      Title: cod, field_1: nom, field_2: cli, field_3: b1, field_4: b2, field_5: p1, field_6: p2,
      field_7: a1, field_8: a2, field_9: r1, field_10: r2, Ordenamiento: `${cli}  - ${nom} - ${cli}`,
    });
    catIds.push(it.ID);
  }
  const lotes = [["HF PB 265 26", 0], ["L2782615", 1], ["L2722615", 2]];
  for (const [t, i] of lotes) {
    await api.add("lotes", {
      Title: t, field_2: hoyA(0, 0, -1), field_3: hoyA(0, 0, 730), field_4: "Programado",
      Producto_x002d_CODId: catIds[i], Fechadeproducci_x00f3_n: hoyA(0, 0),
    });
  }
  for (const [n, bx, ph, ac] of [[1, 13.5, 3.56, 0.89], [2, 12.6, 3.75, 0.96]]) {
    await api.add("registros", {
      Title: "HF PB 265 26", field_1: n, field_2: bx, field_3: ph, field_4: ac, field_8: bx / ac, field_9: "ET",
      Repeticion: false, Fecha_produccion: hoyA(0, 0), COD_Producto: `GOYA USA  - ${cat[0][1]} - GOYA USA`,
    });
  }
  await kv.set("demoSembrado", true);
}

// OF de ejemplo con la misma forma que data/of_produccion.json (ya descifrado).
// Cajas de exportación con sus clientes, como salen de Odoo.
function productosExportacionDemo() {
  const P = ["MANGO", "SOURSOP", "NARANJILLA", "GUAVA", "BLACKBERRY", "TAMARILLO", "PASSION FRUIT", "PAPAYA", "PINEAPPLE"].map((n, i) => [`PTEXP00${i + 1}`, `${n} PULP 12 X 14 OZ`, "Caja de 12", 4.764, "PROBA LLC"]);
  const N = [["12", "Pulpa Mango"], ["13", "Pulpa Tomate de Árbol"], ["15", "Pulpa Maracuyá"], ["17", "Pulpa Guayaba"], ["18", "Pulpa Guanabana"], ["19", "Pulpa Lulo"], ["20", "Pulpa Tamarindo"]].map(([n, t]) => [`PTEXP0${n}`, `${t} America x 250 gr (CAJAS 10 UDS)`, "Units", 0.25, "NATURANDINA AMERICA IMPORT SL"]);
  return [...P, ...N, ["PTEXP021", "Tomate Arbol Congelado América x 500gr (Cajas de 12 uds)", "Units", 0.5, "NATURANDINA AMERICA IMPORT SL"]].map(([codigo, producto, uom_producto, peso_kg, cli]) => ({ codigo, producto, peso_kg, uom_producto, clientes: [cli] }));
}

export function ofsDemo() {
  const dia = (d) => {
    const x = new Date();
    x.setDate(x.getDate() + d);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  };
  // Hora planificada de inicio (hora local de hoy → ISO UTC, como la exporta Odoo).
  const a = (h, m = 0) => hoyA(h, m);
  return {
    generado: new Date().toISOString(),
    ofs: [
      { of: "SEM/MO/01790", id: 1, fecha: dia(0), codigo: "PTEC015", producto: "PULPA DE MARACUYA 150 g", cantidad: 12000, unidad: "Units", estado: "En proceso", lote_odoo: "", cliente: "Mérica", inicio: a(6), centros: ["LIMPIEZA", "LAVADO 2", "PULPEADO", "PASTEURIZACIÓN", "DOSIFICADO MANUAL", "ETIQUETADO"] },
      { of: "SEM/MO/01791", id: 2, fecha: dia(0), codigo: "PTEC002", producto: "PULPA DE GUANABANA GOYA USA UNIDAD 397 g", cantidad: 8800, unidad: "Units", estado: "Confirmada", lote_odoo: "", cliente: "Goya USA", inicio: a(9, 30), centros: ["LIMPIEZA", "ESCALDADO", "PULPEADO", "HOMOGENIZACIÓN", "PASTEURIZACIÓN", "DOSIFICADO AUTOMÁTICO", "DOSIFICADO MANUAL", "ETIQUETADO"] },
      { of: "SEM/MO/01792", id: 3, fecha: dia(0), codigo: "SALS007", producto: "SALSA DE CHOCOLATE 1 KG", cantidad: 2000, unidad: "kg", estado: "En proceso", lote_odoo: "L2802604", cliente: "Dulcafé", inicio: a(12), centros: ["LIMPIEZA", "MEZCLADO", "PASTEURIZACIÓN", "ENVASADO MANUAL"] },
      { of: "SEM/MO/01796", id: 5, fecha: dia(0), codigo: "SALS009", producto: "SALSA DE ARANDANO", cantidad: 300, unidad: "kg", estado: "Confirmada", lote_odoo: "", peso_kg: 1, uom_producto: "kg", cliente: "Kaaru", inicio: a(14), centros: [] },
      { of: "SEM/MO/01797", id: 6, fecha: dia(0), codigo: "PTEXP002", producto: "SOURSOP PULP 12 X 14 OZ", cantidad: 500, unidad: "Units", estado: "Confirmada", lote_odoo: "", cliente: "Goya USA", inicio: a(15), centros: ["ENCARTONADO"] },
      { of: "SEM/MO/01793", id: 4, fecha: dia(1), codigo: "PTEC014", producto: "PULPA DE MORA 150 g", cantidad: 5000, unidad: "Units", estado: "Confirmada", lote_odoo: "", cliente: "Mérica", inicio: "", centros: ["LIMPIEZA", "LAVADO 2", "DESPULPADO MANUAL", "DOSIFICADO MANUAL", "ETIQUETADO"] },
    ],
    productos: [
      { codigo: "PTEC002", producto: "PULPA DE GUANABANA GOYA USA UNIDAD 397 g", peso_kg: 0.397, uom_producto: "Units", clientes: [] },
      { codigo: "PTEC021", producto: "TOMATE DE ARBOL ENTERO MERICA UNIDAD 500 g", peso_kg: 0.5, uom_producto: "Units", clientes: [] },
      { codigo: "PULP001", producto: "COCO RALLADO 20 KG", peso_kg: 1, uom_producto: "kg", clientes: ["UNILEVER ANDINA ECUADOR S.A."] },
      ...productosExportacionDemo(),
      { codigo: "PULP004", producto: "PULPA DE MORA 18 KG", peso_kg: 1, uom_producto: "kg", clientes: ["UNILEVER ANDINA ECUADOR S.A."] },
      { codigo: "SW001", producto: "SWIRL DE MORA 20 KG", peso_kg: 1, uom_producto: "kg", clientes: ["UNILEVER ANDINA ECUADOR S.A."] },
      { codigo: "SALS009", producto: "SALSA DE ARANDANO", peso_kg: 1, uom_producto: "kg", clientes: ["KAARUFOOD CIA LTDA", "REYLACTEOS C.L."] },
    ],
    clientes: ["CHIVERIA S.A.", "DULCAFE S.A.", "ECUAJUGOS SA", "KAARUFOOD CIA LTDA", "NATURANDINA AMERICA IMPORT SL", "PROBA LLC", "PRODUCTOS OLE DEL ECUADOR", "REYLACTEOS C.L.", "UNILEVER ANDINA ECUADOR S.A."],
    despachos: despachosDemo(),
  };
}

// ---------- Check Packing (despachos de producto terminado) ----------

// Demo: cuántos traslados a Unilever ya «llegaron» de Odoo (0, 1 o 2). Sirve
// para probar qué pasa con un despacho creado a mano cuando Odoo sincroniza.
export function syncOdooDemo(n) {
  if (n !== undefined) localStorage.setItem("demoSyncOdoo", String(n));
  return Number(localStorage.getItem("demoSyncOdoo") || 0);
}

// Salidas de planta con la misma forma que exporta scripts/exportar_of.py
// (leer_despachos). Copian pedidos reales de Odoo (S00078 de Kaaru del 03/06,
// S00305, S00300…) movidos a los días de hoy, con códigos de lote de estos días.
export function despachosDemo() {
  const f = (h, m = 0, d = 0) => hoyA(h, m, d);
  const L = (codigo, producto, cantidad, uom, peso_kg, lotes) => ({ codigo, producto, cantidad, uom, entregado: 0, peso_kg, lotes_odoo: lotes.map(([lote, c]) => ({ lote, cantidad: c })) });
  // T = traslado a bodega externa; los de Unilever no tienen pedido de venta.
  const ECLA = { destino_codigo: "ECLA", entrega: "Almacén Guayaquil - EMERGENT COLD" };
  const CSG = { destino_codigo: "CSG", entrega: "Consignación - UNILEVER", cliente: "UNILEVER ANDINA ECUADOR S.A.", orden: "", ref_cliente: "" };
  const T = (pedido, id, x) => ({ tipo: "traslado", pedido, id, bodega: "PDT", albaranes: [pedido], estado: "Por despachar", despachado_el: "", ...x });
  const NAT = "NATURANDINA AMERICA IMPORT SL";
  const llegados = [
    T("PDT/INT/00097", 9097, { ...CSG, fecha: new Date().toISOString(), estado: "Despachado", despachado_el: new Date().toISOString(), lineas: [L("PULP004", "PULPA DE MORA 18 KG", 2844, "kg", 1, [["L3432608", 2844]]), L("PULP001", "COCO RALLADO 20 KG", 4100, "kg", 1, [["L3442608", 4100]])] }),
    T("PDT/INT/00098", 9098, { ...CSG, fecha: new Date().toISOString(), lineas: [L("SW001", "SWIRL DE MORA 20 KG", 2000, "kg", 1, [["L3452608", 2000]]), L("PULP001", "COCO RALLADO 20 KG", 1000, "kg", 1, [["L3442608", 1000]])] }),
  ].slice(0, syncOdooDemo());
  return [
    ...llegados,
    T("PDT/INT/00095", 9095, { ...ECLA, cliente: NAT, orden: "S00312", ref_cliente: "26001517", fecha: f(15, 0), lineas: [
      L("PTEXP015", "Pulpa Maracuyá America x 250 gr (CAJAS 10 UDS)", 6840, "Units", 0.25, [["L3242615", 6840]]),
    ] }),
    T("PDT/INT/00096", 9096, { ...ECLA, cliente: NAT, orden: "S00312", ref_cliente: "26001517", fecha: f(15, 30), borrador: true, lineas: [
      L("PTEXP021", "Tomate Arbol Congelado América x 500gr (Cajas de 12 uds)", 3168, "Units", 0.5, [["L3322615", 3168]]),
    ] }),
    {
      // Lo que falta trasladar del pedido, a más de 21 días.
      tipo: "programado", pedido: "S00312/PEND", id: 312, orden: "S00312", destino_codigo: "", cliente: NAT, entrega: NAT, ref_cliente: "26001517", fecha: f(9, 0, 22), bodega: "PRODUCTO TERMINADO",
      albaranes: [], estado: "Programado", despachado_el: "",
      lineas: [L("PTEXP015", "Pulpa Maracuyá America x 250 gr (CAJAS 10 UDS)", 3420, "Units", 0.25, [])],
    },
    {
      pedido: "S00078", id: 78, cliente: "KAARUFOOD CIA LTDA", entrega: "KAARUFOOD CIA LTDA", ref_cliente: "OC No. P05063", fecha: f(14, 0), bodega: "PRODUCTO TERMINADO",
      albaranes: ["PDT/OUT/00049"], estado: "Por despachar", despachado_el: "",
      lineas: [
        L("TOPP008", "TOPPING DE FRUTILLA 12 BX", 588, "kg", 1, [["L3382609", 588]]),
        L("TOPP002", "TOPPING DE PIÑA 20BX 2 KG", 30, "kg", 1, [["L3392609", 30]]),
        L("PULP011", "PULPA DE ARANDANO 8 KG", 144, "kg", 1, [["L3402609", 144]]),
        L("PULP020", "PULPA DE MORA 14KG", 476, "kg", 1, [["L3412609", 476]]),
        L("PULP006", "PULPA DE FRESA 12 KG", 72, "kg", 1, [["L3342609", 72]]),
      ],
    },
    {
      pedido: "S00305", id: 305, cliente: "ECUAJUGOS SA", entrega: "ECUAJUGOS SA", ref_cliente: "PO 4500022110", fecha: f(16, 0), bodega: "PRODUCTO TERMINADO",
      albaranes: ["PDT/OUT/00229"], estado: "Por despachar", despachado_el: "",
      lineas: [L("PULP005", "PULPA DE NARANJILLA 16 KG", 1760, "kg", 1, [["L3422603", 1760]])],
    },
    {
      // Caso real del 10/12/2026: dos lotes liberados en el Excel R05 y dos en la app.
      pedido: "S00306", id: 306, cliente: "CHIVERIA S.A.", entrega: "CHIVERIA S.A.", ref_cliente: "", fecha: f(17, 0), bodega: "PRODUCTO TERMINADO",
      albaranes: ["PDT/OUT/00231"], estado: "Por despachar", despachado_el: "",
      lineas: [L("FRUTP005", "FRESA PICADA 16 KG", 2880, "kg", 1, [["L3222612", 672], ["L3282612", 1712], ["L3342612", 352], ["L3382612", 144]])],
    },
    {
      pedido: "S00303", id: 303, cliente: "REYLACTEOS C.L.", entrega: "REYLACTEOS C.L.", ref_cliente: "OD 22614 DEL 17/11/2026", fecha: f(13, 0, 2), bodega: "PRODUCTO TERMINADO",
      albaranes: [], estado: "Por despachar", despachado_el: "",
      lineas: [L("SALS009", "SALSA DE ARANDANO", 1500, "kg", 1, [])],
    },
    T("PDT/INT/00085", 9085, { ...ECLA, cliente: "PROBA LLC", orden: "S00257", ref_cliente: "", fecha: f(17, 15, -1), estado: "Despachado", despachado_el: f(17, 15, -1), lineas: [
      L("PTEXP002", "SOURSOP PULP 12 X 14 OZ", 1980, "Caja de 12", 4.764, [["HF PB 326 26", 1620], ["HF PB 331 26", 360]]),
    ] }),
  ];
}

// Lotes y paradas liberadas en Calidad - Planta para los productos de los
// despachos del demo (una vez). Incluye una parada no liberada, una con
// bloqueo parcial y una sin dictamen para ver cómo se bloquean.
export async function sembrarDespachoDemo() {
  // Los empaques ya vienen de config.js (los llenó Bodega el 10/12/2026): se
  // quitan los 4 de prueba que el demo guardaba antes en configuracion.json.
  if (!(await kv.get("demoEmpaquesBodega"))) {
    const { CONFIG } = await import("./config.js");
    const { carpeta, nombre } = CONFIG.archivoConfig;
    try {
      const cfg = JSON.parse(await api.leerTexto(`${carpeta}/${nombre}`));
      if (cfg.empaquesDespacho) {
        delete cfg.empaquesDespacho;
        await api.escribirArchivo(carpeta, nombre, JSON.stringify(cfg, null, 2));
      }
    } catch {}
    await kv.set("demoEmpaquesBodega", true);
  }
  // Chiveria (S00306): los dos lotes que sí se liberaron en la app.
  if (!(await kv.get("demoChiveria"))) {
    const existentes = await api.items("catalogo");
    const p = existentes.find((c) => c.Title === "FRUTP005") || (await api.add("catalogo", { Title: "FRUTP005", field_1: "FRESA PICADA 16 KG - CHIVERIA S.A.", field_2: "CHIVERIA S.A.", Ordenamiento: "CHIVERIA S.A.  - FRESA PICADA 16 KG - CHIVERIA S.A." }));
    for (const [titulo, fp] of [["L3342612", "2026-11-30T12:00:00Z"], ["L3382612", "2026-12-04T12:00:00Z"]]) {
      await api.add("lotes", { Title: titulo, field_2: fp, field_4: "Programado", Producto_x002d_CODId: p.ID, Fechadeproducci_x00f3_n: fp });
      await api.add("registros", { Title: titulo, field_1: 1, field_2: 8.1, field_9: "Edwin Tulcán", Fecha_produccion: fp, COD_Producto: p.Ordenamiento, Liberacion: "Liberado", Color: "OK", PPRODesinfeccion: "Cumple", PPROFiltrado: "N/A", PCC1Pasteurizado: "N/A", PCC2Pernos: "Cumple" });
    }
    await kv.set("demoChiveria", true);
  }
  // Unilever: sale por traslado, sin pedido de venta.
  if (!(await kv.get("demoUnilever"))) {
    const existentes = await api.items("catalogo");
    for (const [cod, nom, lote, dias] of [["PULP004", "PULPA DE MORA 18 KG", "L3432608", 3], ["PULP001", "COCO RALLADO 20 KG", "L3442608", 2], ["SW001", "SWIRL DE MORA 20 KG", "L3452608", 1]]) {
      const p = existentes.find((c) => c.Title === cod) || (await api.add("catalogo", { Title: cod, field_1: nom, field_2: "UNILEVER", Ordenamiento: `UNILEVER  - ${nom} - UNILEVER` }));
      const fp = hoyA(12, 0, -dias);
      await api.add("lotes", { Title: lote, field_2: fp, field_3: hoyA(12, 0, 180), field_4: "Programado", Producto_x002d_CODId: p.ID, Fechadeproducci_x00f3_n: fp });
      for (const n of [1, 2]) await api.add("registros", { Title: lote, field_1: n, field_2: 10.2, field_9: "Samantha Fajardo", Fecha_produccion: fp, COD_Producto: p.Ordenamiento, Liberacion: "Liberado", Color: "OK", PPRODesinfeccion: "Cumple", PPROFiltrado: "Cumple", PCC1Pasteurizado: "Cumple", PCC2Pernos: "Cumple" });
    }
    await kv.set("demoUnilever", true);
  }
  if (await kv.get("demoDespachoSembrado")) return;
  const cat = [
    ["TOPP008", "TOPPING DE FRUTILLA 12 BX", "KAARUFOOD"],
    ["TOPP002", "TOPPING DE PIÑA 20BX 2 KG", "KAARUFOOD"],
    ["PULP011", "PULPA DE ARANDANO 8 KG", "KAARUFOOD"],
    ["PULP020", "PULPA DE MORA 14KG", "KAARUFOOD"],
    ["PULP006", "PULPA DE FRESA 12 KG", "KAARUFOOD"],
    ["PULP005", "PULPA DE NARANJILLA 16 KG", "ECUAJUGOS"],
    ["PTEC015", "PULPA DE MARACUYA MERICA 250 g", "MERICA"],
    ["PTEC021", "TOMATE DE ARBOL ENTERO MERICA UNIDAD 500 g", "MERICA"],
    ["SALS009", "SALSA DE ARANDANO", "REYLACTEOS"],
    ["PTEC002", "PULPA DE GUANABANA GOYA USA UNIDAD 397 g", "PROBA"],
  ];
  const existentes = await api.items("catalogo");
  const prod = {};
  for (const [cod, nom, cli] of cat) {
    const ya = existentes.find((c) => c.Title === cod);
    prod[cod] = ya || (await api.add("catalogo", { Title: cod, field_1: nom, field_2: cli, Ordenamiento: `${cli}  - ${nom} - ${cli}` }));
  }
  // [lote, código, días atrás, paradas: [n, °Bx, liberación, corrección?]]
  const lotes = [
    ["L3382609", "TOPP008", 6, [[1, 12.1, "Liberado"], [2, 11.4, "Liberado"], [2, 12.0, "Liberado", true], [3, 12.3, "No liberado"]]],
    ["L3372609", "TOPP008", 7, [[1, 12.2, "Liberado"], [2, 12.0, "Liberado"]]],
    ["L3392609", "TOPP002", 5, [[1, 20.4, "Liberado"]]],
    ["L3402609", "PULP011", 4, [[1, 13.0, "Liberado"], [2, 12.8, "Liberado"]]],
    ["L3412609", "PULP020", 3, [[1, 9.1, "Liberado"], [2, 9.0, ""]]],
    ["L3342609", "PULP006", 10, [[1, 8.2, "Liberado"]]],
    ["L3422603", "PULP005", 2, [[1, 9.6, "Liberado"], [2, 9.8, "Liberado"], [3, 9.7, "Liberado"], [4, 9.9, "Liberado"], [5, 9.5, "Bloqueo parcial"]]],
    ["L3242615", "PTEC015", 20, [[1, 14.1, "Liberado"], [2, 13.9, "Liberado"], [3, 14.0, "Liberado"]]],
    ["L3322615", "PTEC021", 12, [[1, 11.0, "Liberado"], [2, 11.2, "Liberado"]]],
    ["L3432607", "SALS009", 1, [[1, 35.1, "Liberado"], [2, 35.4, "Liberado"], [3, 35.0, "Liberado"]]],
    ["L3192607", "SALS009", 25, [[1, 34.8, "Liberado"]]],
    ["HF PB 326 26", "PTEC002", 18, [[1, 12.5, "Liberado"], [2, 12.6, "Liberado"]]],
  ];
  for (const [titulo, cod, dias, paradas] of lotes) {
    const p = prod[cod];
    const fp = hoyA(0, 0, -dias);
    await api.add("lotes", { Title: titulo, field_2: fp, field_3: hoyA(0, 0, 365 - dias), field_4: "Programado", Producto_x002d_CODId: p.ID, Fechadeproducci_x00f3_n: fp });
    let i = 0;
    for (const [n, bx, lib, corr] of paradas) {
      const r = await api.add("registros", {
        Title: titulo, field_1: n, field_2: bx, field_3: 3.4, field_4: 1.1, field_9: "Samantha Fajardo", Repeticion: !!corr, NumRepeticion: corr ? 1 : null,
        Fecha_produccion: fp, COD_Producto: p.Ordenamiento, Liberacion: lib || null, Color: "OK", PPRODesinfeccion: "Cumple", PPROFiltrado: "Cumple", PCC1Pasteurizado: "Cumple", PCC2Pernos: "Cumple",
      });
      await api.update("registros", r.ID, { Created: hoyA(7 + i++, 30, -dias) });
    }
  }
  await kv.set("demoDespachoSembrado", true);
}

// Marcaciones de Hub Asistencia de hoy (misma forma que RegistrosAsistencia),
// para elegir quién hace la limpieza. Se siembran una vez por día.
export async function sembrarAsistencia(dia) {
  const k = "demoAsistencia:" + dia;
  if (await kv.get(k)) return;
  const gente = [
    ["0101", "Liliana Quishpe", 6, 2], ["0102", "Darwin Tipán", 6, 5], ["0103", "María Chicaiza", 6, 9], ["0104", "Jorge Simbaña", 6, 12],
    ["0105", "Rosa Cumbal", 6, 20], ["0106", "Luis Farinango", 6, 25], ["0107", "Andrea Guamán", 7, 0], ["0108", "Kevin Toapanta", 7, 3],
    ["0109", "Mónica Pilataxi", 13, 50], ["0110", "Carlos Lema", 13, 55],
  ];
  for (const [id, nombre, h, m] of gente) {
    await api.add("asistencia", { Title: crypto.randomUUID(), EmpleadoID: id, Nombre: nombre, Accion: "Ingreso", FechaHora: hoyA(h, m), Jornada: dia });
  }
  // Una persona ya salió (no aparece como "en planta").
  await api.add("asistencia", { Title: crypto.randomUUID(), EmpleadoID: "0104", Nombre: "Jorge Simbaña", Accion: "Salida", FechaHora: hoyA(10, 0), Jornada: dia });
  await kv.set(k, true);
}

// Operadores de producción (misma forma que data/operadores.json: nombre de
// Odoo "APELLIDOS NOMBRES"). Varios coinciden con la asistencia del demo.
export function operadoresDemo() {
  const foto = (c) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${c}"/><circle cx="32" cy="25" r="12" fill="#fff" opacity=".85"/><rect x="14" y="42" width="36" height="22" rx="11" fill="#fff" opacity=".85"/></svg>`)}`;
  return [
    ["CUMBAL TITUAÑA ROSA ELENA", foto("#849e4d")], ["FARINANGO PILCO LUIS ALBERTO", ""], ["GUAMAN SIMBAÑA ANDREA PAOLA", foto("#3a63c4")],
    ["LEMA CONDOR CARLOS JAVIER", ""], ["PILATAXI QUILLA MONICA BEATRIZ", foto("#b6791a")], ["QUISHPE TOAPANTA LILIANA MARCELA", ""],
    ["SIMBAÑA LOPEZ JORGE ANIBAL", ""], ["TIPAN CHICAIZA DARWIN FERNANDO", foto("#5f7a2e")], ["TOAPANTA YUGSI KEVIN DAVID", ""],
    ["CHICAIZA ANDRANGO MARIA JOSE", ""], ["PUMALPA PAUCAR JORGE LUIS", ""], ["TANDALLA TIPANLUISA LUIS GERMAN", ""],
  ].map(([nombre, f], i) => ({ id: 100 + i, nombre, foto: f }));
}

export async function borrarDemo() {
  const { CONFIG } = await import("./config.js");
  for (const l of Object.keys(CONFIG.sp.listas)) await idb.clear(S(l));
  await idb.clear("blobs");
  await idb.clear("kv");
  await idb.clear("outbox");
}
