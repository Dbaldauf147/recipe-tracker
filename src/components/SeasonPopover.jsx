import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MONTH_ABBR, SEASONS, cleanMonths, formatMonths, naturalSeasonMonths } from '../utils/pantrySeasons';
import styles from './SeasonPopover.module.css';

// "Which months should this be on my list?" for a Snacks / Fruit item, plus
// when the food is naturally in season (utils/pantrySeasons.js). Portalled to
// <body> with position: fixed next to the clicked name, so the grid widget's
// scroll box can't clip it; it follows the name on scroll.
export function SeasonPopover({ anchorEl, item, history, marks, since, onChange, onClose }) {
  const ref = useRef(null);
  const [style, setStyle] = useState(() => place(anchorEl));
  const closeRef = useRef(onClose);
  useLayoutEffect(() => { closeRef.current = onClose; });

  useEffect(() => {
    function follow() {
      if (!anchorEl.isConnected) { closeRef.current(); return; }
      setStyle(place(anchorEl));
    }
    function outside(e) {
      if (ref.current && !ref.current.contains(e.target) && !anchorEl.contains(e.target)) closeRef.current();
    }
    function esc(e) { if (e.key === 'Escape') closeRef.current(); }
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', esc);
    };
  }, [anchorEl]);

  const months = cleanMonths(item.seasonMonths);
  const picked = new Set(months);
  const natural = naturalSeasonMonths(item.ingredient);
  const nowMonth = new Date().getMonth() + 1;
  const set = next => onChange(cleanMonths(next));
  const toggle = m => set(picked.has(m) ? months.filter(x => x !== m) : [...months, m]);
  // A season button adds its months, or takes them away when all are on.
  const toggleSeason = s => {
    const allOn = s.months.every(m => picked.has(m));
    set(allOn ? months.filter(m => !s.months.includes(m)) : [...months, ...s.months]);
  };
  const same = (a, b) => a.length === b.length && a.every((m, i) => m === b[i]);

  return createPortal(
    <div className={styles.popover} style={style} ref={ref} role="dialog" aria-label={`Season for ${item.ingredient}`}>
      <div className={styles.title}>{item.ingredient}</div>

      <div className={styles.natural}>
        {natural ? (
          <>
            <span>
              In season: <strong>{formatMonths(natural)}</strong>
              {natural.length < 12 && (
                <span className={natural.includes(nowMonth) ? styles.nowIn : styles.nowOut}>
                  {natural.includes(nowMonth) ? ' · in season now' : ' · not in season now'}
                </span>
              )}
            </span>
            <span className={styles.hint}>Peak months in the Northeast US</span>
            {natural.length < 12 && !same(natural, months) && (
              <button type="button" className={styles.linkBtn} onClick={() => set(natural)}>
                Use these months
              </button>
            )}
          </>
        ) : (
          <span className={styles.hint}>No natural season on file — available year-round.</span>
        )}
      </div>

      <div className={styles.label}>Include on my list in</div>
      <div className={styles.seasons}>
        {SEASONS.map(s => {
          const on = s.months.every(m => picked.has(m));
          return (
            <button key={s.key} type="button" className={on ? styles.chipOn : styles.chip} aria-pressed={on} onClick={() => toggleSeason(s)}>
              {s.label}
            </button>
          );
        })}
        <button type="button" className={months.length === 0 ? styles.chipOn : styles.chip} aria-pressed={months.length === 0} onClick={() => set([])}>
          All year
        </button>
      </div>
      <div className={styles.months}>
        {MONTH_ABBR.map((abbr, i) => {
          const m = i + 1;
          const on = picked.has(m);
          return (
            <button
              key={abbr}
              type="button"
              className={`${on ? styles.monthOn : styles.month} ${natural?.includes(m) ? styles.monthNatural : ''}`}
              aria-pressed={on}
              title={natural?.includes(m) ? `${abbr} — naturally in season` : abbr}
              onClick={() => toggle(m)}
            >
              {abbr}
            </button>
          );
        })}
      </div>
      <div className={styles.summary}>
        {months.length === 0
          ? 'On the list all year.'
          : `On the list ${formatMonths(months)}${picked.has(nowMonth) ? '' : ' — skipped this month'}.`}
      </div>
      {/* What the table's Since number counts from (sinceDriver). */}
      {since && (
        <div className={styles.eaten}>
          <div className={styles.label}>Days since</div>
          {since.source == null ? (
            <span className={styles.hint}>— · never eaten in a logged meal or marked bought.</span>
          ) : (
            <>
              <div className={styles.eatenWhen}>
                <strong>{since.days ?? '—'}</strong> · counted from {formatDay(since.date)}
                {agoLabel(since.date) ? ` (${agoLabel(since.date)})` : ''}
              </div>
              <span className={styles.hint}>
                {since.source === 'eaten' ? 'When it was last eaten in a logged meal.' : BOUGHT_VIA[since.via] || BOUGHT_VIA.unknown}
                {since.source === 'purchased' && since.eaten
                  ? ` That is later than the last meal it was in (${formatDay(since.eaten)}), so it wins.`
                  : ''}
              </span>
            </>
          )}
        </div>
      )}
      {/* When it was last eaten, and in what (utils/pantryAutoAdd.js). */}
      {Array.isArray(history) && (
        <div className={styles.eaten}>
          <div className={styles.label}>Last eaten</div>
          {history.length === 0 ? (
            <span className={styles.hint}>Not in any logged meal yet.</span>
          ) : (
            <>
              <div className={styles.eatenWhen}>
                <strong>{formatDay(history[0].date)}</strong> · {agoLabel(history[0].date)}
              </div>
              <ul className={styles.eatenList}>
                {history.map(day => (
                  <li key={day.date}>
                    <span className={styles.eatenDate}>{formatDay(day.date)}</span>
                    <span>{day.meals.map(m => (m.solo ? `${m.name} (on its own)` : m.name)).join(', ')}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {/* Each day it was marked by hand rather than logged in a meal
          (purchaseHistory). Kept from the day this list was added, so
          earlier marks show only the most recent one. */}
      {Array.isArray(marks) && (
        <div className={styles.eaten}>
          <div className={styles.label}>Marked by hand</div>
          {marks.length === 0 ? (
            <span className={styles.hint}>Never marked. Click its Since number to mark it today.</span>
          ) : (
            <ul className={styles.eatenList}>
              {marks.map(m => (
                <li key={m.date}>
                  <span className={styles.eatenDate}>{formatDay(m.date)}</span>
                  <span>{MARK_VIA[m.via] || MARK_VIA.unknown}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className={styles.actions}>
        <button type="button" className={styles.done} onClick={onClose}>Done</button>
      </div>
    </div>,
    document.body,
  );
}

// Why an item's "marked bought" date was set (TrackedItem.lastPurchasedVia).
const BOUGHT_VIA = {
  reset: 'Marked bought when the shopping list was reset — it was on that list.',
  manual: 'Marked bought by a click on its Since number.',
  added: 'When it was added to this list.',
  unknown: 'When it was marked bought: the shopping list was reset with it on the list, its Since number was clicked, or it was added.',
};

const MARK_VIA = {
  reset: 'Shopping list reset',
  manual: 'Since number clicked',
  added: 'Added to this list',
  unknown: 'Marked (cause not recorded)',
};

// 'YYYY-MM-DD' as a local day (new Date(str) would read it as UTC midnight);
// a full timestamp (a "marked bought" date) as the local day it happened on.
function localDay(key) {
  const str = String(key);
  if (str.length > 10) {
    const t = new Date(str);
    return new Date(t.getFullYear(), t.getMonth(), t.getDate());
  }
  const [y, m, d] = str.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function formatDay(key) {
  const d = localDay(key);
  if (isNaN(d)) return key;
  const opts = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}
function agoLabel(key) {
  const now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - localDay(key)) / 86400000);
  if (!(days >= 0)) return '';
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

// Below the name, or above it when there isn't room; clamped to the screen.
function place(el) {
  const rect = el.getBoundingClientRect();
  const width = Math.min(300, window.innerWidth - 32);
  const left = Math.max(16, Math.min(rect.left, window.innerWidth - width - 16));
  const above = window.innerHeight - rect.bottom < 620 && rect.top > 620;
  return {
    left,
    width,
    top: above ? rect.top - 6 : rect.bottom + 6,
    transform: above ? 'translateY(-100%)' : undefined,
  };
}
