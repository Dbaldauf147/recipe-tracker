// Yearly biomarkers: what is tracked, the targets, and how a result is judged.
// Pure — storage is in biomarkersStore.js.
//
// A year's entry is { glucose, triglycerides, hdl, waist, systolic, diastolic },
// numbers only, with anything not measured left out. All years together are
// { '2026': entry, ... }.

// `min`/`max` only catch typos (a slipped decimal, two numbers run together).
export const FIELDS = {
  glucose: { label: 'Fasting glucose', unit: 'mg/dL', min: 20, max: 700 },
  triglycerides: { label: 'Triglycerides', unit: 'mg/dL', min: 10, max: 6000 },
  hdl: { label: 'HDL cholesterol', unit: 'mg/dL', min: 5, max: 200 },
  waist: { label: 'Waist', unit: 'in', min: 15, max: 100 },
  systolic: { label: 'Blood pressure, top', unit: 'mmHg', min: 50, max: 270 },
  diastolic: { label: 'Blood pressure, bottom', unit: 'mmHg', min: 30, max: 180 },
};

const OPTIMAL = { level: 'optimal', label: 'Optimal' };
const STANDARD = { level: 'standard', label: 'Meets standard' };
const OFF = { level: 'off', label: 'Misses standard' };

// Targets are the ones for men. "Under" and "Above" are strict: exactly 100
// glucose misses "under 100". `goals` are the same limits as lines for the
// charts; a marker whose two targets share a limit lists it once, as optimal.
export const MARKERS = [
  {
    key: 'glucose', label: 'Fasting Glucose', unit: 'mg/dL', fields: ['glucose'],
    standard: 'Under 100', optimal: '70–85',
    goals: { standard: [100], optimal: [70, 85] },
    judge: ({ glucose: v }) => {
      if (v >= 100) return OFF;
      if (v < 70) return { level: 'standard', label: 'Below optimal' };
      return v <= 85 ? OPTIMAL : STANDARD;
    },
  },
  {
    key: 'triglycerides', label: 'Triglycerides', unit: 'mg/dL', fields: ['triglycerides'],
    standard: 'Under 150', optimal: 'Under 80', optimalNote: 'ideally 50–70',
    goals: { standard: [150], optimal: [80] },
    judge: ({ triglycerides: v }) => (v >= 150 ? OFF : v < 80 ? OPTIMAL : STANDARD),
  },
  {
    key: 'hdl', label: 'HDL Cholesterol', unit: 'mg/dL', fields: ['hdl'],
    standard: 'Above 40', optimal: '50–90',
    goals: { standard: [40], optimal: [50, 90] },
    judge: ({ hdl: v }) => {
      if (v <= 40) return OFF;
      if (v > 90) return { level: 'standard', label: 'Above optimal' };
      return v >= 50 ? OPTIMAL : STANDARD;
    },
  },
  {
    key: 'waist', label: 'Waist Circumference', unit: 'inches', fields: ['waist'],
    standard: 'Under 40', optimal: 'Under 40', optimalNote: 'or waist-to-height under 0.5',
    goals: { standard: [], optimal: [40] },
    judge: ({ waist: v }) => (v < 40 ? OPTIMAL : OFF),
  },
  {
    key: 'bloodPressure', label: 'Blood Pressure', unit: 'mmHg', fields: ['systolic', 'diastolic'],
    standard: 'Under 120/80', optimal: 'Under 120/80', optimalNote: 'ideally near 110/70',
    goals: { standard: [], optimal: [120, 80] },
    judge: ({ systolic: s, diastolic: d }) => {
      if (s >= 120 || d >= 80) return OFF;
      // Under 90/60 is the usual line for low blood pressure; "optimal" would
      // be the wrong thing to say about it.
      return s < 90 || d < 60 ? { level: 'standard', label: 'Low' } : OPTIMAL;
    },
  },
];

const hasAll = (marker, entry) => marker.fields.every(f => Number.isFinite(entry?.[f]));

/** "118/76", "92", or null when this marker wasn't measured. */
export function formatValue(marker, entry) {
  return hasAll(marker, entry) ? marker.fields.map(f => entry[f]).join('/') : null;
}

/** { level: 'optimal' | 'standard' | 'off', label }, or null when not measured. */
export function judge(marker, entry) {
  return hasAll(marker, entry) ? marker.judge(entry) : null;
}

/** Logged years as strings, newest first. */
export function loggedYears(years) {
  return Object.keys(years || {})
    .filter(y => /^\d{4}$/.test(y) && Object.keys(years[y] || {}).length > 0)
    .sort((a, b) => b - a);
}

/** Waist-to-height ratio to two decimals, or null without a waist and height. */
export function waistToHeight(waist, bodyStats) {
  const height = (Number(bodyStats?.heightFt) || 0) * 12 + (Number(bodyStats?.heightIn) || 0);
  return Number.isFinite(waist) && height > 0 ? Math.round((waist / height) * 100) / 100 : null;
}

/**
 * Turn the form's text into an entry. Blank fields are left out.
 * Returns { entry, errors: { field: message } }.
 */
export function parseEntry(draft) {
  const entry = {};
  const errors = {};
  for (const [key, f] of Object.entries(FIELDS)) {
    const text = String(draft?.[key] ?? '').trim();
    if (!text) continue;
    const n = Number(text);
    if (!Number.isFinite(n)) errors[key] = 'Enter a number';
    else if (n < f.min || n > f.max) errors[key] = `Check this: expected ${f.min}–${f.max} ${f.unit}`;
    else entry[key] = n;
  }
  const s = entry.systolic, d = entry.diastolic;
  if (s != null && d != null && s <= d) errors.systolic = 'The top number should be the higher one';
  if (s != null && d == null && !errors.diastolic) errors.diastolic = 'Enter both numbers';
  if (d != null && s == null && !errors.systolic) errors.systolic = 'Enter both numbers';
  return { entry, errors };
}
