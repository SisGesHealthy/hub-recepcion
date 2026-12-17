// Excel (.xlsx) sin librerías: los lotes y códigos salen como TEXTO, así Excel
// no los convierte en fechas ni les quita ceros.
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
const col = (i) => (i >= 26 ? col(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));
const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

function hojaXml(filas, anchos) {
  const f = filas
    .map((r, y) => {
      const celdas = r.map((v, x) => {
        const ref = col(x) + (y + 1), s = y === 0 ? ' s="1"' : "";
        if (v === null || v === undefined || v === "") return "";
        return typeof v === "number" ? `<c r="${ref}"${s}><v>${v}</v></c>` : `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
      });
      return `<row r="${y + 1}">${celdas.join("")}</row>`;
    })
    .join("");
  const cols = anchos.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("");
  return `${X}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${f}</sheetData><autoFilter ref="A1:${col(filas[0].length - 1)}${filas.length}"/></worksheet>`;
}

const T = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc = (b) => {
  let c = ~0;
  for (const x of b) c = T[(c ^ x) & 255] ^ (c >>> 8);
  return ~c >>> 0;
};
// Bloque binario: firma + campos [bytes (2|4), valor].
function cab(firma, campos) {
  const b = new DataView(new ArrayBuffer(4 + campos.reduce((a, [t]) => a + t, 0)));
  b.setUint32(0, firma, true);
  let o = 4;
  for (const [t, v] of campos) {
    if (t === 2) b.setUint16(o, v, true);
    else b.setUint32(o, v, true);
    o += t;
  }
  return new Uint8Array(b.buffer);
}
function zip(archivos) {
  const te = new TextEncoder(), partes = [], dir = [];
  let pos = 0;
  for (const [nombre, texto] of archivos) {
    const n = te.encode(nombre), d = te.encode(texto), c = crc(d);
    const com = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 33], [4, c], [4, d.length], [4, d.length], [2, n.length], [2, 0]];
    partes.push(cab(0x04034b50, com), n, d);
    dir.push(cab(0x02014b50, [[2, 20], ...com, [2, 0], [2, 0], [2, 0], [4, 0], [4, pos]]), n);
    pos += 30 + n.length + d.length;
  }
  const largo = dir.reduce((a, b) => a + b.length, 0);
  const fin = cab(0x06054b50, [[2, 0], [2, 0], [2, archivos.length], [2, archivos.length], [4, largo], [4, pos], [2, 0]]);
  return new Blob([...partes, ...dir, fin], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

// hojas: [{ nombre, filas: [encabezado, ...], anchos }]
export function libro(hojas) {
  const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", P = "http://schemas.openxmlformats.org/package/2006/";
  const M = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
  const cada = (fn) => hojas.map((h, i) => fn(h, i + 1)).join("");
  return zip([
    ["[Content_Types].xml", `${X}<Types xmlns="${P}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${M}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${M}styles+xml"/>${cada((_, i) => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="${M}worksheet+xml"/>`)}</Types>`],
    ["_rels/.rels", `${X}<Relationships xmlns="${P}relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `${X}<workbook xmlns="${MAIN}" xmlns:r="${R}"><sheets>${cada((h, i) => `<sheet name="${esc(h.nombre)}" sheetId="${i}" r:id="rId${i}"/>`)}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `${X}<Relationships xmlns="${P}relationships">${cada((_, i) => `<Relationship Id="rId${i}" Type="${R}/worksheet" Target="worksheets/sheet${i}.xml"/>`)}<Relationship Id="rId99" Type="${R}/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `${X}<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF5F7A2E"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs></styleSheet>`],
    ...hojas.map((h, i) => [`xl/worksheets/sheet${i + 1}.xml`, hojaXml(h.filas, h.anchos)]),
  ]);
}
