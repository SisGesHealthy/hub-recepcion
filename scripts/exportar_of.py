# -*- coding: utf-8 -*-
"""Exporta las órdenes de fabricación de Odoo para Calidad - Planta.

Lee mrp.production por su "Fecha de producción" (production_date) de ayer a
pasado mañana y deja el resultado CIFRADO en data/of_produccion.json, que se
publica junto a la app en GitHub Pages. El repositorio es público: por eso va
cifrado (AES-256-GCM). La clave está en el secret OF_KEY y, para la app, en un
archivo de SharePoint que solo pueden leer los usuarios de Healthy Food.

Variables de entorno (secrets del repositorio):
  ODOO_URL, ODOO_DB, ODOO_USER, ODOO_PASS, OF_KEY (32 bytes en base64)

Uso local de prueba (sin cifrar, imprime el JSON):
  python scripts/exportar_of.py --plano
"""
import base64
import datetime as dt
import json
import os
import sys
import xmlrpc.client
from zoneinfo import ZoneInfo

TZ = ZoneInfo("America/Guayaquil")
SALIDA = os.path.join(os.path.dirname(__file__), "..", "data", "of_produccion.json")
ESTADOS = {"draft": "Borrador", "confirmed": "Confirmada", "progress": "En proceso", "to_close": "Por cerrar", "done": "Hecha"}


def odoo():
    url, db = os.environ["ODOO_URL"], os.environ["ODOO_DB"]
    user, pw = os.environ["ODOO_USER"], os.environ["ODOO_PASS"]
    uid = xmlrpc.client.ServerProxy(f"{url}/xmlrpc/2/common", allow_none=True).authenticate(db, user, pw, {})
    if not uid:
        sys.exit("Autenticación fallida en Odoo (revisa el secret ODOO_PASS).")
    models = xmlrpc.client.ServerProxy(f"{url}/xmlrpc/2/object", allow_none=True)
    return lambda modelo, metodo, *args, **kw: models.execute_kw(db, uid, pw, modelo, metodo, list(args), kw)


DIAS_ATRAS = 60


def leer_ofs(x):
    hoy = dt.datetime.now(TZ).date()
    # 60 días hacia atrás: Control de pesos y Calidad - Planta consultan días
    # anteriores (OF ya terminadas). Son pocas OF por día: el archivo sigue chico.
    desde, hasta = hoy - dt.timedelta(days=DIAS_ATRAS), hoy + dt.timedelta(days=2)
    ofs = x(
        "mrp.production", "search_read",
        [["production_date", ">=", desde.isoformat()], ["production_date", "<=", hasta.isoformat()], ["state", "!=", "cancel"]],
        fields=["name", "product_id", "product_qty", "product_uom_id", "production_date", "state", "lot_producing_id", "date_start", "origin"],
        order="production_date, date_start, name",
    )
    prod_ids = list({o["product_id"][0] for o in ofs if o["product_id"]})
    productos = {p["id"]: p for p in x("product.product", "read", prod_ids, fields=["default_code", "name", "weight", "uom_id"])} if prod_ids else {}
    centros = leer_centros(x, [o["id"] for o in ofs])
    out = []
    for o in ofs:
        p = productos.get(o["product_id"][0], {}) if o["product_id"] else {}
        out.append({
            "of": o["name"],
            "id": o["id"],
            "fecha": o["production_date"],
            "codigo": p.get("default_code") or "",
            "producto": p.get("name") or (o["product_id"][1] if o["product_id"] else ""),
            "cantidad": o["product_qty"],
            "unidad": o["product_uom_id"][1] if o["product_uom_id"] else "",
            "estado": ESTADOS.get(o["state"], o["state"]),
            "lote_odoo": o["lot_producing_id"][1] if o["lot_producing_id"] else "",
            # Para Control de pesos: peso de la presentación (kg) y unidad de
            # medida del producto (en productos a granel "kg" el peso es 1 = por kilo).
            "peso_kg": p.get("weight") or 0,
            "uom_producto": p["uom_id"][1] if p.get("uom_id") else "",
            # Para Liberación de equipos: cliente (del origen de la OF), hora de
            # inicio planificada (UTC) y centros de trabajo de su ruta, en orden.
            "cliente": cliente_de_origen(o.get("origin")),
            "inicio": (o["date_start"].replace(" ", "T") + "Z") if o.get("date_start") else "",
            "centros": centros.get(o["id"], []),
        })
    return {"generado": dt.datetime.now(TZ).isoformat(timespec="seconds"), "desde": desde.isoformat(), "hasta": hasta.isoformat(), "ofs": out, **leer_catalogo(x)}


