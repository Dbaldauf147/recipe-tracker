import React, { useState, useMemo, useEffect, useRef } from 'react';
import { CookbookShareButton } from './CookbookShareButton';
import { searchSuggestions, recipeMatchesSearch } from '../utils/recipeSearch';
import { RecipeCard } from './RecipeCard';
import { explainScoreTerm } from '../utils/suggestScoreExplain';
import { recipeFrequency } from '../utils/recipeFrequency';
import { loadStarterRecipes } from '../utils/starterRecipes';
import { getUserKeyIngredients, normalize, recipeHasIngredient } from '../utils/keyIngredients';
import { exportToCSV, importFromCSV, exportFullJSON } from '../utils/exportData';
import { locationToRegion, getSeasonalIngredients, getRecipeSeasonalIngredients } from '../utils/seasonal';
import { recipeInSeason } from '../utils/recipeSeason';
import { useAuth } from '../contexts/AuthContext';
import { loadUserData, saveField, loadAppDefaults, saveAppDefault, loadFriends, loadFriendRecipes, getPendingSharedRecipes, shareRecipe, getUsername, loadDailyLogFromFirestore } from '../utils/firestoreSync';
import { copyMealImage, loadAdminMealImages, generateMealImage, getCachedMealImage, getMealImageSyncReport } from '../utils/generateMealImage';
import { recipeStage } from '../utils/recipeStage';
import {
  normalizeSuggestSkips, isSkipped, skipRecipe, skipRecipeForMonth,
  normalizeSuggestRequeues, requeueRecipe, laterDate, localDateKey,
} from '../utils/suggestSkips';
import {
  publishSuggestionSnapshot, suggestPaceFromLog, nextInSeasonKey, forecastSuggestion, withPlannedIngredients,
} from '../utils/suggestForecast';
import { buildMealVoteSnapshot, normalizeMealVoteSettings } from '../utils/mealVote';
import { publishMealVoteSnapshot } from '../utils/mealVoteStore';
import { MealVotePanel } from './MealVotePanel';
import { ALL_TAGS, TAG_CATEGORIES, recipeMatchesTags } from '../utils/ingredientTags';
import { detectCuisine, getRecipeMinShelfDays } from '../utils/detectCuisine';
import { loadMealGoals, activeProfile, goalAttainment } from '../utils/mealGoals';
import { rateRecipes, compareByRating, readNutritionCache } from '../utils/mealRating';
import { WidgetLayout } from './WidgetLayout';
import GridLayoutLib, { WidthProvider } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
const GridLayout = WidthProvider(GridLayoutLib);
import styles from './RecipeList.module.css';
import { parseQuantity } from '../utils/parseQuantity';

/**
 * Does Joanne like this one? Her verdict rides on the recipe's tags, the same
 * list the existing "Not Joanne" tag uses — so tagging a recipe "Joanne" is
 * all it takes to badge it.
 *
 * The catch: "Not Joanne" CONTAINS "Joanne", so a plain substring test would
 * badge the one recipe she actively dislikes. Anything opening with "not" is
 * a thumbs-down and is excluded.
 */
function joanneLikes(recipe) {
  const tags = [...(recipe?.customTags || []), ...(recipe?.tags || [])];
  return tags.some(t => {
    const s = String(t || '').trim();
    return /joanne/i.test(s) && !/^not\b/i.test(s);
  });
}

const ADMIN_UID = import.meta.env.VITE_ADMIN_UID;

const HISTORY_KEY = 'sunday-plan-history';

// How much each term of the Suggested Meals score counts. `on: false` drops a
// term entirely (weight is remembered, so switching it back on restores it).
//
// The gear menu's Seasonal / Overdue checkboxes only ever showed and hid
// TABLE COLUMNS — they never touched the score, which is why switching
// Seasonal off still left in-season meals climbing the list. These are the
// knobs that actually rank.
const SUGGEST_WEIGHTS_KEY = 'sunday-suggest-weights';
const DEFAULT_SUGGEST_WEIGHTS = {
  staleness: { on: true, weight: 1 },
  ingredients: { on: true, weight: 1 },
  seasonal: { on: true, weight: 1 },
  macro: { on: true, weight: 1 },
};
export const SUGGEST_WEIGHT_TERMS = [
  { key: 'staleness', label: 'Days since you last cooked it', hint: 'never cooked counts as 9999' },
  { key: 'ingredients', label: 'Key ingredients you have not eaten lately', hint: 'days since each, added up' },
  { key: 'seasonal', label: 'In season now', hint: '50 per in-season ingredient' },
  { key: 'macro', label: 'Fits your meal goals', hint: 'Design a Meal goal fit, doubled' },
];

export function normalizeSuggestWeights(raw) {
  const out = {};
  for (const { key } of SUGGEST_WEIGHT_TERMS) {
    const fallback = DEFAULT_SUGGEST_WEIGHTS[key];
    const given = raw && typeof raw === 'object' ? raw[key] : null;
    const weight = Number(given?.weight);
    out[key] = {
      on: given?.on === undefined ? fallback.on : given.on !== false,
      // Clamped: a negative weight would invert the meaning of a term, and an
      // enormous one silently makes every other term irrelevant.
      weight: Number.isFinite(weight) ? Math.min(5, Math.max(0, weight)) : fallback.weight,
    };
  }
  return out;
}

