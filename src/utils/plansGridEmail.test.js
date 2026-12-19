import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plansGridHtml, plansGridAmp, plansGridText, hasPlansGrid } from '../../lib/plansGridEmail.js';
import { renderMealVoteEmail, renderMealVoteAmp } from '../../lib/mealVoteEmail.js';
import { fetchRallyPlansGrid } from '../../lib/rallyPlansGrid.js';

const WD = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const empty = (date, i) => ({ date, weekday: WD[i], label: date, today: false, weather: null, holidays: [], voting: [], rally: [], events: [] });
function grid() {
  const weeks = ['This week', 'Next week', 'Week after next'].map((label, w) => ({
    label,
    days: WD.map((_, i) => empty(`W${w + 1}D${i + 1}`, i)),
  }));
  Object.assign(weeks[0].days[1], {
    today: true,
    weather: { icon: '🌧️', precip: 87, label: 'Rain' },
    events: [{ title: 'Girls <dinner>', time: '7:30 PM', color: '#a855f7' }, { title: 'BLS', time: '', color: 'red;x:y' }],
  });
  Object.assign(weeks[1].days[4], {
    holidays: ['Christmas Day'],
    rally: [{ title: 'Secret Santa', repeating: false }],
    voting: [{ label: 'Runoff', icon: '🏛️', color: '#16a34a' }],
  });
  return { weeks };
}

const ballot = {
  weekOf: '2026-12-27',
  options: { breakfast: [{ id: 'b1', title: 'Oats' }], 'lunch-dinner': [{ id: 'l1', title: 'Tacos' }] },
  voters: {},
  votes: {},
};
const voter = { id: 'v0', name: 'Jo', email: 'jo@x.co', token: 't' };

test('a grid needs three weeks of seven days', () => {
  assert.equal(hasPlansGrid(grid()), true);
  assert.equal(hasPlansGrid(null), false);
  assert.equal(hasPlansGrid({ weeks: [{ days: [] }] }), false);
  assert.equal(plansGridHtml(null), '');
  assert.deepEqual(plansGridAmp(undefined), { html: '', css: '' });
  assert.deepEqual(plansGridText({}), []);
});

test('the HTML grid: weeks across, weekdays down, every kind of line, escaped', () => {
  const html = plansGridHtml(grid());
  assert.match(html, /Your next three weeks/);
  assert.match(html, /This week<br><span[^>]*>W1D1 – W1D7<\/span>/);
  assert.match(html, /Week after next/);
  assert.equal((html.match(/<tr>/g) || []).length, 8); // header + 7 weekdays
  assert.match(html, /Girls &lt;dinner&gt;/);
  assert.match(html, />7:30 PM</);
  assert.match(html, /🌧️ 87%/);
  assert.match(html, /🎉 Christmas Day/);
  assert.match(html, /🎉 Secret Santa/);
  assert.match(html, /🏛️ Runoff/);
  assert.match(html, /color:#a855f7/);
  // A colour that isn't a colour never reaches the style attribute.
  assert.doesNotMatch(html, /x:y/);
  assert.match(html, /background:#FFFBEB/); // today
  assert.match(html, /—/); // empty days
});

test('the AMP grid uses classes only, with a class per colour', () => {
  const { html, css } = plansGridAmp(grid());
  assert.doesNotMatch(html, /style=/);
  assert.match(css, /\.k0\.kt\{color:#a855f7;\}/);
  assert.match(css, /\.p-today\{background:#FFFBEB;\}/);
  assert.match(html, /class="p-cell p-today"/);
});

test('the text grid lists only the days with something on', () => {
  const lines = plansGridText(grid());
  assert.equal(lines[0], 'YOUR NEXT THREE WEEKS');
  assert.ok(lines.includes('  Tue W1D2: 🌧️ 87% · 7:30 PM Girls <dinner> · BLS'));
  assert.ok(lines.includes('  Fri W2D5: 🎉 Christmas Day · 🏛️ Runoff · Secret Santa'));
  assert.ok(lines.includes('  Nothing on'));
});

test('the weekly email puts the grid first; without one it is as before', () => {
  const plain = renderMealVoteEmail({ base: 'https://p.co', uid: 'u', ballot, voter });
  const withGrid = renderMealVoteEmail({ base: 'https://p.co', uid: 'u', ballot, voter, plans: grid() });
  assert.doesNotMatch(plain.html, /three weeks/);
  assert.ok(withGrid.html.indexOf('Your next three weeks') < withGrid.html.indexOf('Hi Jo'));
  assert.ok(withGrid.text.startsWith('YOUR NEXT THREE WEEKS'));
  assert.equal(withGrid.subject, plain.subject);
  assert.ok(withGrid.html.endsWith(plain.html.slice(plain.html.indexOf('<p'))));
});

test('the "more meals" answer leaves the grid out', () => {
  const more = renderMealVoteEmail({ base: 'https://p.co', uid: 'u', ballot, voter, round: 0, plans: grid() });
  assert.doesNotMatch(more.html, /three weeks/);
});

test('the AMP email carries the grid and its CSS ahead of the ballot', () => {
  const amp = renderMealVoteAmp({ base: 'https://p.co', uid: 'u', ballot, voter, plans: grid() });
  assert.match(amp, /<style amp-custom>[^<]*\.p-grid\{/);
  assert.ok(amp.indexOf('Your next three weeks') < amp.indexOf('Hi Jo'));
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
