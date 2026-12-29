// A minimal .xlsx reader: every sheet as rows of strings. The counterpart of
// xlsx.js (the writer), with the same single dependency. Values only — a
// formula reads as its last saved result, and dates read as Excel's day number.

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unescapeXml(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return NAMED[e] ?? m;
  });
}

/** Elements named `tag` (any namespace prefix) → [{ attrs, inner }]. */
function elements(xml, tag) {
  const re = new RegExp(`<(?:\\w+:)?${tag}((?:\\s[^>]*?)?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${tag}>)`, 'g');
  return [...xml.matchAll(re)].map(m => ({ attrs: m[1] || '', inner: m[2] || '' }));
}
function attr(attrs, name) {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs);
  return m ? unescapeXml(m[1]) : '';
}
/** Text of a string item: its runs joined, phonetic guides left out. */
function textOf(xml) {
  const clean = xml.replace(/<(?:\w+:)?rPh[\s>][\s\S]*?<\/(?:\w+:)?rPh>/g, '');
  return elements(clean, 't').map(t => unescapeXml(t.inner)).join('');
}

/** 'C12' → { row: 11, col: 2 } */
function parseRef(ref) {
  const m = /^\$?([A-Z]+)\$?(\d+)/.exec(ref);
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]) col = col * 26 + ch.charCodeAt(0) - 64;
  return { row: Number(m[2]) - 1, col: col - 1 };
}

function parseSheet(xml, shared, linkTargets) {
  const rows = [];
  let nextRow = 0;
  for (const r of elements(xml, 'row')) {
    const rowIdx = attr(r.attrs, 'r') ? Number(attr(r.attrs, 'r')) - 1 : nextRow;
    nextRow = rowIdx + 1;
    const cells = [];
    let nextCol = 0;
    for (const c of elements(r.inner, 'c')) {
      const col = parseRef(attr(c.attrs, 'r'))?.col ?? nextCol;
      nextCol = col + 1;
      const type = attr(c.attrs, 't');
      const v = unescapeXml(elements(c.inner, 'v')[0]?.inner || '');
      cells[col] = type === 's' ? (shared[Number(v)] ?? '')
        : type === 'inlineStr' ? textOf(c.inner)
          : type === 'b' ? (v === '1' ? 'TRUE' : 'FALSE')
            : type === 'e' ? '' : v;
    }
    rows[rowIdx] = Array.from(cells, x => x ?? '');
  }
  // A cell reading "Watch" that links somewhere is worth more as the address.
  const links = {};
  for (const h of elements(xml, 'hyperlink')) {
    const at = parseRef(attr(h.attrs, 'ref'));
    const url = linkTargets.get(attr(h.attrs, '(?:\\w+:)id'));
    if (at && url) links[`${at.row}:${at.col}`] = url;
  }
  return { rows: Array.from(rows, x => x ?? []), links };
}

function relTargets(xml) {
  return new Map(elements(xml || '', 'Relationship').map(r => [attr(r.attrs, 'Id'), attr(r.attrs, 'Target')]));
}

/** ArrayBuffer / Uint8Array → [{ name, rows: string[][], links: { 'row:col': url } }] */
export async function readXlsx(data) {
  const { default: JSZip } = await import('jszip');
  let zip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new Error('That file couldn’t be opened as an Excel workbook. If it has a password, remove it and try again.');
  }
  const read = path => zip.file(path)?.async('string');
  const workbook = await read('xl/workbook.xml');
  if (!workbook) throw new Error('That file isn’t an Excel workbook (.xlsx).');
  const rels = relTargets(await read('xl/_rels/workbook.xml.rels'));
  const shared = elements((await read('xl/sharedStrings.xml')) || '', 'si').map(si => textOf(si.inner));

  const sheets = [];
  for (const s of elements(workbook, 'sheet')) {
    const target = rels.get(attr(s.attrs, '(?:\\w+:)id')) || '';
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    const xml = await read(path);
    if (!xml) continue; // a chart sheet
    const sheetRels = await read(path.replace(/([^/]+)$/, '_rels/$1.rels'));
    sheets.push({ name: attr(s.attrs, 'name'), ...parseSheet(xml, shared, relTargets(sheetRels)) });
  }
  return sheets;
}

/** CSV / TSV text → rows, honouring quoted commas and line breaks. */
export function readDelimited(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const delim = src.split(/\r?\n/, 1)[0].includes('\t') ? '\t' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows;
}
