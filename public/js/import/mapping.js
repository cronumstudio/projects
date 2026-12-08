/**
 * The step a spreadsheet takes before its preview: which column is which (sheet.js). Everything
 * comes guessed (the app that exported it, the row with the titles, each field's column, the order
 * of day and month) and everything can be changed: the presets' titles aren't all checked against
 * real exports, and a sheet of one's own has titles of its own.
 *
 * The fields that came guessed show; the others wait under "More columns". Each choice shows a
 * value of its column, so a wrong one is seen before anything comes in.
 */
import { el, clear, append } from '../../suite/dom.js';
import { field, switchRow } from '../../suite/ui.js';
import { t } from '../../suite/i18n.js';
import { FIELDS, PRESETS, headerRowOf, guessPreset, guessMapping, orderOf, letterOf } from './sheet.js';

const PRESET_KEYS = [...Object.keys(PRESETS), 'other'];
const DATE_FIELDS = ['start', 'finish', 'done'];
/** Fields the kit already has a word for. */
const KIT_LABELS = { start: 'fields.starts_at', finish: 'fields.ends_at' };

/** The order of day and month in the person's own dates, as their browser writes them. */
function localOrder() {
  try {
    const parts = new Intl.DateTimeFormat(globalThis.navigator?.language).formatToParts(new Date(Date.UTC(2027, 2, 4, 12)));
    const at = (type) => parts.findIndex((part) => part.type === type);
    return at('month') < at('day') ? 'mdy' : 'dmy';
  } catch {
    return 'dmy';
  }
}

/** The guesses for a sheet and its row of titles; `preset` kept when the person chose it. */
function guess(table, sheet, header = null, preset = null) {
  const rows = table.sheets[sheet].rows;
  const top = header ?? headerRowOf(rows);
  const titles = rows[top] ?? [];
  const found = preset ?? guessPreset(titles) ?? 'other';
  const mapping = guessMapping(titles, found === 'other' ? null : found);
  const values = DATE_FIELDS.filter((f) => mapping[f] != null).flatMap((f) => rows.slice(top + 1).map((row) => row[mapping[f]] ?? ''));
  return { sheet, header: top, preset: found, mapping, order: orderOf(values, found, localOrder()), others: false };
}

const select = (options, value, onChange) => {
  const node = el('select', { onChange: (event) => onChange(event.target.value) },
    ...options.map(([key, label]) => el('option', { value: key, text: label })));
  node.value = value;
  return node;
};

/**
 * The step's nodes. `choices` are the ones made before (coming back from the preview), else
 * guessed; `onReady(choices)` takes them when the person goes on, `onAnother()` picks another file.
 */
export function mappingStep({ table, fileName, choices = null, onReady, onAnother }) {
  let state = choices ?? guess(table, 0);
  const body = el('div', { class: 'kit-stack import-mapping' });

  const firstValue = (at) => {
    if (at == null) return null;
    const rows = table.sheets[state.sheet].rows;
    for (const row of rows.slice(state.header + 1, state.header + 200)) {
      const value = String(row[at] ?? '').trim();
      if (value) return value.length > 60 ? `${value.slice(0, 59)}…` : value;
    }
    return null;
  };

  function draw(error = null) {
    const rows = table.sheets[state.sheet].rows;
    const titles = rows[state.header] ?? [];
    const width = Math.max(titles.length, ...rows.slice(state.header + 1, state.header + 50).map((row) => row.length));
    const columns = [['', t('import.sheet.none')]].concat(Array.from({ length: width }, (_, at) => {
      const title = String(titles[at] ?? '').trim();
      return [String(at), title ? t('import.sheet.column', { letter: letterOf(at), title }) : letterOf(at)];
    }));

    // A field's change only touches its own example and whether dates are asked about: the focus stays.
    const fieldOf = (key) => {
      const say = (at) => {
        const sample = firstValue(at);
        return sample ? t('import.sheet.sample', { value: sample }) : '';
      };
      const control = select(columns, state.mapping[key] == null ? '' : String(state.mapping[key]), (value) => {
        state.mapping = { ...state.mapping, [key]: value === '' ? null : Number(value) };
        sample.textContent = say(state.mapping[key]);
        dates.hidden = !DATE_FIELDS.some((f) => state.mapping[f] != null);
      });
      const wrap = field(t(KIT_LABELS[key] ?? `import.sheet.fields.${key}`), control);
      const sample = el('p', { class: 'kit-hint', id: `${control.id}-sample`, text: say(state.mapping[key]) });
      control.setAttribute('aria-describedby', sample.id);
      wrap.append(sample);
      return wrap;
    };
    const shown = FIELDS.filter((key) => key === 'name' || state.mapping[key] != null);
    const rest = FIELDS.filter((key) => !shown.includes(key));

    const headerRows = rows.slice(0, 30).map((row, r) => [r, row.map((cell) => String(cell).trim()).filter(Boolean)])
      .filter(([r, cells]) => cells.length || r === state.header)
      .map(([r, cells]) => {
        const text = cells.slice(0, 3).join(', ');
        return [String(r), t('import.sheet.rowOption', { n: r + 1, cells: text.length > 50 ? `${text.slice(0, 49)}…` : text })];
      });
    const dates = field(t('import.sheet.dates'), select([['dmy', t('import.sheet.dmy')], ['mdy', t('import.sheet.mdy')]], state.order, (value) => {
      state.order = value;
    }));
    dates.hidden = !DATE_FIELDS.some((key) => state.mapping[key] != null);

    append(clear(body),
      el('h4', { class: 'import-title', text: fileName }),
      el('p', { class: 'kit-hint', text: t('import.sheet.hint') }),
      field(t('import.sheet.preset'), select(PRESET_KEYS.map((key) => [key, t(`import.sheet.presets.${key}`)]), state.preset, (value) => {
        state = guess(table, state.sheet, state.header, value);
        draw();
      })),
      table.sheets.length > 1
        ? field(t('import.sheet.sheet'), select(table.sheets.map((s, i) => [String(i), s.name || String(i + 1)]), String(state.sheet), (value) => {
          state = guess(table, Number(value));
          draw();
        }))
        : null,
      field(t('import.sheet.headerRow'), select(headerRows, String(state.header), (value) => {
        state = guess(table, state.sheet, Number(value));
        draw();
      })),
      shown.map(fieldOf),
      rest.length
        ? el('details', { class: 'import-how' }, el('summary', { text: t('import.sheet.more') }), el('div', { class: 'kit-stack' }, rest.map(fieldOf)))
        : null,
      dates,
      switchRow(t('import.sheet.others'), { checked: state.others, onChange: (on) => { state.others = on; } }),
      error ? el('p', { class: 'kit-hint import-error', role: 'alert', text: error }) : null,
      el('div', { class: 'kit-row' },
        el('button', {
          type: 'button',
          class: 'kit-btn kit-btn--small kit-btn--primary',
          text: t('import.sheet.continue'),
          onClick: () => (state.mapping.name == null ? draw(t('import.sheet.needName')) : onReady({ ...state })),
        }),
        el('button', { type: 'button', class: 'kit-btn kit-btn--small', text: t('import.another'), onClick: onAnother })),
    );
  }

  draw();
  return body;
}
