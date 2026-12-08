/**
 * SVG charts, drawn by hand.
 *
 * There is no chart library and there is not going to be one: they are three
 * shapes —a ring, some bars and two lines— and bringing in two hundred kilobytes
 * for that would break the one thing that makes this application easy to
 * maintain, which is having no dependencies.
 *
 * Colours come from CSS variables, so light and dark mode work without these
 * modules knowing which one is on.
 */
import { t, dateFormat, numberFormat } from '../suite/i18n.js';

const NS = 'http://www.w3.org/2000/svg';

export function svg(tag, attributes = {}, ...children) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value == null || value === false) continue;
    node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

const tooltip = (text) => svg('title', {}, text);

/** A whole percentage in the chosen language ("50%", "50 %"). */
const percent = (value) =>
  numberFormat({ style: 'percent', maximumFractionDigits: 0 }).format(value / 100);

/* ---------------------------------- ring ---------------------------------- */

/**
 * Progress ring with the percentage inside.
 * It is drawn with stroke-dasharray over a circle: an SVG arc would need
 * trigonometry and special cases for 0 % and 100 %.
 */
export function ring(pct, { label = '', color = null } = {}) {
  const size = 128;
  const thickness = 13;
  const value = Math.max(0, Math.min(100, Math.round(pct)));
  const radius = (size - thickness) / 2;
  const center = size / 2;
  const turn = 2 * Math.PI * radius;

  return svg('svg', {
    class: 'chart chart--ring',
    viewBox: `0 0 ${size} ${size}`,
    width: size,
    height: size,
    role: 'img',
    'aria-label': t('charts.ring.label', { pct: percent(value) }),
  },
  svg('circle', {
    cx: center, cy: center, r: radius, fill: 'none',
    stroke: 'var(--kit-hover)', 'stroke-width': thickness,
  }),
  svg('circle', {
    cx: center, cy: center, r: radius, fill: 'none',
    stroke: color || 'var(--kit-accent)', 'stroke-width': thickness, 'stroke-linecap': 'round',
    'stroke-dasharray': `${(turn * value) / 100} ${turn}`,
    // Starts at the top and goes clockwise.
    transform: `rotate(-90 ${center} ${center})`,
  }),
  svg('text', {
    x: center, y: center, 'text-anchor': 'middle', 'dominant-baseline': 'central',
    class: 'chart__figure',
  }, percent(value)),
  label ? svg('text', {
    x: center, y: center + 20, 'text-anchor': 'middle', class: 'chart__caption',
  }, label) : null);
}

/* ---------------------------------- bars ---------------------------------- */

/**
 * Horizontal bars with their label and their figure.
 * @param {{label: string, n: number, color?: string}[]} data
 */
export function barChart(data) {
  if (!data.length) return null;
  const width = 320;
  const rowHeight = 26;
  const max = Math.max(...data.map((d) => d.n), 1);
  const labelWidth = 108;
  const figureWidth = 30;
  const usable = width - labelWidth - figureWidth;
  const height = data.length * rowHeight;
  const item = (d) => t('charts.bars.item', { label: d.label, n: d.n });

  // No width or height: the CSS sets them with height:auto, so that the box
  // keeps the viewBox's proportion. Stretching only the width would distort the
  // text, which is what happens as soon as preserveAspectRatio="none" is set.
  return svg('svg', {
    class: 'chart chart--bars',
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': data.map(item).join(', '),
  },
  data.map((d, i) => {
    const y = i * rowHeight;
    const length = Math.max(2, (d.n / max) * usable);
    return svg('g', {},
      tooltip(item(d)),
      svg('text', {
        x: 0, y: y + rowHeight / 2, 'dominant-baseline': 'central', class: 'chart__label',
      }, d.label),
      svg('rect', {
        x: labelWidth, y: y + 4, width: length, height: rowHeight - 12,
        rx: 4, fill: d.color || 'var(--kit-accent)',
      }),
      svg('text', {
        x: labelWidth + length + 7, y: y + rowHeight / 2,
        'dominant-baseline': 'central', class: 'chart__bar-figure',
      }, numberFormat().format(d.n)));
  }));
}

/* -------------------------------- burndown -------------------------------- */

/** "9 Mar" on the axis, written by Intl. The ISO date is read at UTC noon, in UTC. */
const dateLabel = (iso) => dateFormat({ day: 'numeric', month: 'short', timeZone: 'UTC' })
  .format(new Date(`${iso}T12:00:00Z`));

/**
 * Burndown: how many tasks were still open each day, against the ideal descent.
 *
 * The actual line stops at today on purpose. Carrying it on flat to the end
 * would suggest that work has stopped, when what happens is that there is
 * nothing to tell about the future yet.
 *
 * `data` is the server's `burndown`: `{ start, end, today, total, points:
 * [{ date, remaining, ideal }] }`, with `remaining` null after today.
 */
export function burndown(data) {
  if (!data || !data.points?.length) return null;
  const { points, total } = data;
  const width = 560;
  const height = 190;

  const margin = { top: 12, right: 12, bottom: 26, left: 30 };
  const usable = {
    width: width - margin.left - margin.right,
    height: height - margin.top - margin.bottom,
  };
  const x = (i) => margin.left + (i / Math.max(1, points.length - 1)) * usable.width;
  const y = (v) => margin.top + usable.height - (v / Math.max(1, total)) * usable.height;

  const path = (pick) => {
    const pieces = [];
    let drawing = false;
    points.forEach((p, i) => {
      const v = pick(p);
      if (v == null) { drawing = false; return; }
      pieces.push(`${drawing ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`);
      drawing = true;
    });
    return pieces.join(' ');
  };

  const lastActual = points.filter((p) => p.remaining != null).length - 1;

  return svg('svg', {
    class: 'chart chart--burndown',
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': t('charts.burndown.label', {
      n: points[Math.max(0, lastActual)]?.remaining ?? total, total,
    }),
  },
  // horizontal grid
  [0, 0.5, 1].map((f) => svg('line', {
    x1: margin.left, x2: width - margin.right,
    y1: y(total * f), y2: y(total * f),
    class: 'chart__grid',
  })),
  [0, total].map((v) => svg('text', {
    x: margin.left - 6, y: y(v), 'text-anchor': 'end', 'dominant-baseline': 'central',
    class: 'chart__axis',
  }, numberFormat().format(v))),

  svg('path', { d: path((p) => p.ideal), class: 'chart__ideal' }),
  svg('path', { d: path((p) => p.remaining), class: 'chart__actual' }),

  lastActual >= 0 ? svg('circle', {
    cx: x(lastActual), cy: y(points[lastActual].remaining), r: 3.5,
    class: 'chart__point',
  }, tooltip(t('charts.burndown.point', {
    date: dateLabel(points[lastActual].date), n: points[lastActual].remaining,
  }))) : null,

  svg('text', {
    x: margin.left, y: height - 8, class: 'chart__axis',
  }, dateLabel(points[0].date)),
  svg('text', {
    x: width - margin.right, y: height - 8, 'text-anchor': 'end', class: 'chart__axis',
  }, dateLabel(points[points.length - 1].date)));
}
