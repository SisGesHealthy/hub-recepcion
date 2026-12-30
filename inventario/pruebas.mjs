// node inventario/pruebas.mjs
import assert from "node:assert/strict";
import * as c from "./js/calculo.js";
assert.equal(c.evaluar("5*12+3"), 63);
assert.equal(c.evaluar("2,5 x 4"), 10);
assert.equal(c.evaluar("(10-1)*25"), 225);
assert.equal(c.evaluar("0.1+0.2"), 0.3);
assert.equal(c.evaluar(""), null);
for (const m of ["5*", "a", "1..2", "3)", "4/0", "1.2.3"]) assert.ok(Number.isNaN(c.evaluar(m)), m);
assert.equal(c.totalFila({ paquetes: "10", contenido: "25", sueltas: "7,35" }), 257.35);
assert.equal(c.totalFila({ paquetes: "", contenido: "", sueltas: "7" }), 7);
assert.equal(c.totalFila({}), null);
assert.ok(Number.isNaN(c.totalFila({ paquetes: "10" })));
assert.ok(Number.isNaN(c.totalFila({ sueltas: "-3" })));
const hoy = "2026-12-18";
assert.equal(c.fechaDeLote("L3422615", hoy), "2026-12-08");
assert.equal(c.fechaDeLote("l 34225 15", hoy), "2025-12-08");
assert.equal(c.fechaDeLote("L16226-42", hoy), "2026-06-11");
assert.equal(c.fechaDeLote("L3602615", hoy), ""); // futura
assert.equal(c.fechaDeLote("QP36MGEAS025", hoy), "");
let s = c.fechasSugeridas({ codigo: "PTEC016", vida: 730 }, { nombre: "L3422515", cad: "2028-04-03", cadAuto: 1 }, hoy);
assert.deepEqual([s.elab, s.cad], ["2025-12-08", "2027-12-08"]);
s = c.fechasSugeridas({ codigo: "INS004", vida: 365 }, { nombre: "AA2609018", cad: "2029-05-01", cadAuto: 0 }, hoy);
assert.deepEqual([s.elab, s.cad, s.origenCad], ["", "2029-05-01", "Odoo"]);
const prods = [{ id: 1, codigo: "PTEC015", nombre: "PULPA DE MARACUYÁ MÉRICA 250 g", um: "kg", lote: true }, { id: 2, codigo: "CAJ401", nombre: "CAJA MARACUYA", um: "Units", lote: false }, { id: 3, codigo: "M_PI008-1", nombre: "PULPA DE MARACUYÁ (no usar)", um: "kg", lote: true }];
const ix = c.prepararBusqueda(prods, new Set([1]));
assert.deepEqual(c.buscar(ix, "marac pulp").map((p) => p.id), [1, 3]);
assert.equal(c.buscar(ix, "ptec 015")[0].id, 1);
assert.equal(c.buscar(ix, "caj4")[0].id, 2);
const datos = { productos: new Map(prods.map((p) => [p.id, p])), lotes: new Map([[10, { nombre: "L3422615", cad: "2028-01-01" }]]), existencias: [{ prodId: 1, loteId: 10, ubic: "SEM/Existencias", cant: 100 }, { prodId: 1, loteId: 10, ubic: "PDT/X", cant: 50 }, { prodId: 1, loteId: 10, ubic: "CSG/X", cant: 999 }, { prodId: 2, loteId: 0, ubic: "BDG/X", cant: 7 }] };
const reg = [{ prodId: 1, lote: "l3422615", total: 120, paquetes: 12 }, { prodId: 1, lote: "L3422615", total: 30.5, paquetes: 1 }, { prodId: 1, lote: "L3422615", total: 500, estado: "ANULADO" }, { prodId: 1, lote: "NUEVO", total: 3 }];
const r = c.consolidar(reg, datos, ["CSG"]);
const f = (cod, l) => r.find((x) => x.codigo === cod && x.lote === l);
assert.deepEqual([f("PTEC015", "L3422615").contado, f("PTEC015", "L3422615").odoo, f("PTEC015", "L3422615").dif, f("PTEC015", "L3422615").estado], [150.5, 150, 0.5, "Sobra"]);
assert.equal(f("PTEC015", "NUEVO").estado, "No está en Odoo");
assert.equal(f("CAJ401", "").estado, "Sin contar");
assert.ok(c.casiIgual("L3422615", "L3422165") && c.casiIgual("L342615", "L3422615") && c.casiIgual("L3422615", "L3422616") && !c.casiIgual("L3422615", "L1422616"));
assert.match(c.leerNumero("1.500", { entero: true }).error, /1500/);
assert.equal(c.leerNumero("24.750").v, 24.75);
assert.ok(c.leerNumero("2,5", { entero: true }).error && c.leerNumero("a").error && c.leerNumero("").v === null);
assert.equal(c.palabras("Caja de 12").medida, "cajas de 12");
assert.equal(c.palabras("Units").cuantos, "Cuántas unidades");
// fechas escritas
let t = ""; for (const ch of "08122026") t = c.conBarras(t + ch);
assert.equal(t, "08/12/2026");
t = ""; for (const ch of "8/1/2027") t = c.conBarras(t + ch);
assert.equal(t, "08/01/2027");
assert.equal(c.leerFecha("08/12/2026").iso, "2026-12-08");
assert.equal(c.leerFecha("8-1-27", true).iso, "2027-01-08");
assert.ok(c.leerFecha("08/12/20").error && c.leerFecha("31/02/2026").error && c.leerFecha("12/13/2026").error && c.leerFecha("01/01/2206").error);
assert.deepEqual(c.leerFecha(""), {});
// reprocesos
assert.equal(c.fechaDeLote("REP-L2442615", "2026-12-23"), c.fechaDeLote("L2442615", "2026-12-23"));
assert.ok(c.puedeSerReproceso({ codigo: "PTEC018" }) && !c.puedeSerReproceso({ codigo: "MP00024", cat: "MATERIA PRIMA / FRUTA" }));
// total de varias tomas
const tt = c.consolidar([{ prodId: 1, lote: "L3422615", total: 90, sesion: "C1" }, { prodId: 1, lote: "L3422615", total: 60, sesion: "C2" }], datos, ["CSG"]).find((x) => x.lote === "L3422615");
assert.deepEqual([tt.contado, tt.estado, tt.tomas.size], [150, "Cuadra", 2]);
const tm = c.tomasDelTotal([{ nombre: "b", inicio: "2026-12-29" }, { nombre: "a", inicio: "2026-12-17" }, { nombre: "nov", inicio: "2026-11-30" }, { nombre: "2025", inicio: "2025-12-30" }], { b: false });
assert.deepEqual(tm.map((x) => [x.nombre, x.suma]), [["b", false], ["a", true], ["nov", false]]);
// observaciones: se agrupan las iguales y no entran las de conteos anulados
const ob = c.consolidar([{ prodId: 1, lote: "A", total: 1, obs: "Tommy" }, { prodId: 1, lote: "A", total: 1, obs: " TOMMY " }, { prodId: 1, lote: "A", total: 1, obs: "Caducado" }, { prodId: 1, lote: "A", total: 1 }, { prodId: 1, lote: "A", total: 1, obs: "mal", estado: "ANULADO" }], datos).find((x) => x.lote === "A");
assert.equal(c.textoObs(c.consolidar([], datos)[0].obs), "");
assert.equal(c.textoObs(ob.obs), "TOMMY (2 conteos) | CADUCADO");
console.log("pruebas OK");
