/**
 * A text table, CSV or tab-separated, from its bytes to rows of cells. Pure, for a Worker and the
 * tests.
 *
 *   readCsv(bytes) → { delimiter, rows: string[][] }
 *
 * - The encoding: a byte order mark says it (UTF-8, UTF-16 little or big endian); without one,
 *   UTF-8 when the bytes are valid UTF-8, else Windows-1252, which is what Excel on Windows writes
 *   when it saves "CSV".
 * - The delimiter: a first line "sep=;" says it (Excel writes it and reads it); without one, the one
 *   of comma, semicolon and tab that splits the first lines into the same number of cells most
 *   often, more than one. Excel in many European languages writes semicolons.
 * - Cells as RFC 4180 has them: in quotes or not, "" for a quote inside quotes, line breaks inside
 *   quotes kept. A line ends with CRLF, LF or CR.
 */

const DELIMITERS = [',', ';', '\t'];

/** The text of a file's bytes, by its byte order mark, else UTF-8, else Windows-1252. */
export function decodeText(bytes) {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** The rows of `text` split by `delimiter`, at most `limit` of them. */
export function parseCsv(text, delimiter = ',', limit = Infinity) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  const endRow = () => {
    row.push(cell);
    cell = '';
    rows.push(row);
    row = [];
  };
  while (i < text.length && rows.length < limit) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else {
        cell += c;
      }
      i += 1;
      continue;
    }
    if (c === '"' && cell.trim() === '') {
      cell = '';
      quoted = true;
    } else if (c === delimiter) {
      row.push(cell);
      cell = '';
    } else if (c === '\r' || c === '\n') {
      endRow();
      if (c === '\r' && text[i + 1] === '\n') i += 1;
    } else {
      cell += c;
    }
    i += 1;
  }
  if (rows.length < limit && (cell !== '' || row.length)) endRow();
  return rows;
}

/** The delimiter of `text`: the one that cuts its first lines alike most often (comma when none does). */
export function guessDelimiter(text) {
  const sample = text.slice(0, 64 * 1024);
  let best = { delimiter: ',', score: 0, width: 0 };
  for (const delimiter of DELIMITERS) {
    const widths = parseCsv(sample, delimiter, 30).filter((row) => row.some((cell) => cell.trim())).map((row) => row.length);
    const tally = new Map();
    for (const width of widths) if (width > 1) tally.set(width, (tally.get(width) ?? 0) + 1);
    for (const [width, score] of tally) {
      if (score > best.score || (score === best.score && width > best.width)) best = { delimiter, score, width };
    }
  }
  return best.delimiter;
}

/** A CSV file's rows, with the delimiter it was read with. */
export function readCsv(bytes) {
  let text = decodeText(bytes);
  let delimiter = null;
  const sep = /^﻿?sep=(.)\r?\n/i.exec(text);
  if (sep) {
    delimiter = sep[1];
    text = text.slice(sep[0].length);
  }
  delimiter ??= guessDelimiter(text);
  const rows = parseCsv(text.replace(/^﻿/, ''), delimiter);
  while (rows.length && rows.at(-1).every((cell) => !cell.trim())) rows.pop();
  return { delimiter, rows };
}
