// Configuración del Hub Recepción (reemplazo de la Power App "Tipo de
// recepción": Bodega / Calidad / Calidad - Planta).
//
// Trabaja SOBRE LAS MISMAS LISTAS de la Power App en EspacioColaborativo —
// no crea nada nuevo en SharePoint. Las listas se ubican por su URL (no por
// título: "RECEPCIONES" se titula "ÓRDENES DE RECEPCIÓN" y "Recepciones1" se
// titula "Recepciones", así que buscar por título confunde una con otra).
//
// useMock: true  → modo demo, datos de ejemplo en IndexedDB del dispositivo.
// useMock: false → SharePoint real (requiere el permiso de SharePoint en el
//                  registro de Entra, ver README.md).

export const CONFIG = {
  // ?demo en la URL fuerza el modo demo (base local separada) sin tocar este archivo.
  useMock: new URLSearchParams(location.search).has("demo"),

  msal: {
    // Registro propio "Hub Recepción" en Entra ID (SPA + permiso delegado
    // SharePoint AllSites.Write con consentimiento de admin, ver README).
    clientId: "c1ddf8ec-9c41-4bfa-9a02-0fa51f74d328",
    authority: "https://login.microsoftonline.com/8f9b210d-f5e5-404f-9fed-a0a827154105",
    // Siempre la carpeta, sin "index.html": instalada en el celular la app
    // abre como .../hub-recepcion/index.html y Entra solo tiene registrada
    // .../hub-recepcion/ (error AADSTS50011).
    redirectUri: window.location.origin + window.location.pathname.replace(/index\.html$/, ""),
  },

  sp: {
    host: "https://marcalman.sharepoint.com",
    sitePath: "/sites/EspacioColaborativo",
    // clave interna → URL de la lista dentro del sitio
    listas: {
      ordenes: "Lists/RECEPCIONES", // "ÓRDENES DE RECEPCIÓN" (las crea Compras)
      liberaciones: "Lists/Liberaciones", // liberación de MP por Calidad
      pallets: "Lists/PalletsRecepcion", // un ítem por pallet pesado
      recepciones: "Lists/Recepciones1", // "Recepciones": resumen de la recepción
      lotes: "Lists/Lotes", // lotes de producción (Calidad - Planta)
      registros: "Lists/Registros", // mediciones por parada (Calidad - Planta)
      catalogo: "Lists/CatalogoParametrosLiberacion", // rangos por producto
      parametrosPeso: "Lists/ParametrosPeso", // Control de pesos: nominal/mín/máx por producto
      controlPesos: "Lists/ControlPesos", // Control de pesos: una fila por visita
      temperaturas: "Lists/TemperaturasContenedores", // Temperaturas: una fila por contenedor y turno
      solicitudes: "Lists/SolicitudesModificacion", // cambios a registros ya guardados: justificación + aprobación
      documentos: "Documentos compartidos", // biblioteca: configuracion.json y clave de las OF (solo para revisar permisos)
      asistencia: "Lists/RegistrosAsistencia", // Hub Asistencia (solo lectura): quién marcó ingreso hoy
      limpiezasEq: "Lists/LiberacionEquipos", // Liberación de equipos: una fila por limpieza (cabecera)
      hisopadosEq: "Lists/HisopadosEquipos", // Liberación de equipos: una fila por hisopado (detalle)
    },
  },

  // Liberación de equipos (limpieza + hisopado con luminómetro). Catálogo de
  // equipos del procedimiento P.ASC.12 (Hub Lavado) y qué equipos usa cada
  // centro de trabajo de Odoo (Operaciones_por_Equipo.xlsx). Con la ruta de la
  // OF (centros de sus órdenes de trabajo) se sugieren los equipos a limpiar.
  limpieza: {
    equipos: [
      { id: "EQ-01", nombre: "Mesas de selección" },
      { id: "EQ-02", nombre: "Rieles" },
      { id: "EQ-03", nombre: "Tanques de lavado y desinfección de fruta" },
      { id: "EQ-04", nombre: "Ralladores" },
      { id: "EQ-05", nombre: "Despulpadores" },
      { id: "EQ-06", nombre: "Tanques de retención y mezcla" },
      { id: "EQ-07", nombre: "Marmitas" },
      { id: "EQ-08", nombre: "Licuadora" },
      { id: "EQ-09", nombre: "Bomba de desplazamiento positivo (Netzsch)" },
      { id: "EQ-10", nombre: "Intercambiador de calor de tubos y coraza" },
      { id: "EQ-11", nombre: "Tolvas y dosificador" },
      { id: "EQ-12", nombre: "Jarras de envasado y gavetas" },
      { id: "EQ-13", nombre: "Contenedores de refrigeración y congelación" },
      { id: "EQ-14", nombre: "Cámaras de congelación" },
      { id: "EQ-15", nombre: "Tachos y tapas de envasado producto terminado" },
      { id: "EQ-16", nombre: "Banco de hielo" },
      { id: "EQ-17", nombre: "Picadora" },
      { id: "EQ-18", nombre: "Lavadora de fruta" },
      { id: "EQ-19", nombre: "Despepador" },
      { id: "EQ-20", nombre: "Envasadora automática" },
      { id: "EQ-21", nombre: "Lavadora automática" },
      { id: "EQ-22", nombre: "Selladoras, balanzas, tableros eléctricos" },
    ],
    // Centro de trabajo de Odoo (en mayúsculas, sin tildes) → equipos.
    centros: {
      "LAVADO 1": ["EQ-02", "EQ-03", "EQ-18"],
      "LAVADO 2": ["EQ-02", "EQ-03"],
      "LAVADO 4": ["EQ-02", "EQ-03"],
      DESINFECCION: ["EQ-03"],
      ESCALDADO: ["EQ-07"],
      PULPEADO: ["EQ-05", "EQ-06"],
      HOMOGENIZACION: ["EQ-06"],
      PASTEURIZACION: ["EQ-07", "EQ-10"],
      CALENTAMIENTO: ["EQ-07"],
      COCINADO: ["EQ-07"],
      MEZCLADO: ["EQ-07"],
      "DOSIFICADO AUTOMATICO": ["EQ-11", "EQ-20"],
      "DOSIFICADO MANUAL": ["EQ-11"],
      "PELADO QUIMICO": ["EQ-11"],
      "ENVASADO MANUAL": ["EQ-22"],
      "ENFUNDADO 1": ["EQ-22"],
      "ENFUNDADO 2": ["EQ-22"],
      "RALLADO COCO": ["EQ-04"],
      RALLADO: ["EQ-17"],
      LICUADO: ["EQ-08"],
      "DESPULPADO MANUAL": ["EQ-01"],
      DESPEPADO: ["EQ-19", "EQ-01"],
      "REVISION VISUAL/ MANUAL": ["EQ-01"],
      TACHOS: ["EQ-15"],
    },
    // Recomendaciones de acceso rápido cuando un hisopado no aprueba.
    recomendaciones: ["Volver a lavar", "Volver a enjuagar", "Lavado total"],
  },

  // Acceso por correo de la cuenta Microsoft con la que se inicia sesión
  // (igual que la pantalla principal de la Power App). Correo no listado →
  // sin acceso.
  // Administrador fijo: siempre tiene todo, aunque se edite la lista de
  // accesos en Configuración (así nadie queda fuera de Configuración por error).
  administrador: "sistemasdegestion@healthyfood.com.ec",
  // Valor inicial; la lista vigente se edita en la app (Configuración →
  // Cuentas con acceso) y se guarda en configuracion.json.
  // Códigos de formato aprobados por el Sistema de Gestión (encabezado al imprimir).
  formatos: {
    controlPesos: { codigo: "M.ASC.02R06", version: "0", fecha: "13/1/2025" },
  },

  // Quién aprueba (o edita directamente) los cambios a registros ya guardados,
  // por módulo. Sistemas (administrador) siempre puede. Se edita en Configuración.
  // Cuentas de Calidad en Liberación en proceso: para ellas sensorial y
  // controles (PPRO/PCC) son obligatorios. Para el resto (ej. Producción) son
  // opcionales y quedan "pendientes de Calidad". Se edita en Configuración.
  cuentasCalidad: ["calidad@healthyfood.com.ec", "calidad2@healthyfood.com.ec"],
  aprobadores: {
    planta: ["calidad@healthyfood.com.ec", "sistemasdegestion@healthyfood.com.ec"],
    // Liberaciones de MP ya guardadas (misma lógica que Planta).
    calidad: ["calidad@healthyfood.com.ec", "sistemasdegestion@healthyfood.com.ec"],
    // Lote y n.º de ingreso de una recepción ya asignados por Bodega.
    recepcion: ["calidad@healthyfood.com.ec", "calidad2@healthyfood.com.ec"],
  },

  // Registro M.ASC.02R04: la columna R es un correlativo fijo de las
  // liberaciones de MP (no cambia con el filtro). Anclas: la primera liberación
  // de esa fecha lleva ese número y desde ahí se cuenta en orden de liberación
  // hasta la siguiente ancla (para cuadrar con el Excel si hubo un salto).
  registroMP: {
    anclas: [
      { fecha: "2026-11-20", numero: 954 },
      { fecha: "2026-11-23", numero: 961 },
    ],
  },

  // Hub Averías (otra app, integrada en el módulo "averias").
  averias: { url: "https://hub-averias.mttohealthy.workers.dev/" },

  accesos: {
    "bodega2@healthyfood.com.ec": ["bodega", "temp", "averias"],
    "calidad@healthyfood.com.ec": ["calidad", "planta", "equipos", "pesos", "averias", "r04", "r05"],
    "calidad2@healthyfood.com.ec": ["calidad", "planta", "equipos", "pesos", "averias", "r04", "r05"],
    // "config" = administrador: configuración y parámetros de peso
    "sistemasdegestion@healthyfood.com.ec": ["bodega", "calidad", "planta", "pesos", "config"],
  },

  // Temperaturas de contenedores: turnos del día y contenedores (valor por
  // defecto; la lista vigente se edita en Configuración → Contenedores).
  turnosTemperatura: ["06:00", "14:30", "22:00"],
  // Horario en que se puede registrar cada turno (inicio → hasta). "Hasta"
  // menor que el inicio = pasa la medianoche (ej. 22:00 → 00:30).
  ventanasTemperatura: { "06:00": "08:00", "14:30": "16:30", "22:00": "00:00" },
  contenedores: [
    ...Array.from({ length: 9 }, (_, i) => ({ id: `C${i + 1}`, nombre: `Contenedor ${i + 1}`, tipo: "Congelación", min: -30, max: -15, activo: true })),
    { id: "C10", nombre: "Contenedor 10", tipo: "Refrigeración", min: 0, max: 5, activo: true },
  ],

  // Bodegueros activos (iniciales que se guardan en Recepciones.Bodeguero).
  bodegueros: ["AC", "BC", "JT", "JC"],
  // Responsables de liberación (Calidad - Planta). Valor por defecto: la lista
  // vigente se edita en la app (Configuración, solo Sistemas) y se guarda en
  // SharePoint, sin tocar este archivo.
  responsablesPlanta: ["Edwin Tulcán", "Samantha Fajardo", "Paula Granja"],
  // Registros viejos guardaban iniciales: se muestran con el nombre completo.
  inicialesHistoricas: { ET: "Edwin Tulcán", SF: "Samantha Fajardo", JG: "John Guanochanga" },
  // Archivo de configuración editable (responsables, bodegueros).
  archivoConfig: { carpeta: "/sites/EspacioColaborativo/Documentos compartidos/HubRecepcion", nombre: "configuracion.json" },

  // Columnas agregadas a la lista Registros para cubrir el Excel
  // "MODELO LIBERACIONES 2026" (clave interna → nombre de la columna).
  registrosExtra: {
    color: "Color",
    olor: "Olor",
    sabor: "Sabor",
    aerobios: "Aerobios",
    mohos: "MohosLevaduras",
    coliformes: "Coliformes",
    ecoli: "EColi",
    salmonella: "Salmonella",
    pproDesinf: "PPRODesinfeccion",
    pproFiltrado: "PPROFiltrado",
    pcc1: "PCC1Pasteurizado",
    pcc2: "PCC2Pernos",
    liberacion: "Liberacion",
    incidente: "DetalleIncidente",
    correcciones: "Correcciones",
    numRep: "NumRepeticion",
  },
  opciones: {
    sensorial: ["OK", "No conforme"],
    control: ["Cumple", "No cumple", "N/A"],
    pcc1: ["Cumple", "No cumple", "N/A", "N/A PNP"],
    liberacion: ["Liberado", "No liberado", "Bloqueo parcial"],
  },

  // Órdenes "Programada" más viejas que esto se muestran aparte como
  // atrasadas (en la Power App seguían mezcladas con las de hoy).
  diasAtraso: 2,
  // Lotes de planta visibles: producidos en los últimos N días y sin cerrar.
  diasLotes: 5,

  // Órdenes de fabricación de Odoo (Calidad - Planta). Las exporta cada hora
  // scripts/exportar_of.py (GitHub Actions) CIFRADAS junto a la app; la clave
  // vive en SharePoint, así solo un usuario con sesión puede leerlas.
  of: {
    datos: "data/of_produccion.json",
    // Copia directa del repositorio: llega apenas el script la sube, sin esperar
    // a que GitHub Pages vuelva a publicar (a veces tarda o queda en cola).
    datosDirecto: "https://raw.githubusercontent.com/SisGesHealthy/hub-recepcion/master/data/of_produccion.json",
    clave: "/sites/EspacioColaborativo/Documentos compartidos/HubRecepcion/clave_of.txt",
    columnaLotes: "OrdenFabricacion", // columna agregada a la lista Lotes
    horasVigencia: 3, // más viejo que esto → aviso "datos de Odoo desactualizados"
    // Órdenes que NO se liberan en Calidad - Planta (prefijo del código de
    // producto): PTEXP = encartonado de exportación (cajas), no es producto en proceso.
    excluirPlanta: ["PTEXP"],
    // Ídem en Control de pesos (REP- = reprocesos; PTEXP = cajas de exportación).
    excluirPesos: ["PTEXP", "REP-"],
  },
  // Aviso si el neto recibido se aleja de lo programado más que esto.
  toleranciaCantidad: 0.1,

  // Foto del pallet: se redimensiona antes de subir (≈150 KB en vez de 2-4 MB
  // de la cámara de la tablet).
  foto: { ladoMax: 1280, calidad: 0.75 },

  // Correo de relleno que se usaba cuando no había el del proveedor: no se
  // sugiere como correo del proveedor.
  correosRelleno: ["sistemasdegestionhf@gmail.com"],

  // Rangos de sanidad para MP (detectan errores de tipeo, ej. pH 31 en vez de 3.1).
  rangosMP: { brix: [0, 40], ph: [1.5, 7.5], acidez: [0, 8] },
};
