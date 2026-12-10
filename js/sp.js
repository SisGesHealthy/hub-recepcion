// Cliente mínimo de la API REST de SharePoint para las listas existentes de
// la Power App. Misma interfaz que mock.js (modo demo), así store.js no sabe
// contra qué está hablando.
//
// Los nombres de campo son los nombres de PROPIEDAD que devuelve REST, que
// para columnas cuyo nombre interno empieza con "_" llevan el prefijo
// "OData_" (ej. ID_N → OData__x0049_D2, bx → OData__x00b0_Brix). Se usan
// tal cual en lecturas, filtros y escrituras.
//
// Consultas: { where: [[campo, op, valor], ...] (AND), orderby, top, select }
//   op ∈ eq | ne | ge | le | gt | lt ; valor Date → datetime'ISO'.

import { CONFIG } from "./config.js";
import { getAccessToken } from "./auth.js";

const SITE = CONFIG.sp.host + CONFIG.sp.sitePath;
const camposCache = {};
const JSON_NM = "application/json;odata=nometadata";

// Una lista de OTRO sitio se configura con su ruta completa ("/sites/X/Lists/Y"):
// la API se llama en ese sitio (ej. Seguimiento de OKR en PlanificacinEstratgica).
function listUrl(lista) {
  const ruta = CONFIG.sp.listas[lista];
  if (ruta.startsWith("/")) {
    const sitio = ruta.split("/").slice(0, 3).join("/");
    return `${CONFIG.sp.host}${sitio}/_api/web/GetList('${encodeURIComponent(ruta)}')`;
  }
  const rel = `${CONFIG.sp.sitePath}/${ruta}`;
  return `${SITE}/_api/web/GetList('${encodeURIComponent(rel)}')`;
}

// Límite de espera: con wifi inestable una petición puede quedar colgada sin
// error y la pantalla se quedaba en "Cargando…" para siempre. Las lecturas
// (GET) se reintentan una vez; las escrituras no (las reintenta la cola).
async function fetchConLimite(url, opts, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch (e) {
    throw new Error(e.name === "AbortError" ? `Sin respuesta de SharePoint en ${ms / 1000} s` : `Sin conexión con SharePoint (${e.message})`);
  } finally {
    clearTimeout(t);
  }
}

async function spFetch(url, { method = "GET", headers = {}, body } = {}) {
  const token = await getAccessToken();
  const opts = { method, headers: { Authorization: `Bearer ${token}`, Accept: JSON_NM, ...headers }, body };
  let res;
  if (method === "GET") {
    try {
      res = await fetchConLimite(url, opts, 20000);
    } catch {
      res = await fetchConLimite(url, opts, 20000);
    }
  } else {
    res = await fetchConLimite(url, opts, body instanceof Blob ? 90000 : 30000);
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    const err = new Error(`SharePoint ${method} ${res.status}: ${txt.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  if (res.status === 204) return null;
  const txt = await res.text();
  return txt ? JSON.parse(txt) : null;
}

function odataValor(v) {
  if (v instanceof Date) return `datetime'${v.toISOString()}'`;
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "1" : "0";
  return `'${String(v).replace(/'/g, "''")}'`;
}

function construirQuery({ where = [], orderby, top = 5000, select } = {}) {
  const p = [];
  if (where.length) p.push("$filter=" + encodeURIComponent(where.map(([c, op, v]) => `${c} ${op} ${odataValor(v)}`).join(" and ")));
  if (orderby) p.push("$orderby=" + encodeURIComponent(orderby));
  if (select) p.push("$select=" + select.join(","));
  p.push(`$top=${Math.min(top, 5000)}`);
  return "?" + p.join("&");
}

