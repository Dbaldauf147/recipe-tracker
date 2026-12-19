// Rally's Plans grid — this week, next week and the week after — drawn at the
// top of the weekly meal-vote email, so whoever is voting can see what the
// weeks look like before they pick meals for one of them.
//
// The grid arrives as data from Rally's api/plans-grid-export.js (see
// lib/rallyPlansGrid.js): { weeks: [{ label, days: [{ date, weekday, label,
// today, weather, holidays, voting, rally, events }] }] }. Pure — nothing here
// fetches.
//
// Three renderings of the same thing:
//   plansGridHtml(grid)  inline styles, for the HTML part (every client)
//   plansGridAmp(grid)   { html, css }: classes plus the CSS to put in the
//                        AMP part's <style amp-custom>, which allows no inline
//                        style. Calendar colours become one class each.
//   plansGridText(grid)  lines for the plain-text part
//
// Laid out as on the Plans page: a row per weekday, a column per week.

// Its own copy of mealVoteEmail.js's esc(), which imports this file.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, ch => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

const INK = '#1E2A36';
const MUTED = '#7A8FA3';
const LINE = '#DDE6EE';
const HEAD_BG = '#F5F3EE';
const TODAY_BG = '#FFFBEB';
const TODAY_INK = '#B45309';
const HOLIDAY = { bg: '#FFF7ED', ink: '#B45309', border: '#FED7AA' };
const RALLY = { bg: '#F3EBFF', ink: '#7C3AED', border: '#D9C4FF' };
const RAIN = '#2563EB';

const HEX = /^#[0-9a-f]{3,8}$/i;
const safeColor = (c, fallback = '#4285F4') => (HEX.test(String(c || '')) ? c : fallback);

/** True when there is a grid worth drawing. */
export function hasPlansGrid(grid) {
  return !!grid && Array.isArray(grid.weeks) && grid.weeks.length > 0
    && grid.weeks.every(w => Array.isArray(w?.days) && w.days.length === 7);
}

const rangeOf = (week) => `${week.days[0].label} – ${week.days[6].label}`;
const TITLE = 'Your next three weeks';

/**
 * One cell's lines. `s(kind, extra)` gives the attributes for each piece, so
 * the same markup serves inline styles and AMP classes.
 */
