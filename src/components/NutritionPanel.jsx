import React, { useState, useEffect, useMemo, useRef } from 'react';
import { fetchNutritionForRecipe, suggestUsdaMatch, NUTRIENTS } from '../utils/nutrition';
import { recipeNutritionVectors } from '../utils/recipeServingNutrition';
import { ingredientsDbSignature } from '../utils/ingredientsStore';
import { matchStrength } from '../utils/sheetMatch';
import { unmatchedIngredients, breakdownNameSuggestions } from '../utils/breakdownRows';
import styles from './NutritionPanel.module.css';

const GOALS_KEY = 'sunday-nutrition-goals';

const MACROS = ['calories', 'protein', 'carbs', 'fat', 'saturatedFat'];
const SUGARS_FIBER = ['sugar', 'addedSugar', 'fiber'];
const MINERALS = ['sodium', 'potassium', 'calcium', 'iron', 'magnesium', 'zinc'];
const VITAMINS_AMINOS = ['vitaminB12', 'vitaminC', 'leucine'];
const OTHER = ['vegServings', 'fruitServings'];

function NutrientRow({ nutrient, total, perServing, showPerServing }) {
  return (
    <div className={styles.nutrientRow}>
      <span className={styles.nutrientLabel}>{nutrient.label}</span>
      <span className={styles.nutrientValue}>
        {showPerServing ? perServing : total}{nutrient.unit}
      </span>
    </div>
  );
}

