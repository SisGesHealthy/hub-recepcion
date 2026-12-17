// Ajustes que define el supervisor (lugares de conteo). Viven en un archivo de
// SharePoint para que todos los equipos usen la misma lista; queda copia local
// para trabajar sin señal.
import { CONFIG } from "./config.js";
import { kv } from "./db.js";
import { leerTexto, escribirTexto } from "./sp.js";

const ARCHIVO = "inventario_config.json";
export const A = { ubicaciones: [...CONFIG.ubicaciones], quien: "", fecha: "" };
const aplicar = (j) => Array.isArray(j?.ubicaciones) && Object.assign(A, { ubicaciones: j.ubicaciones, quien: j.quien || "", fecha: j.fecha || "" });

export const cargarAjustes = async () => aplicar(await kv.get("ajustes"));
export async function bajarAjustes() {
  if (CONFIG.demo) return;
  let j;
  try {
    j = JSON.parse(await leerTexto(`${CONFIG.sp.carpeta}/${ARCHIVO}`));
  } catch (e) {
    if (e.status === 404) return; // nadie ha configurado: valen los de fábrica
    throw e;
  }
  if (aplicar(j)) await kv.set("ajustes", j);
}
export async function guardarAjustes(ubicaciones, quien) {
  const j = { ubicaciones, quien, fecha: new Date().toISOString() };
  if (!CONFIG.demo) await escribirTexto(CONFIG.sp.carpeta, ARCHIVO, JSON.stringify(j));
  await kv.set("ajustes", j);
  aplicar(j);
}
