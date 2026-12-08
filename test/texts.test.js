/**
 * Projects' texts are written as every module of Cronum Work writes them (suite-core
 * docs/web-kit.md): the language's own quotes, ’ and ›, and no key
 * that copies what the kit already says, or says one of the kit's words otherwise. A key that only
 * looks like the kit's is listed here with why.
 *
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { appChecks } from '../server/suite/tools/i18n.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Keys that say what a word of the kit says, kept on purpose. */
const KIT_ALLOW = [
  // A task's «When» section: the same word as the kit's field it happens to match, another thing.
  { key: 'detail.when', why: 'same word, another thing' },
];

test('the catalogs use the kit\'s words and its typography', () => {
  const checks = appChecks(ROOT, { kitWords: true, kitOverrides: true, kitAllow: KIT_ALLOW, typography: true });
  for (const { name, problems } of checks.slice(-2)) assert.deepEqual(problems, [], name);
});
