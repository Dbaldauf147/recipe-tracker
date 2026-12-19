import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planWeek, plansWeekHtml, plansWeekAmp, plansWeekText, hasPlansGrid, dayHeight, rowHeights } from '../../lib/plansGridEmail.js';
import { renderMealVoteEmail, renderMealVoteAmp } from '../../lib/mealVoteEmail.js';
import { fetchRallyPlansGrid } from '../../lib/rallyPlansGrid.js';

const WD = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
// Rally's three Monday–Sunday weeks from Mon 14 Dec 2026.
function grid() {
  const weeks = ['This week', 'Next week', 'Week after next'].map((label, w) => ({
    label,
    days: WD.map((weekday, i) => {
      const date = new Date(Date.UTC(2026, 11, 14 + w * 7 + i)).toISOString().slice(0, 10);
      return { date, weekday, label: date.slice(5), today: false, weather: null, holidays: [], voting: [], rally: [], events: [] };
    }),
  }));
  const day = (date) => weeks.flatMap(w => w.days).find(d => d.date === date);
  Object.assign(day('2026-12-15'), { events: [{ title: 'Before the week', time: '', color: '#123456' }] });
  Object.assign(day('2026-12-22'), {
    today: true,
    weather: { icon: '🌧️', precip: 87, label: 'Rain' },
    events: [{ title: 'Girls <dinner>', time: '7:30 PM', color: '#a855f7' }, { title: 'BLS', time: '', color: 'red;x:y' }],
  });
  Object.assign(day('2026-12-25'), {
    holidays: ['Christmas Day'],
    rally: [{ title: 'Secret Santa', repeating: false }],
    voting: [{ label: 'Runoff', icon: '🏛️', color: '#16a34a' }],
  });
  return { weeks };
}

const ballot = {
  weekOf: '2026-12-20',
  options: { breakfast: [{ id: 'b1', title: 'Oats' }], 'lunch-dinner': [{ id: 'l1', title: 'Tacos' }] },
  voters: {},
  votes: {},
};
const voter = { id: 'v0', name: 'Jo', email: 'jo@x.co', token: 't' };

test('a grid needs three weeks of seven days', () => {
  assert.equal(hasPlansGrid(grid()), true);
  assert.equal(hasPlansGrid(null), false);
  assert.equal(hasPlansGrid({ weeks: [{ days: [] }] }), false);
});

