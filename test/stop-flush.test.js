/**
 * Stopping Projects (a deploy restarts Work) sends the notices it was grouping first: they used to
 * be lost. The host waits for what the stop returns (suite-core 0.220.0).
 *
 *   node --test test/stop-flush.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const MODULE = fileURLToPath(new URL('../server/module.js', import.meta.url));

test('stopping sends the grouped notices first, and says when they are out', () => {
  const module = fs.readFileSync(MODULE, 'utf8');
  assert.match(module, /import \{ startNotices, flushNotices \} from '\.\/notices\.js';/);
  const start = module.slice(module.indexOf('function start('), module.indexOf('\n}\n', module.indexOf('function start(')));
  assert.match(start, /return \(\) => \{[\s\S]*stopNotices\(\);\s*return flushNotices\(\)\.catch\(/);
});
