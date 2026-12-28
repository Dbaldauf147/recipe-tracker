// Real line charts for the weekly email, drawn as SVG and sent as inline PNG
// attachments (cid: images).
//
// The email's trend charts used to be dots positioned with nested table cells —
// the only drawing every mail client honours — which meant no line between the
// dots: a table cell can't draw a diagonal. Gmail and Outlook strip inline
// <svg>, and a hosted chart service would mean sending weight and meal data to
// a third party, so the SVG is rasterised on our side (see
// api/send-weekly-summary.js) and attached to the message itself.
//
// The image carries almost no text. Axis labels and exact values stay in the
// HTML table rows under it: they stay selectable and readable with images off.
// The one exception is an optional number over each point (`labels`), which is
// drawn from glyph OUTLINES (chartGlyphs.js) rather than <text> — so it still
// needs no fonts on the server, where there may be none to find. So the image has to line up with those rows — point i
// sits at the centre of column i of an n-column, equal-width table, which is
// what `table-layout:fixed` gives the rows beneath.

/** Width the <img> is laid out at; the PNG is drawn at 2x for sharp screens. */
export const CHART_WIDTH = 688;
export const CHART_SCALE = 2;

import { GLYPHS } from './chartGlyphs.js';

const PAD_Y = 12;
// Room above the plot for a label over the topmost point.
const LABEL_PAD = 30;
const LABEL_SIZE = 13;

/**
 * `str` as filled glyph outlines, centred on x with its baseline at y. A
 * character with no outline is left as a gap rather than failing the chart.
 * The white stroke drawn first is a halo, so a label sitting on the line or the
 * goal rule stays legible.
 */
function labelSvg(str, x, y, color) {
  const k = LABEL_SIZE / 1000;
  const chars = [...String(str)];
  const total = chars.reduce((w, c) => w + (GLYPHS[c] ? GLYPHS[c].w : 300), 0) * k;
  let cx = x - total / 2;
  let d = '';
  for (const c of chars) {
    const g = GLYPHS[c];
    if (g) d += `<path transform="translate(${fmt(cx)} ${fmt(y)}) scale(${k})" d="${g.d}"/>`;
    cx += (g ? g.w : 300) * k;
  }
  if (!d) return '';
  return `<g fill="#ffffff" stroke="#ffffff" stroke-width="${fmt(3 / k)}" stroke-linejoin="round">${d}</g>`
    + `<g fill="${color}">${d}</g>`;
}

function fmt(n) {
  return Number.isFinite(n) ? String(Math.round(n * 10) / 10) : '0';
}

/**
 * One chart as an SVG string.
 *
 * - `n`: number of columns (points per series).
 * - `series`: `[{ values, color, dotColors?, lineColor? }]` — `values[i]` is a
 *   number or null. A null breaks the line rather than dropping it to zero: a
 *   week that measured nothing is unknown, not 0.
 * - `lo`/`hi`: the y-range. `goal`: drawn as a dashed rule across the chart.
 * - `average`: drawn as a finer, shorter-dashed rule in `averageColor` — a
 *   reference level rather than a target, so it reads differently from a goal.
 * - `emphasizeLast`: the last point is drawn larger — it's the week the email
 *   is about.
 * - `bars`: optional `{ values, color, colors? }` (`colors[i]` overrides), columns standing on zero behind the
 *   lines, for a chart that lays a line over them (use `lo: 0`).
 * - `s.dots`: false draws the line alone, for a trend over the bars.
 * - `s.labels[i]`: optional text drawn just above point i (digits and . , -).
 */