def leer_centros(x, of_ids):
    """Centros de trabajo de cada OF (sus órdenes de trabajo, en el orden de la
    ruta). Liberación de equipos sugiere los equipos a limpiar a partir de ellos."""
    if not of_ids:
        return {}
    wos = x(
        "mrp.workorder", "search_read", [["production_id", "in", of_ids]],
        fields=["production_id", "workcenter_id", "sequence"], order="production_id, sequence, id",
    )
    out = {}
    for w in wos:
        if not w["workcenter_id"]:
            continue
        lista = out.setdefault(w["production_id"][0], [])
        if w["workcenter_id"][1] not in lista:
            lista.append(w["workcenter_id"][1])
    return out


def cliente_de_origen(origen):
    """'Programa produccion 24/11/2026 - Goya USA' → 'Goya USA';
    'Encartonado 20/11/2026 - Goya USA - Lote HF PB 316 26 - …' → 'Goya USA'."""
    partes = [p.strip() for p in str(origen or "").split(" - ")]
    return partes[1] if len(partes) > 1 and partes[1] else ""


# Prefijos de productos con lista de materiales que NO se dosifican/venden
# (reprocesos, mezclas intermedias, diluciones).
PREFIJOS_FUERA = ("REP-", "MPI", "DILU", "S_")


def leer_catalogo(x):
    """Productos terminados (con lista de materiales) y clientes empresa, para
    registrar en Control de pesos un control sin orden de fabricación."""
    prods = x(
        "product.product", "search_read",
        [["bom_ids", "!=", False], ["active", "=", True]],
        fields=["default_code", "name", "weight", "uom_id"],
        order="default_code",
    )
    prods = [p for p in prods if p["default_code"] and not p["default_code"].upper().startswith(PREFIJOS_FUERA)]
    # Clientes empresa que compraron cada producto en el último año (orientativo).
    desde = (dt.datetime.now(TZ).date() - dt.timedelta(days=365)).isoformat()
    lineas = x(
        "sale.order.line", "search_read",
        [["order_id.state", "in", ["sale", "done"]], ["order_id.date_order", ">=", desde], ["product_id", "in", [p["id"] for p in prods]]],
        fields=["product_id", "order_partner_id"],
    )
    empresas = x("res.partner", "search_read", [["customer_rank", ">", 0], ["is_company", "=", True]], fields=["name"], order="name")
    nombres = {e["id"]: e["name"] for e in empresas}
    compra = {}
    for l in lineas:
        if l["product_id"] and l["order_partner_id"] and l["order_partner_id"][0] in nombres:
            compra.setdefault(l["product_id"][0], set()).add(nombres[l["order_partner_id"][0]])
    return {
        "productos": [
            {
                "codigo": p["default_code"],
                "producto": p["name"],
                "peso_kg": p.get("weight") or 0,
                "uom_producto": p["uom_id"][1] if p.get("uom_id") else "",
                "clientes": sorted(compra.get(p["id"], [])),
            }
            for p in prods
        ],
        "clientes": [e["name"] for e in empresas],
    }


# Check Packing: bodegas de Odoo que están DENTRO de planta (el resto son
# externas: Unilever en consignación, Emergent Cold, Axionlog…) y bodegas
# externas a las que se despacha con un traslado interno, sin albarán de salida.
BODEGAS_PLANTA = ("PDT", "ATEMP", "BDG", "SEM")
BODEGAS_EXTERNAS = ("CSG", "ECLA", "AXLOG")
DESPACHO_DIAS_ATRAS, DESPACHO_DIAS_ADELANTE = 15, 45


