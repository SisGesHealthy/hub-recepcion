// API REST de SharePoint (solo lo que usa esta app).
import { CONFIG } from "./config.js";
import { token } from "./auth.js";
const API = `${CONFIG.sp.host}${CONFIG.sp.sitio}/_api/web`;
const J = "application/json;odata=nometadata";
const lista = (id) => `${API}/lists(guid'${id}')`;
export const comillas = (s) => `'${String(s).replace(/'/g, "''")}'`;

async function pedir(url, { method = "GET", headers = {}, body, ms = 25000 } = {}) {
  const t = await token();
  const c = new AbortController();
  const reloj = setTimeout(() => c.abort(), ms);
  let r, txt;
  try {
    r = await fetch(url, { method, body, signal: c.signal, headers: { Authorization: `Bearer ${t}`, Accept: J, ...headers } });
    txt = await r.text(); // dentro del límite: una respuesta a medias no puede trabar la cola
  } catch {
    throw new Error("Sin conexión");
  } finally {
    clearTimeout(reloj);
  }
  if (!r.ok) {
    let m = txt;
    try { m = JSON.parse(txt)["odata.error"].message.value; } catch {}
    throw Object.assign(new Error(`SharePoint ${r.status}: ${m.slice(0, 200)}`), { status: r.status });
  }
  return txt;
}
export async function items(id, { filtro, orden, campos } = {}) {
  let url = `${lista(id)}/items?$top=2000${filtro ? "&$filter=" + encodeURIComponent(filtro) : ""}${orden ? "&$orderby=" + encodeURIComponent(orden) : ""}${campos ? "&$select=" + campos.join(",") : ""}`;
  const out = [];
  while (url) {
    const d = JSON.parse(await pedir(url, { ms: 60000 }));
    out.push(...d.value);
    url = d["odata.nextLink"];
  }
  return out;
}
export const agregar = async (id, campos) => JSON.parse(await pedir(`${lista(id)}/items`, { method: "POST", headers: { "Content-Type": J }, body: JSON.stringify(campos) }));
export const cambiar = (id, item, campos) => pedir(`${lista(id)}/items(${item})`, { method: "POST", headers: { "Content-Type": J, "X-HTTP-Method": "MERGE", "IF-MATCH": "*" }, body: JSON.stringify(campos) });
export async function leerTexto(ruta) {
  return pedir(`${API}/GetFileByServerRelativePath(decodedurl=${encodeURIComponent(comillas(ruta))})/$value`);
}
export const escribirTexto = (carpeta, nombre, texto) =>
  pedir(`${API}/GetFolderByServerRelativeUrl(${encodeURIComponent(comillas(carpeta))})/Files/add(url=${encodeURIComponent(comillas(nombre))},overwrite=true)`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: new Blob([texto]), ms: 60000 });
