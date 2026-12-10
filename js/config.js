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
      // Seguimiento de OKR (otro sitio): Compras sube ahí el CM-04 semanal.
      seguimientoOkr: "/sites/PlanificacinEstratgica/Lists/Seguimiento",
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

  // Liberación de equipos (registro P.PRO.01 "Control de liberación de áreas,
  // partes y piezas"). Los equipos se organizan por ÁREA como en la hoja de
  // planta; cada área tiene su catálogo (lo que se agrega con "Otro" se suma
  // desde configuracion.json). Las plantillas de Goya y Mérica predefinen los
  // equipos; las áreas que entran salen de la ruta de la OF en Odoo.
  limpieza: {
    areas: [
      { id: "recepcion", nombre: "Recepción", equipos: ["Tolva", "Lavadora", "Desinfectadora"] },
      { id: "frutafresca", nombre: "Fruta fresca", equipos: ["Robot", "Tolva", "Mesa", "Cuchillos"] },
      { id: "pulpeado", nombre: "Pulpeado", equipos: ["M1", "Pulpeador", "Refinador", "Tolvas", "Tanques", "Homogenizador", "Línea"] },
      { id: "pasteurizado", nombre: "Pasteurizado", equipos: ["M4", "M5", "M6", "M7", "Línea"] },
      { id: "envasado", nombre: "Envasado", equipos: ["D1", "D2", "D3", "Tanque", "Mangueras", "Rodillos", "Filtro", "Formador", "Tachos"] },
    ],
    // Centro de trabajo de Odoo (mayúsculas, sin tildes) → área de limpieza.
    centroArea: {
      "LAVADO 1": "recepcion", "LAVADO 2": "recepcion", "LAVADO 3": "recepcion", "LAVADO 4": "recepcion", DESINFECCION: "recepcion", DESPITONADO: "recepcion",
      RALLADO: "frutafresca", "RALLADO COCO": "frutafresca", "PELADO MANUAL": "frutafresca", "PELADO QUIMICO": "frutafresca", "REVISION VISUAL/ MANUAL": "frutafresca", PRENSADO: "frutafresca", EXPRIMIDO: "frutafresca",
      ESCALDADO: "pulpeado", PULPEADO: "pulpeado", HOMOGENIZACION: "pulpeado", LICUADO: "pulpeado", DESPEPADO: "pulpeado", "DESPULPADO MANUAL": "pulpeado", MEZCLADO: "pulpeado",
      PASTEURIZACION: "pasteurizado", CALENTAMIENTO: "pasteurizado", COCINADO: "pasteurizado",
      "DOSIFICADO AUTOMATICO": "envasado", "DOSIFICADO MANUAL": "envasado", "ENVASADO MANUAL": "envasado", "ENFUNDADO 1": "envasado", "ENFUNDADO 2": "envasado", "SELLADO 1": "envasado", TACHOS: "envasado",
    },
    // Equipos predefinidos por cliente (hojas P.PRO.01 del 24/11/2026). Solo
    // entran las áreas que tiene la ruta de la OF; sin ruta, todas.
    plantillas: {
      GOYA: {
        recepcion: ["Tolva", "Lavadora", "Desinfectadora"],
        pulpeado: ["Pulpeador", "Refinador", "Tolvas", "Tanques", "Homogenizador", "Línea"],
        pasteurizado: ["M5", "M6", "M7", "Línea"],
        envasado: ["Tanque", "Mangueras", "Rodillos", "Filtro", "Formador", "D3"],
      },
      MERICA: {
        pulpeado: ["M1", "Pulpeador", "Refinador", "Tanques", "Homogenizador"],
        pasteurizado: ["M4", "M5", "M6", "M7", "Línea"],
        envasado: ["D1", "D2"],
      },
    },
    // Acciones de acceso rápido cuando no se libera.
    recomendaciones: ["Volver a lavar", "Volver a enjuagar", "Lavado total"],
    // Liberación de área (por área) y control de piezas (estado inicial y final por equipo).
    zonas: ["Pisos", "Paredes"],
    piezas: [
      { k: "tuercas", t: "Tuercas/Tornillos" },
      { k: "rascadores", t: "Rascadores" },
      { k: "tamiz", t: "Tamiz/Filtro" },
      { k: "piston", t: "Pistón" },
      { k: "cuchillas", t: "Cuchillas" },
    ],
    // Supervisores de producción (Supervisor 1 / 2 de la hoja).
    supervisores: ["Cristian Lita", "Wilson León"],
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
  // Cuentas que pueden ELIMINAR lotes y paradas de Calidad - Planta (queda
  // copia completa en Solicitudes). Sistemas siempre puede. Se edita en Configuración.
  eliminadores: [],
  aprobadores: {
    planta: ["calidad@healthyfood.com.ec", "sistemasdegestion@healthyfood.com.ec"],
    // Liberaciones de MP ya guardadas (misma lógica que Planta).
    calidad: ["calidad@healthyfood.com.ec", "sistemasdegestion@healthyfood.com.ec"],
    // Lote y n.º de ingreso de una recepción ya asignados por Bodega.
    recepcion: ["calidad@healthyfood.com.ec", "calidad2@healthyfood.com.ec"],
    // Órdenes de recepción ya recibidas por Bodega (antes se editan libremente).
    compras: ["compras@healthyfood.com.ec", "sistemasdegestion@healthyfood.com.ec"],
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

  // Compras: frutas de la columna «Fruta» de RECEPCIONES (respaldo si no se
  // puede leer la lista de opciones de SharePoint; la vigente se lee de ahí).
  frutasCompras: ["ARANDANO-MP00034", "COCO-MP00005", "COCO BLANQUEADO-COCO418", "DURAZNO-MP00160", "DURAZNO GRADO 8-MP00213", "FRAMBUESA-MP00006", "FRUTILLA-MP00007", "FRUTILLA DESPITONADA PARA PICAR-MP00221", "FRUTILLA DESPITONADA PARA TOPPING-MP00154", "GUANABANA-MP00008", "GUAYABA-MP00003", "LIMÓN MEYER - MP00030", "LULO ENTERO-MP00243", "MANGO-MP00232", "MARACUYA-MP00014", "MARACUYA EN PEPAS EXTERNA - MP00245", "MORA CATEGORIA 1-MP00242", "MORA DE CASTILLA-MP00016", "MORA DESPITONADA-MORA551", "MORA TIPO B-MP00036", "MORTIÑO - MP00238", "MOTA GUANÁBANA-MP00028", "NARANJILLA-MP00019", "NARANJILLA DE JUGO-MP00212", "PAPAYA-MP00020", "PIÑA-MP00022", "PIÑA PELADA - MP00023", "TAMARINDO-MP00027", "TOMATE DE ARBOL-MP00012", "TOMATE DE ÁRBOL 4CM-MP00241"],

  // Reporte de cambio de turno (módulo "turno", lo envía Calidad a un canal de
  // Teams). Turno 1 termina a las 14:30; el turno 2 termina en teoría a las
  // 22:30 pero a veces se alarga, por eso el envío es MANUAL y el turno 2 va
  // hasta el momento de enviar (como máximo hasta inicioDia del día siguiente).
  // El enlace del webhook NO va aquí (el código es público): se pega en
  // Configuración y se guarda en configuracion.json (clave reporteTurno.webhook).
  reporteTurno: {
    inicioDia: "05:00", // antes de esta hora todavía es el turno 2 del día anterior
    finTurno1: "14:30",
    finTurno2: "22:30", // referencia (el turno 2 se corta al enviar)
    webhook: "",
    canal: "Cambio de turno",
    ubicacion: "CÁMARA", // ubicación por defecto del producto liberado
  },

  // Hub Averías (otra app, integrada en el módulo "averias").
  averias: { url: "https://hub-averias.mttohealthy.workers.dev/" },

  accesos: {
    "bodega2@healthyfood.com.ec": ["bodega", "temp", "averias"],
    "compras@healthyfood.com.ec": ["compras"],
    "calidad@healthyfood.com.ec": ["calidad", "planta", "equipos", "pesos", "averias", "r04", "r05"],
    "calidad2@healthyfood.com.ec": ["calidad", "planta", "equipos", "pesos", "averias", "r04", "r05", "turno"],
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
    numEncime: "NumEncime", // encime de una parada: 1.1.1, 1.1.2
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
  // KR CM-04 «Cumplimiento de proveedores completo y a tiempo» (Compras).
  // Cada orden no cancelada es un caso: cumple si llegó a tiempo Y completa.
  // Llegada = la primera marca entre Calidad (muestra) y Bodega (recepción).
  cumplimiento: {
    desde: "2026-11-02", // lunes de la semana ISO 45
    // Bandas (usuario, 2026-12-09): 🟢 hasta verdeMin · 🟡 hasta toleranciaMin
    // (cumple con holgura) · 🔴 más tarde (no cumple). Llegar antes = verde.
    verdeMin: 60,
    toleranciaMin: 120, // minutos después de la hora programada
    // Cantidad (neto / programado): 🟢 cantidadMin–cantidadVerdeMax · 🟡 más
    // (traer de más no penaliza) · 🔴 menos de cantidadMin (no cumple).
    cantidadMin: 0.95,
    cantidadVerdeMax: 1.05,
    meta: 0.9,
    lineaBase: 0.84,
    // Fila del KR en «Catalogo OKR» (lookup de Seguimiento) y marca de las
    // filas que escribe la app (se actualizan solas; las demás no se tocan).
    krId: 19,
    marca: "Calculado automáticamente por Hub Recepción",
    // Zona del sitio PlanificacinEstratgica: las fechas solo-día se guardan a
    // medianoche de esa zona (si no, SharePoint muestra el día anterior).
    zonaSitio: "America/Los_Angeles",
    enlace: "https://sisgeshealthy.github.io/hub-recepcion/#/compras/cumplimiento",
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