def leer_despachos(x):
    """Check Packing (Bodega): una fila por SALIDA de planta, no por pedido.

      · venta: entrega directa al cliente desde planta (PDT o Almacén Temporal).
        Clave = pedido (S00306); si el pedido sale en otra entrega otro día, esa
        entrega va aparte con su albarán (PDT/OUT/…) como clave.
      · traslado: traslado interno de planta a una bodega externa (Unilever en
        consignación no tiene pedido de venta; exportación va a Emergent Cold en
        varios camiones). Clave = el traslado (PDT/INT/…).
      · programado: lo que falta trasladar de un pedido que sale por traslados.

    No cuentan: consumo en consignación (CSG/OUT), salidas desde Guayaquil
    (ECLA/OUT), devoluciones y pasos al Almacén Temporal.
    Las cajas/tachos NO están en Odoo: se configuran en la app."""
    hoy = dt.datetime.now(TZ).date()
    desde = hoy - dt.timedelta(days=DESPACHO_DIAS_ATRAS)
    hasta = hoy + dt.timedelta(days=DESPACHO_DIAS_ADELANTE)
    a_utc = lambda d: dt.datetime.combine(d, dt.time(0), TZ).astimezone(dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    iso = lambda s: s.replace(" ", "T") + "Z" if s else ""
    dia = lambda s: dt.datetime.fromisoformat(s).replace(tzinfo=dt.timezone.utc).astimezone(TZ).date()
    raiz = lambda ubic: (ubic[1] if ubic else "").split("/")[0]
    ini, fin = a_utc(desde), a_utc(hasta + dt.timedelta(days=1))
    bodegas = {b["code"]: b["name"] for b in x("stock.warehouse", "search_read", [], fields=["code", "name"])}

    campos_pk = ["name", "state", "picking_type_code", "partner_id", "origin", "sale_id", "scheduled_date", "date_done", "location_id", "location_dest_id", "return_id", "return_ids"]
    campos_so = ["name", "partner_id", "partner_shipping_id", "commitment_date", "client_order_ref", "order_line", "picking_ids", "warehouse_id"]

    # Traslados de planta a bodega externa: abiertos programados en la ventana o
    # hechos dentro de ella.
    traslados = x(
        "stock.picking", "search_read",
        [["picking_type_code", "=", "internal"], ["state", "!=", "cancel"],
         "|", "&", ["state", "!=", "done"], "&", ["scheduled_date", ">=", ini], ["scheduled_date", "<", fin],
         "&", ["state", "=", "done"], ["date_done", ">=", ini]],
        fields=campos_pk, order="scheduled_date",
    )
    es_envio = lambda p: raiz(p["location_id"]) in BODEGAS_PLANTA and raiz(p["location_dest_id"]) in BODEGAS_EXTERNAS
    traslados = [p for p in traslados if es_envio(p)]

    pedidos = x(
        "sale.order", "search_read",
        [["state", "in", ["sale", "done"]],
         "|", "&", ["commitment_date", ">=", ini], ["commitment_date", "<", fin],
         ["id", "in", list({p["sale_id"][0] for p in traslados if p["sale_id"]})]],
        fields=campos_so, order="commitment_date",
    )
    por_so = {p["id"]: p for p in pedidos}
    pickings = {p["id"]: p for p in x("stock.picking", "read", list({i for p in pedidos for i in p["picking_ids"]}), fields=campos_pk)} if pedidos else {}
    pickings.update({p["id"]: p for p in traslados})

    movs = x("stock.move", "search_read", [["picking_id", "in", list(pickings)], ["state", "!=", "cancel"]],
             fields=["picking_id", "product_id", "product_uom_qty", "quantity", "product_uom"], order="picking_id, sequence, id") if pickings else []
    lineas = x("sale.order.line", "read", [l for p in pedidos for l in p["order_line"]],
               fields=["order_id", "product_id", "product_uom_qty", "product_uom", "qty_delivered", "display_type"]) if pedidos else []
    mls = x("stock.move.line", "search_read", [["picking_id", "in", list(pickings)], ["lot_id", "!=", False]],
            fields=["picking_id", "product_id", "lot_id", "quantity"]) if pickings else []
    prod_ids = list({l["product_id"][0] for l in [*lineas, *movs] if l.get("product_id")})
    prods = {p["id"]: p for p in x("product.product", "read", prod_ids, fields=["default_code", "name", "weight", "type"])} if prod_ids else {}

    def lotes_de(ids, prod_id):
        out = {}
        for m in mls:
            if m["picking_id"][0] in ids and m["product_id"][0] == prod_id:
                out[m["lot_id"][1]] = out.get(m["lot_id"][1], 0) + m["quantity"]
        return [{"lote": k, "cantidad": v} for k, v in out.items()]

    def linea(prod, cantidad, uom, entregado, lotes):
        pr = prods.get(prod[0], {})
        return {
            "codigo": pr.get("default_code") or "", "producto": pr.get("name") or prod[1],
            "cantidad": cantidad, "uom": uom[1] if uom else "", "entregado": entregado,
            "peso_kg": pr.get("weight") or 0, "lotes_odoo": lotes,
        }

    def lineas_de_albaran(p):
        """Productos de un albarán: lo pedido si está abierto, lo movido si ya se hizo."""
        tot = {}
        for m in movs:
            if m["picking_id"][0] != p["id"]:
                continue
            t = tot.setdefault(m["product_id"][0], {"prod": m["product_id"], "uom": m["product_uom"], "n": 0})
            t["n"] += m["quantity"] if p["state"] == "done" else m["product_uom_qty"]
        return [linea(t["prod"], t["n"], t["uom"], t["n"] if p["state"] == "done" else 0, lotes_de({p["id"]}, i)) for i, t in tot.items() if t["n"]]

    def devuelto(p):
        """Traslado que se devolvió completo (se hizo mal y se repitió): no cuenta."""
        if p["state"] != "done" or not p["return_ids"]:
            return False
        env, dev = {}, {}
        for m in movs:
            if m["picking_id"][0] == p["id"]:
                env[m["product_id"][0]] = env.get(m["product_id"][0], 0) + m["quantity"]
        for m in x("stock.move", "search_read", [["picking_id", "in", p["return_ids"]], ["state", "=", "done"]], fields=["product_id", "quantity"]):
            dev[m["product_id"][0]] = dev.get(m["product_id"][0], 0) + m["quantity"]
        return bool(env) and all(dev.get(k, 0) >= v for k, v in env.items())

    def fila(**k):
        base = {"tipo": "venta", "orden": "", "destino_codigo": "", "cliente": "", "entrega": "", "ref_cliente": "", "bodega": "", "albaranes": [], "estado": "Por despachar", "despachado_el": "", "lineas": []}
        return {**base, **k}

    ref_so = lambda so: (so.get("client_order_ref") or "") if so else ""
    out = []

    # 1 · traslados a bodegas externas
    vivos = [p for p in pickings.values() if p["picking_type_code"] == "internal" and p["state"] != "cancel" and es_envio(p) and not devuelto(p)]
    en_ventana = {p["id"] for p in traslados}
    for p in sorted(vivos, key=lambda q: (q["date_done"] or q["scheduled_date"], q["id"])):
        if p["id"] not in en_ventana:
            continue
        items = lineas_de_albaran(p)
        if not items:
            continue
        so = por_so.get(p["sale_id"][0]) if p["sale_id"] else None
        cod = raiz(p["location_dest_id"])
        hecho = p["state"] == "done"
        origen = p["origin"] if p["origin"] and not (so and p["origin"] == so["name"]) and not str(p["origin"]).startswith("Devoluci") else ""
        out.append(fila(
            tipo="traslado", pedido=p["name"], id=p["id"], orden=so["name"] if so else "",
            destino_codigo=cod, entrega=bodegas.get(cod, cod),
            cliente=(p["partner_id"] or (so or {}).get("partner_id") or [0, bodegas.get(cod, cod)])[1],
            ref_cliente=ref_so(so) or origen,
            fecha=iso(p["date_done"] if hecho else p["scheduled_date"]), bodega=raiz(p["location_id"]), albaranes=[p["name"]],
            estado="Despachado" if hecho else "Por despachar", borrador=p["state"] == "draft",
            despachado_el=iso(p["date_done"]) if hecho else "", lineas=items,
        ))

    # 2 · pedidos de venta
    for so in pedidos:
        suyos = [pickings[i] for i in so["picking_ids"] if i in pickings and pickings[i]["state"] != "cancel"]
        salidas = sorted((s for s in suyos if s["picking_type_code"] == "outgoing"), key=lambda s: (s["date_done"] or "9", s["id"]))
        de_planta = [s for s in salidas if raiz(s["location_id"]) in BODEGAS_PLANTA]
        envios = [t for t in vivos if t["sale_id"] and t["sale_id"][0] == so["id"]]
        if not so["commitment_date"] or not (ini <= so["commitment_date"] < fin):
            continue
        sol = [l for l in lineas if l["order_id"][0] == so["id"] and not l.get("display_type") and l.get("product_id") and prods.get(l["product_id"][0], {}).get("type") != "service"]
        comun = dict(
            id=so["id"], orden=so["name"], cliente=so["partner_id"][1] if so["partner_id"] else "",
            entrega=so["partner_shipping_id"][1] if so.get("partner_shipping_id") else "", ref_cliente=ref_so(so),
            bodega=so["warehouse_id"][1] if so.get("warehouse_id") else "",
        )
        if envios and not de_planta:
            # Sale por traslados: si ya se entregó no falta nada; si no, se muestra
            # lo que todavía no tiene traslado.
            if salidas and all(s["state"] == "done" for s in salidas):
                continue
            puesto = {}
            for m in movs:
                if m["picking_id"][0] in {t["id"] for t in envios}:
                    puesto[m["product_id"][0]] = puesto.get(m["product_id"][0], 0) + max(m["quantity"], m["product_uom_qty"])
            items = []
            for l in sol:
                usa = min(puesto.get(l["product_id"][0], 0), l["product_uom_qty"])
                puesto[l["product_id"][0]] = puesto.get(l["product_id"][0], 0) - usa
                if l["product_uom_qty"] - usa > 0:
                    items.append(linea(l["product_id"], l["product_uom_qty"] - usa, l["product_uom"], 0, []))
            if items:
                out.append(fila(**comun, tipo="programado", pedido=so["name"] + "/PEND", fecha=iso(so["commitment_date"]), lineas=items, estado="Programado",
                                traslados=[t["name"] for t in envios]))
            continue
        if not de_planta and (salidas or not any(b["name"] == comun["bodega"] for b in ({"name": bodegas.get(c)} for c in BODEGAS_PLANTA))):
            continue  # consignación o venta desde una bodega externa: no sale de planta
        # Entregas de planta: las del mismo día van juntas; otra entrega en otro
        # día (o pendiente cuando la primera ya salió) es otro camión.
        grupos = []
        for s in de_planta:
            d = dia(s["date_done"]) if s["state"] == "done" else None
            if grupos and grupos[-1][0] == d:
                grupos[-1][1].append(s)
            else:
                grupos.append((d, [s]))
        if len(grupos) <= 1:
            ids_sal = {s["id"] for s in de_planta}
            propias = [m for m in mls if m["picking_id"][0] in {s["id"] for s in suyos}]
            items = []
            for l in sol:
                pid = l["product_id"][0]
                cand = [m["picking_id"][0] for m in propias if m["product_id"][0] == pid]
                # Lotes de la salida; si aún no hay, los del último movimiento del pedido.
                ids = ids_sal if any(c in ids_sal for c in cand) else {max(cand)} if cand else set()
                items.append(linea(l["product_id"], l["product_uom_qty"], l["product_uom"], l.get("qty_delivered") or 0, lotes_de(ids, pid)))
            if not items:
                continue
            hecho = bool(de_planta) and all(s["state"] == "done" for s in de_planta)
            out.append(fila(**comun, pedido=so["name"], fecha=iso(so["commitment_date"]), albaranes=[s["name"] for s in de_planta],
                            estado="Despachado" if hecho else "Por despachar", lineas=items,
                            despachado_el=iso(max(s["date_done"] for s in de_planta)) if hecho else ""))
            continue
        for n, (d, ss) in enumerate(grupos):
            items = {}
            for s in ss:
                for l in lineas_de_albaran(s):
                    if l["codigo"] in items:
                        items[l["codigo"]]["cantidad"] += l["cantidad"]
                        items[l["codigo"]]["lotes_odoo"] += l["lotes_odoo"]
                    else:
                        items[l["codigo"]] = l
            hecho = d is not None
            out.append(fila(**comun, pedido=so["name"] if n == 0 else ss[0]["name"], fecha=iso(so["commitment_date"] if n == 0 else (ss[0]["date_done"] if hecho else ss[0]["scheduled_date"])),
                            albaranes=[s["name"] for s in ss], estado="Despachado" if hecho else "Por despachar", lineas=list(items.values()),
                            despachado_el=iso(max(s["date_done"] for s in ss)) if hecho else "", entrega_n=n + 1))
    return sorted(out, key=lambda d: d["fecha"])


def cifrar(datos: dict, clave_b64: str) -> dict:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    clave = base64.b64decode(clave_b64)
    if len(clave) != 32:
        sys.exit("OF_KEY debe ser de 32 bytes en base64.")
    iv = os.urandom(12)
    ct = AESGCM(clave).encrypt(iv, json.dumps(datos, ensure_ascii=False).encode("utf-8"), None)
    return {"v": 1, "alg": "AES-256-GCM", "iv": base64.b64encode(iv).decode(), "data": base64.b64encode(ct).decode()}


SALIDA_OPERADORES = os.path.join(os.path.dirname(__file__), "..", "data", "operadores.json")
# Puestos que limpian y operan en planta (igual que el tablero de Taller).
PUESTOS_OPERADORES = ("OPERADOR DE PRODUC",)


def leer_operadores(x):
    """Operadores de producción activos con su foto (image_128) para elegir quién
    limpia en Liberación de equipos. Archivo aparte: cambia poco y pesa más."""
    emps = x("hr.employee", "search_read", [["active", "=", True]], fields=["name", "job_title", "image_128"], order="name")
    out = []
    for e in emps:
        puesto = (e.get("job_title") or "").upper()
        if not any(puesto.startswith(p) for p in PUESTOS_OPERADORES):
            continue
        b = e.get("image_128") or ""
        # Odoo pone un avatar SVG genérico cuando no hay foto: no sirve.
        foto = "" if not b or b.startswith("PHN2") else f"data:image/{'png' if b.startswith('iVBOR') else 'jpeg'};base64,{b}"
        out.append({"id": e["id"], "nombre": e["name"].strip(), "foto": foto})
    return out


def escribir_si_cambia(ruta, datos, clave):
    """Cifra y escribe solo si el contenido cambió (el IV aleatorio haría un
    commit cada hora aunque no cambie nada)."""
    import hashlib

    huella = hashlib.sha256(json.dumps(datos, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()
    try:
        with open(ruta, encoding="utf-8") as f:
            if json.load(f).get("huella") == huella:
                return False
    except (OSError, ValueError):
        pass
    sobre = {**cifrar(datos, clave), "huella": huella}
    with open(ruta, "w", encoding="utf-8") as f:
        json.dump(sobre, f)
    return True


def main():
    x = odoo()
    datos = leer_ofs(x)
    # Check Packing: si falla, las OF siguen saliendo (no se cae Calidad - Planta).
    try:
        datos["despachos"] = leer_despachos(x)
    except Exception as e:  # noqa: BLE001
        print(f"AVISO despachos: {e}", file=sys.stderr)
    operadores = leer_operadores(x)
    if "--plano" in sys.argv:
        print(json.dumps({**datos, "operadores": [{**o, "foto": bool(o["foto"])} for o in operadores]}, ensure_ascii=False, indent=1))
        return
    sobre = cifrar(datos, os.environ["OF_KEY"])
    os.makedirs(os.path.dirname(SALIDA), exist_ok=True)
    with open(SALIDA, "w", encoding="utf-8") as f:
        json.dump(sobre, f)
    print(f"{len(datos['ofs'])} OF ({datos['desde']} a {datos['hasta']}), {len(datos['productos'])} productos, {len(datos['clientes'])} clientes -> {os.path.normpath(SALIDA)}")
    cambio = escribir_si_cambia(SALIDA_OPERADORES, {"operadores": operadores}, os.environ["OF_KEY"])
    print(f"{len(operadores)} operadores ({sum(1 for o in operadores if o['foto'])} con foto) -> {os.path.normpath(SALIDA_OPERADORES)}{'' if cambio else ' (sin cambios)'}")


if __name__ == "__main__":
    main()
