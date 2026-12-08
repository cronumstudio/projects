/**
 * What Settings say of Projects from keys of its catalog, which the kit draws: the instruction
 * people paste into an assistant and what to say to it under it (public/js/standing.js), which the
 * host also lists for every module (server/module.js), and what Projects is, under About
 * (public/js/settings.js ABOUT). The keys as they have always been, and the instruction's words in
 * every language byte for byte: a change of these texts on purpose changes the fingerprints here.
 *
 *   node --import ./server/suite/tools/web-resolve.mjs --test test/standing-texts.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installFakeDom } from '../server/suite/test/fake-dom.js';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';
import { STANDING, STANDING_MORE, SITE } from '../public/js/standing.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
const EXAMPLES = ['newProject', 'morning', 'status', 'blocked', 'delay', 'agent'];

/** A text's length and its FNV-1a hash (32 bits): any byte changed changes it. */
function fingerprint(text) {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${text.length}:${hash}`;
}

/** Per language: the instruction, then what goes under it, each line after the other. */
const PRINTS = {
  en: ['417:889059174', '546:94503317'],
  es: ['445:1147060028', '580:327816430'],
  fr: ['455:2367837863', '664:3480995564'],
  de: ['472:1584931953', '601:165933894'],
  it: ['438:1240754097', '611:2323481823'],
};

test('the instruction, what goes under it and the website are the ones Projects has always declared', () => {
  assert.equal(STANDING, 'settings.standing.text');
  assert.deepEqual(STANDING_MORE, [
    'settings.standing.examplesTitle',
    ...EXAMPLES.map((k) => [`settings.standing.examples.${k}`, `settings.standing.examples.${k}Ask`]),
  ]);
  assert.equal(SITE, 'https://cronumstudio.com/work/projects/');
});

test('their words in every language are what people have always copied, byte for byte', () => {
  for (const [lang, [instruction, more]] of Object.entries(PRINTS)) {
    const words = catalogs[lang];
    assert.equal(fingerprint(words[STANDING]), instruction, `${lang}: the instruction`);
    assert.equal(fingerprint(STANDING_MORE.flat().map((key) => words[key]).join('\n')), more, `${lang}: what goes under it`);
  }
});

test('what Projects is, under About: the paragraph and the tips it always had, with their words in every language', async () => {
  installFakeDom();
  globalThis.window = globalThis;
  const { ABOUT } = await import('../public/js/settings.js');
  assert.deepEqual(ABOUT, {
    text: 'about.blurb',
    tips: ['about.tips.install', 'about.tips.drag', 'about.tips.connector', 'about.tips.notices'],
  });
  for (const [lang, words] of Object.entries(catalogs)) {
    for (const key of [ABOUT.text, ...ABOUT.tips]) assert.ok(words[key], `${lang}: ${key}`);
  }
});
