/**
 * Translations on the server (push notices, the OAuth consent screen, the sentences an assistant reads in MCP errors): the
 * suite's, the same for every app, over the public/i18n/<lang>.json files the
 * browser gets (suite-core i18n.js, appTexts).
 */
import { appTexts } from './suite/i18n.js';

export const {
  DEFAULT_LANGUAGE, translator, userLanguage, textsFor, errorSentence,
} = appTexts(new URL('../public/i18n/', import.meta.url));