test('planWeek picks the ballot\'s Sunday-to-Saturday week out of the grid', () => {
  const days = planWeek(grid(), '2026-12-20');
  assert.deepEqual(days.map(d => d.date), ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26']);
  assert.equal(days[0].weekday, 'Sunday');
  // Runs off the end of the grid, or no grid: nothing to draw.
  assert.equal(planWeek(grid(), '2027-01-03'), null);
  assert.equal(planWeek(null, '2026-12-20'), null);
  assert.equal(planWeek(grid(), 'soon'), null);
  assert.equal(plansWeekHtml(null), '');
  assert.deepEqual(plansWeekAmp(undefined), { html: '', css: '' });
  assert.deepEqual(plansWeekText(null), []);
});

test('the HTML week: a row per day, only that week, every kind of line, escaped', () => {
  const html = plansWeekHtml(planWeek(grid(), '2026-12-20'));
  assert.match(html, /Plans · 12-20 – 12-26/);
  assert.equal((html.match(/<tr>/g) || []).length, 7);
  assert.match(html, />Sun</);
  assert.match(html, />Sat</);
  assert.doesNotMatch(html, /Before the week/);
  assert.match(html, /Girls &lt;dinner&gt;/);
  assert.match(html, />7:30 PM</);
  assert.match(html, /🌧️ 87%/);
  assert.match(html, /🎉 Christmas Day/);
  assert.match(html, /🎉 Secret Santa/);
  assert.match(html, /🏛️ Runoff/);
  assert.match(html, /color:#a855f7/);
  assert.doesNotMatch(html, /x:y/);
  assert.match(html, /background-color:#FFFBEB/); // today
  assert.match(html, /—/); // empty days
});

test('the AMP week uses classes only, with a class per colour', () => {
  const { html, css } = plansWeekAmp(planWeek(grid(), '2026-12-20'));
  assert.doesNotMatch(html, /style=/);
  assert.match(css, /\.k0\.kt\{color:#a855f7;\}/);
  assert.match(css, /\.p-today\{background-color:#FFFBEB;\}/);
  assert.match(html, /class="p-cell p-today"/);
});

test('the text week lists only the days with something on', () => {
  const lines = plansWeekText(planWeek(grid(), '2026-12-20'));
  assert.equal(lines[0], 'PLANS · 12-20 – 12-26');
  assert.ok(lines.includes('  Tue 12-22: 🌧️ 87% · 7:30 PM Girls <dinner> · BLS'));
  assert.ok(lines.includes('  Fri 12-25: 🎉 Christmas Day · 🏛️ Runoff · Secret Santa'));
  assert.equal(lines.filter(l => l.startsWith('  ')).length, 2);
});

test('the weekly email: the week, then Breakfast, then Lunch & Dinner, side by side', () => {
  const plain = renderMealVoteEmail({ base: 'https://p.co', uid: 'u', ballot, voter });
  const m = renderMealVoteEmail({ base: 'https://p.co', uid: 'u', ballot, voter, plans: grid() });
  assert.doesNotMatch(plain.html, /Plans · /);
  // Greeting first, then one three-cell row: the week, Breakfast (with the
  // "more" box under it), Lunch & Dinner.
  const at = (s) => m.html.indexOf(s);
  assert.ok(at('Hi Jo') < at('Plans · '));
  assert.ok(at('Plans · ') < at('Breakfast'));
  assert.ok(at('Breakfast') < at('Send me more meal options'));
  assert.ok(at('Send me more meal options') < at('Lunch'));
  const outer = m.html.slice(at('<table'), at('Plans · '));
  assert.match(outer, /<tr><td width="34%"[^>]*><div[^>]*>$/);
  assert.match(m.html, /<td width="30%"[^>]*><div[^>]*>Breakfast/);
  assert.match(m.html, /<td width="36%"[^>]*><div[^>]*>Lunch/);
  assert.match(m.html, /max-width:1040px/);
  // Gmail drops the `background` shorthand: every fill is background-color.
  assert.doesNotMatch(m.html, /background:/);
  assert.equal(m.subject, plain.subject);
  // Text: the week's plans before the meals.
  assert.ok(m.text.indexOf('PLANS · ') < m.text.indexOf('Breakfast:'));
  assert.ok(m.text.startsWith('Hi Jo,'));
});

test('without a usable week the email is laid out as before', () => {
  const plain = renderMealVoteEmail({ base: 'https://p.co', uid: 'u', ballot, voter });
  const offGrid = renderMealVoteEmail({ base: 'https://p.co', uid: 'u', ballot: { ...ballot, weekOf: '2027-02-07' }, voter, plans: grid() });
  assert.equal(offGrid.html.replace(/Feb 7/g, 'Dec 20').replace('w=2027-02-07', 'w=2026-12-20'), plain.html);
  const more = renderMealVoteEmail({ base: 'https://p.co', uid: 'u', ballot, voter, round: 0, plans: grid() });
  assert.doesNotMatch(more.html, /Plans · /);
});

test('the AMP email has the week beside the ballot, and its CSS', () => {
  const amp = renderMealVoteAmp({ base: 'https://p.co', uid: 'u', ballot, voter, plans: grid() });
  assert.match(amp, /<style amp-custom>[^<]*\.p-grid\{/);
  assert.match(amp, /<td class="col plan"><div class="p-title">Plans · 12-20 – 12-26<\/div>.*<\/table><\/td><td class="col"><h2>Breakfast<\/h2>.*<\/table><\/td><td class="col"><h2>Lunch &amp; Dinner<\/h2>/);
  assert.ok(amp.indexOf('Hi Jo') < amp.indexOf('Plans · '));
  assert.doesNotMatch(amp.slice(amp.indexOf('<body>')), /style=/);
});

test('fetching the grid: null without a key, on failure, or on a bad answer', async () => {
  let asked = '';
  const ok = async (url) => { asked = url; return { ok: true, json: async () => ({ grid: grid(), sources: { google: 'ok' } }) }; };
  assert.equal(await fetchRallyPlansGrid({ fetchImpl: ok, env: {} }), null);
  const g = await fetchRallyPlansGrid({ fetchImpl: ok, env: { RALLY_EXPORT_KEY: 'k', RALLY_BASE_URL: 'https://r.co/' } });
  assert.equal(g.weeks.length, 3);
  assert.equal(asked, 'https://r.co/api/plans-grid-export?key=k');
  assert.equal(await fetchRallyPlansGrid({ fetchImpl: async () => { throw new Error('down'); }, env: { RALLY_EXPORT_KEY: 'k' } }), null);
  assert.equal(await fetchRallyPlansGrid({ fetchImpl: async () => ({ ok: false }), env: { RALLY_EXPORT_KEY: 'k' } }), null);
  assert.equal(await fetchRallyPlansGrid({ fetchImpl: async () => ({ ok: true, json: async () => ({ grid: null }) }), env: { RALLY_EXPORT_KEY: 'k' } }), null);
});

test('plans week: estimates a busy day taller than an empty one', () => {
  const empty = { events: [], holidays: [], voting: [], rally: [] };
  const busy = { ...empty, holidays: ['Christmas Day'], events: [{ time: '12:00 PM', title: 'Secret Santa' }, { time: '', title: 'A very long event title that wraps onto a second line' }] };
  assert.ok(dayHeight(busy) > dayHeight(empty));
});
test('plans week: shares the spare height across the seven rows, and never shrinks', () => {
  const days = planWeek(grid(), '2026-12-20');
  const natural = days.map(dayHeight);
  const h = rowHeights(days, 700);
  assert.equal(h.length, 7);
  assert.equal(h.reduce((a, b) => a + b, 0), 700 - 20);
  h.forEach((x, i) => assert.ok(x >= natural[i]));
  assert.equal(rowHeights(days, 50), null);
  assert.equal(rowHeights(days, 0), null);
});
test('plans week: puts the row heights on the HTML and AMP grids', () => {
  const days = planWeek(grid(), '2026-12-20');
  assert.doesNotMatch(plansWeekHtml(days), /[^-]height:/);
  assert.equal((plansWeekHtml(days, { height: 700 }).match(/[^-]height:\d+px/g) || []).length, 14);
  const amp = plansWeekAmp(days, { height: 700 });
  assert.match(amp.html, /class="p-wd p-h0"/);
  assert.match(amp.css, /\.p-h6\{height:\d+px;\}/);
  assert.doesNotMatch(amp.html, /style=/);
});
