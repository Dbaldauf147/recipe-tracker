// The week being voted on, from Rally's Plans grid, drawn in the weekly
// meal-vote email beside the meals — so whoever is voting can see what that
// week holds while they pick its meals.
//
// The grid arrives as data from Rally's api/plans-grid-export.js (see
// lib/rallyPlansGrid.js): { weeks: [{ label, days: [{ date, weekday, label,
// today, weather, holidays, voting, rally, events }] }] } — three Monday-to-
// Sunday weeks from the Monday of the send week. The ballot's week is Sunday
// to Saturday (its `weekOf` is the Sunday) and starts at most six days after
// the send, so its seven days are always inside those three weeks. Pure —
// nothing here fetches.
//
// planWeek(grid, weekOf) picks those seven days; then three renderings:
//   plansWeekHtml(days)  inline styles, for the HTML part (every client)
//   plansWeekAmp(days)   { html, css }: classes plus the CSS to put in the
//                        AMP part's <style amp-custom>, which allows no inline
//                        style. Calendar colours become one class each.
//   plansWeekText(days)  lines for the plain-text part
//
// A row per day: the day and its date (and any rain) on the left, what's on
// to the right, drawn as on the Plans page.

// Its own copy of mealVoteEmail.js's esc(), which imports this file.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, ch => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

const INK = '#1E2A36';
const MUTED = '#7A8FA3';
const LINE = '#DDE6EE';
const SOFT = '#F4F7FA';
const TODAY_BG = '#FFFBEB';
const TODAY_INK = '#B45309';
const HOLIDAY = { bg: '#FFF7ED', ink: '#B45309', border: '#FED7AA' };
const RALLY = { bg: '#F3EBFF', ink: '#7C3AED', border: '#D9C4FF' };
const RAIN = '#2563EB';

const HEX = /^#[0-9a-f]{3,8}$/i;
const safeColor = (c, fallback = '#4285F4') => (HEX.test(String(c || '')) ? c : fallback);

/** True when there is a grid worth reading. */
export function hasPlansGrid(grid) {
  return !!grid && Array.isArray(grid.weeks) && grid.weeks.length > 0
    && grid.weeks.every(w => Array.isArray(w?.days) && w.days.length === 7);
}

function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * The seven days from `weekOf` (YYYY-MM-DD), or null when the grid is missing
 * or doesn't cover all of them.
 */
export function planWeek(grid, weekOf) {
  if (!hasPlansGrid(grid) || !/^\d{4}-\d{2}-\d{2}$/.test(String(weekOf || ''))) return null;
  const byDate = new Map(grid.weeks.flatMap(w => w.days).map(d => [d.date, d]));
  const days = Array.from({ length: 7 }, (_, i) => byDate.get(addDays(weekOf, i)));
  return days.every(Boolean) ? days : null;
}

// The ballot's week by its dates: "Plans · Dec 27 – Jan 2".
const titleOf = (days) => `Plans · ${days[0].label} – ${days[6].label}`;

/**
 * One day's lines. `s(kind, color)` gives the attributes for each piece, so
 * the same markup serves inline styles and AMP classes.
 */
function dayLines(day, s) {
  const out = [];
  for (const name of day.holidays || []) out.push(`<div ${s('pill holiday')}>🎉 ${esc(name)}</div>`);
  for (const v of day.voting || []) out.push(`<div ${s('pill voting', safeColor(v.color, '#6B7280'))}>${esc(v.icon || '')} ${esc(v.label)}</div>`);
  for (const r of day.rally || []) out.push(`<div ${s('pill rally')}>${r.repeating ? '🔁' : '🎉'} ${esc(r.title)}</div>`);
  (day.events || []).forEach((e, i) => {
    out.push(`<div ${s(i ? 'event next' : 'event')}><span ${s('dot', safeColor(e.color))}>&#9679;</span> `
      + (e.time ? `<span ${s('time')}>${esc(e.time)}</span> ` : '')
      + `${esc(e.title)}</div>`);
  });
  return out.length ? out.join('') : `<span ${s('empty')}>—</span>`;
}

function weatherLine(day, s) {
  const w = day.weather;
  if (!w) return '';
  return `<div ${s('rain')}>${esc(w.icon || '')}${w.precip != null ? ` ${esc(w.precip)}%` : ''}</div>`;
}

function table(days, s) {
  // The last row drops its rule: the grid's rounded border closes it.
  const rows = days.map((d, i) => {
    const mod = (d.today ? ' today' : '') + (i === days.length - 1 ? ' last' : '');
    return `<tr>`
      + `<td ${s('wd' + mod)}><div ${s(d.today ? 'wdName todayInk' : 'wdName')}>${esc(d.weekday.slice(0, 3))}</div>`
      + `<div ${s('date')}>${esc(d.label)}</div>${weatherLine(d, s)}</td>`
      + `<td ${s('cell' + mod)}>${dayLines(d, s)}</td></tr>`;
  }).join('');
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" ${s('grid')}>${rows}</table>`;
}

