/**
 * What the installation is (/api/auth/config: the largest file, whether it is Cronum Work), asked
 * the first time Settings, a file attached or a Settings section asked from the address need it
 * (store.js needConfig), not on every start. Checked on the store with
 * the API answered here; no browser runs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(ROOT, 'public', 'js', file), 'utf8');

const inert = () => ({
  append() {}, remove() {}, setAttribute() {}, addEventListener() {}, appendChild() {},
  style: { setProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
});
globalThis.document ??= { querySelector: () => null, createElement: inert, createTextNode: inert, body: inert() };

const calls = [];
let answer = { status: 500, data: { error: 'boom' } };
let held = null;
globalThis.fetch = async (url, { method = 'GET' } = {}) => {
  calls.push(`${method} ${url}`);
  if (held) await held;
  return { ok: answer.status < 400, status: answer.status, json: async () => answer.data };
};

const { state, needConfig } = await import('../public/js/store.js');
const asked = () => calls.filter((c) => c === 'GET /api/auth/config').length;

test('asked once, by the first that needs it, however many ask meanwhile; without an answer, asked again next time', async () => {
  assert.equal(await needConfig(), undefined, 'a server failing: nothing, as before it answered');
  assert.equal(asked(), 1);
  let release;
  held = new Promise((resolve) => { release = resolve; });
  answer = { status: 200, data: { provider: 'local', uploadLimitMb: 25, app: { host: true } } };
  const both = Promise.all([needConfig(), needConfig()]);
  release();
  held = null;
  const [first, second] = await both;
  assert.deepEqual(first, { provider: 'local', uploadLimitMb: 25, app: { host: true } });
  assert.equal(second, first);
  assert.equal(state.authConfig, first);
  assert.equal(asked(), 2, 'one more question for both');
  assert.equal(await needConfig(), first);
  assert.equal(asked(), 2, 'answered: never asked again');
});

test('the start doesn\'t ask it: Settings, a file and a Settings section asked from the address do', () => {
  const main = read('main.js');
  const load = main.slice(main.indexOf('function loadConfig()'), main.indexOf('async function enterApp()'));
  assert.doesNotMatch(load, /API\.config\(\)/, 'not with the start');
  assert.match(load, /API\.noticesConfig\(\)/, 'the notices\' word still is');
  assert.match(main, /await Promise\.all\(\[import\('\.\/settings\.js'\), needConfig\(\)\]\)/);
  // A section asked for opens once the frame is drawn and the installation is known (the kit's askedSettings).
  const asks = main.slice(main.indexOf('const asked = askedSettings({'), main.indexOf('function readAskedSettings()'));
  assert.match(asks, /if \(!frame\(\)\) return false;\s*if \(state\.authConfig\) return true;[\s\S]*needConfig\(\)\.then\(\(config\) => \{ if \(config\) asked\.open\(\); \}\);\s*return false;/);
  assert.match(read('attachments.js'), /maxBytes: async \(\) => uploadLimit\(await needConfig\(\)\)/, 'read when the files go up (the kit\'s maxBytes)');
});
