/**
 * What the start loads: the files main.js imports, and theirs, before
 * anything is drawn. The kit's share dialog (suite share.js, with its people.js) comes when it
 * first opens, so it is not among them.
 *
 *   npm test (node --test test/start-graph.test.js for this alone)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(ROOT, 'public');
const KIT = join(ROOT, 'server', 'suite', 'web');
/** Where Projects opens the kit's share dialog: loaded with the start, the dialog's code not. */
const OPENER = 'public/js/modals.js';

/** The static imports of a file (not `import()`), with comments left out. */
function imports(file) {
  const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
  return [...code.matchAll(/(?:^|[;}\n])\s*(?:import|export)\s+(?:[^'"`;()]*?\sfrom\s*)?['"]([^'"]+)['"]/g)].map((m) => m[1]);
}

/** The page's /suite/x.js is the kit's server/suite/web/x.js. */
function where(from, spec) {
  const path = resolve(dirname(from), spec);
  const served = relative(PUBLIC, path).replace(/\\/g, '/');
  return served.startsWith('suite/') ? join(KIT, served.slice('suite/'.length)) : path;
}

function startGraph(entry) {
  const seen = new Set();
  const stack = [join(PUBLIC, 'js', entry)];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of imports(file)) stack.push(where(file, spec));
  }
  return [...seen].map((file) => relative(ROOT, file).replace(/\\/g, '/'));
}

test('the share dialog\'s code is not loaded with the start: it comes when the dialog opens', () => {
  for (const entry of ['main.js', 'boot.js']) {
    const graph = startGraph(entry);
    assert.ok(graph.includes('public/js/dialogs.js') || graph.includes('public/js/main.js'), graph.join('\n'));
    assert.ok(graph.includes('server/suite/web/ui.js'), 'the walk reaches the kit');
    for (const lazy of ['server/suite/web/share.js', 'server/suite/web/people.js']) assert.ok(!graph.includes(lazy), `${entry} loads ${lazy}`);
  }
});