export function lineChartSvg({
  n, series = [], bars = null, lo = 0, hi = 1, goal = null, average = null, averageColor = '#c96442',
  height = 104, width = CHART_WIDTH, emphasizeLast = true,
}) {
  const span = hi - lo || 1;
  const hasLabels = series.some(s => Array.isArray(s.labels));
  const padTop = hasLabels ? LABEL_PAD : PAD_Y;
  const x = i => ((i + 0.5) / n) * width;
  const padBottom = bars ? 0 : PAD_Y; // bars stand on the baseline
  const y = v => padTop + ((hi - v) / span) * (height - padTop - padBottom);
  const parts = [];

  // Baseline, so the plot has a floor to read heights against.
  parts.push(`<line x1="0" y1="${fmt(height - 0.5)}" x2="${width}" y2="${fmt(height - 0.5)}" stroke="#e5e7eb" stroke-width="1"/>`);

  if (Number.isFinite(goal)) {
    const gy = fmt(y(goal));
    parts.push(`<line x1="0" y1="${gy}" x2="${width}" y2="${gy}" stroke="#9ca3af" stroke-width="2" stroke-dasharray="8 6"/>`);
  }

  if (Number.isFinite(average)) {
    const ay = fmt(y(average));
    parts.push(`<line x1="0" y1="${ay}" x2="${width}" y2="${ay}" stroke="${averageColor}" stroke-opacity="0.75" stroke-width="2" stroke-dasharray="3 5"/>`);
  }

  for (const [i, v] of (bars?.values || []).entries()) {
    if (!Number.isFinite(v) || v <= 0) continue;
    const w = Math.min(48, (width / n) * 0.55);
    const top = y(v);
    const left = x(i) - w / 2;
    const r = Math.min(4, height - top);
    // Rounded at the data end only, square on the baseline.
    parts.push(`<path fill="${bars.colors?.[i] || bars.color}" d="M${fmt(left)} ${height}V${fmt(top + r)}q0 ${fmt(-r)} ${fmt(r)} ${fmt(-r)}h${fmt(w - 2 * r)}q${fmt(r)} 0 ${fmt(r)} ${fmt(r)}V${height}z"/>`);
  }

  for (const s of series) {
    const values = s.values || [];
    // Runs of consecutive known points, each drawn as its own polyline.
    let run = [];
    const flush = () => {
      if (run.length >= 2) {
        parts.push(`<polyline fill="none" stroke="${s.lineColor || s.color}" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round" points="${run.join(' ')}"/>`);
      }
      run = [];
    };
    values.forEach((v, i) => {
      if (Number.isFinite(v)) run.push(`${fmt(x(i))},${fmt(y(v))}`);
      else flush();
    });
    flush();
  }

  // Dots last, so every line runs underneath them.
  for (const s of series) {
    if (s.dots === false) continue;
    (s.values || []).forEach((v, i) => {
      if (!Number.isFinite(v)) return;
      const last = emphasizeLast && i === n - 1;
      const fill = (s.dotColors && s.dotColors[i]) || s.color;
      parts.push(`<circle cx="${fmt(x(i))}" cy="${fmt(y(v))}" r="${last ? 8 : 6}" fill="${fill}" stroke="#ffffff" stroke-width="2"/>`);
    });
  }

  // Labels after the dots, so a neighbouring dot can't cover a number.
  for (const s of series) {
    if (!Array.isArray(s.labels)) continue;
    (s.values || []).forEach((v, i) => {
      const text = s.labels[i];
      if (!Number.isFinite(v) || text == null || text === '') return;
      const r = emphasizeLast && i === n - 1 ? 8 : 6;
      parts.push(labelSvg(text, x(i), y(v) - r - 6, '#374151'));
    });
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + `<rect width="${width}" height="${height}" fill="#ffffff"/>`
    + parts.join('')
    + `</svg>`;
}

/** Size a sparkline is laid out at in its table cell. */
export const SPARK_WIDTH = 64;
export const SPARK_HEIGHT = 28;

/**
 * A word-sized line for a table cell: `values` left to right, the goal as a
 * dashed rule, the last point as a dot in `dotColor`. The scale starts at 0 so
 * a small wobble doesn't look like a swing. A null breaks the line, as above;
 * a point with no neighbour is drawn as a dot so it isn't lost.
 */
export function sparklineSvg({ values = [], goal = null, color = '#64748b', dotColor = color }) {
  const W = SPARK_WIDTH;
  const H = SPARK_HEIGHT;
  const PAD = 4;
  const known = i => Number.isFinite(values[i]);
  const hi = Math.max(1e-9, Number.isFinite(goal) ? goal : 0, ...values.filter(Number.isFinite));
  const x = i => PAD + (i / Math.max(1, values.length - 1)) * (W - 2 * PAD);
  const y = v => H - PAD - (v / hi) * (H - 2 * PAD);
  const parts = [];
  if (Number.isFinite(goal)) {
    parts.push(`<line x1="0" y1="${fmt(y(goal))}" x2="${W}" y2="${fmt(y(goal))}" stroke="#9ca3af" stroke-width="1" stroke-dasharray="3 2.5"/>`);
  }
  let run = [];
  for (let i = 0; i <= values.length; i++) {
    if (known(i)) { run.push(i); continue; }
    if (run.length >= 2) {
      parts.push(`<polyline fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" points="${run.map(j => `${fmt(x(j))},${fmt(y(values[j]))}`).join(' ')}"/>`);
    } else if (run.length === 1 && run[0] !== values.length - 1) {
      parts.push(`<circle cx="${fmt(x(run[0]))}" cy="${fmt(y(values[run[0]]))}" r="1.5" fill="${color}"/>`);
    }
    run = [];
  }
  const last = values.length - 1;
  if (known(last)) parts.push(`<circle cx="${fmt(x(last))}" cy="${fmt(y(values[last]))}" r="3" fill="${dotColor}"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
    + `<rect width="${W}" height="${H}" fill="#ffffff"/>${parts.join('')}</svg>`;
}
