/**
 * A field of Projects' forms is the kit's (util.js field): its label tied to the control with
 * `for`, the note in a `small` under it, and over a group (a colour palette) a span with the
 * measure of a label, the class the kit gives it. In the kit's fake DOM (fake-page.mjs).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installPage } from './fake-page.mjs';

installPage();
const { el, field } = await import('../public/js/util.js');

test('over a control: a label tied with `for`, and the note under it as a small', () => {
  const input = el('input', { type: 'date' });
  const node = field('Starts', input, 'Its first day');
  const [label, control, note] = node.children;
  assert.equal(node.getAttribute('class'), 'kit-field');
  assert.equal(label.tagName, 'LABEL');
  assert.equal(label.getAttribute('for'), input.id);
  assert.equal(control, input);
  assert.equal(note.tagName, 'SMALL');
  assert.equal(note.textContent, 'Its first day');
  assert.equal(input.getAttribute('aria-describedby'), `${input.id}-hint`);
});

test('over a group: a span with the kit’s class, once, and the group keeps no id', () => {
  const palette = el('div', { class: 'palette' });
  const node = field('Colour', palette);
  const [label] = node.children;
  assert.equal(label.tagName, 'SPAN');
  assert.equal(label.getAttribute('class'), 'kit-field__label');
  assert.equal(label.textContent, 'Colour');
  assert.equal(palette.hasAttribute('id'), false);
  assert.equal(node.children.length, 2, 'no note without one');
});
