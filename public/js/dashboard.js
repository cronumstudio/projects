/** Project dashboard: progress, burndown, split by state and load per person. */
import { API } from './api.js';
import { keepStats, statsKey } from './copy.js';
import { state } from './store.js';
import { el, append, shortDate, toast, today } from './util.js';
import { ring, barChart, burndown } from './charts.js';
import { stateLabel } from './labels.js';
import { t, numberFormat } from '../suite/i18n.js';
import { blank } from '../suite/ui.js';

/** Keys are the server's task states. */
const STATE_COLORS = {
  overdue: 'var(--state-overdue)',
  at_risk: 'var(--state-at-risk)',
  blocked: 'var(--state-blocked)',
  in_progress: 'var(--state-in-progress)',
  upcoming: 'var(--state-upcoming)',
  undated: 'var(--state-undated)',
  done: 'var(--state-done)',
};

/**
 * The last thing the server returned, with what it is for: the project, when it changed and the day
 * (copy.js statsKey). It serves to repaint instantly when nothing has changed —the dashboard is
 * redrawn every time a task is touched— and to avoid leaving the screen blank while the new data
 * arrives. The day is in it because the figures move with it: an app left open overnight, or opened
 * the next morning on the copy, reads them again.
 */
let cache = { key: null, data: null };

/**
 * The figures this device kept (copy.js), so the dashboard is drawn at once on
 * starting; the server's, if the project changed since or they are of another day, replace them.
 */
export function seedDashboard(kept) {
  if (!cache.data && kept?.key && kept.data) cache = { key: kept.key, data: kept.data };
}

export function renderDashboard(container) {
  const project = state.project;
  if (!project) return;
  const key = statsKey(project, today());

  const zone = el('div', { class: 'dashboard' });
  container.append(zone);

  // The previous data only serves if it is from this same project: showing the
  // figures of the previous one while the new ones load would be lying for an
  // instant.
  const sameProject = cache.key?.startsWith(`${project.id}:`);
  if (cache.data && sameProject) draw(zone, cache.data, project);
  else zone.append(blank({ loading: true, title: t('dashboard.computing') }));

  if (cache.key === key) return;

  API.stats(project.id).then((data) => {
    cache = { key, data };
    keepStats(project.id, key, data);
    // The view may have changed while the answer was on its way.
    if (!zone.isConnected) return;
    zone.replaceChildren();
    draw(zone, data, project);
  }).catch((err) => {
    if (!zone.isConnected) return;
    zone.replaceChildren(blank({ iconName: 'info', text: err.message }));
    toast(err.message, { error: true });
  });
}

/* --------------------------------- drawing --------------------------------- */

function card(title, ...content) {
  return el('section', { class: 'card' },
    el('h3', { text: title }),
    ...content);
}

/** For what needs width: a squeezed time series cannot be read. */
function wideCard(title, ...content) {
  const c = card(title, ...content);
  c.classList.add('card--wide');
  return c;
}

function draw(zone, d, project) {
  /* --- summary --- */
  const figures = el('div', { class: 'dashboard__figures' },
    figure(t('kit.usage.items.tasks'), t('dashboard.doneOfTotal', { done: d.done_count, total: d.total })),
    d.critical_count
      ? figure(t('dashboard.critical'), numberFormat().format(d.critical_count)) : null,
    d.target_date ? figure(t('dashboard.targetDate'), shortDate(d.target_date)) : null,
    d.slip != null && d.slip !== 0
      ? figure(d.slip > 0 ? t('dashboard.late') : t('dashboard.margin'),
        t('dashboard.days', { n: Math.abs(d.slip) }),
        d.slip > 0 ? 'is-alert' : '')
      : null);

  zone.append(el('section', { class: 'card card--summary' },
    ring(d.progress, { label: t('dashboard.completed'), color: project.color }),
    figures));

  /* --- burndown --- */
  const line = burndown(d.burndown);
  if (line) {
    const left = d.total - d.done_count;
    zone.append(wideCard(t('dashboard.burndown.title'), line,
      el('p', { class: 'card__note' },
        el('span', { class: 'legend legend--actual' }), t('dashboard.burndown.actual'), ' · ',
        el('span', { class: 'legend legend--ideal' }), t('dashboard.burndown.ideal'),
        ' — ', t('dashboard.burndown.left', { n: Math.max(0, left) }))));
  }

  /* --- split by state --- */
  if (d.by_state.length) {
    zone.append(card(t('dashboard.byState'),
      barChart(d.by_state.map((s) => ({
        label: stateLabel(s.key), n: s.n, color: STATE_COLORS[s.key],
      })))));
  }

  /* --- load per person --- */
  if (d.by_person.length) {
    const rows = d.by_person.map((p) => ({
      // The row of what nobody has comes with no name: it is said here, in the
      // reader's language.
      label: p.display_name ?? t('dashboard.unassigned'),
      n: p.open_count,
      color: p.user_id ? p.avatar_color : 'var(--state-undated)',
    }));
    zone.append(card(t('dashboard.byPerson'),
      barChart(rows),
      el('p', { class: 'card__note', text: t('dashboard.byPersonNote') })));
  }

  /* --- milestones --- */
  if (d.milestones.length) {
    zone.append(card(t('dashboard.milestones'),
      el('ul', { class: 'milestones' }, d.milestones.map((m) => el('li', { class: `state-${m.state}` },
        el('span', { class: 'milestones__diamond', text: '◆' }),
        el('span', { class: 'milestones__title', text: m.title }),
        el('span', { class: 'milestones__date', text: shortDate(m.date) }))))));
  }

  if (!d.total) {
    zone.replaceChildren(blank({ page: true, iconName: 'grid', title: t('dashboard.empty.title'), text: t('dashboard.empty.text') }));
  }
  return zone;
}

function figure(label, value, cls = '') {
  return append(el('div', { class: `metric ${cls}` }),
    el('span', { class: 'metric__label', text: label }),
    el('span', { class: 'metric__value', text: value }));
}
