/**
 * Whoever owns a project is its owner, not whoever created it: after a hand-over (store.js
 * handOverSharedProjects) they are no longer the same person, and "only whoever created the
 * project" stopped being true: the words say "Only the owner" (`errors.owner_only`).
 *
 *   npm test (node --test test/owner-words.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const I18N = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'i18n');
const CREATOR = {
  es: /quien (lo )?creó|dueño/i,
  en: /whoever created|who created/i,
  de: /erstellt hat|angelegt hat|Inhaber/,
  fr: /qui l’a créé|qui a créé/i,
  it: /chi l’ha creato|chi ha creato/i,
};
const OWNER = { es: /propietario/i, en: /owner/i, de: /Eigentümer/, fr: /propriétaire/i, it: /proprietario/i };

test('the refusals only the owner gets say the owner, in the five languages', () => {
  for (const [lang, creator] of Object.entries(CREATOR)) {
    const texts = JSON.parse(fs.readFileSync(path.join(I18N, `${lang}.json`), 'utf8'));
    const saying = Object.entries(texts).filter(([, text]) => typeof text === 'string' && creator.test(text));
    assert.deepEqual(saying, [], `${lang}: still the creator`);
    for (const key of ['errors.owner_only', 'errors.owner_only_close', 'errors.owner_only_managers', 'errors.public_owner_only',
      'errors.cannot_remove_owner', 'errors.owner_already_member', 'project.role.owner']) {
      assert.match(texts[key], OWNER[lang], `${lang}: ${key}`);
    }
  }
});
