# -*- coding: utf-8 -*-
"""Exporta de Odoo lo que necesita la toma física de inventario (inventario/):
productos almacenables con su unidad, lotes con fechas, existencias por
ubicación, unidades de medida y personas. Sale comprimido (gzip) y CIFRADO en
data/inventario.json porque el repositorio es público; usa la misma clave
OF_KEY que las OF (la app la lee de SharePoint).

Uso local de prueba (sin cifrar): python scripts/exportar_inventario.py --plano > x.json
"""
import base64
import datetime as dt
import gzip
import hashlib
import json
import os
import sys

from exportar_of import TZ, odoo

SALIDA = os.path.join(os.path.dirname(__file__), "..", "data", "inventario.json")


def leer(x, modelo, dominio, campos, **kw):
    """search_read por páginas (id ascendente): Odoo corta las respuestas largas."""
    out, ultimo = [], 0
    while True:
        r = x(modelo, "search_read", dominio + [["id", ">", ultimo]], fields=campos, order="id", limit=2000, **kw)
        out += r
        if len(r) < 2000:
            return out
        ultimo = r[-1]["id"]


def armar(x):
    todos = {"context": {"active_test": False}}
    prods = leer(x, "product.product", [["is_storable", "=", True]],
                 ["default_code", "name", "active", "tracking", "uom_id", "categ_id", "use_expiration_date", "expiration_time"], **todos)
    quants = leer(x, "stock.quant", [["location_id.usage", "=", "internal"]], ["product_id", "lot_id", "location_id", "quantity"], **todos)
    lotes = leer(x, "stock.lot", [], ["name", "product_id", "expiration_date", "create_date"], **todos)
    ofs = leer(x, "mrp.production", [["lot_producing_id", "!=", False], ["state", "!=", "cancel"]], ["lot_producing_id", "production_date"])
    uoms = leer(x, "uom.uom", [], ["name", "category_id", "factor_inv"])
    emps = leer(x, "hr.employee", [["active", "=", True]], ["name", "job_title"])

    con_stock = {q["product_id"][0] for q in quants if q["quantity"] > 0}
    prods = [p for p in prods if p["active"] or p["id"] in con_stock]
    vida = {p["id"]: p["expiration_time"] or 0 for p in prods}
    elaborado = {}
    for o in ofs:
        lid = o["lot_producing_id"][0]
        if o["production_date"]:
            elaborado[lid] = min(elaborado.get(lid, "9999"), o["production_date"][:10])

    def lote(l):
        cad, creado = (l["expiration_date"] or "")[:10], l["create_date"][:10]
        auto = 0
        if cad:
            dias = (dt.date.fromisoformat(cad) - dt.date.fromisoformat(creado)).days
            # Odoo pone "creación del lote + vida útil" cuando nadie escribe la fecha.
            auto = int(abs(dias - vida.get(l["product_id"][0], -9999)) <= 1)
        return [l["id"], l["product_id"][0], l["name"], cad, auto, elaborado.get(l["id"], "")]

    return {
        "productos": [[p["id"], p["default_code"] or "", p["name"].strip(), p["uom_id"][0], int(p["tracking"] != "none"),
                       int(bool(p["use_expiration_date"])), p["expiration_time"] or 0, p["categ_id"][1] if p["categ_id"] else ""] for p in prods],
        "lotes": [lote(l) for l in lotes if l["product_id"][0] in vida],
        "existencias": [[q["product_id"][0], q["lot_id"][0] if q["lot_id"] else 0, q["location_id"][1], round(q["quantity"], 5)]
                        for q in quants if abs(q["quantity"]) > 1e-5],
        "unidades": [[u["id"], u["name"], u["category_id"][0], u["factor_inv"]] for u in uoms],
        "personas": sorted([[e["id"], e["name"].strip(), e["job_title"] or ""] for e in emps], key=lambda e: e[1]),
    }


def cifrar_gz(datos, clave_b64):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    iv = os.urandom(12)
    plano = gzip.compress(json.dumps(datos, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), 9)
    return {"v": 1, "alg": "AES-256-GCM", "gz": 1, "iv": base64.b64encode(iv).decode(),
            "data": base64.b64encode(AESGCM(base64.b64decode(clave_b64)).encrypt(iv, plano, None)).decode()}


def main():
    datos = armar(odoo())
    if len(datos["productos"]) < 100 or not datos["existencias"]:
        sys.exit("Odoo devolvió muy pocos datos: se conserva el archivo anterior.")
    if "--plano" in sys.argv:
        sys.stdout.reconfigure(encoding="utf-8")
        print(json.dumps({**datos, "generado": dt.datetime.now(TZ).isoformat(timespec="seconds")}, ensure_ascii=False))
        return
    huella = hashlib.sha256(json.dumps(datos, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()[:16]
    try:
        with open(SALIDA, encoding="utf-8") as f:
            if json.load(f).get("huella") == huella:
                return print("inventario: sin cambios en Odoo")
    except (OSError, ValueError):
        pass
    generado = dt.datetime.now(TZ).isoformat(timespec="seconds")
    with open(SALIDA, "w", encoding="utf-8") as f:
        json.dump({**cifrar_gz({**datos, "generado": generado}, os.environ["OF_KEY"]), "huella": huella}, f)
    print(f"inventario: {len(datos['productos'])} productos, {len(datos['lotes'])} lotes, {len(datos['existencias'])} existencias, {os.path.getsize(SALIDA)//1024} KB")


if __name__ == "__main__":
    main()