export const api = {
  // Permisos efectivos de una cuenta en una lista (requiere ser dueño del
  // sitio). Devuelve { leer, editar }.
  async permisosDe(lista, correo) {
    const login = encodeURIComponent(`'i:0#.f|membership|${correo}'`);
    const p = await spFetch(`${listUrl(lista)}/getusereffectivepermissions(@u)?@u=${login}`);
    const low = Number(p?.Low ?? p?.GetUserEffectivePermissions?.Low ?? 0);
    return { leer: (low & 0x1) !== 0, editar: (low & 0x4) !== 0 && (low & 0x2) !== 0 };
  },

  async items(lista, q = {}) {
    let url = `${listUrl(lista)}/items${construirQuery(q)}`;
    const out = [];
    while (url && out.length < (q.top || 5000)) {
      const data = await spFetch(url);
      out.push(...(data.value || []));
      url = data["odata.nextLink"] || null;
    }
    return out;
  },

  async add(lista, campos) {
    return spFetch(`${listUrl(lista)}/items`, {
      method: "POST",
      headers: { "Content-Type": JSON_NM },
      body: JSON.stringify(campos),
    });
  },

  async update(lista, id, campos) {
    await spFetch(`${listUrl(lista)}/items(${id})`, {
      method: "POST",
      headers: { "Content-Type": JSON_NM, "X-HTTP-Method": "MERGE", "IF-MATCH": "*" },
      body: JSON.stringify(campos),
    });
  },

  async remove(lista, id) {
    await spFetch(`${listUrl(lista)}/items(${id})`, {
      method: "POST",
      headers: { "X-HTTP-Method": "DELETE", "IF-MATCH": "*" },
    });
  },

  // Guarda una imagen igual que la Power App: como adjunto del ítem con
  // nombre "Reserved_ImageAttachment_…" (SharePoint los oculta de la lista de
  // adjuntos) y apunta la columna de imagen a ese archivo.
  async attachImage(lista, id, campo, blob, ext) {
    const guid = crypto.randomUUID().replace(/-/g, "");
    const fileName = `Reserved_ImageAttachment_[1]_[${campo}][1]_[${guid}][1]_[1].${ext}`;
    const fileUrl = `${CONFIG.sp.sitePath}/${CONFIG.sp.listas[lista]}/Attachments/${id}/${fileName}`;
    await spFetch(`${listUrl(lista)}/items(${id})/AttachmentFiles/add(FileName='${encodeURIComponent(fileName)}')`, {
      method: "POST",
      body: blob,
    });
    const valor = JSON.stringify({
      type: "thumbnail",
      fileName,
      fieldName: campo,
      serverUrl: CONFIG.sp.host,
      serverRelativeUrl: fileUrl,
    });
    const r = await spFetch(`${listUrl(lista)}/items(${id})/ValidateUpdateListItem()`, {
      method: "POST",
      headers: { "Content-Type": JSON_NM },
      body: JSON.stringify({ formValues: [{ FieldName: campo, FieldValue: valor }], bNewDocumentUpdate: false }),
    });
    const fallo = (r?.value || []).find((x) => x.HasException);
    if (fallo) throw new Error(`No se pudo enlazar la imagen: ${fallo.ErrorMessage}`);
    return fileUrl;
  },

  // Contenido de texto de un archivo del sitio (ruta relativa al servidor).
  async leerTexto(rutaServidor) {
    const token = await getAccessToken();
    const url = `${SITE}/_api/web/GetFileByServerRelativePath(decodedurl='${encodeURIComponent(rutaServidor.replace(/'/g, "''"))}')/$value`;
    const res = await fetchConLimite(url, { headers: { Authorization: `Bearer ${token}` } }, 20000);
    if (!res.ok) throw Object.assign(new Error(`Archivo ${rutaServidor}: ${res.status}`), { status: res.status });
    return (await res.text()).trim();
  },

  // Opciones de una columna de elección (ej. «Fruta» de RECEPCIONES).
  async opcionesDe(lista, campo) {
    const f = await spFetch(`${listUrl(lista)}/fields/getbyinternalnameortitle('${encodeURIComponent(campo)}')?$select=Choices`);
    return f?.Choices || [];
  },

  // Nombre de propiedad REST de una columna buscada por su título visible o
  // nombre interno (columnas agregadas a mano: no sabemos cómo las nombró
  // SharePoint). Los que empiezan con "_" llevan el prefijo "OData_".
  async propiedadDeCampo(lista, nombre) {
    camposCache[lista] ||= spFetch(`${listUrl(lista)}/fields?$select=Title,InternalName&$filter=Hidden eq false`).then((r) => r.value || []);
    const campos = await camposCache[lista];
    const n = (s) => (s || "").toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");
    const f = campos.find((x) => n(x.InternalName) === n(nombre)) || campos.find((x) => n(x.Title) === n(nombre));
    if (!f) return null;
    return f.InternalName.startsWith("_") ? `OData_${f.InternalName}` : f.InternalName;
  },

  // Crea o reemplaza un archivo de texto en una carpeta del sitio.
  async escribirArchivo(carpeta, nombre, texto) {
    await spFetch(
      `${SITE}/_api/web/GetFolderByServerRelativeUrl('${encodeURIComponent(carpeta.replace(/'/g, "''"))}')/Files/add(url='${encodeURIComponent(nombre)}',overwrite=true)`,
      { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: new Blob([texto], { type: "application/json" }) }
    );
  },

  // URL para mostrar una imagen ya guardada (columna de imagen en JSON).
  imageUrl(lista, id, valorCampo) {
    if (!valorCampo) return null;
    try {
      const v = typeof valorCampo === "string" ? JSON.parse(valorCampo) : valorCampo;
      if (v.serverRelativeUrl) return CONFIG.sp.host + v.serverRelativeUrl;
      if (v.fileName) return `${CONFIG.sp.host}${CONFIG.sp.sitePath}/${CONFIG.sp.listas[lista]}/Attachments/${id}/${v.fileName}`;
    } catch {}
    return null;
  },

  // Las imágenes de SharePoint piden el token: se bajan como blob.
  async fetchImage(url) {
    const token = await getAccessToken();
    const res = await fetchConLimite(url, { headers: { Authorization: `Bearer ${token}` } }, 30000);
    if (!res.ok) throw new Error(`Imagen ${res.status}`);
    return res.blob();
  },
};
