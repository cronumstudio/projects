/**
 * Zip archives read with no dependencies, in a Worker, a page or Node: what a spreadsheet saved as
 * .xlsx is (xlsx.js). The central directory is found from the archive's end; each entry is stored
 * or deflated, and deflate is the platform's own (DecompressionStream "deflate-raw").
 *
 *   const zip = readZip(bytes); zip.has('xl/workbook.xml'); await zip.text('xl/workbook.xml')
 *
 * It refuses what a spreadsheet doesn't need: encrypted entries, methods other than store and
 * deflate, ZIP64 and archives in parts. Each entry is inflated with two caps: the size its
 * directory declares, and `maxBytes` whatever it declares, so a small file can't grow without end.
 */

export class ZipError extends Error {
  constructor(code) {
    super(code);
    this.name = 'ZipError';
    this.code = code;
  }
}

const END = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
/** The largest an entry may grow to: far over a big schedule's sheet, under a phone's memory. */
const MAX_ENTRY_BYTES = 200 * 1024 * 1024;

/** Whether `bytes` start as a zip archive does. */
export const isZip = (bytes) => bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;

/** The archive in `bytes` (a Uint8Array): its entries' names, and each one's bytes or text when asked. */
export function readZip(bytes, { maxEntries = 10000, maxBytes = MAX_ENTRY_BYTES } = {}) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  // The end record: 22 bytes, then a comment of at most 65,535.
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at -= 1) {
    if (view.getUint32(at, true) === END) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new ZipError('not_zip');
  const disk = view.getUint16(end + 4, true);
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  const offset = view.getUint32(end + 16, true);
  if (disk !== 0 || count === 0xffff || offset === 0xffffffff) throw new ZipError('unsupported');
  if (count > maxEntries || offset + size > end) throw new ZipError('damaged');

  const entries = new Map();
  const names = new TextDecoder();
  let at = offset;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > end || view.getUint32(at, true) !== CENTRAL) throw new ZipError('damaged');
    const length = view.getUint16(at + 28, true);
    const name = names.decode(bytes.subarray(at + 46, at + 46 + length)).replace(/\\/g, '/');
    entries.set(name, {
      flags: view.getUint16(at + 8, true),
      method: view.getUint16(at + 10, true),
      packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      local: view.getUint32(at + 42, true),
    });
    at += 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }

  /** The bytes of entry `name`, or null when the archive has none. */
  async function read(name) {
    const entry = entries.get(name);
    if (!entry) return null;
    if (entry.flags & 1) throw new ZipError('encrypted');
    if (entry.size > maxBytes || entry.packed > bytes.length) throw new ZipError('too_big');
    const { local } = entry;
    if (local + 30 > bytes.length || view.getUint32(local, true) !== LOCAL) throw new ZipError('damaged');
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const packed = bytes.subarray(start, start + entry.packed);
    if (packed.length !== entry.packed) throw new ZipError('damaged');
    if (entry.method === 0) return packed;
    if (entry.method !== 8) throw new ZipError('unsupported');
    return inflate(packed, entry.size);
  }

  return {
    names: [...entries.keys()],
    has: (name) => entries.has(name),
    bytes: read,
    /** The entry as UTF-8 text, or null. */
    text: async (name) => {
      const data = await read(name);
      return data && new TextDecoder().decode(data);
    },
  };
}

/** Deflated bytes inflated, stopping at the first byte past the `size` the directory declared. */
async function inflate(packed, size) {
  const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const out = new Uint8Array(size);
  let filled = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (filled + value.length > size) throw new ZipError('damaged');
      out.set(value, filled);
      filled += value.length;
    }
  } catch (err) {
    reader.cancel().catch(() => {});
    throw err instanceof ZipError ? err : new ZipError('damaged');
  }
  if (filled !== size) throw new ZipError('damaged');
  return out;
}
