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
      checkPacking: "Lists/CheckPacking", // Check packing (P.BOD.01.R07): una fila por pedido de venta despachado
      checkPackingLineas: "Lists/CheckPackingLineas", // Check packing: una fila por producto · lote · parada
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

  // Check Packing (módulo "despacho", registro P.BOD.01.R07): Bodega arma el
  // despacho de producto terminado a partir de los pedidos de venta de Odoo
  // (los exporta scripts/exportar_of.py en el mismo archivo cifrado de las OF)
  // y de los lotes/paradas que liberó Calidad - Planta (listas Lotes y Registros).
  // DEMO: los check packing se guardan solo en el equipo (kv "despacho:checks")
  // hasta crear las listas CheckPacking (cabecera) y CheckPackingLineas (detalle).
  checkPacking: {
    formato: { codigo: "P.BOD.01.R07", version: "01", fecha: "17/04/2025" },
    // Término general del bulto: se elige por producto en «Empaques por producto».
    unidades: ["Cajas", "Tachos", "Baldes", "Fundas", "Sacos", "Bidones"],
    // Temperatura requerida del despacho (se elige en el check; la sugerida sale
    // de la conservación configurada de los productos).
    temperaturas: {
      Refrigerado: { min: 3, max: 7 },
      Congelado: { min: -30, max: -15 },
    },
    // Bodegas externas a las que se sale con un traslado interno (código de la
    // bodega en Odoo). cliente = fijo cuando la bodega es de un solo cliente.
    destinos: [
      { codigo: "CSG", nombre: "Consignación - UNILEVER", corto: "Unilever (consignación)", cliente: "UNILEVER ANDINA ECUADOR S.A." },
      { codigo: "ECLA", nombre: "Almacén Guayaquil - EMERGENT COLD", corto: "Emergent Cold (Guayaquil)" },
      { codigo: "AXLOG", nombre: "Almacén Guayaquil - AXIONLOG", corto: "Axionlog (Guayaquil)" },
    ],
    diasEnlace: 3, // días de diferencia para sugerir que un manual y un traslado son el mismo
    horasEnlace: 24, // pasado esto, un manual sin traslado en Odoo se marca en rojo
    // Empaque por código de producto (valor inicial; el vigente se edita en la
    // app y se guarda en configuracion.json → empaquesDespacho):
    //   { unidad: "Cajas", contenido: 14, conservacion: "Refrigerado" }
    // contenido = cantidad de un bulto en la unidad de medida de la venta en Odoo
    // (kg, Units…). Sin configurar se deduce del nombre (14KG, CAJAS 10 UDS).
    // porCaja = unidades dentro de la caja cuando Odoo ya vende por caja («Caja
    // de 12»): solo informativo, el bulto es 1 caja de Odoo.
    // Base: Empaques_Productos_CheckPacking.xlsx llenado con Bodega (10/12/2026).
    empaques: {
      PULP025: { unidad: "Tachos", contenido: 16, producto: "PULPA DE MANGO 16 KG", uom: "kg" },
      SALS007: { unidad: "Cajas", contenido: 8, producto: "SALSA DE CHOCOLATE 1 KG", uom: "kg" },
      PULP006: { unidad: "Cajas", contenido: 12, producto: "PULPA DE FRESA 12 KG", uom: "kg" },
      TOPP008: { unidad: "Cajas", contenido: 14, producto: "TOPPING DE FRUTILLA 12 BX", uom: "kg" },
      PULP011: { unidad: "Cajas", contenido: 8, producto: "PULPA DE ARANDANO 8 KG", uom: "kg" },
      PULP020: { unidad: "Cajas", contenido: 14, producto: "PULPA DE MORA 14KG", uom: "kg" },
      PULP021: { unidad: "Fundas", contenido: 1, producto: "PULPA DE MORA 150 g", uom: "Units" },
      PULP002: { unidad: "Cajas", contenido: 12, producto: "PULPA DE MORA 41 BX 12 KG", uom: "kg" },
      PTEXP004: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "GUAVA PULP 12 X 14 OZ", uom: "Caja de 12" },
      TOPP002: { unidad: "Fundas", contenido: 2, producto: "TOPPING DE PIÑA 20BX 2 KG", uom: "kg" },
      PTEXP002: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "SOURSOP PULP 12 X 14 OZ", uom: "Caja de 12" },
      PULP022: { unidad: "Fundas", contenido: 1, producto: "PULPA DE GUANABANA 150 g", uom: "Units" },
      PULP023: { unidad: "Fundas", contenido: 1, producto: "PULPA DE NARANJILLA 150 g", uom: "Units" },
      PTEXP018: { unidad: "Cajas", contenido: 10, producto: "Pulpa Guanabana America x 250 gr (CAJAS 10 UDS)", uom: "Units" },
      PTEXP003: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "NARANJILLA PULP 12 X 14 OZ", uom: "Caja de 12" },
      PTEXP015: { unidad: "Cajas", contenido: 10, producto: "Pulpa Maracuyá America x 250 gr (CAJAS 10 UDS)", uom: "Units" },
      PTEXP012: { unidad: "Cajas", contenido: 10, producto: "Pulpa Mango America x 250 gr (CAJAS 10 UDS)", uom: "Units" },
      PTEXP014: { unidad: "Cajas", contenido: 10, producto: "Maracuyá C/ Pepas x 500 gr (CAJAS 10 UDS)", uom: "Units" },
      PTEXP017: { unidad: "Cajas", contenido: 10, producto: "Pulpa Guayaba America x 250 gr (CAJAS 10 UDS)", uom: "Units" },
      PTEXP020: { unidad: "Cajas", contenido: 10, producto: "Pulpa Tamarindo America x 250 gr (CAJAS 10 UDS)", uom: "Units" },
      SALS008: { unidad: "Tachos", contenido: 15, producto: "SALSA LISA DE FRESA", uom: "kg" },
      PTEXP019: { unidad: "Cajas", contenido: 10, producto: "Pulpa Lulo America x 250 gr (CAJAS 10 UDS)", uom: "Units" },
      SALS009: { unidad: "Tachos", contenido: 15, producto: "SALSA DE ARANDANO", uom: "kg" },
      SALS006: { unidad: "Tachos", contenido: 15, producto: "SALSA DE FRESA EDULCORADA 15 KG", uom: "kg" },
      FRUTP005: { unidad: "Tachos", contenido: 16, producto: "FRESA PICADA 16 KG", uom: "kg" },
      PTEXP009: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "PINEAPPLE PULP 12 X 14 OZ", uom: "Caja de 12" },
      PTEXP021: { unidad: "Cajas", contenido: 12, producto: "Tomate Arbol Congelado América x 500gr (Cajas de 12 uds)", uom: "Units" },
      PULP004: { unidad: "Tachos", contenido: 18, producto: "PULPA DE MORA CON PEPAS 18 KG", uom: "kg" },
      PULP024: { unidad: "Fundas", contenido: 1, producto: "PULPA DE LIMON 150 g", uom: "Units" },
      PULP001: { unidad: "Tachos", contenido: 20, producto: "COCO RALLADO 20 KG", uom: "kg" },
      PTEXP013: { unidad: "Cajas", contenido: 10, producto: "Pulpa Tomate de Árbol America x 250 gr (CAJAS 10 UDS)", uom: "Units" },
      TOPP009: { unidad: "Cajas", contenido: 8, producto: "TOPPING DE DURAZNO 8 KG", uom: "kg" },
      PTEXP008: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "PAPAYA PULP 12 X 14 OZ", uom: "Caja de 12" },
      PTEXP001: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "MANGO PULP 12 X 14 OZ", uom: "Caja de 12" },
      PTEXP022: { unidad: "Cajas", contenido: 12, producto: "Lulo Entero Congelado América x 500gr (Cajas de 12 uds)", uom: "Units" },
      SW001: { unidad: "Tachos", contenido: 20, producto: "SWIRL DE MORA 20 KG", uom: "kg" },
      PULP005: { unidad: "Tachos", contenido: 16, producto: "PULPA DE NARANJILLA 16 KG", uom: "kg" },
      PTEXP006: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "TAMARILLO PULP 12 X 14 OZ", uom: "Caja de 12" },
      PTEXP005: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "BLACKBERRY PULP 12 X 14 OZ", uom: "Caja de 12" },
      PTEXP007: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "PASSION FRUIT PULP 12 X 14 OZ", uom: "Caja de 12" },
      PTEXP016: { unidad: "Cajas", contenido: 10, producto: "Pulpa Mora America x 250 gr (CAJAS 10 UDS)", uom: "Units" },
      PULP009: { unidad: "Tachos", contenido: 16, producto: "PULPA DE PAPAYA 16 KG", uom: "kg" },
      PULP010: { unidad: "Tachos", contenido: 10, producto: "PULPA DE MARACUYA 10 KG", uom: "kg" },
      PULP012: { unidad: "Tachos", contenido: 16, producto: "PULPA DE TOMATE DE ARBOL 16 KG", uom: "kg" },
      PULP016: { unidad: "Tachos", contenido: 16, producto: "PULPA DE FRESA 16 KG", uom: "kg" },
      PULP017: { unidad: "Tachos", contenido: 16, producto: "PULPA DE MORA 16 KG", uom: "kg" },
      SALS005: { unidad: "Tachos", contenido: 15, producto: "SALSA DE DURAZNO EDULCORADA 15 KG", uom: "kg" },
      PTEXP010: { unidad: "Cajas", contenido: 1, porCaja: 8, producto: "WHOLE FROZEN TAMARILLO 8 X 14 OZ", uom: "Caja de 8" },
      PULP014: { unidad: "Tachos", contenido: 16, producto: "PULPA DE PIÑA 16 KG", uom: "kg" },
      PULP026: { unidad: "Tachos", contenido: 16, producto: "PULPA DE PIÑA 16 KG CONGELADA", uom: "kg" },
      PTEXP025: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "PULPA DE MORA 250 G X 12 U", uom: "Caja de 12" },
      PTEXP026: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "PULPA DE GUAYABA 250 G X 12 U", uom: "Caja de 12" },
      PTEXP031: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "PULPA DE TOMATE DE ARBOL 250 G X 12 U", uom: "Caja de 12" },
      PULP018: { unidad: "Tachos", contenido: 20, producto: "PULPA DE NARANJILLA 20 KG", uom: "kg" },
      PULP027: { unidad: "Tachos", contenido: 16, producto: "PULPA DE TAMARINDO 16 KG", uom: "kg" },
      SALS004: { unidad: "Tachos", contenido: 15, producto: "SALSA DE MORA EDULCORADA 15 KG", uom: "kg" },
      TOPP006: { unidad: "Cajas", contenido: 6, producto: "TOPPING DE COLADA MORADA 6 KG", uom: "kg" },
      PTEXP024: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "STRAWBERRY PULP 12 X 14 OZ", uom: "Caja de 12" },
      PTEXP029: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "PULPA DE GUANABANA 250 G X 12 U", uom: "Caja de 12" },
      PTEXP030: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "PULPA DE PIÑA CONGELADA 250 G X 12 U", uom: "Caja de 12" },
      PTEXP032: { unidad: "Cajas", contenido: 1, porCaja: 8, producto: "MORA ENTERA 397 G X 8 U", uom: "Caja de 8" },
      PTEXP028: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "PULPA DE PAPAYA 250 G X 12 U", uom: "Caja de 12" },
      PTEXP033: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "PINEAPPLE PULP EVOKE 12 x 250 G", uom: "Caja de 12" },
      PTEXP034: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "PASSION FRUIT PULP EVOKE 12 x 250 G", uom: "Caja de 12" },
      PTEXP035: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "MANGO PULP EVOKE 12 x 250 G", uom: "Caja de 12" },
      PTEXP036: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "STRAWBERRY WHOLE IQF EVOKE 12 x 250 G", uom: "Caja de 12" },
      PTEXP037: { unidad: "Cajas", contenido: 1, porCaja: 10, producto: "PINEAPPLE IQF EVOKE 10 x 250 G", uom: "Caja de 10" },
      PTEXP038: { unidad: "Cajas", contenido: 1, porCaja: 10, producto: "PEACH IQF EVOKE 10 x 250 G", uom: "Caja de 10" },
      PTEXP039: { unidad: "Cajas", contenido: 1, porCaja: 4, producto: "STRAWBERRY WHOLE IQF EVOKE 4 x 2,5 KG", uom: "Caja de 4" },
      PTEXP040: { unidad: "Cajas", contenido: 1, porCaja: 4, producto: "PINEAPPLE IQF EVOKE 4 x 2,5 KG", uom: "Caja de 4" },
      PTEXP041: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "MAMA TERE MORA ENTERA (FZ) 12/16 OZ (454G)", uom: "Caja de 12" },
      PTEXP042: { unidad: "Cajas", contenido: 1, porCaja: 12, producto: "MAMA TERE PULPA MORA (FZ) 12/14 OZ (397G)", uom: "Caja de 12" },
      PULP013: { unidad: "Tachos", contenido: 18, producto: "PULPA DE MORA 18 KG", uom: "kg" },
    },
    // Inspección del transporte (mismo orden que el formato impreso).
    //   ok = Conforme / No conforme / N/A · temp = °C · texto = n.º de documento
    inspeccion: [
      { k: "exterior", t: "Camión limpio en el exterior", tipo: "ok" },
      { k: "furgon", t: "Camión limpio del furgón", tipo: "ok" },
      { k: "estado", t: "Furgón en buen estado (piso - paredes - techo)", tipo: "ok" },
      { k: "contaminantes", t: "Ausencia de contaminantes físicos", tipo: "ok" },
      { k: "plagas", t: "Ausencia de indicios o presencia de plagas", tipo: "ok" },
      { k: "olores", t: "Ausencia de olores extraños", tipo: "ok" },
      { k: "uniforme", t: "Personal uniformado correctamente", tipo: "ok" },
      { k: "termoking", t: "Funcionamiento del Thermo King", tipo: "ok" },
      { k: "termometros", t: "Funcionamiento de termómetros", tipo: "ok" },
      { k: "tempInicial", t: "Temperatura inicial del camión", tipo: "temp" },
      { k: "tempFinal", t: "Temperatura al final del estibaje", tipo: "temp" },
      { k: "factura", t: "Entrega de factura N°", tipo: "texto" },
      { k: "guia", t: "Entrega de guía de remisión N°", tipo: "texto" },
      { k: "sellos", t: "Sellos N°", tipo: "texto" },
      { k: "llanta", t: "Llanta de emergencia y herramientas", tipo: "ok" },
      { k: "extintor", t: "Extintor de incendios", tipo: "ok" },
      { k: "botiquin", t: "Botiquín primeros auxilios", tipo: "ok" },
    ],
    // Pedidos más viejos que esto sin check packing se muestran aparte.
    diasAnteriores: 15,
  },

  // Hub Averías (otra app, integrada en el módulo "averias").
  averias: { url: "https://hub-averias.mttohealthy.workers.dev/" },

  accesos: {
    "bodega2@healthyfood.com.ec": ["bodega", "temp", "averias", "despacho", "inventario"],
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
    columnaCantidad: "CantidadLote", // ídem: unidades a producir de ese lote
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

  // Parámetros internos de recepción por fruta (tabla de Calidad, dic-2026).
  // Clave = código de la fruta en la orden ("MARACUYA-MP00014" → MP00014).
  // [mín, máx]; null = sin límite. recorrido/tamano: solo guía para la analista.
  parametrosMP: {
    MP00005: { nombre: "Coco", ph: [5.5, 7.0], brix: [5.5, null] },
    MP00007: { nombre: "Frutilla para pulpa", ph: [3.3, 3.8], brix: [7.5, 10], acidez: [0.6, 1.1] },
    MP00008: { nombre: "Guanábana", ph: [3.4, 3.8], brix: [12, 17], acidez: [0.7, 1.5] },
    MP00003: { nombre: "Guayaba", ph: [3.7, 4.5], brix: [6.0, 11.0], acidez: [0.25, 1.0] },
    MP00036: { nombre: "Mora fresca para pulpa", ph: [2.6, 3.5], brix: [6.5, null], acidez: [1.8, 3.0] },
    MP00019: { nombre: "Naranjilla", ph: [2.5, 3.5], brix: [7.0, 10.0], acidez: [1.3, 2.9] },
    MP00212: { nombre: "Naranjilla de jugo", ph: [2.5, 3.5], brix: [7.0, 10.0], acidez: [1.3, 2.9] },
    MP00020: { nombre: "Papaya", ph: [5.0, 5.7], brix: [8.0, 12.0], acidez: [0.1, 0.4] },
    MP00012: { nombre: "Tomate de árbol", ph: [3.4, 4.0], brix: [8.0, 11.0], recorrido: "8.0 – 11.0 cm" },
    MP00014: { nombre: "Maracuyá", ph: [2.8, 3.5], brix: [12, null], acidez: [2.6, 4.6] },
    MP00006: { nombre: "Frambuesa", ph: [2.8, 3.5], brix: [6.5, 10.0] },
    MP00027: { nombre: "Tamarindo", ph: [2.0, 2.8], brix: [60, null] },
    MP00022: { nombre: "Piña", ph: [3.4, 4.0], brix: [10.5, 16.0], acidez: [3.0, 4.2] },
    MP00160: { nombre: "Durazno", ph: [3.0, 4.0], brix: [8.0, 13.0] },
    MP00034: { nombre: "Arándano", ph: [2.5, 3.5], brix: [10, 14] },
    MP00213: { nombre: "Durazno para picar", ph: [3.0, 4.0], brix: [9.0, 14.0] },
    MP00232: { nombre: "Mango", ph: [3.8, 4.5], brix: [14, 20], acidez: [0.28, 0.8] },
    MP00241: { nombre: "Tomate de árbol para congelar", ph: [2.8, 4.0], brix: [8.0, 11.0], tamano: "3,5 – 4,2 cm en la parte ancha" },
    MP00154: { nombre: "Frutilla para topping", ph: [3.3, 3.8], brix: [7, 11], tamano: "2,5 cm de diámetro" },
    MORA551: { nombre: "Mora despitonada", ph: [2.6, 3.5], brix: [6.5, null] },
    MP00242: { nombre: "Mora despitonada CAT 1", ph: [2.6, 3.5], brix: [6.5, null] },
    MP00243: { nombre: "Naranjilla entera", ph: [2.5, 3.5], brix: [7.0, 10.0], tamano: "4 cm" },
    MP00030: { nombre: "Limón Meyer", ph: [6.0, 8.5], brix: [2.0, 4.0], acidez: [5.0, 7.0] },
  },
};
