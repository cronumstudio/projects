/**
 * The Gantt's linking handles sit outside their bar, with a mouse as with a finger. Over the
 * bar's edges they covered the strip that stretches it (gantt.js, GRIP): pressing there always
 * pulled a link, and a bar's length couldn't be changed by dragging its ends.
 *
 * Read from the style sheet, as a browser places them: absolutely, from the bar's padding box (the
 * bar has a 1 px border), each handle a border box with a 2 px border, and its invisible ring
 * (::after) placed from the handle's padding box.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CSS = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'css', 'styles.css'), 'utf8',
);

/** The style sheet without its @media blocks: the rules a mouse gets. */
function outsideMedia(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const at = css.indexOf('@media', i);
    if (at === -1) { out += css.slice(i); break; }
    out += css.slice(i, at);
    let depth = 0;
    let j = css.indexOf('{', at);
    for (; j < css.length; j++) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}' && --depth === 0) break;
    }
    i = j + 1;
  }
  return out.replace(/\/\*[\s\S]*?\*\//g, '');
}

const RULES = outsideMedia(CSS);
/** The px value of `property` in the rule for exactly `selector`. */
function px(selector, property) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = RULES.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(rule, `a rule for ${selector}`);
  const value = rule[1].match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*(-?[\\d.]+)px`));
  assert.ok(value, `${property} in ${selector}`);
  return Number(value[1]);
}

const BAR_BORDER = 1;
const HANDLE_BORDER = 2;

test('with a mouse, a handle and its ring stay outside the bar, short of its edge', () => {
  const size = px('.gantt__handle', 'width');
  for (const [edge, side, ringSide] of [['start', 'left', 'right'], ['end', 'right', 'left']]) {
    // How far out from the bar's outer edge the handle's inner side is.
    const offset = -px(`.gantt__handle--${edge}`, side);
    const handleGap = offset - size - BAR_BORDER;
    assert.ok(handleGap >= 3, `the ${edge} handle is ${handleGap} px out of the bar`);
    // Its ring reaches back towards the bar from inside the handle's border, and stops short.
    const ring = -px(`.gantt__handle--${edge}::after`, ringSide);
    const ringGap = handleGap + HANDLE_BORDER - ring;
    assert.ok(ringGap >= 1, `the ${edge} handle's ring is ${ringGap} px out of the bar`);
  }
});

test('a handle grows on hover from its bar\'s side outwards, so not into the bar', () => {
  assert.match(RULES, /\.gantt__handle:hover\s*\{[^}]*transform:\s*scale\(/);
  const end = RULES.match(/\.gantt__handle--end\s*\{[^}]*transform-origin:\s*(-?[\d.]+)px/);
  const start = RULES.match(/\.gantt__handle--start\s*\{[^}]*transform-origin:\s*calc\(100% \+ ([\d.]+)px\)/);
  assert.ok(end && start, 'both handles name where they grow from');
  // The origin is the ring's inner edge or further out: growing never moves it inwards.
  const size = px('.gantt__handle', 'width');
  for (const [edge, side, origin] of [['end', 'right', -Number(end[1])], ['start', 'left', -Number(start[1])]]) {
    const handleGap = -px(`.gantt__handle--${edge}`, side) - size - BAR_BORDER;
    assert.ok(handleGap + origin >= 1, `the ${edge} handle grows from ${handleGap + origin} px out of the bar`);
  }
});
