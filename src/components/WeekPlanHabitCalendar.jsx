import { useEffect, useMemo, useState } from 'react';
import { loadDailyLogForMerge } from '../utils/firestoreSync';
import { MAIN_MEALS } from '../utils/mealsTracked';
import { plannedWeekView } from '../utils/weeklyMealsMiss';

// In the Week Plan habit's popup: the seven days its "% of meals planned" rule
// counts, drawn on a calendar with each day's three meals, and how complete
// that week is. The phone has the same section (WeekPlanHabitCalendar.tsx).

const GREEN = '#16a34a';
const ACCENT = '#3B6B9C';
const muted = 'var(--color-text-muted, #64748b)';
const border = 'var(--color-border, #e2e8f0)';
const WEEKS_BACK = 8;
const MARK_TEXT = { done: '✓ Did it', exceeded: '★ Exceeded', skipped: '⏭ Skipped', missed: '✕ No' };

const pad2 = n => String(n).padStart(2, '0');
const todayKeyOf = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const fmt = (key, opts) => new Date(`${key}T12:00:00`).toLocaleDateString(undefined, opts);
const short = key => fmt(key, { month: 'short', day: 'numeric' });
const cap = s => s[0].toUpperCase() + s.slice(1);

export function WeekPlanHabitCalendar({ habit, rule, uid, habitLog, weekKeyOf }) {
  const [log, setLog] = useState(null); // null = loading, false = couldn't load
  const [back, setBack] = useState(0);
  useEffect(() => {
    let alive = true;
    const local = () => { try { return JSON.parse(localStorage.getItem('sunday-daily-log')) || {}; } catch { return {}; } };
    (uid ? loadDailyLogForMerge(uid) : Promise.resolve(local()))
      .then(l => { if (alive) setLog(l || {}); })
      .catch(() => { if (alive) setLog(false); });
    return () => { alive = false; };
  }, [uid]);

  const todayKey = todayKeyOf(new Date());
  const v = useMemo(
    () => plannedWeekView({ rule, habit, dailyLog: log || {}, todayKey, weekKeyOf, back }),
    [rule, habit, log, todayKey, weekKeyOf, back],
  );
  const mark = habitLog?.[v.key]?.[habit.id];
  const met = v.pct >= v.goal;

  const status = mark ? `This week is marked ${MARK_TEXT[mark] || mark}.`
    : back > 0 ? 'This week has no mark.'
    : v.needed === 0 ? 'Enough is planned. It ticks itself within the hour.'
    : v.possible ? `Plan ${v.needed} more meal${v.needed === 1 ? '' : 's'} to reach ${v.goal}%.`
    : `There aren’t enough meals left to plan to reach ${v.goal}%.`;
  const arrow = { width: 28, height: 28, borderRadius: 999, border: `1px solid ${border}`, background: 'var(--color-surface, #fff)', color: 'inherit', cursor: 'pointer', fontSize: '1rem', lineHeight: 1 };

  return (
    <section aria-label="Meals planned" style={{ marginBottom: '1.1rem', border: `1px solid ${border}`, borderRadius: 10, padding: '0.7rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: muted }}>Meals planned</div>
          <div style={{ fontSize: '0.95rem', fontWeight: 700 }}>{short(v.days[0])} – {short(v.days[6])}</div>
        </div>
        <button type="button" aria-label="Earlier week" style={{ ...arrow, opacity: back >= WEEKS_BACK ? 0.4 : 1 }} disabled={back >= WEEKS_BACK} onClick={() => setBack(b => b + 1)}>‹</button>
        <button type="button" aria-label="Later week" style={{ ...arrow, opacity: back === 0 ? 0.4 : 1 }} disabled={back === 0} onClick={() => setBack(b => b - 1)}>›</button>
      </div>

      {log === null && <p style={{ margin: '0.7rem 0 0', fontSize: '0.8rem', color: muted }}>Loading meals…</p>}
      {log === false && <p style={{ margin: '0.7rem 0 0', fontSize: '0.8rem', color: muted }}>Couldn’t load your meals. Close this and open it again.</p>}
      {log && (
        <>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 8 }}>
            <span style={{ fontSize: '1.4rem', fontWeight: 800, color: met ? GREEN : ACCENT }}>{v.pct}%</span>
            <span style={{ fontSize: '0.8rem', color: muted }}>{v.filled} of {v.total} meals · needs {v.goal}%</span>
          </div>
          <div style={{ position: 'relative', height: 8, borderRadius: 999, background: 'var(--color-surface-alt, #f1f5f9)', margin: '4px 0 10px' }}>
            <div style={{ width: `${v.pct}%`, height: '100%', borderRadius: 999, background: met ? GREEN : ACCENT }} />
            <div aria-hidden style={{ position: 'absolute', left: `${v.goal}%`, top: -3, bottom: -3, width: 2, marginLeft: -1, background: 'var(--color-text, #0f172a)' }} />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 4 }}>
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => (
              <div key={d} style={{ textAlign: 'center', fontSize: '0.65rem', fontWeight: 600, color: muted }}>{d}</div>
            ))}
            {v.cells.map(c => {
              const full = c.meals.length === MAIN_MEALS.length;
              const label = `${fmt(c.date, { weekday: 'long', month: 'short', day: 'numeric' })}: ${c.inWindow
                ? MAIN_MEALS.map(m => `${cap(m)} ${c.meals.includes(m) ? 'planned' : 'open'}`).join(', ')
                : c.isDue ? 'habit due, not counted' : 'not counted'}`;
              return (
                <div
                  key={c.date}
                  role="img"
                  aria-label={label}
                  title={label}
                  data-counted={c.inWindow || undefined}
                  style={{
                    minHeight: 46, padding: '4px 0', borderRadius: 7, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4,
                    border: c.isToday ? '2px solid var(--color-text, #0f172a)' : `1px solid ${c.inWindow ? (full ? GREEN : ACCENT) : 'transparent'}`,
                    background: c.inWindow ? (full ? `${GREEN}1f` : `${ACCENT}14`) : 'transparent',
                  }}
                >
                  <span style={{ fontSize: '0.8rem', fontWeight: c.inWindow ? 700 : 400, color: c.inWindow ? 'var(--color-text, #0f172a)' : muted }}>{Number(c.date.slice(8))}</span>
                  {c.inWindow ? (
                    <span style={{ display: 'flex', gap: 3 }}>
                      {MAIN_MEALS.map(m => (
                        <span key={m} style={{ width: 7, height: 7, borderRadius: 999, boxSizing: 'border-box', border: `1.5px solid ${c.meals.includes(m) ? GREEN : '#94a3b8'}`, background: c.meals.includes(m) ? GREEN : 'transparent' }} />
                      ))}
                    </span>
                  ) : c.isDue && <span style={{ fontSize: '0.6rem', fontWeight: 700, color: ACCENT }}>DUE</span>}
                </div>
              );
            })}
          </div>

          <p style={{ margin: '8px 0 0', fontSize: '0.8rem', fontWeight: 600 }}>{status}</p>
          {!mark && back === 0 && v.countedPct !== v.pct && (
            <p style={{ margin: '4px 0 0', fontSize: '0.74rem', lineHeight: 1.4, color: muted }}>
              Only meals from today on count towards the ✓, so this week is at {v.countedPct}% for that.
            </p>
          )}
          <p style={{ margin: '4px 0 0', fontSize: '0.74rem', lineHeight: 1.4, color: muted }}>
            Shaded days count. The dots are breakfast, lunch and dinner: filled means planned, logged, skipped or eating out.
          </p>
        </>
      )}
    </section>
  );
}
