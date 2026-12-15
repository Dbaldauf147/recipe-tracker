// The panel under a bad habit when you click it: pick how far back to look
// ("last N days / weeks / months / years", or all time), then see the slips in
// that window as a trend chart — plus every day as a tappable grid while the
// window is short enough for that to be readable.
//
// The window is saved on the habit (`badRange`), so it's remembered next visit
// and the phone opens the same one. ⚠️ Mirrors the mobile BadHabitDetail in
// HabitsScreen.tsx; the maths for both lives in utils/badHabits.js /
// badHabitTrend.ts.
import { useMemo, useState } from 'react';
import { ComposedChart, Bar, Line, LabelList, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import {
  BAD_HABIT_MARK, BAD_RANGE_PRESETS, BAD_GRID_MAX_DAYS, badHabitTrend, badRangeLabel,
  normalizeBadRange, dateOfDayKey, dayKeyOf, badLongestStreak, badSecondStreak, streakCellLook,
  BAD_UNTRACKED, isUntrackedDay, linearTrend,
} from '../utils/badHabits';
import { parseBadHabitPaste, importDateLabel } from '../utils/badHabitImport';

// Recharts colours must be literal hex — a CSS var doesn't resolve on an SVG attribute.
const BAR_RED = '#dc2626';
const TREND_LINE = '#0f172a';
const GRID_LINE = '#e2e8f0';    // --color-border
const AXIS_TEXT = '#64748b';    // --color-text-muted

const UNIT_OPTIONS = ['days', 'weeks', 'months', 'years'];
const BUCKET_NOUN = { day: 'Daily', week: 'Weekly', month: 'Monthly', year: 'Yearly' };
const FULL_BUCKET_DAYS = { week: 7, month: 28, year: 365 };

const chip = (on) => ({
  border: `1px solid ${on ? '#111' : 'var(--color-border, #e2e8f0)'}`,
  background: on ? '#111' : 'var(--color-surface, #fff)',
  color: on ? '#fff' : 'var(--color-text, #0f172a)',
  borderRadius: 999, padding: '0.25rem 0.7rem', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 600,
});
const field = { padding: '0.25rem 0.4rem', borderRadius: 6, border: '1px solid var(--color-border, #e2e8f0)', font: 'inherit', fontSize: '0.8rem' };
const subhead = { fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-text-secondary, #475569)', marginBottom: 6 };

function Stat({ value, label }) {
  return (
    <div style={{ minWidth: 88 }}>
      <div style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--color-text, #0f172a)' }}>{value}</div>
      <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted, #64748b)' }}>{label}</div>
    </div>
  );
}

function TrendTooltip({ active, payload, unit }) {
  if (!active || !payload?.length) return null;
  const b = payload[0].payload;
  const start = dateOfDayKey(b.key);
  const when = unit === 'day' && start
    ? start.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
    : unit === 'week' ? `Week of ${b.label}` : b.label;
  const partial = unit !== 'day' && b.days < FULL_BUCKET_DAYS[unit];
  return (
    <div style={{ background: '#fff', border: `1px solid ${GRID_LINE}`, borderRadius: 8, padding: '0.4rem 0.6rem', fontSize: '0.78rem' }}>
      <div style={{ fontWeight: 700 }}>{when}</div>
      {b.trend != null && <div style={{ color: AXIS_TEXT }}>Trend: {b.trend}</div>}
      {b.tracked === false
        ? <div>Not tracked</div>
        : <div>{b.count} {b.count === 1 ? 'time' : 'times'}{partial ? ` (${b.days} days in range)` : ''}{b.untracked ? ` · ${b.untracked} not tracked` : ''}</div>}
    </div>
  );
}

/**
 * Slips per bucket as bars. Used by the panel below and by the Bad tab's
 * "Bar chart" view, which draws one per card over the tab's History window.
 */
export function BadTrendChart({ trend, height = 190, hideEmpty = false, trendLine = false, labels = false }) {
  // Hide empty: only the bars with something in them, side by side. The trend
  // line is fitted to the bars as drawn, and never dips below zero.
  const data = useMemo(() => {
    const shown = hideEmpty ? trend.buckets.filter(b => b.count > 0) : trend.buckets;
    if (!trendLine) return shown;
    const fit = linearTrend(shown.map(b => b.count));
    return shown.map((b, i) => ({ ...b, trend: fit[i] == null ? null : Math.max(0, fit[i]) }));
  }, [trend.buckets, hideEmpty, trendLine]);
  if (!data.length) {
    return <div style={{ fontSize: '0.8rem', color: AXIS_TEXT, padding: '0.6rem 0' }}>Nothing logged in this range.</div>;
  }
  return (
    <div style={{ width: '100%', height }} data-bad-chart={trend.unit}>
      <ResponsiveContainer>
        <ComposedChart data={data} margin={{ top: labels ? 18 : 6, right: 8, bottom: 0, left: -18 }}>
          <CartesianGrid stroke={GRID_LINE} vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 11, fill: AXIS_TEXT }} interval="preserveStartEnd" minTickGap={14} />
          <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: AXIS_TEXT }} width={40} />
          <Tooltip content={<TrendTooltip unit={trend.unit} />} cursor={{ fill: '#fee2e2' }} />
          <Bar dataKey="count" fill={BAR_RED} radius={[3, 3, 0, 0]} maxBarSize={36} isAnimationActive={false}>
            {labels && <LabelList dataKey="count" position="top" formatter={v => (v ? v : '')} style={{ fontSize: 11, fontWeight: 700, fill: AXIS_TEXT }} />}
          </Bar>
          {trendLine && (
            <Line dataKey="trend" type="linear" stroke={TREND_LINE} strokeWidth={2} strokeDasharray="6 4" dot={false} activeDot={false} isAnimationActive={false} legendType="none" />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * "Import history": paste a column of dates (each one a time it happened), or a
 * date column beside a Yes/No or count column, straight from Excel or Sheets.
 * Shows what it read before anything is written. Opened from the "Import"
 * button on each bad habit's card; `onClose(message|null)` when done or cancelled.
 */
export function BadHistoryImport({ habit, habitLog, todayKey, onImport, onClose }) {
  const [text, setText] = useState('');
  const [clearClean, setClearClean] = useState(false);
  const [moveStart, setMoveStart] = useState(true);
  const res = useMemo(() => parseBadHabitPaste(text, dateOfDayKey(todayKey) || new Date()), [text, todayKey]);
  const has = (key) => (habitLog[key] || {})[habit.id] === BAD_HABIT_MARK;
  const newSlips = res.slips.filter(k => !has(k));
  const toClear = res.clean.filter(has);
  // Tracking began no later than the first day in the sheet — clean days before
  // the first slip only count toward a streak from the start date on.
  const earlierStart = res.firstKey && (!habit.startDate || res.firstKey < habit.startDate) ? res.firstKey : null;
  const writes = newSlips.length + (clearClean ? toClear.length : 0) + (moveStart && earlierStart ? 1 : 0);

  const run = () => {
    onImport(newSlips, clearClean ? toClear : [], moveStart ? earlierStart : null);
    const parts = [`Imported ${newSlips.length} ${newSlips.length === 1 ? 'day' : 'days'} it happened`];
    if (clearClean && toClear.length) parts.push(`cleared ${toClear.length}`);
    if (moveStart && earlierStart) parts.push(`tracking now starts ${importDateLabel(earlierStart)}`);
    onClose(`${parts.join(' · ')}.`);
  };

  return (
    <div data-bad-import style={{ marginBottom: '0.8rem', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 10, padding: '0.75rem' }}>
      <div style={subhead}>Import history from Excel</div>
      <p style={{ margin: '0 0 0.5rem', fontSize: '0.78rem', color: 'var(--color-text-muted, #64748b)', lineHeight: 1.45 }}>
        Copy the cells in Excel or Google Sheets and paste them here. Either a column of
        dates, one for each time it happened, or a date column next to a Yes/No (or count)
        column, one row per day. Header rows are skipped.
      </p>
      <textarea
        aria-label="Pasted history"
        value={text}
        onChange={e => setText(e.target.value)}
        placeholder={'Date\tHappened?\n1/3/2025\tYes\n1/4/2025\tNo'}
        rows={6}
        style={{ ...field, width: '100%', boxSizing: 'border-box', fontFamily: 'ui-monospace, monospace', fontSize: '0.78rem' }}
      />
      {text.trim() && (
        <div data-bad-import-summary style={{ fontSize: '0.8rem', margin: '0.5rem 0', lineHeight: 1.5 }}>
          {res.mode === null ? (
            <span style={{ color: BAR_RED }}>No dates found. Make sure one column holds dates like 1/3/2025.</span>
          ) : (
            <>
              <div>
                <strong>{res.slips.length}</strong> {res.slips.length === 1 ? 'day' : 'days'} it happened
                {res.mode === 'values' && <>, <strong>{res.clean.length}</strong> clean</>}
                {' · '}{importDateLabel(res.firstKey)} – {importDateLabel(res.lastKey)}
                {res.slips.length > newSlips.length && <span style={{ color: 'var(--color-text-muted, #64748b)' }}> ({res.slips.length - newSlips.length} already logged)</span>}
              </div>
              {(res.skippedRows > 0 || res.future > 0) && (
                <div style={{ color: 'var(--color-text-muted, #64748b)' }}>
                  {res.skippedRows > 0 && `Skipped ${res.skippedRows} ${res.skippedRows === 1 ? 'row' : 'rows'} without a date. `}
                  {res.future > 0 && `Left out ${res.future} future ${res.future === 1 ? 'date' : 'dates'}.`}
                </div>
              )}
              {res.unknown.length > 0 && (
                <div style={{ color: '#b45309' }}>
                  Couldn't read {res.unknown.map(([v, n]) => `"${v}"${n > 1 ? ` ×${n}` : ''}`).slice(0, 5).join(', ')}. Those rows are left alone. Use Yes/No or a number.
                </div>
              )}
              {toClear.length > 0 && (
                <label style={{ display: 'block', marginTop: 4 }}>
                  <input type="checkbox" checked={clearClean} onChange={e => setClearClean(e.target.checked)} />{' '}
                  Also remove the {toClear.length} {toClear.length === 1 ? 'slip' : 'slips'} already logged on days the sheet says were clean
                </label>
              )}
              {earlierStart && (
                <label style={{ display: 'block', marginTop: 4 }}>
                  <input type="checkbox" checked={moveStart} onChange={e => setMoveStart(e.target.checked)} />{' '}
                  Set this habit's start date to {importDateLabel(earlierStart)}{habit.startDate ? ` (now ${importDateLabel(habit.startDate)})` : ''}, so streaks count from there
                </label>
              )}
            </>
          )}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
        <button
          type="button"
          disabled={!writes}
          onClick={run}
          style={{ ...chip(true), opacity: writes ? 1 : 0.45, cursor: writes ? 'pointer' : 'default' }}
        >
          {newSlips.length ? `Import ${newSlips.length} ${newSlips.length === 1 ? 'day' : 'days'}` : 'Import'}
        </button>
        <button type="button" style={chip(false)} onClick={() => onClose(null)}>Cancel</button>
      </div>
    </div>
  );
}

export function BadHabitDetail({ habit, habitLog, todayKey, onCycleMark, onSaveRange, untracked = [], hideEmpty = false, trendLine = false, labels = false }) {
  const [range, setRange] = useState(() => normalizeBadRange(habit.badRange));
  // The number box keeps its own text, so clearing it to type "12" doesn't snap to 1.
  const [nText, setNText] = useState(String(range.n));
  const trend = useMemo(
    () => badHabitTrend(habit.id, habitLog, range, dateOfDayKey(todayKey) || new Date(), untracked),
    [habit.id, habitLog, range, todayKey, untracked],
  );

  const apply = (next) => {
    const r = normalizeBadRange(next);
    setRange(r);
    if (r.unit !== 'all') setNText(String(r.n));
    onSaveRange(r);
  };

  const gridKeys = useMemo(() => {
    if (trend.spanDays > BAD_GRID_MAX_DAYS) return null;
    const start = dateOfDayKey(trend.startKey);
    return Array.from({ length: trend.spanDays }, (_, i) =>
      dayKeyOf(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)));
  }, [trend.startKey, trend.spanDays]);
  const marked = (key) => (habitLog[key] || {})[habit.id] === BAD_HABIT_MARK;
  // The record and runner-up runs are all-time, not the window's — the same
  // gold and silver days as the card above.
  const record = useMemo(
    () => badLongestStreak(habit.id, habitLog, dateOfDayKey(todayKey) || new Date(), habit.startDate, untracked),
    [habit.id, habitLog, todayKey, habit.startDate, untracked],
  );
  const second = useMemo(
    () => badSecondStreak(habit.id, habitLog, dateOfDayKey(todayKey) || new Date(), habit.startDate, untracked),
    [habit.id, habitLog, todayKey, habit.startDate, untracked],
  );
  const startDate = dateOfDayKey(trend.startKey);

  return (
    <div style={{ marginTop: '0.85rem', paddingTop: '0.85rem', borderTop: '1px solid var(--color-border, #e2e8f0)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: '0.75rem' }}>
        {BAD_RANGE_PRESETS.map(p => (
          <button key={p.label} type="button" style={chip(range.unit === p.unit && (p.unit === 'all' || range.n === p.n))} onClick={() => apply(p)}>
            {p.label}
          </button>
        ))}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 6, fontSize: '0.8rem', color: 'var(--color-text-muted, #64748b)' }}>
          Last
          <input
            type="number" min={1} max={999}
            value={range.unit === 'all' ? '' : nText}
            placeholder="N"
            aria-label="How many"
            onChange={e => {
              setNText(e.target.value);
              const n = Number(e.target.value);
              if (n >= 1) apply({ n, unit: range.unit === 'all' ? 'months' : range.unit });
            }}
            onBlur={() => setNText(String(range.n))}
            style={{ ...field, width: 58 }}
          />
          <select
            value={range.unit === 'all' ? '' : range.unit}
            aria-label="Unit"
            onChange={e => apply({ n: Number(nText) || range.n, unit: e.target.value })}
            style={field}
          >
            {range.unit === 'all' && <option value="" disabled>—</option>}
            {UNIT_OPTIONS.map(u => <option key={u} value={u}>{u}</option>)}
          </select>
        </span>
      </div>

      <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted, #64748b)', marginBottom: '0.6rem' }}>
        <strong style={{ color: 'var(--color-text, #0f172a)' }}>{badRangeLabel(range)}</strong>
        {startDate && ` · ${startDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} – today (${trend.spanDays} ${trend.spanDays === 1 ? 'day' : 'days'})`}
      </div>

      <div style={{ display: 'flex', gap: '1.2rem', flexWrap: 'wrap', marginBottom: '0.9rem' }}>
        <Stat value={trend.total} label={trend.total === 1 ? 'time it happened' : 'times it happened'} />
        <Stat value={trend.cleanDays} label="clean days" />
        {trend.untrackedDays > 0 && <Stat value={trend.untrackedDays} label="not tracked" />}
        <Stat value={trend.longestClean} label="longest clean run" />
        <Stat value={trend.perWeek} label="per week, avg" />
      </div>

      <div style={subhead}>{BUCKET_NOUN[trend.unit]} trend</div>
      <BadTrendChart trend={trend} hideEmpty={hideEmpty} trendLine={trendLine} labels={labels} />

      {gridKeys && (
        <>
          <div style={{ ...subhead, marginTop: '0.8rem' }}>Every day — click to log or unlog</div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {gridKeys.map((key, i) => {
              const on = marked(key);
              const look = on ? null : isUntrackedDay(untracked, key)
                ? { ...BAD_UNTRACKED, borderStyle: 'solid', title: ' — not tracked' }
                : streakCellLook(record, second, key);
              const d = dateOfDayKey(key);
              const isToday = key === todayKey;
              return (
                <button
                  key={key}
                  type="button"
                  data-record={look?.kind === 'record' ? 'true' : undefined}
                  data-second={look?.kind === 'second' ? 'true' : undefined}
                  title={`${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}${on ? ' — logged' : look ? look.title : ''}`}
                  onClick={() => onCycleMark(habit.id, key, on ? null : BAD_HABIT_MARK)}
                  style={{
                    width: 30, height: 34, borderRadius: 6, cursor: 'pointer', padding: 0,
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                    border: isToday ? `2px ${look?.borderStyle || 'solid'} ${on ? BAR_RED : look ? look.border : '#94a3b8'}` : `1px ${look?.borderStyle || 'solid'} ${look ? look.border : 'var(--color-border, #e2e8f0)'}`,
                    background: on ? BAR_RED : look ? look.background : 'var(--color-surface, #fff)',
                    color: on ? '#fff' : look ? look.color : 'var(--color-text-muted, #94a3b8)',
                    fontSize: '0.66rem', fontWeight: 700, lineHeight: 1.05,
                  }}
                >
                  {/* Month name on the 1st and the first cell, weekday letter otherwise. */}
                  <span style={{ fontSize: '0.52rem', fontWeight: 600, opacity: 0.85 }}>
                    {d.getDate() === 1 || i === 0
                      ? d.toLocaleDateString(undefined, { month: 'short' })
                      : ['S', 'M', 'T', 'W', 'T', 'F', 'S'][d.getDay()]}
                  </span>
                  <span>{d.getDate()}</span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