export function PlateChart({ protein, carbs, fat }) {
  const total = protein + carbs + fat;
  if (total === 0) return null;

  const pPct = protein / total;
  const cPct = carbs / total;
  const fPct = fat / total;

  // Warm earth-tone palette matching the site
  const cx = 120, cy = 120, r = 85;
  const slices = [
    { pct: pPct, color: '#3B6B9C', colorDark: '#2A4F78', label: 'Protein', grams: protein },
    { pct: cPct, color: '#D4A574', colorDark: '#BF8F5E', label: 'Carbs', grams: carbs },
    { pct: fPct, color: '#6B9A8B', colorDark: '#4A7A6B', label: 'Fat', grams: fat },
  ];

  let cumulative = 0;
  const paths = slices.map((slice, i) => {
    if (slice.pct === 0) return null;
    const startAngle = cumulative * 2 * Math.PI - Math.PI / 2;
    cumulative += slice.pct;
    const endAngle = cumulative * 2 * Math.PI - Math.PI / 2;
    const largeArc = slice.pct > 0.5 ? 1 : 0;
    const x1 = cx + r * Math.cos(startAngle);
    const y1 = cy + r * Math.sin(startAngle);
    const x2 = cx + r * Math.cos(endAngle);
    const y2 = cy + r * Math.sin(endAngle);
    if (slice.pct >= 0.999) {
      return (
        <circle key={i} cx={cx} cy={cy} r={r} fill={`url(#food${i})`} />
      );
    }
    return (
      <path
        key={i}
        d={`M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${largeArc},1 ${x2},${y2} Z`}
        fill={`url(#food${i})`}
      />
    );
  });

  // Divider lines between slices
  let cum3 = 0;
  const dividers = slices.map((slice, i) => {
    if (slice.pct === 0 || slice.pct >= 0.999) { cum3 += slice.pct; return null; }
    const angle = cum3 * 2 * Math.PI - Math.PI / 2;
    cum3 += slice.pct;
    const x1 = cx;
    const y1 = cy;
    const x2 = cx + r * Math.cos(angle);
    const y2 = cy + r * Math.sin(angle);
    return <line key={`d${i}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#F5F1EC" strokeWidth="2" />;
  });

  // Label positions at midpoint of each arc
  let cum2 = 0;
  const labels = slices.map((slice, i) => {
    if (slice.pct < 0.05) { cum2 += slice.pct; return null; }
    const midAngle = (cum2 + slice.pct / 2) * 2 * Math.PI - Math.PI / 2;
    cum2 += slice.pct;
    const lr = r * 0.6;
    const lx = cx + lr * Math.cos(midAngle);
    const ly = cy + lr * Math.sin(midAngle);
    return (
      <text key={i} x={lx} y={ly} textAnchor="middle" dominantBaseline="central" fill="#fff" fontSize="12" fontWeight="700"
        style={{ textShadow: '0 1px 2px rgba(0,0,0,0.3)' }}>
        {Math.round(slice.pct * 100)}%
      </text>
    );
  });

  return (
    <div className={styles.plateWrap}>
      <svg viewBox="0 0 240 240" className={styles.plateSvg}>
        <defs>
          {/* Gradients for food-like texture on each slice */}
          {slices.map((s, i) => (
            <radialGradient key={i} id={`food${i}`} cx="50%" cy="40%" r="60%">
              <stop offset="0%" stopColor={s.color} stopOpacity="1" />
              <stop offset="100%" stopColor={s.colorDark} stopOpacity="1" />
            </radialGradient>
          ))}
          {/* Plate rim gradient */}
          <radialGradient id="plateRim" cx="45%" cy="40%" r="55%">
            <stop offset="0%" stopColor="#F5F1EC" />
            <stop offset="100%" stopColor="#E8E0D8" />
          </radialGradient>
          {/* Plate shadow */}
          <filter id="plateShadow" x="-10%" y="-5%" width="120%" height="125%">
            <feDropShadow dx="0" dy="3" stdDeviation="4" floodColor="#2C2520" floodOpacity="0.12" />
          </filter>
          {/* Inner highlight for plate sheen */}
          <radialGradient id="plateSheen" cx="40%" cy="35%" r="50%">
            <stop offset="0%" stopColor="#fff" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#fff" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Plate outer rim with shadow */}
        <circle cx={cx} cy={cy} r={r + 18} fill="url(#plateRim)" filter="url(#plateShadow)" />
        {/* Rim inner edge */}
        <circle cx={cx} cy={cy} r={r + 10} fill="none" stroke="#E8E0D8" strokeWidth="1" />
        {/* Lip highlight */}
        <circle cx={cx} cy={cy} r={r + 14} fill="none" stroke="#fff" strokeWidth="1" opacity="0.5" />

        {/* Food area */}
        <clipPath id="plateClip">
          <circle cx={cx} cy={cy} r={r} />
        </clipPath>
        <g clipPath="url(#plateClip)">
          {paths}
          {dividers}
          {/* Subtle highlight overlay for food sheen */}
          <circle cx={cx} cy={cy} r={r} fill="url(#plateSheen)" />
        </g>

        {/* Plate inner edge ring */}
        <circle cx={cx} cy={cy} r={r} fill="none" stroke="#E8E0D8" strokeWidth="1.5" />

        {labels}
      </svg>
      <div className={styles.plateLegend}>
        {slices.map(s => (
          <div key={s.label} className={styles.legendItem}>
            <span className={styles.legendDot} style={{ background: s.color }} />
            <span className={styles.legendLabel}>{s.label}</span>
            <span className={styles.legendValue}>{s.grams}g ({Math.round(s.pct * 100)}%)</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// Nutrients where being under the goal is desirable
const UNDER_IS_GOOD_SET = new Set(['calories', 'carbs', 'fat', 'saturatedFat', 'sugar', 'addedSugar', 'sodium']);

export function MealScore({ totals, servings = 1 }) {
  const goals = useMemo(() => {
    try {
      const raw = localStorage.getItem(GOALS_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }, []);

  if (!totals || !goals) return null;

  const perServing = {};
  for (const key in totals) {
    const val = totals[key];
    perServing[key] = typeof val === 'number' ? Math.round(val / servings) : val;
  }

  // Score each nutrient that has a goal set
  const scores = [];
  for (const n of NUTRIENTS) {
    if (!goals[n.key] || goals[n.key] <= 0) continue;
    const mealGoal = goals[n.key] / 3;
    const actual = perServing[n.key] || 0;
    const ratio = actual / mealGoal;

    let score;
    if (UNDER_IS_GOOD_SET.has(n.key)) {
      // Under = perfect (100), over = penalize proportionally
      score = ratio <= 1 ? 1 : Math.max(0, 2 - ratio);
    } else {
      // Over = perfect (100), under = proportional
      score = ratio >= 1 ? 1 : ratio;
    }
    scores.push(score);
  }

  if (scores.length === 0) return null;

  const avg = Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100);

  // Color based on score
  let color, label;
  if (avg >= 85) { color = 'var(--color-success, #16a34a)'; label = 'Great'; }
  else if (avg >= 65) { color = 'var(--color-accent, #3B6B9C)'; label = 'Good'; }
  else if (avg >= 45) { color = '#D4A574'; label = 'Fair'; }
  else { color = 'var(--color-danger, #dc2626)'; label = 'Poor'; }

  // SVG ring (compact for inline header)
  const size = 40, stroke = 4, r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - avg / 100);

  return (
    <div className={styles.mealScore} title={`Meal Score: ${avg} — ${label}`}>
      <svg width={size} height={size} className={styles.scoreRing}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-border-light, #F0EBE4)" strokeWidth={stroke} />
        <circle
          cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke={color} strokeWidth={stroke}
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
        <text x={size / 2} y={size / 2} textAnchor="middle" dominantBaseline="central"
          fill={color} fontSize="13" fontWeight="700">
          {avg}
        </text>
      </svg>
      <span className={styles.scoreLabel}>{label}</span>
    </div>
  );
}

function NutrientGroup({ title, keys, totals, perServing, showPerServing, selectedGoals }) {
  // If user has nutrition goals, only show nutrients they've selected
  const filteredKeys = selectedGoals
    ? keys.filter(k => selectedGoals.has(k))
    : keys;
  if (filteredKeys.length === 0) return null;
  return (
    <div className={styles.group}>
      <h4 className={styles.groupTitle}>{title}</h4>
      {filteredKeys.map(key => {
        const n = NUTRIENTS.find(x => x.key === key);
        return (
          <NutrientRow
            key={key}
            nutrient={n}
            total={totals[key]}
            perServing={perServing[key]}
            showPerServing={showPerServing}
          />
        );
      })}
    </div>
  );
}

const NUTRITION_CACHE_KEY = 'sunday-nutrition-cache';
const CACHE_VERSION_KEY = 'sunday-nutrition-cache-version';
const CACHE_VERSION = 10; // bump to invalidate all cached nutrition

// One-time cache bust when version changes
try {
  if (Number(localStorage.getItem(CACHE_VERSION_KEY)) !== CACHE_VERSION) {
    localStorage.removeItem(NUTRITION_CACHE_KEY);
    localStorage.setItem(CACHE_VERSION_KEY, String(CACHE_VERSION));
  }
} catch { /* ignore */ }

function loadCachedNutrition(recipeId) {
  try {
    const cache = JSON.parse(localStorage.getItem(NUTRITION_CACHE_KEY) || '{}');
    return cache[recipeId] || null;
  } catch {
    return null;
  }
}

function saveCachedNutrition(recipeId, data, fingerprint) {
  try {
    const cache = JSON.parse(localStorage.getItem(NUTRITION_CACHE_KEY) || '{}');
    cache[recipeId] = { data, fingerprint };
    localStorage.setItem(NUTRITION_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // storage full
  }
}

const BREAKDOWN_STORAGE_KEY = 'sunday-breakdown-columns';
const DEFAULT_BREAKDOWN_COLS = ['calories', 'protein', 'carbs', 'fat', 'fiber'];

// Fixed fruit & veg columns for the "Fruit & Veg" per-ingredient subtab.
const PRODUCE_KEYS = ['vegServings', 'fruitServings'];

// "pumpkin pie spice (from your sheet)" → the food it was matched to, without
// the source tag, for the warning text.
function matchedFoodName(item) {
  return (item.name || '').replace(/\s*\(from your sheet\)\s*$/i, '').trim();
}

// USDA's pick for each weak row, keyed by the recipe's ingredient name:
// absent while loading, then { item, food } or null (nothing better on USDA).
function useSuggestions(weakIngredients) {
  const [suggestions, setSuggestions] = useState({});
  const key = weakIngredients.map(ing => ing.ingredient).join('|');
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    for (const ing of weakIngredients) {
      suggestUsdaMatch(ing).then(hit => {
        if (!cancelled) setSuggestions(prev => ({ ...prev, [ing.ingredient]: hit }));
      });
    }
    return () => { cancelled = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return suggestions;
}

function Suggestion({ name, suggestion, onAddIngredient }) {
  if (suggestion === undefined) {
    return <div className={styles.suggestion}>Looking for a better match…</div>;
  }
  if (!suggestion) {
    return <div className={styles.suggestion}>No closer match on USDA — scan it in instead.</div>;
  }
  const { item, food } = suggestion;
  return (
    <div className={styles.suggestion}>
      <span>
        Suggested: <strong>{item.name}</strong> <span className={styles.suggestionMeta}>(USDA · {item.nutrients.calories} cal for {item.grams}g)</span>
      </span>
      {onAddIngredient && (
        <button type="button" className={styles.suggestionUseBtn} onClick={() => onAddIngredient(name, food)}>
          Use this
        </button>
      )}
    </div>
  );
}

const SOURCE_LABELS = { sheet: 'your ingredients', usda: 'USDA', off: 'Open Food Facts', cnf: 'Canadian Nutrient File' };

// The panel under a clicked ingredient: rename it (with suggestions from the
// user's ingredient list, and USDA's pick when the match is poor or missing),
// and every nutrient it contributes — not just the columns picked above.
function IngredientDetail({ name, item, strength, suggestion, ingredientNames, onRename, onAddIngredient, onClose }) {
  const [draft, setDraft] = useState(name);
  const [showZero, setShowZero] = useState(false);
  const suggestions = useMemo(() => breakdownNameSuggestions(name, ingredientNames), [name, ingredientNames]);
  const trimmed = draft.trim();
  const canSave = !!onRename && !!trimmed && trimmed !== name.trim();
  const save = (next) => {
    const value = (next ?? draft).trim();
    if (!onRename || !value || value === name.trim()) return;
    onRename(name, value);
    onClose();
  };
  const nutrients = item
    ? NUTRIENTS.filter(n => showZero || Number(item.nutrients[n.key]) || ['calories', 'protein', 'carbs', 'fat'].includes(n.key))
    : [];
  const hiddenZero = item ? NUTRIENTS.length - NUTRIENTS.filter(n => Number(item.nutrients[n.key]) || ['calories', 'protein', 'carbs', 'fat'].includes(n.key)).length : 0;
  const poor = !item || strength === 'weak' || strength === 'partial';
  return (
    <div className={styles.ingDetail}>
      {onRename && (
        <div className={styles.ingDetailSection}>
          <div className={styles.ingDetailLabel}>Ingredient name</div>
          <div className={styles.ingRenameRow}>
            <input
              className={styles.ingRenameInput}
              value={draft}
              aria-label="Ingredient name"
              autoFocus
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') save();
                if (e.key === 'Escape') onClose();
              }}
            />
            <button type="button" className={styles.ingRenameSave} disabled={!canSave} onClick={() => save()}>Save</button>
            <button type="button" className={styles.ingRenameCancel} onClick={onClose}>Close</button>
          </div>
          {suggestions.length > 0 ? (
            <>
              <div className={styles.ingDetailLabel}>{item ? 'Suggested from your ingredients' : 'Not found — did you mean'}</div>
              <div className={styles.ingSuggestChips}>
                {suggestions.map(n => (
                  <button key={n} type="button" className={styles.ingSuggestChip} title={`Rename to "${n}"`} onClick={() => save(n)}>{n}</button>
                ))}
              </div>
            </>
          ) : (
            !item && <div className={styles.ingDetailHint}>Nothing close in your ingredients list — try a simpler name (e.g. “bone broth”).</div>
          )}
          {poor && <Suggestion name={name} suggestion={suggestion} onAddIngredient={onAddIngredient} />}
        </div>
      )}
      <div className={styles.ingDetailSection}>
        <div className={styles.ingDetailLabel}>
          Nutrition breakdown
          {item && (
            <span className={styles.ingDetailMeta}>
              {' '}· {item.grams}g of {matchedFoodName(item)}{SOURCE_LABELS[item.source] ? ` (${SOURCE_LABELS[item.source]})` : ''}
            </span>
          )}
        </div>
        {item ? (
          <>
            <div className={styles.ingNutrientGrid}>
              {nutrients.map(n => (
                <div key={n.key} className={styles.ingNutrient}>
                  <span className={styles.ingNutrientLabel}>{n.label}</span>
                  <span className={styles.ingNutrientValue}>{item.nutrients[n.key] ?? 0}{n.unit}</span>
                </div>
              ))}
            </div>
            {hiddenZero > 0 && (
              <button type="button" className={styles.ingShowZero} onClick={() => setShowZero(v => !v)}>
                {showZero ? 'Hide zero values' : `Show ${hiddenZero} zero values`}
              </button>
            )}
          </>
        ) : (
          <div className={styles.ingDetailHint}>No nutrition data was found for this name, so it adds nothing to the totals.</div>
        )}
      </div>
    </div>
  );
}

function IngredientBreakdown({ items, totals, onAddIngredient, onRenameIngredient, ingredientNames = [], ingredients = [] }) {
  const [mode, setMode] = useState('nutrition'); // 'nutrition' | 'produce'
  const [selectedCols, setSelectedCols] = useState(() => {
    try {
      const saved = localStorage.getItem(BREAKDOWN_STORAGE_KEY);
      return saved ? JSON.parse(saved) : DEFAULT_BREAKDOWN_COLS;
    } catch { return DEFAULT_BREAKDOWN_COLS; }
  });
  const [showPicker, setShowPicker] = useState(false);
  // Which ingredient's detail row is open, by its recipe text.
  const [openName, setOpenName] = useState(null);

  function toggleCol(key) {
    setSelectedCols(prev => {
      const next = prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key];
      localStorage.setItem(BREAKDOWN_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }

  const visibleNutrients = mode === 'produce'
    ? NUTRIENTS.filter(n => PRODUCE_KEYS.includes(n.key))
    : NUTRIENTS.filter(n => selectedCols.includes(n.key));

  // How far each row's matched food is from what the recipe asked for. Weak
  // ones are almost certainly the wrong food, so they get a banner above the
  // (collapsed) table as well as a red row, and an offer to add the real one.
  const strengths = items.map(item => matchStrength(item.matchedTo, item.name));
  const weak = items.filter((_, i) => strengths[i] === 'weak');
  // The recipe rows behind them (quantity + unit), for USDA's suggestion.
  const weakIngredients = weak.map(item =>
    ingredients.find(ing => (ing.ingredient || '').trim() === item.matchedTo)
    || { ingredient: item.matchedTo, quantity: '', measurement: '' });
  // Recipe rows the lookup found nothing for — listed so they can be renamed.
  const missing = unmatchedIngredients(items, ingredients);
  const suggestions = useSuggestions([
    ...weakIngredients,
    ...missing.map(row => ({ ...row, ingredient: row.ingredient.trim() })),
  ]);

  return (
    <>
    {weak.length > 0 && (
      <div className={styles.mismatchBanner} role="alert">
        <div className={styles.mismatchTitle}>
          ⚠ {weak.length} ingredient{weak.length === 1 ? '' : 's'} matched to a different food — the nutrition below is probably wrong
        </div>
        <ul className={styles.mismatchList}>
          {weak.map((item, i) => (
            <li key={i}>
              <span>
                <strong>{item.matchedTo}</strong> was matched to <em>{matchedFoodName(item)}</em>
              </span>
              {onAddIngredient && (
                <button type="button" className={styles.mismatchScanBtn} onClick={() => onAddIngredient(item.matchedTo)}>
                  Scan it in
                </button>
              )}
              <Suggestion name={item.matchedTo} suggestion={suggestions[item.matchedTo]} onAddIngredient={onAddIngredient} />
            </li>
          ))}
        </ul>
        {onAddIngredient && (
          <div className={styles.mismatchHint}>
            “Use this” or a scan saves the food to your ingredients under the recipe’s name, so the recipe picks it up.
          </div>
        )}
      </div>
    )}
    <details className={styles.details} open={weak.length > 0 || undefined}>
      <summary>Per-ingredient breakdown</summary>
      {/* Subtab: nutrition columns vs. per-ingredient fruit & veg servings. */}
      <div className={styles.servingsToggle}>
        <button
          className={`${styles.toggleBtn} ${mode === 'nutrition' ? styles.toggleActive : ''}`}
          onClick={() => setMode('nutrition')}
        >
          Nutrition
        </button>
        <button
          className={`${styles.toggleBtn} ${mode === 'produce' ? styles.toggleActive : ''}`}
          onClick={() => setMode('produce')}
        >
          Fruit &amp; Veg
        </button>
      </div>
      {mode === 'nutrition' && (
      <div className={styles.breakdownControls}>
        <button className={styles.colPickerBtn} onClick={() => setShowPicker(p => !p)}>
          {showPicker ? 'Done' : 'Choose columns'}
        </button>
        {showPicker && (
          <div className={styles.colPickerGrid}>
            {NUTRIENTS.map(n => (
              <label key={n.key} className={styles.colPickerLabel}>
                <input type="checkbox" checked={selectedCols.includes(n.key)} onChange={() => toggleCol(n.key)} />
                {n.label}
              </label>
            ))}
          </div>
        )}
      </div>
      )}
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Ingredient</th>
              {visibleNutrients.map(n => (
                <th key={n.key}>{n.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(() => {
              const baseItems = items.map((item, i) => ({ item, i })).filter(({ item }) => !item.topping);
              const topItems = items.map((item, i) => ({ item, i })).filter(({ item }) => item.topping);
              const colSpan = 1 + visibleNutrients.length;
              const renderItemRow = ({ item, i }) => {
                const strength = strengths[i];
                const isOpen = openName === item.matchedTo;
                return (
                <React.Fragment key={i}>
                <tr className={`${strength === 'weak' ? styles.rowMismatch : ''} ${isOpen ? styles.rowOpen : ''}`.trim() || undefined}>
                  <td className={styles.ingredientCell}>
                    <button
                      type="button"
                      className={styles.ingNameBtn}
                      aria-expanded={isOpen}
                      title={onRenameIngredient ? 'Edit name & see nutrition' : 'See nutrition'}
                      onClick={() => setOpenName(isOpen ? null : item.matchedTo)}
                    >{item.matchedTo}</button>
                    <span className={styles.matchNote}>
                      {item.name.toLowerCase()} ({item.grams}g)
                    </span>
                    {strength === 'weak' && (
                      <span className={styles.mismatchTag}>
                        ⚠ Not a match
                        {onAddIngredient && (
                          <button type="button" className={styles.mismatchScanBtn} onClick={() => onAddIngredient(item.matchedTo)}>
                            Scan it in
                          </button>
                        )}
                      </span>
                    )}
                    {strength === 'partial' && (
                      <span className={styles.partialTag} title="Only some of the words match — check this is the right food">⚠ Check match</span>
                    )}
                  </td>
                  {visibleNutrients.map(n => (
                    <td key={n.key}>
                      {item.nutrients[n.key]}{n.unit}
                    </td>
                  ))}
                </tr>
                {isOpen && renderDetailRow(item.matchedTo, item, strength)}
                </React.Fragment>
                );
              };
              const renderDetailRow = (name, item, strength) => (
                <tr className={styles.detailRow}>
                  <td colSpan={colSpan}>
                    <IngredientDetail
                      key={name}
                      name={name}
                      item={item}
                      strength={strength}
                      suggestion={suggestions[name]}
                      ingredientNames={ingredientNames}
                      onRename={onRenameIngredient}
                      onAddIngredient={onAddIngredient}
                      onClose={() => setOpenName(null)}
                    />
                  </td>
                </tr>
              );
              const renderMissingRow = (row) => {
                const name = (row.ingredient || '').trim();
                const isOpen = openName === name;
                return (
                  <React.Fragment key={`missing:${name}`}>
                    <tr className={`${styles.rowMissing} ${isOpen ? styles.rowOpen : ''}`}>
                      <td className={styles.ingredientCell}>
                        <button
                          type="button"
                          className={styles.ingNameBtn}
                          aria-expanded={isOpen}
                          title={onRenameIngredient ? 'Edit name' : undefined}
                          onClick={() => setOpenName(isOpen ? null : name)}
                        >{name}</button>
                        <span className={styles.missingTag}>⚠ Not found — click to rename</span>
                      </td>
                      {visibleNutrients.map(n => <td key={n.key} className={styles.missingCell}>—</td>)}
                    </tr>
                    {isOpen && renderDetailRow(name, null, null)}
                  </React.Fragment>
                );
              };
              const baseMissing = missing.filter(row => !row.topping);
              const topMissing = missing.filter(row => row.topping);
              return (
                <>
                  {baseItems.length + baseMissing.length > 0 && (
                    <tr className={styles.sectionDivider}>
                      <td colSpan={colSpan}>Base Ingredients</td>
                    </tr>
                  )}
                  {baseItems.map(renderItemRow)}
                  {baseMissing.map(renderMissingRow)}
                  {topItems.length + topMissing.length > 0 && (
                    <tr className={styles.sectionDivider}>
                      <td colSpan={colSpan}>Per Meal Toppings</td>
                    </tr>
                  )}
                  {topItems.map(renderItemRow)}
                  {topMissing.map(renderMissingRow)}
                </>
              );
            })()}
            <tr className={styles.totalRow}>
              <td><strong>Total</strong></td>
              {visibleNutrients.map(n => (
                <td key={n.key}>
                  <strong>{totals[n.key]}{n.unit}</strong>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </details>
    </>
  );
}

export function NutritionPanel({ recipeId, ingredients, servings = 1, portionLabel, onViewSources, onNutritionData, onAddIngredient, onRenameIngredient, ingredientNames, weighPortionContent }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [showPerServing, setShowPerServing] = useState(true);
  const debounceRef = useRef(null);
  const mountedRef = useRef(false);

  // Signature of the user's My Ingredients DB at mount time. Including this
  // in the cache fingerprint means any edit to the sheet (e.g. updating the
  // protein on "black beans") invalidates every recipe's cached macros, so
  // the panel recomputes via fetchNutritionForRecipe and re-persists the
  // fresh result to Firestore — keeping mobile in sync.
  const dbSignature = useMemo(() => ingredientsDbSignature(), []);

  const ingredientFingerprint = useMemo(() => {
    if (!ingredients || ingredients.length === 0) return '';
    const rows = ingredients
      .filter(row => (row.ingredient || '').trim())
      .map(row => `${row.quantity}|${row.measurement}|${row.ingredient}`)
      .join(';;');
    // "1/2" used to be read as 1 (parseFloat stops at the slash), so a recipe
    // with a fraction cached nutrition for the wrong amount. Tagging those
    // fingerprints makes each one recompute once with utils/parseQuantity;
    // recipes without a fraction keep their cache.
    const fracTag = /\d\s*[/⁄]\s*\d|[¼½¾⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]/.test(rows) ? '@frac' : '';
    // Bumped when the matching itself changes, so every recipe recomputes once
    // with it. m2: whole-word sheet + USDA matching ("salt" no longer lands on
    // "butter_salted", "pumpkin pie spice" on "ice"). m3: lentils and beans
    // count as veg, pears and peanuts don't.
    return `${rows}@db:${dbSignature}${fracTag}@m3`;
  }, [ingredients, dbSignature]);

  async function calculate() {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchNutritionForRecipe(ingredients);
      setData(result);
      if (recipeId) saveCachedNutrition(recipeId, result, ingredientFingerprint);
    } catch (err) {
      setError('Failed to fetch nutrition data. Try again later.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!data || !onNutritionData) return;
    const safeServings = Number(servings) > 0 ? Number(servings) : 1;
    // The SAME vectors the table below draws, via the shared helper — per-meal
    // (topping) rows counted once per serving rather than divided across the
    // batch. This used to be a flat `data.totals / servings`, which on a recipe
    // whose rows are all toppings (a smoothie) saved a per-serving figure
    // `servings` times too small: the panel read "3 fruit servings" while the
    // recipe stored 0.75, and every consumer of the stored field — the mobile
    // app, the meal-rating stars, Design a Meal, and every meal logged from it
    // — inherited the smaller number.
    const { totals, perServing } = recipeNutritionVectors(data.items, ingredients, safeServings);
    onNutritionData({
      ...data,
      totals,
      perServing,
      fingerprint: ingredientFingerprint,
      servings: safeServings,
    });
  }, [data, servings, ingredientFingerprint, ingredients]); // eslint-disable-line react-hooks/exhaustive-deps

  const goals = useMemo(() => {
    try {
      const raw = localStorage.getItem(GOALS_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }, []);

  useEffect(() => {
    if (!ingredientFingerprint) return;

    // On first mount, try cache
    if (!mountedRef.current) {
      mountedRef.current = true;
      const cached = recipeId ? loadCachedNutrition(recipeId) : null;
      if (cached && cached.fingerprint === ingredientFingerprint) {
        setData(cached.data);
        return;
      }
      calculate();
      return;
    }

    // On subsequent changes, debounce recalculation
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      calculate();
    }, 800);

    return () => clearTimeout(debounceRef.current);
  }, [ingredientFingerprint]); // eslint-disable-line react-hooks/exhaustive-deps

  // Only the FIRST lookup gets a placeholder. Once there are numbers on screen
  // we keep them there while a recalculation runs: this panel sits above the
  // ingredient table in the recipe popup, so collapsing it to a one-line box
  // used to yank everything below it several hundred pixels up the moment the
  // 800ms debounce fired — i.e. the page jumped a beat after you deleted a
  // row, and jumped back when the lookup returned. Stale macros for a second
  // beat a moving target under the cursor.
  if (!data) {
    return (
      <div className={styles.container}>
        <h3>Nutrition</h3>
        {loading && <p className={styles.loading}>Looking up ingredients...</p>}
        {error && <p className={styles.error}>{error}</p>}
      </div>
    );
  }

  const { items } = data;

  const filteredIngredients = (ingredients || []).filter(row => (row.ingredient || '').trim());
  // Main ingredients divide across the batch, per-meal (topping) rows don't —
  // computed by the shared helper so the figures on screen and the ones saved
  // to the recipe can no longer disagree.
  const { totals, perServing: perServingExact } = recipeNutritionVectors(items, ingredients, servings);
  // Whole numbers in the table, as before; the saved vector keeps its decimals,
  // because a week's worth of 0.8 vegetable servings must not round to nothing.
  const perServing = {};
  for (const n of NUTRIENTS) perServing[n.key] = Math.round(perServingExact[n.key] || 0);

  return (
    <div className={styles.container}>
      <div className={styles.nutritionHeader}>
        <h3>
          Nutrition <span className={styles.estimate}>(estimate)</span>
          {loading && <span className={styles.recalculating}>updating…</span>}
          {!loading && error && <span className={styles.stale}>{error}</span>}
        </h3>
        <MealScore totals={totals} servings={servings} />
      </div>

      {(servings > 1 || portionLabel) && (
        <div className={styles.servingsToggle}>
          <button
            className={`${styles.toggleBtn} ${showPerServing ? styles.toggleActive : ''}`}
            onClick={() => setShowPerServing(true)}
          >
            {portionLabel || 'Per serving'}
          </button>
          <button
            className={`${styles.toggleBtn} ${!showPerServing ? styles.toggleActive : ''}`}
            onClick={() => setShowPerServing(false)}
          >
            Total recipe
          </button>
        </div>
      )}

      <div className={styles.groups}>
        {(() => {
          // Load user's selected nutrition goals to filter displayed nutrients
          let selectedGoals = null;
          try {
            const raw = localStorage.getItem(GOALS_KEY);
            if (raw) {
              const parsed = JSON.parse(raw);
              const keys = Object.keys(parsed);
              if (keys.length > 0) selectedGoals = new Set(keys);
            }
          } catch {}
          const ps = showPerServing && (servings > 1 || !!portionLabel);
          return <>
            <NutrientGroup title="Macros" keys={MACROS} totals={totals} perServing={perServing} showPerServing={ps} selectedGoals={selectedGoals} />
            <NutrientGroup title="Sugars & Fiber" keys={SUGARS_FIBER} totals={totals} perServing={perServing} showPerServing={ps} selectedGoals={selectedGoals} />
            <NutrientGroup title="Minerals" keys={MINERALS} totals={totals} perServing={perServing} showPerServing={ps} selectedGoals={selectedGoals} />
            <NutrientGroup title="Vitamins & Aminos" keys={VITAMINS_AMINOS} totals={totals} perServing={perServing} showPerServing={ps} selectedGoals={selectedGoals} />
            {/* Always show fruit & veg servings for a meal, regardless of which
                nutrition goals the user tracks (selectedGoals={null}). */}
            <NutrientGroup title="Fruit & Veg" keys={OTHER} totals={totals} perServing={perServing} showPerServing={ps} selectedGoals={null} />
          </>;
        })()}
      </div>

      {weighPortionContent}

      {goals && (() => {
        const SHOW_CONTRIBUTORS = ['calories', 'carbs', 'fat', 'sugar', 'addedSugar', 'saturatedFat', 'sodium'];
        // Nutrients where UNDER goal is good (green), OVER is bad (red)
        const UNDER_IS_GOOD = new Set(['calories', 'carbs', 'fat', 'saturatedFat', 'sugar', 'addedSugar', 'fiber', 'sodium', 'potassium']);
        // Everything else: OVER goal is good (green), UNDER is bad (red)
        const usePerServing = showPerServing && (servings > 1 || !!portionLabel);
        // Build lookup: ingredient name → quantity + measurement
        const ingLookup = {};
        if (ingredients) {
          for (const ing of ingredients) {
            const key = (ing.ingredient || '').trim().toLowerCase();
            if (key) ingLookup[key] = { qty: ing.quantity || '', meas: ing.measurement || '' };
          }
        }
        const overItems = [];
        const goalRows = NUTRIENTS.filter(n => goals[n.key] > 0).map(n => {
          const mealGoal = goals[n.key] / 3;
          const actual = usePerServing ? perServing[n.key] : totals[n.key];
          const pct = Math.round((actual / mealGoal) * 100);
          if (pct > 100 && SHOW_CONTRIBUTORS.includes(n.key) && items.length > 0) {
            const sorted = [...items]
              .map((it, idx) => {
                const isTopping = filteredIngredients[idx]?.topping;
                const raw = it.nutrients[n.key] || 0;
                // Per-meal (topping) items are already per-serving, main items get divided
                const val = usePerServing ? (isTopping ? raw : raw / servings) : (isTopping ? raw * servings : raw);
                const look = ingLookup[(it.matchedTo || '').trim().toLowerCase()] || {};
                return { name: it.matchedTo, val, qty: look.qty, meas: look.meas, unit: n.unit };
              })
              .filter(x => x.val > 0)
              .sort((a, b) => b.val - a.val)
              .slice(0, 3);
            overItems.push({ label: n.label, pct, contributors: sorted });
          }
          return { ...n, mealGoal, actual, pct };
        });
        return (
          <details className={styles.details}>
            <summary>Meal %</summary>
            <div className={styles.goalLayout}>
              <div className={styles.goalTable}>
                {goalRows.map(n => {
                  let barColor;
                  if (UNDER_IS_GOOD.has(n.key)) {
                    // Under = green, over = red
                    barColor = n.pct <= 100 ? styles.progressGreen : n.pct <= 130 ? styles.progressYellow : styles.progressRed;
                  } else {
                    // Over = green, under = red
                    barColor = n.pct >= 100 ? styles.progressGreen : n.pct >= 70 ? styles.progressYellow : styles.progressRed;
                  }
                  return (
                    <div key={n.key} className={styles.goalRow}>
                      <span className={styles.goalLabel}>{n.label}</span>
                      <div className={styles.goalBar}>
                        <div
                          className={`${styles.goalFill} ${barColor}`}
                          style={{ width: `${Math.min(n.pct, 100)}%` }}
                        />
                      </div>
                      <span className={styles.goalPct}>{n.pct}%</span>
                      <span className={styles.goalValues}>
                        {n.actual}{n.unit} / {Math.round(n.mealGoal * 10) / 10}{n.unit}
                      </span>
                    </div>
                  );
                })}
              </div>
              {overItems.length > 0 && (
                <div className={styles.contribPanel}>
                  <h4 className={styles.contribTitle}>Over 100%</h4>
                  {overItems.map(item => (
                    <div key={item.label} className={styles.contribSection}>
                      <span className={styles.contribNutrient}>{item.label} ({item.pct}%)</span>
                      <table className={styles.contribTable}>
                        <thead>
                          <tr>
                            <th>Ingredient</th>
                            <th>Amount</th>
                            <th>{item.contributors[0]?.unit || ''}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {item.contributors.map(c => (
                            <tr key={c.name}>
                              <td>{c.name}</td>
                              <td>{c.qty}{c.meas ? ` ${c.meas}` : ''}</td>
                              <td>{Math.round(c.val)}{c.unit}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </details>
        );
      })()}

      <IngredientBreakdown
        items={items.map((item, i) => ({
          ...item,
          topping: !!filteredIngredients[i]?.topping,
        }))}
        totals={totals}
        onAddIngredient={onAddIngredient}
        onRenameIngredient={onRenameIngredient}
        ingredientNames={ingredientNames}
        ingredients={filteredIngredients}
      />

      <p className={styles.disclaimer}>
        Nutrition data from USDA FoodData Central, Open Food Facts, and Canadian Nutrient File. Values are estimates based on approximate unit conversions.
        {onViewSources && (
          <>
            {' '}
            <button className={styles.sourcesLink} onClick={onViewSources}>View all sources</button>
          </>
        )}
      </p>
    </div>
  );
}
