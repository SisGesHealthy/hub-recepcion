"""Paradas del Excel M.ASC.02R05 (liberación de producto, antes de la app)
para el Check Packing: los lotes liberados en el Excel no existen en las
listas Lotes/Registros de Calidad - Planta y Bodega igual los despacha.

Uso:  py scripts/historial_paradas.py "C:/.../historico liberaciones.xlsx"
Salida: data/historial_paradas.json (NO va a git: se sube a SharePoint
Documentos compartidos/HubRecepcion, como historial_mp.json).

porLote = { LOTE_SIN_ESPACIOS: [ {lote, cod, prod, fp, p, bx, lib, resp, inc} ] }
Una entrada por parada; si la parada se repite (correcciones), manda la última
fila. lib vacío = el Excel no tiene dictamen escrito (se despacha marcado así).
"""
import datetime as dt
import json
import os
import sys

from openpyxl import load_workbook

# Columnas del Excel (fila 2 = encabezados).
C_COD, C_PROD, C_LOTE, C_PARADA, C_ELAB, C_RESP, C_BRIX, C_LIB, C_INC, C_FPROD = 3, 4, 6, 7, 8, 11, 12, 38, 39, 42


def texto_parada(v):
    if v is None:
        return ""
    if isinstance(v, float):
        v = repr(v)
    return str(v).strip().replace(",", ".").strip(".")


def dia(v):
    return v.date().isoformat() if isinstance(v, dt.datetime) else ""


def lib_normal(v):
    s = str(v or "").strip()
    return "Liberado" if s.lower() == "liberado" else s


def main(ruta):
    ws = load_workbook(ruta, read_only=True, data_only=True).worksheets[0]
    por = {}
    for r in ws.iter_rows(min_row=3, max_col=43, values_only=True):
        if not r or not r[C_LOTE] or not r[C_COD]:
            continue
        lote = " ".join(str(r[C_LOTE]).split()).upper()
        p = texto_parada(r[C_PARADA])
        if not p:
            continue
        fila = {
            "lote": lote,
            "cod": str(r[C_COD]).strip().upper(),
            "prod": str(r[C_PROD] or "").strip(),
            "fp": dia(r[C_FPROD]) or dia(r[C_ELAB]),
            "p": p,
            "bx": r[C_BRIX] if isinstance(r[C_BRIX], (int, float)) else None,
            "lib": lib_normal(r[C_LIB]),
            "resp": str(r[C_RESP] or "").strip(),
            "inc": str(r[C_INC] or "").strip(),
        }
        clave = lote.replace(" ", "")
        xs = por.setdefault(clave, [])
        # Corrección de la misma parada (mismo producto y fecha): reemplaza.
        xs[:] = [x for x in xs if not (x["cod"] == fila["cod"] and x["fp"] == fila["fp"] and x["p"] == p)]
        xs.append(fila)
    salida = os.path.join(os.path.dirname(__file__), "..", "data", "historial_paradas.json")
    datos = {"fuente": f"{os.path.basename(ruta)} (Excel M.ASC.02R05)", "generado": dt.datetime.now().isoformat(timespec="seconds"), "porLote": por}
    with open(salida, "w", encoding="utf-8") as f:
        json.dump(datos, f, ensure_ascii=False, separators=(",", ":"))
    n = sum(len(x) for x in por.values())
    print(f"{len(por)} lotes, {n} paradas -> {salida} ({os.path.getsize(salida) // 1024} KB)")


if __name__ == "__main__":
    main(sys.argv[1])
