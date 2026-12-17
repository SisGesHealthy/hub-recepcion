// Toma física de inventario. Página independiente dentro del Hub Recepción:
// usa el mismo registro de Entra y los mismos permisos (bodega2@ ya los tiene),
// pero abre SIN señal porque no espera a Microsoft para arrancar.
const local = ["localhost", "127.0.0.1"].includes(location.hostname);
export const CONFIG = {
  // Modo prueba: solo en la PC de desarrollo con ?demo (no toca SharePoint).
  demo: local && new URLSearchParams(location.search).has("demo"),
  version: "1",
  msal: {
    clientId: "c1ddf8ec-9c41-4bfa-9a02-0fa51f74d328",
    authority: "https://login.microsoftonline.com/8f9b210d-f5e5-404f-9fed-a0a827154105",
    // Entra solo tiene registrada la carpeta del Hub: Microsoft vuelve ahí y
    // MSAL regresa solo a esta página.
    redirectUri: new URL("../", location.href.split(/[?#]/)[0].replace(/index\.html$/, "")).href,
  },
  sp: {
    host: "https://marcalman.sharepoint.com",
    sitio: "/sites/EspacioColaborativo",
    sesiones: "8b5d3412-37bc-44d8-b0b9-1a20171119c7", // INV_Sesiones
    detalle: "0417aed2-7860-4d78-ba01-54f3d6402977", // INV_Conteos_Detalle
    carpeta: "/sites/EspacioColaborativo/Documentos compartidos/HubRecepcion",
  },
  datos: "../data/inventario.json",
  // Quien cuenta NO ve la existencia de Odoo (conteo a ciegas); estas cuentas sí.
  supervisores: ["sistemasdegestion@healthyfood.com.ec", "bodega@healthyfood.com.ec"],
  // Lista inicial; el supervisor la cambia en la app (Equipo → Configurar lugares).
  ubicaciones: ["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "MP", "Secos"],
  // Bodegas de Odoo (código) que NO están físicamente en planta o son de baja.
  bodegasFuera: ["BODAB", "CSG", "ECLA", "AXLOG"],
  nombresBodega: { SEM: "Semielaborado", BDG: "Bodega", PDT: "Producto terminado", DEV: "Bloqueados y devoluciones", CSG: "Consignación Unilever", ECLA: "Emergent Cold", AXLOG: "Axionlog", BODAB: "Dar de baja", ATEMP: "Almacén temporal", WH: "WH" },
};
