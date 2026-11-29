// A recipe's frequency, read the same way everywhere: 'common' | 'rare' |
// 'toTry' | 'retired'.
//
// "To Try" is stored under TWO spellings. This site writes `toTry`; the mobile
// app (and its share extension, for an Instagram/TikTok save) writes `to-try`.
// Anything comparing the raw field against 'toTry' silently treats the phone's
// To Try recipes as ordinary ones — which is how a never-cooked recipe saved
// from the phone landed at the top of Suggested Meals.

const TO_TRY_SPELLINGS = new Set(['totry', 'to-try', 'to_try', 'to try']);

export function recipeFrequency(recipe) {
  const raw = String(recipe?.frequency || '').trim();
  if (!raw) return 'common';
  if (TO_TRY_SPELLINGS.has(raw.toLowerCase())) return 'toTry';
  return raw;
}