function cellLines(day, s) {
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

function table(grid, s) {
  const head = `<tr><th ${s('th')}>&nbsp;</th>`
    + grid.weeks.map(w => `<th ${s('th')}>${esc(w.label)}<br><span ${s('range')}>${esc(rangeOf(w))}</span></th>`).join('')
    + '</tr>';
  const rows = grid.weeks[0].days.map((_, i) => {
    const todayRow = grid.weeks.some(w => w.days[i].today);
    const cells = grid.weeks.map(w => {
      const d = w.days[i];
      return `<td ${s(d.today ? 'cell today' : 'cell')}>`
        + `<div ${s(d.today ? 'date todayInk' : 'date')}>${esc(d.label)}</div>${weatherLine(d, s)}`
        + cellLines(d, s) + '</td>';
    }).join('');
    return `<tr><td ${s(todayRow ? 'wd todayInk' : 'wd')}>${esc(grid.weeks[0].days[i].weekday)}</td>${cells}</tr>`;
  }).join('');
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" ${s('grid')}>${head}${rows}</table>`;
}

// Inline styles for each piece; `color` is the calendar or voting colour.
const INLINE = {
  grid: `width:100%;border-collapse:collapse;border:1px solid ${LINE};table-layout:fixed;`,
  th: `padding:6px 6px;background:${HEAD_BG};border:1px solid ${LINE};font-size:10px;letter-spacing:0.06em;text-transform:uppercase;color:${MUTED};text-align:left;font-weight:700;vertical-align:top;`,
  range: `font-size:10px;letter-spacing:0;text-transform:none;font-weight:500;color:${MUTED};`,
  wd: `width:72px;padding:6px;border:1px solid ${LINE};font-size:12px;font-weight:700;color:${INK};vertical-align:top;`,
  cell: `padding:6px;border:1px solid ${LINE};vertical-align:top;font-size:12px;line-height:1.35;color:${INK};`,
  today: `background:${TODAY_BG};`,
  todayInk: `color:${TODAY_INK};`,
  date: `font-size:10px;color:${MUTED};margin:0 0 3px 0;`,
  rain: `font-size:10px;font-weight:600;color:${RAIN};margin:0 0 3px 0;`,
  pill: 'display:block;margin:0 0 3px 0;padding:1px 6px;border-radius:6px;font-size:11px;font-weight:600;border:1px solid;',
  holiday: `background:${HOLIDAY.bg};color:${HOLIDAY.ink};border-color:${HOLIDAY.border};`,
  rally: `background:${RALLY.bg};color:${RALLY.ink};border-color:${RALLY.border};`,
  voting: '',
  event: 'padding:1px 0;',
  next: `border-top:1px dashed ${LINE};margin-top:2px;padding-top:3px;`,
  dot: 'font-size:9px;',
  time: `font-size:10px;color:${MUTED};`,
  empty: `color:${MUTED};`,
};

/** The grid for the HTML part: a heading and the table, inline-styled. */
export function plansGridHtml(grid) {
  if (!hasPlansGrid(grid)) return '';
  const s = (kinds, color) => {
    let css = kinds.split(' ').map(k => INLINE[k] || '').join('');
    if (color) css += kinds.startsWith('pill') ? `color:${color};border-color:${color};background:#FFFFFF;` : `color:${color};`;
    return `style="${css}"`;
  };
  return `<div style="margin:0 0 18px 0;"><div style="margin:0 0 6px 0;font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:${MUTED};font-weight:700;">${TITLE}</div>${table(grid, s)}</div>`;
}

/**
 * The grid for the AMP part: { html, css }. Each distinct colour gets a class
 * (`k0`, `k1`, …) since AMP for Email allows no inline style.
 */
export function plansGridAmp(grid) {
  if (!hasPlansGrid(grid)) return { html: '', css: '' };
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
  const html = `<div class="p-wrap"><div class="p-title">${TITLE}</div>${table(grid, s).replace(' cellpadding="0" cellspacing="0" width="100%"', '')}</div>`;
  const css = '.p-wrap{margin:0 0 18px 0;}'
    + `.p-title{margin:0 0 6px 0;font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:${MUTED};font-weight:700;}`
    + Object.entries(INLINE).map(([k, v]) => (v ? `.p-${k}{${v}}` : '')).join('')
    // The meal table's own `td` rule is less specific than these.
    + `table.p-grid td{font-size:12px;}`
    + colors.map((c, i) => `.k${i}.kt{color:${c};}.k${i}.kp{color:${c};border-color:${c};background:#FFFFFF;}`).join('');
  return { html, css };
}

/** The grid for the plain-text part: only the days with something on. */
export function plansGridText(grid) {
  if (!hasPlansGrid(grid)) return [];
  const lines = [`${TITLE.toUpperCase()}`];
  for (const w of grid.weeks) {
    lines.push('', `${w.label} (${rangeOf(w)})`);
    let any = false;
    for (const d of w.days) {
      const bits = [
        ...(d.holidays || []).map(n => `🎉 ${n}`),
        ...(d.voting || []).map(v => `${v.icon || ''} ${v.label}`.trim()),
        ...(d.rally || []).map(r => r.title),
        ...(d.events || []).map(e => (e.time ? `${e.time} ${e.title}` : e.title)),
      ];
      if (d.weather) bits.unshift(`${d.weather.icon || ''}${d.weather.precip != null ? ` ${d.weather.precip}%` : ''}`.trim());
      if (bits.length === 0) continue;
      any = true;
      lines.push(`  ${d.weekday.slice(0, 3)} ${d.label}: ${bits.join(' · ')}`);
    }
    if (!any) lines.push('  Nothing on');
  }
  lines.push('');
  return lines;
}