function loadSuggestWeights() {
  try {
    const raw = localStorage.getItem(SUGGEST_WEIGHTS_KEY);
    return normalizeSuggestWeights(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeSuggestWeights(null);
  }
}

// The multiplier a term actually contributes: 0 when switched off.
export function weightFor(weights, key) {
  const term = weights?.[key];
  if (!term || term.on === false) return 0;
  return Number.isFinite(term.weight) ? term.weight : 1;
}

// "Sept 11, 2026" from a YYYY-MM-DD key, without the timezone shift a bare
// new Date(str) would introduce.
function formatLogDate(dateStr) {
  const [y, m, d] = String(dateStr || '').split('-').map(Number);
  if (!y || !m || !d) return dateStr || '';
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * The arithmetic behind one suggestion, itemised.
 *
 * Suggested Meals is a single sum, and every term is a number of days or a flat
 * bonus — so the honest explanation is the sum itself, not a sentence about it.
 * Seeing "last cooked: no record" next to a meal you cooked last week is also
 * the fastest way to spot a log that hasn't reached this browser.
 */
/**
 * Why a whole column is in the order it is.
 *
 * The per-meal panel answers "why this one"; this answers "why this ORDER",
 * which is a different question — it needs the meals side by side with the
 * same four numbers, so the sort is something you can check rather than trust.
 */
// The column shows its top SUGGESTED_SHOWN; the "how it's ordered" panel lists
// SUGGEST_PANEL_ROWS, so you can see what's next in line after them.
const SUGGESTED_SHOWN = 10;
const SUGGEST_PANEL_ROWS = 20;

export function WhyColumnPanel({ title, items, onClose, onSelectItem, weights, onWeightsChange, shownCount = SUGGESTED_SHOWN }) {
  const top = items[0];
  const editable = typeof onWeightsChange === 'function';
  const setTerm = (key, patch) => onWeightsChange({ ...weights, [key]: { ...weights[key], ...patch } });
  const allDefault = SUGGEST_WEIGHT_TERMS.every(t => weightFor(weights, t.key) === 1);
  // Click a number → a row under it saying how that number was worked out.
  const [openCell, setOpenCell] = useState(null); // { id, term }
  const toggleCell = (id, term) => setOpenCell(prev => (prev && prev.id === id && prev.term === term ? null : { id, term }));
  const scoreCell = (item, term, content, tdStyle) => {
    const open = openCell && openCell.id === item.recipe.id && openCell.term === term;
    return (
      <td style={tdStyle}>
        <button
          type="button"
          onClick={() => toggleCell(item.recipe.id, term)}
          aria-expanded={!!open}
          data-testid={`score-${term}`}
          title="How was this worked out?"
          style={{
            background: open ? 'var(--color-surface-alt, #f3f4f6)' : 'none', border: 'none', padding: '0 0.15rem',
            font: 'inherit', color: 'inherit', cursor: 'pointer', borderRadius: 4,
            textDecoration: 'underline dotted', textUnderlineOffset: 3,
          }}
        >
          {content}
        </button>
      </td>
    );
  };
  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}
      onClick={onClose}
      role="presentation"
    >
      <div
        style={{ background: 'var(--color-surface)', borderRadius: '16px', maxWidth: '760px', width: '100%', maxHeight: '85vh', overflowY: 'auto', boxShadow: '0 8px 32px rgba(0,0,0,0.2)', padding: '1.5rem' }}
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-label={`How ${title} suggestions are ranked`}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1rem' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 700, color: 'var(--color-text)' }}>How {title} is ordered</h2>
            <p style={{ margin: '0.2rem 0 0', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
              {items.length === 0
                ? 'Nothing to rank yet.'
                : `${items.length} meal${items.length === 1 ? '' : 's'}, highest score first${items.length > shownCount ? ` — the top ${shownCount} are suggested` : ''}`}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', fontSize: '1.4rem', cursor: 'pointer', color: 'var(--color-text-muted)', lineHeight: 1 }}>×</button>
        </div>

        <p style={{ fontSize: '0.85rem', color: 'var(--color-text)', lineHeight: 1.55, marginTop: '0.9rem', marginBottom: '0.5rem' }}>
          Each meal gets one score, and the column is that score, highest first.
          {editable && ' Switch a term off to ignore it, or drag its weight to make it count for more or less — the list re-ranks as you go.'}
        </p>

        {editable ? (
          <div style={{ border: '1px solid var(--color-border, #e5e7eb)', borderRadius: 10, padding: '0.6rem 0.75rem', marginBottom: '1rem' }}>
            {SUGGEST_WEIGHT_TERMS.map(term => {
              const t = weights[term.key];
              const on = t.on !== false;
              return (
                <div key={term.key} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.3rem 0', flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flex: '1 1 260px', cursor: 'pointer', minWidth: 0 }}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => setTerm(term.key, { on: !on })}
                    />
                    <span style={{ minWidth: 0 }}>
                      <span style={{ fontSize: '0.85rem', fontWeight: 600, color: on ? 'var(--color-text)' : 'var(--color-text-muted)' }}>{term.label}</span>
                      <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{term.hint}</span>
                    </span>
                  </label>
                  <input
                    type="range"
                    min="0"
                    max="3"
                    step="0.25"
                    value={t.weight}
                    disabled={!on}
                    onChange={e => setTerm(term.key, { weight: Number(e.target.value), on: true })}
                    aria-label={`${term.label} weight`}
                    style={{ flex: '0 0 130px', opacity: on ? 1 : 0.4 }}
                  />
                  <span style={{ flex: '0 0 44px', textAlign: 'right', fontSize: '0.8rem', fontWeight: 700, color: on ? 'var(--color-text)' : 'var(--color-text-muted)' }}>
                    {on ? `×${t.weight}` : 'off'}
                  </span>
                </div>
              );
            })}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.4rem', gap: '0.5rem' }}>
              <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                {allDefault ? 'Default weighting' : 'Custom weighting — saved to your account'}
              </span>
              <button
                onClick={() => onWeightsChange(null)}
                disabled={allDefault}
                style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 6, padding: '0.2rem 0.6rem', fontSize: '0.78rem', cursor: allDefault ? 'default' : 'pointer', color: allDefault ? 'var(--color-text-muted)' : 'var(--color-accent)', opacity: allDefault ? 0.5 : 1 }}
              >
                Reset
              </button>
            </div>
          </div>
        ) : (
          <ul style={{ fontSize: '0.83rem', color: 'var(--color-text-muted)', lineHeight: 1.5, margin: '0 0 0.9rem', paddingLeft: '1.1rem' }}>
            {SUGGEST_WEIGHT_TERMS.map(term => (
              <li key={term.key}><strong>{term.label}</strong> — {term.hint}</li>
            ))}
          </ul>
        )}
        <p style={{ fontSize: '0.83rem', color: 'var(--color-text-muted)', lineHeight: 1.5, margin: '0 0 1rem' }}>
          Meals already in this week&apos;s plan are left out, as are retired ones — and rare or &quot;to try&quot; meals unless you switch them on with the gear.
        </p>

        {items.length > 0 && (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--color-text-muted)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                <th style={{ padding: '0.35rem 0.4rem 0.35rem 0' }}>#</th>
                <th style={{ padding: '0.35rem 0.4rem 0.35rem 0' }}>Meal</th>
                {SUGGEST_WEIGHT_TERMS.map(term => {
                  const w = weightFor(weights, term.key);
                  const short = { staleness: 'Days', ingredients: 'Ingr.', seasonal: 'Season', macro: 'Goals' }[term.key];
                  return (
                    <th key={term.key} style={{ padding: '0.35rem 0.4rem', textAlign: 'right', color: w === 0 ? 'var(--color-text-muted)' : undefined }} title={`${term.label} — ${term.hint}`}>
                      {short}{w === 0 ? ' (off)' : w === 1 ? '' : ` ×${w}`}
                    </th>
                  );
                })}
                <th style={{ padding: '0.35rem 0 0.35rem 0.4rem', textAlign: 'right' }}>Score</th>
              </tr>
            </thead>
            <tbody>
              {items.map(item => {
                const b = item.breakdown;
                const never = b.recipeDays === 9999;
                const nextInLine = item.rank > shownCount;
                return (
                  <React.Fragment key={item.recipe.id}>
                  {item.rank === shownCount + 1 && (
                    <tr data-testid="next-in-line-divider">
                      <td colSpan={3 + SUGGEST_WEIGHT_TERMS.length} style={{ padding: '0.6rem 0 0.3rem', fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em', color: 'var(--color-text-muted)', borderTop: '2px solid var(--color-border, #e5e7eb)' }}>
                        Next in line — not suggested yet
                      </td>
                    </tr>
                  )}
                  <tr style={{ borderTop: '1px solid var(--color-border, #e5e7eb)', opacity: nextInLine ? 0.75 : 1 }}>
                    <td style={{ padding: '0.4rem 0.4rem 0.4rem 0', color: 'var(--color-text-muted)' }}>{item.rank}</td>
                    <td style={{ padding: '0.4rem 0.4rem 0.4rem 0' }}>
                      <button
                        onClick={() => onSelectItem?.(item)}
                        style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: 'var(--color-accent)', cursor: 'pointer', textAlign: 'left' }}
                        title="Show this meal's full breakdown"
                      >
                        {item.recipe.title}
                      </button>
                    </td>
                    {/* What each term actually contributed, after weighting.
                        Each number opens how it was worked out. */}
                    {scoreCell(item, 'staleness',
                      weightFor(weights, 'staleness') === 0 ? '—' : never ? 'never' : Math.round(b.stalenessPoints),
                      { padding: '0.4rem', textAlign: 'right', color: weightFor(weights, 'staleness') === 0 ? 'var(--color-text-muted)' : never ? '#b45309' : 'inherit', fontWeight: never ? 700 : 400 })}
                    {scoreCell(item, 'ingredients',
                      weightFor(weights, 'ingredients') === 0 ? '—' : Math.round(b.ingredientPoints),
                      { padding: '0.4rem', textAlign: 'right', color: weightFor(weights, 'ingredients') === 0 ? 'var(--color-text-muted)' : undefined })}
                    {scoreCell(item, 'seasonal',
                      weightFor(weights, 'seasonal') === 0 ? '—' : Math.round(b.seasonalBonus),
                      { padding: '0.4rem', textAlign: 'right', color: weightFor(weights, 'seasonal') === 0 ? 'var(--color-text-muted)' : undefined })}
                    {scoreCell(item, 'macro',
                      weightFor(weights, 'macro') === 0 ? '—' : Math.round(b.macroBonus),
                      { padding: '0.4rem', textAlign: 'right', color: weightFor(weights, 'macro') === 0 ? 'var(--color-text-muted)' : undefined })}
                    {scoreCell(item, 'total', Math.round(b.totalScore),
                      { padding: '0.4rem 0 0.4rem 0.4rem', textAlign: 'right', fontWeight: 700 })}
                  </tr>
                  {openCell && openCell.id === item.recipe.id && (() => {
                    const e = explainScoreTerm(openCell.term, item, key => weightFor(weights, key));
                    return (
                      <tr data-testid="score-explain">
                        <td />
                        <td colSpan={2 + SUGGEST_WEIGHT_TERMS.length} style={{ padding: '0.1rem 0 0.6rem' }}>
                          <div style={{ background: 'var(--color-surface-alt, #f3f4f6)', border: '1px solid var(--color-border, #e5e7eb)', borderRadius: 8, padding: '0.5rem 0.7rem', fontSize: '0.8rem', lineHeight: 1.5 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                              <strong>{e.title} — {item.recipe.title}</strong>
                              <button type="button" onClick={() => setOpenCell(null)} aria-label="Close" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-text-muted)', font: 'inherit' }}>×</button>
                            </div>
                            {e.lines.map((l, i) => <div key={i} style={{ color: 'var(--color-text)' }}>{l}</div>)}
                            <div style={{ marginTop: '0.25rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{e.formula}</div>
                          </div>
                        </td>
                      </tr>
                    );
                  })()}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        )}

        {top && (
          <p style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', lineHeight: 1.5, marginTop: '0.9rem', marginBottom: 0 }}>
            {top.recipe.title} is first because {(() => {
              const b = top.breakdown;
              const parts = [
                { what: `the ${b.recipeDays} days since you cooked it`, points: b.stalenessPoints },
                { what: 'key ingredients you have not eaten lately', points: b.ingredientPoints },
                { what: 'what is in season', points: b.seasonalBonus },
                { what: 'how well it fits your meal goals', points: b.macroBonus },
              ].sort((x, y) => y.points - x.points);
              if (b.recipeDays === 9999 && b.stalenessPoints > 0) {
                return 'nothing here has a record of it being cooked, which scores 9999';
              }
              if (parts[0].points <= 0) return `it scores ${Math.round(b.totalScore)}`;
              return `it scores ${Math.round(b.totalScore)} — mostly ${parts[0].what} (${Math.round(parts[0].points)})`;
            })()}. Click any meal for its full breakdown.
          </p>
        )}
      </div>
    </div>
  );
}

// Same line as the suggestion card's "has …" reason (neglectedIngredients).
const OVERDUE_DAYS = 14;

// "32", "1.2 g", "≥ 8 g" — one cell of the goal-fit table.
function goalValue(r, v) {
  if (r.boolean) return v > 0 ? 'yes' : 'no';
  const n = Number(v) || 0;
  const shown = Math.abs(n) >= 10 ? Math.round(n) : Math.round(n * 10) / 10;
  return r.unit === '%' ? `${shown}%` : `${shown}${r.unit ? ` ${r.unit}` : ''}`;
}
function goalTarget(r) {
  if (r.boolean) return r.op === 'hasNot' ? 'avoid' : 'include';
  if (r.min != null && r.max != null) return `${goalValue(r, r.min)}–${goalValue(r, r.max)}`;
  if (r.min != null) return `≥ ${goalValue(r, r.min)}`;
  return `≤ ${goalValue(r, r.max)}`;
}

function macroFitLabel(score) {
  if (score >= 80) return '· great fit';
  if (score >= 60) return '· good fit';
  if (score >= 40) return '· fair fit';
  return '· poor fit';
}

export function WhySuggestedPanel({ item, onClose }) {
  const b = item.breakdown;
  const neverCooked = b.recipeDays === 9999;
  // Weight note per term: what the raw number was multiplied by, so a row
  // reading "+0" is explained by the weighting rather than looking broken.
  const weightNote = (key, base) => {
    const w = weightFor(b.weights, key);
    if (w === 0) return 'switched off';
    if (w === 1) return base;
    return base ? `${base} × ${w}` : `× ${w}`;
  };
  const rows = [
    {
      label: b.requeued
        ? `Sent to the back of the line ${b.recipeDays <= 0 ? 'today' : `${b.recipeDays} day${b.recipeDays === 1 ? '' : 's'} ago`}`
        : neverCooked ? 'Never cooked (as far as this page knows)' : `Not cooked in ${b.recipeDays} day${b.recipeDays === 1 ? '' : 's'}`,
      detail: b.requeued
        ? `counted as eaten ${formatLogDate(b.lastCooked)}, and so are its key ingredients`
        : b.lastCooked ? `last logged ${formatLogDate(b.lastCooked)}` : 'no entry in your food log or weekly menus',
      points: b.stalenessPoints,
      note: weightNote('staleness', null),
    },
    {
      label: 'Key ingredients you have not eaten lately',
      detail: b.ingredientDetails.length === 0
        ? 'none of your key ingredients are in this recipe'
        : b.ingredientDetails
          .map(i => `${i.label} ${i.planned ? "(in this week's plan)" : i.days === 9999 ? '(never)' : `${i.days}d`}`)
          .join(', '),
      points: b.ingredientPoints,
      note: weightNote('ingredients', null),
    },
    {
      label: 'In season now',
      detail: item.seasonalMatches.length > 0 ? item.seasonalMatches.join(', ') : 'nothing in season',
      points: b.seasonalBonus,
      note: weightNote('seasonal', item.seasonalMatches.length > 0 ? '50 each' : null),
    },
    {
      label: 'Fits your meal goals',
      detail: b.macroDetail ? `fit ${b.macroScore}/100 · ${b.macroDetail.met} of ${b.macroDetail.total} met` : 'not scored',
      points: b.macroBonus,
      note: weightNote('macro', b.macroRaw > 0 ? 'fit × 2' : null),
    },
  ];
  if (b.boostBonus > 0) rows.push({ label: 'Pinned by you', detail: 'manually boosted', points: b.boostBonus });

  // Key ingredients this meal would bring back, longest gap first. "Overdue"
  // uses the same 14-day line as the card's "has …" reason.
  const ingredients = b.ingredientDetails || [];
  const overdueCount = ingredients.filter(i => i.days >= OVERDUE_DAYS).length;
  const macro = b.macroDetail;
  const section = { margin: '1rem 0 0' };
  const sectionTitle = { margin: '0 0 0.4rem', fontSize: '0.78rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-muted)' };

  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 210, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}
      onClick={onClose}
      role="presentation"
    >
      <div
        style={{ background: 'var(--color-surface)', borderRadius: '16px', maxWidth: '560px', width: '100%', maxHeight: '85vh', overflowY: 'auto', boxShadow: '0 8px 32px rgba(0,0,0,0.2)', padding: '1.5rem' }}
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-label={`Why ${item.recipe.title} is suggested`}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1rem' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 700, color: 'var(--color-text)' }}>{item.recipe.title}</h2>
            <p style={{ margin: '0.2rem 0 0', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
              Ranked #{item.rank} of {item.outOf} {item.recipe.category === 'breakfast' ? 'breakfasts' : 'lunches & dinners'}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', fontSize: '1.4rem', cursor: 'pointer', color: 'var(--color-text-muted)', lineHeight: 1 }}>×</button>
        </div>

        <section style={section} aria-label="Overdue ingredients">
          <h3 style={sectionTitle}>
            Overdue ingredients{ingredients.length > 0 && ` · ${overdueCount} of ${ingredients.length}`}
          </h3>
          {ingredients.length === 0 ? (
            <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>None of your key ingredients are in this meal.</p>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: '0.86rem' }}>
              {ingredients.map(i => {
                const overdue = i.days >= OVERDUE_DAYS;
                return (
                  <li key={i.label} style={{ display: 'flex', alignItems: 'baseline', gap: '0.5rem', padding: '0.2rem 0' }}>
                    <span style={{ flex: 1, minWidth: 0, color: 'var(--color-text)' }}>{i.label}</span>
                    <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>
                      {i.days === 9999 ? 'never eaten' : `${i.days}d ago${i.lastEaten ? ` · ${formatLogDate(i.lastEaten)}` : ''}`}
                    </span>
                    <span style={{
                      fontSize: '0.7rem', fontWeight: 700, padding: '0.05rem 0.45rem', borderRadius: 999, whiteSpace: 'nowrap',
                      background: overdue ? '#fef3c7' : 'var(--color-surface-alt, #f3f4f6)',
                      color: overdue ? '#92400e' : 'var(--color-text-muted)',
                    }}>
                      {overdue ? 'Overdue' : 'Recent'}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section style={section} aria-label="In season">
          <h3 style={sectionTitle}>In season now</h3>
          {item.seasonalMatches.length === 0 ? (
            <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>Nothing in this meal is in season right now.</p>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
              {item.seasonalMatches.map(m => (
                <span key={m} style={{ fontSize: '0.8rem', padding: '0.15rem 0.6rem', borderRadius: 999, background: '#dcfce7', color: '#166534', textTransform: 'capitalize' }}>{m}</span>
              ))}
            </div>
          )}
        </section>

        <section style={section} aria-label="Meal goal fit">
          <h3 style={sectionTitle}>
            How it fits your meal goals{macro && ` · ${macro.fit}/100 ${macroFitLabel(macro.fit)}`}
          </h3>
          {!macro ? (
            <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
              Not scored yet — it needs goals set on Design a Meal and this recipe's nutrition calculated (open the recipe once).
            </p>
          ) : (
            <>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                <thead>
                  <tr style={{ color: 'var(--color-text-muted)', fontSize: '0.74rem', textAlign: 'right' }}>
                    <th style={{ textAlign: 'left', fontWeight: 600, padding: '0.15rem 0' }}>Goal</th>
                    <th style={{ fontWeight: 600, padding: '0.15rem 0.4rem' }}>This meal</th>
                    <th style={{ fontWeight: 600, padding: '0.15rem 0.4rem' }}>Target</th>
                    <th style={{ fontWeight: 600, padding: '0.15rem 0' }}>Reached</th>
                  </tr>
                </thead>
                <tbody>
                  {macro.results.map(r => {
                    const reached = goalAttainment(r);
                    const pass = r.status === 'pass';
                    return (
                      <tr key={r.id} style={{ borderTop: '1px solid var(--color-border, #e5e7eb)', textAlign: 'right' }}>
                        <td style={{ textAlign: 'left', padding: '0.3rem 0' }}>{r.kind === 'macro' ? `${r.label} %` : r.label}</td>
                        <td style={{ padding: '0.3rem 0.4rem', fontWeight: 600 }}>{goalValue(r, r.actual)}</td>
                        <td style={{ padding: '0.3rem 0.4rem', color: 'var(--color-text-muted)' }}>{goalTarget(r)}</td>
                        <td style={{ padding: '0.3rem 0', color: pass ? '#16a34a' : '#b45309', fontWeight: 700 }}>
                          {reached === null ? '—' : pass ? '✓' : `${reached}%`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p style={{ margin: '0.35rem 0 0', fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                {macro.met} of {macro.total} goals met. The fit is the average of how close it gets to each one.
              </p>
            </>
          )}
        </section>

        <h3 style={{ ...sectionTitle, margin: '1.25rem 0 0' }}>Score</h3>
        <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '0.25rem', fontSize: '0.88rem' }}>
          <tbody>
            {rows.map(r => (
              <tr key={r.label} style={{ borderBottom: '1px solid var(--color-border, #e5e7eb)' }}>
                <td style={{ padding: '0.5rem 0.5rem 0.5rem 0', verticalAlign: 'top' }}>
                  <div style={{ fontWeight: 600, color: 'var(--color-text)' }}>{r.label}</div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginTop: 2 }}>{r.detail}</div>
                </td>
                <td style={{ padding: '0.5rem 0', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 700, verticalAlign: 'top' }}>
                  +{Math.round(r.points)}
                  {r.note && <div style={{ fontSize: '0.72rem', fontWeight: 400, color: 'var(--color-text-muted)' }}>{r.note}</div>}
                </td>
              </tr>
            ))}
            <tr>
              <td style={{ padding: '0.6rem 0.5rem 0 0', fontWeight: 700 }}>Total score</td>
              <td style={{ padding: '0.6rem 0 0', textAlign: 'right', fontWeight: 700 }}>{Math.round(b.totalScore)}</td>
            </tr>
          </tbody>
        </table>

        <p style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', lineHeight: 1.5, marginTop: '1rem', marginBottom: 0 }}>
          Meals are ranked by this total, highest first. Days since you last cooked it is the biggest term, so a meal
          you have just eaten drops to the bottom — and one with no record at all counts as 9999 and goes to the top.
        </p>
        {neverCooked && (
          <p style={{ fontSize: '0.8rem', color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '0.5rem 0.7rem', lineHeight: 1.5, marginTop: '0.6rem', marginBottom: 0 }}>
            If you have cooked this, the log entry has not reached this browser — it syncs when the food log loads.
            Open Track Meals, or reload, and this should fall down the list.
          </p>
        )}
      </div>
    </div>
  );
}
const SHOP_KEY = 'sunday-shopping-selection';
const WEEKLY_GOALS_KEY = 'sunday-weekly-goals';

// Colours for the meals-vs-target bar (mirrored on the phone's This Week's Meals).
const TARGET_BAR = { under: '#f59e0b', met: '#22c55e', over: '#15803d' };
// Past this many blocks the bar switches to one continuous fill.
const TARGET_BAR_MAX_SEGMENTS = 28;

/**
 * Meals planned vs the weekly target, as a bar: one block per meal, the
 * target's worth of blocks drawn, filled amber while short and green once
 * met; meals beyond the target add darker blocks on the end.
 */
function MealTargetBar({ label, meals, target }) {
  const goal = Math.max(0, Number(target) || 0);
  const n = Math.max(0, Number(meals) || 0);
  const met = goal > 0 && n >= goal;
  const fill = met ? TARGET_BAR.met : TARGET_BAR.under;
  const note = goal === 0 ? `${n} planned`
    : n < goal ? `${goal - n} to go`
      : n === goal ? 'Target met' : `Target met · +${n - goal}`;
  const slots = Math.max(goal, n);
  const blocks = slots > 0 && slots <= TARGET_BAR_MAX_SEGMENTS;
  return (
    <div role="img" aria-label={`${label}: ${n} of ${goal} meals planned`}>
      <div className={styles.targetBarHead}>
        <span><strong>{label}</strong> · {n} of {goal}</span>
        <span className={styles.targetBarNote} style={{ color: met ? TARGET_BAR.over : 'var(--color-text-muted)' }}>{note}</span>
      </div>
      <div className={styles.targetBarTrack}>
        {blocks
          ? Array.from({ length: slots }, (_, i) => (
            <span
              key={i}
              className={styles.targetBarSeg}
              style={i < n ? { background: i >= goal ? TARGET_BAR.over : fill } : undefined}
            />
          ))
          : (
            <span className={styles.targetBarSeg} style={{ position: 'relative', overflow: 'hidden' }}>
              <span style={{ position: 'absolute', inset: 0, width: `${slots ? Math.min(100, (Math.min(n, goal) / slots) * 100) : 0}%`, background: fill }} />
              {n > goal && <span style={{ position: 'absolute', top: 0, bottom: 0, left: `${(goal / slots) * 100}%`, right: 0, background: TARGET_BAR.over }} />}
            </span>
          )}
      </div>
    </div>
  );
}

function formatQty(n) {
  if (!n) return '';
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(2).replace(/\.?0+$/, '');
}

const CATEGORIES = [
  { key: 'breakfast', label: 'Breakfast' },
  { key: 'lunch-dinner', label: 'Lunch & Dinner' },
  { key: 'snacks', label: 'Snacks' },
  { key: 'desserts', label: 'Desserts' },
  { key: 'drinks', label: 'Drinks' },
];

const MAIN_CATS = CATEGORIES.filter(c => c.key === 'breakfast');
const SIDE_CATS = CATEGORIES.filter(c => c.key === 'snacks' || c.key === 'desserts' || c.key === 'drinks');

function ShopPreview({ shopItems, onClear }) {
  const [showMeals, setShowMeals] = useState(false);
  return (
    <div className={styles.shopBox}>
      <div className={styles.shopHeader}>
        <h3 className={styles.shopHeading}>Shopping List</h3>
        <div className={styles.shopActions}>
          <button
            className={`${styles.shopToggleBtn}${showMeals ? ` ${styles.shopToggleBtnActive}` : ''}`}
            onClick={() => setShowMeals(v => !v)}
          >
            {showMeals ? 'Hide Meals' : 'Show Meals'}
          </button>
          <button className={styles.clearBtn} onClick={onClear}>Clear</button>
        </div>
      </div>
      <table className={styles.shopTable}>
        <thead>
          <tr>
            <th>Qty</th>
            <th>Measure</th>
            <th>Ingredient</th>
            {showMeals && <th>Used In</th>}
          </tr>
        </thead>
        <tbody>
          {shopItems.map((item, i) => (
            <tr key={i}>
              <td>{formatQty(item.quantity)}</td>
              <td>{item.measurement}</td>
              <td>{item.ingredient}</td>
              {showMeals && (
                <td className={styles.shopMealCell}>{item.recipes.join(', ')}</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function getSeason() {
  const m = new Date().getMonth();
  if (m >= 2 && m <= 4) return 'spring';
  if (m >= 5 && m <= 7) return 'summer';
  if (m >= 8 && m <= 10) return 'fall';
  return 'winter';
}

const SEASON_THEME = {
  spring: { bg: '#f0fdf4', border: '#86efac', title: '#166534', text: '#15803d', chipBg: '#dcfce7', chipText: '#166534', emoji: '🌱', label: 'Spring Produce' },
  summer: { bg: '#fefce8', border: '#fde047', title: '#854d0e', text: '#a16207', chipBg: '#fef9c3', chipText: '#854d0e', emoji: '☀️', label: 'Summer Produce' },
  fall:   { bg: '#fff7ed', border: '#fdba74', title: '#9a3412', text: '#c2410c', chipBg: '#ffedd5', chipText: '#9a3412', emoji: '🍂', label: 'Fall Harvest' },
  winter: { bg: '#eff6ff', border: '#93c5fd', title: '#1e3a5f', text: '#2563eb', chipBg: '#dbeafe', chipText: '#1e3a5f', emoji: '❄️', label: 'Winter Produce' },
};

const SEASON_FALLBACK = {
  spring: ['Asparagus', 'Peas', 'Artichokes', 'Radishes', 'Strawberries', 'Rhubarb', 'Spinach', 'Fava Beans', 'Arugula', 'Green Onions', 'Mint', 'Leeks'],
  summer: ['Tomatoes', 'Corn', 'Peaches', 'Zucchini', 'Blueberries', 'Watermelon', 'Basil', 'Bell Peppers', 'Cucumbers', 'Cherries', 'Eggplant', 'Mangoes'],
  fall:   ['Pumpkin', 'Butternut Squash', 'Apples', 'Sweet Potatoes', 'Cranberries', 'Pears', 'Brussels Sprouts', 'Figs', 'Pomegranate', 'Sage', 'Parsnips', 'Beets'],
  winter: ['Citrus', 'Kale', 'Cauliflower', 'Turnips', 'Clementines', 'Persimmons', 'Rutabaga', 'Collard Greens', 'Grapefruit', 'Blood Oranges', 'Cabbage', 'Leeks'],
};

const REGION_OPTIONS = [
  { key: 'northeast', label: 'Northeast' },
  { key: 'southeast', label: 'Southeast' },
  { key: 'midwest', label: 'Midwest' },
  { key: 'southwest', label: 'Southwest' },
  { key: 'west_coast', label: 'West Coast' },
  { key: 'pacific_northwest', label: 'Pacific Northwest' },
];

function SeasonalTicker({ onClick }) {
  const season = getSeason();
  const theme = SEASON_THEME[season];
  const region = useMemo(() => {
    try {
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      return locationToRegion(stats.location) || 'northeast';
    } catch { return 'northeast'; }
  }, []);
  const month = new Date().getMonth() + 1; // 1-indexed to match seasonal data
  const items = useMemo(() => {
    const seasonal = getSeasonalIngredients(region, month);
    if (seasonal.size > 0) return [...seasonal].slice(0, 20);
    return SEASON_FALLBACK[season] || [];
  }, [region, month, season]);

  if (items.length === 0) return null;

  // Very wide spacing so duplicates are never visible at the same time
  const separator = '\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0·\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0';
  const tickerText = items.join(separator);
  return (
    <div className={styles.seasonalTicker}>
      <button
        className={styles.seasonalTickerLabel}
        style={{ background: theme.chipBg, color: theme.chipText, border: 'none', cursor: onClick ? 'pointer' : 'default', fontFamily: 'inherit' }}
        onClick={onClick}
      >
        {theme.emoji} In Season
      </button>
      <div className={styles.seasonalTickerTrack}>
        <div className={styles.seasonalTickerScroll}>
          <span>{tickerText}</span>
          <span>{tickerText}</span>
        </div>
      </div>
    </div>
  );
}

function SeasonalSidebar() {
  const season = getSeason();
  const theme = SEASON_THEME[season];
  const [selectedRegion, setSelectedRegion] = useState(() => {
    const loc = localStorage.getItem('sunday-user-location');
    return locationToRegion(loc) || 'northeast';
  });
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef(null);

  useEffect(() => {
    function handleClick(e) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) setDropdownOpen(false);
    }
    if (dropdownOpen) document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [dropdownOpen]);

  function changeRegion(key) {
    setSelectedRegion(key);
    localStorage.setItem('sunday-user-location', key);
    setDropdownOpen(false);
  }

  const month = new Date().getMonth() + 1;
  const seasonalSet = getSeasonalIngredients(selectedRegion, month);
  let items = [...seasonalSet].slice(0, 14).map(s => s.charAt(0).toUpperCase() + s.slice(1));
  if (items.length === 0) items = SEASON_FALLBACK[season];
  const regionLabel = REGION_OPTIONS.find(r => r.key === selectedRegion)?.label || 'Northeast';

  // Use JS scroll listener to manually position — immune to all CSS containing block issues
  const sidebarRef = useRef(null);
  useEffect(() => {
    function position() {
      if (!sidebarRef.current) return;
      sidebarRef.current.style.top = (window.scrollY + 75) + 'px';
    }
    position();
    window.addEventListener('scroll', position, { passive: true });
    return () => window.removeEventListener('scroll', position);
  }, []);

  return (
    <div ref={sidebarRef} style={{ position: 'absolute', right: '16px', top: '75px', width: '230px', zIndex: 5 }}>
      <div ref={dropdownRef} style={{ position: 'relative', marginBottom: '0.4rem' }}>
        <button
          onClick={() => setDropdownOpen(p => !p)}
          style={{
            width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '0.35rem 0.65rem', background: 'rgba(232, 213, 176, 0.6)', border: '1px solid rgba(200, 176, 128, 0.4)',
            borderRadius: '8px', cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.75rem', fontWeight: 700, color: '#5C3D1A',
          }}
        >
          <span>📍 {regionLabel}</span>
          <span style={{ fontSize: '0.6rem', marginLeft: '0.3rem' }}>{dropdownOpen ? '▲' : '▼'}</span>
        </button>
        {dropdownOpen && (
          <div style={{
            position: 'absolute', top: '100%', left: 0, right: 0, marginTop: '2px',
            background: '#fff', border: '1px solid #CEDAE5', borderRadius: '8px',
            boxShadow: '0 4px 12px rgba(0,0,0,0.1)', zIndex: 10, overflow: 'hidden',
          }}>
            {REGION_OPTIONS.map(r => (
              <button
                key={r.key}
                onClick={() => changeRegion(r.key)}
                style={{
                  display: 'block', width: '100%', padding: '0.4rem 0.65rem', border: 'none',
                  background: r.key === selectedRegion ? '#EBF2F9' : '#fff', textAlign: 'left',
                  fontSize: '0.75rem', fontWeight: r.key === selectedRegion ? 700 : 500,
                  color: r.key === selectedRegion ? '#3B6B9C' : '#4A5B6E',
                  cursor: 'pointer', fontFamily: 'inherit',
                }}
                onMouseEnter={e => { if (r.key !== selectedRegion) e.target.style.background = '#F8FAFC'; }}
                onMouseLeave={e => { if (r.key !== selectedRegion) e.target.style.background = '#fff'; }}
              >
                {r.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className={styles.seasonalSidebar}>
        <div className={styles.seasonalHeader}>
          {theme.emoji} {theme.label}
        </div>
        <div className={styles.seasonalSub}>What's fresh right now</div>
        <div className={styles.seasonalDivider} />
        <div className={styles.seasonalChips}>
          {items.map(item => (
            <span key={item} className={styles.seasonalChip}>
              {item}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export function RecipeList({
  recipes,
  onSelect,
  onAdd,
  onImport,
  weeklyPlan,
  weeklyServings = {},
  sharedFromFriends = [],
  onSelectShared,
  onAddToWeek,
  onRemoveFromWeek,
  onClearWeek,
  onUpdateWeeklyServings,
  onCategoryChange,
  getRecipe,
  onSaveToHistory,
  onAddRecipe,
  onDelete,
  onUpdateRecipe,
  isNewUser,
  onSeasonalGuide,
}) {
  const { user } = useAuth();
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [dragOverTarget, setDragOverTarget] = useState(null);
  const [showCommon, setShowCommon] = useState(true);
  const [showRare, setShowRare] = useState(false);
  const [showToTry, setShowToTry] = useState(false);
  const [showRetired, setShowRetired] = useState(false);
  const [filterSearchQuery, setFilterSearchQuery] = useState('');
  const [hiddenCategories, setHiddenCategories] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('sunday-hidden-categories') || '[]')); } catch { return new Set(); }
  });
  const ALL_CAT_KEYS = ['breakfast', 'lunch-dinner', 'snacks', 'desserts', 'drinks'];
  const columnsRef = useRef(null);

  // Custom widgets inside the grid — per-user
  const CUSTOM_WIDGETS_KEY = user ? `sunday-custom-grid-widgets-${user.uid}` : 'sunday-custom-grid-widgets';
  const [customGridWidgets, setCustomGridWidgets] = useState(() => {
    try { return JSON.parse(localStorage.getItem(user ? `sunday-custom-grid-widgets-${user.uid}` : 'sunday-custom-grid-widgets')) || []; } catch { return []; }
  });
  const [addingGridWidget, setAddingGridWidget] = useState(false);
  const [newGridWidgetName, setNewGridWidgetName] = useState('');

  const FALLBACK_CAT_LAYOUT = [
    { i: 'breakfast', x: 0, y: 0, w: 4, h: 20 },
    { i: 'lunch-dinner', x: 4, y: 0, w: 8, h: 20 },
    { i: 'snacks', x: 0, y: 20, w: 4, h: 16 },
    { i: 'desserts', x: 4, y: 20, w: 4, h: 16 },
    { i: 'drinks', x: 8, y: 20, w: 4, h: 16 },
  ];

  const [adminDefaultLayout, setAdminDefaultLayout] = useState(null);

  // Load admin's default layout from Firestore
  useEffect(() => {
    // users/{admin}/data/appDefaults — a signed-in client can read this one
    // small doc instead of the admin's entire user document.
    loadAppDefaults(ADMIN_UID).then(d => {
      if (d?.catLayout) setAdminDefaultLayout(d.catLayout);
    }).catch(() => {});
  }, []);

  const DEFAULT_CAT_LAYOUT = adminDefaultLayout || FALLBACK_CAT_LAYOUT;

  const [catLayout, setCatLayout] = useState(() => {
    try { return JSON.parse(localStorage.getItem('sunday-cat-layout')) || FALLBACK_CAT_LAYOUT; } catch { return FALLBACK_CAT_LAYOUT; }
  });

  // Load user's saved layout from Firestore on mount
  useEffect(() => {
    if (!user) return;
    loadUserData(user.uid).then(data => {
      // Weighting set on another device wins over this browser's copy.
      if (data?.suggestWeights) {
        const clean = normalizeSuggestWeights(data.suggestWeights);
        setSuggestWeights(clean);
        try { localStorage.setItem(SUGGEST_WEIGHTS_KEY, JSON.stringify(clean)); } catch { /* quota */ }
      }
      // Skips are cross-device (the phone's long-press writes them too).
      setSuggestSkips(normalizeSuggestSkips(data?.suggestSkips));
      setSuggestRequeues(normalizeSuggestRequeues(data?.suggestRequeues));
      setMealVoteSettings(normalizeMealVoteSettings(data?.mealVoteSettings));
      if (data?.catLayout) {
        setCatLayout(data.catLayout);
        localStorage.setItem('sunday-cat-layout', JSON.stringify(data.catLayout));
      } else if (adminDefaultLayout && !localStorage.getItem('sunday-cat-layout')) {
        setCatLayout(adminDefaultLayout);
      }
    }).catch(() => {});
  }, [user, adminDefaultLayout]);

  // Bumps every time plan history / daily log changes locally or via cloud
  // sync. Fed into the suggestions useMemo so its localStorage reads of
  // sunday-plan-history and sunday-daily-log refresh, instead of holding
  // a stale snapshot from first render.
  const [historyTick, setHistoryTick] = useState(0);
  // The weekly meal vote email (utils/mealVote.js): its settings, and whether
  // the settings dialog is open.
  const [mealVoteSettings, setMealVoteSettings] = useState(() => normalizeMealVoteSettings(null));
  const [mealVoteSettingsOpen, setMealVoteSettingsOpen] = useState(false);
  // The suggestion whose scoring is being shown ("why is this suggested?").
  const [whySuggested, setWhySuggested] = useState(null);
  // Suggested Meals skipped for a week or a month, synced as `suggestSkips` with the
  // mobile app. Loaded with the rest of the user doc above.
  const [suggestSkips, setSuggestSkips] = useState({});
  // `forMonth` → one calendar month instead of a week.
  function skipSuggestion(recipeId, forMonth = false) {
    setSuggestSkips(prev => {
      const next = forMonth ? skipRecipeForMonth(prev, recipeId) : skipRecipe(prev, recipeId);
      if (user?.uid) saveField(user.uid, 'suggestSkips', next);
      return next;
    });
  }
  // "Back of the line": synced as `suggestRequeues`. Scoring counts the day
  // it was sent back as the last time the meal (and its key ingredients) was
  // eaten, so it drops to the bottom and climbs back like a meal just had.
  const [suggestRequeues, setSuggestRequeues] = useState({});
  function requeueSuggestion(recipeId) {
    setSuggestRequeues(prev => {
      const next = requeueRecipe(prev, recipeId);
      if (user?.uid) saveField(user.uid, 'suggestRequeues', next);
      return next;
    });
  }
  // Hold down (touch) or right-click on a suggested meal opens this menu:
  // { item, x, y } in viewport coordinates.
  const [suggestMenu, setSuggestMenu] = useState(null);
  // `fired` marks that a hold just opened the menu, so the click the browser
  // sends when that finger lifts (onto the name or the menu backdrop) is
  // swallowed instead of opening the recipe or closing the menu. Any new
  // pointerdown clears it — whatever click follows belongs to the new gesture.
  const longPressRef = useRef({ timer: null, fired: false, pointerType: 'mouse' });
  function suggestRowHandlers(item) {
    const clear = () => { clearTimeout(longPressRef.current.timer); longPressRef.current.timer = null; };
    return {
      onContextMenu: (e) => {
        e.preventDefault();
        clear();
        // A right-click is followed by no click; a touch hold (Android fires
        // contextmenu for it) is.
        longPressRef.current.fired = longPressRef.current.pointerType !== 'mouse';
        setSuggestMenu({ item, x: e.clientX, y: e.clientY });
      },
      onPointerDown: (e) => {
        longPressRef.current.fired = false;
        longPressRef.current.pointerType = e.pointerType;
        if (e.pointerType === 'mouse') return; // mouse gets the right-click
        const { clientX: x, clientY: y } = e;
        clear();
        longPressRef.current.timer = setTimeout(() => {
          longPressRef.current.fired = true;
          setSuggestMenu({ item, x, y });
        }, 500);
      },
      onPointerUp: clear,
      onPointerLeave: clear,
      onPointerCancel: clear,
      onPointerMove: (e) => { if (e.pointerType !== 'mouse' && (Math.abs(e.movementX) > 4 || Math.abs(e.movementY) > 4)) clear(); },
    };
  }
  // A click that ends a long press shouldn't also open the recipe.
  function swallowLongPressClick() {
    if (!longPressRef.current.fired) return false;
    longPressRef.current.fired = false;
    return true;
  }
  // The column whose ORDER is being explained: 'breakfast' | 'lunch'. Held as
  // a key rather than a snapshot of rows, so re-weighting from inside the
  // panel re-ranks the list you are looking at.
  const [whyColumn, setWhyColumn] = useState(null);

  // Pull the daily log subcollection on mount, the way Shopping List does.
  //
  // "Last cooked" — the biggest term in the Suggested Meals score — is read
  // from localStorage, but only Track Meals and Shopping List ever refresh that
  // copy from Firestore. So a meal logged on the phone, or in another browser,
  // was invisible here: the recipe looked NEVER COOKED (9999 days), which is
  // the top of the list. That is how a meal cooked last week came back as the
  // next thing to try.
  useEffect(() => {
    if (!user?.uid) return;
    let cancelled = false;
    loadDailyLogFromFirestore(user.uid).then(remote => {
      if (cancelled || !remote) return;
      try {
        const localRaw = localStorage.getItem('sunday-daily-log');
        const local = localRaw ? JSON.parse(localRaw) : {};
        // Merge per date, keeping whichever side holds more entries — the same
        // rule Shopping List uses, so neither copy can delete the other's.
        const merged = { ...remote };
        for (const date of Object.keys(local)) {
          const localEntries = local[date]?.entries || [];
          const remoteEntries = merged[date]?.entries || [];
          if (localEntries.length >= remoteEntries.length) merged[date] = local[date];
        }
        localStorage.setItem('sunday-daily-log', JSON.stringify(merged));
      } catch { /* a stale local copy is better than none */ }
      // Recompute the suggestions against what just arrived.
      setHistoryTick(t => t + 1);
    }).catch(() => { /* offline: keep whatever is cached */ });
    return () => { cancelled = true; };
  }, [user?.uid]);

  // Sync layout and custom widgets from Firestore when another device changes it
  useEffect(() => {
    const handleSync = () => {
      try {
        const saved = localStorage.getItem('sunday-cat-layout');
        if (saved) setCatLayout(JSON.parse(saved));
      } catch {}
      try {
        const saved = localStorage.getItem(CUSTOM_WIDGETS_KEY);
        if (saved) setCustomGridWidgets(JSON.parse(saved));
      } catch {}
      setHistoryTick(t => t + 1);
    };
    window.addEventListener('firestore-sync', handleSync);
    return () => window.removeEventListener('firestore-sync', handleSync);
  }, []);


  const handleCatLayoutChange = (newLayout) => {
    const clean = newLayout
      .filter(item => ALL_CAT_KEYS.includes(item.i) || customWidgetIds.has(item.i))
      .map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
    setCatLayout(clean);
    localStorage.setItem('sunday-cat-layout', JSON.stringify(clean));
    if (user) {
      saveField(user.uid, 'catLayout', clean);
    }
    if (!!ADMIN_UID && user?.uid === ADMIN_UID) {
      saveAppDefault(user.uid, 'catLayout', clean);
    }
  };

  const visibleCats = ALL_CAT_KEYS.filter(k => !hiddenCategories.has(k));
  const allGridKeys = [...visibleCats, ...customGridWidgets.map(w => w.id)];
  const visibleLayout = (() => {
    const existing = catLayout.filter(l => allGridKeys.includes(l.i));
    const existingIds = new Set(existing.map(l => l.i));
    // Add default layout entries for custom widgets not yet in catLayout
    const maxY = existing.reduce((m, l) => Math.max(m, l.y + l.h), 0);
    let extraY = maxY;
    for (const cw of customGridWidgets) {
      if (!existingIds.has(cw.id)) {
        existing.push({ i: cw.id, x: 0, y: extraY, w: 4, h: 16 });
        extraY += 16;
      }
    }
    return existing;
  })();
  const toggleCategory = (key) => {
    setHiddenCategories(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      const arr = [...next];
      localStorage.setItem('sunday-hidden-categories', JSON.stringify(arr));
      if (user) saveField(user.uid, 'hiddenCategories', arr);
      return next;
    });
  };
  function saveCustomGridWidgets(widgets) {
    localStorage.setItem(CUSTOM_WIDGETS_KEY, JSON.stringify(widgets));
    if (user) saveField(user.uid, 'customGridWidgets', widgets);
  }

  function addGridWidget() {
    const name = newGridWidgetName.trim();
    if (!name) return;
    const id = 'cw_' + Date.now();
    const widget = { id, label: name, content: '' };
    const nextWidgets = [...customGridWidgets, widget];
    setCustomGridWidgets(nextWidgets);
    saveCustomGridWidgets(nextWidgets);
    // Add layout entry for the new widget — place below existing items
    const maxY = catLayout.reduce((m, l) => Math.max(m, l.y + l.h), 0);
    const newLayoutEntry = { i: id, x: 0, y: maxY, w: 4, h: 16 };
    const nextLayout = [...catLayout, newLayoutEntry];
    setCatLayout(nextLayout);
    localStorage.setItem('sunday-cat-layout', JSON.stringify(nextLayout));
    if (user) saveField(user.uid, 'catLayout', nextLayout);
    setNewGridWidgetName('');
    setAddingGridWidget(false);
  }

  function updateGridWidgetContent(id, content) {
    const next = customGridWidgets.map(w => w.id === id ? { ...w, content } : w);
    setCustomGridWidgets(next);
    saveCustomGridWidgets(next);
  }

  function renameGridWidget(id, newLabel) {
    const next = customGridWidgets.map(w => w.id === id ? { ...w, label: newLabel } : w);
    setCustomGridWidgets(next);
    saveCustomGridWidgets(next);
  }

  const [renamingWidgetId, setRenamingWidgetId] = useState(null);
  const [renameValue, setRenameValue] = useState('');

  function removeGridWidget(id) {
    const nextWidgets = customGridWidgets.filter(w => w.id !== id);
    setCustomGridWidgets(nextWidgets);
    saveCustomGridWidgets(nextWidgets);
    const nextLayout = catLayout.filter(l => l.i !== id);
    setCatLayout(nextLayout);
    localStorage.setItem('sunday-cat-layout', JSON.stringify(nextLayout));
    if (user) saveField(user.uid, 'catLayout', nextLayout);
  }

  const customWidgetIds = new Set(customGridWidgets.map(w => w.id));

  const [checkedTypes, setCheckedTypes] = useState(new Set());
  const [checkedCategories, setCheckedCategories] = useState(new Set());
  const [checkedCuisines, setCheckedCuisines] = useState(new Set());
  const [checkedTags, setCheckedTags] = useState(new Set());
  const [checkedSources, setCheckedSources] = useState(new Set());
  const [mealFilterOpen, setMealFilterOpen] = useState(false);
  const mealFilterRef = useRef(null);
  const [showSaved, setShowSaved] = useState(false);
  const [quickTitle, setQuickTitle] = useState('');
  const [quickCategory, setQuickCategory] = useState('lunch-dinner');
  const [importSearch, setImportSearch] = useState('');
  const [editMode, setEditMode] = useState(false);
  const [manageMode, setManageMode] = useState(false);
  const [manageSelected, setManageSelected] = useState(new Set());
  const [manageFriends, setManageFriends] = useState(null);
  const [manageStatus, setManageStatus] = useState('');
  const [cookbookName, setCookbookName] = useState('');
  const [showCookbookInput, setShowCookbookInput] = useState(false);
  // Legacy compat
  const shareMode = manageMode;
  const shareSelected = manageSelected;
  const setShareSelected = setManageSelected;
  const [searchQuery, setSearchQuery] = useState('');
  // Order within each column: A–Z by default, or by meal-goal stars when the
  // user asks for it. Session-only on purpose — sorting by score is something
  // you do while deciding what to cook, not a setting you keep.
  const [sortByRating, setSortByRating] = useState(false);
  // Predictive dropdown under the search box — shown while the field is focused
  // and there's a query. Clicking a suggestion opens that recipe.
  const [searchFocused, setSearchFocused] = useState(false);
  const [discoverOpen, setDiscoverOpen] = useState(true);
  const [showDiscoverTip, setShowDiscoverTip] = useState(false);
  const [friendsWithAccess, setFriendsWithAccess] = useState([]);
  const [selectedFriend, setSelectedFriend] = useState('');
  const [friendRecipes, setFriendRecipes] = useState([]);
  const [friendRecipesLoading, setFriendRecipesLoading] = useState(false);
  const [pendingShares, setPendingShares] = useState([]);
  const [weekMenuOpen, setWeekMenuOpen] = useState(true);
  const [suggestOpen, setSuggestOpen] = useState(true);
  const [aiEnabled, setAiEnabled] = useState(() => localStorage.getItem('sunday-ai-meals-enabled') !== 'false');
  // When on, recipes marked "To Try" are included in Suggested Meals even if
  // the main list's "To Try" frequency filter is off. Persisted like aiEnabled.
  const [includeToTry, setIncludeToTry] = useState(() => localStorage.getItem('sunday-suggest-include-totry') === 'true');
  // What each term of the suggestion score is worth, editable from the "why?"
  // panel. Synced so the phone can follow the same weighting later.
  const [suggestWeights, setSuggestWeights] = useState(loadSuggestWeights);

  function updateSuggestWeights(next) {
    const clean = normalizeSuggestWeights(next);
    setSuggestWeights(clean);
    try { localStorage.setItem(SUGGEST_WEIGHTS_KEY, JSON.stringify(clean)); } catch { /* quota */ }
    if (user?.uid) saveField(user.uid, 'suggestWeights', clean);
  }
  const [aiMeals, setAiMeals] = useState([]);
  const [aiPreview, setAiPreview] = useState(null);
  const [aiSkipping, setAiSkipping] = useState(null); // null or category string being loaded
  const skippedTitlesRef = useRef([]);

  function skipAiMeal(mealToSkip) {
    skippedTitlesRef.current.push(mealToSkip.title);
    setAiMeals(prev => prev.filter(p => p.title !== mealToSkip.title));
    // Fetch a replacement
    const skipCategory = mealToSkip.category || mealToSkip._category || 'lunch-dinner';
    setAiSkipping(skipCategory);
    const cuisineCounts = {};
    for (const r of recipes) {
      const c = r.cuisine || detectCuisine(r.title, r.ingredients);
      cuisineCounts[c] = (cuisineCounts[c] || 0) + 1;
    }
    const topCuisines = Object.entries(cuisineCounts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c]) => c);
    const ingCounts = {};
    for (const r of recipes) for (const ing of r.ingredients || []) {
      const k = (ing.ingredient || '').toLowerCase();
      if (k) ingCounts[k] = (ingCounts[k] || 0) + 1;
    }
    const topIngredients = Object.entries(ingCounts).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([i]) => i);
    const recentRecipes = [...recipes.slice(0, 10).map(r => r.title), ...skippedTitlesRef.current];
    fetch('/api/recommend-meals', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topCuisines, topIngredients, recentRecipes }),
    }).then(r => r.json()).then(data => {
      if (data.recipes) {
        // Find a replacement that isn't already shown or skipped
        const existingTitles = new Set([...aiMeals.map(m => m.title), ...skippedTitlesRef.current]);
        const targetCat = mealToSkip.category || mealToSkip._category;
        const replacement = data.recipes.find(m => !existingTitles.has(m.title) && (m.category === targetCat || (!targetCat && m.category !== 'breakfast')));
        if (replacement) {
          if (!replacement.category) replacement.category = targetCat || 'lunch-dinner';
          setAiMeals(prev => [...prev, replacement]);
        }
      }
    }).catch(() => {}).finally(() => setAiSkipping(null));
  }
  const [aiMealsLoading, setAiMealsLoading] = useState(false);
  const aiMealsFetched = useRef(false);
  const [suggestColsOpen, setSuggestColsOpen] = useState(false);
  const [suggestCols, setSuggestCols] = useState({ overdue: true, seasonal: true });
  const [myRecipesOpen, setMyRecipesOpen] = useState(true);
  const [lastAdded, setLastAdded] = useState(null);
  // Bumped whenever syncMealImages finishes loading from Firestore. Used
  // purely as a re-render trigger so the "This Week's Meals" thumbnails
  // pick up images that landed in the cache after our initial render.
  const [, setImageCacheVersion] = useState(0);
  useEffect(() => {
    const bump = () => setImageCacheVersion(v => v + 1);
    window.addEventListener('meal-images-synced', bump);
    return () => window.removeEventListener('meal-images-synced', bump);
  }, []);
  // Say out loud when the photos didn't load. Missing thumbnails otherwise look
  // identical whether the read was denied, timed out, or simply never ran —
  // which is why this has been guessed at more than once instead of read off
  // the screen. Only appears when something is actually wrong.
  const [imageReport, setImageReport] = useState(null);
  useEffect(() => {
    const check = () => setImageReport(getMealImageSyncReport());
    check();
    window.addEventListener('meal-images-synced', check);
    // The failure cases dispatch nothing, so poll briefly after mount to catch
    // "never ran" and "failed before the first page" as well.
    const t = setInterval(check, 2000);
    const stop = setTimeout(() => clearInterval(t), 30000);
    return () => {
      window.removeEventListener('meal-images-synced', check);
      clearInterval(t);
      clearTimeout(stop);
    };
  }, []);
  const [weeklyGoals, setWeeklyGoals] = useState(() => {
    try {
      const data = localStorage.getItem(WEEKLY_GOALS_KEY);
      return data ? JSON.parse(data) : { breakfast: 7, lunchDinner: 7 };
    } catch { return { breakfast: 7, lunchDinner: 7 }; }
  });
  const [editingGoals, setEditingGoals] = useState(false);
  const [weekGearOpen, setWeekGearOpen] = useState(false);
  const [shopSelection, setShopSelection] = useState(() => {
    try {
      const data = localStorage.getItem(SHOP_KEY);
      return data ? new Set(JSON.parse(data)) : new Set();
    } catch { return new Set(); }
  });

  function getPlannedServings(recipe) {
    return weeklyServings[recipe.id] ?? (parseInt(recipe.servings) || 1);
  }

  // Load friends who have shared recipe access with you
  useEffect(() => {
    if (!user) return;
    loadFriends(user.uid).then(friends => {
      setFriendsWithAccess(friends.filter(f => f.hasGrantedAccess));
    }).catch(() => {});
    getPendingSharedRecipes(user.uid).then(shares => {
      setPendingShares(shares);
    }).catch(() => {});
  }, [user?.uid]);

  // Load selected friend's recipes
  useEffect(() => {
    if (!selectedFriend) { setFriendRecipes([]); return; }
    setFriendRecipesLoading(true);
    loadFriendRecipes(selectedFriend).then(data => {
      const existing = new Set(recipes.map(r => (r.title || '').toLowerCase()));
      setFriendRecipes(
        (data.recipes || [])
          .filter(r => r.title && (r.frequency || 'common') !== 'retired')
          .map(r => ({ ...r, alreadyHave: existing.has(r.title.toLowerCase()) }))
          .sort((a, b) => (a.title || '').localeCompare(b.title || ''))
      );
    }).catch(() => setFriendRecipes([])).finally(() => setFriendRecipesLoading(false));
  }, [selectedFriend, recipes]);

  const importFileRef = useRef(null);
  const scrolledRef = useRef(false);
  useEffect(() => {
    if (isNewUser && !scrolledRef.current) {
      scrolledRef.current = true;
      setTimeout(() => {
        const el = document.getElementById('weekly-menu');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
    }
  }, [isNewUser]);

  const [showAddTip, setShowAddTip] = useState(false);

  useEffect(() => {
    if (recipes.length === 0) {
      const timer = setTimeout(() => setShowAddTip(true), 600);
      return () => clearTimeout(timer);
    } else {
      setShowAddTip(false);
    }
  }, [recipes.length]);

  useEffect(() => {
    if (!mealFilterOpen) return;
    function handleClick(e) {
      if (mealFilterRef.current && !mealFilterRef.current.contains(e.target)) {
        setMealFilterOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [mealFilterOpen]);

  function updateWeeklyGoal(key, value) {
    const num = parseInt(value) || 0;
    setWeeklyGoals(prev => {
      const next = { ...prev, [key]: num };
      localStorage.setItem(WEEKLY_GOALS_KEY, JSON.stringify(next));
      return next;
    });
  }

  function toggleShopRecipe(id) {
    setShopSelection(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      const arr = [...next];
      try { localStorage.setItem(SHOP_KEY, JSON.stringify(arr)); } catch {}
      if (user) saveField(user.uid, 'shoppingSelection', arr);
      return next;
    });
  }

  function handleSaveClick() {
    onSaveToHistory();
    setShowSaved(true);
    setTimeout(() => setShowSaved(false), 3000);
  }

  function handleAddToWeekWithPulse(id) {
    onAddToWeek(id);
    setLastAdded(id);
    setTimeout(() => setLastAdded(null), 600);
  }

  async function handleImport() {
    setImporting(true);
    setImportResult(null);
    try {
      const starterRecipes = await loadStarterRecipes();
      const existingTitles = new Set(recipes.map(r => r.title.toLowerCase()));
      const newCount = starterRecipes.filter(r => !existingTitles.has(r.title.toLowerCase())).length;
      onImport(starterRecipes);
      setImportResult(`Imported ${newCount} new recipe${newCount !== 1 ? 's' : ''} (${starterRecipes.length - newCount} already existed)`);
    } catch (err) {
      setImportResult('Import failed: ' + err.message);
    } finally {
      setImporting(false);
    }
  }

  function handleImportCSV(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const result = importFromCSV(event.target.result);
        alert(`Imported ${result.newRecipes} new recipe${result.newRecipes !== 1 ? 's' : ''} (${result.totalRecipes - result.newRecipes} already existed). Reloading...`);
        window.location.reload();
      } catch (err) {
        alert('Import failed: ' + err.message);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  // Collect all preset meal types + any custom ones from recipes
  const PRESET_TYPES = ['meat', 'pescatarian', 'vegan', 'vegetarian'];
  const customTypes = recipes.map(r => r.mealType).filter(Boolean)
    .filter(t => !PRESET_TYPES.includes(t.toLowerCase()));
  const mealTypes = [...new Set([...PRESET_TYPES, ...customTypes])].sort();

  const cuisineList = [...new Set(recipes.map(r => r.cuisine).filter(Boolean))].sort();

  // Filter by frequency, meal type, cuisine, and search query, then group by category.
  // When a search is active, recipes that match the search title but are hidden
  // by the other filters are still shown — dimmed (their ids go in `dimmedIds`) —
  // so a search hit isn't silently swallowed by a filter. They stay clickable.
  const weekSet = new Set(weeklyPlan);
  const searchQ = searchQuery.trim().toLowerCase();
  const searchActive = !!searchQ;

  // Predictive suggestions for the search box: meal-name matches first (names
  // starting with the query above mid-word hits), then meals that only match
  // through an ingredient — each labelled with the ingredient that matched.
  const recipeSuggestions = searchActive ? searchSuggestions(recipes, searchQ) : [];

  // ── meal-goal star ratings ───────────────────────────────────────────────
  //
  // One star per goal the recipe meets, out of the goals set on the Design a
  // Meal page. Scored off nutrition the app has already computed (the
  // per-serving macros persisted on the recipe, or the local nutrition cache),
  // so rating the whole collection costs no lookups — a recipe whose nutrition
  // has never been computed simply has no stars.
  const goalProfile = useMemo(() => activeProfile(loadMealGoals()), []);
  const goalRatings = useMemo(
    () => rateRecipes(goalProfile, recipes, readNutritionCache()),
    [goalProfile, recipes],
  );
  const anyGoalRatings = Object.keys(goalRatings).length > 0;
  // Within a column, either A–Z (the default) or best-scoring first.
  const recipeSort = (a, b) => (
    sortByRating ? compareByRating(goalRatings, a, b) : (a.title || '').localeCompare(b.title || '')
  );

  const passesFilters = (r) => {
    const freq = recipeFrequency(r);
    if (freq === 'retired') { if (!showRetired) return false; }
    else if (freq === 'rare') { if (!showRare) return false; }
    else if (freq === 'toTry') { if (!showToTry) return false; }
    else { if (!showCommon) return false; }
    if (checkedTypes.size > 0 && !checkedTypes.has(r.mealType || '')) return false;
    if (checkedCategories.size > 0 && !checkedCategories.has(r.category || 'lunch-dinner')) return false;
    if (checkedCuisines.size > 0 && !checkedCuisines.has(r.cuisine || '')) return false;
    if (checkedTags.size > 0) {
      const tagOk = recipeMatchesTags(r, checkedTags)
        || (r.customTags?.length > 0 && r.customTags.some(t => checkedTags.has('custom:' + t)));
      if (!tagOk) return false;
    }
    if (checkedSources.size > 0 && !checkedSources.has(r.source || 'unknown')) return false;
    return true;
  };

  const dimmedIds = new Set();
  let visible = recipes.filter(r => {
    if (weekSet.has(r.id)) return false; // weekly-plan recipes render in their own section
    if (searchActive && !recipeMatchesSearch(r, searchQ)) return false;
    if (passesFilters(r)) return true;
    // Search hit that a filter would hide → keep it, but mark it dimmed.
    if (searchActive) { dimmedIds.add(r.id); return true; }
    return false;
  });

  const grouped = {};
  for (const cat of CATEGORIES) {
    grouped[cat.key] = [];
  }
  for (const recipe of visible) {
    const key = recipe.category || 'lunch-dinner';
    if (grouped[key]) {
      grouped[key].push(recipe);
    } else if (key === 'snacks-desserts') {
      grouped['snacks'].push(recipe);
    } else {
      grouped['lunch-dinner'].push(recipe);
    }
  }
  for (const cat of CATEGORIES) {
    grouped[cat.key].sort(recipeSort);
  }

  // Weekly plan recipes
  const weeklyRecipes = weeklyPlan
    .map(id => getRecipe(id))
    .filter(Boolean);

  const filteredWeeklyRecipes = weeklyRecipes.filter(r => {
    if (checkedTypes.size > 0 && !checkedTypes.has(r.mealType || '')) return false;
    if (checkedCategories.size > 0 && !checkedCategories.has(r.category || 'lunch-dinner')) return false;
    if (checkedCuisines.size > 0 && !checkedCuisines.has(r.cuisine || '')) return false;
    return true;
  }).sort((a, b) => getRecipeMinShelfDays(a) - getRecipeMinShelfDays(b));

  // Build map: recipeId → days since last eaten (from plan history + daily tracker)
  const lastEatenMap = useMemo(() => {
    const map = {};
    // Plan history
    let history;
    try {
      const data = localStorage.getItem(HISTORY_KEY);
      history = data ? JSON.parse(data) : [];
    } catch { history = []; }
    const byRecent = [...history].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    for (const entry of byRecent) {
      for (const rid of entry.recipeIds) {
        if (!map[rid]) map[rid] = entry.date;
      }
    }
    // Daily tracker (may have more recent dates)
    let dailyLog;
    try {
      const data = localStorage.getItem('sunday-daily-log');
      dailyLog = data ? JSON.parse(data) : {};
    } catch { dailyLog = {}; }
    for (const [dateStr, dayData] of Object.entries(dailyLog)) {
      for (const entry of (dayData.entries || [])) {
        if (entry.type === 'recipe' && entry.recipeId) {
          const existing = map[entry.recipeId];
          if (!existing || dateStr > existing) {
            map[entry.recipeId] = dateStr;
          }
        }
      }
    }
    // Convert dates to days-since
    const result = {};
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    for (const [rid, dateStr] of Object.entries(map)) {
      const then = new Date(dateStr + 'T00:00:00');
      result[rid] = Math.round((now - then) / (1000 * 60 * 60 * 24));
    }
    return result;
  }, [weeklyPlan, recipes]);

  // Aggregated shopping list from selected recipes
  const shopItems = useMemo(() => {
    const selected = weeklyRecipes.filter(r => shopSelection.has(r.id));
    if (selected.length === 0) return [];
    const map = new Map();
    for (const recipe of selected) {
      const baseServings = parseInt(recipe.servings) || 1;
      const plannedServings = getPlannedServings(recipe);
      const scale = plannedServings / baseServings;
      for (const ing of (recipe.ingredients || [])) {
        const name = (ing.ingredient || '').toLowerCase().trim();
        if (!name) continue;
        const meas = (ing.measurement || '').toLowerCase().trim();
        const key = `${name}|||${meas}`;
        const qty = (parseQuantity(ing.quantity) || 0) * scale;
        if (map.has(key)) {
          const entry = map.get(key);
          entry.quantity += qty;
          if (!entry.recipes.includes(recipe.title)) entry.recipes.push(recipe.title);
        } else {
          map.set(key, {
            ingredient: ing.ingredient.trim(),
            measurement: ing.measurement || '',
            quantity: qty,
            recipes: [recipe.title],
          });
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => a.ingredient.localeCompare(b.ingredient));
  }, [weeklyRecipes, shopSelection, weeklyServings]);

  // Drag handlers for category columns
  function handleColumnDragOver(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }

  function handleColumnDrop(e, categoryKey) {
    e.preventDefault();
    setDragOverTarget(null);
    const recipeId = e.dataTransfer.getData('text/plain');
    if (recipeId) {
      onCategoryChange(recipeId, categoryKey);
    }
  }

  // Drag handlers for weekly plan box
  function handleWeekDragOver(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }

  function handleWeekDrop(e) {
    e.preventDefault();
    setDragOverTarget(null);
    const recipeId = e.dataTransfer.getData('text/plain');
    if (recipeId) {
      handleAddToWeekWithPulse(recipeId);
    }
  }

  function handleDragEnter(target) {
    setDragOverTarget(target);
  }

  function handleDragLeave(e, target) {
    if (!e.currentTarget.contains(e.relatedTarget)) {
      if (dragOverTarget === target) setDragOverTarget(null);
    }
  }

  // Discover recipes: admin recipes matching key ingredients not yet in user's collection
  const [adminRecipes, setAdminRecipes] = useState(null);
  const [adminImages, setAdminImages] = useState({});
  const [addedIds, setAddedIds] = useState(() => new Set());

  useEffect(() => {
    let cancelled = false;
    async function fetchAdmin() {
      try {
        const data = await loadUserData(ADMIN_UID);
        if (!cancelled) setAdminRecipes(data?.recipes || []);
        // Load admin meal images for discover thumbnails
        const images = await loadAdminMealImages(ADMIN_UID);
        if (!cancelled) setAdminImages(images);
      } catch (err) {
        console.error('Failed to load admin recipes:', err);
        if (!cancelled) setAdminRecipes([]);
      }
    }
    fetchAdmin();
    return () => { cancelled = true; };
  }, []);

  const discoverRecipes = useMemo(() => {
    if (!adminRecipes) return [];
    const userKeys = getUserKeyIngredients();
    const normKeys = userKeys.map(k => normalize(k));
    const existingTitles = new Set(recipes.map(r => r.title.toLowerCase()));
    return adminRecipes
      .filter(r => {
        if (existingTitles.has(r.title.toLowerCase())) return false;
        if (addedIds.has(r.title.toLowerCase())) return false;
        return normKeys.some(nk => recipeHasIngredient(r, nk));
      })
      .sort((a, b) => {
        const aCount = normKeys.filter(nk => recipeHasIngredient(a, nk)).length;
        const bCount = normKeys.filter(nk => recipeHasIngredient(b, nk)).length;
        return bCount - aCount || a.title.localeCompare(b.title);
      });
  }, [adminRecipes, recipes, addedIds]);

  const importableRecipes = useMemo(() => {
    if (!adminRecipes) return [];
    const existingTitles = new Set(recipes.map(r => r.title.toLowerCase()));
    let available = adminRecipes.map(r => ({
      ...r,
      alreadyOwned: existingTitles.has(r.title.toLowerCase()) || addedIds.has(r.title.toLowerCase()),
    }));
    // Apply frequency filter
    available = available.filter(r => {
      const freq = recipeFrequency(r);
      if (freq === 'retired') return showRetired;
      if (freq === 'rare') return showRare;
      if (freq === 'common') return showCommon;
      return showCommon;
    });
    // Apply meal type filter
    if (checkedTypes.size > 0) {
      available = available.filter(r => checkedTypes.has(r.mealType || ''));
    }
    if (checkedCategories.size > 0) {
      available = available.filter(r => checkedCategories.has(r.category || 'lunch-dinner'));
    }
    if (checkedCuisines.size > 0) {
      available = available.filter(r => checkedCuisines.has(r.cuisine || ''));
    }
    available.sort((a, b) => {
      if (a.alreadyOwned !== b.alreadyOwned) return a.alreadyOwned ? 1 : -1;
      return a.title.localeCompare(b.title);
    });
    if (!importSearch.trim()) return available;
    const q = importSearch.trim().toLowerCase();
    return available.filter(r => r.title.toLowerCase().includes(q));
  }, [adminRecipes, recipes, addedIds, importSearch, showRare, showToTry, showRetired, checkedTypes, checkedCategories, checkedCuisines]);

  const [discoverSelected, setDiscoverSelected] = useState(new Set());

  function toggleDiscoverSelect(recipeTitle) {
    setDiscoverSelected(prev => {
      const next = new Set(prev);
      if (next.has(recipeTitle)) next.delete(recipeTitle);
      else next.add(recipeTitle);
      return next;
    });
  }

  function handleAddDiscoverSelected() {
    const toAdd = importableRecipes.filter(r => discoverSelected.has(r.title));
    for (const recipe of toAdd) {
      handleAddDiscover(recipe);
    }
    setDiscoverSelected(new Set());
  }

  function handleAddDiscover(recipe) {
    const { id: adminRecipeId, createdAt, ...rest } = recipe;
    const newRecipe = onAddRecipe({ ...rest, source: 'discover' });
    setAddedIds(prev => new Set(prev).add(recipe.title.toLowerCase()));

    // Copy the admin's meal image to the user's account
    if (user && ADMIN_UID && adminRecipeId && newRecipe?.id) {
      copyMealImage(ADMIN_UID, adminRecipeId, user.uid, newRecipe.id).catch(() => {});
    }
  }

  // Goal-fit score per recipe (0–100): how close it comes to the active
  // Design a Meal profile (mealRating's `fit`), plus the rating behind it for
  // the meal's "why" popup. Replaced the old macro-% match on 2026-10-17.
  const { scores: macroMatchMap, details: macroMatchDetails } = useMemo(() => {
    const map = {};
    const details = {};
    for (const [id, rating] of Object.entries(goalRatings)) {
      if (rating.fit == null) continue;
      map[id] = rating.fit;
      details[id] = rating;
    }
    return { scores: map, details };
  }, [goalRatings]);

  // Fetch AI meal suggestions (once, on first open)
  useEffect(() => {
    if (!suggestOpen || !aiEnabled || aiMealsFetched.current || recipes.length < 1) return;
    aiMealsFetched.current = true;
    setAiMealsLoading(true);
    const cuisineCounts = {};
    for (const r of recipes) {
      const c = r.cuisine || detectCuisine(r.title, r.ingredients);
      cuisineCounts[c] = (cuisineCounts[c] || 0) + 1;
    }
    const topCuisines = Object.entries(cuisineCounts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c]) => c);
    const ingCounts = {};
    for (const r of recipes) for (const ing of r.ingredients || []) {
      const k = (ing.ingredient || '').toLowerCase();
      if (k) ingCounts[k] = (ingCounts[k] || 0) + 1;
    }
    const topIngredients = Object.entries(ingCounts).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([i]) => i);
    const recentRecipes = recipes.slice(0, 10).map(r => r.title);
    fetch('/api/recommend-meals', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topCuisines, topIngredients, recentRecipes }),
    }).then(r => r.json()).then(data => {
      if (data.recipes && data.recipes.length > 0) {
        // Ensure at least one goes to breakfast, rest to lunch-dinner
        const meals = data.recipes.slice(0, 3);
        const hasBreakfast = meals.some(m => m.category === 'breakfast');
        if (!hasBreakfast && meals.length > 1) meals[0].category = 'breakfast';
        setAiMeals(meals);
      }
    }).catch((err) => { console.error('AI meals error:', err); }).finally(() => setAiMealsLoading(false));
  }, [suggestOpen, aiEnabled, recipes]);

  // Suggested meals: score recipes by staleness + neglected key ingredients
  const suggestions = useMemo(() => {
    let history;
    try {
      const data = localStorage.getItem(HISTORY_KEY);
      history = data ? JSON.parse(data) : [];
    } catch {
      history = [];
    }

    // Also read daily tracker log for more granular "last eaten" data
    let dailyLog;
    try {
      const data = localStorage.getItem('sunday-daily-log');
      dailyLog = data ? JSON.parse(data) : {};
    } catch {
      dailyLog = {};
    }

    // Apply same filters as the recipe list
    let filtered = recipes.filter(r => {
      const freq = recipeFrequency(r);
      if (freq === 'retired') return showRetired;
      if (freq === 'rare') return showRare;
      if (freq === 'toTry') return showToTry || includeToTry;
      if (freq === 'common') return showCommon;
      return showCommon; // default to common behavior
    });
    if (checkedTypes.size > 0) {
      filtered = filtered.filter(r => checkedTypes.has(r.mealType || ''));
    }
    if (checkedCategories.size > 0) {
      filtered = filtered.filter(r => checkedCategories.has(r.category || 'lunch-dinner'));
    }
    if (checkedCuisines.size > 0) {
      filtered = filtered.filter(r => checkedCuisines.has(r.cuisine || ''));
    }
    if (checkedTags.size > 0) {
      filtered = filtered.filter(r => {
        if (recipeMatchesTags(r, checkedTags)) return true;
        if (r.customTags?.length > 0) return r.customTags.some(t => checkedTags.has('custom:' + t));
        return false;
      });
    }
    if (checkedSources.size > 0) {
      filtered = filtered.filter(r => checkedSources.has(r.source || 'unknown'));
    }
    // "Seasonal only" recipes sit out until their season comes round; then
    // their days-since-eaten carries them straight up the list.
    const candidates = filtered.filter(r => !weekSet.has(r.id) && !isSkipped(suggestSkips, r.id) && recipeInSeason(r));
    if (candidates.length === 0 && filtered.every(r => !weekSet.has(r.id))) return { breakfasts: [], lunches: [], breakfastsRanked: [], lunchesRanked: [], forecastSnapshot: null };

    // Sort history newest-first
    const byRecent = [...history].sort(
      (a, b) => new Date(b.timestamp) - new Date(a.timestamp)
    );

    // Build TWO maps: by recipe-id and by lower-cased title. The title
    // fallback catches cases where a recipe was renamed, duplicated, or
    // re-imported with a new id — the history entry references the old id
    // but the visible recipe has a new id under the same title.
    const lastCookedById = {};
    const lastCookedByTitle = {};
    function bumpTitle(title, dateStr) {
      const key = (title || '').toLowerCase().trim();
      if (!key) return;
      if (!lastCookedByTitle[key] || dateStr > lastCookedByTitle[key]) {
        lastCookedByTitle[key] = dateStr;
      }
    }
    const recipeById = new Map(recipes.map(r => [r.id, r]));
    for (const entry of byRecent) {
      for (const rid of entry.recipeIds) {
        if (!lastCookedById[rid] || entry.date > lastCookedById[rid]) {
          lastCookedById[rid] = entry.date;
        }
        const r = recipeById.get(rid);
        if (r?.title) bumpTitle(r.title, entry.date);
      }
    }
    for (const [dateStr, dayData] of Object.entries(dailyLog)) {
      for (const entry of (dayData.entries || [])) {
        if (entry.type !== 'recipe') continue;
        if (entry.recipeId) {
          const existing = lastCookedById[entry.recipeId];
          if (!existing || dateStr > existing) {
            lastCookedById[entry.recipeId] = dateStr;
          }
          const r = recipeById.get(entry.recipeId);
          if (r?.title) bumpTitle(r.title, dateStr);
        }
        // recipeName is set when the entry was logged, even if the underlying
        // recipe id later went stale — use it so renames/duplicates still hit.
        if (entry.recipeName) bumpTitle(entry.recipeName, dateStr);
      }
    }
    function lookupLastCooked(recipe) {
      const byId = lastCookedById[recipe.id];
      const byTitle = lastCookedByTitle[(recipe.title || '').toLowerCase().trim()];
      if (byId && byTitle) return byId > byTitle ? byId : byTitle;
      return byId || byTitle || null;
    }

    // Build map: normalized key ingredient → most recent date it was eaten
    const userIngredients = getUserKeyIngredients();
    const ingredientDateMap = {};

    // From plan history
    for (const keyIng of userIngredients) {
      const normKey = normalize(keyIng);
      for (const entry of byRecent) {
        if (ingredientDateMap[normKey]) break;
        for (const rid of entry.recipeIds) {
          if (ingredientDateMap[normKey]) break;
          const recipe = getRecipe(rid);
          if (recipeHasIngredient(recipe, normKey)) {
            ingredientDateMap[normKey] = entry.date;
          }
        }
      }
    }

    // From daily tracker (may have more recent dates)
    for (const [dateStr, dayData] of Object.entries(dailyLog)) {
      for (const entry of (dayData.entries || [])) {
        if (entry.type === 'recipe' && entry.recipeId) {
          const recipe = getRecipe(entry.recipeId);
          if (!recipe) continue;
          for (const keyIng of userIngredients) {
            const normKey = normalize(keyIng);
            if (recipeHasIngredient(recipe, normKey)) {
              const existing = ingredientDateMap[normKey];
              if (!existing || dateStr > existing) {
                ingredientDateMap[normKey] = dateStr;
              }
            }
          }
        }
      }
    }

    // This week's meals count as eaten today: adding a meal to the week puts
    // its key ingredients in the eaten history now, so other meals built on
    // them drop down straight away rather than once the week is archived.
    const todayKey = localDateKey(new Date());
    const plannedKeys = new Set();
    const plannedIngredients = weeklyPlan.map(rid => {
      const recipe = getRecipe(rid);
      const keys = recipe ? userIngredients.map(k => normalize(k)).filter(k => recipeHasIngredient(recipe, k)) : [];
      for (const k of keys) plannedKeys.add(k);
      return keys;
    });
    Object.assign(ingredientDateMap, withPlannedIngredients(ingredientDateMap, plannedIngredients, todayKey));

    function daysSince(dateStr) {
      const then = new Date(dateStr + 'T00:00:00');
      const now = new Date();
      now.setHours(0, 0, 0, 0);
      return Math.round((now - then) / (1000 * 60 * 60 * 24));
    }

    // Seasonal ingredients for the user's region
    let seasonalSet = new Set();
    try {
      const loc = localStorage.getItem('sunday-user-location');
      const region = locationToRegion(loc);
      if (region) {
        const currentMonth = new Date().getMonth() + 1;
        seasonalSet = getSeasonalIngredients(region, currentMonth);
      }
    } catch {}

    // Load boosted recipes
    let boostedIds;
    try {
      boostedIds = new Set(JSON.parse(localStorage.getItem('sunday-boosted-recipes') || '[]'));
    } catch { boostedIds = new Set(); }


    // The recipe pop-up's "next suggested" line replays this ranking forward
    // (utils/suggestForecast.js), so it gets the same inputs, for every meal
    // this list could offer — including the ones sitting out today (in this
    // week's plan, skipped, out of season) so they can come back.
    const filteredIds = new Set(filtered.map(r => r.id));
    const excluded = {};
    // Say WHICH thing leaves it out, so the recipe pop-up can tell you.
    const excludedReason = (r) => {
      const freq = recipeFrequency(r);
      if (freq === 'retired' && !showRetired) return 'retired';
      if (freq === 'rare' && !showRare) return 'rare';
      if (freq === 'toTry' && !(showToTry || includeToTry)) return 'toTry';
      if (checkedTypes.size > 0 && !checkedTypes.has(r.mealType || '')) return 'filter:meal type';
      if (checkedCategories.size > 0 && !checkedCategories.has(r.category || 'lunch-dinner')) return 'filter:category';
      if (checkedCuisines.size > 0 && !checkedCuisines.has(r.cuisine || '')) return 'filter:cuisine';
      if (checkedTags.size > 0) return 'filter:tag';
      if (checkedSources.size > 0 && !checkedSources.has(r.source || 'unknown')) return 'filter:source';
      return 'filtered';
    };
    for (const r of recipes) if (!filteredIds.has(r.id)) excluded[r.id] = excludedReason(r);
    const ingredientKeys = userIngredients.map(k => normalize(k));
    const forecastSnapshot = {
      today: todayKey,
      weights: {
        staleness: weightFor(suggestWeights, 'staleness'),
        ingredients: weightFor(suggestWeights, 'ingredients'),
      },
      ingredientDates: { ...ingredientDateMap },
      pace: suggestPaceFromLog(dailyLog, recipeById, todayKey),
      excluded,
      candidates: filtered.map(recipe => {
        const requeuedOn = suggestRequeues[recipe.id] || null;
        let availableFrom = null;
        let waiting;
        if (isSkipped(suggestSkips, recipe.id)) { availableFrom = suggestSkips[recipe.id]; waiting = 'skip'; }
        if (!recipeInSeason(recipe)) {
          const back = nextInSeasonKey(todayKey, m => recipeInSeason(recipe, m));
          if (back && (!availableFrom || back > availableFrom)) { availableFrom = back; waiting = 'season'; }
        }
        return {
          id: recipe.id,
          category: recipe.category,
          lastCooked: laterDate(lookupLastCooked(recipe), requeuedOn),
          ingredientFloor: requeuedOn,
          ingredients: ingredientKeys.filter(k => recipeHasIngredient(recipe, k)),
          fixedPoints:
            getRecipeSeasonalIngredients(recipe, seasonalSet).length * 50 * weightFor(suggestWeights, 'seasonal')
            + (macroMatchMap[recipe.id] || 0) * 2 * weightFor(suggestWeights, 'macro')
            + (boostedIds.has(recipe.id) ? 100000 : 0),
          availableFrom,
          waiting,
          planned: weekSet.has(recipe.id),
          // For the meal vote email's "why it's suggested" column
          // (utils/mealVote.js); the forecast itself doesn't read these.
          seasonal: getRecipeSeasonalIngredients(recipe, seasonalSet),
          goalFit: (macroMatchMap[recipe.id] || 0) * weightFor(suggestWeights, 'macro') > 0,
          boosted: boostedIds.has(recipe.id),
        };
      }),
    };

    const scored = candidates.map(recipe => {
      // Sent to the back of the line? That day counts as the last time it was
      // eaten — unless it really has been eaten since, which is later and wins.
      const requeuedOn = suggestRequeues[recipe.id] || null;
      const loggedLast = lookupLastCooked(recipe);
      const lastCooked = laterDate(loggedLast, requeuedOn);
      const requeued = !!requeuedOn && lastCooked === requeuedOn && loggedLast !== requeuedOn;
      const recipeDays = lastCooked ? daysSince(lastCooked) : 9999;

      // Sum days-since-last-eaten for each key ingredient this recipe has
      let ingredientScore = 0;
      const neglectedIngredients = [];
      // Every ingredient that scored, with its own number — this is what the
      // "why is this suggested?" panel itemises.
      const ingredientDetails = [];
      for (const keyIng of userIngredients) {
        const normKey = normalize(keyIng);
        if (recipeHasIngredient(recipe, normKey)) {
          const ingDate = laterDate(ingredientDateMap[normKey], requeuedOn);
          const ingDays = ingDate ? daysSince(ingDate) : 9999;
          ingredientScore += ingDays;
          const label = keyIng.replace(/_/g, ' ');
          const planned = plannedKeys.has(normKey) && ingDate === todayKey;
          ingredientDetails.push({ label, days: ingDays, lastEaten: ingDate || null, planned });
          if (ingDays >= OVERDUE_DAYS) {
            neglectedIngredients.push(label);
          }
        }
      }
      ingredientDetails.sort((a, b) => b.days - a.days);

      // Seasonal boost: find in-season ingredients and add bonus
      const seasonalMatches = getRecipeSeasonalIngredients(recipe, seasonalSet);
      const seasonalRaw = seasonalMatches.length * 50;

      // Goal-fit score (Design a Meal)
      const macroScore = macroMatchMap[recipe.id] || 0;
      const macroDetail = macroMatchDetails[recipe.id] || null;
      const macroRaw = macroScore * 2;

      // Each term counts for what the weighting says — 0 when switched off.
      const stalenessPoints = recipeDays * weightFor(suggestWeights, 'staleness');
      const ingredientPoints = ingredientScore * weightFor(suggestWeights, 'ingredients');
      const seasonalBonus = seasonalRaw * weightFor(suggestWeights, 'seasonal');
      const macroBonus = macroRaw * weightFor(suggestWeights, 'macro');

      const boostBonus = boostedIds.has(recipe.id) ? 100000 : 0;
      const totalScore = stalenessPoints + ingredientPoints + seasonalBonus + macroBonus + boostBonus;

      // Build reason text
      const parts = [];
      if (requeued) parts.push('sent to the back of the line');
      else if (recipeDays === 9999) parts.push('never cooked');
      else if (recipeDays >= 7) parts.push(`not cooked in ${recipeDays} days`);
      if (neglectedIngredients.length > 0) {
        parts.push('has ' + neglectedIngredients.slice(0, 3).join(', '));
      }
      const reason = parts.join(' · ') || 'good variety pick';

      return {
        recipe, totalScore, reason, recipeDays, neglectedIngredients, seasonalMatches,
        // The full arithmetic, kept so the panel can show the sum rather than
        // assert a conclusion.
        breakdown: {
          lastCooked, recipeDays, requeued,
          ingredientScore, ingredientDetails,
          macroScore, macroDetail, boostBonus, totalScore,
          // Raw = what the term is worth before weighting; the *Points/Bonus
          // values are what actually went into the total.
          seasonalRaw, macroRaw,
          stalenessPoints, ingredientPoints, seasonalBonus, macroBonus,
          weights: suggestWeights,
        },
      };
    });

    scored.sort((a, b) => b.totalScore - a.totalScore);

    // Rank + field size go on each item so the "why?" panel can say where a
    // meal placed and out of how many, without recomputing any of this.
    const withRank = (list) => list.map((s, i) => ({ ...s, rank: i + 1, outOf: list.length }));
    // The column shows the top SUGGESTED_SHOWN; the "how it's ordered" panel
    // shows SUGGEST_PANEL_ROWS so you can see what's next in line.
    const breakfastsRanked = withRank(scored.filter(s => s.recipe.category === 'breakfast')).slice(0, SUGGEST_PANEL_ROWS);
    const lunchesRanked = withRank(scored.filter(s => s.recipe.category === 'lunch-dinner')).slice(0, SUGGEST_PANEL_ROWS);
    const breakfasts = breakfastsRanked.slice(0, SUGGESTED_SHOWN);
    const lunches = lunchesRanked.slice(0, SUGGESTED_SHOWN);
    // Dev-only check that the forecast's day 0 is this exact list.
    if (import.meta.env?.DEV) {
      for (const s of [...breakfasts, ...lunches]) {
        const f = forecastSuggestion(forecastSnapshot, s.recipe.id);
        if (f?.kind !== 'now' || f.rank !== s.rank) console.warn('[suggestForecast] day 0 disagrees with the list', s.recipe.title, s.rank, f);
      }
    }
    return { breakfasts, lunches, breakfastsRanked, lunchesRanked, forecastSnapshot };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipes, weeklyPlan, showCommon, showRare, showToTry, showRetired, includeToTry, checkedTypes, checkedCategories, checkedCuisines, checkedTags, checkedSources, historyTick, suggestWeights, suggestSkips, suggestRequeues]);

  // Hand the ranking's inputs to the recipe pop-up's "next suggested" line.
  // Left in place on unmount, so a pop-up opened from another page still has it.
  useEffect(() => {
    publishSuggestionSnapshot(suggestions.forecastSnapshot || null);
  }, [suggestions]);

  // The meal vote email is built by a cron, which can't rank anything itself —
  // this ranking lives in the browser. So while the vote is on, save its
  // inputs for the cron to re-score on send day.
  //
  // Only the page's standing view is saved: a cuisine filter or "show Rare"
  // ticked for a moment narrows Suggested Meals on screen, and must not narrow
  // next week's email. Waits a few seconds so a burst of re-renders is one
  // write, and publishMealVoteSnapshot skips a ranking it already saved.
  const mealVoteOn = mealVoteSettings.enabled;
  const standingView = showCommon && !showRare && !showToTry && !showRetired
    && checkedTypes.size === 0 && checkedCategories.size === 0 && checkedCuisines.size === 0
    && checkedTags.size === 0 && checkedSources.size === 0;
  useEffect(() => {
    if (!user?.uid || !mealVoteOn || !standingView) return undefined;
    const snap = buildMealVoteSnapshot(suggestions.forecastSnapshot, recipes);
    if (!snap) return undefined;
    const timer = setTimeout(() => {
      publishMealVoteSnapshot(user.uid, snap).catch(err => console.warn('[mealVote] snapshot not saved', err?.code || err));
    }, 3000);
    return () => clearTimeout(timer);
  }, [user?.uid, mealVoteOn, standingView, suggestions, recipes]);

  const recipeIdSet = useMemo(() => new Set(recipes.map(r => r.id)), [recipes]);

  return (
    <>
    <div className={styles.container}>
      {/* Hidden file input for CSV import */}
      <input
        ref={importFileRef}
        type="file"
        accept=".csv"
        style={{ display: 'none' }}
        onChange={handleImportCSV}
      />


      {/* Page header */}
      <div style={{ marginBottom: '0.75rem' }}>
        <h1 style={{ fontSize: '1.6rem', fontWeight: 700, color: 'var(--color-text)', margin: 0, letterSpacing: '-0.02em' }}>Recipes</h1>
        <p style={{ fontSize: '0.88rem', color: 'var(--color-text-muted)', margin: '0.25rem 0 0', lineHeight: 1.45 }}>Your personal recipe collection. Add, organize, and plan meals from all your favorite sources.</p>
      </div>

      {/* Global meal filter dropdown */}
      <div className={styles.topFilterRow}>
        <button className={`${styles.addBtn} ${showAddTip ? styles.addBtnHighlight : ''}`} onClick={() => { onAdd(); setShowAddTip(false); }}>
          + Add New
        </button>
        <CookbookShareButton user={user} />
        <div className={styles.searchWrap}>
          <input
            className={styles.topSearchInput}
            type="text"
            placeholder="Search meals or ingredients..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            onFocus={() => setSearchFocused(true)}
            // Delay so a click on a suggestion registers before the list hides.
            onBlur={() => setTimeout(() => setSearchFocused(false), 150)}
            onKeyDown={e => {
              if (e.key === 'Enter' && recipeSuggestions.length > 0) {
                onSelect(recipeSuggestions[0].recipe.id);
                setSearchFocused(false);
              } else if (e.key === 'Escape') {
                setSearchFocused(false);
              }
            }}
          />
          {searchFocused && recipeSuggestions.length > 0 && (
            <ul className={styles.searchSuggestions}>
              {recipeSuggestions.map(({ recipe: r, ingredient }) => (
                <li key={r.id}>
                  <button
                    type="button"
                    className={styles.searchSuggestion}
                    // mousedown fires before the input's blur, so the click lands.
                    onMouseDown={e => { e.preventDefault(); onSelect(r.id); setSearchFocused(false); }}
                  >
                    <span className={styles.searchSuggestionText}>
                      {r.title}
                      {ingredient && <span className={styles.searchSuggestionIngredient}>has {ingredient}</span>}
                    </span>
                    {r.cuisine && <span className={styles.searchSuggestionMeta}>{r.cuisine}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {/* Only offered once something is actually rated — a sort by a score no
            recipe has would just shuffle the columns for no reason. */}
        {anyGoalRatings && (
          <button
            className={`${styles.filterBtn} ${sortByRating ? styles.filterBtnActive : ''}`}
            onClick={() => setSortByRating(p => !p)}
            title={sortByRating
              ? 'Sorted by how well each recipe meets your Design a Meal goals — click for A–Z'
              : 'Sort each column by how well the recipe meets your Design a Meal goals'}
          >
            {sortByRating ? '★ Goal score' : '★ Sort by goals'}
          </button>
        )}
        <div className={styles.mealFilterWrap} ref={mealFilterRef}>
          <button
            className={`${styles.filterBtn} ${(checkedTypes.size > 0 || checkedCategories.size > 0 || checkedCuisines.size > 0 || checkedTags.size > 0 || checkedSources.size > 0 || showToTry || showRare || showRetired || !showCommon) ? styles.filterBtnActive : ''}`}
            onClick={() => setMealFilterOpen(p => !p)}
          >
            {(() => {
              const count = checkedTypes.size + checkedCategories.size + checkedCuisines.size + checkedTags.size + checkedSources.size + (showToTry ? 1 : 0) + (showRare ? 1 : 0) + (showRetired ? 1 : 0);
              return `Filter${count > 0 ? ` (${count})` : ''}`;
            })()}
            <span className={styles.dropdownCaret}>&#9662;</span>
          </button>
          {mealFilterOpen && (
            <div className={styles.mealFilterDropdown}>
              <input
                className={styles.filterSearch}
                type="text"
                placeholder="Search filters..."
                value={filterSearchQuery || ''}
                onChange={e => setFilterSearchQuery(e.target.value)}
                autoFocus
              />
              {(() => {
                const fq = (filterSearchQuery || '').toLowerCase();
                const match = label => !fq || label.toLowerCase().includes(fq);
                const catOpts = [
                  { key: 'breakfast', label: 'Breakfast' },
                  { key: 'lunch-dinner', label: 'Lunch & Dinner' },
                  { key: 'snacks', label: 'Snacks' },
                  { key: 'desserts', label: 'Desserts' },
                  { key: 'drinks', label: 'Drinks' },
                ].filter(o => match(o.label));
                const filteredTypes = mealTypes.filter(t => match(t));
                const freqOpts = [
                  { label: 'Common', checked: showCommon, toggle: () => setShowCommon(p => !p) },
                  { label: 'To Try', checked: showToTry, toggle: () => setShowToTry(p => !p) },
                  { label: 'Rare', checked: showRare, toggle: () => setShowRare(p => !p) },
                  { label: 'Retired', checked: showRetired, toggle: () => setShowRetired(p => !p) },
                ].filter(o => match(o.label));
                return <>
                  {catOpts.length > 0 && <div className={styles.mealFilterGroup}>
                    <span className={styles.mealFilterLabel}>Category</span>
                    {catOpts.map(opt => (
                      <label key={opt.key} className={styles.mealFilterOption}>
                        <input type="checkbox" checked={checkedCategories.has(opt.key)} onChange={() => {
                          setCheckedCategories(prev => { const next = new Set(prev); if (next.has(opt.key)) next.delete(opt.key); else next.add(opt.key); return next; });
                        }} />
                        {opt.label}
                      </label>
                    ))}
                  </div>}
                  {filteredTypes.length > 0 && <div className={styles.mealFilterGroup}>
                    <span className={styles.mealFilterLabel}>Meal Type</span>
                    {filteredTypes.map(type => (
                      <label key={type} className={styles.mealFilterOption}>
                        <input type="checkbox" checked={checkedTypes.has(type)} onChange={() => {
                          setCheckedTypes(prev => { const next = new Set(prev); if (next.has(type)) next.delete(type); else next.add(type); return next; });
                        }} />
                        {type.charAt(0).toUpperCase() + type.slice(1)}
                      </label>
                    ))}
                  </div>}
                  {freqOpts.length > 0 && <div className={styles.mealFilterGroup}>
                    <span className={styles.mealFilterLabel}>Frequency</span>
                    {freqOpts.map(o => (
                      <label key={o.label} className={styles.mealFilterOption}>
                        <input type="checkbox" checked={o.checked} onChange={o.toggle} />
                        {o.label}
                      </label>
                    ))}
                  </div>}
                </>;
              })()}
              {(() => {
                const fq = (filterSearchQuery || '').toLowerCase();
                const match = label => !fq || label.toLowerCase().includes(fq);
                const filteredCuisines = cuisineList.filter(c => match(c));
                const filteredIngTags = ALL_TAGS.filter(t => match(t.label));
                const allCustomTags = [...new Set(recipes.flatMap(r => r.customTags || []))].sort().filter(t => match(t));
                return <>
                  {filteredCuisines.length > 0 && <div className={styles.mealFilterGroup}>
                    <span className={styles.mealFilterLabel}>Cuisine</span>
                    {filteredCuisines.map(c => (
                      <label key={c} className={styles.mealFilterOption}>
                        <input type="checkbox" checked={checkedCuisines.has(c)} onChange={() => {
                          setCheckedCuisines(prev => { const next = new Set(prev); if (next.has(c)) next.delete(c); else next.add(c); return next; });
                        }} />
                        {c.charAt(0).toUpperCase() + c.slice(1)}
                      </label>
                    ))}
                  </div>}
                  {filteredIngTags.length > 0 && <div className={styles.mealFilterGroup}>
                    <span className={styles.mealFilterLabel}>Ingredient Tags</span>
                    {filteredIngTags.map(tag => {
                      const cat = TAG_CATEGORIES[tag.category];
                      return (
                        <label key={tag.key} className={styles.mealFilterOption}>
                          <input type="checkbox" checked={checkedTags.has(tag.key)} onChange={() => {
                            setCheckedTags(prev => { const next = new Set(prev); if (next.has(tag.key)) next.delete(tag.key); else next.add(tag.key); return next; });
                          }} />
                          <span style={{ color: cat.color, fontWeight: 600 }}>{tag.label}</span>
                        </label>
                      );
                    })}
                  </div>}
                  {allCustomTags.length > 0 && <div className={styles.mealFilterGroup}>
                    <span className={styles.mealFilterLabel}>Custom Tags</span>
                    {allCustomTags.map(tag => (
                      <label key={tag} className={styles.mealFilterOption}>
                        <input type="checkbox" checked={checkedTags.has('custom:' + tag)} onChange={() => {
                          setCheckedTags(prev => { const next = new Set(prev); const key = 'custom:' + tag; if (next.has(key)) next.delete(key); else next.add(key); return next; });
                        }} />
                        {tag}
                      </label>
                    ))}
                  </div>}
                  {(() => {
                    const sourceLabels = {
                      ai: 'AI Generated', discover: 'Prep Day Recipes', starter: 'Prep Day Recipes',
                      shared: 'Shared by Friend', bulk: 'Bulk Upload', url: 'Imported from URL',
                      tiktok: 'TikTok', instagram: 'Instagram', pinterest: 'Pinterest',
                      paste: 'Pasted Text', manual: 'Manual Entry', restaurant: 'Restaurant',
                      'admin-setup': 'Admin Setup',
                    };
                    const allSources = [...new Set(recipes.map(r => r.source || 'unknown'))].filter(s => s !== 'unknown').sort();
                    const filteredSources = allSources.filter(s => match(sourceLabels[s] || s));
                    if (filteredSources.length === 0) return null;
                    return <div className={styles.mealFilterGroup}>
                      <span className={styles.mealFilterLabel}>Source</span>
                      {filteredSources.map(src => (
                        <label key={src} className={styles.mealFilterOption}>
                          <input type="checkbox" checked={checkedSources.has(src)} onChange={() => {
                            setCheckedSources(prev => { const next = new Set(prev); if (next.has(src)) next.delete(src); else next.add(src); return next; });
                          }} />
                          {sourceLabels[src] || src}
                        </label>
                      ))}
                    </div>;
                  })()}
                </>;
              })()}
              {(checkedTypes.size > 0 || checkedCategories.size > 0 || checkedCuisines.size > 0 || checkedTags.size > 0 || checkedSources.size > 0 || showToTry || showRare || showRetired) && (
                <button
                  className={styles.mealFilterClear}
                  onClick={() => { setCheckedTypes(new Set()); setCheckedCategories(new Set()); setCheckedCuisines(new Set()); setCheckedTags(new Set()); setCheckedSources(new Set()); setShowCommon(true); setShowToTry(false); setShowRare(false); setShowRetired(false); }}
                >
                  Clear all
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <WidgetLayout userId={user?.uid}>
      {/* 1. This Week's Menu — full-width, dominant */}
      <div data-widget="weeklyMeals">
      <div className={styles.weekHeader}>
        <button className={styles.collapseToggle} onClick={() => setWeekMenuOpen(p => !p)}>
          <span className={`${styles.collapseArrow}${weekMenuOpen ? ` ${styles.collapseArrowOpen}` : ''}`}>&#9660;</span>
          <h3 className={styles.weekHeading}>This Week's Meals</h3>
        </button>
        <div className={styles.weekActions}>
          {weeklyRecipes.length > 0 && (<>
            <button className={styles.saveHistoryBtn} onClick={handleSaveClick}>
              Save to History
            </button>
            {showSaved && (
              <span className={styles.savedToast}>Saved!</span>
            )}
            <button className={styles.clearBtn} onClick={onClearWeek}>
              Clear all
            </button>
          </>)}
          {/* The weekly meal targets are set behind this gear; the progress
              bars beside the meal cards open it too. */}
          <div className={styles.suggestGearWrap}>
            <button
              className={styles.suggestGearBtn}
              onClick={() => setWeekGearOpen(p => !p)}
              aria-label="Weekly meal targets"
              title="Weekly meal targets"
            >⚙</button>
            {weekGearOpen && (
              <div className={`${styles.suggestGearPopup} ${styles.weekGearPopup}`}>
                <div className={styles.weekGearTitle}>Weekly meal targets</div>
                <label className={styles.suggestGearLabel}>
                  <input
                    className={styles.goalInput}
                    type="number"
                    min="0"
                    value={weeklyGoals.breakfast}
                    onChange={e => updateWeeklyGoal('breakfast', e.target.value)}
                  />
                  Breakfast meals target
                </label>
                <label className={styles.suggestGearLabel}>
                  <input
                    className={styles.goalInput}
                    type="number"
                    min="0"
                    value={weeklyGoals.lunchDinner}
                    onChange={e => updateWeeklyGoal('lunchDinner', e.target.value)}
                  />
                  Lunch &amp; Dinner meals target
                </label>
              </div>
            )}
          </div>
        </div>
      </div>
      <div
        id="weekly-menu"
        className={`${styles.weekBox} ${dragOverTarget === 'weekly' ? styles.weekBoxDragOver : ''}`}
        onDragOver={handleWeekDragOver}
        onDrop={handleWeekDrop}
        onDragEnter={() => handleDragEnter('weekly')}
        onDragLeave={e => handleDragLeave(e, 'weekly')}
        role="region"
        aria-label="This Week's Meals"
      >
        {weekMenuOpen && (
        <div className={styles.weekContent}>
          <div className={styles.weekMain}>
            {filteredWeeklyRecipes.length === 0 && sharedFromFriends.every(s => s.meals.length === 0) ? (
              <div className={styles.weekEmpty}>
                <span className={styles.weekEmptyIcon}>🍽</span>
                <span className={styles.weekEmptyTitle}>Click the + next to recipes below to add them to your shopping list</span>
              </div>
            ) : (
              <div className={styles.weekList}>
                {filteredWeeklyRecipes.map(recipe => {
                  const planned = getPlannedServings(recipe);
                  const mealImage = getCachedMealImage(recipe.id);
                  // Same border language as the recipe cards below, so a pill
                  // and its card read as the same recipe. Your own
                  // recipes always carry it, as the cards do; the
                  // friends' pills further down deliberately never get one,
                  // since their stage isn't yours to see.
                  const stage = recipeStage(recipe);
                  return (
                    <div
                      key={recipe.id}
                      className={`${styles.weekItem}${lastAdded === recipe.id ? ` ${styles.weekItemNew}` : ''}`}
                      data-stage={stage ? stage.key : undefined}
                      style={stage ? { '--stage-color': stage.color } : undefined}
                      title={stage ? `Stage: ${stage.label}` : undefined}
                    >
                      {joanneLikes(recipe) && (
                        <span className={styles.joanneBadge} role="img" aria-label="Joanne likes this">
                          J&nbsp;✓
                        </span>
                      )}
                      <button
                        type="button"
                        className={styles.weekItemThumbBtn}
                        onClick={() => onSelect(recipe.id)}
                        aria-label={`Open ${recipe.title}`}
                      >
                        {mealImage ? (
                          <img className={styles.weekItemThumb} src={mealImage} alt="" />
                        ) : (
                          <div
                            className={`${styles.weekItemThumb} ${styles.weekItemThumbEmpty}`}
                            aria-hidden="true"
                          >
                            <span className={styles.weekItemThumbIcon}>🍽</span>
                          </div>
                        )}
                      </button>
                      <div className={styles.weekItemContent}>
                        <button
                          className={styles.weekItemName}
                          onClick={() => onSelect(recipe.id)}
                        >
                          {recipe.title}
                        </button>
                        <span className={styles.weekItemServingsControl}>
                          <button
                            className={styles.weekServingBtn}
                            onClick={() => onUpdateWeeklyServings(recipe.id, Math.max(1, planned - 1))}
                            aria-label="Decrease servings"
                          >
                            &minus;
                          </button>
                          <span className={styles.weekServingCount}>{planned} {planned === 1 ? 'serving' : 'servings'}</span>
                          <button
                            className={styles.weekServingBtn}
                            onClick={() => onUpdateWeeklyServings(recipe.id, planned + 1)}
                            aria-label="Increase servings"
                          >
                            +
                          </button>
                        </span>
                      </div>
                      <button
                        className={styles.weekRemoveBtn}
                        onClick={() => onRemoveFromWeek(recipe.id)}
                        aria-label={`Remove ${recipe.title} from this week`}
                      >
                        &times;
                      </button>
                    </div>
                  );
                })}
                {sharedFromFriends.flatMap(s => s.meals.map(m => (
                  <div key={`shared-${s.uid}-${m.id}`} className={styles.weekItem}>
                    <div className={styles.weekItemContent}>
                      <button
                        className={styles.weekItemName}
                        onClick={() => onSelectShared && onSelectShared(m, s)}
                      >
                        {m.title}
                      </button>
                      <span style={{
                        fontSize: '0.7rem',
                        color: 'var(--color-text-muted)',
                        fontWeight: 500,
                      }}>
                        from @{s.username}
                      </span>
                      <span className={styles.weekItemServingsControl}>
                        <span className={styles.weekServingCount}>{m.servings} {m.servings === 1 ? 'serving' : 'servings'}</span>
                      </span>
                    </div>
                  </div>
                )))}
              </div>
            )}
          </div>
          {/* Progress toward the weekly targets, beside the meal cards — the
              same two bars as the phone's This Week's Meals. Always shown;
              clicking one opens the gear, where the targets are set. */}
          <aside className={styles.weekTargetSide} aria-label="Progress toward weekly meal targets">
            {(() => {
              const bServings = filteredWeeklyRecipes
                .filter(r => r.category === 'breakfast')
                .reduce((sum, r) => sum + getPlannedServings(r), 0);
              const ldServings = filteredWeeklyRecipes
                .filter(r => r.category === 'lunch-dinner')
                .reduce((sum, r) => sum + getPlannedServings(r), 0);
              return (
                <button
                  type="button"
                  className={styles.weekTargetSideBtn}
                  onClick={() => setWeekGearOpen(true)}
                  title="Change the targets"
                >
                  <MealTargetBar label="Breakfast" meals={bServings} target={weeklyGoals.breakfast} />
                  <MealTargetBar label="Lunch & Dinner" meals={ldServings} target={weeklyGoals.lunchDinner} />
                </button>
              );
            })()}
          </aside>
        </div>
        )}
      </div>

      </div>
      {/* Photos didn't load — say why, on the page. Only when there are recipes
          to have photos for, so a healthy account never sees it.

          `idle` and `no-user` are in here because they were the whole point and
          were missing: when the sign-in path threw before ever calling
          syncMealImages, the report stayed 'idle', this banner rendered
          nothing, and the result was no photos and no explanation — the exact
          silence this was built to break. A sync still 'running' long after the
          poll window is the same story with a different label. */}
      {imageReport
        && recipes.length > 0
        && (imageReport.status === 'failed'
          || imageReport.status === 'idle'
          || imageReport.status === 'no-user'
          || (imageReport.status === 'running' && imageReport.loaded === 0 && Date.now() - (imageReport.at || 0) > 30000)
          || (imageReport.status === 'done' && imageReport.loaded === 0)) && (
        <div
          role="status"
          style={{
            margin: '0 0 0.75rem',
            padding: '0.6rem 0.85rem',
            borderRadius: 8,
            border: '1px solid #FCD34D',
            background: '#FEF3C7',
            color: '#92400E',
            fontSize: '0.82rem',
          }}
        >
          <strong>Recipe photos didn&apos;t load.</strong>{' '}
          {imageReport.status === 'failed'
            ? <>The read failed after {imageReport.loaded} image{imageReport.loaded === 1 ? '' : 's'}: <code>{imageReport.error}</code></>
            : imageReport.status === 'idle'
              ? <>The photo sync never ran — something earlier in sign-in failed. Check the console for <code>Auth state handler failed</code>, and reload.</>
              : imageReport.status === 'no-user'
                ? <>The photo sync ran before you were signed in. Reload the page.</>
                : imageReport.status === 'running'
                  ? <>The photo sync has been running for a while without returning an image. It may just be slow — they load ~1 MiB at a time.</>
                  : <>The read finished but returned nothing.</>}
        </div>
      )}

      {/* 2. Suggested Meals + Discover Recipes row */}
      <div data-widget="suggestedMeals">
        {user && (
          <MealVotePanel
            user={user}
            settings={mealVoteSettings}
            onSettingsChange={setMealVoteSettings}
            settingsOpen={mealVoteSettingsOpen}
            onOpenSettings={() => setMealVoteSettingsOpen(true)}
            onCloseSettings={() => setMealVoteSettingsOpen(false)}
            weeklyPlan={weeklyPlan}
            recipeIds={recipeIdSet}
            onSelect={onSelect}
            onAddToWeek={handleAddToWeekWithPulse}
          />
        )}
        <div className={styles.suggestDiscoverRow}>
        <div className={styles.suggestBox} role="region" aria-label="Suggested Meals">
          <div className={styles.suggestHeadingRow}>
            <button className={styles.collapseToggle} onClick={() => setSuggestOpen(p => !p)}>
              <span className={`${styles.collapseArrow}${suggestOpen ? ` ${styles.collapseArrowOpen}` : ''}`}>&#9660;</span>
              <h3 className={styles.suggestHeading}>Suggested Meals</h3>
            </button>
            <div className={styles.suggestGearWrap}>
              <button
                className={styles.suggestGearBtn}
                onClick={() => setSuggestColsOpen(p => !p)}
                aria-label="Column settings"
                title="Column settings"
              >⚙</button>
              {suggestColsOpen && (
                <div className={styles.suggestGearPopup}>
                  <label className={styles.suggestGearLabel}>
                    <input
                      type="checkbox"
                      checked={aiEnabled}
                      onChange={() => {
                        const next = !aiEnabled;
                        setAiEnabled(next);
                        localStorage.setItem('sunday-ai-meals-enabled', String(next));
                        if (!next) { setAiMeals([]); aiMealsFetched.current = false; }
                      }}
                    />
                    ✨ AI Suggested Meals
                  </label>
                  <label className={styles.suggestGearLabel}>
                    <input
                      type="checkbox"
                      checked={includeToTry}
                      onChange={() => {
                        const next = !includeToTry;
                        setIncludeToTry(next);
                        localStorage.setItem('sunday-suggest-include-totry', String(next));
                        // Sync so the mobile app's Suggested Meals matches.
                        if (user) saveField(user.uid, 'suggestIncludeToTry', next);
                      }}
                    />
                    Include "To Try" meals
                  </label>
                  <label className={styles.suggestGearLabel}>
                    <input
                      type="checkbox"
                      checked={suggestCols.overdue}
                      onChange={() => setSuggestCols(p => ({ ...p, overdue: !p.overdue }))}
                    />
                    Overdue Ingredients column
                  </label>
                  <label className={styles.suggestGearLabel}>
                    <input
                      type="checkbox"
                      checked={suggestCols.seasonal}
                      onChange={() => setSuggestCols(p => ({ ...p, seasonal: !p.seasonal }))}
                    />
                    Seasonal column
                  </label>
                  {/* These two only show and hide table columns. Saying so
                      stops "Seasonal off" reading as "stop ranking by season",
                      which is what the weighting in the why? panel does. */}
                  <p className={styles.suggestGearNote}>
                    Columns only. To change how meals are ranked, open <strong>why?</strong> next to Breakfast or Lunch &amp; Dinner.
                  </p>
                  {user && (
                    <button
                      className={styles.suggestGearLink}
                      onClick={() => { setSuggestColsOpen(false); setMealVoteSettingsOpen(true); }}
                    >
                      ✉ Weekly meal vote email…
                    </button>
                  )}
                </div>
              )}
            </div>
            <SeasonalTicker onClick={onSeasonalGuide} />
          </div>
          {suggestOpen && <div className={styles.suggestColumns}>
              <div className={styles.suggestColumn}>
                <button
                  className={`${styles.suggestCategoryLabel} ${styles.suggestCategoryBtn}`}
                  onClick={() => setWhyColumn('breakfast')}
                  title="Why these, in this order?"
                >
                  Breakfast <span className={styles.suggestCategoryHint}>why?</span>
                </button>
                {suggestions.breakfasts.length > 0 ? (
                <table className={styles.suggestTable}>
                  <thead>
                    <tr>
                      <th>Meal</th>
                      <th>Days Since</th>
                      {suggestCols.overdue && <th title="Overdue Ingredients">Overdue</th>}
                      {suggestCols.seasonal && <th>Seasonal</th>}
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const regular = suggestions.breakfasts.map(s => ({ ...s, _type: 'regular' }));
                      const ai = aiMeals.filter(m => m.category === 'breakfast').slice(0, 1).map((m, i) => ({ _type: 'ai', _ai: m, _aiIdx: i }));
                      // Insert AI meals at stable evenly-spaced positions
                      const merged = [...regular];
                      for (let i = 0; i < ai.length; i++) {
                        const pos = Math.min(merged.length, Math.round((i + 1) * (regular.length + 1) / (ai.length + 1)));
                        merged.splice(pos + i, 0, ai[i]);
                      }
                      return merged.map((item, idx) => {
                        if (item._type === 'ai') {
                          const m = item._ai;
                          return (
                            <tr key={`ai-b-${item._aiIdx}`} className={styles.aiSuggestRow}>
                              <td>
                                <button className={styles.suggestName} style={{ color: '#1D4ED8' }} onClick={() => setAiPreview({ ...m, _category: 'breakfast' })}>
                                  ✨ {m.title}
                                </button>
                              </td>
                              <td className={styles.suggestDays} style={{ color: '#1D4ED8' }}>AI</td>
                              {suggestCols.overdue && <td>—</td>}
                              {suggestCols.seasonal && <td>—</td>}
                              <td style={{ display: 'flex', gap: '0.25rem', alignItems: 'center' }}>
                                <button className={styles.aiSuggestAddBtn} onClick={() => {
                                  const id = crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36);
                                  onAddRecipe({ id, title: m.title, category: 'breakfast', frequency: 'common', mealType: '', servings: String(m.servings || 2), prepTime: m.prepTime || '', cookTime: m.cookTime || '', sourceUrl: '', ingredients: m.ingredients || [], instructions: m.instructions || '', createdAt: new Date().toISOString(), source: 'discover', cuisine: m.cuisine || '' });
                                  handleAddToWeekWithPulse(id);
                                  setAiMeals(prev => prev.filter(p => p.title !== m.title));
                                }}>+</button>
                                <button className={styles.aiSkipBtn} onClick={() => skipAiMeal(m)} disabled={!!aiSkipping} title="Skip this suggestion">×</button>
                              </td>
                            </tr>
                          );
                        }
                        const { recipe, recipeDays, neglectedIngredients, seasonalMatches } = item;
                        return (
                          <tr key={recipe.id} className={`${seasonalMatches.length > 0 ? styles.seasonalRow : ''} ${styles.suggestHoldRow}`} draggable onDragStart={e => e.dataTransfer.setData('text/plain', recipe.id)} style={{ cursor: 'grab' }} {...suggestRowHandlers(item)} title="Right-click or hold for why it's suggested, or to skip it">
                            <td><button className={styles.suggestName} onClick={() => { if (!swallowLongPressClick()) onSelect(recipe.id); }}>{recipe.title}</button></td>
                            <td className={styles.suggestDays}>{recipeDays === 9999 ? 'Never' : recipeDays}</td>
                            {suggestCols.overdue && (
                              <td
                                className={styles.suggestOverdue}
                                title={neglectedIngredients.length > 0 ? neglectedIngredients.join(', ') : undefined}
                              >
                                {neglectedIngredients.length > 0 ? neglectedIngredients.slice(0, 3).join(', ') : '—'}
                              </td>
                            )}
                            {suggestCols.seasonal && <td className={styles.suggestSeasonal}>{seasonalMatches.length > 0 ? seasonalMatches.slice(0, 3).join(', ') : '—'}</td>}
                            <td><button className={styles.suggestAddBtn} onClick={() => handleAddToWeekWithPulse(recipe.id)} aria-label={`Add ${recipe.title} to this week`}>+</button></td>
                          </tr>
                        );
                      });
                    })()}
                    {aiSkipping === 'breakfast' && (
                      <tr className={styles.aiSuggestRow}>
                        <td colSpan={2 + (suggestCols.overdue ? 1 : 0) + (suggestCols.seasonal ? 1 : 0) + 1}>
                          <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.25rem 0', color: '#1D4ED8', fontSize: 'var(--font-size-sm)', fontWeight: 500 }}>
                            <span className={styles.aiLoadingDot}>●</span> Finding another suggestion...
                          </span>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                ) : (
                  <p className={styles.suggestEmpty}>Add breakfast recipes to see suggestions here.</p>
                )}
              </div>
              <div className={styles.suggestColumn}>
                <button
                  className={`${styles.suggestCategoryLabel} ${styles.suggestCategoryBtn}`}
                  onClick={() => setWhyColumn('lunch')}
                  title="Why these, in this order?"
                >
                  Lunch &amp; Dinner <span className={styles.suggestCategoryHint}>why?</span>
                </button>
                {suggestions.lunches.length > 0 ? (
                <table className={styles.suggestTable}>
                  <thead>
                    <tr>
                      <th>Meal</th>
                      <th>Days Since</th>
                      {suggestCols.overdue && <th title="Overdue Ingredients">Overdue</th>}
                      {suggestCols.seasonal && <th>Seasonal</th>}
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const regular = suggestions.lunches.map(s => ({ ...s, _type: 'regular' }));
                      const ai = aiMeals.filter(m => m.category !== 'breakfast').slice(0, 1).map((m, i) => ({ _type: 'ai', _ai: m, _aiIdx: i }));
                      const merged = [...regular];
                      for (const a of ai) {
                        const pos = Math.floor(Math.random() * (merged.length + 1));
                        merged.splice(pos, 0, a);
                      }
                      return merged.map((item, idx) => {
                        if (item._type === 'ai') {
                          const m = item._ai;
                          return (
                            <tr key={`ai-l-${item._aiIdx}`} className={styles.aiSuggestRow}>
                              <td>
                                <button className={styles.suggestName} style={{ color: '#1D4ED8' }} onClick={() => setAiPreview({ ...m, _category: m.category || 'lunch-dinner' })}>
                                  ✨ {m.title}
                                </button>
                              </td>
                              <td className={styles.suggestDays} style={{ color: '#1D4ED8' }}>AI</td>
                              {suggestCols.overdue && <td>—</td>}
                              {suggestCols.seasonal && <td>—</td>}
                              <td style={{ display: 'flex', gap: '0.25rem', alignItems: 'center' }}>
                                <button className={styles.aiSuggestAddBtn} onClick={() => {
                                  const id = crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36);
                                  onAddRecipe({ id, title: m.title, category: m.category || 'lunch-dinner', frequency: 'common', mealType: '', servings: String(m.servings || 2), prepTime: m.prepTime || '', cookTime: m.cookTime || '', sourceUrl: '', ingredients: m.ingredients || [], instructions: m.instructions || '', createdAt: new Date().toISOString(), source: 'discover', cuisine: m.cuisine || '' });
                                  handleAddToWeekWithPulse(id);
                                  setAiMeals(prev => prev.filter(p => p.title !== m.title));
                                }}>+</button>
                                <button className={styles.aiSkipBtn} onClick={() => skipAiMeal(m)} disabled={!!aiSkipping} title="Skip this suggestion">×</button>
                              </td>
                            </tr>
                          );
                        }
                        const { recipe, recipeDays, neglectedIngredients, seasonalMatches } = item;
                        return (
                          <tr key={recipe.id} className={`${seasonalMatches.length > 0 ? styles.seasonalRow : ''} ${styles.suggestHoldRow}`} draggable onDragStart={e => e.dataTransfer.setData('text/plain', recipe.id)} style={{ cursor: 'grab' }} {...suggestRowHandlers(item)} title="Right-click or hold for why it's suggested, or to skip it">
                            <td><button className={styles.suggestName} onClick={() => { if (!swallowLongPressClick()) onSelect(recipe.id); }}>{recipe.title}</button></td>
                            <td className={styles.suggestDays}>{recipeDays === 9999 ? 'Never' : recipeDays}</td>
                            {suggestCols.overdue && (
                              <td
                                className={styles.suggestOverdue}
                                title={neglectedIngredients.length > 0 ? neglectedIngredients.join(', ') : undefined}
                              >
                                {neglectedIngredients.length > 0 ? neglectedIngredients.slice(0, 3).join(', ') : '—'}
                              </td>
                            )}
                            {suggestCols.seasonal && <td className={styles.suggestSeasonal}>{seasonalMatches.length > 0 ? seasonalMatches.slice(0, 3).join(', ') : '—'}</td>}
                            <td><button className={styles.suggestAddBtn} onClick={() => handleAddToWeekWithPulse(recipe.id)} aria-label={`Add ${recipe.title} to this week`}>+</button></td>
                          </tr>
                        );
                      });
                    })()}
                    {aiSkipping && aiSkipping !== 'breakfast' && (
                      <tr className={styles.aiSuggestRow}>
                        <td colSpan={2 + (suggestCols.overdue ? 1 : 0) + (suggestCols.seasonal ? 1 : 0) + 1}>
                          <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.25rem 0', color: '#1D4ED8', fontSize: 'var(--font-size-sm)', fontWeight: 500 }}>
                            <span className={styles.aiLoadingDot}>●</span> Finding another suggestion...
                          </span>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                ) : (
                  <p className={styles.suggestEmpty}>Add lunch & dinner recipes to see suggestions here.</p>
                )}
              </div>
          </div>}
        </div>

      </div>

      </div>
      {/* 4. My Recipes heading + Search + Filter Row */}
      <div data-widget="myRecipes" className={styles.myRecipesWidget}><div className={styles.sectionHeader}>
        <button className={styles.collapseToggle} onClick={() => setMyRecipesOpen(p => !p)}>
          <span className={`${styles.collapseArrow}${myRecipesOpen ? ` ${styles.collapseArrowOpen}` : ''}`}>&#9660;</span>
          <h3 className={styles.sectionHeading}>My Recipes</h3>
        </button>
        <button
          className={`${styles.importBtn}${manageMode ? ` ${styles.editBtnActive}` : ''}`}
          onClick={async () => {
            if (manageMode) {
              setManageMode(false);
              setManageSelected(new Set());
              setManageFriends(null);
              setManageStatus('');
              setShowCookbookInput(false);
            } else {
              setManageMode(true);
              setEditMode(false);
              setManageSelected(new Set());
              if (user) {
                loadFriends(user.uid).then(setManageFriends).catch(() => setManageFriends([]));
              }
            }
          }}
        >
          {manageMode ? 'Done' : 'Manage'}
        </button>
        <button
          className={styles.importBtn}
          onClick={exportFullJSON}
          title="Download a full backup of everything — recipes, weight log, meal log, body stats, goals, healthy ingredients, weekly plan — as a JSON file. Save it somewhere safe; this is your cold backup if anything ever happens to your cloud data."
        >
          ↓ Backup
        </button>
      </div>
      {importResult && (
        <p className={styles.importResult}>{importResult}</p>
      )}
      {myRecipesOpen && <>
      {/* Shopping List (from + selections) */}
      {shopItems.length > 0 && (
        <ShopPreview
          shopItems={shopItems}
          onClear={() => {
            setShopSelection(new Set());
            try { localStorage.setItem(SHOP_KEY, JSON.stringify([])); } catch {}
            if (user) saveField(user.uid, 'shoppingSelection', []);
          }}
        />
      )}

      {/* Hidden categories bar */}
      {hiddenCategories.size > 0 && (
        <div className={styles.hiddenCatBar}>
          {[...hiddenCategories].map(key => {
            const label = CATEGORIES.find(c => c.key === key)?.label || key;
            return <button key={key} className={styles.showCatBtn} onClick={() => toggleCategory(key)}>+ Show {label}</button>;
          })}
        </div>
      )}

      {/* 5. Recipe Category Columns — unified draggable */}
      {manageMode && manageSelected.size > 0 && (
        <div className={styles.shareBulkBar}>
          <span className={styles.shareBulkCount}>{manageSelected.size} recipe{manageSelected.size !== 1 ? 's' : ''} selected</span>
          <div className={styles.manageActions}>
            <button className={styles.manageActionBtn} style={{ borderColor: 'var(--color-danger)', color: 'var(--color-danger)' }} onClick={() => { if (!confirm(`Delete ${manageSelected.size} recipe${manageSelected.size !== 1 ? 's' : ''}?`)) return; for (const id of manageSelected) onDelete(id); setManageSelected(new Set()); setManageStatus(`Deleted`); setTimeout(() => setManageStatus(''), 3000); }}>Delete</button>
            {manageFriends && manageFriends.length > 0 && (
              <div className={styles.shareBulkFriends}>
                <span style={{ fontSize: '0.82rem', fontWeight: 600 }}>Share with:</span>
                {manageFriends.map(f => (
                  <button key={f.uid} className={styles.shareBulkFriendBtn} onClick={async () => { setManageStatus('Sharing...'); try { const myUsername = await getUsername(user.uid); for (const recipeId of manageSelected) { const recipe = recipes.find(r => r.id === recipeId); if (recipe) { const { id, createdAt, ...rest } = recipe; await shareRecipe(user.uid, f.uid, myUsername || user.displayName, rest); } } setManageStatus(`Shared!`); setTimeout(() => setManageStatus(''), 3000); } catch { setManageStatus('Failed'); setTimeout(() => setManageStatus(''), 3000); } }}>@{f.username || f.displayName}</button>
                ))}
              </div>
            )}
            {!showCookbookInput ? (
              <button className={styles.manageActionBtn} onClick={() => setShowCookbookInput(true)}>+ Cookbook</button>
            ) : (
              <div style={{ display: 'flex', gap: '0.3rem', alignItems: 'center' }}>
                <input className={styles.cookbookInput} type="text" value={cookbookName} onChange={e => setCookbookName(e.target.value)} placeholder="Cookbook name" autoFocus onKeyDown={e => { if (e.key === 'Enter' && cookbookName.trim()) { const tag = cookbookName.trim(); for (const id of manageSelected) { const recipe = recipes.find(r => r.id === id); if (recipe) { const existing = recipe.customTags || []; if (!existing.includes(tag)) onUpdateRecipe(recipe.id, { customTags: [...existing, tag] }); } } setManageStatus(`Added to "${tag}"`); setCookbookName(''); setShowCookbookInput(false); setTimeout(() => setManageStatus(''), 3000); } if (e.key === 'Escape') setShowCookbookInput(false); }} />
                <button className={styles.manageActionBtn} onClick={() => { const tag = cookbookName.trim(); if (!tag) return; for (const id of manageSelected) { const recipe = recipes.find(r => r.id === id); if (recipe) { const existing = recipe.customTags || []; if (!existing.includes(tag)) onUpdateRecipe(recipe.id, { customTags: [...existing, tag] }); } } setManageStatus(`Added to "${tag}"`); setCookbookName(''); setShowCookbookInput(false); setTimeout(() => setManageStatus(''), 3000); }}>Add</button>
              </div>
            )}
            <button className={styles.manageActionBtn} onClick={async () => { const toGenerate = [...manageSelected].map(id => recipes.find(r => r.id === id)).filter(r => r && !getCachedMealImage(r.id)); if (toGenerate.length === 0) { setManageStatus('All have images'); setTimeout(() => setManageStatus(''), 3000); return; } setManageStatus(`Generating...`); let done = 0; for (const recipe of toGenerate) { try { await generateMealImage(recipe.id, recipe.title, recipe.ingredients, user?.uid); done++; setManageStatus(`${done}/${toGenerate.length}...`); } catch {} } setManageStatus(`Generated ${done}`); setTimeout(() => setManageStatus(''), 4000); }}>Generate Images</button>
          </div>
          {manageStatus && <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--color-success)' }}>{manageStatus}</span>}
        </div>
      )}
      <div ref={columnsRef} className={styles.gridContainer}>
          <GridLayout
            className={styles.catGrid}
            layout={visibleLayout}
            cols={12}
            rowHeight={10}
            isDraggable
            isResizable
            resizeHandles={['se', 'e', 'w', 's', 'n']}
            onLayoutChange={handleCatLayoutChange}
            draggableHandle={`.${styles.columnHeadingRow}`}
            compactType="vertical"
            margin={[8, 8]}
          >
            {visibleCats.map(catKey => {
              const cat = CATEGORIES.find(c => c.key === catKey);
              if (!cat) return null;
              return (
                <div key={catKey} className={styles.column} data-grid-id={catKey}>
                  <div className={styles.columnHeadingRow}>
                    <h3 className={styles.columnHeading}>{cat.label}</h3>
                    <div className={styles.columnControls}>
                      <span className={styles.columnDragIcon}>⋮⋮</span>
                      <button className={styles.columnHideBtn} onMouseDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); toggleCategory(catKey); }} title={`Hide ${cat.label}`}>✕</button>
                    </div>
                  </div>
                  <div className={styles.columnBody}>
                    {(grouped[catKey] || []).length === 0 ? (
                      <p className={styles.columnEmpty}>Drop recipes here</p>
                    ) : (
                      <div className={styles.list}>
                        {(grouped[catKey] || []).map(recipe => (
                          <div key={recipe.id} className={shareMode ? styles.shareCardWrap : undefined}>
                            {shareMode && (
                              <input type="checkbox" className={styles.shareCheck} checked={shareSelected.has(recipe.id)}
                                onChange={() => setShareSelected(prev => { const next = new Set(prev); if (next.has(recipe.id)) next.delete(recipe.id); else next.add(recipe.id); return next; })} />
                            )}
                            <RecipeCard
                              recipe={recipe}
                              onClick={shareMode ? () => setShareSelected(prev => { const next = new Set(prev); if (next.has(recipe.id)) next.delete(recipe.id); else next.add(recipe.id); return next; }) : onSelect}
                              draggable={!editMode && !shareMode}
                              onAdd={editMode || shareMode ? undefined : handleAddToWeekWithPulse}
                              editMode={editMode}
                              onDelete={onDelete}
                              showTags={false}
                              dimmed={dimmedIds.has(recipe.id)}
                              showStage
                              goalRating={goalRatings[recipe.id]}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {customGridWidgets.map(cw => {
              const tagName = cw.label.toLowerCase();
              const taggedRecipes = visible.filter(r =>
                (r.customTags || []).some(t => t.toLowerCase() === tagName)
              ).sort(recipeSort);
              return (
                <div key={cw.id} className={styles.column}>
                  <div className={styles.columnHeadingRow}>
                    {renamingWidgetId === cw.id ? (
                      <input
                        className={styles.widgetRenameInput}
                        value={renameValue}
                        onChange={e => setRenameValue(e.target.value)}
                        onBlur={() => { if (renameValue.trim()) renameGridWidget(cw.id, renameValue.trim()); setRenamingWidgetId(null); }}
                        onKeyDown={e => { if (e.key === 'Enter') { if (renameValue.trim()) renameGridWidget(cw.id, renameValue.trim()); setRenamingWidgetId(null); } if (e.key === 'Escape') setRenamingWidgetId(null); }}
                        onMouseDown={e => e.stopPropagation()}
                        autoFocus
                      />
                    ) : (
                      <h3 className={styles.columnHeading} onDoubleClick={e => { e.stopPropagation(); setRenamingWidgetId(cw.id); setRenameValue(cw.label); }}>{cw.label}</h3>
                    )}
                    <div className={styles.columnControls}>
                      <button className={styles.widgetEditBtn} onMouseDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); setRenamingWidgetId(cw.id); setRenameValue(cw.label); }} title="Rename">&#9998;</button>
                      <span className={styles.columnDragIcon}>⋮⋮</span>
                      <button className={styles.columnHideBtn} onMouseDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); if (confirm(`Delete "${cw.label}"?`)) removeGridWidget(cw.id); }} title={`Delete ${cw.label}`}>✕</button>
                    </div>
                  </div>
                  <div className={styles.columnBody}>
                    {taggedRecipes.length === 0 ? (
                      <p className={styles.columnEmpty}>Tag recipes with "{cw.label}" to see them here</p>
                    ) : (
                      <div className={styles.list}>
                        {taggedRecipes.map(recipe => (
                          <div key={recipe.id} className={shareMode ? styles.shareCardWrap : undefined}>
                            {shareMode && (
                              <input type="checkbox" className={styles.shareCheck} checked={shareSelected.has(recipe.id)}
                                onChange={() => setShareSelected(prev => { const next = new Set(prev); if (next.has(recipe.id)) next.delete(recipe.id); else next.add(recipe.id); return next; })} />
                            )}
                            <RecipeCard
                              recipe={recipe}
                              onClick={shareMode ? () => setShareSelected(prev => { const next = new Set(prev); if (next.has(recipe.id)) next.delete(recipe.id); else next.add(recipe.id); return next; }) : onSelect}
                              draggable={!editMode && !shareMode}
                              onAdd={editMode || shareMode ? undefined : handleAddToWeekWithPulse}
                              editMode={editMode}
                              onDelete={onDelete}
                              showTags={false}
                              dimmed={dimmedIds.has(recipe.id)}
                              showStage
                              goalRating={goalRatings[recipe.id]}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </GridLayout>
      </div>
      <div className={styles.addGridWidgetRow}>
        {!addingGridWidget ? (
          <button className={styles.addGridWidgetBtn} onClick={() => setAddingGridWidget(true)}>+ Add Widget</button>
        ) : (
          <div className={styles.addGridWidgetForm}>
            <input
              className={styles.addGridWidgetInput}
              type="text"
              placeholder="Widget name..."
              value={newGridWidgetName}
              onChange={e => setNewGridWidgetName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') addGridWidget(); if (e.key === 'Escape') setAddingGridWidget(false); }}
              autoFocus
            />
            <button className={styles.addGridWidgetSave} onClick={addGridWidget}>Add</button>
            <button className={styles.addGridWidgetCancel} onClick={() => { setAddingGridWidget(false); setNewGridWidgetName(''); }}>Cancel</button>
          </div>
        )}
      </div>
      </>}
      </div>
      </WidgetLayout>

      {whyColumn && (
        <WhyColumnPanel
          title={whyColumn === 'breakfast' ? 'Breakfast' : 'Lunch & Dinner'}
          items={whyColumn === 'breakfast' ? suggestions.breakfastsRanked : suggestions.lunchesRanked}
          weights={suggestWeights}
          onWeightsChange={updateSuggestWeights}
          onClose={() => setWhyColumn(null)}
          // Straight from the column to one meal's full arithmetic.
          // One meal's detail opens on top; closing it returns to the list.
          onSelectItem={(item) => setWhySuggested(item)}
        />
      )}

      {/* AI Recipe Preview Modal */}

      {whySuggested && <WhySuggestedPanel item={whySuggested} onClose={() => setWhySuggested(null)} />}

      {suggestMenu && (
        <div
          className={styles.suggestMenuBackdrop}
          onPointerDown={() => { longPressRef.current.fired = false; }}
          onClick={() => { if (!swallowLongPressClick()) setSuggestMenu(null); }}
          onContextMenu={e => { e.preventDefault(); setSuggestMenu(null); }} role="presentation">
          <div
            className={styles.suggestMenu}
            style={{ left: Math.max(8, Math.min(suggestMenu.x, window.innerWidth - 228)), top: Math.max(8, Math.min(suggestMenu.y, window.innerHeight - 280)) }}
            onClick={e => e.stopPropagation()}
            // The lifting finger can land on the menu itself; don't let that
            // count as picking an item.
            onClickCapture={e => { if (swallowLongPressClick()) e.stopPropagation(); }}
            role="menu"
            aria-label={`${suggestMenu.item.recipe.title} options`}
          >
            <div className={styles.suggestMenuTitle}>{suggestMenu.item.recipe.title}</div>
            <button role="menuitem" onClick={() => { setWhySuggested(suggestMenu.item); setSuggestMenu(null); }}>Why was this suggested?</button>
            <button role="menuitem" onClick={() => { skipSuggestion(suggestMenu.item.recipe.id); setSuggestMenu(null); }}>Skip for 1 week</button>
            <button role="menuitem" onClick={() => { skipSuggestion(suggestMenu.item.recipe.id, true); setSuggestMenu(null); }}>Skip for 1 month</button>
            <button role="menuitem" onClick={() => { requeueSuggestion(suggestMenu.item.recipe.id); setSuggestMenu(null); }}>Move to back of the line</button>
            <button role="menuitem" onClick={() => { handleAddToWeekWithPulse(suggestMenu.item.recipe.id); setSuggestMenu(null); }}>Add to this week</button>
            <button role="menuitem" onClick={() => { onSelect(suggestMenu.item.recipe.id); setSuggestMenu(null); }}>View recipe</button>
          </div>
        </div>
      )}

      {aiPreview && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }} onClick={() => setAiPreview(null)}>
          <div style={{ background: 'var(--color-surface)', borderRadius: '16px', maxWidth: '600px', width: '100%', maxHeight: '85vh', overflowY: 'auto', boxShadow: '0 8px 32px rgba(0,0,0,0.2)', padding: '1.5rem' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.3rem', fontWeight: 700, color: 'var(--color-text)' }}>✨ {aiPreview.title}</h2>
                {aiPreview.cuisine && <span style={{ fontSize: '0.78rem', fontWeight: 600, color: '#1D4ED8', background: '#DBEAFE', padding: '2px 8px', borderRadius: '999px', marginTop: '0.25rem', display: 'inline-block' }}>{aiPreview.cuisine}</span>}
              </div>
              <button onClick={() => setAiPreview(null)} style={{ background: 'none', border: 'none', fontSize: '1.3rem', color: 'var(--color-text-muted)', cursor: 'pointer' }}>×</button>
            </div>

            {aiPreview.description && <p style={{ fontSize: '0.9rem', color: 'var(--color-text-secondary)', margin: '0.5rem 0 1rem', lineHeight: 1.5 }}>{aiPreview.description}</p>}

            <div style={{ display: 'flex', gap: '1rem', marginBottom: '1rem', fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
              {aiPreview.servings && <span>🍽 {aiPreview.servings} servings</span>}
              {aiPreview.prepTime && <span>⏱ Prep: {aiPreview.prepTime}</span>}
              {aiPreview.cookTime && <span>🔥 Cook: {aiPreview.cookTime}</span>}
            </div>

            {(aiPreview.ingredients || []).length > 0 && (
              <div style={{ marginBottom: '1rem' }}>
                <h3 style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--color-text)', margin: '0 0 0.5rem' }}>Ingredients</h3>
                {aiPreview.ingredients.map((ing, i) => (
                  <div key={i} style={{ display: 'flex', gap: '0.3rem', padding: '0.25rem 0', fontSize: '0.88rem', borderBottom: '1px solid var(--color-border-light)' }}>
                    <span style={{ color: 'var(--color-accent)', fontWeight: 600, minWidth: '60px' }}>{ing.quantity} {ing.measurement}</span>
                    <span style={{ color: 'var(--color-text)' }}>{ing.ingredient}</span>
                  </div>
                ))}
              </div>
            )}

            {aiPreview.instructions && (
              <div style={{ marginBottom: '1.25rem' }}>
                <h3 style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--color-text)', margin: '0 0 0.5rem' }}>Instructions</h3>
                <div style={{ fontSize: '0.88rem', color: 'var(--color-text-secondary)', lineHeight: 1.6, whiteSpace: 'pre-line' }}>{aiPreview.instructions}</div>
              </div>
            )}

            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', paddingTop: '0.75rem', borderTop: '1px solid var(--color-border-light)' }}>
              <button
                onClick={() => { skipAiMeal(aiPreview); setAiPreview(null); }}
                style={{ padding: '0.5rem 1rem', border: '1px solid var(--color-border)', borderRadius: '8px', background: 'var(--color-surface)', fontSize: '0.85rem', fontWeight: 500, fontFamily: 'inherit', color: 'var(--color-text-secondary)', cursor: 'pointer' }}
              >
                Skip
              </button>
              <button
                onClick={() => {
                  const id = crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36);
                  onAddRecipe({ id, title: aiPreview.title, category: aiPreview._category || 'lunch-dinner', frequency: 'common', mealType: '', servings: String(aiPreview.servings || 2), prepTime: aiPreview.prepTime || '', cookTime: aiPreview.cookTime || '', sourceUrl: '', ingredients: aiPreview.ingredients || [], instructions: aiPreview.instructions || '', createdAt: new Date().toISOString(), source: 'discover', cuisine: aiPreview.cuisine || '' });
                  handleAddToWeekWithPulse(id);
                  setAiMeals(prev => prev.filter(p => p.title !== aiPreview.title));
                  setAiPreview(null);
                }}
                style={{ padding: '0.5rem 1.25rem', border: 'none', borderRadius: '8px', background: 'var(--color-accent)', fontSize: '0.85rem', fontWeight: 600, fontFamily: 'inherit', color: '#fff', cursor: 'pointer' }}
              >
                + Add to My Recipes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </>
  );
}
