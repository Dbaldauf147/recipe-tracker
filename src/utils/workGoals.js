// The Goals page's Work tab. The targets and the figures both live in the
// owner's Prospect Tracker, a separate app; this turns the summary it sends
// (its api/goals-summary.js) into what the goals table takes. The PTO goal comes
// from Rally instead, by way of api/pto-year.js. Pure.
import { addDays, isoDate, parseDate, sundayOf } from './weekGoals.js';

const WEEKLY = [
  { key: 'emails', icon: '✉️', label: 'Emails sent', per: 'Emails you sent to people outside the company, as last counted by Prospect Tracker', unit: ' emails', unitOne: ' email' },
  { key: 'newOpps', icon: '🌱', label: 'New opps', per: 'Opportunities opened that week', unit: ' opps', unitOne: ' opp' },
  { key: 'coverage', icon: '🛡️', label: 'Coverage ratio', per: 'Open pipeline divided by your annual target', unit: '×' },
];

/** The weekly goals as goals.js takes them. A goal with no target there is `unset`. */
export function workWeekly(summary, todayKey) {
  const logs = Object.fromEntries(WEEKLY.map(d => [d.key, { ...summary?.weekly?.[d.key]?.weeks }]));
  // The ratio is a level, so this week's is today's, whether or not it was saved yet.
  const monday = isoDate(addDays(sundayOf(parseDate(todayKey)), 1));
  if (summary?.coverage?.actual != null) logs.coverage[monday] = summary.coverage.actual;

  const all = WEEKLY.map(d => {
    const first = Object.keys(logs[d.key]).sort()[0];
    return { ...d, kind: 'min', counted: true, since: first ? isoDate(sundayOf(parseDate(first))) : null };
  });
  const targets = Object.fromEntries(all.map(d => [d.key, summary?.weekly?.[d.key]?.target || 0]));
  const defs = all.filter(d => targets[d.key] > 0);
  return { defs, targets, data: { life: { defs, logs }, todayKey }, unset: all.filter(d => !targets[d.key]) };
}

/** The year's target, or null when there isn't one to measure against. */
export function workYear(summary) {
  const a = summary?.annual;
  if (!(a?.target > 0) || a.sold == null) return null;
  const share = n => (n == null ? null : Math.round((n / a.target) * 1000) / 10);
  return {
    year: summary.year, target: a.target, sold: a.sold, deals: a.deals,
    pct: share(a.sold),
    left: Math.max(0, a.target - a.sold),
    // Where an even year would be by today.
    pacePct: share(a.onPace),
    ahead: a.onPace == null ? null : a.sold - a.onPace,
    projected: a.projected, projectedPct: share(a.projected), committed: a.committed,
  };
}

/** The year's PTO against its allowance, or null when Rally has none for it. */
export function ptoProgress(year) {
  if (!(year?.total > 0)) return null;
  const share = n => Math.round((n / year.total) * 1000) / 10;
  return { ...year, pct: share(year.taken), bookedPct: share(year.taken + year.scheduled), pacePct: share(year.onPace), ahead: year.taken - year.onPace };
}

/** 1 → "1 day", 2.5 → "2.5 days" */
export const dayCount = n => `${Math.round(n * 100) / 100} day${n === 1 ? '' : 's'}`;

export const dollars = n => `$${Math.round(n).toLocaleString('en-US')}`;

/** One of the tracker's KPI figures, as it shows it. */
export function kpiText({ format }, value) {
  if (value == null) return '—';
  if (format === 'pct') return `${Math.round(value * 100)}%`;
  if (format === 'money') return dollars(value);
  if (format === 'days') return `${Math.round(value).toLocaleString('en-US')} days`;
  return `${Math.round(value * 10) / 10} a month`; // the only count is opps opened
}
