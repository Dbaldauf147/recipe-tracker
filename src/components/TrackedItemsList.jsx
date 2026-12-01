import { useEffect, useMemo, useState } from 'react';
import { auth } from '../firebase';
import { saveField } from '../utils/firestoreSync';
import { loadIngredients } from '../utils/ingredientsStore';
import { lookupEatenDate } from '../utils/eatenMatch';
import { markPurchased, purchaseHistory, setFinished, sinceDriver, unfinishedItems } from '../utils/pantryAutoAdd';
import { cleanMonths, formatMonths, inSeasonMonth } from '../utils/pantrySeasons';
import { SeasonPopover } from './SeasonPopover';
import styles from './GroceryStaples.module.css';

function daysSince(iso) {
  if (!iso) return null;
  const then = new Date(iso);
  if (isNaN(then)) return null;
  const now = new Date();
  return Math.max(0, Math.floor((now - then) / (1000 * 60 * 60 * 24)));
}

// Warmer tint as an item ages — lerp between a pale pink (7d) and deep red (120d).
function sinceBg(days) {
  if (days == null) return 'transparent';
  const clamped = Math.max(0, Math.min(120, days - 7));
  if (clamped <= 0) return 'transparent';
  const alpha = (clamped / 120) * 0.55;
  return `rgba(220, 38, 38, ${alpha.toFixed(2)})`;
}

