// Just enough of the Excel format to write one sheet and read the first sheet of a file.
const enc = new TextEncoder(), dec = new TextDecoder();
const esc = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b: Uint8Array) => { let c = 0xffffffff; for (const x of b) c = TABLE[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

function zip(files: [string, string][]): Uint8Array {
  const out: Uint8Array[] = [], dir: Uint8Array[] = []; let at = 0;
  for (const [name, text] of files) {
    const n = enc.encode(name), d = enc.encode(text), c = crc(d);
    const head = (central: boolean) => {
      const h = new DataView(new ArrayBuffer(central ? 46 : 30)); let p = 0;
      const u16 = (v: number) => { h.setUint16(p, v, true); p += 2; }, u32 = (v: number) => { h.setUint32(p, v, true); p += 4; };
      u32(central ? 0x02014b50 : 0x04034b50); if (central) u16(20); u16(20); u16(0x800); u16(0); u16(0); u16(33); u32(c); u32(d.length); u32(d.length); u16(n.length); u16(0);
      if (central) { u16(0); u16(0); u16(0); u32(0); u32(at); }
      return new Uint8Array(h.buffer);
    };
    dir.push(head(true), n); const h = head(false); out.push(h, n, d); at += h.length + n.length + d.length;
  }
  const size = dir.reduce((s, x) => s + x.length, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, at, true);
  const all = [...out, ...dir, new Uint8Array(e.buffer)], r = new Uint8Array(all.reduce((s, x) => s + x.length, 0)); let p = 0;
  for (const x of all) { r.set(x, p); p += x.length; }
  return r;
}
const col = (i: number): string => (i >= 26 ? col(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

export function makeXlsx(rows: unknown[][]): Uint8Array {
  const sheet = rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => v == null || v === '' ? '' : typeof v === 'number' ? `<c r="${col(x)}${y + 1}"><v>${v}</v></c>` : `<c r="${col(x)}${y + 1}" t="inlineStr"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`).join('')}</row>`).join('');
  const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006';
  return zip([
    ['[Content_Types].xml', `${X}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`],
    ['_rels/.rels', `${X}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${X}<workbook xmlns="${M}" xmlns:r="${R}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${X}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`],
    ['xl/worksheets/sheet1.xml', `${X}<worksheet xmlns="${M}"><sheetData>${sheet}</sheetData></worksheet>`],
  ]);
}
export function download(name: string, rows: unknown[][]) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([makeXlsx(rows) as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = `${name}.xlsx`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function unzip(b: Uint8Array): Promise<(name: string) => Promise<string | null>> {
  const v = new DataView(b.buffer, b.byteOffset, b.length); let e = b.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('This is not an Excel file');
  const files = new Map<string, [number, number, number]>(); let p = v.getUint32(e + 16, true);
  for (let i = v.getUint16(e + 10, true); i > 0; i--) {
    const n = v.getUint16(p + 28, true);
    files.set(dec.decode(b.subarray(p + 46, p + 46 + n)), [v.getUint32(p + 42, true), v.getUint32(p + 20, true), v.getUint16(p + 10, true)]);
    p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return async (name) => {
    const f = files.get(name); if (!f) return null;
    const s = f[0] + 30 + v.getUint16(f[0] + 26, true) + v.getUint16(f[0] + 28, true), raw = b.subarray(s, s + f[1]);
    return f[2] === 0 ? dec.decode(raw) : new Response(new Blob([raw as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  };
}
export function parseCsv(text: string): string[][] {
  text = text.replace(/^\ufeff/, '');
  const first = text.split('\n', 1)[0], sep = [';', '\t', ','].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
export async function readTable(file: File): Promise<string[][]> {
  if (!/\.xlsx$/i.test(file.name)) return parseCsv(await file.text());
  const read = await unzip(new Uint8Array(await file.arrayBuffer())), xml = (s: string) => new DOMParser().parseFromString(s, 'application/xml');
  const text = (el: Element) => [...el.getElementsByTagName('t')].filter((x) => x.parentElement?.tagName !== 'rPh').map((x) => x.textContent ?? '').join('');
  const ss = await read('xl/sharedStrings.xml'), shared = ss ? [...xml(ss).getElementsByTagName('si')].map(text) : [];
  const rels = await read('xl/_rels/workbook.xml.rels'), wb = await read('xl/workbook.xml');
  const rid = wb && xml(wb).getElementsByTagName('sheet')[0]?.getAttribute('r:id'), target = rels && [...xml(rels).getElementsByTagName('Relationship')].find((r) => r.getAttribute('Id') === rid)?.getAttribute('Target');
  const sheet = await read(target ? (target.startsWith('/') ? target.slice(1) : `xl/${target}`) : 'xl/worksheets/sheet1.xml');
  if (!sheet) throw new Error('This Excel file has no sheet');
  return [...xml(sheet).getElementsByTagName('row')].map((r) => {
    const out: string[] = [];
    for (const c of r.getElementsByTagName('c')) {
      const ref = (c.getAttribute('r') ?? '').replace(/\d/g, ''), x = ref ? [...ref].reduce((a, l) => a * 26 + l.charCodeAt(0) - 64, 0) - 1 : out.length, t = c.getAttribute('t'), v = c.getElementsByTagName('v')[0]?.textContent ?? '';
      while (out.length < x) out.push('');
      out[x] = t === 's' ? shared[Number(v)] ?? '' : t === 'inlineStr' ? text(c) : /e\+/i.test(v) ? String(Number(v)) : v;
    }
    return out;
  }).filter((r) => r.some((x) => x.trim()));
}
