/**
 * The rules that let Cronum Work's one-document shell mount Projects in a window, beside the other
 * modules, and put it away again (main.js mount): checked on the code, since no browser runs here.
 *
 * 1. Importing main.js does nothing: no listener, timer, fetch or write on the page.
 * 2. Projects finds its own parts inside its root (`data-part`), never by id: Tasks has parts of the
 *    same name in the same document.
 * 3. Every listener on the page carries the mount's signal, which unmount() aborts; the keyboard
 *    acts only while Projects' window has it (`place.active`).
 * 4. What Projects hangs goes into its root, never straight onto the page's body.
 * 5. The address is read and changed only through place.js.
 * 6. What the browser keeps is named after Projects.
 * Besides: the layouts about width follow Projects' frame, not the screen (`@container`), and the
 * rows and bars say what they are as Cronum Work's links name it (`data-ref`).
 *
 * boot.js is the page on its own (it registers the worker, fits the keyboard and mounts Projects in
 * the whole document), so the rules leave it out, and shared-page.js too: a project's public page,
 * a document of its own that no shell ever mounts (shared.html); place.js is where the address is
 * read and changed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS = path.join(ROOT, 'public', 'js');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');

/**
 * The code without its comments, strings kept: what the rules read. Comments explain, and they
 * name `location` and `document.body` freely.
 */
function code(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      out += text.slice(i, end + 2).replace(/[^\n]/g, ' ');
      i = end + 1;
    } else if (c === '\'' || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else out += c;
  }
  return out;
}

/** The arguments of the call whose `(` is at `open`, up to its matching `)`. */
function argsAt(source, open) {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const c = source[i];
    if (c === '\'' || c === '"' || c === '`') {
      let j = i + 1;
      while (j < source.length && source[j] !== c) j += source[j] === '\\' ? 2 : 1;
      i = j;
    } else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return source.slice(open + 1, i);
  }
  return source.slice(open + 1);
}

const modules = readdirSync(JS).filter((f) => f.endsWith('.js') && !['boot.js', 'shared-page.js'].includes(f))
  .map((file) => ({ file, source: code(readFileSync(path.join(JS, file), 'utf8')) }));

test('the copy offered before a project is deleted is Projects\' own, wherever it is mounted', () => {
  const views = read('public', 'js', 'views.js');
  assert.match(views, /href: at\('\/api\/me\/export'\)/);
  assert.doesNotMatch(views, /href: '\/api\//, 'an address from the root is another app\'s in Cronum Work');
});

