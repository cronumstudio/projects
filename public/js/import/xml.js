/**
 * A small XML reader for the files other apps export (Microsoft Project's MSPDI first), in plain
 * JavaScript: it runs in a Worker, which has no DOMParser, and in Node for the tests. It reads
 * elements, attributes, text, CDATA and the five named entities and numeric ones; it skips the
 * declaration, comments, processing instructions and a DOCTYPE (never expanding what one
 * declares, so a file can't make it read another or grow without end). Namespace prefixes are
 * dropped from names: MSPDI writes its own namespace as the default one.
 *
 *   parseXml('<a x="1"><b>hi</b></a>') → { name: 'a', attrs: { x: '1' }, children: [{ name: 'b', … text: 'hi' }], text: '' }
 *
 * A file that isn't well-formed throws an XmlError, with where it stopped.
 */

export class XmlError extends Error {
  constructor(message, offset) {
    super(`${message} at ${offset}`);
    this.name = 'XmlError';
    this.offset = offset;
  }
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Text with its entities turned into the characters they stand for; an unknown one stays as written. */
export function decode(text) {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[body] ?? whole;
  });
}

const local = (name) => name.slice(name.indexOf(':') + 1);
const ATTR = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

/** The tree of an XML document: its root element. */
export function parseXml(source) {
  const text = String(source).replace(/^﻿/, '');
  const root = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt === -1) {
      stack.at(-1).text += decode(text.slice(i));
      break;
    }
    if (lt > i) stack.at(-1).text += decode(text.slice(i, lt));
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end === -1) throw new XmlError('Unclosed comment', lt);
      i = end + 3;
    } else if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      if (end === -1) throw new XmlError('Unclosed CDATA', lt);
      stack.at(-1).text += text.slice(lt + 9, end);
      i = end + 3;
    } else if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt + 2);
      if (end === -1) throw new XmlError('Unclosed declaration', lt);
      i = end + 2;
    } else if (text.startsWith('<!', lt)) {
      // A DOCTYPE, with its internal subset in brackets if it has one: skipped whole, never read.
      let depth = 0;
      let j = lt + 2;
      for (; j < n; j += 1) {
        const c = text[j];
        if (c === '[') depth += 1;
        else if (c === ']') depth -= 1;
        else if (c === '>' && depth <= 0) break;
      }
      if (j >= n) throw new XmlError('Unclosed DOCTYPE', lt);
      i = j + 1;
    } else if (text[lt + 1] === '/') {
      const end = text.indexOf('>', lt);
      if (end === -1) throw new XmlError('Unclosed end tag', lt);
      const name = local(text.slice(lt + 2, end).trim());
      const open = stack.pop();
      if (!open || open === root || open.name !== name) throw new XmlError(`Unexpected </${name}>`, lt);
      i = end + 1;
    } else {
      // A start tag: its end is the first > outside quotes.
      let j = lt + 1;
      let quote = null;
      for (; j < n; j += 1) {
        const c = text[j];
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '>') break;
      }
      if (j >= n) throw new XmlError('Unclosed tag', lt);
      let inner = text.slice(lt + 1, j);
      const selfClosing = inner.endsWith('/');
      if (selfClosing) inner = inner.slice(0, -1);
      const space = inner.search(/\s/);
      const rawName = space === -1 ? inner : inner.slice(0, space);
      if (!rawName) throw new XmlError('Empty tag', lt);
      const attrs = {};
      if (space !== -1) {
        for (const m of inner.slice(space).matchAll(ATTR)) attrs[local(m[1])] = decode(m[3] ?? m[4] ?? '');
      }
      const element = { name: local(rawName), attrs, children: [], text: '' };
      stack.at(-1).children.push(element);
      if (!selfClosing) stack.push(element);
      i = j + 1;
    }
  }
  if (stack.length > 1) throw new XmlError(`Unclosed <${stack.at(-1).name}>`, n);
  const top = root.children[0];
  if (!top) throw new XmlError('No root element', 0);
  return top;
}

/** The first child of `node` named `name`, or null. */
export const child = (node, name) => node?.children.find((c) => c.name === name) ?? null;
/** Every child of `node` named `name`. */
export const childrenOf = (node, name) => node?.children.filter((c) => c.name === name) ?? [];
/** The trimmed text of the first child named `name`, or null when there is none or it is empty. */
export function textOf(node, name) {
  const value = child(node, name)?.text.trim();
  return value ? value : null;
}
