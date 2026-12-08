/**
 * Excel's .xlsx (Office Open XML), read with no dependencies: a zip (zip.js) of XML parts read
 * with xml.js, since a Worker has no DOMParser. What a schedule needs of it: every sheet's cells as
 * text, in their places, and the levels a sheet can show without a column for them.
 *
 *   await readXlsx(bytes) → [{ name, rows: string[][], outline: number[], indent: number[][] }]
 *
 * - The workbook part comes from the package's relationships (xl/workbook.xml when they don't
 *   say), its sheets in the workbook's order, the hidden ones left out unless all are.
 * - A cell's text: a shared string (rich text runs joined), an inline string, a formula's cached
 *   value, TRUE or FALSE; an error is empty. Excel's _xHHHH_ escapes are decoded.
 * - A number in a date format (the built-in 14–17, 22, 27–36, 50–58, or one of the workbook's own
 *   with a day, month or year outside quotes and brackets) is a day, YYYY-MM-DD: counted from
 *   1900 with Excel's 29 February 1900, or from 1904 when the workbook says so. A number in a
 *   percent format comes as "45%"; any other as its digits.
 * - `outline` is each row's outline level (Excel's grouping) and `indent` each cell's indent, by
 *   row and column: a sheet exported with its tasks grouped or indented keeps its tree in them.
 */
import { readZip } from './zip.js';
import { parseXml, child, childrenOf } from './xml.js';

const DATE_FORMATS = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const PERCENT_FORMATS = new Set([9, 10]);
const MAX_ROWS = 100000;
const MAX_COLUMNS = 200;

/** A sheet with more rows than any schedule, or a workbook that isn't one: the page says which (import.errors.*). */
export class XlsxError extends Error {
  constructor(code) {
    super(code);
    this.name = 'XlsxError';
    this.code = code;
  }
}

/** Excel's escapes of characters XML can't hold (_x000D_), decoded. */
const unescape = (text) => text.replace(/_x([0-9A-Fa-f]{4})_/g, (whole, hex) => String.fromCharCode(parseInt(hex, 16)));

/** The text of a <si> or <is>: its <t>, or its runs' <t> joined; phonetic runs left out. */
function richText(node) {
  if (!node) return '';
  const own = child(node, 't');
  if (own) return unescape(own.text);
  return childrenOf(node, 'r').map((run) => unescape(child(run, 't')?.text ?? '')).join('');
}

/** A path inside the package from a relationship's Target, relative to the part at `from`. */
function resolve(from, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = from.split('/').slice(0, -1);
  for (const piece of target.split('/')) {
    if (piece === '..') parts.pop();
    else if (piece !== '.') parts.push(piece);
  }
  return parts.join('/');
}

/** The relationships of the part at `path`: Id → { target, type }. */
async function relationsOf(zip, path) {
  const slash = path.lastIndexOf('/');
  const rels = `${path.slice(0, slash + 1)}_rels/${path.slice(slash + 1)}.rels`;
  const text = await zip.text(rels);
  const map = new Map();
  if (!text) return map;
  for (const r of childrenOf(parseXml(text), 'Relationship')) {
    if (r.attrs.Id && r.attrs.Target && r.attrs.TargetMode !== 'External') {
      map.set(r.attrs.Id, { target: resolve(path, r.attrs.Target), type: r.attrs.Type ?? '' });
    }
  }
  return map;
}

/** Whether a number format of the workbook's own shows a date: a day, month or year in it, not in quotes or brackets. */
function isDateCode(code) {
  const bare = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '').replace(/_./g, '').replace(/\*./g, '');
  if (/^general$/i.test(bare.trim())) return false;
  return /[dy]/i.test(bare) || (/m/i.test(bare) && !/[hs]/i.test(bare));
}

/** Each cell style's number format kind ('date', 'percent' or null) and indent, by the style's index. */
function stylesOf(text) {
  if (!text) return [];
  const root = parseXml(text);
  const own = new Map(childrenOf(child(root, 'numFmts'), 'numFmt').map((f) => [Number(f.attrs.numFmtId), f.attrs.formatCode ?? '']));
  return childrenOf(child(root, 'cellXfs'), 'xf').map((xf) => {
    const id = Number(xf.attrs.numFmtId ?? 0);
    const code = own.get(id);
    let kind = null;
    if (code != null) kind = isDateCode(code) ? 'date' : code.includes('%') ? 'percent' : null;
    else if (DATE_FORMATS.has(id)) kind = 'date';
    else if (PERCENT_FORMATS.has(id)) kind = 'percent';
    return { kind, indent: Number(child(xf, 'alignment')?.attrs.indent ?? 0) || 0 };
  });
}