export function TrackedItemsList({ storageKey, firestoreField, hideHeader, title, subtitle, highlightNames, initialItems, eatenMap, getEatenHistory, trackFinished }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [newQty, setNewQty] = useState('');
  const [newMeas, setNewMeas] = useState('');
  const [newName, setNewName] = useState('');
  const [showSuggestions, setShowSuggestions] = useState(false);
  // The season popup: { idx, anchorEl } — opened by clicking an item's name.
  const [seasonFor, setSeasonFor] = useState(null);
  const thisMonth = new Date().getMonth() + 1;
  // When the open item was last eaten and in which meals — re-read when the
  // log changes (eatenMap is rebuilt then).
  const seasonName = seasonFor ? items[seasonFor.idx]?.ingredient : null;
  const seasonHistory = useMemo(
    () => (seasonName && getEatenHistory ? getEatenHistory(seasonName) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- eatenMap changing means the log did
    [seasonName, getEatenHistory, eatenMap],
  );

  const allIngredientNames = useMemo(() => {
    const db = loadIngredients() || [];
    return [...new Set(db.filter(r => r.ingredient).map(r => r.ingredient.trim()))].sort();
  }, []);

  useEffect(() => {
    try {
      const data = localStorage.getItem(storageKey);
      const parsed = data ? JSON.parse(data) : null;
      if (Array.isArray(parsed) && parsed.length > 0) setItems(parsed);
      else if (initialItems) setItems(initialItems);
      else setItems([]);
    } catch { setItems([]); }
    setLoading(false);
  }, [storageKey]);

  useEffect(() => {
    if (loading) return;
    try { localStorage.setItem(storageKey, JSON.stringify(items)); } catch {}
    const user = auth.currentUser;
    if (user && firestoreField) saveField(user.uid, firestoreField, items);
    // Let parents that cache this list (e.g. ShoppingListPage's snacksList
    // used by Reset's lastPurchased bump) re-read the fresh data instead
    // of operating on a stale snapshot from initial mount.
    try { window.dispatchEvent(new Event('firestore-sync')); } catch { /* ignore */ }
  }, [items, loading, storageKey, firestoreField]);

  // Re-read from localStorage when Firestore pushes a sync (cross-device or
  // after first-mount user resolution). The content compare prevents a
  // dispatch-rehydrate loop: this component now dispatches firestore-sync
  // after every save, and without the compare we'd setItems → useEffect →
  // save → dispatch → onSync → setItems forever.
  useEffect(() => {
    function onSync() {
      try {
        const data = localStorage.getItem(storageKey);
        const parsed = data ? JSON.parse(data) : null;
        if (!Array.isArray(parsed)) return;
        if (JSON.stringify(parsed) !== JSON.stringify(items)) setItems(parsed);
      } catch { /* ignore */ }
    }
    window.addEventListener('firestore-sync', onSync);
    return () => window.removeEventListener('firestore-sync', onSync);
  }, [storageKey, items]);

  function commitAdd(name) {
    const trimmed = (name || newName).trim();
    if (!trimmed) { setAdding(false); return; }
    if (items.some(it => (it.ingredient || '').toLowerCase() === trimmed.toLowerCase())) {
      setAdding(false); setNewName(''); setNewQty(''); setNewMeas('');
      return;
    }
    setItems(prev => [...prev, markPurchased({
      quantity: newQty.trim(),
      measurement: newMeas.trim(),
      ingredient: trimmed,
    }, 'added')]);
    setNewName(''); setNewQty(''); setNewMeas('');
    setAdding(false);
  }

  function bumpItem(idx) {
    setItems(prev => prev.map((it, i) => (i === idx ? markPurchased(it, 'manual') : it)));
  }

  function toggleFinished(idx, finished) {
    setItems(prev => prev.map((it, i) => (i === idx ? setFinished(it, finished) : it)));
  }

  function removeItem(idx) {
    setItems(prev => prev.filter((_, i) => i !== idx));
    setSeasonFor(null);
  }

  // Months this item belongs on the list; [] = all year (the key is dropped).
  function setSeasonMonths(idx, months) {
    setItems(prev => prev.map((it, i) => {
      if (i !== idx) return it;
      const next = { ...it };
      if (months.length) next.seasonMonths = months;
      else delete next.seasonMonths;
      return next;
    }));
  }

  return (
    <div className={styles.panel}>
      {!hideHeader && (
        <h2 className={styles.heading}>{title}{subtitle && <span className={styles.subtitle}>{subtitle}</span>}</h2>
      )}
      {loading ? (
        <p className={styles.loading}>Loading...</p>
      ) : (
        <>
          {!adding ? (
            <button className={styles.addBtn} onClick={() => setAdding(true)}>+ Add item</button>
          ) : (
            <div style={{ position: 'relative', marginBottom: '0.5rem' }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) { setAdding(false); } }}>
              <div style={{ display: 'flex', gap: '0.3rem', alignItems: 'center' }}>
                <input className={styles.cellInput} type="text" value={newQty} onChange={e => setNewQty(e.target.value)} placeholder="Qty" style={{ width: '3rem' }} />
                <input className={styles.cellInput} type="text" value={newMeas} onChange={e => setNewMeas(e.target.value)} placeholder="Unit" style={{ width: '4rem' }} />
                <input
                  className={styles.cellInput}
                  type="text"
                  value={newName}
                  onChange={e => { setNewName(e.target.value); setShowSuggestions(true); }}
                  onKeyDown={e => {
                    if (e.key === 'Enter') commitAdd();
                    if (e.key === 'Escape') setAdding(false);
                  }}
                  onFocus={() => setShowSuggestions(true)}
                  onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
                  placeholder="Item name..."
                  autoFocus
                  style={{ flex: 1 }}
                />
                <button className={styles.addBtn} onClick={() => commitAdd()} style={{ margin: 0 }}>Add</button>
                <button className={styles.removeBtn} onClick={() => setAdding(false)}>&times;</button>
              </div>
              {showSuggestions && newName.trim().length >= 1 && (() => {
                const q = newName.trim().toLowerCase();
                const starts = allIngredientNames.filter(n => n.toLowerCase().startsWith(q)).slice(0, 8);
                const contains = allIngredientNames.filter(n => !n.toLowerCase().startsWith(q) && n.toLowerCase().includes(q)).slice(0, 4);
                const matches = [...starts, ...contains];
                if (matches.length === 0) return null;
                return (
                  <div className={styles.suggestions}>
                    {matches.map(n => (
                      <button key={n} className={styles.suggestionItem} onMouseDown={e => {
                        e.preventDefault();
                        commitAdd(n);
                      }}>{n}</button>
                    ))}
                  </div>
                );
              })()}
            </div>
          )}
          {trackFinished && (() => {
            const open = unfinishedItems(items).length;
            if (!open) return null;
            return (
              <p className={styles.finishHint}>
                Check off {open} bought snack{open === 1 ? '' : 's'} as done to add a new one to the shopping list.
              </p>
            );
          })()}
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Qty</th>
                <th>Unit</th>
                <th>Ingredient</th>
                <th>Since</th>
                {trackFinished && <th title="Check off a bought snack once it's finished">Done</th>}
                <th></th>
              </tr>
            </thead>
            <tbody>
              {[...items]
                .map((item, i) => {
                  const eaten = lookupEatenDate(item.ingredient, eatenMap);
                  // Use the more-recent of the meal-log eaten date and the
                  // manual lastPurchased bump. Reset Shopping List writes
                  // lastPurchased=today for everything on the list, so that
                  // should win over any older meal-log match.
                  let source = null;
                  if (eaten && item.lastPurchased) {
                    source = new Date(eaten) > new Date(item.lastPurchased) ? eaten : item.lastPurchased;
                  } else {
                    source = eaten || item.lastPurchased || null;
                  }
                  const d = daysSince(source);
                  // Never-eaten items sort above the oldest known date.
                  const sortValue = d == null ? Number.POSITIVE_INFINITY : d;
                  return { ...item, _i: i, _since: sortValue };
                })
                .sort((a, b) => {
                  if (b._since !== a._since) return b._since - a._since;
                  return (a.ingredient || '').localeCompare(b.ingredient || '');
                })
                .map(({ _i: i, _since, ...item }) => {
                  const highlighted = highlightNames && highlightNames.has((item.ingredient || '').toLowerCase().trim());
                  // Prefer the "eaten" date from the daily log (automatic
                  // tracking) over a manual lastPurchased bump.
                  const eatenDate = lookupEatenDate(item.ingredient, eatenMap);
                  let sourceDate = null;
                  if (eatenDate && item.lastPurchased) {
                    sourceDate = new Date(eatenDate) > new Date(item.lastPurchased) ? eatenDate : item.lastPurchased;
                  } else {
                    sourceDate = eatenDate || item.lastPurchased || null;
                  }
                  const since = daysSince(sourceDate);
                  const known = eatenDate
                    ? `Last eaten on ${eatenDate}`
                    : item.lastPurchased
                      ? `Marked purchased on ${item.lastPurchased.slice(0, 10)}`
                      : 'Never marked';
                  const sinceTitle = `${known} — click to reset to today`;
                  const months = cleanMonths(item.seasonMonths);
                  const offSeason = !inSeasonMonth(item, thisMonth);
                  return (
                    <tr
                      key={i}
                      className={`${highlighted ? styles.highlightRow : ''} ${offSeason ? styles.offSeasonRow : ''}`}
                      title={offSeason ? `Out of season — on the list ${formatMonths(months)}` : undefined}
                    >
                      <td><span className={styles.cellText}>{item.quantity}</span></td>
                      <td><span className={styles.cellText}>{item.measurement}</span></td>
                      <td>
                        {/* Click the name to pick the months it's on your list. */}
                        <button
                          type="button"
                          className={styles.seasonNameBtn}
                          onClick={e => {
                            const el = e.currentTarget;
                            setSeasonFor(cur => (cur?.idx === i ? null : { idx: i, anchorEl: el }));
                          }}
                          title="Months on your list, when you last ate it, and what Days Since counts from"
                        >
                          {item.ingredient}
                        </button>
                        {months.length > 0 && (
                          <span className={styles.seasonTag}>{formatMonths(months)}</span>
                        )}
                      </td>
                      {/* Only this cell resets the date. The whole row used to be
                          the button, so a stray click — reaching for the ×,
                          selecting the name — silently rewrote the item's history
                          to "today" with no undo. */}
                      <td
                        onClick={() => bumpItem(i)}
                        style={{ background: sinceBg(since), textAlign: 'right', fontVariantNumeric: 'tabular-nums', cursor: 'pointer' }}
                        title={sinceTitle}
                      >
                        <span className={styles.cellText}>{since == null ? '—' : since}</span>
                      </td>
                      {trackFinished && (
                        <td style={{ textAlign: 'center' }}>
                          {(item.onHand || item.finishedAt) && (
                            <input
                              type="checkbox"
                              className={styles.finishCheck}
                              checked={!item.onHand}
                              onChange={e => toggleFinished(i, e.target.checked)}
                              aria-label={`${item.ingredient} finished`}
                              title={item.onHand
                                ? 'Bought and not finished yet — check it off when it\'s gone'
                                : `Finished${item.finishedAt ? ` on ${item.finishedAt.slice(0, 10)}` : ''} — uncheck if there's still some left`}
                            />
                          )}
                        </td>
                      )}
                      <td>
                        <button
                          className={styles.removeBtn}
                          onClick={() => removeItem(i)}
                          title="Remove"
                        >
                          &times;
                        </button>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
          {seasonFor && items[seasonFor.idx] && (
            <SeasonPopover
              key={seasonFor.idx}
              anchorEl={seasonFor.anchorEl}
              item={items[seasonFor.idx]}
              history={seasonHistory}
              marks={purchaseHistory(items[seasonFor.idx])}
              since={(() => {
                const driver = sinceDriver(items[seasonFor.idx], eatenMap);
                return { ...driver, days: daysSince(driver.date) };
              })()}
              onChange={months => setSeasonMonths(seasonFor.idx, months)}
              onClose={() => setSeasonFor(null)}
            />
          )}
        </>
      )}
    </div>
  );
}
