/**
 * A project's colour and icon are the kit's, the same as in every module, and its states in
 * words read: the vivid state colours stay for bars,
 * dots and borders, and what is written in a state takes the kit's tokens, which suite-core's
 * web-kit.test.js measures on the page, a panel and their soft ground, light and dark.
 *
 *   node --test test/palette.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import '../server/suite/tools/web-resolve.mjs';

const read = (...parts) => fs.readFileSync(new URL(`../${parts.join('/')}`, import.meta.url), 'utf8');
const { KIT_COLORS } = await import('../server/suite/web/palette.js');
const { COLORS, LEFT_OUT } = await import('../public/js/palette.js');

test('the colours offered are the kit\'s, teal first, without those close to the accent and the states', () => {
  const kit = KIT_COLORS.map((c) => c.hex);
  assert.ok(COLORS.every((c) => kit.includes(c)), 'none of its own');
  assert.equal(COLORS[0], '#0e7c86', 'teal, the colour a project gets when none is given');
  assert.equal(COLORS.length, KIT_COLORS.length - LEFT_OUT.length);
  assert.ok(LEFT_OUT.every((name) => KIT_COLORS.some((c) => c.name === name)), 'names the kit has');
  // The server's default is one of them.
  assert.match(read('server', 'api.js'), /color: color\(body\.color, '#0e7c86'\)/);
});

test('the project dialog takes the kit\'s pickers: no palette or icon list of its own', () => {
  const modals = read('public', 'js', 'modals.js');
  assert.match(modals, /import \{ colorPicker, iconPicker \} from '\.\.\/suite\/pickers\.js';/);
  assert.match(modals, /iconPicker\(\{ value: project\?\.icon \|\| '📁'.*typed: true/);
  assert.match(modals, /colorPicker\(\{\s*value: project\?\.color \|\| COLORS\[0\].*except: LEFT_OUT/);
  assert.doesNotMatch(modals, /const ICONS =|icons__item/);
  assert.doesNotMatch(read('public', 'css', 'styles.css'), /\.icons__item|\.field--icon/);
});

test('a state in words takes the kit\'s tokens; the vivid ones only paint bars, dots and borders', () => {
  const css = read('public', 'css', 'styles.css') + read('public', 'css', 'shared.css');
  // A milestone's diamond is a mark, not words: it keeps its state's colour.
  const words = css.replace(/^\.milestones__diamond \{[^}]*\}$/m, '');
  assert.doesNotMatch(words, /(?:^|[;{\s])color:\s*var\(--state-(?:overdue|at-risk|blocked|color)[,)]/m,
    'no text in a vivid state colour');
  const root = /^:root \{([\s\S]*?)\n\}/m.exec(read('public', 'css', 'styles.css'))[1];
  assert.match(root, /--state-overdue-text: var\(--kit-danger\);/);
  assert.match(root, /--state-at-risk-text: var\(--kit-warn\);/);
  assert.match(root, /--state-blocked-text: var\(--kit-color-violet\);/);
  assert.match(root, /--state-overdue-soft: var\(--kit-danger-soft\);/);
  assert.match(root, /--state-at-risk-soft: var\(--kit-warn-soft\);/);
  // The task's state in its row and in its detail, in words.
  assert.match(css, /\.task__state \{ color: var\(--state-text, var\(--kit-muted\)\);/);
  assert.match(read('public', 'js', 'views.js'), /'--kit-chip': 'var\(--state-text\)'/);
});
