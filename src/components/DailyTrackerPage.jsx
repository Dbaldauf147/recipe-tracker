import React, { useState, useEffect, useRef, useMemo } from 'react';
import { NUTRIENTS, fetchNutritionForIngredient, fetchNutritionForRecipe, effectiveCalorieGoal, whoopBudgetEnabled, whoopCaloriesForDate } from '../utils/nutrition';
import { mealsLoggedBefore } from '../utils/mealsLoggedBefore';
import { loadIngredients } from '../utils/ingredientsStore';
import { dayTotals, convertSupplementAmount, resolveSupplements } from '../utils/dailyTotals';
import { ingredientMatchScore } from '../utils/ingredientMatch';
import { getSizeGrams } from '../utils/units';
import { saveField, loadField, loadRestaurants, saveRestaurants, saveSpotForOwner, loadDailyLogFromFirestore, loadFriends, getUsername, shareMeal, subscribeSpotVisits } from '../utils/firestoreSync';
import { fillMealGapsFromVisits } from '../utils/visitMealFill';
import { recordDailyLogEdit, flushDailyLog, pendingDailyLogDates } from '../utils/dailyLogSync';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine, Legend, CartesianGrid, Area, ComposedChart } from 'recharts';
import { RecipeDetail } from './RecipeDetail';
import styles from './DailyTrackerPage.module.css';
import { WEEK_RANGE, chartRangeDates, weekRangeLabel, splitPlanned, uniqueSeries, planKey, isPlanKey } from '../utils/chartRange';
import { parseQuantity } from '../utils/parseQuantity';

import { setEventTag, eventTagOf, suggestedEventNames } from '../utils/specialMeals';

const DAILY_LOG_KEY = 'sunday-daily-log';
const GOALS_KEY = 'sunday-nutrition-goals';
const NUTRITION_CACHE_KEY = 'sunday-nutrition-cache';

const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'];
const MEAL_LABELS = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Desserts, Snacks & Drinks' };

const UNDER_IS_GOOD = new Set(['calories', 'carbs', 'fat', 'saturatedFat', 'sugar', 'addedSugar', 'fiber', 'sodium', 'potassium']);

const MEASUREMENT_OPTIONS = ['g', 'grams', 'oz', 'ounces', 'cup', 'cups', 'tbsp', 'tsp', 'ml', 'piece', 'pieces', 'slice', 'slices', 'can', 'cans', 'lb', 'lbs'];

const CHART_COLORS = ['#c96442', '#6366f1', '#22c55e', '#f59e0b', '#ec4899', '#06b6d4'];

// Short labels for inline nutrient chips on entry rows
const SHORT_LABELS = {
  calories: 'cal', protein: 'pro', carbs: 'carb', fat: 'fat',
  saturatedFat: 'sat', sugar: 'sugar', addedSugar: 'added', fiber: 'fiber',
  sodium: 'salt', potassium: 'K', calcium: 'Ca', iron: 'Fe',
  magnesium: 'Mg', zinc: 'Zn', vitaminB12: 'B12', vitaminC: 'vit C',
  leucine: 'leu', omega3: 'ω3', vegServings: 'veg', fruitServings: 'fruit',
};

const DEFAULT_ENTRY_KEYS = ['calories', 'protein', 'carbs', 'fat'];

function fmtNutrient(value, nutrientKey) {
  const v = value || 0;
  const n = NUTRIENTS.find(x => x.key === nutrientKey);
  if (!n) return String(Math.round(v));
  const rounded = Math.round(v * Math.pow(10, n.decimals)) / Math.pow(10, n.decimals);
  const suffix = n.unit ? n.unit : '';
  return `${rounded}${suffix}`;
}

const CHART_RANGES = [{ days: 7, label: '7d' }, { days: 14, label: '14d' }, { days: 30, label: '30d' }, { days: 90, label: '3mo' }, { days: 365, label: '1yr' }];

// Range picker shared by the three charts. The week option appears only when
// the chart sits under a week table (weekStart given).
function RangeToggle({ range, setRange, weekStart }) {
  const options = weekStart
    ? [{ days: WEEK_RANGE, label: weekRangeLabel(weekStart, todayStr()) }, ...CHART_RANGES]
    : CHART_RANGES;
  return (
    <div className={styles.rangeToggle}>
      {options.map(r => (
        <button
          key={r.days}
          className={range === r.days ? styles.rangeBtnActive : styles.rangeBtn}
          onClick={() => setRange(r.days)}
        >
          {r.label}
        </button>
      ))}
    </div>
  );
}

function PlannedNote({ rows, keys }) {
  const today = todayStr();
  if (!rows.some(r => r.dateStr > today && keys.some(k => r[planKey(k)] != null))) return null;
  return <div className={styles.chartPlannedNote}>Dashed = planned, not eaten yet</div>;
}

// Dashed counterpart of a chart line, for days that haven't happened. Returned
// as an element (not a component) because recharts reads its children's types.
function plannedLine(key, color, name) {
  return (
    <Line key={planKey(key)} type="monotone" dataKey={planKey(key)} stroke={color} strokeWidth={2} strokeDasharray="5 4" strokeOpacity={0.7} dot={{ r: 3, fill: '#fff', stroke: color, strokeWidth: 1.5, strokeDasharray: '0' }} activeDot={{ r: 5, fill: color, stroke: '#fff', strokeWidth: 2 }} name={name} legendType="none" />
  );
}

function ChartTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const unique = uniqueSeries(payload);
  return (
    <div style={{
      background: 'rgba(255,255,255,0.95)',
      border: '1px solid #e5e7eb',
      borderRadius: '8px',
      padding: '0.5rem 0.75rem',
      boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
      fontSize: '0.8rem',
    }}>
      <div style={{ fontWeight: 600, marginBottom: '0.25rem', color: '#374151' }}>{label}{isPlanKey(unique[0]?.dataKey) ? ' (planned)' : ''}</div>
      {unique.map(p => (
        <div key={p.dataKey} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '1px 0' }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: p.color, display: 'inline-block' }} />
          <span style={{ color: '#6b7280' }}>{p.name}:</span>
          <span style={{ fontWeight: 600, color: '#111827' }}>{p.value}%</span>
        </div>
      ))}
    </div>
  );
}

const DAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function chartDateLabel(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return `${DAY_ABBR[dt.getDay()]} ${m}/${d}`;
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

function shiftDate(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// The 7 date strings (Sunday→Saturday) of the prepare week containing `anchorStr`.
// Matches WeeklyView's prepare-mode anchoring so the table, the auto-distribution
// effect, and cell-drop fills all operate on the same visible week.
function prepareWeekDays(anchorStr) {
  const [y, m, d] = anchorStr.split('-').map(Number);
  const anchor = new Date(y, m - 1, d);
  anchor.setDate(anchor.getDate() - anchor.getDay()); // back to Sunday
  const out = [];
  for (let i = 0; i < 7; i++) {
    const dd = new Date(anchor);
    dd.setDate(anchor.getDate() + i);
    out.push(`${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, '0')}-${String(dd.getDate()).padStart(2, '0')}`);
  }
  return out;
}

// `count` consecutive date keys starting at `startStr`. Unlike
// prepareWeekDays this isn't pinned to a Sun→Sat week, so a run of leftovers
// that starts on a Friday can carry on into the following week.
function daysFrom(startStr, count) {
  const [y, m, d] = String(startStr).split('-').map(Number);
  if (!y || !m || !d) return [];
  const out = [];
  for (let i = 0; i < count; i++) {
    const dd = new Date(y, m - 1, d + i);
    out.push(`${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, '0')}-${String(dd.getDate()).padStart(2, '0')}`);
  }
  return out;
}

function uuid() {
  return crypto.randomUUID();
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}

function loadDailyLog() {
  try {
    const raw = localStorage.getItem(DAILY_LOG_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/**
 * Save an edit to the meal log. Pass the copy you edited as `prevLog`: only
 * the dates that differ are written, laid over the server's latest copy, so a
 * view holding an old copy can't put the old week back over meals logged
 * since (see utils/dailyLogSync.js).
 */
export function saveDailyLog(log, user, prevLog) {
  recordDailyLogEdit(prevLog, log, user);
}

function loadGoals() {
  try {
    const raw = localStorage.getItem(GOALS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveGoalField(key, value) {
  try {
    const raw = localStorage.getItem(GOALS_KEY);
    const goals = raw ? JSON.parse(raw) : {};
    goals[key] = value;
    localStorage.setItem(GOALS_KEY, JSON.stringify(goals));
    window.dispatchEvent(new Event('goals-updated'));
  } catch {
    // Best-effort — quota errors etc. just drop the change.
  }
}

// Per-nutrient line colors for the "% of Daily Target" chart, keyed by
// nutrient (e.g. { protein: '#dc2626' }). Synced to Firestore so the mobile
// app shares the same palette.
const MEAL_CHART_COLORS_KEY = 'sunday-meal-chart-colors';
function loadMealChartColors() {
  try {
    const raw = localStorage.getItem(MEAL_CHART_COLORS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}
function saveMealChartColors(colors, user) {
  try {
    localStorage.setItem(MEAL_CHART_COLORS_KEY, JSON.stringify(colors));
    window.dispatchEvent(new Event('meal-colors-updated'));
  } catch {
    // Best-effort.
  }
  if (user) {
    try { saveField(user.uid, 'mealChartColors', colors); } catch { /* ignore */ }
  }
}

function loadNutritionCache() {
  try {
    return JSON.parse(localStorage.getItem(NUTRITION_CACHE_KEY) || '{}');
  } catch {
    return {};
  }
}

// Get totals from cache entry, handling both formats:
// NutritionPanel format: { data: { items, totals }, fingerprint }
// DailyTracker format: { items, totals }
function getCachedTotals(cacheEntry) {
  if (!cacheEntry) return null;
  if (cacheEntry.totals) return cacheEntry.totals;
  if (cacheEntry.data?.totals) return cacheEntry.data.totals;
  return null;
}

// Get items array from cache entry (both formats)
function getCachedItems(cacheEntry) {
  if (!cacheEntry) return null;
  if (cacheEntry.items) return cacheEntry.items;
  if (cacheEntry.data?.items) return cacheEntry.data.items;
  return null;
}

/**
 * Compute nutrition for a portion weight, matching NutritionPanel exactly.
 * Splits main vs topping (per-meal) ingredients:
 *   portion nutrition = (mainTotals * weightFraction) + toppingTotals
 * This matches recipe page: perServing = (main / servings) + topping
 */
function computeWeightNutrition(cacheEntry, recipeIngredients, weightFraction) {
  const items = getCachedItems(cacheEntry);
  const totals = getCachedTotals(cacheEntry);
  if (!totals) return null;

  // If no items array, fall back to simple scaling
  if (!items || !recipeIngredients) {
    const result = {};
    for (const n of NUTRIENTS) result[n.key] = Math.round(((totals[n.key] || 0) * weightFraction) * 10) / 10;
    return result;
  }

  // Split main vs topping, matching NutritionPanel logic
  const mainTotals = {};
  const toppingTotals = {};
  for (const n of NUTRIENTS) { mainTotals[n.key] = 0; toppingTotals[n.key] = 0; }

  const filtered = recipeIngredients.filter(row => (row.ingredient || '').trim());
  items.forEach((item, i) => {
    const isTopping = filtered[i]?.topping;
    for (const n of NUTRIENTS) {
      if (isTopping) {
        toppingTotals[n.key] += item.nutrients?.[n.key] || 0;
      } else {
        mainTotals[n.key] += item.nutrients?.[n.key] || 0;
      }
    }
  });

  // portion = (main * weightFraction) + topping (full value per serving)
  const result = {};
  for (const n of NUTRIENTS) {
    result[n.key] = Math.round(((mainTotals[n.key] * weightFraction) + toppingTotals[n.key]) * 10) / 10;
  }
  return result;
}

function scaleNutrition(nutrition, factor) {
  const scaled = {};
  for (const n of NUTRIENTS) {
    scaled[n.key] = Math.round((nutrition[n.key] || 0) * factor * 10) / 10;
  }
  return scaled;
}

/**
 * Compute per-serving nutrition.
 * Main/batch ingredients: divide by recipeServings.
 * Topping/per-meal ingredients (ing.topping === true): keep as-is (already per serving).
 * Formula: perServing = (mainTotal / servings) + toppingTotal
 */
function computePerServing(cacheEntry, recipeIngredients, recipeServings) {
  const items = getCachedItems(cacheEntry);
  const totals = getCachedTotals(cacheEntry);
  if (!totals) return null;

  // If we have per-ingredient data, split main vs topping
  if (items && recipeIngredients && items.length === recipeIngredients.length) {
    const perServing = {};
    for (const n of NUTRIENTS) perServing[n.key] = 0;
    recipeIngredients.forEach((ing, idx) => {
      const ingNut = items[idx]?.nutrients || {};
      // Toppings are per-meal — don't divide. Main ingredients — divide by servings.
      const divisor = ing.topping ? 1 : (recipeServings || 1);
      for (const n of NUTRIENTS) perServing[n.key] += (ingNut[n.key] || 0) / divisor;
    });
    return perServing;
  }

  // Fallback: no per-ingredient data, just divide total by servings
  const perServing = {};
  for (const n of NUTRIENTS) perServing[n.key] = (totals[n.key] || 0) / (recipeServings || 1);
  return perServing;
}

/* ── Recipe Combobox ── */
export function RecipeCombobox({ recipes, value, onSelect }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  const selected = value ? recipes.find(r => r.id === value) : null;

  const filtered = query
    ? recipes.filter(r => r.title.toLowerCase().includes(query.toLowerCase()))
    : recipes;

  useEffect(() => {
    function handleClick(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  return (
    <div className={styles.comboWrap} ref={wrapRef}>
      <input
        className={styles.comboInput}
        type="text"
        placeholder="Search recipes..."
        value={open ? query : (selected?.title || '')}
        onChange={e => { setQuery(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
      />
      {selected && !open && (
        <button className={styles.comboClear} onClick={() => { onSelect(''); setQuery(''); }} aria-label="Clear">&times;</button>
      )}
      {open && (
        <div className={styles.comboDropdown}>
          {filtered.length === 0 ? (
            <div className={styles.comboEmpty}>No matches</div>
          ) : (
            filtered.map(r => (
              <div
                key={r.id}
                className={styles.comboOption}
                onMouseDown={() => { onSelect(r.id); setQuery(''); setOpen(false); }}
              >
                {r.title}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/* ── Ingredient Combobox ── */
function IngredientCombobox({ value, onChange, onSelect }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  const ingredientsDb = useMemo(() => {
    const data = loadIngredients();
    if (!data) return [];
    return data
      .filter(item => (item.ingredient || '').trim())
      .sort((a, b) => (a.ingredient || '').localeCompare(b.ingredient || ''));
  }, []);

  // Rank matches by relevance (exact/prefix first) so the user's own DB
  // entries surface at the top, not buried in alphabetical order. ingredientsDb
  // is already alphabetical, so the idx tiebreak keeps A→Z within equal scores.
  const filtered = value
    ? ingredientsDb
        .filter(item => item.ingredient.toLowerCase().includes(value.toLowerCase()))
        .map((item, idx) => ({ item, idx, score: ingredientMatchScore(item.ingredient || '', value) }))
        .sort((a, b) => a.score - b.score || a.idx - b.idx)
        .slice(0, 50)
        .map(s => s.item)
    : ingredientsDb.slice(0, 50);

  useEffect(() => {
    function handleClick(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  return (
    <div className={styles.comboWrap} ref={wrapRef}>
      <input
        className={styles.comboInput}
        type="text"
        placeholder="Search ingredients..."
        value={value}
        onChange={e => { onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
      />
      {value && !open && (
        <button className={styles.comboClear} onClick={() => { onChange(''); }} aria-label="Clear">&times;</button>
      )}
      {open && filtered.length > 0 && (
        <div className={styles.comboDropdown}>
          {filtered.map((item, i) => (
            <div
              key={i}
              className={styles.comboOption}
              onMouseDown={() => { onSelect(item); setOpen(false); }}
            >
              {item.ingredient}
              {item.brand && <span className={styles.entryBrand} style={{ marginLeft: '0.4rem' }}>{item.brand}</span>}
              {item.measurement && <span style={{ color: 'var(--color-text-muted)', fontSize: '0.72rem', marginLeft: '0.5rem' }}>({item.measurement})</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── Mini Month Calendar ── */
function MiniCalendar({ date, setDate, dailyLog }) {
  const today = todayStr();
  const [y, m, d] = date.split('-').map(Number);
  const [viewMonth, setViewMonth] = useState(m - 1);
  const [viewYear, setViewYear] = useState(y);

  // Update view month when date changes to a different month
  useEffect(() => {
    const [cy, cm] = date.split('-').map(Number);
    setViewMonth(cm - 1);
    setViewYear(cy);
  }, [date]);

  const monthLabel = new Date(viewYear, viewMonth).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

  // Days of week headers
  const dayHeaders = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

  // Build calendar grid
  const firstDay = new Date(viewYear, viewMonth, 1);
  const startDow = firstDay.getDay();
  const mondayStart = startDow === 0 ? 6 : startDow - 1; // Monday = 0
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();

  const cells = [];

  function buildCell(year, month, day) {
    const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const dayData = dailyLog[dateStr];
    const entries = dayData?.entries || [];
    let mainMealCount = (dayData?.skippedMeals || []).length;
    for (const entry of entries) {
      const slot = entry.mealSlot && ['breakfast', 'lunch', 'dinner'].includes(entry.mealSlot) ? entry.mealSlot : null;
      if (slot) mainMealCount++;
    }
    return {
      dateStr,
      day,
      isSelected: dateStr === date,
      isToday: dateStr === today,
      hasEntries: entries.length > 0 || !!dayData?.daySkipped,
      fullDay: mainMealCount >= 3,
      isOtherMonth: month !== viewMonth || year !== viewYear,
    };
  }

  // Previous month trailing days
  const prevMonthDays = new Date(viewYear, viewMonth, 0).getDate();
  const prevM = viewMonth === 0 ? 11 : viewMonth - 1;
  const prevY = viewMonth === 0 ? viewYear - 1 : viewYear;
  for (let i = mondayStart - 1; i >= 0; i--) {
    cells.push(buildCell(prevY, prevM, prevMonthDays - i));
  }

  // Current month days
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(buildCell(viewYear, viewMonth, d));
  }

  // Next month leading days (fill to complete last week)
  const nextM = viewMonth === 11 ? 0 : viewMonth + 1;
  const nextY = viewMonth === 11 ? viewYear + 1 : viewYear;
  const remaining = cells.length % 7 === 0 ? 0 : 7 - (cells.length % 7);
  for (let d = 1; d <= remaining; d++) {
    cells.push(buildCell(nextY, nextM, d));
  }

  function prevMonth() {
    if (viewMonth === 0) { setViewMonth(11); setViewYear(v => v - 1); }
    else setViewMonth(v => v - 1);
  }
  function nextMonth() {
    if (viewMonth === 11) { setViewMonth(0); setViewYear(v => v + 1); }
    else setViewMonth(v => v + 1);
  }

  return (
    <div className={styles.miniCal}>
      <div className={styles.miniCalHeader}>
        <button className={styles.miniCalArrow} onClick={prevMonth}>&larr;</button>
        <span className={styles.miniCalMonth}>{monthLabel}</span>
        <button className={styles.miniCalArrow} onClick={nextMonth}>&rarr;</button>
      </div>
      <div className={styles.miniCalGrid}>
        {dayHeaders.map((h, i) => (
          <span key={i} className={styles.miniCalDowHeader}>{h}</span>
        ))}
        {cells.map((cell) => (
          <button
            key={cell.dateStr}
            className={`${styles.miniCalCell} ${cell.isSelected ? styles.miniCalSelected : ''} ${cell.isToday ? styles.miniCalToday : ''} ${cell.fullDay && !cell.isOtherMonth ? styles.miniCalFullDay : ''} ${cell.isOtherMonth ? styles.miniCalOtherMonth : ''}`}
            onClick={() => setDate(cell.dateStr)}
          >
            {cell.day}
            {cell.fullDay && !cell.isOtherMonth && <span className={styles.miniCalStar}>&#x2B50;</span>}
            {cell.hasEntries && !cell.fullDay && !cell.isOtherMonth && <span className={styles.miniCalDot} />}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ── Date Navigator ── */
function DateNavigator({ date, setDate }) {
  return (
    <div className={styles.dateNav}>
      <button className={styles.dateArrow} onClick={() => setDate(shiftDate(date, -1))}>&larr;</button>
      <span className={styles.dateLabel}>{formatDate(date)}</span>
      <button className={styles.dateArrow} onClick={() => setDate(shiftDate(date, 1))}>&rarr;</button>
    </div>
  );
}

function categoryToSlot(category) {
  if (category === 'breakfast') return 'breakfast';
  if (category === 'lunch-dinner') {
    return new Date().getHours() < 15 ? 'lunch' : 'dinner';
  }
  if (category === 'desserts' || category === 'dessert' || category === 'snacks' || category === 'drinks') return 'snack';
  const hour = new Date().getHours();
  if (hour < 11) return 'breakfast';
  if (hour < 15) return 'lunch';
  if (hour < 21) return 'dinner';
  return 'snack';
}

/* ── Custom Meal Modal ── */
function CustomMealModal({ onAdd, onClose }) {
  const [mealName, setMealName] = useState('Custom meal');
  const [mealSlotChoice, setMealSlotChoice] = useState('lunch');
  const [mealIngredients, setMealIngredients] = useState([]);
  const [mealIngName, setMealIngName] = useState('');
  const [mealIngQty, setMealIngQty] = useState('');
  const [mealIngUnit, setMealIngUnit] = useState('g');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  function addMealIngredient() {
    if (!mealIngName.trim()) return;
    setMealIngredients(prev => [...prev, {
      id: uuid(),
      ingredient: mealIngName.trim(),
      quantity: mealIngQty || '1',
      measurement: mealIngUnit,
    }]);
    setMealIngName('');
    setMealIngQty('');
    setMealIngUnit('g');
  }

  function removeMealIngredient(id) {
    setMealIngredients(prev => prev.filter(i => i.id !== id));
  }

  async function handleSubmit() {
    if (!mealName.trim() || mealIngredients.length === 0) return;
    setLoading(true);
    setError('');
    try {
      const totalNutrition = {};
      for (const n of NUTRIENTS) totalNutrition[n.key] = 0;

      const ingredientNutrition = [];
      for (const ing of mealIngredients) {
        const result = await fetchNutritionForIngredient({
          ingredient: ing.ingredient,
          quantity: ing.quantity,
          measurement: ing.measurement,
        });
        const ingNutrients = {};
        if (result?.nutrients) {
          for (const n of NUTRIENTS) {
            totalNutrition[n.key] += result.nutrients[n.key] || 0;
            ingNutrients[n.key] = result.nutrients[n.key] || 0;
          }
        }
        ingredientNutrition.push({
          name: `${ing.quantity} ${ing.measurement} ${ing.ingredient}`.trim(),
          ingredient: ing.ingredient,
          quantity: ing.quantity,
          measurement: ing.measurement,
          nutrition: ingNutrients,
          source: result?.source || 'unknown',
        });
      }

      onAdd({
        id: uuid(),
        type: 'custom_meal',
        recipeName: mealName.trim(),
        ingredients: mealIngredients.map(i => `${i.quantity} ${i.measurement} ${i.ingredient}`),
        ingredientNutrition,
        mealSlot: mealSlotChoice,
        timestamp: new Date().toISOString(),
        nutrition: totalNutrition,
      });

      onClose();
    } catch (err) {
      setError('Failed to look up nutrition for one or more ingredients.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={styles.modalOverlay} onClick={onClose}>
      <div className={styles.modalContent} onClick={e => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <h3 className={styles.modalTitle}>Custom Meal</h3>
          <button className={styles.modalClose} onClick={onClose}>&times;</button>
        </div>

        <div className={styles.formRow}>
          <div className={styles.formField}>
            <span className={styles.formLabel}>Meal Name</span>
            <input className={styles.formInput} type="text" placeholder="e.g. Chicken Stir Fry" value={mealName} onChange={e => setMealName(e.target.value)} />
          </div>
          <div className={styles.formFieldSmall}>
            <span className={styles.formLabel}>Meal</span>
            <select className={styles.formSelect} value={mealSlotChoice} onChange={e => setMealSlotChoice(e.target.value)}>
              {MEAL_SLOTS.map(s => <option key={s} value={s}>{MEAL_LABELS[s]}</option>)}
            </select>
          </div>
        </div>

        <div className={styles.mealIngSection}>
          <span className={styles.mealIngHeading}>Ingredients</span>
          {mealIngredients.length > 0 && (
            <div className={styles.mealIngList}>
              {mealIngredients.map(ing => (
                <div key={ing.id} className={styles.mealIngRow}>
                  <span className={styles.mealIngText}>{ing.quantity} {ing.measurement} {ing.ingredient}</span>
                  <button className={styles.mealIngRemove} onClick={() => removeMealIngredient(ing.id)}>&times;</button>
                </div>
              ))}
            </div>
          )}
          <div className={styles.formRow}>
            <div className={styles.formField}>
              <IngredientCombobox
                value={mealIngName}
                onChange={setMealIngName}
                onSelect={(item) => {
                  setMealIngName(item.ingredient);
                  if (item.measurement) {
                    const m = item.measurement.toLowerCase().replace(/\(s\)/g, '').replace(/_.*$/, '').trim();
                    setMealIngUnit(m || 'g');
                  }
                }}
              />
            </div>
            <div className={styles.formFieldSmall}>
              <input className={styles.formInput} type="number" placeholder="Qty" value={mealIngQty} onChange={e => setMealIngQty(e.target.value)} min="0.1" step="0.1" />
            </div>
            <div className={styles.formFieldSmall}>
              <input className={styles.formInput} type="text" list="meal-unit-options" placeholder="g" value={mealIngUnit} onChange={e => setMealIngUnit(e.target.value)} />
              <datalist id="meal-unit-options">
                {MEASUREMENT_OPTIONS.map(m => <option key={m} value={m} />)}
              </datalist>
            </div>
            <button className={styles.mealIngAddBtn} onClick={addMealIngredient} disabled={!mealIngName.trim()}>+</button>
          </div>
        </div>

        {error && <p className={styles.addError}>{error}</p>}
        {loading && <p className={styles.addLoading}>Looking up nutrition...</p>}

        <div className={styles.modalActions}>
          <button className={styles.modalCancelBtn} onClick={onClose}>Cancel</button>
          <button
            className={styles.addBtn}
            onClick={handleSubmit}
            disabled={loading || !mealName.trim() || mealIngredients.length === 0}
          >
            {loading ? 'Adding...' : 'Add Meal'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Add Entry Section ── */
function AddEntrySection({ recipes, getRecipe, onAdd, weeklyPlan }) {
  const [recipeId, setRecipeId] = useState('');
  const [servings, setServings] = useState('1');
  const [customWeight, setCustomWeight] = useState('');
  const [recipeLoading, setRecipeLoading] = useState(false);
  const [recipeError, setRecipeError] = useState('');
  const [selectedWeekly, setSelectedWeekly] = useState(new Set());
  const [showMealModal, setShowMealModal] = useState(false);

  // Ingredient tracking state
  const [ingredientName, setIngredientName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [measurement, setMeasurement] = useState('g');
  const [ingLoading, setIngLoading] = useState(false);
  const [ingError, setIngError] = useState('');
  // Brand carried from the selected DB ingredient (e.g. a barcode-scanned item
  // like "Chobani"), so the logged entry can show it. Cleared when the user
  // free-types a name that no longer matches the picked ingredient.
  const [ingredientBrand, setIngredientBrand] = useState('');

  const sortedRecipes = useMemo(() =>
    [...recipes]
      .filter(r => (r.frequency || 'common') !== 'retired')
      .sort((a, b) => (a.title || '').localeCompare(b.title || '')),
    [recipes]
  );

  const weeklyRecipes = useMemo(() => {
    if (!weeklyPlan || weeklyPlan.length === 0) return [];
    return weeklyPlan
      .map(id => recipes.find(r => r.id === id))
      .filter(Boolean);
  }, [weeklyPlan, recipes]);

  async function handleAddRecipe() {
    if (!recipeId) return;
    const recipe = getRecipe(recipeId);
    if (!recipe) {
      setRecipeError("That recipe isn't in your collection anymore. Pick another option.");
      setRecipeId('');
      return;
    }
    setRecipeLoading(true);
    setRecipeError('');
    try {
      const cache = loadNutritionCache();
      let totalNutrition;
      totalNutrition = getCachedTotals(cache[recipeId]);
      if (!totalNutrition) {
        const result = await fetchNutritionForRecipe(recipe.ingredients || []);
        totalNutrition = result.totals;
        try {
          cache[recipeId] = result;
          localStorage.setItem(NUTRITION_CACHE_KEY, JSON.stringify(cache));
        } catch {}
      }

      const recipeServings = recipe.servings || 1;
      const perServing = computePerServing(cache[recipeId], recipe.ingredients, recipeServings) || (() => {
        const ps = {};
        for (const n of NUTRIENTS) ps[n.key] = (totalNutrition[n.key] || 0) / recipeServings;
        return ps;
      })();

      let factor;
      const cw = parseFloat(customWeight);
      if (cw > 0) {
        const totalGrams = (recipe.ingredients || []).reduce((sum, ing) => {
          const qty = parseQuantity(ing.quantity) || 1;
          const unit = (ing.measurement || '').trim().toLowerCase();
          const MEASUREMENT_TO_GRAMS = {
  g: 1, grams: 1, gram: 1, gm: 1,
  oz: 28.35, ounce: 28.35, ounces: 28.35,
  cup: 140, cups: 140,
  tbsp: 15, tablespoon: 15, tablespoons: 15,
  tsp: 5, teaspoon: 5, teaspoons: 5,
  ml: 1, milliliter: 1, milliliters: 1, millilitre: 1,
  lb: 453.6, lbs: 453.6, pound: 453.6, pounds: 453.6,
  kg: 1000, kilogram: 1000, kilograms: 1000,
  piece: 100, pieces: 100, whole: 100, medium: 150, large: 200, small: 80,
  clove: 5, cloves: 5, slice: 30, slices: 30, can: 400, bunch: 50,
  pinch: 0.5, dash: 0.5, handful: 30,
};
          const fac = MEASUREMENT_TO_GRAMS[unit] || 100;
          return sum + qty * fac;
        }, 0);
        factor = totalGrams > 0 ? cw / (totalGrams / recipeServings) : parseFloat(servings) || 1;
      } else {
        factor = parseFloat(servings) || 1;
      }

      const nutrition = scaleNutrition(perServing, factor);
      const mealSlot = categoryToSlot(recipe.category);

      onAdd({
        id: uuid(),
        type: 'recipe',
        recipeId,
        recipeName: recipe.title,
        servings: parseFloat(servings) || 1,
        customWeight: cw > 0 ? cw : null,
        mealSlot,
        timestamp: new Date().toISOString(),
        nutrition,
      });

      setRecipeId('');
      setServings('1');
      setCustomWeight('');
    } catch (err) {
      setRecipeError('Failed to look up nutrition. Try again.');
    } finally {
      setRecipeLoading(false);
    }
  }

  async function handleAddCustom() {
    if (!ingredientName.trim()) return;
    setIngLoading(true);
    setIngError('');
    try {
      const result = await fetchNutritionForIngredient({
        ingredient: ingredientName.trim(),
        quantity: quantity || '1',
        measurement,
      });
      if (!result) {
        setIngError('No nutrition data found for that ingredient.');
        return;
      }
      const mealSlot = 'snack';
      onAdd({
        id: uuid(),
        type: 'custom',
        ingredientName: ingredientName.trim(),
        ...(ingredientBrand.trim() ? { brand: ingredientBrand.trim() } : {}),
        quantity: parseQuantity(quantity) || 1,
        measurement,
        mealSlot,
        timestamp: new Date().toISOString(),
        nutrition: result.nutrients,
      });
      setIngredientName('');
      setIngredientBrand('');
      setQuantity('');
      setMeasurement('g');
    } catch (err) {
      setIngError('Failed to look up nutrition. Try again.');
    } finally {
      setIngLoading(false);
    }
  }

  function toggleWeekly(id) {
    setSelectedWeekly(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleAddWeeklySelected() {
    if (selectedWeekly.size === 0) return;
    setRecipeLoading(true);
    setRecipeError('');
    try {
      const cache = loadNutritionCache();
      for (const rid of selectedWeekly) {
        const recipe = getRecipe(rid);
        if (!recipe) continue;
        let totalNutrition;
        totalNutrition = getCachedTotals(cache[rid]);
        if (!totalNutrition) {
          const result = await fetchNutritionForRecipe(recipe.ingredients || []);
          totalNutrition = result.totals;
          try {
            cache[rid] = result;
            localStorage.setItem(NUTRITION_CACHE_KEY, JSON.stringify(cache));
          } catch {}
        }
        const recipeServings = recipe.servings || 1;
        const perServing = computePerServing(cache[rid], recipe.ingredients, recipeServings) || (() => {
          const ps = {};
          for (const n of NUTRIENTS) ps[n.key] = (totalNutrition[n.key] || 0) / recipeServings;
          return ps;
        })();
        const nutrition = scaleNutrition(perServing, 1);
        const mealSlot = categoryToSlot(recipe.category);
        onAdd({
          id: uuid(),
          type: 'recipe',
          recipeId: rid,
          recipeName: recipe.title,
          servings: 1,
          customWeight: null,
          mealSlot,
          timestamp: new Date().toISOString(),
          nutrition,
        });
      }
      setSelectedWeekly(new Set());
    } catch (err) {
      setRecipeError('Failed to look up nutrition. Try again.');
    } finally {
      setRecipeLoading(false);
    }
  }

  return (
    <>
      <div className={styles.addCard}>
        <h3>Track Meal</h3>

        {showMealModal && (
          <CustomMealModal onAdd={onAdd} onClose={() => setShowMealModal(false)} />
        )}

        {weeklyRecipes.length > 0 && (
          <div className={styles.weeklyChips}>
            <span className={styles.weeklyLabel}>This Week's Menu</span>
            {weeklyRecipes.map(r => (
              <button
                key={r.id}
                className={selectedWeekly.has(r.id) ? styles.weeklyChipActive : styles.weeklyChip}
                onClick={() => toggleWeekly(r.id)}
              >
                {r.title}
              </button>
            ))}
          </div>
        )}

        <div className={styles.formRow}>
          <div className={styles.formField}>
            <span className={styles.formLabel}>Recipe</span>
            <RecipeCombobox recipes={sortedRecipes} value={recipeId} onSelect={setRecipeId} />
          </div>
          <div className={styles.formFieldSmall}>
            <span className={styles.formLabel}>Servings</span>
            <input className={styles.formInput} type="number" value={servings} onChange={e => setServings(e.target.value)} min="0.25" step="0.25" />
          </div>
          <div className={styles.formFieldSmall}>
            <span className={styles.formLabel}>Weight (g)</span>
            <input className={styles.formInput} type="number" value={customWeight} onChange={e => setCustomWeight(e.target.value)} placeholder="optional" min="1" />
          </div>
        </div>

        <div className={styles.formRow}>
          <button
            className={styles.addBtn}
            onClick={async () => {
              if (selectedWeekly.size > 0) await handleAddWeeklySelected();
              if (recipeId) await handleAddRecipe();
            }}
            disabled={recipeLoading || (selectedWeekly.size === 0 && !recipeId)}
          >
            {recipeLoading ? 'Adding...' : 'Add Meal'}
          </button>
          <button className={styles.customMealBtn} onClick={() => setShowMealModal(true)}>+ Custom Meal</button>
        </div>
        {recipeError && <p className={styles.addError}>{recipeError}</p>}
      </div>

      <div className={styles.addCard}>
        <h3>Track Snack</h3>
        <div className={styles.formRow}>
          <div className={styles.formField}>
            <span className={styles.formLabel}>Ingredient</span>
            <IngredientCombobox
              value={ingredientName}
              onChange={(v) => { setIngredientName(v); setIngredientBrand(''); }}
              onSelect={(item) => {
                setIngredientName(item.ingredient);
                setIngredientBrand(item.brand || '');
                if (item.measurement) {
                  const m = item.measurement.toLowerCase().replace(/\(s\)/g, '').replace(/_.*$/, '').trim();
                  setMeasurement(m || 'g');
                }
              }}
            />
          </div>
          <div className={styles.formFieldSmall}>
            <span className={styles.formLabel}>Quantity</span>
            <input className={styles.formInput} type="number" value={quantity} onChange={e => setQuantity(e.target.value)} placeholder="1" min="0.1" step="0.1" />
          </div>
          <div className={styles.formFieldSmall}>
            <span className={styles.formLabel}>Unit</span>
            <select className={styles.formSelect} value={measurement} onChange={e => setMeasurement(e.target.value)}>
              {(MEASUREMENT_OPTIONS.includes(measurement) ? MEASUREMENT_OPTIONS : [measurement, ...MEASUREMENT_OPTIONS]).map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
        </div>

        <div className={styles.formRow}>
          <button
            className={styles.addBtn}
            onClick={handleAddCustom}
            disabled={ingLoading || !ingredientName.trim()}
          >
            {ingLoading ? 'Adding...' : 'Add Snack'}
          </button>
        </div>
        {ingError && <p className={styles.addError}>{ingError}</p>}
        {ingLoading && <p className={styles.addLoading}>Looking up nutrition...</p>}
      </div>
    </>
  );
}

/* ── Custom Meal Inline (no overlay) ── */
function CustomMealInline({ onAdd, onBack, recentIngredients = [] }) {
  const [mealName, setMealName] = useState('Custom meal');
  const [mealSlotChoice, setMealSlotChoice] = useState('lunch');
  const [mealIngredients, setMealIngredients] = useState([]);
  const [mealIngName, setMealIngName] = useState('');
  const [mealIngQty, setMealIngQty] = useState('');
  const [mealIngUnit, setMealIngUnit] = useState('g');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  function addMealIngredient() {
    if (!mealIngName.trim()) return;
    setMealIngredients(prev => [...prev, { id: uuid(), ingredient: mealIngName.trim(), quantity: mealIngQty || '1', measurement: mealIngUnit }]);
    setMealIngName(''); setMealIngQty(''); setMealIngUnit('g');
  }

  // Append a previously-used ingredient straight into the meal-in-progress
  // with its last quantity/measurement. User can still edit/remove the row.
  function addRecentToMeal(rec) {
    setMealIngredients(prev => [...prev, {
      id: uuid(),
      ingredient: rec.ingredient,
      quantity: rec.quantity || '1',
      measurement: rec.measurement || 'g',
    }]);
  }

  function removeMealIngredient(id) { setMealIngredients(prev => prev.filter(i => i.id !== id)); }

  async function handleSubmit() {
    if (!mealName.trim() || mealIngredients.length === 0) return;
    setLoading(true); setError('');
    try {
      const totalNutrition = {};
      for (const n of NUTRIENTS) totalNutrition[n.key] = 0;
      const ingredientNutrition = [];
      const ingredientData = [];
      for (const ing of mealIngredients) {
        const result = await fetchNutritionForIngredient({ ingredient: ing.ingredient, quantity: ing.quantity, measurement: ing.measurement });
        const ingNutrients = {};
        if (result?.nutrients) {
          for (const n of NUTRIENTS) {
            totalNutrition[n.key] += result.nutrients[n.key] || 0;
            ingNutrients[n.key] = result.nutrients[n.key] || 0;
          }
        }
        ingredientNutrition.push({
          name: `${ing.quantity} ${ing.measurement} ${ing.ingredient}`,
          ingredient: ing.ingredient,
          quantity: ing.quantity,
          measurement: ing.measurement,
          nutrition: ingNutrients,
          source: result?.source || 'unknown',
        });
        ingredientData.push({
          quantity: ing.quantity,
          measurement: ing.measurement,
          ingredient: ing.ingredient,
          nutrition: ingNutrients,
        });
      }
      onAdd({ id: uuid(), type: 'custom_meal', recipeName: mealName.trim(), ingredients: mealIngredients.map(i => `${i.quantity} ${i.measurement} ${i.ingredient}`), ingredientData, ingredientNutrition, mealSlot: mealSlotChoice, timestamp: new Date().toISOString(), nutrition: totalNutrition });
    } catch { setError('Failed to look up nutrition for one or more ingredients.'); } finally { setLoading(false); }
  }

  return (
    <div>
      <button className={styles.trackMenuBack} onClick={onBack}>&larr; Back</button>
      <h4 className={styles.trackMenuSubtitle}>Add Custom Meal</h4>
      <div className={styles.formRow}>
        <div className={styles.formField}>
          <span className={styles.formLabel}>Meal Name</span>
          <input className={styles.formInput} type="text" placeholder="e.g. Chicken Stir Fry" value={mealName} onChange={e => setMealName(e.target.value)} />
        </div>
        <div className={styles.formFieldSmall}>
          <span className={styles.formLabel}>Meal</span>
          <select className={styles.formSelect} value={mealSlotChoice} onChange={e => setMealSlotChoice(e.target.value)}>
            {MEAL_SLOTS.map(s => <option key={s} value={s}>{MEAL_LABELS[s]}</option>)}
          </select>
        </div>
      </div>
      {recentIngredients.length > 0 && (
        <div className={styles.recentSnacks}>
          <span className={styles.mealIngHeading}>Recent</span>
          <div className={styles.recentSnackList}>
            {recentIngredients.map((rec, i) => (
              <button
                key={`${rec.ingredient}-${i}`}
                type="button"
                className={styles.recentSnackBtn}
                onClick={() => addRecentToMeal(rec)}
                aria-label={`Add ${rec.ingredient} to meal`}
              >
                <span className={styles.recentSnackName}>{rec.ingredient}</span>
                <span className={styles.recentSnackCal}>{rec.quantity} {rec.measurement}</span>
                <span style={{ fontWeight: 700, color: 'var(--color-accent)' }}>+</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className={styles.mealIngSection}>
        <span className={styles.mealIngHeading}>Ingredients</span>
        {mealIngredients.length > 0 && (
          <div className={styles.mealIngList}>
            {mealIngredients.map(ing => (
              <div key={ing.id} className={styles.mealIngRow}>
                <span className={styles.mealIngText}>{ing.quantity} {ing.measurement} {ing.ingredient}</span>
                <button className={styles.mealIngRemove} onClick={() => removeMealIngredient(ing.id)}>&times;</button>
              </div>
            ))}
          </div>
        )}
        <div className={styles.formRow}>
          <div className={styles.formField}>
            <IngredientCombobox value={mealIngName} onChange={setMealIngName} onSelect={(item) => { setMealIngName(item.ingredient); if (item.measurement) { const m = item.measurement.toLowerCase().replace(/\(s\)/g, '').replace(/_.*$/, '').trim(); setMealIngUnit(m || 'g'); } }} />
          </div>
          <div className={styles.formFieldSmall}>
            <input className={styles.formInput} type="number" placeholder="Qty" value={mealIngQty} onChange={e => setMealIngQty(e.target.value)} min="0.1" step="0.1" />
          </div>
          <div className={styles.formFieldSmall}>
            <input className={styles.formInput} type="text" list="meal-unit-options-inline" placeholder="g" value={mealIngUnit} onChange={e => setMealIngUnit(e.target.value)} />
            <datalist id="meal-unit-options-inline">
              {MEASUREMENT_OPTIONS.map(m => <option key={m} value={m} />)}
            </datalist>
          </div>
          <button className={styles.mealIngAddBtn} onClick={addMealIngredient} disabled={!mealIngName.trim()}>+</button>
        </div>
      </div>
      {error && <p className={styles.addError}>{error}</p>}
      {loading && <p className={styles.addLoading}>Looking up nutrition...</p>}
      <div className={styles.formRow}>
        <button className={styles.addBtn} onClick={handleSubmit} disabled={loading || !mealName.trim() || mealIngredients.length === 0}>{loading ? 'Adding...' : 'Add Meal'}</button>
      </div>
    </div>
  );
}

/* ── Multi Snack Tracker (direct search, add multiple) ── */
function SnackTrackerInline({ onAdd, onClose, recentSnacks }) {
  const [items, setItems] = useState([]);
  const [ingredientName, setIngredientName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [measurement, setMeasurement] = useState('g');
  const [gramsMode, setGramsMode] = useState(false);
  const [gramsInput, setGramsInput] = useState('');
  const [selectedDbItem, setSelectedDbItem] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Click-to-readd a previously tracked snack/dessert/drink. Drops it into
  // the staged items list with a fresh id; the user still confirms via the
  // "Add to Log" button below.
  function addRecent(snack) {
    setItems(prev => [...prev, {
      id: uuid(),
      ingredientName: snack.ingredientName,
      quantity: snack.quantity || 1,
      measurement: snack.measurement || 'g',
      nutrition: snack.nutrition || {},
    }]);
  }

  // Auto-match ingredient name to DB when typing (not just on select)
  useEffect(() => {
    if (!ingredientName.trim()) { setSelectedDbItem(null); return; }
    const db = loadIngredients() || [];
    const lower = ingredientName.trim().toLowerCase();
    const match = db.find(i => (i.ingredient || '').toLowerCase() === lower);
    if (match) setSelectedDbItem(match);
  }, [ingredientName]);

  async function handleAddItem() {
    if (!ingredientName.trim()) return;
    setLoading(true);
    setError('');
    try {
      // Grams mode: scale from ingredient database
      if (gramsMode && selectedDbItem && gramsInput) {
        const dbGrams = parseFloat(selectedDbItem.grams) || 100;
        const myGrams = parseFloat(gramsInput) || 0;
        if (myGrams <= 0) { setError('Enter a weight in grams.'); setLoading(false); return; }
        const factor = myGrams / dbGrams;
        const nutrition = {};
        for (const n of NUTRIENTS) {
          const val = parseFloat(selectedDbItem[n.key]) || 0;
          nutrition[n.key] = Math.round(val * factor * 10) / 10;
        }
        setItems(prev => [...prev, {
          id: uuid(),
          ingredientName: ingredientName.trim(),
          quantity: myGrams,
          measurement: 'g',
          nutrition,
        }]);
        setIngredientName('');
        setGramsInput('');
        setSelectedDbItem(null);
        setLoading(false);
        return;
      }

      const result = await fetchNutritionForIngredient({
        ingredient: ingredientName.trim(),
        quantity: quantity || '1',
        measurement,
      });
      if (!result) {
        setError('No nutrition data found.');
        return;
      }
      setItems(prev => [...prev, {
        id: uuid(),
        ingredientName: ingredientName.trim(),
        quantity: parseQuantity(quantity) || 1,
        measurement,
        nutrition: result.nutrients,
      }]);
      setIngredientName('');
      setQuantity('');
      setMeasurement('g');
    } catch {
      setError('Failed to look up nutrition.');
    } finally {
      setLoading(false);
    }
  }

  function removeItem(id) {
    setItems(prev => prev.filter(i => i.id !== id));
  }

  function handleSubmitAll() {
    for (const item of items) {
      onAdd({
        id: uuid(),
        type: 'custom',
        ingredientName: item.ingredientName,
        quantity: item.quantity,
        measurement: item.measurement,
        mealSlot: 'snack',
        timestamp: new Date().toISOString(),
        nutrition: item.nutrition,
      });
    }
    if (onClose) onClose();
  }

  return (
    <div>
      {recentSnacks && recentSnacks.length > 0 && (
        <div className={styles.recentSnacks}>
          <span className={styles.formLabel}>Recently tracked</span>
          <div className={styles.recentSnackList}>
            {recentSnacks.map((s, i) => (
              <button
                key={`${s.ingredientName}-${i}`}
                type="button"
                className={styles.recentSnackBtn}
                onClick={() => addRecent(s)}
                title={`Add ${Math.round(s.nutrition?.calories || 0)} cal · ${s.quantity || 1} ${s.measurement || ''}`}
              >
                <span className={styles.recentSnackName}>{s.ingredientName}</span>
                <span className={styles.recentSnackCal}>{Math.round(s.nutrition?.calories || 0)} cal</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className={styles.formRow}>
        <div className={styles.formField}>
          <span className={styles.formLabel}>Search ingredient</span>
          <IngredientCombobox
            value={ingredientName}
            onChange={setIngredientName}
            onSelect={(item) => {
              setIngredientName(item.ingredient);
              setSelectedDbItem(item);
              if (item.measurement) {
                const m = item.measurement.toLowerCase().replace(/\(s\)/g, '').replace(/_.*$/, '').trim();
                setMeasurement(m || 'g');
              }
            }}
          />
        </div>
        {!gramsMode && (
          <>
            <div className={styles.formFieldSmall}>
              <span className={styles.formLabel}>Qty</span>
              <input className={styles.formInput} type="number" value={quantity} onChange={e => setQuantity(e.target.value)} placeholder="1" min="0.1" step="0.1" />
            </div>
            <div className={styles.formFieldSmall}>
              <span className={styles.formLabel}>Unit</span>
              <input className={styles.formInput} type="text" list="snack-unit-opts" value={measurement} onChange={e => setMeasurement(e.target.value)} placeholder="g" />
              <datalist id="snack-unit-opts">
                {MEASUREMENT_OPTIONS.map(m => <option key={m} value={m} />)}
              </datalist>
            </div>
          </>
        )}
        {!gramsMode && (
          <button className={styles.mealIngAddBtn} onClick={handleAddItem} disabled={loading || !ingredientName.trim()}>
            {loading ? '...' : '+'}
          </button>
        )}
      </div>

      {/* Standard macros for selected ingredient */}
      {selectedDbItem && (
        <div className={styles.ingredientStandardMacros}>
          <span className={styles.ingredientStandardLabel}>
            Per serving ({selectedDbItem.grams || 100}g{selectedDbItem.measurement && selectedDbItem.measurement !== 'g' ? `, ${selectedDbItem.measurement}` : ''}):
          </span>
          <div className={styles.ingredientMacroRow}>
            <span>{selectedDbItem.calories || 0} cal</span>
            <span>{selectedDbItem.protein || 0}g P</span>
            <span>{selectedDbItem.carbs || 0}g C</span>
            <span>{selectedDbItem.fat || 0}g F</span>
          </div>
        </div>
      )}

      {/* Grams input with scaled macros */}
      {selectedDbItem && (
        <div className={styles.gramsSection}>
          <div className={styles.gramsInputRow}>
            <span className={styles.formLabel}>My portion (grams)</span>
            <input className={styles.formInput} type="number" value={gramsInput} onChange={e => setGramsInput(e.target.value)} placeholder="g" min="1" step="1" style={{ width: '80px' }} />
            <button className={styles.mealIngAddBtn} onClick={() => { setGramsMode(true); handleAddItem(); }} disabled={loading || !gramsInput}>
              {loading ? '...' : '+'}
            </button>
          </div>
          {gramsInput && (() => {
            const dbGrams = parseFloat(selectedDbItem.grams) || 100;
            const myGrams = parseFloat(gramsInput) || 0;
            if (myGrams <= 0) return null;
            const factor = myGrams / dbGrams;
            const cal = Math.round((parseFloat(selectedDbItem.calories) || 0) * factor);
            const pro = Math.round((parseFloat(selectedDbItem.protein) || 0) * factor * 10) / 10;
            const carb = Math.round((parseFloat(selectedDbItem.carbs) || 0) * factor * 10) / 10;
            const fat = Math.round((parseFloat(selectedDbItem.fat) || 0) * factor * 10) / 10;
            return (
              <div className={styles.gramsScaledMacros}>
                <span className={styles.gramsScaledLabel}>For {myGrams}g:</span>
                <span className={styles.gramsScaledValue}>{cal} cal</span>
                <span className={styles.gramsScaledValue}>{pro}g P</span>
                <span className={styles.gramsScaledValue}>{carb}g C</span>
                <span className={styles.gramsScaledValue}>{fat}g F</span>
              </div>
            );
          })()}
        </div>
      )}
      {error && <p className={styles.addError}>{error}</p>}

      {items.length > 0 && (
        <div className={styles.snackList}>
          {items.map(item => (
            <div key={item.id} className={styles.snackItem}>
              <span>{item.quantity} {item.measurement} {item.ingredientName}</span>
              <span className={styles.snackItemCal}>{Math.round(item.nutrition?.calories || 0)} cal</span>
              <button className={styles.snackItemRemove} onClick={() => removeItem(item.id)}>&times;</button>
            </div>
          ))}
          <button className={styles.addBtn} onClick={handleSubmitAll}>
            Add {items.length} Snack{items.length > 1 ? 's' : ''}
          </button>
        </div>
      )}
    </div>
  );
}

/* ── Track Single Ingredient ── */
function TrackIngredientInline({ onAdd, onBack }) {
  const [ingredientName, setIngredientName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [measurement, setMeasurement] = useState('g');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleAdd() {
    if (!ingredientName.trim()) return;
    setLoading(true);
    setError('');
    try {
      const result = await fetchNutritionForIngredient({
        ingredient: ingredientName.trim(),
        quantity: quantity || '1',
        measurement,
      });
      if (!result) {
        setError('No nutrition data found for that ingredient.');
        return;
      }
      onAdd({
        id: uuid(),
        type: 'custom',
        ingredientName: ingredientName.trim(),
        quantity: parseQuantity(quantity) || 1,
        measurement,
        mealSlot: 'snack',
        timestamp: new Date().toISOString(),
        nutrition: result.nutrients,
      });
    } catch {
      setError('Failed to look up nutrition. Try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <button className={styles.trackMenuBack} onClick={onBack}>&larr; Back</button>
      <h4 className={styles.trackMenuSubtitle}>Track Ingredient</h4>
      <div className={styles.formRow}>
        <div className={styles.formField}>
          <span className={styles.formLabel}>Ingredient</span>
          <IngredientCombobox
            value={ingredientName}
            onChange={setIngredientName}
            onSelect={(item) => {
              setIngredientName(item.ingredient);
              if (item.measurement) {
                const m = item.measurement.toLowerCase().replace(/\(s\)/g, '').replace(/_.*$/, '').trim();
                setMeasurement(m || 'g');
              }
            }}
          />
        </div>
        <div className={styles.formFieldSmall}>
          <span className={styles.formLabel}>Qty</span>
          <input className={styles.formInput} type="number" value={quantity} onChange={e => setQuantity(e.target.value)} placeholder="1" min="0.1" step="0.1" />
        </div>
        <div className={styles.formFieldSmall}>
          <span className={styles.formLabel}>Unit</span>
          <input className={styles.formInput} type="text" list="track-ing-units" value={measurement} onChange={e => setMeasurement(e.target.value)} placeholder="g" />
          <datalist id="track-ing-units">
            {MEASUREMENT_OPTIONS.map(m => <option key={m} value={m} />)}
          </datalist>
        </div>
      </div>
      <div className={styles.formRow}>
        <button className={styles.addBtn} onClick={handleAdd} disabled={loading || !ingredientName.trim()}>
          {loading ? 'Adding...' : 'Add Ingredient'}
        </button>
      </div>
      {error && <p className={styles.addError}>{error}</p>}
      {loading && <p className={styles.addLoading}>Looking up nutrition...</p>}
    </div>
  );
}

/* ── AI Estimate (restaurant meal) ── */
function AiEstimateInline({ onAdd, onBack, initialDescription = '', eatingOutSpot = null, onSaveSpotMeal }) {
  const [description, setDescription] = useState(initialDescription);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  // When this estimate came from the Eating Out flow, offer to remember it on
  // that spot so it becomes a one-tap option there next time. Default on.
  const canSaveToSpot = !!(eatingOutSpot && onSaveSpotMeal);
  const [saveToSpot, setSaveToSpot] = useState(true);

  async function handleEstimate() {
    if (!description.trim()) return;
    setLoading(true);
    setError('');
    setResult(null);
    try {
      const res = await fetch('/api/generate-recipe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: `Estimate the nutrition for this restaurant/takeout meal I ate: "${description.trim()}".
Give me a realistic estimate for a single serving as it would be served at a restaurant.
Return exactly 1 recipe object with estimated ingredients and realistic nutrition values.
Set the title to a clean name for the meal.
Set servings to 1.
Include macrosPerServing with calories, protein, carbs, and fat.
For each ingredient, include a "nutrition" object with estimated calories, protein, carbs, and fat for that ingredient's portion in the meal. Example ingredient: {"quantity": "1", "measurement": "cup", "ingredient": "white rice", "nutrition": {"calories": 205, "protein": 4, "carbs": 45, "fat": 0.4}}`,
          count: 1,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to estimate nutrition.');
      }
      const data = await res.json();
      const recipe = (data.recipes || [])[0];
      if (!recipe) throw new Error('No estimate returned.');
      setResult(recipe);
    } catch (err) {
      setError(err.message || 'Failed to estimate. Try again.');
    } finally {
      setLoading(false);
    }
  }

  function handleAdd() {
    if (!result) return;
    const macros = result.macrosPerServing || {};
    const nutrition = {
      calories: macros.calories || 0,
      protein: macros.protein || 0,
      carbs: macros.carbs || 0,
      fat: macros.fat || 0,
    };
    // Remember this estimate as a saved meal on the spot, so it shows up as a
    // one-tap option there next time (mirrors the Eating Out page meal shape).
    if (canSaveToSpot && saveToSpot) {
      onSaveSpotMeal(eatingOutSpot.id, {
        id: uuid(),
        name: result.title || description.trim(),
        calories: Math.round(nutrition.calories) || 0,
        protein: Math.round(nutrition.protein) || 0,
        carbs: Math.round(nutrition.carbs) || 0,
        fat: Math.round(nutrition.fat) || 0,
        source: 'ai',
        // What was actually in it. The estimate knows — those same ingredients
        // go onto the logged entry below — but the SAVED meal kept only a name
        // and four numbers, so next time all you had to go on was "Birds of a
        // Feather, 1240 cal" with no way to tell which of your usual orders
        // that was. Names only, no quantities: this is a reminder, not a recipe.
        items: (result.ingredients || [])
          .map(i => String(i?.ingredient || '').trim())
          .filter(Boolean),
        // What you typed to get the estimate. Kept as the fallback for when the
        // model returned macros without a usable ingredient breakdown.
        note: description.trim(),
      });
    }
    onAdd({
      id: uuid(),
      type: 'custom_meal',
      recipeName: result.title || description.trim(),
      ingredients: (result.ingredients || []).map(i => `${i.quantity} ${i.measurement} ${i.ingredient}`),
      ingredientData: (result.ingredients || []).map(i => ({
        quantity: i.quantity || '',
        measurement: i.measurement || '',
        ingredient: i.ingredient || '',
        nutrition: i.nutrition || {},
      })),
      mealSlot: 'lunch',
      timestamp: new Date().toISOString(),
      nutrition,
      estimated: true,
      // When this estimate was started from the Eating Out flow, tag it so it
      // counts toward the Week Plan's "Ate out" tally like a saved-spot meal.
      ...(eatingOutSpot ? { eatingOut: true, restaurantId: eatingOutSpot.id } : {}),
    });
  }

  return (
    <div>
      <button className={styles.trackMenuBack} onClick={onBack}>&larr; Back</button>
      <h4 className={styles.trackMenuSubtitle}>AI Estimate</h4>
      <p className={styles.aiEstimateHint}>Describe what you ate and we'll estimate the nutrition.</p>
      <div className={styles.formRow}>
        <div className={styles.formField}>
          <textarea
            className={styles.aiEstimateInput}
            rows={3}
            value={description}
            onChange={e => setDescription(e.target.value)}
            placeholder="e.g. Chipotle chicken burrito bowl with white rice, black beans, fajita veggies, corn salsa, and cheese"
            disabled={loading}
          />
        </div>
      </div>
      <div className={styles.formRow}>
        <button className={styles.addBtn} onClick={handleEstimate} disabled={loading || !description.trim()}>
          {loading ? 'Estimating...' : 'Estimate Nutrition'}
        </button>
      </div>
      {error && <p className={styles.addError}>{error}</p>}
      {result && (
        <div className={styles.aiEstimateResult}>
          <h4 className={styles.aiEstimateTitle}>{result.title}</h4>
          <div className={styles.aiEstimateMacros}>
            <span><strong>{result.macrosPerServing?.calories || 0}</strong> cal</span>
            <span><strong>{result.macrosPerServing?.protein || 0}g</strong> protein</span>
            <span><strong>{result.macrosPerServing?.carbs || 0}g</strong> carbs</span>
            <span><strong>{result.macrosPerServing?.fat || 0}g</strong> fat</span>
          </div>
          {result.ingredients && result.ingredients.length > 0 && (
            <div className={styles.aiEstimateBreakdown}>
              <table className={styles.aiEstimateTable}>
                <thead>
                  <tr>
                    <th>Ingredient</th>
                    <th>Cal</th>
                    <th>Pro</th>
                    <th>Carbs</th>
                    <th>Fat</th>
                  </tr>
                </thead>
                <tbody>
                  {result.ingredients.map((ing, i) => (
                    <tr key={i}>
                      <td>{ing.quantity} {ing.measurement} {ing.ingredient}</td>
                      <td>{ing.nutrition?.calories || '—'}</td>
                      <td>{ing.nutrition?.protein || '—'}g</td>
                      <td>{ing.nutrition?.carbs || '—'}g</td>
                      <td>{ing.nutrition?.fat || '—'}g</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className={styles.aiEstimateHint}>Not right? Edit your description above and re-estimate.</p>
          {canSaveToSpot && (
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', margin: '0.25rem 0 0.6rem', fontSize: '0.9rem', cursor: 'pointer' }}>
              <input type="checkbox" checked={saveToSpot} onChange={e => setSaveToSpot(e.target.checked)} />
              <span>Save to <strong>{eatingOutSpot.name}</strong> so it's an option next time</span>
            </label>
          )}
          <div className={styles.formRow} style={{ gap: '0.5rem' }}>
            <button className={styles.addBtn} onClick={handleAdd}>Add to Meal Log</button>
            <button className={styles.addBtnSecondary} onClick={handleEstimate} disabled={loading || !description.trim()}>
              {loading ? 'Estimating...' : 'Re-estimate'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Eating Out (pick one of your saved spots, then a meal or an estimate) ── */
function EatingOutInline({ user, onAdd, onBack, onEstimate, recentSpotIds = [] }) {
  const [restaurants, setRestaurants] = useState(null); // null = loading
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null); // chosen restaurant
  // Which spot the Joanne question has been answered for IN THIS SESSION.
  // Storage can't tell "not yet" from "never asked" — the Eating Out page
  // drops the field either way — so "Not yet" lights up only while you can
  // still see yourself having clicked it, exactly as it does over there.
  const [joanneAnsweredId, setJoanneAnsweredId] = useState(null);
  const [joanneError, setJoanneError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    if (!user?.uid) { setRestaurants([]); return; }
    loadRestaurants(user.uid)
      .then(list => { if (!cancelled) setRestaurants(Array.isArray(list) ? list : []); })
      .catch(() => { if (!cancelled) setRestaurants([]); });
    return () => { cancelled = true; };
  }, [user?.uid]);

  const mealCountOf = r => (Array.isArray(r.meals) ? r.meals.length : 0);
  // Predict from ALL your Eating Out spots — matching name OR any of a spot's
  // locations — not just ones with saved meals, so every place you've listed
  // shows up as you type. Spots with saved meals sort first (ready to log with
  // real macros); the rest can still be logged as just the place, or estimated.
  const spots = restaurants || [];
  const q = query.trim().toLowerCase();
  const matchesQuery = r => !q
    || (r.name || '').toLowerCase().includes(q)
    || (Array.isArray(r.locations) && r.locations.some(l => (l || '').toLowerCase().includes(q)));
  // The 5 places you most recently ate out at, pinned to the top (in recency
  // order) so the usual spots are one tap away. They're excluded from the main
  // A–Z list below so they don't appear twice.
  const recentSpots = recentSpotIds
    .map(id => spots.find(r => r.id === id))
    .filter(Boolean)
    .filter(matchesQuery)
    .slice(0, 5);
  const recentShown = new Set(recentSpots.map(r => r.id));
  const filtered = spots
    .filter(matchesQuery)
    .filter(r => !recentShown.has(r.id))
    .sort((a, b) =>
      (mealCountOf(a) ? 0 : 1) - (mealCountOf(b) ? 0 : 1) || (a.name || '').localeCompare(b.name || ''),
    );

  const renderSpotBtn = (r) => {
    const n = mealCountOf(r);
    return (
      <button key={r.id} className={styles.eatingOutSpotBtn} onClick={() => setSelected(r)}>
        <span className={styles.eatingOutSpotName}>{r.name}</span>
        <span className={styles.eatingOutSpotCount}>
          {n ? `${n} meal${n === 1 ? '' : 's'} ` : 'Log it '}&rsaquo;
        </span>
      </button>
    );
  };

  // Log that you ate here and nothing more. Estimating the nutrition is the
  // richer answer, but it shouldn't be the price of admission: plenty of
  // meals out are worth recording as "we went to X" even when nobody wants to
  // guess at the macros. Zeros rather than a missing block, so every consumer
  // that sums nutrition keeps working — and the entry stays editable, so an
  // estimate can still be filled in later from the day's log.
  function logPlaceOnly(restaurant) {
    onAdd({
      id: uuid(),
      type: 'custom_meal',
      recipeName: restaurant.name,
      mealSlot: 'lunch', // overridden by addEntry's targetSlot
      timestamp: new Date().toISOString(),
      nutrition: { calories: 0, protein: 0, carbs: 0, fat: 0 },
      eatingOut: true,
      restaurantId: restaurant.id,
    });
  }

  /**
   * Answer "have I taken Joanne here" from this popup and write it straight
   * back to the spot, so the Eating Out page's Joanne column, map pin and
   * filing flow all see it without a second trip over there.
   *
   * `saveSpotForOwner` is a transaction that touches only this spot — the list
   * is one array field, and pushing a whole client-side copy of 400+ spots to
   * flip one boolean is how you lose someone else's edit.
   */
  // answer: 'taken' | 'no' | 'hold' — hold is "hold off on taking Joanne",
  // stored as its own true-or-absent joanneHoldOff field.
  async function setJoanne(answer) {
    if (!selected || !user?.uid) return;
    const previous = selected;
    const next = { ...selected };
    // "Not yet" DELETES the key rather than storing false — same shape the
    // Eating Out page writes, so the two can't disagree about what absence
    // means.
    if (answer === 'taken') next.takenJoanne = true;
    else delete next.takenJoanne;
    if (answer === 'hold') next.joanneHoldOff = true;
    else delete next.joanneHoldOff;
    setSelected(next);
    setRestaurants(list => (list || []).map(r => (r.id === next.id ? next : r)));
    setJoanneAnsweredId(next.id);
    setJoanneError(null);
    try {
      await saveSpotForOwner(user.uid, next, { uid: user.uid });
    } catch {
      // Put the answer back rather than leaving the popup claiming something
      // the spot doesn't say.
      setSelected(previous);
      setRestaurants(list => (list || []).map(r => (r.id === previous.id ? previous : r)));
      setJoanneAnsweredId(null);
      setJoanneError("Couldn't save that to the spot — try again.");
    }
  }

  function logMeal(restaurant, meal) {
    onAdd({
      id: uuid(),
      type: 'custom_meal',
      recipeName: `${restaurant.name} — ${meal.name}`,
      mealSlot: 'lunch', // overridden by addEntry's targetSlot
      timestamp: new Date().toISOString(),
      nutrition: {
        calories: Number(meal.calories) || 0,
        protein: Number(meal.protein) || 0,
        carbs: Number(meal.carbs) || 0,
        fat: Number(meal.fat) || 0,
      },
      estimated: meal.source === 'ai',
      eatingOut: true,
      restaurantId: restaurant.id,
    });
  }

  const selectedMeals = selected && Array.isArray(selected.meals) ? selected.meals : [];

  return (
    <div>
      <button className={styles.trackMenuBack} onClick={onBack}>&larr; Back</button>
      <h4 className={styles.trackMenuSubtitle}>Eating Out</h4>
      {restaurants === null ? (
        <p className={styles.aiEstimateHint}>Loading your spots…</p>
      ) : spots.length === 0 ? (
        <p className={styles.aiEstimateHint}>
          No Eating Out spots yet. Add some on the Eating Out page first.
        </p>
      ) : !selected ? (
        <>
          <p className={styles.aiEstimateHint}>Search your spots, then log what you ate.</p>
          <input
            type="text"
            className={styles.eatingOutSearch}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search your spots…"
            autoFocus
          />
          {recentSpots.length > 0 && (
            <>
              <div className={styles.eatingOutGroupLabel}>Recent</div>
              <div className={styles.eatingOutList}>
                {recentSpots.map(renderSpotBtn)}
              </div>
              {filtered.length > 0 && <div className={styles.eatingOutGroupLabel}>All spots</div>}
            </>
          )}
          <div className={styles.eatingOutList}>
            {filtered.map(renderSpotBtn)}
            {recentSpots.length === 0 && filtered.length === 0 && (
              <p className={styles.aiEstimateHint}>No spots match “{query}”.</p>
            )}
          </div>
        </>
      ) : (
        <>
          <button className={styles.trackMenuBack} onClick={() => setSelected(null)}>&larr; {selected.name}</button>

          {/* The Joanne question, asked where you're already saying you ate
              here — the moment you actually know the answer. It writes back to
              the spot itself, not to this meal. */}
          <div className={styles.eatingOutJoanne}>
            <span className={styles.eatingOutJoanneLabel}>Taken Joanne?</span>
            <button
              type="button"
              className={`${styles.eatingOutJoanneBtn} ${selected.takenJoanne ? styles.eatingOutJoanneBtnOn : ''}`}
              onClick={() => setJoanne('taken')}
            >Taken her</button>
            <button
              type="button"
              className={`${styles.eatingOutJoanneBtn} ${(joanneAnsweredId === selected.id && !selected.takenJoanne && !selected.joanneHoldOff) ? styles.eatingOutJoanneBtnOn : ''}`}
              onClick={() => setJoanne('no')}
            >Not yet</button>
            <button
              type="button"
              className={`${styles.eatingOutJoanneBtn} ${(!selected.takenJoanne && selected.joanneHoldOff) ? styles.eatingOutJoanneBtnOn : ''}`}
              onClick={() => setJoanne('hold')}
            >Hold off</button>
          </div>
          {joanneError && <p className={styles.aiEstimateHint}>{joanneError}</p>}

          {/* First, because it's the answer that asks nothing of you. The
              nutrition options below are the ones you take when you want them,
              which is the point — estimating is optional here. */}
          <button
            className={styles.trackMenuBtn}
            onClick={() => logPlaceOnly(selected)}
          >
            <div className={styles.trackMenuBtnInfo}>
              <span className={styles.trackMenuBtnLabel}>📍 Just log the place</span>
              <span className={styles.trackMenuBtnDesc}>No nutrition — you ate at {selected.name}, that&rsquo;s all</span>
            </div>
            <span className={styles.trackMenuBtnArrow}>&rsaquo;</span>
          </button>

          {selectedMeals.length > 0 ? (
            <>
              <p className={styles.aiEstimateHint}>Or tap a saved meal to log it with its macros.</p>
              <div className={styles.eatingOutList}>
                {selectedMeals.map(m => (
                  <button key={m.id} className={styles.eatingOutMealBtn} onClick={() => logMeal(selected, m)}>
                    <span className={styles.eatingOutMealName}>{m.name}{m.source === 'ai' ? ' ✨' : ''}</span>
                    <span className={styles.eatingOutMealMacros}>
                      {Math.round(m.calories) || 0} cal · {Math.round(m.protein) || 0}p · {Math.round(m.carbs) || 0}c · {Math.round(m.fat) || 0}f
                    </span>
                    {/* What was in it. Absent on meals saved before this was
                        kept, and on ones added by hand on the Eating Out page —
                        the line is simply omitted rather than showing an empty
                        row, so an older saved meal reads exactly as it did. */}
                    {(() => {
                      const summary = (m.items && m.items.length)
                        ? m.items.join(', ')
                        : (m.note || '');
                      if (!summary) return null;
                      return (
                        <span className={styles.eatingOutMealItems} title={summary}>{summary}</span>
                      );
                    })()}
                  </button>
                ))}
              </div>
              {onEstimate && (
                <button
                  className={styles.trackMenuBtn}
                  style={{ marginTop: '0.5rem' }}
                  onClick={() => onEstimate(selected)}
                >
                  <div className={styles.trackMenuBtnInfo}>
                    <span className={styles.trackMenuBtnLabel}>✨ Estimate a different meal</span>
                    <span className={styles.trackMenuBtnDesc}>Describe something not saved here</span>
                  </div>
                  <span className={styles.trackMenuBtnArrow}>&rsaquo;</span>
                </button>
              )}
            </>
          ) : (
            <>
              <p className={styles.aiEstimateHint}>No saved meals for {selected.name} yet — logging the place above is enough.</p>
              {onEstimate ? (
                <button
                  className={styles.trackMenuBtn}
                  onClick={() => onEstimate(selected)}
                >
                  <div className={styles.trackMenuBtnInfo}>
                    <span className={styles.trackMenuBtnLabel}>✨ Estimate what you ate</span>
                    <span className={styles.trackMenuBtnDesc}>Get an AI nutrition estimate for this spot</span>
                  </div>
                  <span className={styles.trackMenuBtnArrow}>&rsaquo;</span>
                </button>
              ) : (
                <p className={styles.aiEstimateHint}>Add meals to this spot on the Eating Out page first.</p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

/* ── Add Recipe Quick (1 serving) ── */
function AddRecipeQuick({ recipes, getRecipe, onAdd, onBack, weeklyPlan, inline, targetSlot, externalRecipeId }) {
  const [recipeId, setRecipeId] = useState('');
  const [servingAmount, setServingAmount] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showWeight, setShowWeight] = useState(false);
  const [mealWeight, setMealWeight] = useState('');
  const [showIngWeights, setShowIngWeights] = useState(false);
  const [ingWeights, setIngWeights] = useState({});
  const [ingUnits, setIngUnits] = useState({}); // per-ingredient unit override (default: 'g')
  const [nutCacheVersion, setNutCacheVersion] = useState(0);
  const [previewTotal, setPreviewTotal] = useState(null); // the green Total row nutrition
  const [previewNutrition, setPreviewNutrition] = useState(null); // { perServing, recipeServings }
  const prevPreviewId = useRef('');

  // Sync with externally selected recipe (from quick picks)
  useEffect(() => {
    if (externalRecipeId) setRecipeId(externalRecipeId);
  }, [externalRecipeId]);

  // Reset per-ingredient weights when recipe changes, and pre-fetch nutrition
  useEffect(() => {
    setIngWeights({});
    setIngUnits({});
    setShowIngWeights(false);
    // Pre-fetch nutrition so the custom portions table has data
    if (recipeId) {
      const recipe = getRecipe(recipeId);
      if (recipe) {
        const cache = loadNutritionCache();
        if (!getCachedTotals(cache[recipeId])) {
          fetchNutritionForRecipe(recipe.ingredients || []).then(result => {
            try { const c = loadNutritionCache(); c[recipeId] = result; localStorage.setItem(NUTRITION_CACHE_KEY, JSON.stringify(c)); } catch {}
            setNutCacheVersion(v => v + 1); // trigger re-render
          }).catch(() => {});
        }
      }
    }
  }, [recipeId]);

  // Fetch nutrition for preview when recipe is selected
  useEffect(() => {
    if (!recipeId) { setPreviewNutrition(null); prevPreviewId.current = ''; return; }
    if (prevPreviewId.current === recipeId) return;
    prevPreviewId.current = recipeId;
    setPreviewNutrition(null);
    const recipe = getRecipe(recipeId);
    if (!recipe) return;
    const cache = loadNutritionCache();
    if (getCachedTotals(cache[recipeId])) {
      const recipeServings = parseInt(recipe.servings) || 1;
      const perServing = computePerServing(cache[recipeId], recipe.ingredients, recipeServings);
      if (perServing) { setPreviewNutrition({ perServing, recipeServings }); return; }
      const totals = getCachedTotals(cache[recipeId]);
      const ps = {};
      for (const n of NUTRIENTS) ps[n.key] = (totals[n.key] || 0) / recipeServings;
      setPreviewNutrition({ perServing: ps, recipeServings });
      return;
    }
    // Fetch if not cached
    fetchNutritionForRecipe(recipe.ingredients || []).then(result => {
      try { const c = loadNutritionCache(); c[recipeId] = result; localStorage.setItem(NUTRITION_CACHE_KEY, JSON.stringify(c)); } catch {}
      const recipeServings = parseInt(recipe.servings) || 1;
      const perServing = computePerServing({ items: result.items, totals: result.totals }, recipe.ingredients, recipeServings) || (() => {
        const ps = {};
        for (const n of NUTRIENTS) ps[n.key] = (result.totals[n.key] || 0) / recipeServings;
        return ps;
      })();
      setPreviewNutrition({ perServing, recipeServings });
    }).catch(() => {});
  }, [recipeId, getRecipe]);

  const sortedRecipes = useMemo(() => {
    const filtered = [...recipes].filter(r => (r.frequency || 'common') !== 'retired');
    if (targetSlot) {
      const slotCategory = targetSlot === 'breakfast' ? 'breakfast' : 'lunch-dinner';
      // Sort matching category first, then alphabetical
      return filtered.sort((a, b) => {
        const aMatch = (a.category || 'lunch-dinner') === slotCategory ? 0 : 1;
        const bMatch = (b.category || 'lunch-dinner') === slotCategory ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
        return (a.title || '').localeCompare(b.title || '');
      });
    }
    return filtered.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
  }, [recipes, targetSlot]);

  const weeklyRecipes = useMemo(() => {
    if (!weeklyPlan || weeklyPlan.length === 0) return [];
    return weeklyPlan.map(id => recipes.find(r => r.id === id)).filter(Boolean);
  }, [weeklyPlan, recipes]);

  async function handleAdd(useWeight) {
    if (!recipeId) return;
    const recipe = getRecipe(recipeId);
    if (!recipe) {
      setError("That recipe isn't in your collection anymore. Pick another option.");
      setRecipeId('');
      return;
    }

    setLoading(true);
    setError('');
    try {
      let cache = loadNutritionCache();
      let totalNutrition;
      totalNutrition = getCachedTotals(cache[recipeId]);
      if (!totalNutrition) {
        const result = await fetchNutritionForRecipe(recipe.ingredients || []);
        totalNutrition = result.totals;
        try { cache[recipeId] = result; localStorage.setItem(NUTRITION_CACHE_KEY, JSON.stringify(cache)); } catch {}
      }
      // Reload cache to get per-ingredient data from the fetch
      cache = loadNutritionCache();
      const recipeServings = parseInt(recipe.servings) || 1;

      const mw = parseFloat(mealWeight) || 0;
      const hasIngWeights = Object.values(ingWeights).some(v => parseFloat(v) > 0);

      const factor = servingAmount || 1;
      if (useWeight && previewTotal) {
        // USE THE EXACT SAME VALUES shown in the preview table Total row, scaled by servingAmount
        const nutrition = {};
        for (const n of NUTRIENTS) nutrition[n.key] = Math.round(((previewTotal[n.key] || 0) * factor) * 10) / 10;
        const mealSlot = inline ? undefined : categoryToSlot(recipe.category);
        onAdd({ id: uuid(), type: 'recipe', recipeId, recipeName: recipe.title, servings: factor, customWeight: mw > 0 ? mw : null, ingredientWeights: hasIngWeights ? { ...ingWeights } : null, ...(mealSlot ? { mealSlot } : {}), timestamp: new Date().toISOString(), nutrition });
      } else {
        // Standard: scale by servingAmount
        const perServing = computePerServing(cache[recipeId], recipe.ingredients, recipeServings) || (() => {
          const ps = {};
          for (const n of NUTRIENTS) ps[n.key] = (totalNutrition[n.key] || 0) / recipeServings;
          return ps;
        })();
        const nutrition = scaleNutrition(perServing, factor);
        const mealSlot = inline ? undefined : categoryToSlot(recipe.category);

        // Build per-ingredient breakdown for the logged entry
        const cachedItems = getCachedItems(cache[recipeId]);
        const ings = recipe.ingredients || [];
        let ingredientNutrition = null;
        if (cachedItems && cachedItems.length === ings.length) {
          ingredientNutrition = ings.map((ing, idx) => {
            const ingNut = cachedItems[idx]?.nutrients || {};
            const divisor = ing.topping ? 1 : recipeServings;
            const scaled = {};
            for (const nt of NUTRIENTS) scaled[nt.key] = Math.round(((ingNut[nt.key] || 0) / divisor * factor) * 10) / 10;
            return {
              name: `${ing.quantity || ''} ${ing.measurement || ''} ${ing.ingredient || ''}`.trim(),
              ingredient: ing.ingredient || '',
              nutrition: scaled,
              topping: !!ing.topping,
            };
          });
        }

        onAdd({ id: uuid(), type: 'recipe', recipeId, recipeName: recipe.title, servings: factor, customWeight: null, ...(ingredientNutrition ? { ingredientNutrition } : {}), ...(mealSlot ? { mealSlot } : {}), timestamp: new Date().toISOString(), nutrition });
      }
    } catch {
      setError('Failed to look up nutrition. Try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      {!inline && onBack && <button className={styles.trackMenuBack} onClick={onBack}>&larr; Back</button>}
      {!inline && <h4 className={styles.trackMenuSubtitle}>Add Recipe</h4>}
      {!inline && weeklyRecipes.length > 0 && (
        <div className={styles.weeklyChips}>
          <span className={styles.weeklyLabel}>This Week's Menu</span>
          {weeklyRecipes.map(r => (
            <button key={r.id} className={recipeId === r.id ? styles.weeklyChipActive : styles.weeklyChip} onClick={() => setRecipeId(r.id)}>{r.title}</button>
          ))}
        </div>
      )}
      <div className={styles.formRow}>
        <div className={styles.formField}>
          <span className={styles.formLabel}>Search your recipes</span>
          <RecipeCombobox recipes={sortedRecipes} value={recipeId} onSelect={setRecipeId} />
        </div>
      </div>
      {recipeId && (
        <div className={styles.formRow} style={{ alignItems: 'center', gap: '0.5rem' }}>
          <span className={styles.formLabel} style={{ margin: 0 }}>Servings</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
            <button
              className={styles.weekServingBtn}
              style={{ width: 28, height: 28, fontSize: '1rem', borderRadius: '50%', border: '1px solid var(--color-border)', background: 'var(--color-surface)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              onClick={() => setServingAmount(prev => Math.max(0.25, Math.round((prev - 0.25) * 100) / 100))}
            >&minus;</button>
            <input
              type="number"
              value={servingAmount}
              onChange={e => setServingAmount(Math.max(0, parseFloat(e.target.value) || 0))}
              min="0.25"
              step="0.25"
              style={{ width: 55, textAlign: 'center', padding: '0.3rem 0.25rem', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: '0.9rem', fontFamily: 'inherit' }}
            />
            <button
              className={styles.weekServingBtn}
              style={{ width: 28, height: 28, fontSize: '1rem', borderRadius: '50%', border: '1px solid var(--color-border)', background: 'var(--color-surface)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              onClick={() => setServingAmount(prev => Math.round((prev + 0.25) * 100) / 100)}
            >+</button>
          </div>
          {previewNutrition && (
            <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginLeft: '0.5rem' }}>
              {Math.round((previewNutrition.perServing.calories || 0) * servingAmount)} cal
            </span>
          )}
        </div>
      )}
      {showWeight && recipeId && (() => {
        void nutCacheVersion; // ensure re-render when nutrition is fetched
        const recipe = getRecipe(recipeId);
        if (!recipe) return null;
        // All ingredients (was: only toppings) so users can adjust any row.
        const perMealIngs = (recipe.ingredients || []).map((ing, idx) => ({ ing, idx }));
        const recipeServings = parseInt(recipe.servings) || 1;
        const cache = loadNutritionCache();
        const cached = cache[recipeId];
        const totalNutrition = getCachedTotals(cached);
        const hasIngWeightsNow = Object.values(ingWeights).some(v => parseFloat(v) > 0);
        const mw = parseFloat(mealWeight);
        const hasMealWeight = showWeight && mw > 0;

        // Compute base 1-serving nutrition (main/batch ingredients only)
        // Cache format: { items: [{ nutrients: { calories, protein, ... } }, ...], totals: { ... } }
        const perIngItems = cached?.items || null;
        const ings = recipe.ingredients || [];

        // Split nutrition: main ingredients vs per-meal toppings
        const mainNut = {};
        const toppingBaseNut = {};
        for (const n of NUTRIENTS) { mainNut[n.key] = 0; toppingBaseNut[n.key] = 0; }

        if (perIngItems && perIngItems.length === ings.length) {
          ings.forEach((ing, idx) => {
            const target = ing.topping ? toppingBaseNut : mainNut;
            const ingNut = perIngItems[idx]?.nutrients || {};
            // Main ingredients: divide by servings (they're part of the batch)
            // Topping ingredients: use as-is (they're per-meal, added fresh each time)
            const divisor = ing.topping ? 1 : recipeServings;
            for (const n of NUTRIENTS) target[n.key] += ((ingNut[n.key] || 0) / divisor);
          });
        } else if (totalNutrition) {
          // Can't split — estimate toppings as proportion of total grams
          const mainGrams = ings.filter(i => !i.topping).reduce((s, i) => s + estimateIngGrams(i), 0);
          const topGrams = ings.filter(i => i.topping).reduce((s, i) => s + estimateIngGrams(i), 0);
          const total = mainGrams + topGrams;
          for (const n of NUTRIENTS) {
            const perServ = (totalNutrition[n.key] || 0) / recipeServings;
            mainNut[n.key] = total > 0 ? perServ * (mainGrams / total) : perServ;
            toppingBaseNut[n.key] = total > 0 ? perServ * (topGrams / total) : 0;
          }
        }

        // Round
        for (const n of NUTRIENTS) { mainNut[n.key] = Math.round(mainNut[n.key] * 10) / 10; toppingBaseNut[n.key] = Math.round(toppingBaseNut[n.key] * 10) / 10; }

        // Compute adjusted topping nutrition from per-ingredient weights
        let toppingAdjNut = null;
        if (hasIngWeightsNow) {
          toppingAdjNut = {};
          for (const n of NUTRIENTS) toppingAdjNut[n.key] = 0;
          perMealIngs.forEach(({ ing, idx }) => {
            const origGrams = estimateIngGrams(ing);
            const rawV = ingWeights[idx];
            const customGrams = parseFloat(rawV);
            const entered = rawV !== undefined && rawV !== '' && !isNaN(customGrams);
            const ratio = entered ? (origGrams > 0 ? customGrams / origGrams : 0) : 1;
            for (const n of NUTRIENTS) toppingAdjNut[n.key] += (toppingBaseNut[n.key] / Math.max(perMealIngs.length, 1)) * ratio;
          });
          // If we have per-ingredient nutrition data, be more precise
          if (perIngItems && perIngItems.length === ings.length) {
            for (const n of NUTRIENTS) toppingAdjNut[n.key] = 0;
            perMealIngs.forEach(({ ing, idx }) => {
              const origGrams = estimateIngGrams(ing);
              const rawV = ingWeights[idx];
              const customGrams = parseFloat(rawV);
              const entered = rawV !== undefined && rawV !== '' && !isNaN(customGrams);
              const ratio = entered ? (origGrams > 0 ? customGrams / origGrams : 0) : 1;
              const ingNut = perIngItems[idx]?.nutrients || {};
              for (const n of NUTRIENTS) toppingAdjNut[n.key] += ((ingNut[n.key] || 0)) * ratio;
            });
          }
          for (const n of NUTRIENTS) toppingAdjNut[n.key] = Math.round(toppingAdjNut[n.key] * 10) / 10;
        }

        // Meal weight nutrition
        let mealWeightNut = null;
        let servingsDisplay = null;
        if (hasMealWeight) {
          const totalWeightNum = parseFloat(recipe.totalWeight) || 0;
          const containerWeightNum = (recipe.containers || []).reduce((sum, c) => sum + (parseFloat(c.weight) || 0), 0) || parseFloat(recipe.containerWeight) || 0;
          const foodWeight = Math.max(0, totalWeightNum - containerWeightNum);
          if (foodWeight > 0) {
            const wf = mw / foodWeight;
            servingsDisplay = parseFloat((wf * recipeServings).toFixed(2));
            mealWeightNut = computeWeightNutrition(cached, recipe.ingredients, wf)
              || (totalNutrition ? (() => { const r = {}; for (const n of NUTRIENTS) r[n.key] = Math.round(((totalNutrition[n.key] || 0) * wf) * 10) / 10; return r; })() : null);
          }
        }

        // Total = main portion + adjusted toppings (or base toppings)
        const totalNut = {};
        const usedToppingNut = toppingAdjNut || toppingBaseNut;
        for (const n of NUTRIENTS) totalNut[n.key] = Math.round(((mainNut[n.key] || 0) + (usedToppingNut[n.key] || 0)) * 10) / 10;

        const macroRow = (label, nut, labelStyle) => (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.3rem 0.6rem', background: labelStyle?.bg || 'var(--color-surface)', borderRadius: '6px', flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 700, fontSize: '0.78rem', color: labelStyle?.color || 'var(--color-text)', minWidth: '130px' }}>{label}</span>
            <span style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)' }}>{Math.round(nut.calories || 0)} cal</span>
            <span style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)' }}>{Math.round(nut.protein || 0)}g pro</span>
            <span style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)' }}>{Math.round(nut.carbs || 0)}g carb</span>
            <span style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)' }}>{Math.round(nut.fat || 0)}g fat</span>
          </div>
        );

        // Compute total weight for portion row
        const totalWeightNum = parseFloat(recipe.totalWeight) || 0;
        const containerWeightNum = (recipe.containers || []).reduce((sum, c) => sum + (parseFloat(c.weight) || 0), 0) || parseFloat(recipe.containerWeight) || 0;
        const foodWeight = Math.max(0, totalWeightNum - containerWeightNum);
        const portionStdGrams = foodWeight > 0 ? Math.round(foodWeight / recipeServings) : '';

        // Reasons the food weight can't be computed — surfaced inline so the
        // user knows what to fix on the recipe.
        const missingWeightReasons = [];
        if (!totalWeightNum) {
          missingWeightReasons.push('Total cooked weight (g) is not set on this recipe.');
        }
        if (totalWeightNum > 0 && containerWeightNum >= totalWeightNum) {
          missingWeightReasons.push('Container weight equals or exceeds total weight — food weight works out to 0.');
        }
        const hasContainers = Array.isArray(recipe.containers) && recipe.containers.length > 0;
        if (totalWeightNum > 0 && !hasContainers && !recipe.containerWeight) {
          missingWeightReasons.push('Container weight is not set (optional, but improves accuracy if your recipe includes containers).');
        }

        // Bottom-up status: sum each ingredient's grams. Surface ingredients
        // whose unit isn't recognized (the helper falls back to 100g, which
        // is just a guess) so the user can fix them.
        let bottomUpEstimate = 0;
        const bottomUpProblems = [];
        for (const ing of (recipe.ingredients || [])) {
          const qty = parseQuantity(ing.quantity);
          const unitRaw = (ing.measurement || '').trim().toLowerCase();
          const unitKnown = unitRaw && Object.prototype.hasOwnProperty.call(MEASUREMENT_TO_GRAMS, unitRaw);
          const qtyLooksLikeGrams = !unitRaw && !isNaN(qty) && qty > 10;
          if (!isNaN(qty)) bottomUpEstimate += estimateIngGrams(ing);
          const issues = [];
          if (isNaN(qty)) issues.push('quantity missing');
          if (!unitKnown && !qtyLooksLikeGrams) {
            issues.push(unitRaw ? `unit "${ing.measurement}" not recognized` : 'no unit');
          }
          if (issues.length > 0) {
            bottomUpProblems.push({ name: ing.ingredient || '(unnamed ingredient)', issues });
          }
        }
        bottomUpEstimate = Math.round(bottomUpEstimate);

        // Per-ingredient row data. For each ingredient (topping or main):
        //   batchGrams = full ingredient grams in the recipe (from quantity+unit)
        //   defaultGrams = per-meal default (toppings as-is; mains divided by recipeServings)
        //   mealScale = (mealWeight / portionStdGrams), applied to non-overridden mains
        //   effectiveGrams = user-entered value × unit factor, else defaultGrams × mealScale (mains)
        //   ingNutAdj = batch nutrition × (effectiveGrams / batchGrams)
        // (perIngItems was already declared above for the main/topping split.)
        const _mw = parseFloat(mealWeight);
        const mealScale = (foodWeight > 0 && portionStdGrams > 0 && _mw > 0)
          ? (_mw / portionStdGrams)
          : 1;
        const toppingIngData = perMealIngs.map(({ ing, idx }) => {
          const batchGrams = Math.round(estimateIngGrams(ing));
          const defaultGrams = ing.topping ? batchGrams : Math.round(batchGrams / recipeServings);
          const origQty = parseQuantity(ing.quantity);
          const defaultValue = !isNaN(origQty)
            ? (ing.topping ? origQty : parseFloat((origQty / recipeServings).toFixed(3)))
            : '';
          const defaultUnit = (ing.measurement || 'g').toLowerCase();

          const rawVal = ingWeights[idx];
          const rawUnit = ingUnits[idx];
          const userVal = parseFloat(rawVal);
          const hasCustomVal = rawVal !== undefined && rawVal !== '' && !isNaN(userVal);
          const unit = (rawUnit || defaultUnit || 'g').toLowerCase();
          const factor = MEASUREMENT_TO_GRAMS[unit] || 0;
          const customGrams = hasCustomVal ? Math.round(userVal * factor) : null;
          // Non-topping mains scale with mealWeight unless user overrode them.
          const effectiveGrams = customGrams != null
            ? customGrams
            : (ing.topping ? defaultGrams : Math.round(defaultGrams * mealScale));

          const ingNutBase = (perIngItems && perIngItems[idx]?.nutrients) || {};
          const ratio = batchGrams > 0 ? (effectiveGrams / batchGrams) : 0;
          const ingNutAdj = {};
          const ingNutPerServ = {};
          for (const n of NUTRIENTS) {
            ingNutPerServ[n.key] = ingNutBase[n.key] || 0;
            ingNutAdj[n.key] = Math.round(((ingNutBase[n.key] || 0) * ratio) * 10) / 10;
          }
          return {
            ing, idx, origGrams: defaultGrams, batchGrams,
            defaultValue, defaultUnit, unit,
            customGrams, effectiveGrams,
            ingNutPerServ, ingNutAdj,
          };
        });

        // Portion nutrition
        const portionNutAdj = hasMealWeight && mealWeightNut ? mealWeightNut : mainNut;

        // Total = portion + all adjusted toppings
        // Per-ingredient table (toppingIngData) now includes mains + toppings,
        // so summing it gives the full meal nutrition. Don't add portionNutAdj
        // (that would double-count the mains).
        const finalTotal = {};
        for (const n of NUTRIENTS) {
          let sum = 0;
          for (const t of toppingIngData) sum += t.ingNutAdj[n.key] || 0;
          finalTotal[n.key] = Math.round(sum * 10) / 10;
        }
        // Store preview total so save button uses exact same values
        if (JSON.stringify(finalTotal) !== JSON.stringify(previewTotal)) {
          setTimeout(() => setPreviewTotal({ ...finalTotal, _mw: mw, _ingWeights: { ...ingWeights } }), 0);
        }

        const th = { fontWeight: 700, color: 'var(--color-text-muted)', fontSize: '0.68rem', textTransform: 'uppercase', letterSpacing: '0.03em', padding: '0.4rem 0.4rem', textAlign: 'right', whiteSpace: 'nowrap' };
        const td = { fontSize: '0.82rem', padding: '0.4rem 0.4rem', textAlign: 'right', color: 'var(--color-text-secondary)', borderBottom: '1px solid var(--color-border-light)' };
        const tdLabel = { fontSize: '0.85rem', fontWeight: 500, color: 'var(--color-text)', padding: '0.4rem 0.4rem', textAlign: 'left', borderBottom: '1px solid var(--color-border-light)', whiteSpace: 'nowrap' };
        const inputStyle = { padding: '0.3rem 0.35rem', border: '1px solid var(--color-border)', borderRadius: '5px', fontSize: '0.82rem', fontFamily: 'inherit', width: '65px', textAlign: 'center' };

        return (
          <div style={{ marginTop: '0.5rem', marginBottom: '0.5rem', background: 'var(--color-surface-alt)', borderRadius: '10px', overflow: 'hidden' }}>
            {foodWeight === 0 && missingWeightReasons.length > 0 && (
              <div style={{
                background: '#FEF3C7',
                borderBottom: '1px solid #FDE68A',
                padding: '0.6rem 0.75rem',
              }}>
                <div style={{ fontWeight: 700, fontSize: '0.82rem', color: '#92400E', marginBottom: '0.5rem' }}>
                  Can't compute meal % — fix one of the two methods below
                </div>

                {/* Top-down */}
                <div style={{ marginBottom: '0.6rem', paddingBottom: '0.5rem', borderBottom: '1px dashed #FDE68A' }}>
                  <div style={{ fontWeight: 700, fontSize: '0.78rem', color: '#92400E', marginBottom: '0.2rem' }}>
                    Top-down weighing — missing
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#78350F', marginBottom: '0.3rem', lineHeight: 1.4 }}>
                    Weigh the full cooked meal with its container, then subtract container weight.
                  </div>
                  <ul style={{ margin: 0, paddingLeft: '1.1rem', color: '#78350F', fontSize: '0.78rem', lineHeight: 1.45 }}>
                    {missingWeightReasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                  <div style={{ fontSize: '0.7rem', color: '#92400E', marginTop: '0.3rem', fontStyle: 'italic' }}>
                    Fix on the recipe: set <strong>total cooked weight</strong> (and any container weights).
                  </div>
                </div>

                {/* Bottom-up */}
                <div>
                  <div style={{ fontWeight: 700, fontSize: '0.78rem', color: '#92400E', marginBottom: '0.2rem' }}>
                    Bottom-up weighing — {bottomUpProblems.length === 0 ? 'looks complete' : 'incomplete'}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#78350F', marginBottom: '0.3rem', lineHeight: 1.4 }}>
                    Sum each ingredient's grams. Current estimate: <strong>{bottomUpEstimate}g</strong>.
                  </div>
                  {bottomUpProblems.length > 0 ? (
                    <>
                      <ul style={{ margin: 0, paddingLeft: '1.1rem', color: '#78350F', fontSize: '0.78rem', lineHeight: 1.45 }}>
                        {bottomUpProblems.slice(0, 8).map((p, i) => (
                          <li key={i}>
                            <strong>{p.name}</strong> — {p.issues.join(', ')}
                          </li>
                        ))}
                        {bottomUpProblems.length > 8 && (
                          <li>…and {bottomUpProblems.length - 8} more</li>
                        )}
                      </ul>
                      <div style={{ fontSize: '0.7rem', color: '#92400E', marginTop: '0.3rem', fontStyle: 'italic' }}>
                        Fix on the recipe: give each ingredient a quantity and a known unit (g, oz, cup, tbsp, tsp, ml, lb, kg, piece, slice, clove, can, bunch, pinch, dash, handful).
                      </div>
                    </>
                  ) : (
                    <div style={{ fontSize: '0.7rem', color: '#92400E', marginTop: '0.3rem', fontStyle: 'italic' }}>
                      Bottom-up could power weight-based logging once the fallback ships — every ingredient already has a parseable unit.
                    </div>
                  )}
                </div>
              </div>
            )}
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ background: 'var(--color-surface-alt)' }}>
                    <th style={{ ...th, textAlign: 'left', minWidth: '120px' }}></th>
                    <th style={th}>Standard (g)</th>
                    <th style={th}>Adjusted (g)</th>
                    <th style={th}>Cal</th>
                    <th style={th}>Pro</th>
                    <th style={th}>Carb</th>
                    <th style={th}>Fat</th>
                  </tr>
                </thead>
                <tbody>
                  {/* Custom Meal Portion Size */}
                  <tr style={{ background: hasMealWeight ? '#FEF3E6' : 'var(--color-surface)' }}>
                    <td style={tdLabel}>Custom Meal Portion Size</td>
                    <td style={td}>{portionStdGrams || '—'}</td>
                    <td style={{ ...td, padding: '0.25rem 0.4rem' }}>
                      <input
                        type="number"
                        value={mealWeight}
                        onChange={e => setMealWeight(e.target.value)}
                        placeholder={portionStdGrams ? `${portionStdGrams}` : '—'}
                        min="0"
                        style={inputStyle}
                      />
                    </td>
                    <td style={td}>{Math.round(portionNutAdj.calories || 0)}</td>
                    <td style={td}>{Math.round(portionNutAdj.protein || 0)}</td>
                    <td style={td}>{Math.round(portionNutAdj.carbs || 0)}</td>
                    <td style={td}>{Math.round(portionNutAdj.fat || 0)}</td>
                  </tr>
                  {/* Per-ingredient title row */}
                  {toppingIngData.length > 0 && (
                    <tr style={{ background: 'var(--color-surface-alt)' }}>
                      <td colSpan={7} style={{ ...tdLabel, fontWeight: 700, fontSize: '0.78rem', color: '#7C3AED', borderBottom: '2px solid #EDE9FE', padding: '0.5rem 0.4rem 0.25rem' }}>Per-Ingredient Adjustments</td>
                    </tr>
                  )}
                  {/* Per-ingredient rows (mains + toppings, all individually adjustable) */}
                  {toppingIngData.map(t => (
                    <tr key={t.idx} style={{ background: (t.customGrams != null) ? '#F5F3FF' : 'var(--color-surface)' }}>
                      <td style={{ ...tdLabel, paddingLeft: '1rem' }}>
                        {t.ing.ingredient}
                        {t.ing.topping && <span style={{ color: '#7C3AED', fontSize: '0.66rem', marginLeft: '0.3rem' }}>(per meal)</span>}
                      </td>
                      <td style={td}>
                        {t.defaultValue !== '' ? `${t.defaultValue} ${t.defaultUnit}` : `${t.origGrams}g`}
                      </td>
                      <td style={{ ...td, padding: '0.25rem 0.4rem', whiteSpace: 'nowrap' }}>
                        <input
                          type="number"
                          value={ingWeights[t.idx] || ''}
                          onChange={e => setIngWeights(prev => ({ ...prev, [t.idx]: e.target.value }))}
                          placeholder={t.defaultValue !== '' ? String(t.defaultValue) : '0'}
                          min="0"
                          step="0.01"
                          style={{ ...inputStyle, width: '52px' }}
                        />
                        <select
                          value={t.unit}
                          onChange={e => setIngUnits(prev => ({ ...prev, [t.idx]: e.target.value }))}
                          style={{
                            marginLeft: '4px',
                            padding: '0.3rem 0.2rem',
                            border: '1px solid var(--color-border)',
                            borderRadius: '5px',
                            fontSize: '0.78rem',
                            fontFamily: 'inherit',
                            background: 'var(--color-surface)',
                          }}
                        >
                          <option value="g">g</option>
                          <option value="oz">oz</option>
                          <option value="cup">cup</option>
                          <option value="tbsp">tbsp</option>
                          <option value="tsp">tsp</option>
                          <option value="ml">ml</option>
                          <option value="lb">lb</option>
                          <option value="kg">kg</option>
                          <option value="piece">piece</option>
                          <option value="slice">slice</option>
                          <option value="clove">clove</option>
                          <option value="can">can</option>
                          <option value="bunch">bunch</option>
                          <option value="pinch">pinch</option>
                          <option value="dash">dash</option>
                          <option value="handful">handful</option>
                          <option value="medium">medium</option>
                          <option value="large">large</option>
                          <option value="small">small</option>
                        </select>
                        {t.customGrams != null && (
                          <div style={{ fontSize: '0.66rem', color: 'var(--color-text-muted)', marginTop: '2px' }}>= {t.customGrams}g</div>
                        )}
                      </td>
                      <td style={td}>{Math.round(t.ingNutAdj.calories || 0)}</td>
                      <td style={td}>{Math.round(t.ingNutAdj.protein || 0)}</td>
                      <td style={td}>{Math.round(t.ingNutAdj.carbs || 0)}</td>
                      <td style={td}>{Math.round(t.ingNutAdj.fat || 0)}</td>
                    </tr>
                  ))}
                  {/* Total */}
                  <tr style={{ background: '#DCFCE7' }}>
                    <td style={{ ...tdLabel, fontWeight: 700, color: '#166534', borderBottom: 'none' }}>Total</td>
                    <td style={{ ...td, borderBottom: 'none' }}></td>
                    <td style={{ ...td, borderBottom: 'none' }}></td>
                    <td style={{ ...td, fontWeight: 700, color: '#166534', borderBottom: 'none' }}>{Math.round(finalTotal.calories || 0)}</td>
                    <td style={{ ...td, fontWeight: 700, color: '#166534', borderBottom: 'none' }}>{Math.round(finalTotal.protein || 0)}</td>
                    <td style={{ ...td, fontWeight: 700, color: '#166534', borderBottom: 'none' }}>{Math.round(finalTotal.carbs || 0)}</td>
                    <td style={{ ...td, fontWeight: 700, color: '#166534', borderBottom: 'none' }}>{Math.round(finalTotal.fat || 0)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
      <div className={styles.formRow} style={{ gap: '0.5rem' }}>
        <button className={styles.addBtn} onClick={() => {
          const hasAnyWeight = showWeight && (parseFloat(mealWeight) > 0 || Object.values(ingWeights).some(v => parseFloat(v) > 0));
          handleAdd(hasAnyWeight);
        }} disabled={loading || !recipeId}>{loading ? 'Adding...' : (showWeight && (parseFloat(mealWeight) > 0 || Object.values(ingWeights).some(v => parseFloat(v) > 0)) ? 'Add Meal (weighted)' : 'Add Meal')}</button>
        <button
          className={showWeight ? styles.addBtnSecondaryActive : styles.addBtnSecondary}
          onClick={() => setShowWeight(prev => !prev)}
          disabled={loading || !recipeId}
          type="button"
        >
          {showWeight ? 'Hide Custom Portions' : 'Custom Meal Portions'}
        </button>
      </div>
      {error && <p className={styles.addError}>{error}</p>}
    </div>
  );
}

/* ── Add Recipe Adjust (custom servings/weight) ── */
const MEASUREMENT_TO_GRAMS = {
  g: 1, grams: 1, gram: 1, gm: 1,
  oz: 28.35, ounce: 28.35, ounces: 28.35,
  cup: 140, cups: 140,
  tbsp: 15, tablespoon: 15, tablespoons: 15,
  tsp: 5, teaspoon: 5, teaspoons: 5,
  ml: 1, milliliter: 1, milliliters: 1, millilitre: 1,
  lb: 453.6, lbs: 453.6, pound: 453.6, pounds: 453.6,
  kg: 1000, kilogram: 1000, kilograms: 1000,
  piece: 100, pieces: 100, whole: 100, medium: 150, large: 200, small: 80,
  clove: 5, cloves: 5, slice: 30, slices: 30, can: 400, bunch: 50,
  pinch: 0.5, dash: 0.5, handful: 30,
};

function estimateIngGrams(ing) {
  const qty = parseQuantity(ing.quantity) || 1;
  const unit = (ing.measurement || '').trim().toLowerCase();
  // If no measurement but quantity looks like grams (>10), treat as grams
  if (!unit && qty > 10) return qty;
  // Per-ingredient override from the ingredient database
  // (e.g. "1 scoop protein powder = 15g").
  const dbOverride = getSizeGrams(ing.ingredient || '', unit);
  if (dbOverride && dbOverride > 0) return qty * dbOverride;
  return qty * (MEASUREMENT_TO_GRAMS[unit] || (qty > 10 ? 1 : 100));
}

function AddRecipeAdjust({ recipes, getRecipe, onAdd, onBack, weeklyPlan }) {
  const [recipeId, setRecipeId] = useState('');
  const [servings, setServings] = useState('1');
  const [customWeight, setCustomWeight] = useState('');
  const [ingWeights, setIngWeights] = useState({});
  const [showIngredients, setShowIngredients] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const sortedRecipes = useMemo(() =>
    [...recipes]
      .filter(r => (r.frequency || 'common') !== 'retired')
      .sort((a, b) => (a.title || '').localeCompare(b.title || '')),
    [recipes]
  );

  const selectedRecipe = recipeId ? getRecipe(recipeId) : null;

  // Reset ingredient weights when recipe changes
  useEffect(() => {
    setIngWeights({});
    setShowIngredients(false);
  }, [recipeId]);

  function updateIngWeight(idx, value) {
    setIngWeights(prev => ({ ...prev, [idx]: value }));
  }

  async function handleAdd() {
    if (!recipeId) return;
    const recipe = getRecipe(recipeId);
    if (!recipe) {
      setError("That recipe isn't in your collection anymore. Pick another option.");
      setRecipeId('');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const cache = loadNutritionCache();
      let totalNutrition;
      totalNutrition = getCachedTotals(cache[recipeId]);
      if (!totalNutrition) {
        const result = await fetchNutritionForRecipe(recipe.ingredients || []);
        totalNutrition = result.totals;
        try { cache[recipeId] = result; localStorage.setItem(NUTRITION_CACHE_KEY, JSON.stringify(cache)); } catch {}
      }
      const recipeServings = recipe.servings || 1;
      const perServing = computePerServing(cache[recipeId], recipe.ingredients, recipeServings) || (() => {
        const ps = {};
        for (const n of NUTRIENTS) ps[n.key] = (totalNutrition[n.key] || 0) / recipeServings;
        return ps;
      })();

      // Check if any per-ingredient weights were entered
      const hasIngWeights = Object.values(ingWeights).some(v => parseFloat(v) > 0);

      let factor;
      const cw = parseFloat(customWeight);

      if (hasIngWeights) {
        // Calculate factor based on ratio of custom ingredient weights to original
        const ings = recipe.ingredients || [];
        const originalTotal = ings.reduce((sum, ing) => sum + estimateIngGrams(ing), 0);
        const customTotal = ings.reduce((sum, ing, idx) => {
          const cVal = parseFloat(ingWeights[idx]);
          return sum + (cVal > 0 ? cVal : estimateIngGrams(ing));
        }, 0);
        factor = originalTotal > 0 ? (customTotal / originalTotal) * recipeServings : parseFloat(servings) || 1;
      } else if (cw > 0) {
        const totalGrams = (recipe.ingredients || []).reduce((sum, ing) => sum + estimateIngGrams(ing), 0);
        factor = totalGrams > 0 ? cw / (totalGrams / recipeServings) : parseFloat(servings) || 1;
      } else {
        factor = parseFloat(servings) || 1;
      }

      const nutrition = scaleNutrition(perServing, factor);
      const mealSlot = categoryToSlot(recipe.category);
      const totalCw = hasIngWeights
        ? (recipe.ingredients || []).reduce((sum, ing, idx) => { const v = parseFloat(ingWeights[idx]); return sum + (v > 0 ? v : estimateIngGrams(ing)); }, 0)
        : (cw > 0 ? cw : null);
      onAdd({ id: uuid(), type: 'recipe', recipeId, recipeName: recipe.title, servings: parseFloat(servings) || 1, customWeight: totalCw, ingredientWeights: hasIngWeights ? { ...ingWeights } : null, mealSlot, timestamp: new Date().toISOString(), nutrition });
    } catch {
      setError('Failed to look up nutrition. Try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <button className={styles.trackMenuBack} onClick={onBack}>&larr; Back</button>
      <h4 className={styles.trackMenuSubtitle}>Adjust Existing Recipe</h4>
      <div className={styles.formRow}>
        <div className={styles.formField}>
          <span className={styles.formLabel}>Recipe</span>
          <RecipeCombobox recipes={sortedRecipes} value={recipeId} onSelect={setRecipeId} />
        </div>
        <div className={styles.formFieldSmall}>
          <span className={styles.formLabel}>Servings</span>
          <input className={styles.formInput} type="number" value={servings} onChange={e => setServings(e.target.value)} min="0.25" step="0.25" />
        </div>
        <div className={styles.formFieldSmall}>
          <span className={styles.formLabel}>Total Weight (g)</span>
          <input className={styles.formInput} type="number" value={customWeight} onChange={e => setCustomWeight(e.target.value)} placeholder="optional" min="1" />
        </div>
      </div>

      {selectedRecipe && (() => {
        const perMealIngs = (selectedRecipe.ingredients || []).map((ing, idx) => ({ ing, idx })).filter(({ ing }) => ing.topping);
        if (perMealIngs.length === 0) return null;
        return (
          <div style={{ marginTop: '0.5rem' }}>
            <button
              onClick={() => setShowIngredients(p => !p)}
              style={{ background: 'none', border: 'none', color: 'var(--color-accent)', fontSize: '0.82rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', padding: '0.25rem 0' }}
            >
              {showIngredients ? '▾ Hide per-meal ingredients' : '▸ Adjust per-meal ingredients'}
            </button>
            {showIngredients && (
              <div style={{ background: 'var(--color-surface-alt)', borderRadius: '8px', marginTop: '0.35rem', maxHeight: '280px', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px 80px', gap: '0 0.75rem', padding: '0.5rem 0.75rem', background: 'var(--color-surface-alt)', borderBottom: '1px solid var(--color-border)', position: 'sticky', top: 0, zIndex: 1 }}>
                  <span style={{ fontWeight: 700, color: 'var(--color-text-muted)', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Per-Meal Ingredient</span>
                  <span style={{ fontWeight: 700, color: 'var(--color-text-muted)', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Recipe Amt</span>
                  <span style={{ fontWeight: 700, color: 'var(--color-text-muted)', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Actual (g)</span>
                </div>
                <div style={{ overflowY: 'auto', flex: 1, padding: '0 0.75rem 0.5rem' }}>
                  {perMealIngs.map(({ ing, idx }) => {
                    const origGrams = Math.round(estimateIngGrams(ing));
                    return (
                      <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1fr 90px 80px', gap: '0 0.75rem', alignItems: 'center', padding: '0.35rem 0', borderBottom: '1px solid var(--color-border-light)' }}>
                        <span style={{ color: 'var(--color-text)', fontWeight: 500, fontSize: '0.85rem' }}>{ing.ingredient}</span>
                        <span style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem' }}>{ing.quantity} {ing.measurement} <span style={{ color: 'var(--color-text-muted)', fontSize: '0.72rem' }}>({origGrams}g)</span></span>
                        <input
                          type="number"
                          value={ingWeights[idx] || ''}
                          onChange={e => updateIngWeight(idx, e.target.value)}
                          placeholder={`${origGrams}`}
                          min="0"
                          style={{ padding: '0.35rem 0.4rem', border: '1px solid var(--color-border)', borderRadius: '6px', fontSize: '0.85rem', fontFamily: 'inherit', width: '100%', textAlign: 'center' }}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      <div className={styles.formRow} style={{ marginTop: '0.75rem' }}>
        <button className={styles.addBtn} onClick={handleAdd} disabled={loading || !recipeId}>{loading ? 'Adding...' : 'Add Meal'}</button>
      </div>
      {error && <p className={styles.addError}>{error}</p>}
    </div>
  );
}

/* ── Entry Row ── */
function computeMealScore(nutrition) {
  const goals = loadGoals();
  if (!goals || !nutrition) return null;

  const scores = [];
  for (const n of NUTRIENTS) {
    if (!goals[n.key] || goals[n.key] <= 0) continue;
    const mealGoal = goals[n.key] / 3;
    const actual = nutrition[n.key] || 0;
    const ratio = actual / mealGoal;
    let score;
    if (UNDER_IS_GOOD.has(n.key)) {
      score = ratio <= 1 ? 1 : Math.max(0, 2 - ratio);
    } else {
      score = ratio >= 1 ? 1 : ratio;
    }
    scores.push(score);
  }
  if (scores.length === 0) return null;
  return Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100);
}

function MealScoreBadge({ nutrition }) {
  const score = useMemo(() => computeMealScore(nutrition), [nutrition]);
  if (score == null) return null;

  let color;
  if (score >= 85) color = 'var(--color-success, #16a34a)';
  else if (score >= 65) color = 'var(--color-accent, #3B6B9C)';
  else if (score >= 45) color = '#D4A574';
  else color = 'var(--color-danger, #dc2626)';

  return (
    <span className={styles.mealScoreBadge} style={{ color, borderColor: color }}>
      {score}
    </span>
  );
}

function EntryRow({ entry, onDelete, goalKeys, onEdit, onUpdateEntry, getRecipe }) {
  const [expanded, setExpanded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [editQty, setEditQty] = useState(null); // null = not editing, { quantity, measurement } = editing
  const [saving, setSaving] = useState(false);
  const name = entry.type === 'custom_meal' ? entry.recipeName : entry.type === 'recipe' ? entry.recipeName : entry.ingredientName;
  const portion = entry.type === 'recipe'
    ? (entry.customWeight ? `${entry.customWeight}g` : `${entry.servings} serving${entry.servings !== 1 ? 's' : ''}`)
    : entry.type === 'custom_meal'
    ? `${(entry.ingredients || []).length} ingredients`
    : `${entry.quantity} ${entry.measurement}`;
  const n = entry.nutrition || {};
  const keys = goalKeys && goalKeys.length > 0 ? goalKeys : DEFAULT_ENTRY_KEYS;
  const isEditable = entry.type === 'custom_meal' || entry.type === 'recipe';
  const hasBreakdown = (entry.type === 'custom_meal' || entry.type === 'recipe') && entry.ingredientNutrition?.length > 0;
  const canRefresh = (entry.type === 'custom_meal' || entry.type === 'recipe') && !hasBreakdown && (entry.ingredients?.length > 0 || entry.recipeId);

  async function refreshNutrition() {
    if (!onUpdateEntry || refreshing) return;
    setRefreshing(true);
    try {
      const totalNutrition = {};
      for (const nutrient of NUTRIENTS) totalNutrition[nutrient.key] = 0;
      const ingredientNutrition = [];

      for (const ingStr of (entry.ingredients || [])) {
        // Parse "quantity measurement ingredient" from string
        const parts = ingStr.trim().match(/^([\d./]+)?\s*(\S+)?\s+(.+)$/);
        const quantity = parts?.[1] || '1';
        const measurement = parts?.[2] || '';
        const ingredient = parts?.[3] || ingStr;

        const result = await fetchNutritionForIngredient({ ingredient, quantity, measurement });
        const ingNutrients = {};
        if (result?.nutrients) {
          for (const nutrient of NUTRIENTS) {
            totalNutrition[nutrient.key] += result.nutrients[nutrient.key] || 0;
            ingNutrients[nutrient.key] = result.nutrients[nutrient.key] || 0;
          }
        }
        ingredientNutrition.push({
          name: ingStr,
          ingredient,
          quantity,
          measurement,
          nutrition: ingNutrients,
          source: result?.source || 'unknown',
        });
      }

      onUpdateEntry(entry.id, { nutrition: totalNutrition, ingredientNutrition });
      setExpanded(true);
    } catch {} finally {
      setRefreshing(false);
    }
  }

  return (
    <div>
      <div className={styles.entryRow}>
        <MealScoreBadge nutrition={n} />
        {isEditable ? (
          <button className={styles.entryNameBtn} onClick={() => onEdit && onEdit(entry)}>
            {entry.eatingOut && <span className={styles.eatingOutTag} title="Eating out — counts toward your weekly eating-out goal">🍔</span>}{name} <span className={styles.editHint}>edit</span>
          </button>
        ) : (
          <button className={styles.entryNameBtn} onClick={() => setExpanded(p => !p)}>
            {entry.eatingOut && <span className={styles.eatingOutTag} title="Eating out — counts toward your weekly eating-out goal">🍔</span>}{name} {entry.brand && <span className={styles.entryBrand}>{entry.brand}</span>} {(entry.customWeight || entry.ingredientWeights) && <span className={styles.editHint}>{entry.customWeight ? `${entry.customWeight}g` : 'custom'}</span>}
          </button>
        )}
        <span className={styles.entryPortion}>
          {hasBreakdown || canRefresh ? (
            <button className={styles.expandBtn} onClick={() => {
              if (canRefresh && !hasBreakdown) refreshNutrition();
              else setExpanded(p => !p);
            }}>
              {refreshing ? 'Loading...' : `${portion} ${expanded ? '▾' : '▸'}`}
            </button>
          ) : portion}
        </span>
        <div className={styles.entryMacros}>
          {keys.map(key => (
            <span key={key} className={styles.entryMacro}>
              <span className={styles.macroValue}>{fmtNutrient(n[key], key)}</span>
              <span className={styles.macroLabel}>{SHORT_LABELS[key] || key}</span>
            </span>
          ))}
        </div>
        <button className={styles.deleteBtn} onClick={() => onDelete(entry.id)} aria-label="Delete">&times;</button>
      </div>
      {expanded && hasBreakdown && (() => {
        // Enrich older entries that don't have topping flags by looking up the recipe
        let enriched = entry.ingredientNutrition;
        if (entry.recipeId && getRecipe && !enriched.some(ing => ing.topping)) {
          const recipe = getRecipe(entry.recipeId);
          if (recipe?.ingredients) {
            enriched = enriched.map((ing, idx) => ({
              ...ing,
              topping: recipe.ingredients[idx]?.topping || false,
            }));
          }
        }
        const perMeal = enriched.filter(ing => ing.topping);
        const batch = enriched.filter(ing => !ing.topping);
        return (
          <div className={styles.ingBreakdown}>
            {batch.length > 0 && (
              <>
                {perMeal.length > 0 && <div className={styles.ingBreakdownSection}>Batch (÷ servings)</div>}
                {batch.map((ing, i) => (
                  <div key={`b-${i}`} className={styles.ingBreakdownRow}>
                    <span className={styles.ingBreakdownName}>{ing.name}</span>
                    <div className={styles.ingBreakdownMacros}>
                      {keys.map(key => (
                        <span key={key} className={styles.ingBreakdownMacro}>
                          {fmtNutrient(ing.nutrition?.[key], key)}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </>
            )}
            {perMeal.length > 0 && (
              <>
                <div className={styles.ingBreakdownSection}>Per Meal</div>
                {perMeal.map((ing, i) => (
                  <div key={`pm-${i}`} className={styles.ingBreakdownRow}>
                    <span className={styles.ingBreakdownName}>{ing.name}</span>
                    <div className={styles.ingBreakdownMacros}>
                      {keys.map(key => (
                        <span key={key} className={styles.ingBreakdownMacro}>
                          {fmtNutrient(ing.nutrition?.[key], key)}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </>
            )}
          </div>
        );
      })()}
      {expanded && !hasBreakdown && (
        <div className={styles.ingBreakdown}>
          {entry.type === 'custom' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', padding: '0.25rem 0' }}>
              {/* Editable quantity/measurement */}
              {editQty ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.78rem', fontWeight: 600, color: '#1E293B' }}>{entry.ingredientName || name}</span>
                  <input
                    type="number"
                    value={editQty.quantity}
                    onChange={e => setEditQty(prev => ({ ...prev, quantity: e.target.value }))}
                    style={{ width: '60px', padding: '0.25rem 0.4rem', border: '1px solid #CBD5E1', borderRadius: '4px', fontSize: '0.78rem', fontFamily: 'inherit' }}
                    step="any"
                    min="0"
                  />
                  <input
                    type="text"
                    value={editQty.measurement}
                    onChange={e => setEditQty(prev => ({ ...prev, measurement: e.target.value }))}
                    style={{ width: '70px', padding: '0.25rem 0.4rem', border: '1px solid #CBD5E1', borderRadius: '4px', fontSize: '0.78rem', fontFamily: 'inherit' }}
                    placeholder="unit"
                  />
                  <button
                    disabled={saving}
                    onClick={async () => {
                      if (!onUpdateEntry) return;
                      setSaving(true);
                      try {
                        const newQty = parseQuantity(editQty.quantity) || entry.quantity;
                        const newMeas = editQty.measurement || entry.measurement;
                        const scale = entry.quantity > 0 ? newQty / entry.quantity : 1;
                        const newNutrition = {};
                        for (const nt of NUTRIENTS) newNutrition[nt.key] = Math.round(((n[nt.key] || 0) * scale) * 10) / 10;
                        onUpdateEntry(entry.id, { quantity: newQty, measurement: newMeas, nutrition: newNutrition });
                        setEditQty(null);
                      } finally { setSaving(false); }
                    }}
                    style={{ padding: '0.2rem 0.6rem', border: 'none', borderRadius: '4px', background: '#3B7DDD', color: '#fff', fontSize: '0.72rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
                  >{saving ? '...' : 'Save'}</button>
                  <button
                    onClick={() => setEditQty(null)}
                    style={{ padding: '0.2rem 0.5rem', border: '1px solid #E2E8F0', borderRadius: '4px', background: '#fff', color: '#64748B', fontSize: '0.72rem', cursor: 'pointer', fontFamily: 'inherit' }}
                  >Cancel</button>
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <span style={{ fontSize: '0.78rem', fontWeight: 600, color: '#1E293B' }}>{entry.ingredientName || name}</span>
                  <span style={{ fontSize: '0.78rem', color: 'var(--color-accent)', fontWeight: 600 }}>{entry.quantity} {entry.measurement}</span>
                  <button
                    onClick={() => setEditQty({ quantity: entry.quantity, measurement: entry.measurement })}
                    style={{ padding: '0.15rem 0.5rem', border: '1px solid #CBD5E1', borderRadius: '4px', background: '#F8FAFC', color: '#3B7DDD', fontSize: '0.68rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
                  >Adjust</button>
                  <button
                    onClick={() => onDelete(entry.id)}
                    style={{ padding: '0.15rem 0.5rem', border: '1px solid #FCA5A5', borderRadius: '4px', background: '#FEF2F2', color: '#DC2626', fontSize: '0.68rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
                  >Delete</button>
                </div>
              )}

              {/* Nutrition details */}
              {n && Object.keys(n).length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', paddingTop: '0.15rem' }}>
                  {NUTRIENTS.filter(nt => n[nt.key] > 0).map(nt => (
                    <span key={nt.key} style={{ fontSize: '0.72rem', color: '#64748B' }}>
                      <span style={{ fontWeight: 600, color: '#1E293B' }}>{fmtNutrient(n[nt.key], nt.key)}</span> {nt.label}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
          {entry.customWeight && (
            <div className={styles.ingBreakdownRow}>
              <span className={styles.ingBreakdownName} style={{ fontWeight: 600 }}>Meal portion weight</span>
              <span style={{ fontSize: '0.78rem', color: 'var(--color-accent)', fontWeight: 600 }}>{entry.customWeight}g</span>
            </div>
          )}
          {entry.ingredientWeights && Object.keys(entry.ingredientWeights).length > 0 && (() => {
            return Object.entries(entry.ingredientWeights).filter(([, v]) => parseFloat(v) > 0).map(([idx, grams]) => (
              <div key={idx} className={styles.ingBreakdownRow}>
                <span className={styles.ingBreakdownName}>Per-meal ingredient #{parseInt(idx) + 1}</span>
                <span style={{ fontSize: '0.78rem', color: '#7C3AED', fontWeight: 600 }}>{grams}g</span>
              </div>
            ));
          })()}
        </div>
      )}
    </div>
  );
}

/* ── Meal Log ── */
function MealLog({ entries, onDelete, onEdit, onUpdateEntry, goalKeys, skippedMeals, daySkipped, getRecipe }) {
  const grouped = {};
  for (const slot of MEAL_SLOTS) grouped[slot] = [];
  for (const entry of entries) {
    const slot = entry.type === 'custom' && !entry.mealSlot
      ? 'snack'
      : (MEAL_SLOTS.includes(entry.mealSlot) ? entry.mealSlot : 'snack');
    grouped[slot].push(entry);
  }

  if (daySkipped) {
    return <div className={styles.emptyLog}>Day skipped</div>;
  }

  const hasEntries = entries.length > 0;
  const hasSkips = skippedMeals && skippedMeals.length > 0;

  if (!hasEntries && !hasSkips) {
    return <div className={styles.emptyLog}>No entries yet. Add a recipe or single item above.</div>;
  }

  return (
    <>
      {MEAL_SLOTS.map(slot => {
        const items = grouped[slot];
        const isSkipped = skippedMeals && skippedMeals.includes(slot);
        if (items.length === 0 && !isSkipped) return null;
        return (
          <div key={slot} className={styles.mealSection}>
            <div className={styles.mealHeaderRow}>
              <h4 className={styles.mealHeader}>{MEAL_LABELS[slot]}</h4>
              {isSkipped && <span className={styles.skippedTag}>Skipped</span>}
            </div>
            {isSkipped ? (
              <div className={styles.skippedNote}>Meal skipped</div>
            ) : (
              items.map(entry => (
                <EntryRow key={entry.id} entry={entry} onDelete={onDelete} onEdit={onEdit} onUpdateEntry={onUpdateEntry} goalKeys={goalKeys} getRecipe={getRecipe} />
              ))
            )}
          </div>
        );
      })}
    </>
  );
}

/* ── Daily Totals Progress Bars ── */
// Lives in utils/dailyTotals now, re-exported here for the views that already
// import it from this module.
export { convertSupplementAmount };

function DailyTotalsBar({ entries, daySkipped, skippedMeals, supplements }) {
  const goals = useMemo(loadGoals, []);

  if (!goals) return null;

  if (daySkipped) {
    return (
      <div className={styles.totalsCard}>
        <h3>Daily Totals vs Goals</h3>
        <div className={styles.skippedDayBanner}>Day Skipped</div>
      </div>
    );
  }

  // Meals (minus skipped slots) plus the day's supplements — the same shared
  // rule Meal History's Daily tab reports, so the two always agree.
  const { totals } = dayTotals({ entries, skippedMeals, supplements });

  // Adjust goals: each skipped main meal = 33% of daily target
  const MAIN_MEALS = ['breakfast', 'lunch', 'dinner'];
  const skippedMainCount = skippedMeals ? skippedMeals.filter(s => MAIN_MEALS.includes(s)).length : 0;
  const activeFraction = Math.max(0, 1 - (skippedMainCount / 3));

  const goalRows = NUTRIENTS.filter(n => goals[n.key] > 0).map(n => {
    const adjustedTarget = goals[n.key] * activeFraction;
    const actual = totals[n.key];
    const pct = adjustedTarget > 0 ? Math.round((actual / adjustedTarget) * 100) : 0;
    let barColor;
    if (UNDER_IS_GOOD.has(n.key)) {
      barColor = pct <= 100 ? styles.progressGreen : pct <= 130 ? styles.progressYellow : styles.progressRed;
    } else {
      barColor = pct >= 100 ? styles.progressGreen : pct >= 70 ? styles.progressYellow : styles.progressRed;
    }
    return { ...n, target: goals[n.key], adjustedTarget, actual, pct, barColor };
  });

  if (goalRows.length === 0) return null;

  return (
    <div className={styles.totalsCard}>
      <h3>Daily Totals vs Goals{skippedCount > 0 ? ` (${skippedCount} meal${skippedCount > 1 ? 's' : ''} skipped)` : ''}</h3>
      {goalRows.map(n => (
        <div key={n.key} className={styles.goalRow}>
          <span className={styles.goalLabel}>{n.label}</span>
          <div className={styles.goalBar}>
            <div className={`${styles.goalFill} ${n.barColor}`} style={{ width: `${Math.min(n.pct, 100)}%` }} />
          </div>
          <span className={styles.goalPct}>{n.pct}%</span>
          <span className={styles.goalValues}>
            {Math.round(n.actual * 10) / 10}{n.unit} / {Math.round(n.adjustedTarget * 10) / 10}{n.unit}
          </span>
        </div>
      ))}
    </div>
  );
}

/* ── History Chart ── */
const CORE_NUTRIENTS = ['calories', 'protein', 'carbs', 'fat'];

export function HistoryChart({ dailyLog, user, weekStart }) {
  const [range, setRange] = useState(weekStart ? WEEK_RANGE : 7);
  const [selectedNutrients, setSelectedNutrients] = useState(['calories', 'protein', 'carbs', 'fat']);
  const [showMore, setShowMore] = useState(false);
  const moreRef = useRef(null);
  const goals = useMemo(loadGoals, []);

  // Per-line color overrides. Re-read on cross-device sync or local edit.
  const [mealColors, setMealColors] = useState(loadMealChartColors);
  useEffect(() => {
    const refresh = () => setMealColors(loadMealChartColors());
    window.addEventListener('firestore-sync', refresh);
    window.addEventListener('meal-colors-updated', refresh);
    return () => {
      window.removeEventListener('firestore-sync', refresh);
      window.removeEventListener('meal-colors-updated', refresh);
    };
  }, []);
  const colorFor = (key, i) => (mealColors && mealColors[key]) || CHART_COLORS[i % CHART_COLORS.length];
  function setColor(key, value) {
    const next = { ...(mealColors || {}) };
    if (value) next[key] = value;
    else delete next[key];
    setMealColors(next);
    saveMealChartColors(next, user);
  }

  useEffect(() => {
    if (!showMore) return;
    function handleClick(e) {
      if (moreRef.current && !moreRef.current.contains(e.target)) setShowMore(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [showMore]);

  function toggleNutrient(key) {
    setSelectedNutrients(prev =>
      prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]
    );
  }

  // Only show nutrients that have a goal set so % is meaningful
  const availableNutrients = useMemo(() =>
    NUTRIENTS.filter(n => goals && goals[n.key] > 0),
    [goals]
  );

  const coreNutrients = useMemo(() => availableNutrients.filter(n => CORE_NUTRIENTS.includes(n.key)), [availableNutrients]);
  const extraNutrients = useMemo(() => availableNutrients.filter(n => !CORE_NUTRIENTS.includes(n.key)), [availableNutrients]);

  const chartData = useMemo(() => {
    if (!goals) return [];
    const today = todayStr();
    const data = [];
    for (const dateStr of chartRangeDates(range, today, weekStart)) {
      const dayData = dailyLog[dateStr] || {};
      const entries = dayData.entries || [];
      const daySkipped = !!dayData.daySkipped;
      const skippedMeals = dayData.skippedMeals || [];

      // Skip this day in calculations if the whole day is skipped
      if (daySkipped) {
        const [, m, d] = dateStr.split('-');
        const row = { dateStr, date: chartDateLabel(dateStr) };
        for (const n of NUTRIENTS) row[n.key] = null; // null = skipped
        data.push(row);
        continue;
      }

      // Filter out entries in skipped meal slots
      const activeEntries = skippedMeals.length > 0
        ? entries.filter(e => {
            const slot = e.type === 'custom' && !e.mealSlot ? 'snack' : (MEAL_SLOTS.includes(e.mealSlot) ? e.mealSlot : 'snack');
            return !skippedMeals.includes(slot);
          })
        : entries;

      const skippedMainMeals = skippedMeals.filter(s => ['breakfast', 'lunch', 'dinner'].includes(s)).length;
      const activeFraction = Math.max(0, 1 - (skippedMainMeals / 3));

      const totals = {};
      for (const n of NUTRIENTS) totals[n.key] = 0;
      for (const entry of activeEntries) {
        for (const n of NUTRIENTS) {
          totals[n.key] += entry.nutrition?.[n.key] || 0;
        }
      }
      const [, m, d] = dateStr.split('-');
      const row = { dateStr, date: chartDateLabel(dateStr) };
      if (activeEntries.length === 0) {
        for (const n of NUTRIENTS) row[n.key] = null;
      } else {
        for (const n of NUTRIENTS) {
          // Same calorie budget the table above uses (Whoop burn, when enabled).
          const goal = n.key === 'calories' ? effectiveCalorieGoal(goals.calories, dateStr).goal : goals[n.key];
          const adjustedGoal = goal * activeFraction;
          row[n.key] = adjustedGoal > 0 ? Math.round((totals[n.key] / adjustedGoal) * 100) : 0;
        }
      }
      data.push(row);
    }
    return data;
  }, [dailyLog, range, goals, weekStart]);

  const hasData = chartData.some(d => selectedNutrients.some(k => d[k] > 0));
  const plotData = splitPlanned(chartData, NUTRIENTS.map(n => n.key), todayStr());

  return (
    <div className={styles.chartCard}>
      <h3>% of Daily Target</h3>
      <div className={styles.chartControls}>
        <RangeToggle range={range} setRange={setRange} weekStart={weekStart} />
        <div className={styles.nutrientChecks}>
          {coreNutrients.map(n => (
            <label key={n.key} className={styles.nutrientCheck}>
              <input
                type="checkbox"
                checked={selectedNutrients.includes(n.key)}
                onChange={() => toggleNutrient(n.key)}
              />
              {n.label}
            </label>
          ))}
          {extraNutrients.length > 0 && (
            <div className={styles.moreNutrientsWrap} ref={moreRef}>
              <button className={styles.moreNutrientsBtn} onClick={() => setShowMore(prev => !prev)}>
                + More
              </button>
              {showMore && (
                <div className={styles.moreNutrientsDropdown}>
                  {extraNutrients.map(n => (
                    <label key={n.key} className={styles.moreNutrientsItem}>
                      <input
                        type="checkbox"
                        checked={selectedNutrients.includes(n.key)}
                        onChange={() => toggleNutrient(n.key)}
                      />
                      {n.label}
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {!goals ? (
        <div className={styles.noChartData}>Set nutrition goals to see % of daily target.</div>
      ) : !hasData ? (
        <div className={styles.noChartData}>No data in the selected range. Add entries to see trends.</div>
      ) : (
        <>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.75rem', margin: '0 0 0.5rem', fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
          <span>Line colors:</span>
          {selectedNutrients.filter(k => goals[k] > 0).map((key, i) => (
            <label key={key} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', cursor: 'pointer' }}>
              <input
                type="color"
                value={colorFor(key, i)}
                onChange={e => setColor(key, e.target.value)}
                style={{ width: 20, height: 20, padding: 0, border: 'none', background: 'none', cursor: 'pointer' }}
                title={`${NUTRIENTS.find(n => n.key === key)?.label || key} line color`}
              />
              <span>{NUTRIENTS.find(n => n.key === key)?.label || key}</span>
              {mealColors[key] && (
                <button
                  type="button"
                  onClick={() => setColor(key, null)}
                  title="Reset to default"
                  style={{ border: 'none', background: 'none', cursor: 'pointer', color: 'var(--color-text-muted)', fontSize: '0.72rem', padding: 0, lineHeight: 1 }}
                >
                  ✕
                </button>
              )}
            </label>
          ))}
        </div>
        <div className={styles.chartWrap}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={plotData} margin={{ top: 10, right: 12, left: -8, bottom: 5 }}>
              <defs>
                {selectedNutrients.filter(k => goals[k] > 0).map((key, i) => (
                  <linearGradient key={key} id={`grad-${key}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={colorFor(key, i)} stopOpacity={0.2} />
                    <stop offset="100%" stopColor={colorFor(key, i)} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
              <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
              <YAxis tick={{ fontSize: 11, fill: '#9ca3af' }} unit="%" axisLine={false} tickLine={false} width={36} />
              <Tooltip content={<ChartTooltip />} />
              <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: '0.78rem', paddingTop: '0.5rem', textAlign: 'center' }} align="center" />
              <ReferenceLine y={100} stroke="#d1d5db" strokeDasharray="6 3" strokeWidth={1.5} label={{ value: '100%', position: 'insideTopRight', fontSize: 10, fill: '#9ca3af' }} />
              {selectedNutrients.filter(k => goals[k] > 0).map((key, i) => (
                <Area key={`area-${key}`} type="monotone" dataKey={key} fill={`url(#grad-${key})`} stroke="none" name={NUTRIENTS.find(n => n.key === key)?.label || key} legendType="none" tooltipType="none" />
              ))}
              {selectedNutrients.filter(k => goals[k] > 0).map((key, i) => (
                <Line key={key} type="monotone" dataKey={key} stroke={colorFor(key, i)} strokeWidth={2.5} dot={{ r: 3, fill: '#fff', stroke: colorFor(key, i), strokeWidth: 2 }} activeDot={{ r: 5, fill: colorFor(key, i), stroke: '#fff', strokeWidth: 2 }} name={NUTRIENTS.find(n => n.key === key)?.label || key} />
              ))}
              {selectedNutrients.filter(k => goals[k] > 0).map((key, i) => plannedLine(key, colorFor(key, i), NUTRIENTS.find(n => n.key === key)?.label || key))}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <PlannedNote rows={plotData} keys={selectedNutrients} />
        </>
      )}
    </div>
  );
}

/* ── % of Meals Tracked Chart ── */
// Each day has three main meal slots (breakfast / lunch / dinner). A slot
// counts as "tracked" if either (a) at least one entry was logged in it,
// or (b) the user explicitly marked it skipped. A whole-day skip counts
// as 100% tracked — the day was deliberately accounted for.
export function MealsTrackedChart({ dailyLog, weekStart }) {
  const [range, setRange] = useState(weekStart ? WEEK_RANGE : 7);
  const [goalVersion, setGoalVersion] = useState(0);
  const [editingGoal, setEditingGoal] = useState(false);
  const [goalDraft, setGoalDraft] = useState('');

  // Reload the goal whenever any other surface (setup guide, etc.) updates it.
  useEffect(() => {
    const onUpdate = () => setGoalVersion(v => v + 1);
    window.addEventListener('goals-updated', onUpdate);
    return () => window.removeEventListener('goals-updated', onUpdate);
  }, []);

  const goal = useMemo(() => {
    const g = loadGoals();
    const v = g?.dailyMealsTrackedPct;
    if (v == null || isNaN(Number(v))) return null;
    return Math.max(0, Math.min(100, Number(v)));
  }, [goalVersion]);

  function commitGoal() {
    const num = Number(goalDraft);
    if (!isNaN(num)) {
      saveGoalField('dailyMealsTrackedPct', Math.max(0, Math.min(100, num)));
      setGoalVersion(v => v + 1);
    }
    setEditingGoal(false);
  }

  const chartData = useMemo(() => {
    const today = todayStr();
    const data = [];
    for (const dateStr of chartRangeDates(range, today, weekStart)) {
      const dayData = dailyLog[dateStr] || {};
      const entries = dayData.entries || [];
      const daySkipped = !!dayData.daySkipped;
      const skippedMeals = dayData.skippedMeals || [];

      const row = { dateStr, date: chartDateLabel(dateStr) };
      if (daySkipped) {
        row.tracked = 100;
        row.slots = 3;
        data.push(row);
        continue;
      }

      const mainSlots = ['breakfast', 'lunch', 'dinner'];
      const accounted = new Set();
      for (const e of entries) {
        if (mainSlots.includes(e.mealSlot)) accounted.add(e.mealSlot);
      }
      for (const s of skippedMeals) {
        if (mainSlots.includes(s)) accounted.add(s);
      }
      row.slots = accounted.size;
      row.tracked = Math.round((accounted.size / mainSlots.length) * 100);
      data.push(row);
    }
    return data;
  }, [dailyLog, range, weekStart]);

  const hasData = chartData.some(d => d.tracked != null && d.tracked > 0);
  const plotData = splitPlanned(chartData, ['tracked'], todayStr());
  const avg = chartData.length > 0
    // From meal counts, not the rounded per-day %, so a week matches the table.
    ? Math.round(chartData.reduce((s, d) => s + d.slots, 0) / (chartData.length * 3) * 100)
    : 0;

  return (
    <div className={styles.chartCard}>
      <h3>% of Meals Tracked{hasData ? ` · avg ${avg}%` : ''}</h3>
      <div className={styles.chartControls}>
        <RangeToggle range={range} setRange={setRange} weekStart={weekStart} />
        <div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
          Goal:
          {editingGoal ? (
            <>
              <input
                type="number"
                min={0}
                max={100}
                autoFocus
                value={goalDraft}
                onChange={e => setGoalDraft(e.target.value)}
                onBlur={commitGoal}
                onKeyDown={e => { if (e.key === 'Enter') commitGoal(); if (e.key === 'Escape') setEditingGoal(false); }}
                style={{ width: '4rem', padding: '0.2rem 0.3rem', border: '1px solid var(--color-border)', borderRadius: '6px', fontSize: '0.78rem', textAlign: 'right' }}
              />
              %
            </>
          ) : (
            <button
              type="button"
              onClick={() => { setGoalDraft(goal == null ? '' : String(goal)); setEditingGoal(true); }}
              style={{ background: 'none', border: 'none', padding: '0.15rem 0.35rem', borderRadius: '6px', cursor: 'pointer', color: 'var(--color-text)', fontSize: '0.78rem' }}
              title="Edit daily meals-tracked goal"
            >
              {goal == null ? 'Set' : `${goal}%`} ✎
            </button>
          )}
        </div>
      </div>

      <div className={styles.chartWrap}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={plotData} margin={{ top: 10, right: 12, left: -8, bottom: 5 }}>
            <defs>
              <linearGradient id="grad-tracked" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#3B6B9C" stopOpacity={0.25} />
                <stop offset="100%" stopColor="#3B6B9C" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
            <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
            <YAxis
              tick={{ fontSize: 11, fill: '#9ca3af' }}
              unit="%"
              axisLine={false}
              tickLine={false}
              domain={[0, 100]}
              ticks={[0, 33, 67, 100]}
              width={36}
            />
            <Tooltip content={<MealsTrackedTooltip />} />
            <ReferenceLine y={100} stroke="#d1d5db" strokeDasharray="6 3" strokeWidth={1.5} label={{ value: '100%', position: 'insideTopRight', fontSize: 10, fill: '#9ca3af' }} />
            {goal != null && goal !== 100 && (
              <ReferenceLine y={goal} stroke="#3B6B9C" strokeDasharray="6 3" strokeWidth={1.5} label={{ value: `Goal ${goal}%`, position: 'insideBottomRight', fontSize: 10, fill: '#3B6B9C' }} />
            )}
            <Area type="monotone" dataKey="tracked" fill="url(#grad-tracked)" stroke="none" name="Tracked" legendType="none" tooltipType="none" />
            <Line
              type="monotone"
              dataKey="tracked"
              stroke="#3B6B9C"
              strokeWidth={2.5}
              dot={{ r: 3, fill: '#fff', stroke: '#3B6B9C', strokeWidth: 2 }}
              activeDot={{ r: 5, fill: '#3B6B9C', stroke: '#fff', strokeWidth: 2 }}
              name="Tracked"
            />
            {plannedLine('tracked', '#3B6B9C', 'Tracked')}
          </ComposedChart>
        </ResponsiveContainer>
        {!hasData && (
          <div className={styles.noChartData} style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', background: 'rgba(255,255,255,0.4)' }}>
            Log a meal or mark one skipped to start the trend.
          </div>
        )}
      </div>
      <PlannedNote rows={plotData} keys={['tracked']} />
    </div>
  );
}

function MealsTrackedTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const [item] = uniqueSeries(payload);
  if (!item) return null;
  const { value } = item;
  return (
    <div style={{
      background: 'rgba(255,255,255,0.95)',
      border: '1px solid #e5e7eb',
      borderRadius: '8px',
      padding: '0.5rem 0.75rem',
      fontSize: '0.8rem',
      boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
    }}>
      <div style={{ fontWeight: 600, marginBottom: 2 }}>{label}{isPlanKey(item.dataKey) ? ' (planned)' : ''}</div>
      <div style={{ color: '#3B6B9C' }}>
        Meals tracked: <strong>{value}%</strong>
      </div>
    </div>
  );
}

/* ── Daily Supplements Panel ──
 * A lightweight day-scoped tracker for vitamins, minerals, and other
 * supplements. Each row stores { id, name, nutrientKey, amount, unit }
 * on `dailyLog[date].supplements`. The panel lives under the calendar so
 * the user can log the day's supplements alongside their meals; the
 * captured amounts will show in this panel and can later be folded into
 * the totals card. */
const COMMON_SUPPLEMENTS = [
  { key: 'vitaminA',     label: 'Vitamin A',     unit: 'mcg' },
  { key: 'vitaminB6',    label: 'Vitamin B6',    unit: 'mg'  },
  { key: 'vitaminB9',    label: 'Folate (B9)',   unit: 'mcg' },
  { key: 'vitaminB12',   label: 'Vitamin B12',   unit: 'mcg' },
  { key: 'vitaminC',     label: 'Vitamin C',     unit: 'mg'  },
  { key: 'vitaminD',     label: 'Vitamin D',     unit: 'mcg' },
  { key: 'vitaminE',     label: 'Vitamin E',     unit: 'mg'  },
  { key: 'vitaminK',     label: 'Vitamin K',     unit: 'mcg' },
  { key: 'calcium',      label: 'Calcium',       unit: 'mg'  },
  { key: 'iron',         label: 'Iron',          unit: 'mg'  },
  { key: 'magnesium',    label: 'Magnesium',     unit: 'mg'  },
  { key: 'zinc',         label: 'Zinc',          unit: 'mg'  },
  { key: 'potassium',    label: 'Potassium',     unit: 'mg'  },
  { key: 'omega3',       label: 'Omega-3',       unit: 'g'   },
  { key: '__custom',     label: 'Other / Custom', unit: ''   },
];

export function DailySupplementsPanel({ date, supplements, onChange }) {
  function addRow() {
    const id = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : `sup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    onChange([
      ...supplements,
      { id, nutrientKey: 'vitaminD', name: 'Vitamin D', amount: '', unit: 'mcg' },
    ]);
  }

  function updateRow(id, patch) {
    const next = supplements.map(s => {
      if (s.id !== id) return s;
      const merged = { ...s, ...patch };
      // Auto-fill the human label + default unit when picking a known
      // nutrient so the row stays self-explanatory.
      if (patch.nutrientKey && patch.nutrientKey !== '__custom') {
        const def = COMMON_SUPPLEMENTS.find(c => c.key === patch.nutrientKey);
        if (def) {
          if (!merged.name || COMMON_SUPPLEMENTS.some(c => c.label === merged.name)) {
            merged.name = def.label;
          }
          if (def.unit) merged.unit = def.unit;
        }
      }
      return merged;
    });
    onChange(next);
  }

  function removeRow(id) {
    onChange(supplements.filter(s => s.id !== id));
  }

  return (
    <div className={styles.supplementsPanel}>
      <div className={styles.supplementsHeader}>
        <span className={styles.supplementsTitle}>Daily Supplements</span>
        <span className={styles.supplementsCount}>
          {supplements.length > 0 ? `${supplements.length} item${supplements.length === 1 ? '' : 's'}` : 'none yet'}
        </span>
      </div>
      <p className={styles.supplementsHint}>
        Track the vitamins and minerals you took today.
      </p>

      <div className={styles.supplementsList}>
        {supplements.map(s => (
          <div key={s.id} className={styles.supplementsRow}>
            <div className={styles.supplementsRowTop}>
              <select
                className={styles.supplementsSelect}
                value={s.nutrientKey || '__custom'}
                onChange={e => updateRow(s.id, { nutrientKey: e.target.value })}
                title="Nutrient"
              >
                {COMMON_SUPPLEMENTS.map(c => (
                  <option key={c.key} value={c.key}>{c.label}</option>
                ))}
              </select>
              {s.nutrientKey === '__custom' && (
                <input
                  type="text"
                  className={styles.supplementsInput}
                  value={s.name || ''}
                  onChange={e => updateRow(s.id, { name: e.target.value })}
                  placeholder="Name"
                />
              )}
              <button
                type="button"
                className={styles.supplementsRemoveBtn}
                onClick={() => removeRow(s.id)}
                title="Remove"
                aria-label="Remove supplement"
              >&times;</button>
            </div>
            <div className={styles.supplementsAmountAndUnit}>
              <input
                type="number"
                className={styles.supplementsAmountInput}
                value={s.amount}
                onChange={e => updateRow(s.id, { amount: e.target.value })}
                placeholder="0"
                min="0"
                step="0.1"
              />
              <input
                type="text"
                className={styles.supplementsUnitInput}
                value={s.unit || ''}
                onChange={e => updateRow(s.id, { unit: e.target.value })}
                placeholder="mg"
                list="supplement-unit-opts"
              />
            </div>
          </div>
        ))}
        {supplements.length === 0 && (
          <p className={styles.supplementsEmpty}>
            No supplements logged for {formatDate(date)}.
          </p>
        )}
      </div>

      <datalist id="supplement-unit-opts">
        <option value="mg" />
        <option value="mcg" />
        <option value="g" />
        <option value="IU" />
        <option value="capsule" />
        <option value="tablet" />
      </datalist>

      <button type="button" className={styles.supplementsAddBtn} onClick={addRow}>
        + Add supplement
      </button>
    </div>
  );
}

/* ── Fruit & Veg Servings Chart ── */
export function ServingsChart({ dailyLog, weekStart }) {
  const [range, setRange] = useState(weekStart ? WEEK_RANGE : 7);
  const goals = useMemo(loadGoals, []);
  const vegTarget = goals?.vegServings || 5;
  const fruitTarget = goals?.fruitServings || 2;

  const chartData = useMemo(() => {
    const today = todayStr();
    const data = [];
    for (const dateStr of chartRangeDates(range, today, weekStart)) {
      const dayData = dailyLog[dateStr] || {};
      const entries = dayData.entries || [];
      const daySkipped = !!dayData.daySkipped;
      const skippedMeals = dayData.skippedMeals || [];

      const [, m, d] = dateStr.split('-');
      const row = { dateStr, date: chartDateLabel(dateStr) };

      if (daySkipped) {
        row.veg = null;
        row.fruit = null;
        data.push(row);
        continue;
      }

      const activeEntries = skippedMeals.length > 0
        ? entries.filter(e => {
            const slot = e.type === 'custom' && !e.mealSlot ? 'snack' : (MEAL_SLOTS.includes(e.mealSlot) ? e.mealSlot : 'snack');
            return !skippedMeals.includes(slot);
          })
        : entries;

      if (activeEntries.length === 0) {
        row.veg = null;
        row.fruit = null;
      } else {
        let veg = 0;
        let fruit = 0;
        for (const entry of activeEntries) {
          veg += entry.nutrition?.vegServings || 0;
          fruit += entry.nutrition?.fruitServings || 0;
        }
        row.veg = Math.round(veg * 10) / 10;
        row.fruit = Math.round(fruit * 10) / 10;
      }
      data.push(row);
    }
    return data;
  }, [dailyLog, range, weekStart]);

  const hasData = chartData.some(d => (d.veg != null && d.veg > 0) || (d.fruit != null && d.fruit > 0));
  const plotData = splitPlanned(chartData, ['veg', 'fruit'], todayStr());

  return (
    <div className={styles.chartCard}>
      <h3>Fruit & Vegetable Servings Per Day</h3>
      <div className={styles.chartControls}>
        <RangeToggle range={range} setRange={setRange} weekStart={weekStart} />
      </div>

      <div className={styles.chartWrap}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={plotData} margin={{ top: 10, right: 12, left: -8, bottom: 5 }}>
            <defs>
              <linearGradient id="grad-veg" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#22c55e" stopOpacity={0.2} />
                <stop offset="100%" stopColor="#22c55e" stopOpacity={0} />
              </linearGradient>
              <linearGradient id="grad-fruit" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#f59e0b" stopOpacity={0.2} />
                <stop offset="100%" stopColor="#f59e0b" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
            <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
            <YAxis tick={{ fontSize: 11, fill: '#9ca3af' }} axisLine={false} tickLine={false} width={28} domain={[0, (dataMax) => Math.max(dataMax || 0, vegTarget, fruitTarget) + 1]} />
            <Tooltip content={<ServingsTooltip />} />
            <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: '0.78rem', paddingTop: '0.5rem', textAlign: 'center' }} align="center" />
            <ReferenceLine y={vegTarget} stroke="#22c55e" strokeDasharray="6 3" strokeWidth={1.5} label={{ value: `Veg ${vegTarget}`, position: 'insideTopRight', fontSize: 10, fill: '#22c55e' }} />
            <ReferenceLine y={fruitTarget} stroke="#f59e0b" strokeDasharray="6 3" strokeWidth={1.5} label={{ value: `Fruit ${fruitTarget}`, position: 'insideBottomRight', fontSize: 10, fill: '#f59e0b' }} />
            <Area type="monotone" dataKey="veg" fill="url(#grad-veg)" stroke="none" name="Vegetables" legendType="none" tooltipType="none" />
            <Area type="monotone" dataKey="fruit" fill="url(#grad-fruit)" stroke="none" name="Fruit" legendType="none" tooltipType="none" />
            <Line type="monotone" dataKey="veg" stroke="#22c55e" strokeWidth={2.5} dot={{ r: 3, fill: '#fff', stroke: '#22c55e', strokeWidth: 2 }} activeDot={{ r: 5, fill: '#22c55e', stroke: '#fff', strokeWidth: 2 }} name="Vegetables" />
            <Line type="monotone" dataKey="fruit" stroke="#f59e0b" strokeWidth={2.5} dot={{ r: 3, fill: '#fff', stroke: '#f59e0b', strokeWidth: 2 }} activeDot={{ r: 5, fill: '#f59e0b', stroke: '#fff', strokeWidth: 2 }} name="Fruit" />
            {plannedLine('veg', '#22c55e', 'Vegetables')}
            {plannedLine('fruit', '#f59e0b', 'Fruit')}
          </ComposedChart>
        </ResponsiveContainer>
        {!hasData && (
          <div className={styles.noChartData} style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', background: 'rgba(255,255,255,0.4)' }}>
            No fruit or vegetable servings tracked yet.
          </div>
        )}
      </div>
      <PlannedNote rows={plotData} keys={['veg', 'fruit']} />
    </div>
  );
}

function ServingsTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const unique = uniqueSeries(payload);
  return (
    <div style={{
      background: 'rgba(255,255,255,0.95)',
      border: '1px solid #e5e7eb',
      borderRadius: '8px',
      padding: '0.5rem 0.75rem',
      boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
      fontSize: '0.8rem',
    }}>
      <div style={{ fontWeight: 600, marginBottom: '0.25rem', color: '#374151' }}>{label}{isPlanKey(unique[0]?.dataKey) ? ' (planned)' : ''}</div>
      {unique.map(p => (
        <div key={p.dataKey} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '1px 0' }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: p.color, display: 'inline-block' }} />
          <span style={{ color: '#6b7280' }}>{p.name}:</span>
          <span style={{ fontWeight: 600, color: '#111827' }}>{p.value} servings</span>
        </div>
      ))}
    </div>
  );
}

/* ── Cook Picker (per-day, Prepare mode) ── */
// Buffers picks in local state so toggling a checkbox doesn't immediately
// rebuild the week. Commit on Done click or on click-outside; Cancel
// discards. Auto-suggest only runs after the resulting setCookRecipes call.
function CookPicker({ date, weeklyPlan, recipes, selected, onCommit }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(() => [...(selected || [])]);
  const rootRef = useRef(null);

  // Reset pending whenever the popover opens, or when the committed list
  // changes externally while it's closed.
  useEffect(() => {
    if (!open) setPending([...(selected || [])]);
  }, [open, selected]);

  function commit(latest) {
    onCommit(date, latest);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    function handleDocClick(e) {
      if (rootRef.current && !rootRef.current.contains(e.target)) {
        // Commit on click-outside so accidental dismissals still save picks.
        commit(pending);
      }
    }
    document.addEventListener('mousedown', handleDocClick);
    return () => document.removeEventListener('mousedown', handleDocClick);
  }, [open, pending]);

  const items = weeklyPlan
    .map(id => recipes.find(r => r.id === id))
    .filter(Boolean);
  const count = (selected || []).length;

  function toggleLocal(recipeId) {
    setPending(prev => prev.includes(recipeId)
      ? prev.filter(id => id !== recipeId)
      : [...prev, recipeId]);
  }

  return (
    <div className={styles.cookPicker} ref={rootRef} onClick={e => e.stopPropagation()}>
      <button
        type="button"
        className={open ? `${styles.cookPickerSummary} ${styles.cookPickerSummaryOpen}` : styles.cookPickerSummary}
        onClick={() => setOpen(o => !o)}
      >
        {count > 0 ? `Cooking (${count})` : 'Cooking…'}
      </button>
      {open && (
        <div className={styles.cookPickerMenu}>
          {items.length === 0 ? (
            <div className={styles.cookPickerEmpty}>No recipes in this week’s menu.</div>
          ) : (
            <>
              {items.map(r => {
                const isChecked = pending.includes(r.id);
                return (
                  <label key={r.id} className={styles.cookPickerOption}>
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleLocal(r.id)}
                    />
                    <span>{r.title}</span>
                  </label>
                );
              })}
              <div className={styles.cookPickerActions}>
                <button
                  type="button"
                  className={styles.cookPickerCancel}
                  onClick={() => { setPending([...(selected || [])]); setOpen(false); }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={styles.cookPickerDone}
                  onClick={() => commit(pending)}
                >
                  Done
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/* ── Main Page ── */
/* ── Weekly View ── */
function WeeklyView({ dailyLog, date, recipes, onDayClick, onMoveEntry, onAddToSlot, onViewRecipe, onRemoveLastEntry, onEditEntry, onSelectDate, mode = 'log', weeklyPlan = [], onSetCookRecipes, onDropCookRecipeInSlot, onToggleEatingOut, onPickEatOut, prepareAnchor, renderDayWorkout, renderDayEvents }) {
  const goals = loadGoals();
  const macroKeys = ['calories', 'protein', 'carbs', 'fat'];
  // Fruit & vegetable servings get their own rows below Daily macros.
  const servingKeys = ['vegServings', 'fruitServings'];
  const SERVING_ROWS = [
    { key: 'vegServings', label: 'Veg', defGoal: 5 },
    { key: 'fruitServings', label: 'Fruit', defGoal: 2 },
  ];
  const [dragOver, setDragOver] = useState(null); // { dateStr, slot }
  const [cookDragOverDate, setCookDragOverDate] = useState(null); // day header drop target

  // Anchor day: log mode = selected date (rightmost). Prepare mode = the Sunday
  // that starts the current week, so the table is a FIXED Sun→Sat week that
  // stays put until the next Sunday arrives (rather than a rolling today+6).
  const anchorStr = mode === 'prepare' ? (prepareAnchor || todayStr()) : date;
  const [sy, sm, sd] = anchorStr.split('-').map(Number);
  const anchorDay = new Date(sy, sm - 1, sd);
  if (mode === 'prepare') {
    anchorDay.setDate(anchorDay.getDate() - anchorDay.getDay()); // getDay() 0 = Sunday
  }

  const days = [];
  for (let i = 6; i >= 0; i--) {
    const day = new Date(anchorDay);
    // prepare: Sun, Mon, …, Sat (anchor is Sunday) ; log: anchor-6, …, anchor
    day.setDate(anchorDay.getDate() + (mode === 'prepare' ? (6 - i) : -i));
    const dateStr = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    const dayData = dailyLog[dateStr] || {};
    const entries = dayData.entries || [];
    const daySkipped = !!dayData.daySkipped;

    // Group entries by meal slot — store full entry data
    const bySlot = {};
    for (const slot of MEAL_SLOTS) bySlot[slot] = [];
    for (let ei = 0; ei < entries.length; ei++) {
      const entry = entries[ei];
      const slot = entry.mealSlot && MEAL_SLOTS.includes(entry.mealSlot) ? entry.mealSlot : 'snack';
      const name = entry.type === 'custom_meal' ? entry.recipeName : entry.type === 'recipe' ? entry.recipeName : entry.ingredientName;
      bySlot[slot].push({ id: entry.id, entryIndex: ei, name: name || 'Unknown', sourceDate: dateStr, recipeId: entry.recipeId || null, type: entry.type, editable: entry.type === 'custom_meal' || entry.type === 'recipe', clickable: true, nutrition: entry.nutrition || null, entry });
    }

    // Compute totals for macros + fruit/veg servings
    const totals = {};
    for (const key of macroKeys) totals[key] = 0;
    for (const key of servingKeys) totals[key] = 0;
    if (!daySkipped) {
      for (const entry of entries) {
        if (entry.nutrition) {
          for (const key of macroKeys) totals[key] += entry.nutrition[key] || 0;
          for (const key of servingKeys) totals[key] += entry.nutrition[key] || 0;
        }
      }
    }

    // Count main meal entries (breakfast, lunch, dinner) — 3+ entries = full day
    const skippedCount = (dayData.skippedMeals || []).length;
    const mainMealEntries = ['breakfast', 'lunch', 'dinner'].reduce((sum, slot) => sum + bySlot[slot].length, 0) + skippedCount;

    days.push({
      dateStr,
      label: day.toLocaleDateString('en-US', { weekday: 'short' }),
      dayNum: day.getDate(),
      daySkipped,
      skippedMeals: dayData.skippedMeals || [],
      bySlot,
      totals,
      hasEntries: entries.length > 0,
      fullDay: mainMealEntries >= 3,
      isPast: dateStr < todayStr(),
      cookRecipes: Array.isArray(dayData.cookRecipes) ? dayData.cookRecipes : [],
      // Slots the user marked "eating out — won't be tracked" (greyed, counts as
      // an eating-out meal, and the drag-spread skips them). Mirrors skippedMeals.
      eatingOutMeals: Array.isArray(dayData.eatingOutMeals) ? dayData.eatingOutMeals : [],
    });
  }

  // Compute current streak: consecutive days with 3+ meals tracked
  // Today doesn't break the streak if incomplete — start from yesterday, then add today if it qualifies
  const streak = useMemo(() => {
    const today = todayStr();

    function dayQualifies(dateStr) {
      const dayData = dailyLog[dateStr];
      if (!dayData) return false;
      if (dayData.daySkipped) return true;
      const entries = dayData.entries || [];
      let mainCount = (dayData.skippedMeals || []).length;
      for (const entry of entries) {
        if (entry.mealSlot && ['breakfast', 'lunch', 'dinner'].includes(entry.mealSlot)) mainCount++;
      }
      return mainCount >= 3;
    }

    // Count streak backwards from yesterday
    let count = 0;
    let checkDate = shiftDate(today, -1);
    while (true) {
      if (!dailyLog[checkDate]) break;
      if (dayQualifies(checkDate)) { count++; checkDate = shiftDate(checkDate, -1); }
      else break;
    }

    // Add today if it also qualifies
    if (dayQualifies(today)) count++;

    return count;
  }, [dailyLog]);

  // Compute longest streak ever from all daily log data
  const longestStreak = useMemo(() => {
    const dates = Object.keys(dailyLog).sort();
    if (dates.length === 0) return 0;

    function isFullDay(dateStr) {
      const dayData = dailyLog[dateStr];
      if (!dayData) return false;
      if (dayData.daySkipped) return true;
      const entries = dayData.entries || [];
      let mainCount = (dayData.skippedMeals || []).length;
      for (const entry of entries) {
        if (entry.mealSlot && ['breakfast', 'lunch', 'dinner'].includes(entry.mealSlot)) mainCount++;
      }
      return mainCount >= 3;
    }

    let best = 0;
    let current = 0;
    let prevDate = null;
    for (const d of dates) {
      if (isFullDay(d)) {
        if (prevDate && shiftDate(prevDate, 1) === d) {
          current++;
        } else {
          current = 1;
        }
        if (current > best) best = current;
        prevDate = d;
      } else {
        current = 0;
        prevDate = d;
      }
    }
    return best;
  }, [dailyLog]);

  // % of this week's main meals (breakfast/lunch/dinner across the 7 days) that
  // have been tracked — counted as tracked when logged, skipped, or on a
  // not-tracked day. Snacks/desserts are excluded, matching the "full day" rule.
  const mealsTrackedPct = (() => {
    const MAIN = ['breakfast', 'lunch', 'dinner'];
    const total = days.length * MAIN.length;
    if (!total) return 0;
    let tracked = 0;
    for (const day of days) {
      for (const slot of MAIN) {
        if (day.daySkipped || day.skippedMeals.includes(slot) || day.bySlot[slot].length > 0) tracked++;
      }
    }
    return Math.round((tracked / total) * 100);
  })();

  return (
    <div className={styles.weeklyView}>
      <div className={styles.weeklyTitleRow}>
        <h3 className={styles.weeklyTitle}>
          {mode === 'prepare' ? 'Prepare This Week (Sun–Sat)' : 'Food Log'}
          {mode === 'prepare' && (
            <span className={styles.mealsTrackedPct}>{mealsTrackedPct}% of meals tracked</span>
          )}
        </h3>
        {mode === 'prepare' ? (
          <span className={styles.prepareHint}>
            {weeklyPlan.length === 0
              ? 'Add recipes to This Week’s Menu to enable auto-fill.'
              : 'Pick what you’re cooking each day — meals fill forward from that day.'}
          </span>
        ) : (
          <div className={styles.streakRow}>
            <span className={styles.streakBadge}>
              <span className={styles.streakFire}>&#x1F525;</span> {streak} day streak
            </span>
            <span className={styles.streakBest}>
              Best: {longestStreak} days
            </span>
          </div>
        )}
      </div>
      {mode === 'prepare' && (
        <div className={styles.cookDragList}>
          {(() => {
            const cookItems = weeklyPlan.map(id => recipes.find(r => r.id === id)).filter(Boolean);
            if (cookItems.length === 0) {
              return <span className={styles.cookDragEmpty}>Add recipes to This Week’s Menu to drag them onto a day.</span>;
            }
            return cookItems.map(r => (
              <span
                key={r.id}
                className={styles.cookDragChip}
                draggable
                onDragStart={e => { e.dataTransfer.setData('text/plain', JSON.stringify({ cookRecipeId: r.id })); e.stopPropagation(); }}
                title={`Drag “${r.title}” onto a day to cook it`}
              >
                {r.title}
              </span>
            ));
          })()}
        </div>
      )}
      <div className={styles.weeklyColsWrap}>
        <div
          className={styles.weeklyGrid}
          style={{ gridTemplateColumns: `120px repeat(${days.length}, minmax(0, 1fr))` }}
        >
          {/* Header row: empty corner + day headers */}
          <div className={styles.weeklyGridCorner} aria-hidden />
          {days.map(day => (
            <div
              key={`hdr-${day.dateStr}`}
              className={`${styles.weeklyGridDayHeader} ${day.dateStr === date ? styles.weeklyGridDayHeaderActive : ''} ${cookDragOverDate === day.dateStr ? styles.cookDropOver : ''}`}
              onClick={() => onDayClick(day.dateStr)}
              onDragOver={mode === 'prepare' ? (e => { e.preventDefault(); setCookDragOverDate(day.dateStr); }) : undefined}
              onDragLeave={mode === 'prepare' ? (() => setCookDragOverDate(null)) : undefined}
              onDrop={mode === 'prepare' ? (e => {
                e.preventDefault();
                setCookDragOverDate(null);
                try {
                  const data = JSON.parse(e.dataTransfer.getData('text/plain'));
                  if (data.cookRecipeId && onSetCookRecipes) {
                    const cur = day.cookRecipes || [];
                    if (!cur.includes(data.cookRecipeId)) onSetCookRecipes(day.dateStr, [...cur, data.cookRecipeId]);
                  }
                } catch { /* ignore */ }
              }) : undefined}
            >
              {day.fullDay && <span className={styles.weeklyColStar}>&#x2B50;</span>}
              <span className={styles.weeklyColDay}>{day.label}</span>
              <span className={styles.weeklyColNum}>
                {day.dayNum}<sup className={styles.weeklyColOrd}>{ordinal(day.dayNum)}</sup>
              </span>
              {/* Recipes dragged onto this day get a "cooking" tag right here in
                  the day box (the drop target). */}
              {mode === 'prepare' && Array.isArray(day.cookRecipes) && day.cookRecipes.length > 0 && (
                <div className={styles.cookTagWrap}>
                  {day.cookRecipes.map(id => {
                    const r = recipes.find(x => x.id === id);
                    return (
                      <span key={id} className={styles.cookTag} title={r ? `Cooking ${r.title} this day` : 'Cooking this day'}>
                        <span className={styles.cookTagName}>🍳 {r ? r.title : 'Recipe'}</span>
                        {onSetCookRecipes && (
                          <button
                            type="button"
                            className={styles.cookTagRemove}
                            onClick={(e) => { e.stopPropagation(); onSetCookRecipes(day.dateStr, day.cookRecipes.filter(x => x !== id)); }}
                            aria-label="Remove from cooking"
                          >×</button>
                        )}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          ))}

          {/* One row per meal slot: label cell + day cells */}
          {MEAL_SLOTS.map((slot, slotIdx) => (
            <React.Fragment key={`row-${slot}`}>
              <div
                className={`${styles.weeklyGridSlotLabel} ${slotIdx > 0 ? styles.weeklyGridRowDivider : ''}`}
              >
                {MEAL_LABELS[slot]}
              </div>
              {days.map(day => {
                const isDragTarget = dragOver?.dateStr === day.dateStr && dragOver?.slot === slot;
                const isActive = day.dateStr === date;
                const cellClass = [
                  styles.weeklyGridCell,
                  isActive ? styles.weeklyGridCellActive : '',
                  slotIdx > 0 ? styles.weeklyGridRowDivider : '',
                  isDragTarget ? styles.weeklySlotDragOver : '',
                ].filter(Boolean).join(' ');
                return (
                  <div
                    key={`${day.dateStr}-${slot}`}
                    className={cellClass}
                    onClick={() => onDayClick(day.dateStr)}
                    onDragOver={e => { e.preventDefault(); setDragOver({ dateStr: day.dateStr, slot }); }}
                    onDragLeave={() => setDragOver(null)}
                    onDrop={e => {
                      e.preventDefault();
                      setDragOver(null);
                      try {
                        const data = JSON.parse(e.dataTransfer.getData('text/plain'));
                        // Cook-recipe drag onto a specific day/meal cell → fill this
                        // exact slot forward by the recipe's servings. (Dropping on a
                        // day header instead auto-distributes by the recipe's category.)
                        if (data.cookRecipeId && mode === 'prepare' && onDropCookRecipeInSlot) {
                          onDropCookRecipeInSlot(data.cookRecipeId, day.dateStr, slot);
                        } else if (data.entryId) {
                          onMoveEntry(data.sourceDate, data.entryId, day.dateStr, slot);
                        }
                      } catch { /* ignore */ }
                    }}
                  >
                    <div className={styles.weeklyGridCellHeader}>
                      {/* Eating out sits in the LEFT corner of the cell, away from
                          the − / + pair on the right: it's a different kind of
                          action (this meal isn't tracked at all), and mis-clicking
                          it while adding food was too easy when they were adjacent. */}
                      {mode === 'prepare' && slot !== 'snack' && onToggleEatingOut && (
                        <button
                          className={`${styles.weeklySlotEatOutBtn} ${day.eatingOutMeals.includes(slot) ? styles.weeklySlotEatOutBtnActive : ''}`}
                          onClick={e => { e.stopPropagation(); onToggleEatingOut(day.dateStr, slot); }}
                          title={day.eatingOutMeals.includes(slot)
                            ? `Eating out — click to track ${MEAL_LABELS[slot]} again`
                            : `Mark ${MEAL_LABELS[slot]} as eating out (won't be tracked)`}
                        >×</button>
                      )}
                      <div className={styles.weeklySlotBtns}>
                        <button
                          className={styles.weeklySlotRemoveBtn}
                          onClick={e => {
                            e.stopPropagation();
                            const slotItems = day.bySlot[slot];
                            if (slotItems.length > 0) {
                              const lastItem = slotItems[slotItems.length - 1];
                              onRemoveLastEntry(day.dateStr, slot, lastItem.id, lastItem.entryIndex);
                            }
                          }}
                          title={`Remove from ${MEAL_LABELS[slot]}`}
                        >&minus;</button>
                        <button
                          className={styles.weeklySlotAddBtn}
                          onClick={e => { e.stopPropagation(); onAddToSlot(day.dateStr, slot); }}
                          title={`Add to ${MEAL_LABELS[slot]}`}
                        >+</button>
                      </div>
                    </div>
                    {day.daySkipped ? (
                      <span className={styles.weeklyColSkipped}>Not Tracked</span>
                    ) : day.eatingOutMeals.includes(slot) ? (
                      (mode === 'prepare' && onPickEatOut) ? (
                        <button
                          type="button"
                          className={`${styles.weeklyColEatingOut} ${styles.weeklyColEatingOutBtn}`}
                          onClick={e => { e.stopPropagation(); onPickEatOut(day.dateStr, slot); }}
                          title="Eating out — click to pick where you ate. (Use × above to track this meal normally again.)"
                        >🍔 Eating out — pick a place</button>
                      ) : (
                        <span className={styles.weeklyColEatingOut} title="Eating out — not tracked. Click × to track this meal again.">🍔 Eating out</span>
                      )
                    ) : day.skippedMeals.includes(slot) ? (
                      <span className={styles.weeklyColSkippedMeal}>Skipped</span>
                    ) : day.bySlot[slot].length > 0 ? day.bySlot[slot].map((item) => (
                      <div
                        key={item.id}
                        className={styles.weeklyColMealWrap}
                        draggable
                        onDragStart={e => {
                          e.dataTransfer.setData('text/plain', JSON.stringify({ sourceDate: item.sourceDate, entryId: item.id }));
                          e.stopPropagation();
                        }}
                        onClick={e => {
                          e.stopPropagation();
                          if (item.editable && onEditEntry) {
                            onEditEntry(item.id, item.sourceDate);
                          } else if (item.recipeId && onViewRecipe) {
                            onViewRecipe(item.recipeId);
                          } else if (item.entry) {
                            onSelectDate && onSelectDate(item.sourceDate);
                          }
                        }}
                      >
                        <span className={`${styles.weeklyColMeal} ${styles.weeklyColMealClickable} ${item.entry?.autoSuggested ? styles.weeklyColMealSuggested : ''}`}>
                          {item.entry?.cooked && (
                            <span className={styles.cookedIcon} title="Cook this on this day" aria-label="Cook this on this day">🍳</span>
                          )}
                          {item.entry?.eatingOut && <span className={styles.eatingOutTag} title="Eating out — counts toward your weekly eating-out goal">🍔 </span>}
                          {item.name}
                          {item.entry?.brand && <span className={styles.entryBrand}>{item.entry.brand}</span>}
                          {item.entry?.autoSuggested && <span className={styles.suggestedTag}>auto</span>}
                          {eventTagOf(item.entry) && <span title={`Special meal: ${eventTagOf(item.entry)}`} aria-label={`Special meal: ${eventTagOf(item.entry)}`}> 🎉</span>}
                        </span>
                        {item.nutrition && item.nutrition.calories > 0 && (
                          <span className={styles.weeklyColMealNutrition}>
                            {Math.round(item.nutrition.calories)} cal &middot; {Math.round(item.nutrition.protein || 0)}p &middot; {Math.round(item.nutrition.carbs || 0)}c &middot; {Math.round(item.nutrition.fat || 0)}f
                          </span>
                        )}
                      </div>
                    )) : (day.isPast && slot !== 'snack') ? (
                      <span className={styles.weeklyColNotTracked}>Not Tracked</span>
                    ) : (
                      <span className={styles.weeklyColEmpty}></span>
                    )}
                  </div>
                );
              })}
            </React.Fragment>
          ))}
        </div>
      </div>
      {goals && (
        <div className={styles.weeklyColsWrap} style={{ marginTop: '0.75rem' }}>
          <div
            className={styles.weeklyMacroGrid}
            style={{ gridTemplateColumns: `120px repeat(${days.length}, minmax(0, 1fr))` }}
          >
            <div className={styles.weeklyGridSlotLabel}>Daily macros</div>
            {days.map(day => (
              <div key={day.dateStr} className={`${styles.weeklyMacroCol} ${day.dateStr === date ? styles.weeklyMacroColActive : ''}`}>
                <div className={styles.weeklyMacroBody}>
                  {macroKeys.map(key => {
                    const n = NUTRIENTS.find(x => x.key === key);
                    const label = key === 'calories' ? 'Cal' : (n?.label || key);
                    const unit = key === 'calories' ? '' : 'g';
                    const val = Math.round(day.totals[key]);
                    // Calories: optionally fold in Whoop calories burned for
                    // this day so the budget reflects activity (opt-in toggle).
                    let goal = goals[key] || 0;
                    let whoopAdd = 0;
                    if (key === 'calories') {
                      const eff = effectiveCalorieGoal(goals.calories, day.dateStr);
                      goal = eff.goal;
                      whoopAdd = eff.whoop;
                    }
                    const pct = goal > 0 ? Math.round(val / goal * 100) : 0;
                    let color;
                    if (day.daySkipped || !day.hasEntries) {
                      color = 'var(--color-text-muted)';
                    } else if (key === 'protein') {
                      // Protein: under is bad (red), at/over is good (green)
                      color = pct >= 100 ? 'var(--color-success, #16a34a)' : 'var(--color-danger, #dc2626)';
                    } else {
                      // Calories, carbs, fat: over is bad (red), at/under is good (green)
                      color = pct <= 100 ? 'var(--color-success, #16a34a)' : 'var(--color-danger, #dc2626)';
                    }
                    return day.daySkipped || !day.hasEntries ? (
                      <React.Fragment key={key}>
                        <span className={styles.weeklyMacroRowLabel}>{label}</span>
                        <span className={styles.weeklyMacroRowDash}>—</span>
                      </React.Fragment>
                    ) : (
                      <React.Fragment key={key}>
                        <span className={styles.weeklyMacroRowLabel}>
                          {label}{key === 'calories' && whoopAdd > 0 ? ' ⌚' : ''}
                        </span>
                        <span
                          className={styles.weeklyMacroVal}
                          title={key === 'calories' && whoopAdd > 0
                            ? `Goal ${goals.calories} + ${whoopAdd} burned (Whoop) = ${goal} cal`
                            : undefined}
                        >{val}{unit}</span>
                        <span className={styles.weeklyMacroPct} style={{ color }}>{pct}%</span>
                      </React.Fragment>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
          {whoopBudgetEnabled() && whoopCaloriesForDate(date) > 0 && (
            <div className={styles.weeklyWhoopNote}>
              ⌚ Calorie goal includes <strong>+{whoopCaloriesForDate(date)} cal</strong> burned (Whoop) for the selected day.
            </div>
          )}
        </div>
      )}
      {goals && (
        <div className={styles.weeklyColsWrap} style={{ marginTop: '0.5rem' }}>
          <div
            className={styles.weeklyMacroGrid}
            style={{ gridTemplateColumns: `120px repeat(${days.length}, minmax(0, 1fr))` }}
          >
            <div className={styles.weeklyGridSlotLabel}>Fruit &amp; veg</div>
            {days.map(day => (
              <div key={day.dateStr} className={`${styles.weeklyMacroCol} ${day.dateStr === date ? styles.weeklyMacroColActive : ''}`}>
                <div className={styles.weeklyMacroBody}>
                  {SERVING_ROWS.map(({ key, label, defGoal }) => {
                    const goal = goals[key] || defGoal;
                    const val = Math.round((day.totals[key] || 0) * 10) / 10;
                    const pct = goal > 0 ? Math.round(val / goal * 100) : 0;
                    // Servings: hitting the goal is good (green), short is red.
                    const color = pct >= 100 ? 'var(--color-success, #16a34a)' : 'var(--color-danger, #dc2626)';
                    return day.daySkipped || !day.hasEntries ? (
                      <React.Fragment key={key}>
                        <span className={styles.weeklyMacroRowLabel}>{label}</span>
                        <span className={styles.weeklyMacroRowDash}>—</span>
                      </React.Fragment>
                    ) : (
                      <React.Fragment key={key}>
                        <span className={styles.weeklyMacroRowLabel}>{label}</span>
                        <span className={styles.weeklyMacroVal}>{val}/{goal}</span>
                        <span className={styles.weeklyMacroPct} style={{ color }}>{pct}%</span>
                      </React.Fragment>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {renderDayWorkout && (
        <div className={styles.weeklyColsWrap} style={{ marginTop: '0.5rem' }}>
          <div
            className={styles.weeklyMacroGrid}
            style={{ gridTemplateColumns: `120px repeat(${days.length}, minmax(0, 1fr))` }}
          >
            <div className={styles.weeklyGridSlotLabel}>Workout</div>
            {days.map(day => (
              <div key={day.dateStr} className={`${styles.weeklyMacroCol} ${day.dateStr === date ? styles.weeklyMacroColActive : ''}`}>
                {renderDayWorkout(day.dateStr)}
              </div>
            ))}
          </div>
        </div>
      )}
      {renderDayEvents && (
        <div className={styles.weeklyColsWrap} style={{ marginTop: '0.5rem' }}>
          <div
            className={`${styles.weeklyMacroGrid} ${styles.weeklyEventsGrid}`}
            style={{ gridTemplateColumns: `120px repeat(${days.length}, minmax(0, 1fr))` }}
          >
            <div className={styles.weeklyGridSlotLabel}>Events</div>
            {days.map(day => (
              <div key={day.dateStr} className={`${styles.weeklyMacroCol} ${styles.weeklyEventsCell} ${day.dateStr === date ? styles.weeklyMacroColActive : ''}`}>
                {renderDayEvents(day.dateStr)}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ── KPI Alerts (merged with recommendations) ── */
const WEEKLY_PLAN_KEY = 'sunday-weekly-plan';

/* ── Edit Estimated Meal Modal ── */
function EditEstimateModal({ entry, user, onSave, onClose, getRecipe, onTag, eventSuggestions = [] }) {
  // The holiday / event tag saves on its own (onTag), never through Save:
  // Save re-looks-up the nutrition, and tagging must not change a logged meal.
  const [eventName, setEventName] = useState(() => eventTagOf(entry));
  const savedTag = eventTagOf(entry);
  // Friend-share state. friendsList is lazy-loaded on first Share click so
  // we don't pay the round-trip for every edit-modal open.
  const [showShareDropdown, setShowShareDropdown] = useState(false);
  const [friendsList, setFriendsList] = useState(null);
  const [shareMsg, setShareMsg] = useState(null);
  const [sharing, setSharing] = useState(false);

  async function handleShareClick() {
    if (showShareDropdown) { setShowShareDropdown(false); return; }
    if (!user) return;
    if (!friendsList) {
      try {
        const frs = await loadFriends(user.uid);
        setFriendsList(frs);
      } catch {
        setFriendsList([]);
      }
    }
    setShareMsg(null);
    setShowShareDropdown(true);
  }

  async function handleShareWith(friend) {
    if (!user || sharing) return;
    setSharing(true);
    try {
      const myUsername = await getUsername(user.uid);
      await shareMeal(user.uid, friend.uid, myUsername || user.displayName || '', entry);

      // Fire-and-forget email notification — failure here shouldn't block
      // the share. The Firestore doc is the source of truth.
      if (friend.email) {
        fetch('/api/notify-friend-request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'shared-meal',
            toEmail: friend.email,
            toName: friend.displayName || friend.username || '',
            fromUsername: myUsername || user.displayName || '',
            mealName: entry.recipeName || entry.ingredientName || 'Untitled meal',
          }),
        }).catch(() => {});
      }

      setShowShareDropdown(false);
      setShareMsg(`Shared with @${friend.username}!`);
      setTimeout(() => setShareMsg(null), 3000);
    } catch (err) {
      console.error('Share meal error:', err);
      setShareMsg('Failed to share.');
      setTimeout(() => setShareMsg(null), 3000);
    } finally {
      setSharing(false);
    }
  }
  const [items, setItems] = useState(() => {
    if (entry.ingredientData && entry.ingredientData.length > 0) {
      return entry.ingredientData.map(i => ({ ...i }));
    }
    // For recipe entries, load ingredients from the recipe store
    if (entry.type === 'recipe' && entry.recipeId && getRecipe) {
      const recipe = getRecipe(entry.recipeId);
      if (recipe && recipe.ingredients?.length > 0) {
        return recipe.ingredients.map(i => ({
          quantity: i.quantity || '1',
          measurement: i.measurement || '',
          ingredient: i.ingredient || '',
          notes: i.notes || '',
          topping: i.topping || false,
          nutrition: {},
        }));
      }
    }
    // Parse from string ingredients
    return (entry.ingredients || []).map(str => {
      const parts = str.match(/^([\d./]+)?\s*(\w+)?\s+(.+)$/);
      return parts
        ? { quantity: parts[1] || '1', measurement: parts[2] || '', ingredient: parts[3] || str, nutrition: {} }
        : { quantity: '1', measurement: '', ingredient: str, nutrition: {} };
    });
  });
  const [loading, setLoading] = useState(false);
  const [calcBreakdown, setCalcBreakdown] = useState(null);
  const [calcNutrition, setCalcNutrition] = useState(null);
  const [calculating, setCalculating] = useState(false);
  // Per-ingredient breakdown subtab: macros vs. fruit & veg servings.
  const [breakdownMode, setBreakdownMode] = useState('nutrition');

  // Nutrition display keys
  const displayKeys = ['calories', 'protein', 'carbs', 'fat'];
  // Columns for the per-ingredient breakdown, per the active subtab.
  const breakdownKeys = breakdownMode === 'produce' ? ['vegServings', 'fruitServings'] : displayKeys;
  const existingNutrition = calcNutrition || entry.nutrition || {};
  const existingBreakdown = calcBreakdown || entry.ingredientNutrition || entry.ingredientData?.filter(d => d.nutrition && Object.keys(d.nutrition).length > 0) || [];
  const hasBreakdown = existingBreakdown.length > 0;
  const canCalculate = !hasBreakdown && items.length > 0;

  // Fruit & veg servings for this meal — from the stored totals, falling back to
  // summing the per-ingredient breakdown. Shown even when 0 so the count is explicit.
  const produceTotal = (key) =>
    (Number(existingNutrition[key]) || 0) ||
    existingBreakdown.reduce((s, ing) => s + (Number(ing?.nutrition?.[key]) || 0), 0);
  const vegServingsTotal = produceTotal('vegServings');
  const fruitServingsTotal = produceTotal('fruitServings');

  async function calculateBreakdown() {
    setCalculating(true);
    try {
      const result = await fetchNutritionForRecipe(items.filter(i => i.ingredient.trim()));
      const totalNutrition = {};
      for (const n of NUTRIENTS) totalNutrition[n.key] = result.totals[n.key] || 0;
      const breakdown = items.filter(i => i.ingredient.trim()).map((item, idx) => ({
        name: `${item.quantity} ${item.measurement} ${item.ingredient}`,
        ingredient: item.ingredient,
        quantity: item.quantity,
        measurement: item.measurement,
        nutrition: result.items[idx]?.nutrients || {},
        source: 'lookup',
      }));
      setCalcBreakdown(breakdown);
      setCalcNutrition(totalNutrition);
    } catch {} finally {
      setCalculating(false);
    }
  }

  function updateItem(index, field, value) {
    setItems(prev => prev.map((item, i) => i === index ? { ...item, [field]: value } : item));
  }

  function removeItem(index) {
    setItems(prev => prev.filter((_, i) => i !== index));
  }

  function addItem() {
    setItems(prev => [...prev, { quantity: '1', measurement: 'g', ingredient: '', nutrition: {} }]);
  }

  async function handleSave() {
    setLoading(true);
    try {
      // Re-fetch nutrition for updated ingredients
      const result = await fetchNutritionForRecipe(items.filter(i => i.ingredient.trim()));
      const totalNutrition = {};
      for (const n of NUTRIENTS) totalNutrition[n.key] = result.totals[n.key] || 0;
      const updatedIngredientData = items.filter(i => i.ingredient.trim()).map((item, idx) => ({
        ...item,
        nutrition: result.items[idx]?.nutrients || {},
      }));
      const ingredientNutrition = updatedIngredientData.map(item => ({
        name: `${item.quantity} ${item.measurement} ${item.ingredient}`,
        ingredient: item.ingredient,
        quantity: item.quantity,
        measurement: item.measurement,
        nutrition: item.nutrition,
        source: 'lookup',
      }));
      onSave({
        ingredients: updatedIngredientData.map(i => `${i.quantity} ${i.measurement} ${i.ingredient}`),
        ingredientData: updatedIngredientData,
        ingredientNutrition,
        nutrition: totalNutrition,
      });
    } catch {
      // Fallback: save without re-fetching
      onSave({
        ingredients: items.filter(i => i.ingredient.trim()).map(i => `${i.quantity} ${i.measurement} ${i.ingredient}`),
        ingredientData: items.filter(i => i.ingredient.trim()),
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={styles.modalOverlay} onClick={onClose}>
      <div className={styles.modalContent} onClick={e => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <h3 className={styles.modalTitle}>Edit: {entry.recipeName}</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', position: 'relative' }}>
            {user && (
              <button
                type="button"
                onClick={handleShareClick}
                disabled={sharing}
                style={{
                  padding: '0.3rem 0.7rem',
                  border: '1px solid #CBD5E1',
                  borderRadius: '6px',
                  background: showShareDropdown ? '#EFF6FF' : '#fff',
                  color: '#3B7DDD',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  cursor: sharing ? 'wait' : 'pointer',
                  fontFamily: 'inherit',
                }}
              >
                {sharing ? '…' : 'Share'}
              </button>
            )}
            <button className={styles.modalClose} onClick={onClose}>&times;</button>
            {showShareDropdown && (
              <div
                onClick={e => e.stopPropagation()}
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  right: 0,
                  zIndex: 30,
                  minWidth: 220,
                  maxHeight: 280,
                  overflowY: 'auto',
                  background: '#fff',
                  border: '1px solid #E2E8F0',
                  borderRadius: '8px',
                  boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                  padding: '0.4rem 0',
                }}
              >
                {!friendsList ? (
                  <div style={{ padding: '0.6rem 0.9rem', fontSize: '0.78rem', color: '#64748B' }}>Loading…</div>
                ) : friendsList.length === 0 ? (
                  <div style={{ padding: '0.6rem 0.9rem', fontSize: '0.78rem', color: '#64748B' }}>
                    No friends yet. Add some on the Friends page.
                  </div>
                ) : (
                  friendsList.map(friend => (
                    <button
                      key={friend.uid}
                      type="button"
                      onClick={() => handleShareWith(friend)}
                      disabled={sharing}
                      style={{
                        display: 'block',
                        width: '100%',
                        textAlign: 'left',
                        padding: '0.5rem 0.9rem',
                        border: 'none',
                        background: 'transparent',
                        color: '#1E293B',
                        fontSize: '0.84rem',
                        fontWeight: 500,
                        cursor: sharing ? 'wait' : 'pointer',
                        fontFamily: 'inherit',
                      }}
                      onMouseEnter={e => (e.currentTarget.style.background = '#F1F5F9')}
                      onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                    >
                      @{friend.username}{friend.displayName ? ` · ${friend.displayName}` : ''}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
        {shareMsg && (
          <div style={{ padding: '0.4rem 0.7rem', marginBottom: '0.5rem', borderRadius: '6px', background: shareMsg.startsWith('Failed') ? '#FEF2F2' : '#ECFDF5', color: shareMsg.startsWith('Failed') ? '#B91C1C' : '#047857', fontSize: '0.78rem', fontWeight: 600 }}>
            {shareMsg}
          </div>
        )}

        {onTag && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', margin: '0 0 0.75rem', padding: '0.5rem 0.65rem', background: '#f5f3ff', border: '1px solid #ddd6fe', borderRadius: 8 }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#6d28d9', whiteSpace: 'nowrap' }}>🎉 Holiday / event</span>
            <input
              type="text"
              list="edit-entry-events"
              value={eventName}
              placeholder="e.g. Thanksgiving"
              onChange={e => setEventName(e.target.value)}
              style={{ flex: 1, minWidth: 140, border: '1px solid #ddd6fe', borderRadius: 6, padding: '0.3rem 0.5rem', fontSize: '0.84rem', fontFamily: 'inherit' }}
            />
            <datalist id="edit-entry-events">
              {eventSuggestions.map(s => <option key={s} value={s} />)}
            </datalist>
            <button
              type="button"
              disabled={eventName.trim() === savedTag}
              onClick={() => onTag(eventName)}
              style={{ border: 'none', background: '#7c3aed', color: '#fff', borderRadius: 6, padding: '0.3rem 0.7rem', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', opacity: eventName.trim() === savedTag ? 0.5 : 1 }}
            >{eventName.trim() ? (savedTag ? 'Update tag' : 'Tag') : 'Remove tag'}</button>
          </div>
        )}

        {/* Nutrition totals summary */}
        {existingNutrition.calories > 0 && (
          <div className={styles.editNutritionSummary}>
            <span className={styles.editNutritionTitle}>Nutrition Totals</span>
            <div className={styles.editNutritionChips}>
              {displayKeys.map(key => {
                const n = NUTRIENTS.find(x => x.key === key);
                const val = existingNutrition[key] || 0;
                return (
                  <span key={key} className={styles.editNutritionChip}>
                    <span className={styles.editNutritionChipVal}>{fmtNutrient(val, key)}</span>
                    <span className={styles.editNutritionChipLabel}>{SHORT_LABELS[key] || key}</span>
                  </span>
                );
              })}
              <span className={styles.editNutritionChip}>
                <span className={styles.editNutritionChipVal}>{fmtNutrient(vegServingsTotal, 'vegServings')}</span>
                <span className={styles.editNutritionChipLabel}>veg servings</span>
              </span>
              <span className={styles.editNutritionChip}>
                <span className={styles.editNutritionChipVal}>{fmtNutrient(fruitServingsTotal, 'fruitServings')}</span>
                <span className={styles.editNutritionChipLabel}>fruit servings</span>
              </span>
            </div>
          </div>
        )}

        {/* Calculate breakdown button for old entries */}
        {canCalculate && (
          <button className={styles.addEstimateRowBtn} onClick={calculateBreakdown} disabled={calculating} style={{ marginBottom: '0.5rem' }}>
            {calculating ? 'Calculating...' : 'Show Nutrition Breakdown'}
          </button>
        )}

        {/* Per-ingredient nutrition breakdown — grouped by batch vs per-meal */}
        {existingBreakdown.length > 0 && (() => {
          // Enrich with topping flags from the recipe if missing
          let enriched = existingBreakdown;
          if (entry.recipeId && getRecipe && !enriched.some(ing => ing.topping)) {
            const recipe = getRecipe(entry.recipeId);
            if (recipe?.ingredients) {
              enriched = enriched.map((ing, idx) => ({
                ...ing,
                topping: recipe.ingredients[idx]?.topping || false,
              }));
            }
          }
          const perMeal = enriched.filter(ing => ing.topping);
          const batch = enriched.filter(ing => !ing.topping);
          const hasGroups = perMeal.length > 0;

          function renderIngRow(ing, i, keyPrefix) {
            const ingName = ing.name || `${ing.quantity || ''} ${ing.measurement || ''} ${ing.ingredient || ''}`.trim();
            const ingN = ing.nutrition || {};
            return (
              <div key={`${keyPrefix}-${i}`} className={styles.editIngBreakdownRow}>
                <span className={styles.editIngBreakdownName}>{ingName}</span>
                <div className={styles.editIngBreakdownMacros}>
                  {breakdownKeys.map(key => (
                    <span key={key} className={styles.editIngBreakdownMacro}>
                      {fmtNutrient(ingN[key], key)}
                    </span>
                  ))}
                </div>
              </div>
            );
          }

          return (
            <div className={styles.editIngBreakdown}>
              <span className={styles.editIngBreakdownTitle}>Per Ingredient</span>
              {/* Subtab: per-ingredient macros vs. fruit & veg servings. */}
              <div style={{ display: 'inline-flex', gap: 2, background: '#f1f5f9', borderRadius: 8, padding: 2, margin: '0.25rem 0 0.4rem' }}>
                {[['nutrition', 'Nutrition'], ['produce', 'Fruit & Veg']].map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setBreakdownMode(m)}
                    style={{
                      cursor: 'pointer', border: 'none', borderRadius: 6, padding: '0.25rem 0.6rem',
                      fontSize: '0.72rem', fontWeight: 600, fontFamily: 'inherit',
                      background: breakdownMode === m ? '#fff' : 'transparent',
                      color: breakdownMode === m ? '#111' : '#64748b',
                      boxShadow: breakdownMode === m ? '0 1px 2px rgba(0,0,0,0.1)' : 'none',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className={styles.editIngBreakdownHeader}>
                <span style={{ flex: 1 }}></span>
                <div className={styles.editIngBreakdownMacros}>
                  {breakdownKeys.map(key => (
                    <span key={key} className={styles.editIngBreakdownHeaderLabel}>{SHORT_LABELS[key]}</span>
                  ))}
                </div>
              </div>
              {hasGroups && <div className={styles.ingBreakdownSection}>Batch (÷ servings)</div>}
              {batch.map((ing, i) => renderIngRow(ing, i, 'b'))}
              {hasGroups && (
                <>
                  <div className={styles.ingBreakdownSection}>Per Meal</div>
                  {perMeal.map((ing, i) => renderIngRow(ing, i, 'pm'))}
                </>
              )}
              <div className={styles.editIngBreakdownRow} style={{ borderTop: '1px solid var(--color-border)', paddingTop: '0.3rem', marginTop: '0.2rem' }}>
                <span className={styles.editIngBreakdownName} style={{ fontWeight: 600 }}>Total</span>
                <div className={styles.editIngBreakdownMacros}>
                  {breakdownKeys.map(key => (
                    <span key={key} className={styles.editIngBreakdownMacro} style={{ fontWeight: 700 }}>
                      {fmtNutrient(existingNutrition[key], key)}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          );
        })()}

        <table className={styles.editEstimateTable}>
          <thead>
            <tr>
              <th>Qty</th>
              <th>Unit</th>
              <th>Ingredient</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {items.map((item, i) => (
              <tr key={i}>
                <td><input className={styles.editEstimateInput} type="text" value={item.quantity} onChange={e => updateItem(i, 'quantity', e.target.value)} style={{ width: '50px' }} /></td>
                <td><input className={styles.editEstimateInput} type="text" value={item.measurement} onChange={e => updateItem(i, 'measurement', e.target.value)} style={{ width: '60px' }} /></td>
                <td><input className={styles.editEstimateInput} type="text" value={item.ingredient} onChange={e => updateItem(i, 'ingredient', e.target.value)} style={{ width: '100%' }} /></td>
                <td><button className={styles.deleteBtn} onClick={() => removeItem(i)}>&times;</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <button className={styles.addEstimateRowBtn} onClick={addItem}>+ Add Ingredient</button>
        <div className={styles.editEstimateActions}>
          <button className={styles.addBtn} onClick={handleSave} disabled={loading}>{loading ? 'Recalculating...' : 'Save & Recalculate'}</button>
        </div>
      </div>
    </div>
  );
}

const ADMIN_UID = import.meta.env.VITE_ADMIN_UID;

export function KpiAlerts({ dailyLog, recipes, onImportRecipe, cacheVersion, onViewRecipe, selectedDate, user }) {
  const goals = useMemo(loadGoals, []);
  const [, forceUpdate] = useState(0);
  const [confirmAdd, setConfirmAdd] = useState(null); // recipeId or null

  function addToWeeklyPlan(recipeId) {
    try {
      const plan = JSON.parse(localStorage.getItem(WEEKLY_PLAN_KEY) || '[]');
      if (!plan.includes(recipeId)) {
        plan.push(recipeId);
        localStorage.setItem(WEEKLY_PLAN_KEY, JSON.stringify(plan));
        forceUpdate(v => v + 1);
      }
    } catch {}
  }

  const endDate = selectedDate || todayStr();
  const startDate = shiftDate(endDate, -6);

  function formatShort(dateStr) {
    const [, m, d] = dateStr.split('-');
    return `${parseInt(m)}/${parseInt(d)}`;
  }
  const dateRangeLabel = `${formatShort(startDate)} – ${formatShort(endDate)}`;

  // Supplements are a standing list, written to a day only when that day's
  // panel is edited, so reading `day.supplements` alone counted every other
  // day as "took none" — which is what made a daily vitamin D read as a
  // deficiency here while the tracker's own card showed 250% of goal.
  const supplementsByDate = useMemo(() => resolveSupplements(dailyLog), [dailyLog]);

  const data = useMemo(() => {
    if (!goals) return [];
    const cache = loadNutritionCache();
    const results = [];

    // Compute 7-day averages for each nutrient with a goal
    const nutrientTotals = {};
    const nutrientDays = {};
    for (const n of NUTRIENTS) {
      if (!goals[n.key] || goals[n.key] <= 0) continue;
      nutrientTotals[n.key] = 0;
      nutrientDays[n.key] = 0;
    }

    for (let i = 0; i < 7; i++) {
      const dateStr = shiftDate(endDate, -i);
      const dayData = dailyLog[dateStr] || {};
      if (dayData.daySkipped) continue;
      const entries = dayData.entries || [];
      if (entries.length === 0) continue;

      // dayTotals drops entries in skipped slots itself; the goal still has to
      // be scaled down for the meals that weren't eaten.
      const skippedMeals = dayData.skippedMeals || [];
      const skippedMainMeals = skippedMeals.filter(s => ['breakfast', 'lunch', 'dinner'].includes(s)).length;
      const activeFraction = Math.max(0, 1 - (skippedMainMeals / 3));

      // Meals plus the supplements this day counts as taken — its own list, or
      // the standing one it inherits. Otherwise we over-recommend nutrients the
      // user already gets from a daily supplement.
      const { totals: dayNutrients } = dayTotals({
        ...dayData,
        supplements: supplementsByDate[dateStr]?.supplements || [],
      });

      for (const key of Object.keys(nutrientTotals)) {
        const total = dayNutrients[key] || 0;
        const adjustedGoal = goals[key] * activeFraction;
        if (adjustedGoal > 0) {
          nutrientTotals[key] += total / adjustedGoal;
          nutrientDays[key]++;
        }
      }
    }

    // Helper: find top recipes for a specific gap
    function findBestRecipes(key, needMore, count = 3) {
      if (!recipes || recipes.length === 0) return [];
      const scored = [];
      for (const recipe of recipes) {
        if ((recipe.frequency || 'common') === 'retired') continue;
        const cached = cache[recipe.id];
        if (!getCachedTotals(cached)) continue;
        const recipeServings = recipe.servings || 1;
        const perServing = (getCachedTotals(cached)[key] || 0) / recipeServings;
        const goal = goals[key] || 1;
        const pctOfGoal = Math.round((perServing / goal) * 100);
        const unit = key === 'calories' ? '' : 'g';
        if (needMore && pctOfGoal >= 15) {
          scored.push({ id: recipe.id, title: recipe.title, reason: `${Math.round(perServing)}${unit} per serving (${pctOfGoal}% of daily goal)`, score: pctOfGoal });
        } else if (!needMore && pctOfGoal <= 25) {
          scored.push({ id: recipe.id, title: recipe.title, reason: `Only ${Math.round(perServing)}${unit} per serving — a lighter option`, score: 30 - pctOfGoal });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, count);
    }

    function findBestServingRecipes(servingKey, count = 3) {
      if (!recipes || recipes.length === 0) return [];
      const scored = [];
      for (const recipe of recipes) {
        if ((recipe.frequency || 'common') === 'retired') continue;
        const cached = cache[recipe.id];
        if (!getCachedTotals(cached)) continue;
        const recipeServings = recipe.servings || 1;
        const perServing = (getCachedTotals(cached)[servingKey] || 0) / recipeServings;
        if (perServing > 0) {
          scored.push({ id: recipe.id, title: recipe.title, reason: `${Math.round(perServing * 10) / 10} servings per portion`, score: perServing });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, count);
    }

    // Check all nutrients with goals (exclude fruit/veg — handled separately below)
    const OVER_IS_BAD = new Set(['calories', 'carbs', 'fat', 'saturatedFat', 'sugar', 'addedSugar', 'sodium']);
    const SKIP_KEYS = new Set(['vegServings', 'fruitServings', 'fermentedFoods']);
    for (const key of Object.keys(nutrientTotals)) {
      if (nutrientDays[key] === 0) continue;
      if (SKIP_KEYS.has(key)) continue;
      const avgPct = Math.round((nutrientTotals[key] / nutrientDays[key]) * 100);
      const n = NUTRIENTS.find(x => x.key === key);
      const label = n?.label || key;

      if (OVER_IS_BAD.has(key)) {
        // These nutrients: being over 100% is bad
        if (avgPct > 100) {
          const recs = findBestRecipes(key, false);
          results.push({ label, pct: avgPct, headline: label, message: `${avgPct}% of ${label.toLowerCase()} goal this past week`, recs });
        }
      } else {
        // All other nutrients (protein, fiber, vitamins, minerals): being under 100% is bad
        if (avgPct < 100) {
          const recs = findBestRecipes(key, true);
          results.push({ label, pct: avgPct, headline: label, message: `Only ${avgPct}% of ${label.toLowerCase()} goal this past week`, recs });
        }
      }
    }

    // Check fruit & veg servings
    let vegTotal = 0, fruitTotal = 0, servingDays = 0;
    const vegTarget = goals.vegServings || 0;
    const fruitTarget = goals.fruitServings || 0;
    for (let i = 0; i < 7; i++) {
      const dateStr = shiftDate(endDate, -i);
      const dayData = dailyLog[dateStr] || {};
      if (dayData.daySkipped) continue;
      const entries = dayData.entries || [];
      if (entries.length === 0) continue;
      servingDays++;
      for (const entry of entries) {
        vegTotal += entry.nutrition?.vegServings || 0;
        fruitTotal += entry.nutrition?.fruitServings || 0;
      }
    }
    if (servingDays > 0) {
      const avgVeg = Math.round((vegTotal / servingDays) * 10) / 10;
      const avgFruit = Math.round((fruitTotal / servingDays) * 10) / 10;
      if (vegTarget > 0 && avgVeg < vegTarget) {
        const recs = findBestServingRecipes('vegServings');
        results.push({ label: 'Vegetables', pct: Math.round((avgVeg / vegTarget) * 100), headline: 'Vegetables', message: `Averaging ${avgVeg} veg servings/day (goal: ${vegTarget})`, recs });
      }
      if (fruitTarget > 0 && avgFruit < fruitTarget) {
        const recs = findBestServingRecipes('fruitServings');
        results.push({ label: 'Fruit', pct: Math.round((avgFruit / fruitTarget) * 100), headline: 'Fruit', message: `Averaging ${avgFruit} fruit servings/day (goal: ${fruitTarget})`, recs });
      }
    }

    results.sort((a, b) => a.pct - b.pct);
    return results;
  }, [dailyLog, supplementsByDate, goals, recipes, cacheVersion, endDate]);

  // Admin-only: tracking quality stats for past week
  const trackingStats = useMemo(() => {
    if (!user || user.uid !== ADMIN_UID) return null;
    let totalSlots = 0;
    let estimatedCount = 0;
    let untrackedCount = 0;
    for (let i = 0; i < 7; i++) {
      const dateStr = shiftDate(endDate, -i);
      const dayData = dailyLog[dateStr] || {};
      if (dayData.daySkipped) continue;
      const skippedMeals = dayData.skippedMeals || [];
      const activeSlots = ['breakfast', 'lunch', 'dinner'].filter(s => !skippedMeals.includes(s));
      totalSlots += activeSlots.length;
      const entries = dayData.entries || [];
      for (const slot of activeSlots) {
        const slotEntries = entries.filter(e => (e.mealSlot || 'snack') === slot);
        if (slotEntries.length === 0) {
          untrackedCount++;
        } else if (slotEntries.some(e => e.type === 'custom_meal' || e.type === 'custom')) {
          estimatedCount++;
        }
      }
    }
    if (totalSlots === 0) return null;
    return {
      estimatedPct: Math.round((estimatedCount / totalSlots) * 100),
      untrackedPct: Math.round((untrackedCount / totalSlots) * 100),
    };
  }, [dailyLog, user, endDate]);

  if (data.length === 0 && !trackingStats) return null;

  return (
    <div className={styles.kpiAlerts}>
      <h3 className={styles.kpiTitle}>Areas to Improve</h3>
      <p className={styles.kpiSubtitle}>Based on the food log from {dateRangeLabel}. Meals not tracked will not bring down your score — the tool assumes those meals hit 33% of your daily needs.</p>
      {trackingStats && (
        <div className={styles.trackingQuality}>
          <span className={styles.trackingStat}>
            <strong>{trackingStats.estimatedPct}%</strong> estimated meals
          </span>
          <span className={styles.trackingStatDivider}>&middot;</span>
          <span className={styles.trackingStat}>
            <strong>{trackingStats.untrackedPct}%</strong> not tracked
          </span>
        </div>
      )}
      <div className={styles.kpiList}>
        {data.map(a => (
          <div key={a.label} className={styles.kpiItem}>
            <div className={styles.kpiHeadline}>{a.headline}</div>
            <div className={styles.kpiCard}>
              <span className={styles.kpiPct}>{a.pct}%</span>
              <span className={styles.kpiMessage}>{a.message}</span>
            </div>
            {a.recs && a.recs.length > 0 ? (
              <div className={styles.kpiRecList}>
                <div className={styles.kpiRecHeader}>Consider These Meals to Close the Gap</div>
                {a.recs.map(rec => (
                  <div key={rec.id} className={styles.kpiRec}>
                    <div className={styles.kpiRecTop}>
                      <span className={styles.kpiRecNameLink} onClick={() => onViewRecipe && onViewRecipe(rec.id)}>{rec.title}</span>
                    </div>
                    <span className={styles.kpiRecReason}>{rec.reason}</span>
                    <div className={styles.kpiRecActions}>
                      {(() => {
                        try {
                          const plan = JSON.parse(localStorage.getItem(WEEKLY_PLAN_KEY) || '[]');
                          if (plan.includes(rec.id)) return <span className={styles.kpiRecInList}>In Shopping List</span>;
                        } catch {}
                        return confirmAdd === rec.id ? (
                          <div className={styles.kpiRecConfirm}>
                            <span className={styles.kpiRecConfirmText}>Add to shopping list?</span>
                            <button className={styles.kpiRecCheckBtn} onClick={() => { addToWeeklyPlan(rec.id); setConfirmAdd(null); }}>&#x2713;</button>
                            <button className={styles.kpiRecXBtn} onClick={() => setConfirmAdd(null)}>&times;</button>
                          </div>
                        ) : (
                          <button className={styles.kpiRecPlusBtn} onClick={() => setConfirmAdd(rec.id)}>+</button>
                        );
                      })()}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className={styles.kpiRecList}>
                <div className={styles.kpiRec}>
                  <span className={styles.kpiRecEmpty}>No recipes in your collection help here.</span>
                  <button className={styles.kpiRecAddBtn} onClick={onImportRecipe}>+ Add Recipes</button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function DailyTrackerPage({ recipes, getRecipe, onClose, user, weeklyPlan, weeklyServings = {}, onViewRecipe, onImportRecipe, prepareOnly = false, prepareWeekStart, renderDayWorkout, renderDayEvents, dayMarksRef }) {
  // Which week the Prepare table shows. Defaults to the current week, but the
  // Week Plan page passes the user's selected week so the ‹ › arrows move it.
  const prepareAnchorStr = prepareWeekStart || todayStr();
  const [date, setDate] = useState(todayStr);
  const [addModal, setAddModal] = useState(null); // { targetDate, targetSlot, mode } or null
  const [quickPickRecipeId, setQuickPickRecipeId] = useState('');
  const [viewRecipeId, setViewRecipeId] = useState(null);
  const [dailyLog, setDailyLog] = useState(loadDailyLog);
  // True once the Firestore copy of the log has been merged in. Anything that
  // WRITES the whole log on its own (the visit fill below) waits for this, so
  // it can never save a stale local copy over newer meals from another device.
  const [remoteLogReady, setRemoteLogReady] = useState(false);
  const [cacheVersion, setCacheVersion] = useState(0);
  // Track Meals is log-only now; the Prepare view was moved to the Week Plan
  // page (rendered there via prepareOnly). viewMode stays 'log' here.
  const [viewMode] = useState('log'); // 'log' (past 7 ending at selected)

  // Most-recently-used picks for the Custom Meal panel. Two passes so
  // standalone ingredient entries (the user picking single ingredients
  // directly into a slot) outrank ingredients only seen as sub-items of
  // past custom meals.
  const recentCustomIngredients = useMemo(() => {
    const seen = new Set();
    const out = [];
    const cap = 12;
    const dateKeys = Object.keys(dailyLog || {}).sort().reverse();

    const collect = (entryFilter, extract) => {
      for (const d of dateKeys) {
        if (out.length >= cap) return;
        const dayEntries = (dailyLog[d]?.entries || []);
        for (let i = dayEntries.length - 1; i >= 0; i--) {
          if (out.length >= cap) return;
          const e = dayEntries[i];
          if (!entryFilter(e)) continue;
          for (const ing of extract(e)) {
            if (out.length >= cap) break;
            const name = String(ing.name || '').trim();
            if (!name) continue;
            const key = name.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({
              ingredient: name,
              quantity: String(ing.quantity ?? '1'),
              measurement: String(ing.measurement || 'g'),
            });
          }
        }
      }
    };

    // Pass 1: standalone ingredient entries (highest priority).
    collect(
      e => e?.type === 'ingredient' && !!e?.ingredientName,
      e => [{ name: e.ingredientName, quantity: e.quantity, measurement: e.measurement }],
    );

    // Pass 2: ingredients nested inside past custom_meal entries (backfill).
    collect(
      e => e?.type === 'custom_meal' && Array.isArray(e?.ingredientNutrition),
      e => (e.ingredientNutrition || []).map(ing => ({
        name: ing?.ingredient || ing?.name,
        quantity: ing?.quantity,
        measurement: ing?.measurement,
      })),
    );

    return out;
  }, [dailyLog]);

  // On mount: load daily log from Firestore subcollection and merge with local.
  //
  // Merge policy for entries: remote is authoritative — local entries are
  // dropped UNLESS they were just typed (timestamp newer than FRESH_WINDOW_MS).
  // That covers the legitimate race (user adds an entry, then refreshes before
  // the Firestore write returns) without resurrecting entries that another
  // device, the user, or a server-side cleanup just deleted. Non-entry fields
  // (supplements, skippedMeals, cookRecipes, daySkipped) still use remote-wins
  // when remote has the field and local-wins as a fallback when it doesn't.
  useEffect(() => {
    if (!user) return;
    loadDailyLogFromFirestore(user.uid).then(remote => {
      if (!remote || Object.keys(remote).length === 0) { setRemoteLogReady(true); return; }
      setRemoteLogReady(true);
      setDailyLog(prev => {
        const FRESH_WINDOW_MS = 30_000;
        const now = Date.now();
        const isFresh = (entry) => {
          const t = entry?.timestamp ? Date.parse(entry.timestamp) : NaN;
          return Number.isFinite(t) && (now - t) < FRESH_WINDOW_MS;
        };

        const merged = { ...remote };
        for (const date of Object.keys(prev)) {
          const localDay = prev[date] || {};
          const remoteDay = merged[date];
          const localEntries = localDay.entries || [];
          const remoteEntries = (remoteDay && remoteDay.entries) || [];

          // Authoritative entries come from remote; layer on any local entry
          // typed in the last 30s that hasn't synced yet (by id).
          const remoteIds = new Set(remoteEntries.map(e => e.id));
          const pendingLocal = localEntries.filter(e => isFresh(e) && !remoteIds.has(e.id));
          const finalEntries = [...remoteEntries, ...pendingLocal];

          if (!remoteDay) {
            // Server has nothing for this date. Keep local metadata only if
            // there's actually something worth keeping (recent entries or
            // non-entry fields like skippedMeals/supplements/cookRecipes).
            const hasNonEntryMeta = Object.keys(localDay).some(k => k !== 'entries');
            if (finalEntries.length === 0 && !hasNonEntryMeta) {
              delete merged[date];
            } else {
              merged[date] = { ...localDay, entries: finalEntries };
            }
            continue;
          }

          merged[date] = {
            ...localDay,
            ...remoteDay,
            entries: finalEntries,
          };
        }
        // Dates edited here whose save hasn't landed yet (offline, a failed
        // request, a reload mid-save) keep THIS browser's version — the server
        // simply hasn't heard about them. The flush below sends them.
        for (const date of pendingDailyLogDates()) {
          if (prev[date] === undefined) delete merged[date];
          else merged[date] = prev[date];
        }
        try { localStorage.setItem(DAILY_LOG_KEY, JSON.stringify(merged)); } catch {}
        // The Week Plan page and its goal tiles keep their own copy, read from
        // localStorage; without this they kept showing the pre-merge week.
        // Deferred: this runs inside a state updater.
        setTimeout(() => { try { window.dispatchEvent(new Event('firestore-sync')); } catch { /* ignore */ } }, 0);
        return merged;
      });
      flushDailyLog(user.uid);
    }).catch(() => {});
  }, [user]);

  // ── Fill empty meal slots from Eating Out visits ─────────────────────────
  // A card charge Wealth Architect matched to a spot means you ate there that
  // day; if the matching slot (breakfast, or lunch/dinner, from the spot's
  // buckets) is still empty, log the spot into it. Never overwrites, and each
  // visit is used once — see utils/visitMealFill.js. Visits are owner-only, so
  // for anyone else this is an empty map and does nothing.
  const [visitsForFill, setVisitsForFill] = useState(null);
  const [spotsForFill, setSpotsForFill] = useState(null);
  useEffect(() => {
    if (!user?.uid) return undefined;
    return subscribeSpotVisits(user.uid, setVisitsForFill);
  }, [user?.uid]);
  useEffect(() => {
    if (!user?.uid || !visitsForFill || Object.keys(visitsForFill).length === 0) return;
    let cancelled = false;
    loadRestaurants(user.uid)
      .then(list => { if (!cancelled) setSpotsForFill(Array.isArray(list) ? list : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [user?.uid, visitsForFill]);
  useEffect(() => {
    if (!user || !remoteLogReady || !visitsForFill || !spotsForFill) return;
    const res = fillMealGapsFromVisits(dailyLog, visitsForFill, spotsForFill);
    if (!res.changed) return;
    setDailyLog(res.log);
    saveDailyLog(res.log, user, dailyLog);
  }, [user, remoteLogReady, visitsForFill, spotsForFill, dailyLog]);

  // Keep this view's copy in step with the one on disk. A meal-log save
  // re-reads the server and folds the result (meals another device logged,
  // edits made in the other view of this page) into localStorage, then fires
  // `daily-log-synced`. Re-read it so this view never edits — and saves
  // from — a copy older than the one on disk.
  useEffect(() => {
    function handleLogSynced() {
      setDailyLog(prev => {
        const disk = loadDailyLog();
        return JSON.stringify(disk) === JSON.stringify(prev) ? prev : disk;
      });
    }
    window.addEventListener('daily-log-synced', handleLogSynced);
    return () => window.removeEventListener('daily-log-synced', handleLogSynced);
  }, []);

  // Pre-compute nutrition for uncached recipes in the background
  useEffect(() => {
    if (!recipes || recipes.length === 0) return;
    const cache = loadNutritionCache();
    const uncached = recipes.filter(r => {
      if ((r.frequency || 'common') === 'retired') return false;
      if (cache[r.id]) return false;
      return (r.ingredients || []).length > 0;
    });
    if (uncached.length === 0) return;
    let cancelled = false;
    async function computeAll() {
      const currentCache = loadNutritionCache();
      let updated = false;
      for (const recipe of uncached.slice(0, 10)) {
        if (cancelled) return;
        if (currentCache[recipe.id]) continue;
        try {
          const result = await fetchNutritionForRecipe(recipe.ingredients || []);
          currentCache[recipe.id] = result;
          updated = true;
        } catch {}
      }
      if (updated && !cancelled) {
        try { localStorage.setItem(NUTRITION_CACHE_KEY, JSON.stringify(currentCache)); } catch {}
        setCacheVersion(v => v + 1);
      }
    }
    computeAll();
    return () => { cancelled = true; };
  }, [recipes]);
  // Derive ordered nutrient keys from user's goals (preserves NUTRIENTS ordering)
  const goalKeys = useMemo(() => {
    const goals = loadGoals();
    if (!goals) return DEFAULT_ENTRY_KEYS;
    const keys = NUTRIENTS.filter(n => goals[n.key] > 0).map(n => n.key);
    return keys.length > 0 ? keys : DEFAULT_ENTRY_KEYS;
  }, []);

  const entries = dailyLog[date]?.entries || [];
  const daySkipped = !!dailyLog[date]?.daySkipped;
  const skippedMeals = dailyLog[date]?.skippedMeals || [];

  function toggleSkipDay() {
    setDailyLog(prev => {
      const next = { ...prev };
      if (!next[date]) next[date] = { entries: [] };
      next[date] = { ...next[date], daySkipped: !next[date].daySkipped };
      saveDailyLog(next, user, prev);
      return next;
    });
  }

  function toggleSkipMeal(slot, targetDate) {
    const d = targetDate || date;
    setDailyLog(prev => {
      const next = { ...prev };
      if (!next[d]) next[d] = { entries: [] };
      const current = next[d].skippedMeals || [];
      const updated = current.includes(slot)
        ? current.filter(s => s !== slot)
        : [...current, slot];
      next[d] = { ...next[d], skippedMeals: updated };
      saveDailyLog(next, user, prev);
      return next;
    });
  }

  // Mark/unmark a (date, slot) as "eating out — won't be tracked". Greyed in the
  // grid, counts as an eating-out meal on the Week Plan, and the drag-spread
  // skips it. Stored per-day on `eatingOutMeals` (mirrors skippedMeals), which
  // slimLogForFirestore preserves, so it syncs with no schema change.
  function toggleEatingOut(targetDate, slot) {
    const d = targetDate || date;
    setDailyLog(prev => {
      const next = { ...prev };
      if (!next[d]) next[d] = { entries: [] };
      const current = next[d].eatingOutMeals || [];
      const updated = current.includes(slot)
        ? current.filter(s => s !== slot)
        : [...current, slot];
      next[d] = { ...next[d], eatingOutMeals: updated };
      saveDailyLog(next, user, prev);
      return next;
    });
  }

  // Mark/unmark a whole day as travel. Same shape the PrepDay app writes
  // (utils/dayMarks.ts): `daySkipped` is what every reader already treats as
  // "not tracked", and `travelDay` only says why. Written as false, never
  // removed, so un-skipping the day here un-marks it there too.
  function setTravelDay(targetDate, on) {
    setDailyLog(prev => {
      const day = prev[targetDate];
      const isTravel = !!day?.travelDay && !!day?.daySkipped;
      if (isTravel === on) return prev;
      const next = { ...prev, [targetDate]: { ...(day || { entries: [] }), daySkipped: on, travelDay: on } };
      saveDailyLog(next, user, prev);
      return next;
    });
  }

  // The Week Plan's quick-map popup marks days through these, so the edit lands
  // in THIS component's log — the one the Prepare grid saves whole. Writing
  // around it would be undone by the grid's next save.
  useEffect(() => {
    if (!dayMarksRef) return undefined;
    dayMarksRef.current = { toggleEatingOut, setTravelDay };
    return () => { dayMarksRef.current = null; };
  });

  function addEntry(entry, targetDate, targetSlot) {
    const d = targetDate || date;
    // Single ingredients always go to snack slot; otherwise use targetSlot, then entry's mealSlot
    const slot = entry.type === 'custom' ? 'snack' : (targetSlot || entry.mealSlot || 'snack');
    const finalEntry = { ...entry, mealSlot: slot };
    setDailyLog(prev => {
      const next = { ...prev };
      if (!next[d]) next[d] = { entries: [] };
      const dayNext = { ...next[d], entries: [...next[d].entries, finalEntry] };
      // Logging a real eating-out meal supersedes the "eating out — not tracked"
      // placeholder for that slot, so the meal itself shows in the grid.
      if (entry.eatingOut && Array.isArray(dayNext.eatingOutMeals) && dayNext.eatingOutMeals.includes(slot)) {
        dayNext.eatingOutMeals = dayNext.eatingOutMeals.filter(s => s !== slot);
      }
      next[d] = dayNext;
      saveDailyLog(next, user, prev);
      return next;
    });
  }

  // Replace the "cooking on this day" list for the given date. Called by
  // the CookPicker's Done button / click-outside — auto-rebuild runs from
  // the resulting dailyLog change. We intentionally don't expose a per-tick
  // toggle so the rebuild only fires once when the user is done choosing.
  function setCookRecipes(d, recipeIds) {
    setDailyLog(prev => {
      const day = prev[d] || { entries: [] };
      const current = Array.isArray(day.cookRecipes) ? day.cookRecipes : [];
      // No-op if list is functionally the same.
      if (current.length === recipeIds.length && current.every((id, i) => id === recipeIds[i])) {
        return prev;
      }
      const next = { ...prev };
      next[d] = { ...day, cookRecipes: [...recipeIds] };
      saveDailyLog(next, user, prev);
      return next;
    });
  }

  // Drag a This-Week recipe onto a specific day/meal cell → fill that exact slot
  // across `servings` consecutive eligible days forward, within the visible
  // Sun→Sat prepare week. Placed as regular (manual) entries so they're
  // authoritative over the auto-distribution and survive its rebuilds; the
  // rebuild skips any slot that already holds an entry, so the two never clash.
  async function placeCookRecipeInSlot(recipeId, startDate, slot) {
    const recipe = recipes.find(r => r.id === recipeId);
    if (!recipe) return;
    // Number of forward days to fill is driven by the recipe's own serving
    // count (a recipe that makes 4 fills the next 4 eligible days), regardless
    // of the smaller This-Week planned-servings value.
    const recipeServings = parseInt(recipe.servings) || 1;
    const plannedServings = Math.max(1, recipeServings);

    // Per-serving nutrition. Fetch + cache on the fly when this recipe hasn't
    // been looked up yet, so a dropped meal carries macros just like the Add
    // Recipe flow (the cache-only path left entries with empty nutrition).
    let cache = loadNutritionCache();
    if (!getCachedTotals(cache[recipeId])) {
      try {
        const result = await fetchNutritionForRecipe(recipe.ingredients || []);
        const c = loadNutritionCache();
        c[recipeId] = result;
        localStorage.setItem(NUTRITION_CACHE_KEY, JSON.stringify(c));
        setCacheVersion(v => v + 1);
      } catch { /* leave uncached — entries just won't have macros */ }
      cache = loadNutritionCache();
    }
    let perServing = null;
    const totals = getCachedTotals(cache[recipeId]);
    if (totals) {
      perServing = computePerServing(cache[recipeId], recipe.ingredients, recipeServings);
      if (!perServing) {
        perServing = {};
        for (const n of NUTRIENTS) perServing[n.key] = (totals[n.key] || 0) / recipeServings;
      }
    }
    const nutrition = perServing ? scaleNutrition(perServing, 1) : {};

    // The run walks forward from the day you dropped on — NOT to the end of
    // the visible Sun→Sat week. That window is what the table shows, not a
    // wall the leftovers stop at: dropping a 4-serving recipe on Friday means
    // four meals, and two of them belong to next week. Capping the fill at
    // Saturday silently placed one or two and dropped the rest on the floor.
    //
    // The horizon is the servings plus a fortnight of slack, so days that are
    // skipped, eating-out or already spoken for can be jumped over without the
    // run running out of road — and it still can't wander off indefinitely.
    const fillDays = daysFrom(startDate, plannedServings + 14);
    if (fillDays.length === 0) return;

    setDailyLog(prev => {
      const next = {};
      for (const [k, v] of Object.entries(prev)) next[k] = { ...v, entries: [...(v.entries || [])] };

      let placed = 0;
      for (let i = 0; i < fillDays.length && placed < plannedServings; i++) {
        const d = fillDays[i];
        if (!next[d]) next[d] = { entries: [] };
        const dayData = next[d];
        if (dayData.daySkipped) continue;
        if ((dayData.skippedMeals || []).includes(slot)) continue;
        // Eating-out (not-tracked) slots are jumped over by the spread.
        if ((dayData.eatingOutMeals || []).includes(slot)) continue;
        // The day you dropped on always takes the meal, even if that box
        // already has one — the drop IS the instruction "cook this here", and
        // skipping it moved the 🍳 to whichever later day happened to be free.
        // Only the forward leftover fill skips an occupied slot, so leftovers
        // still spread into free days rather than stacking up.
        const isDropDay = i === 0;
        if (!isDropDay && (dayData.entries || []).some(e => (e.mealSlot || 'snack') === slot)) continue;

        dayData.entries = [...(dayData.entries || []), {
          id: uuid(),
          type: 'recipe',
          recipeId,
          recipeName: recipe.title,
          servings: 1,
          customWeight: null,
          mealSlot: slot,
          timestamp: new Date().toISOString(),
          nutrition,
          // Only the first day of the run is the day it's actually cooked; the
          // rest of the forward fill is leftovers.
          cooked: placed === 0,
        }];
        placed++;
      }
      if (placed === 0) return prev;
      saveDailyLog(next, user, prev);
      return next;
    });
  }

  // Auto-rebuild auto-suggested entries whenever the user changes which
  // recipes they're cooking on each day. Logic: wipe this schedule's
  // `autoSuggested:true` entries across the run, then for each cook-day
  // (chronological), drop each recipe's servings into empty slots starting on
  // that day and carrying into the following week if need be — breakfast
  // recipes fill breakfasts, lunch-dinner recipes fill lunches first, then
  // dinners. On the cook day itself a lunch-dinner recipe takes whichever of
  // the two is free. Manually-added entries and skipped slots are never touched.
  // Idempotent: stable IDs let us no-op when nothing meaningfully changed.
  const lastRebuildKeyRef = useRef('');
  useEffect(() => {
    if (!prepareOnly && viewMode !== 'prepare') return;
    // Cook days come from the SAME Sun→Sat week the table shows (follows the
    // ‹ › nav), not a rolling today+6 window.
    const days = prepareWeekDays(prepareAnchorStr);
    // ...but the meals they produce don't stop at Saturday. A four-serving
    // recipe cooked on Friday is four meals, and two of them are next week's.
    // So everything the rebuild OWNS — the wipe, the fill, the vacate records
    // it honours and the days it commits — reaches past the week's edge.
    // Anything less and the spread either stops short (the servings vanish) or
    // writes entries into days it can never see to clean up again.
    const fillDays = [...days, ...daysFrom(days[days.length - 1], 22).slice(1)];

    // Both are read off the cook days only: a vacate is recorded on the day the
    // meal was COOKED (naming the date it was cleared from), so clearing a
    // leftover that landed on next Tuesday is already covered here.
    const cookSchedule = {};
    const autoSkips = {}; // [cookDay] -> [{ recipeId, date, slot }, ...]
    for (const d of days) {
      const ids = dailyLog[d]?.cookRecipes || [];
      if (ids.length > 0) cookSchedule[d] = ids;
      const skips = dailyLog[d]?.autoSkip || [];
      if (skips.length > 0) autoSkips[d] = skips;
    }

    const key = JSON.stringify({
      cookSchedule,
      autoSkips,
      ws: weeklyServings,
      // Track manual entries so a freshly added manual entry triggers a
      // re-distribution (its slot is no longer eligible for auto-fill). Over
      // the whole run, not just the week: a meal added by hand to next Monday
      // takes a day the spread was going to use.
      manual: fillDays.map(d => ({
        d,
        skipped: dailyLog[d]?.daySkipped ? 'y' : '',
        slots: dailyLog[d]?.skippedMeals || [],
        entries: (dailyLog[d]?.entries || []).filter(e => !e.autoSuggested).map(e => ({ id: e.id, slot: e.mealSlot, r: e.recipeId, n: e.ingredientName })),
      })),
      recipeKeys: recipes.map(r => `${r.id}:${r.servings}:${r.category}`).join('|'),
    });
    if (key === lastRebuildKeyRef.current) return;
    lastRebuildKeyRef.current = key;

    const next = {};
    for (const [k, v] of Object.entries(dailyLog)) {
      next[k] = { ...v, entries: [...(v.entries || [])] };
    }

    // 1. Drop existing auto-suggested entries across the run — but only for
    // cookDates that are part of THIS rebuild's schedule. Auto entries whose
    // cookDate has fallen off the visible window are orphans from an earlier
    // cook day; leaving them untouched lets the rebuild keep its hands off
    // them rather than wipe-and-not-replace. That test is what makes it safe
    // to sweep past the week's edge: next week's own auto entries name a cook
    // day this rebuild has never heard of.
    for (const d of fillDays) {
      if (next[d]?.entries) {
        next[d].entries = next[d].entries.filter(e =>
          !(e.autoSuggested && e.cookDate && cookSchedule[e.cookDate])
        );
      }
    }

    // 2. Re-distribute fresh.
    const cache = loadNutritionCache();
    const cookDays = Object.keys(cookSchedule).sort();
    for (const cookDay of cookDays) {
      const recipeIds = cookSchedule[cookDay] || [];
      const startIdx = fillDays.indexOf(cookDay);
      if (startIdx < 0) continue;

      let ordinalCounter = 0;
      for (const recipeId of recipeIds) {
        // Skip stale picks — recipe no longer in this week's menu.
        if (!Array.isArray(weeklyPlan) || !weeklyPlan.includes(recipeId)) continue;
        const recipe = recipes.find(r => r.id === recipeId);
        if (!recipe) continue;
        const plannedServings = Math.max(
          1,
          Number.isFinite(weeklyServings[recipeId])
            ? weeklyServings[recipeId]
            : (parseInt(recipe.servings) || 1)
        );
        // Each removed (consume) skip permanently takes a serving off the
        // budget. Without this, the placement loop would just re-home the
        // removed serving to the next empty day.
        const consumedSkips = (autoSkips[cookDay] || [])
          .filter(s => s.recipeId === recipeId && s.consume).length;
        const servingsToPlace = Math.max(0, plannedServings - consumedSkips);
        const category = recipe.category || 'lunch-dinner';
        const recipeServings = parseInt(recipe.servings) || 1;

        let perServing = null;
        const totals = getCachedTotals(cache[recipeId]);
        if (totals) {
          perServing = computePerServing(cache[recipeId], recipe.ingredients, recipeServings);
          if (!perServing) {
            perServing = {};
            for (const n of NUTRIENTS) perServing[n.key] = (totals[n.key] || 0) / recipeServings;
          }
        }
        const nutrition = perServing ? scaleNutrition(perServing, 1) : {};

        // Breakfast recipes only fill breakfasts. Lunch-dinner recipes take
        // the cook day's free lunch, or its dinner when lunch is taken — you
        // eat it the day you make it. The leftovers then go to lunches, and to
        // dinners only if no lunch could take any. PrepDay's cookFill.ts has
        // the same rule and must stay in step, entry ids included.
        const cookDaySkips = autoSkips[cookDay] || [];
        let placedTotal = 0;
        const placeIntoSlot = (slot, from = startIdx, to = fillDays.length) => {
          let placedHere = 0;
          for (let i = from; i < to && placedTotal < servingsToPlace; i++) {
            const d = fillDays[i];
            if (!next[d]) next[d] = { entries: [] };
            const dayData = next[d];
            if (dayData.daySkipped) continue;
            const skipped = dayData.skippedMeals || [];
            if (skipped.includes(slot)) continue;
            // Eating-out (not-tracked) slots are jumped over by the auto-spread.
            if ((dayData.eatingOutMeals || []).includes(slot)) continue;
            if ((dayData.entries || []).some(e => (e.mealSlot || 'snack') === slot)) continue;
            // Honor user vacates: the user removed or moved an auto entry out
            // of this exact (recipe, date, slot) — don't refill it.
            if (cookDaySkips.some(s => s.recipeId === recipeId && s.date === d && s.slot === slot)) continue;

            const stableId = `auto-${cookDay}-${recipeId}-${slot}-${ordinalCounter++}`;
            dayData.entries = [...(dayData.entries || []), {
              id: stableId,
              type: 'recipe',
              recipeId,
              recipeName: recipe.title,
              servings: 1,
              customWeight: null,
              mealSlot: slot,
              timestamp: new Date().toISOString(),
              nutrition,
              autoSuggested: true,
              cookDate: cookDay,
            }];
            placedHere++;
            placedTotal++;
          }
          return placedHere;
        };

        if (category === 'breakfast') {
          placeIntoSlot('breakfast');
        } else {
          let intoLunch = placeIntoSlot('lunch', startIdx, startIdx + 1);
          // A lunch the user cleared this recipe out of isn't "taken": don't
          // answer the removal by putting the serving back at dinner.
          const lunchCleared = cookDaySkips.some(s => s.recipeId === recipeId && s.date === cookDay && s.slot === 'lunch');
          if (intoLunch === 0 && !lunchCleared) placeIntoSlot('dinner', startIdx, startIdx + 1);
          intoLunch += placeIntoSlot('lunch', startIdx + 1);
          if (intoLunch === 0) placeIntoSlot('dinner', startIdx + 1);
        }
      }
    }

    // 3. Only commit the days whose auto-suggested set actually changed. The
    // run is four weeks wide now, and writing every day of it back on every
    // rebuild would widen the race below for no reason — a day the rebuild
    // didn't touch has nothing to say.
    const dirtyDays = fillDays.filter(d => {
      const a = (dailyLog[d]?.entries || []).filter(e => e.autoSuggested);
      const b = (next[d]?.entries || []).filter(e => e.autoSuggested);
      return a.length !== b.length || a.some((e, i) => e.id !== b[i].id);
    });
    if (dirtyDays.length === 0) return;
    // Commit FUNCTIONALLY, and touch only auto-suggested entries on the days
    // that changed. `next` was cloned from the `dailyLog` this effect closed over, so
    // writing it wholesale reverts anything that changed in between — and
    // because it persists in the same breath, that revert reaches storage too.
    // That's a whole-day wipe when a manual entry landed in the gap (two
    // DailyTrackerPage instances share this log: the daily page and the one the
    // Week Plan embeds, plus incoming Firestore syncs).
    //
    // Manual entries are never this rebuild's to remove — it only ever owns the
    // `autoSuggested` set — so re-apply that set on top of the LATEST state
    // rather than overwriting it, and leave every other date alone.
    setDailyLog(prev => {
      const merged = { ...prev };
      for (const d of dirtyDays) {
        const rebuiltAuto = (next[d]?.entries || []).filter(e => e.autoSuggested);
        const base = prev[d];
        const keptManual = (base?.entries || []).filter(e => !e.autoSuggested);
        if (!base && rebuiltAuto.length === 0) continue;
        const entries = [...keptManual, ...rebuiltAuto];
        merged[d] = base ? { ...base, entries } : { entries };
      }
      saveDailyLog(merged, user, prev);
      return merged;
    });
  }, [prepareOnly, viewMode, dailyLog, weeklyPlan, weeklyServings, recipes, user, prepareAnchorStr]);

  const [editModal, setEditModal] = useState(null); // { entryId, dateStr } or null

  function updateEntry(entryId, dateStr, updatedEntry) {
    setDailyLog(prev => {
      const next = { ...prev };
      if (!next[dateStr]) return prev;
      next[dateStr] = {
        ...next[dateStr],
        entries: next[dateStr].entries.map(e => e.id === entryId ? { ...e, ...updatedEntry } : e),
      };
      saveDailyLog(next, user, prev);
      return next;
    });
  }

  function deleteEntry(entryId) {
    setDailyLog(prev => {
      const next = { ...prev };
      if (!next[date]) return prev;
      next[date] = { ...next[date], entries: next[date].entries.filter(e => e.id !== entryId) };
      if (next[date].entries.length === 0) delete next[date];
      saveDailyLog(next, user, prev);
      return next;
    });
  }

  // Record a skip marker so the auto-rebuild leaves the given (date, slot)
  // alone the next time it places servings for `recipeId` from `cookDate`.
  // Stored on dailyLog[cookDate].autoSkip = [{ recipeId, date, slot, consume? }, ...].
  // `consume: true` means the user removed the serving entirely (decrement the
  // recipe's placement budget); omitted means the serving was moved elsewhere
  // (block this slot only — recipe still owes the same number of placements).
  function appendAutoSkip(day, recipeId, date, slot, consume = false) {
    const list = Array.isArray(day.autoSkip) ? day.autoSkip : [];
    const existing = list.find(s => s.recipeId === recipeId && s.date === date && s.slot === slot);
    if (existing) {
      // Promote a move-skip to a consume-skip if the user later removes it.
      if (consume && !existing.consume) {
        return list.map(s => s === existing ? { ...s, consume: true } : s);
      }
      return list;
    }
    return [...list, consume ? { recipeId, date, slot, consume: true } : { recipeId, date, slot }];
  }

  function moveEntry(sourceDate, entryId, targetDate, targetSlot) {
    setDailyLog(prev => {
      const next = { ...prev };
      const sourceDay = next[sourceDate];
      if (!sourceDay) return prev;
      const entry = (sourceDay.entries || []).find(e => e.id === entryId);
      if (!entry) return prev;

      // If we're moving an auto-suggested entry, mark its original slot so
      // the rebuild doesn't refill it, and demote the entry to a regular
      // one so the rebuild leaves it where the user dropped it.
      const isAuto = entry.autoSuggested && entry.cookDate;
      if (isAuto) {
        const cookDay = entry.cookDate;
        const cookDayData = next[cookDay] || { entries: [] };
        next[cookDay] = {
          ...cookDayData,
          autoSkip: appendAutoSkip(cookDayData, entry.recipeId, sourceDate, entry.mealSlot),
        };
      }
      const movedEntry = isAuto
        ? (() => { const { autoSuggested, cookDate, ...rest } = entry; return { ...rest, mealSlot: targetSlot }; })()
        : { ...entry, mealSlot: targetSlot };

      if (sourceDate === targetDate) {
        next[sourceDate] = {
          ...next[sourceDate],
          entries: next[sourceDate].entries.map(e => e.id === entryId ? movedEntry : e),
        };
      } else {
        next[sourceDate] = {
          ...next[sourceDate],
          entries: next[sourceDate].entries.filter(e => e.id !== entryId),
        };
        if (next[sourceDate].entries.length === 0 && !next[sourceDate].daySkipped && !(Array.isArray(next[sourceDate].cookRecipes) && next[sourceDate].cookRecipes.length) && !(Array.isArray(next[sourceDate].autoSkip) && next[sourceDate].autoSkip.length)) {
          delete next[sourceDate];
        }
        if (!next[targetDate]) next[targetDate] = { entries: [] };
        next[targetDate] = { ...next[targetDate], entries: [...next[targetDate].entries, movedEntry] };
      }
      saveDailyLog(next, user, prev);
      return next;
    });
  }

  function removeLastEntry(targetDate, targetSlot, entryId, entryIndex) {
    setDailyLog(prev => {
      const next = JSON.parse(JSON.stringify(prev));
      if (!next[targetDate]) return prev;
      const entries = next[targetDate].entries || [];

      // Find the entry first so we can record a skip if it was auto-suggested.
      let entry = null;
      if (typeof entryIndex === 'number' && entryIndex >= 0 && entryIndex < entries.length) {
        entry = entries[entryIndex];
      } else if (entryId) {
        entry = entries.find(e => e.id === entryId) || null;
      }

      if (typeof entryIndex === 'number' && entryIndex >= 0 && entryIndex < entries.length) {
        next[targetDate].entries = entries.filter((_, i) => i !== entryIndex);
      } else if (entryId) {
        const filtered = entries.filter(e => e.id !== entryId);
        if (filtered.length === entries.length) return prev; // ID not found
        next[targetDate].entries = filtered;
      } else {
        return prev;
      }

      // Record a consume-skip so the rebuild both leaves this slot alone AND
      // decrements the recipe's placement budget — otherwise the removed
      // serving would just get pushed to the next empty day.
      if (entry?.autoSuggested && entry?.cookDate) {
        const cookDay = entry.cookDate;
        if (!next[cookDay]) next[cookDay] = { entries: [] };
        next[cookDay] = {
          ...next[cookDay],
          autoSkip: appendAutoSkip(next[cookDay], entry.recipeId, targetDate, entry.mealSlot || targetSlot, true),
        };
      }

      if (next[targetDate].entries.length === 0
        && !next[targetDate].daySkipped
        && !(Array.isArray(next[targetDate].cookRecipes) && next[targetDate].cookRecipes.length)
        && !(Array.isArray(next[targetDate].autoSkip) && next[targetDate].autoSkip.length)) {
        delete next[targetDate];
      }
      saveDailyLog(next, user, prev);
      return next;
    });
  }

  function handleAddToSlot(targetDate, targetSlot) {
    setQuickPickRecipeId('');
    setAddModal({ targetDate, targetSlot });
  }

  // Clicking a "🍔 Eating out" placeholder in the Week Plan grid jumps straight
  // into the Eating Out picker for that slot, so you can choose the spot you
  // actually ate at. Logging one clears the placeholder (see addEntry).
  function handlePickEatOut(targetDate, targetSlot) {
    setQuickPickRecipeId('');
    setAddModal({ targetDate, targetSlot, mode: 'eating-out' });
  }

  // The restaurant ids you most recently logged an eating-out meal at, most
  // recent first — the Eating Out picker pins the top 5 so your usual spots are
  // one tap away.
  const recentEatOutSpotIds = useMemo(() => {
    const rows = [];
    for (const [d, day] of Object.entries(dailyLog || {})) {
      for (const e of (day?.entries || [])) {
        if (e?.eatingOut && e.restaurantId) rows.push({ id: e.restaurantId, ts: e.timestamp || d });
      }
    }
    rows.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
    const seen = new Set();
    const out = [];
    for (const r of rows) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(r.id);
      if (out.length >= 5) break;
    }
    return out;
  }, [dailyLog]);

  // Append an AI-estimated meal to a saved Eating Out spot so it becomes a
  // one-tap option there next time. Read-modify-write on the shared
  // `restaurants` user-doc field (mirrors the Eating Out page meal shape).
  async function saveEatingOutMeal(spotId, meal) {
    if (!user?.uid || !spotId || !meal) return;
    try {
      const list = await loadRestaurants(user.uid);
      const arr = Array.isArray(list) ? list : [];
      const idx = arr.findIndex(r => r?.id === spotId);
      if (idx === -1) return; // spot deleted since it was picked
      const r = arr[idx];
      const meals = Array.isArray(r.meals) ? r.meals : [];
      const next = [...arr];
      next[idx] = { ...r, meals: [...meals, meal] };
      await saveRestaurants(user.uid, next);
    } catch { /* non-fatal: the meal was still logged, just not remembered */ }
  }

  // Today's main-meal coverage (mirrors the send-meal-prompt reminder logic):
  // breakfast/lunch/dinner entries + any skipped slots count toward the 3.
  const missTodayData = dailyLog[todayStr()] || {};
  const missMainLogged = (missTodayData.entries || []).filter(e => ['breakfast', 'lunch', 'dinner'].includes(e.mealSlot)).length;
  const missSkipped = (missTodayData.skippedMeals || []).length;
  const missingMealCount = 3 - missMainLogged - missSkipped;
  const showMissingMeals = !missTodayData.daySkipped && missingMealCount > 0 && mealsLoggedBefore(dailyLog, todayStr());

  return (
    <div className={prepareOnly ? styles.prepareEmbed : styles.container}>
      {!prepareOnly && (
        <div className={styles.topBar}>
          <button className={styles.backBtn} onClick={onClose}>&larr; Back</button>
        </div>
      )}
      {!prepareOnly && showMissingMeals && (
        <div
          role="alert"
          style={{
            display: 'flex', alignItems: 'center', gap: '0.5rem',
            background: '#dc2626', color: '#fff',
            borderRadius: 8, padding: '0.6rem 0.85rem', margin: '0 0 0.75rem',
            fontSize: '0.88rem', fontWeight: 600,
          }}
        >
          <span aria-hidden="true">⚠️</span>
          <span>
            {missMainLogged + missSkipped === 0
              ? "You haven't logged any meals today."
              : `You're missing ${missingMealCount} meal${missingMealCount > 1 ? 's' : ''} from today's log.`}
          </span>
        </div>
      )}
      <div className={styles.weeklyWithCal}>
        <div className={styles.weeklyWithCalLeft}>
          <WeeklyView dailyLog={dailyLog} date={date} recipes={recipes} onDayClick={(d) => setDate(d)} onMoveEntry={moveEntry} onAddToSlot={handleAddToSlot} onViewRecipe={(id) => setViewRecipeId(id)} onRemoveLastEntry={removeLastEntry} onEditEntry={(entryId, dateStr) => setEditModal({ entryId, dateStr })} onSelectDate={(d) => setDate(d)} mode={prepareOnly ? 'prepare' : viewMode} weeklyPlan={weeklyPlan} onSetCookRecipes={setCookRecipes} onDropCookRecipeInSlot={placeCookRecipeInSlot} onToggleEatingOut={toggleEatingOut} onPickEatOut={handlePickEatOut} prepareAnchor={prepareAnchorStr} renderDayWorkout={prepareOnly ? renderDayWorkout : undefined} renderDayEvents={prepareOnly ? renderDayEvents : undefined} />
        </div>
        {!prepareOnly && (
        <div className={styles.weeklyWithCalRight}>
          <MiniCalendar date={date} setDate={setDate} dailyLog={dailyLog} />
          <button className={styles.todayBtn} onClick={() => setDate(todayStr())} disabled={date === todayStr()}>Today</button>
          {/* Daily Supplements panel moved to the Week Plan page. */}
        </div>
        )}
      </div>
      {/* The insights that used to live here (meals-tracked / history / servings
          charts + KPI alerts) now render below the Week Plan page contents. */}
      {editModal && (() => {
        const dayData = dailyLog[editModal.dateStr];
        const entry = dayData?.entries?.find(e => e.id === editModal.entryId);
        if (!entry) return null;
        return (
          <EditEstimateModal
            entry={entry}
            user={user}
            getRecipe={getRecipe}
            onSave={(updates) => {
              updateEntry(editModal.entryId, editModal.dateStr, updates);
              setEditModal(null);
            }}
            eventSuggestions={suggestedEventNames(dailyLog, editModal.dateStr)}
            onTag={(name) => {
              setDailyLog(prev => {
                const next = setEventTag(prev, editModal.dateStr, [editModal.entryId], name);
                if (next !== prev) saveDailyLog(next, user, prev);
                return next;
              });
            }}
            onClose={() => setEditModal(null)}
          />
        );
      })()}
      {addModal && (
        <div className={styles.modalOverlay} onClick={() => setAddModal(null)}>
          <div className={`${styles.modalContent}${addModal.mode === 'ai-estimate' ? ` ${styles.modalContentWide}` : ''}`} onClick={e => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h3 className={styles.modalTitle}>
                Track {MEAL_LABELS[addModal.targetSlot]} — {formatDate(addModal.targetDate)}
              </h3>
              <div className={styles.modalHeaderRight}>
                {!addModal.mode && addModal.targetSlot !== 'snack' && (() => {
                  const isSkipped = (dailyLog[addModal.targetDate]?.skippedMeals || []).includes(addModal.targetSlot);
                  return (
                    <button className={styles.skipMealHeaderBtn} onClick={() => { toggleSkipMeal(addModal.targetSlot, addModal.targetDate); setAddModal(null); }}>
                      {isSkipped ? 'Resume Tracking' : `I Didn't Eat ${MEAL_LABELS[addModal.targetSlot]}`}
                    </button>
                  );
                })()}
                <button className={styles.modalClose} onClick={() => setAddModal(null)}>&times;</button>
              </div>
            </div>
            {!addModal.mode && addModal.targetSlot === 'snack' ? (
              <>
                <SnackTrackerInline
                  onAdd={(entry) => { addEntry(entry, addModal.targetDate, addModal.targetSlot); }}
                  onClose={() => setAddModal(null)}
                  recentSnacks={(() => {
                    // 5 most recent unique custom snack/dessert/drink entries
                    // logged across all days, newest first.
                    const seen = new Set();
                    const out = [];
                    const dates = Object.keys(dailyLog).sort().reverse();
                    for (const d of dates) {
                      if (out.length >= 5) break;
                      const entries = dailyLog[d]?.entries || [];
                      for (let i = entries.length - 1; i >= 0; i--) {
                        if (out.length >= 5) break;
                        const e = entries[i];
                        if ((e.mealSlot || 'snack') !== 'snack') continue;
                        if (e.type !== 'custom' || !e.ingredientName) continue;
                        const key = e.ingredientName.toLowerCase().trim();
                        if (seen.has(key)) continue;
                        seen.add(key);
                        out.push({
                          ingredientName: e.ingredientName,
                          quantity: e.quantity,
                          measurement: e.measurement,
                          nutrition: e.nutrition,
                        });
                      }
                    }
                    return out;
                  })()}
                />
                <div className={styles.trackMenuDivider}><span>or</span></div>
                <button className={styles.trackMenuBtn} onClick={() => setAddModal(prev => ({ ...prev, mode: 'ai-estimate' }))}>
                  <div className={styles.trackMenuBtnInfo}>
                    <span className={styles.trackMenuBtnLabel}>AI Estimate</span>
                    <span className={styles.trackMenuBtnDesc}>Describe a snack or drink and get a nutrition estimate</span>
                  </div>
                  <span className={styles.trackMenuBtnArrow}>&rsaquo;</span>
                </button>
                <button className={styles.trackMenuBtn} onClick={() => setAddModal(prev => ({ ...prev, mode: 'eating-out' }))}>
                  <div className={styles.trackMenuBtnInfo}>
                    <span className={styles.trackMenuBtnLabel}>Eating Out</span>
                    <span className={styles.trackMenuBtnDesc}>Pick a saved spot and one of its meals</span>
                  </div>
                  <span className={styles.trackMenuBtnArrow}>&rsaquo;</span>
                </button>
              </>
            ) : !addModal.mode ? (
              <div className={styles.trackMenuOptions}>
                {(() => {
                  // Find recently tracked recipes for this slot type
                  const slot = addModal.targetSlot;
                  const seen = new Set();
                  const recent = [];
                  const dates = Object.keys(dailyLog).sort().reverse();
                  for (const d of dates) {
                    if (recent.length >= 5) break;
                    const entries = dailyLog[d]?.entries || [];
                    for (const entry of entries) {
                      if (recent.length >= 5) break;
                      if (entry.type !== 'recipe' || !entry.recipeId) continue;
                      if (seen.has(entry.recipeId)) continue;
                      // Skip entries whose recipe no longer exists — clicking them would
                      // silently fail since getRecipe() returns null.
                      if (!recipes.some(r => r.id === entry.recipeId)) continue;
                      const entrySlot = entry.mealSlot || 'snack';
                      if (slot === 'snack' && entrySlot !== 'snack') continue;
                      if (slot === 'breakfast' && entrySlot !== 'breakfast') continue;
                      if ((slot === 'lunch' || slot === 'dinner') && entrySlot !== 'lunch' && entrySlot !== 'dinner') continue;
                      seen.add(entry.recipeId);
                      recent.push(entry);
                    }
                  }

                  // Get this week's menu filtered by slot category
                  const slotCategory = slot === 'breakfast' ? 'breakfast' : 'lunch-dinner';
                  const weeklyFiltered = (weeklyPlan || [])
                    .map(id => recipes.find(r => r.id === id))
                    .filter(r => r && (r.category || 'lunch-dinner') === slotCategory);

                  return (
                    <div className={styles.quickPickRow}>
                      {recent.length > 0 && (
                        <div className={styles.quickPickBucket}>
                          <span className={styles.quickPickLabel}>Recently Tracked</span>
                          <div className={styles.quickPickList}>
                            {recent.map(entry => (
                              <button
                                key={entry.recipeId}
                                className={quickPickRecipeId === entry.recipeId ? styles.recentMealBtnActive : styles.recentMealBtn}
                                onClick={() => setQuickPickRecipeId(entry.recipeId)}
                              >
                                {entry.recipeName}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {weeklyFiltered.length > 0 && (
                        <div className={styles.quickPickBucket}>
                          <span className={styles.quickPickLabel}>This Week's Menu</span>
                          <div className={styles.quickPickList}>
                            {weeklyFiltered.map(r => (
                              <button
                                key={r.id}
                                className={quickPickRecipeId === r.id ? styles.recentMealBtnActive : styles.recentMealBtn}
                                onClick={() => setQuickPickRecipeId(r.id)}
                              >
                                {r.title}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
                <AddRecipeQuick
                  recipes={recipes}
                  getRecipe={getRecipe}
                  onAdd={(entry) => { addEntry(entry, addModal.targetDate, addModal.targetSlot); setAddModal(null); }}
                  weeklyPlan={weeklyPlan}
                  inline
                  targetSlot={addModal.targetSlot}
                  externalRecipeId={quickPickRecipeId}
                />
                <div className={styles.trackMenuDivider}><span>or</span></div>
                <button className={styles.trackMenuBtn} onClick={() => { setAddModal(null); if (onImportRecipe) onImportRecipe(); }}>
                  <div className={styles.trackMenuBtnInfo}>
                    <span className={styles.trackMenuBtnLabel}>Import New Recipe</span>
                    <span className={styles.trackMenuBtnDesc}>Import from URL, TikTok, or other sources</span>
                  </div>
                  <span className={styles.trackMenuBtnArrow}>&rsaquo;</span>
                </button>
                <button className={styles.trackMenuBtn} onClick={() => setAddModal(prev => ({ ...prev, mode: 'ai-estimate' }))}>
                  <div className={styles.trackMenuBtnInfo}>
                    <span className={styles.trackMenuBtnLabel}>AI Estimate</span>
                    <span className={styles.trackMenuBtnDesc}>Describe a meal you ate out and get a nutrition estimate</span>
                  </div>
                  <span className={styles.trackMenuBtnArrow}>&rsaquo;</span>
                </button>
                <button className={styles.trackMenuBtn} onClick={() => setAddModal(prev => ({ ...prev, mode: 'custom' }))}>
                  <div className={styles.trackMenuBtnInfo}>
                    <span className={styles.trackMenuBtnLabel}>Add Custom Meal</span>
                    <span className={styles.trackMenuBtnDesc}>Build a meal from individual ingredients</span>
                  </div>
                  <span className={styles.trackMenuBtnArrow}>&rsaquo;</span>
                </button>
                <button className={styles.trackMenuBtn} onClick={() => setAddModal(prev => ({ ...prev, mode: 'eating-out' }))}>
                  <div className={styles.trackMenuBtnInfo}>
                    <span className={styles.trackMenuBtnLabel}>Eating Out</span>
                    <span className={styles.trackMenuBtnDesc}>Pick a saved spot and one of its meals</span>
                  </div>
                  <span className={styles.trackMenuBtnArrow}>&rsaquo;</span>
                </button>
              </div>
            ) : addModal.mode === 'adjust' ? (
              <AddRecipeAdjust
                recipes={recipes}
                getRecipe={getRecipe}
                onAdd={(entry) => { addEntry(entry, addModal.targetDate, addModal.targetSlot); setAddModal(null); }}
                onBack={() => setAddModal(prev => ({ ...prev, mode: null }))}
                weeklyPlan={weeklyPlan}
              />
            ) : addModal.mode === 'custom' ? (
              <CustomMealInline
                onAdd={(entry) => { addEntry(entry, addModal.targetDate, addModal.targetSlot); setAddModal(null); }}
                onBack={() => setAddModal(prev => ({ ...prev, mode: null }))}
                recentIngredients={recentCustomIngredients}
              />
            ) : addModal.mode === 'ingredient' ? (
              <TrackIngredientInline
                onAdd={(entry) => { addEntry(entry, addModal.targetDate, addModal.targetSlot); setAddModal(null); }}
                onBack={() => setAddModal(prev => ({ ...prev, mode: null }))}
              />
            ) : addModal.mode === 'ai-estimate' ? (
              <AiEstimateInline
                onAdd={(entry) => { addEntry(entry, addModal.targetDate, addModal.targetSlot); setAddModal(null); }}
                onBack={() => setAddModal(prev => ({ ...prev, mode: null, estimatePrefill: undefined, eatingOutSpot: undefined }))}
                initialDescription={addModal.estimatePrefill || ''}
                eatingOutSpot={addModal.eatingOutSpot || null}
                onSaveSpotMeal={saveEatingOutMeal}
              />
            ) : addModal.mode === 'eating-out' ? (
              <EatingOutInline
                user={user}
                onAdd={(entry) => { addEntry(entry, addModal.targetDate, addModal.targetSlot); setAddModal(null); }}
                onBack={() => setAddModal(prev => ({ ...prev, mode: null }))}
                onEstimate={(spot) => setAddModal(prev => ({ ...prev, mode: 'ai-estimate', estimatePrefill: spot?.name ? `${spot.name}: ` : '', eatingOutSpot: spot ? { id: spot.id, name: spot.name } : null }))}
                recentSpotIds={recentEatOutSpotIds}
              />
            ) : null}
          </div>
        </div>
      )}
      {viewRecipeId && (() => {
        const recipe = getRecipe(viewRecipeId);
        if (!recipe) return null;
        return (
          <div className={styles.modalOverlay} onClick={() => setViewRecipeId(null)}>
            <div className={styles.recipeModalContent} onClick={e => e.stopPropagation()}>
              <button className={styles.modalClose} onClick={() => setViewRecipeId(null)}>&times;</button>
              <RecipeDetail
                recipe={recipe}
                collapseIngredients
                onBack={() => setViewRecipeId(null)}
                onSave={() => {}}
                onDelete={() => {}}
                user={user}
              />
            </div>
          </div>
        );
      })()}
    </div>
  );
}
