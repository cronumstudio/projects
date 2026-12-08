/**
 * The file read away from the page (converters.js), so a big schedule doesn't freeze it. Takes
 * { source, file, words } and answers { ok: true, result } or { ok: false, code }, the code of an
 * ImportError (import.errors.*), or not_xml for anything else.
 */
import { CONVERTERS } from './converters.js';
import { ImportError } from './tree.js';

self.onmessage = async ({ data }) => {
  try {
    const result = await CONVERTERS[data.source](data.file, { fileName: data.file.name, words: data.words });
    self.postMessage({ ok: true, result });
  } catch (err) {
    self.postMessage({ ok: false, code: err instanceof ImportError ? err.code : 'not_xml' });
  }
};
