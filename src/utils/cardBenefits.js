// The Finance tab's yearly goal of using every Chase card benefit, from what
// api/card-benefits.js reads out of Wealth Architect. Pure.
import { addDays, isoDate, parseDate } from './weekGoals.js';

/** The year a week belongs to: the one it ends in, or today's while it's running. */
export function benefitYear(weekStart, todayKey) {
  const end = isoDate(addDays(weekStart, 6));
  return Number((end < todayKey ? end : todayKey).slice(0, 4));
}

const CYCLE = { weekly: 'week', monthly: 'month', quarterly: 'quarter', semiannual: 'half-year' };
const day = key => parseDate(key).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const dayAndYear = key => parseDate(key).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** The line under a benefit: how much was used, then what's next. */
export function benefitNote(b) {
  if (b.covered) return `Covered${b.renewsOn ? ` until ${dayAndYear(b.renewsOn)}` : ''}`;
  const cycle = CYCLE[b.period];
  const parts = [];
  if (cycle && b.total > 1) parts.push(`${b.full} of ${b.total} ${cycle}s`);
  if (b.done) parts.push(cycle ? `This ${cycle} is used` : b.lastUsed ? `Used ${day(b.lastUsed)}` : 'Used');
  else if (!cycle && b.used > 0) parts.push(`${Math.round(b.used * 100)}% used`);
  if (!b.done && b.by) parts.push(b.renewsOn && b.renewsOn < b.by ? `Renews ${day(b.renewsOn)}` : `Use by ${day(b.by)}`);
  return parts.join(' · ') || 'Not used';
}

/**
 * The goal, or null when there are no Chase benefits that year. Every benefit
 * counts the same, whatever it's worth: some are saved with no dollar value.
 * `todo` is still open right now, soonest deadline first.
 */
export function cardBenefitGoal(benefits) {
  const list = (benefits || []).filter(b => /chase/i.test(b.card) && b.total > 0);
  if (!list.length) return null;
  const share = b => Math.min(1, b.used / b.total);
  const sorted = [...list].sort((a, b) => a.done - b.done || String(a.by || '9').localeCompare(String(b.by || '9')) || a.name.localeCompare(b.name));
  return {
    // Rounded down, so 100% means all of it.
    pct: Math.floor((list.reduce((s, b) => s + share(b), 0) / list.length) * 100 + 1e-9),
    complete: list.filter(b => b.full >= b.total).length,
    count: list.length,
    todo: list.filter(b => !b.done).length,
    items: sorted.map(b => ({ ...b, share: share(b), note: benefitNote(b) })),
  };
}
