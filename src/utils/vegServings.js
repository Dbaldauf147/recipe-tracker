// Veg servings for one ingredient, from its name and weight.
//
// Names are matched on whole words: as plain text, "pea" is also in pear, peach,
// peanut and chickpea.
import { containsWords } from './sheetMatch.js';

// 1 serving of vegetables ≈ 80g (WHO standard)
const VEG_SERVING_GRAMS = 80;

const VEGETABLE_KEYWORDS = [
  'spinach', 'kale', 'broccoli', 'broccolini', 'cauliflower', 'carrot', 'celery',
  'bell pepper', 'pepper', 'zucchini', 'cucumber', 'asparagus',
  'green bean', 'string bean', 'bean sprout', 'pea', 'corn', 'eggplant',
  'cabbage', 'brussels sprout', 'brussel sprout', 'lettuce', 'arugula',
  'collard green', 'sweet potato', 'potato', 'beet', 'radish',
  'mushroom', 'shiitake', 'tomato', 'onion', 'shallot', 'leek',
  'artichoke', 'squash', 'pumpkin', 'turnip', 'parsnip', 'okra',
  'bok choy', 'chard', 'watercress', 'endive', 'fennel',
  'spring mix', 'coleslaw', 'beetroot', 'sweetcorn', 'edamame', 'green pea',
  'cauliflower rice', 'spaghetti squash',
  // Alliums and aromatics. They're used in small amounts, so they contribute
  // fractions of a serving rather than whole ones — but they were counting as
  // zero, which is wrong: a bunch of scallions in a bowl is real vegetable.
  // 'onion', 'shallot' and 'leek' were already above; 'scallion' isn't
  // an 'onion' by name, which is why it scored nothing.
  'scallion', 'green onion', 'spring onion', 'chive', 'garlic', 'ginger',
];

// Ingredient forms that are NOT real vegetable servings
const VEG_EXCLUDE = [
  'powder', 'stock', 'broth', 'oil', 'extract', 'seasoning',
  'sauce', 'vinegar', 'dried', 'flakes', 'paste',
  // Foods that merely carry an allium's name in them. Without these,
  // 'garlic bread' and 'gingerbread' would both score as vegetables.
  'garlic bread', 'garlic salt', 'garlic butter',
  'pea protein',
  'gingerbread', 'ginger ale', 'ginger beer', 'ginger snap',
];

// Lentils, beans and chickpeas. Counted by cooked weight.
const PULSES = [
  'lentil', 'bean', 'soybean', 'chickpea', 'chick pea', 'garbanzo', 'cannellini',
  'split pea', 'black eyed pea',
];

// Eaten fresh, so weighed as they are even though the name says bean.
const FRESH_BEANS = ['green bean', 'string bean', 'bean sprout'];

// Things made from pulses, and beans that aren't food in that sense.
const NOT_PULSES = [
  'flour', 'pasta', 'noodle', 'thread', 'protein', 'chip', 'powder', 'oil', 'sauce', 'paste',
  'stock', 'broth', 'extract', 'seasoning', 'milk',
  'coffee', 'espresso', 'vanilla', 'cocoa', 'cacao', 'jelly',
];

/** Dried pulses take on water: 1 g dry is about 2.5 g cooked. */
const COOKED_PER_DRY_GRAM = 2.5;

const hasAny = (name, list) => list.some(words => containsWords(name, words));

const isPulse = (name) => hasAny(name, PULSES) && !hasAny(name, FRESH_BEANS) && !hasAny(name, NOT_PULSES);

const isDry = (name) => hasAny(name, ['dried', 'dry']) && !hasAny(name, ['roasted']);

export function isVegetable(ingredientName) {
  // Before the exclusions, where "dried" is there for herbs.
  if (isPulse(ingredientName)) return true;
  const lower = (ingredientName || '').toLowerCase();
  if (VEG_EXCLUDE.some(ex => lower.includes(ex))) return false;
  return hasAny(lower, VEGETABLE_KEYWORDS);
}

export function computeVegServings(ingredientName, grams) {
  if (!isVegetable(ingredientName)) return 0;
  const eaten = isPulse(ingredientName) && isDry(ingredientName) ? grams * COOKED_PER_DRY_GRAM : grams;
  return Math.round((eaten / VEG_SERVING_GRAMS) * 10) / 10;
}