// Inline styles for each piece; `color` is the calendar or voting colour.
const INLINE = {
  title: `margin:0 0 2px 0;padding:0 0 0 8px;border-left:3px solid ${INK};font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:${INK};font-weight:700;`,
  grid: `width:100%;border-collapse:separate;border-spacing:0;border:1px solid ${LINE};border-radius:8px;margin:6px 0 0 0;`,
  wd: `width:54px;padding:7px 8px;border-bottom:1px solid ${LINE};background:${SOFT};vertical-align:top;`,
  wdName: `font-size:12px;font-weight:700;color:${INK};`,
  cell: `padding:7px 8px;border-bottom:1px solid ${LINE};vertical-align:top;font-size:12px;line-height:1.4;color:${INK};`,
  today: `background:${TODAY_BG};`,
  last: 'border-bottom:0;',
  todayInk: `color:${TODAY_INK};`,
  date: `font-size:10px;color:${MUTED};`,
  rain: `font-size:10px;font-weight:600;color:${RAIN};margin:2px 0 0 0;`,
  pill: 'display:block;margin:0 0 3px 0;padding:2px 7px;border-radius:7px;font-size:11px;font-weight:600;border:1px solid;',
  holiday: `background:${HOLIDAY.bg};color:${HOLIDAY.ink};border-color:${HOLIDAY.border};`,
  rally: `background:${RALLY.bg};color:${RALLY.ink};border-color:${RALLY.border};`,
  voting: '',
  event: 'padding:1px 0;',
  next: `border-top:1px dashed ${LINE};margin-top:2px;padding-top:3px;`,
  dot: 'font-size:9px;',
  time: `font-size:10px;color:${MUTED};`,
  empty: `color:${LINE};`,
};

/** The week for the HTML part: a heading and the table, inline-styled. */
export function plansWeekHtml(days) {
  if (!Array.isArray(days) || days.length !== 7) return '';
  const s = (kinds, color) => {
    let css = kinds.split(' ').map(k => INLINE[k] || '').join('');
    if (color) css += kinds.startsWith('pill') ? `color:${color};border-color:${color};background:#FFFFFF;` : `color:${color};`;
    return `style="${css}"`;
  };
  return `<div ${s('title')}>${esc(titleOf(days))}</div>${table(days, s)}`;
}

/**
 * The week for the AMP part: { html, css }. Each distinct colour gets a class
 * (`k0`, `k1`, …) since AMP for Email allows no inline style.
 */
export function plansWeekAmp(days) {
  if (!Array.isArray(days) || days.length !== 7) return { html: '', css: '' };
  const colors = [];
  const classOf = (c) => {
    let i = colors.indexOf(c);
    if (i < 0) { colors.push(c); i = colors.length - 1; }
    return `k${i}`;
  };
  const s = (kinds, color) => {
    const cls = kinds.split(' ').map(k => `p-${k}`);
    if (color) cls.push(classOf(color), kinds.startsWith('pill') ? 'kp' : 'kt');
    return `class="${cls.join(' ')}"`;
  };
  // The meal table beside it has no legacy table attributes either.
  const html = `<div ${s('title')}>${esc(titleOf(days))}</div>${table(days, s).replace(' cellpadding="0" cellspacing="0" width="100%"', '')}`;
  const css = Object.entries(INLINE).map(([k, v]) => (v ? `.p-${k}{${v}}` : '')).join('')
    // The meal table's own `td` rule is less specific than these.
    + 'table.p-grid td{font-size:12px;}'
    + colors.map((c, i) => `.k${i}.kt{color:${c};}.k${i}.kp{color:${c};border-color:${c};background:#FFFFFF;}`).join('');
  return { html, css };
}

/** The week for the plain-text part: only the days with something on. */
export function plansWeekText(days) {
  if (!Array.isArray(days) || days.length !== 7) return [];
  const lines = [titleOf(days).toUpperCase()];
  for (const d of days) {
    const bits = [
      ...(d.holidays || []).map(n => `🎉 ${n}`),
      ...(d.voting || []).map(v => `${v.icon || ''} ${v.label}`.trim()),
      ...(d.rally || []).map(r => r.title),
      ...(d.events || []).map(e => (e.time ? `${e.time} ${e.title}` : e.title)),
    ];
    if (d.weather) bits.unshift(`${d.weather.icon || ''}${d.weather.precip != null ? ` ${d.weather.precip}%` : ''}`.trim());
    if (bits.length) lines.push(`  ${d.weekday.slice(0, 3)} ${d.label}: ${bits.join(' · ')}`);
  }
  if (lines.length === 1) lines.push('  Nothing on');
  lines.push('');
  return lines;
}