/** The day of an Excel serial number. */
export function dayOfSerial(serial, date1904 = false) {
  const days = Math.floor(serial + 1e-9);
  // Excel counts a 29 February 1900 that never was: serial 60, and every serial after it is a day ahead.
  const n = date1904 ? days + 1462 : days < 60 ? days + 1 : days;
  return new Date(Date.UTC(1899, 11, 30) + n * 86400000).toISOString().slice(0, 10);
}

/** The column index (0 for A) of a cell reference like "BC12". */
function columnOf(ref) {
  let n = 0;
  for (const c of ref) {
    const code = c.charCodeAt(0);
    if (code < 65 || code > 90) break;
    n = n * 26 + (code - 64);
  }
  return n - 1;
}

/** A number as a sheet shows it, without the float's noise (0.1 + 0.2). */
const plain = (value) => String(Number(value.toPrecision(12)));

/** One worksheet's rows of text, with its outline levels and indents. */
function sheetOf(text, strings, styles, date1904) {
  const data = child(parseXml(text), 'sheetData');
  const rows = [];
  const outline = [];
  const indent = [];
  let next = 0;
  for (const row of childrenOf(data, 'row')) {
    const r = row.attrs.r ? Number(row.attrs.r) - 1 : next;
    next = r + 1;
    if (r >= MAX_ROWS) throw new XlsxError('too_many_rows');
    const cells = [];
    const indents = [];
    let column = 0;
    for (const c of childrenOf(row, 'c')) {
      const at = c.attrs.r ? columnOf(c.attrs.r) : column;
      column = at + 1;
      if (at < 0 || at >= MAX_COLUMNS) continue;
      const style = styles[Number(c.attrs.s ?? 0)] ?? { kind: null, indent: 0 };
      const raw = child(c, 'v')?.text ?? '';
      let value = '';
      switch (c.attrs.t) {
        case 's': value = strings[Number(raw)] ?? ''; break;
        case 'inlineStr': value = richText(child(c, 'is')); break;
        case 'str': value = unescape(raw); break;
        case 'b': value = raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : ''; break;
        case 'e': value = ''; break;
        case 'd': value = raw.slice(0, 10); break;
        default: {
          const number = raw.trim() === '' ? NaN : Number(raw);
          if (!Number.isFinite(number)) value = raw;
          else if (style.kind === 'date' && number >= 1) value = dayOfSerial(number, date1904);
          else if (style.kind === 'percent') value = `${plain(number * 100)}%`;
          else value = plain(number);
        }
      }
      cells[at] = value;
      if (style.indent) indents[at] = style.indent;
    }
    rows[r] = Array.from(cells, (cell) => cell ?? '');
    outline[r] = Number(row.attrs.outlineLevel ?? 0) || 0;
    indent[r] = Array.from(indents, (n) => n ?? 0);
  }
  for (let r = 0; r < rows.length; r += 1) {
    rows[r] ??= [];
    outline[r] ??= 0;
    indent[r] ??= [];
  }
  while (rows.length && rows.at(-1).every((cell) => !cell.trim())) {
    rows.pop();
    outline.pop();
    indent.pop();
  }
  return { rows, outline, indent };
}

/** The sheets of an .xlsx file's bytes. Throws XlsxError `not_xlsx`, `too_many_rows`, or the zip's own errors. */
export async function readXlsx(bytes) {
  const zip = readZip(bytes);
  const root = await relationsOf(zip, '');
  const office = [...root.values()].find((r) => r.type.endsWith('/officeDocument'));
  const book = office?.target ?? 'xl/workbook.xml';
  const bookText = await zip.text(book);
  if (!bookText) throw new XlsxError('not_xlsx');
  const workbook = parseXml(bookText);
  const date1904 = ['1', 'true'].includes(child(workbook, 'workbookPr')?.attrs.date1904 ?? '');
  const rels = await relationsOf(zip, book);
  const parts = [...rels.values()];
  const sharedPath = parts.find((r) => r.type.endsWith('/sharedStrings'))?.target;
  const stylesPath = parts.find((r) => r.type.endsWith('/styles'))?.target;
  const sharedText = sharedPath ? await zip.text(sharedPath) : null;
  const strings = sharedText ? childrenOf(parseXml(sharedText), 'si').map(richText) : [];
  const styles = stylesOf(stylesPath ? await zip.text(stylesPath) : null);

  const listed = childrenOf(child(workbook, 'sheets'), 'sheet').map((s) => ({
    name: s.attrs.name ?? '',
    path: rels.get(s.attrs.id)?.target ?? null,
    hidden: s.attrs.state === 'hidden' || s.attrs.state === 'veryHidden',
  })).filter((s) => s.path && zip.has(s.path));
  const shown = listed.some((s) => !s.hidden) ? listed.filter((s) => !s.hidden) : listed;
  if (!shown.length) throw new XlsxError('not_xlsx');
  const sheets = [];
  for (const sheet of shown) sheets.push({ name: sheet.name, ...sheetOf(await zip.text(sheet.path), strings, styles, date1904) });
  return sheets;
}