test('Importing main.js does nothing on the page: no listener, timer, fetch or write', () => {
  const probe = spawnSync(process.execPath, [
    '--import', './server/suite/tools/web-resolve.mjs', 'test/import-probe.mjs', 'public/js/main.js',
  ], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
  const effects = JSON.parse(probe.stdout.trim().split('\n').pop());
  assert.deepEqual(effects, []);
});

test('main.js exports mount(root, ctx), and the page starts at boot.js', () => {
  const main = read('public', 'js', 'main.js');
  assert.match(main, /export async function mount\(root, ctx = null\)/);
  for (const piece of ['unmount:', 'pause:', 'resume:', 'open:', 'title:']) assert.ok(main.includes(piece), piece);
  const page = read('public', 'index.html');
  assert.match(page, /<script type="module" src="js\/boot\.js"><\/script>/);
  assert.doesNotMatch(page, /src="js\/main\.js"/);
  assert.match(read('public', 'js', 'boot.js'), /mount\(document\.body\)/);
});

test('unmount() closes Settings left open, and a route without a project goes back to the start', () => {
  const main = read('public', 'js', 'main.js');
  // The kit's Settings listen on the page for Escape until closed: emptying the root is not enough.
  assert.match(main, /settingsOpen = openProjectsSettings\(/);
  assert.match(main, /unmount: \(\) => \{[\s\S]*settingsOpen\?\.close\?\.\(\);[\s\S]*root\.replaceChildren\(\);/);
  // Settings that finish loading after the window went open nowhere.
  // (Their code comes with what the installation is, asked the first time.)
  assert.match(main, /await Promise\.all\(\[import\('\.\/settings\.js'\), needConfig\(\)\]\);\s*\/\/.*\s*if \(!frame\(\)\) return;/);
  // Back to '' (the start) while a project is open leaves it, instead of being ignored.
  assert.match(main, /if \(!target\) \{[\s\S]{0,400}openStart\(home\)/);
});

test('Projects finds its parts inside its root, never by id', () => {
  const found = modules.flatMap(({ file, source }) => [
    ...source.matchAll(/getElementById\(|querySelector(?:All)?\(\s*['"`]#|\$\(\s*['"`]#/g),
  ].map((m) => `${file}: ${m[0]}`));
  assert.deepEqual(found, []);
  // The parts the HTML had are built by main.js, with no ids.
  assert.doesNotMatch(read('public', 'index.html'), /\bid="/);
});

test('Every listener on the page goes with unmount(), through the mount\'s signal', () => {
  const on = /(?:\bwindow|\bdocument|navigator\.serviceWorker\??|prefersDark\(\)|matchMedia\([^)]*\))\s*\.addEventListener\(/g;
  const missing = [];
  let listeners = 0;
  for (const { file, source } of modules) {
    for (const m of source.matchAll(on)) {
      listeners++;
      const args = argsAt(source, m.index + m[0].length - 1);
      if (!/\bsignal\b/.test(args)) missing.push(`${file}: ${m[0]}${args.slice(0, 60)}`);
    }
  }
  assert.ok(listeners > 10, `only ${listeners} listeners found: the check reads the code wrong`);
  assert.deepEqual(missing, []);
});

test('The keyboard acts only while Projects\' window has it', () => {
  const ungated = [];
  for (const { file, source } of modules) {
    for (const m of source.matchAll(/(?:\bwindow|\bdocument)\.addEventListener\(\s*'keydown'/g)) {
      const args = argsAt(source, m.index + m[0].indexOf('('));
      const handler = /^\s*'keydown'\s*,\s*([A-Za-z_$][\w$]*)\s*,/.exec(args)?.[1];
      const body = handler ? source.slice(source.indexOf(`const ${handler} =`), source.indexOf(`const ${handler} =`) + 600) : args;
      if (!body.includes('place.active')) ungated.push(`${file}: ${args.slice(0, 60)}`);
    }
  }
  assert.deepEqual(ungated, []);
  // Escape closing the open task is the kit's frame's since 0.105.0 (shell.js): it asks the same.
  const frame = modules.find(({ file }) => file === 'frame.js')?.source || '';
  assert.match(frame, /createShell\(\{[\s\S]*?active: \(\) => place\.active,[\s\S]*?\}\);/);
});

test('What Projects hangs goes into its root, not onto the page\'s body', () => {
  const found = modules.flatMap(({ file, source }) => [
    ...source.matchAll(/document\.body\.(?:append|appendChild|prepend|insertBefore)\(/g),
  ].map((m) => `${file}: ${m[0]}`));
  assert.deepEqual(found, []);
});

test('The address is read and changed only through place.js', () => {
  const found = modules.filter(({ file }) => file !== 'place.js').flatMap(({ file, source }) => [
    ...source.matchAll(/\blocation\b|\bhistory\.(?:pushState|replaceState|back|go)\b/g),
  ].map((m) => `${file}: ${m[0]}`));
  assert.deepEqual(found, []);
});

test('What the browser keeps is named after Projects', () => {
  const wrong = [];
  for (const { file, source } of modules) {
    // Every key is a constant of the file (`const ZOOM_KEY = 'projects.gantt.zoom'`) or written in
    // the call; a helper that takes the key as a parameter (gantt.js settingGroup) is given one.
    const constants = new Map([...source.matchAll(/const ([A-Z_]+_KEY|FRESH_START) = '([^']*)'/g)].map((m) => [m[1], m[2]]));
    for (const [name, key] of constants) if (!/^(?:projects|proyectos)\./.test(key)) wrong.push(`${file}: ${name}`);
    for (const m of source.matchAll(/(?:localStorage|sessionStorage)\??\.(?:getItem|setItem|removeItem)\(\s*([^,)]+)/g)) {
      const arg = m[1].trim();
      if (/^[a-z]\w*$/.test(arg)) continue;
      const key = /^'([^']*)'$/.exec(arg)?.[1] ?? constants.get(arg);
      if (!key || !/^(?:projects|proyectos)\./.test(key)) wrong.push(`${file}: ${arg}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('The layouts about width follow Projects\' frame, not the screen', () => {
  const sheet = read('public', 'css', 'styles.css');
  assert.deepEqual([...sheet.matchAll(/@media[^{]*\b(?:min|max)-width[^{]*/g)].map((m) => m[0]), []);
  assert.match(sheet, /\.kit-app\.projects-frame \{ container-name: kit-app projects; \}/);
  assert.match(sheet, /@container projects \(max-width: 900px\)/);
});

test('In Cronum Work the frame is embedded, and the page\'s worker, version notice and address are left alone', () => {
  assert.match(read('public', 'js', 'frame.js'), /root: place\.root,\s*embedded: place\.embedded,/);
  const main = read('public', 'js', 'main.js');
  assert.doesNotMatch(main, /registerWorker|fitToKeyboard/);
  assert.match(main, /if \(!place\.embedded\) \{\s*tidyAddress\(\);/);
  assert.match(main, /if \(!place\.embedded\) \{\s*watchVersion\(\);/);
  // The theme is the shell's: Projects never writes it on the page there. It goes through the
  // kit's applyAppTheme with Projects' place, which tells the shell in a window and stops there.
  assert.match(main, /const applyTheme = \(theme = savedTheme\('projects'\)\) => applyAppTheme\('projects', theme, place\);/);
  assert.doesNotMatch(main, /dataset\.theme|\.setItem\('projects\.theme'/);
  assert.match(read('server', 'suite', 'web', 'app-start.js'),
    /if \(embedded\) \{\s*const shared = services\?\.theme;\s*if \(!ifOther \|\| shared\?\.current\?\.\(\) !== chosen\) shared\?\.set\?\.\(chosen\);\s*return chosen;\s*\}/);
});

test('Rows and bars say what they are as Cronum Work\'s links name them', () => {
  const count = (file, text) => read('public', 'js', file).split(text).length - 1;
  assert.match(read('public', 'js', 'util.js'), /'data-ref': `projects:\$\{kind\}:\$\{id\}`, 'data-title'/);
  // A project's chart: the names column and the bars.
  assert.equal(count('gantt.js', "itemRef('task', "), 2);
  // A task's row in the list and in Next, and a project in the sidebar.
  assert.equal(count('views.js', "itemRef('task', "), 1);
  assert.equal(count('views.js', "itemRef('project', "), 1);
  // Every project at once: projects and their tasks, in the names column and as bars.
  assert.equal(count('overview.js', "itemRef('task', "), 2);
  assert.equal(count('overview.js', "itemRef('project', "), 2);
});

test('Put away in Cronum Work, coming back to the page reloads nothing: the shell keeps its copy, resume() draws', () => {
  const main = read('public', 'js', 'main.js');
  assert.match(main, /document\.addEventListener\('visibilitychange', \(\) => \{\s*if \(document\.visibilityState !== 'visible' \|\| paused\) return;/);
});
