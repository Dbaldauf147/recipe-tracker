/**
 * Should the spot editor suggest moving a place from "Want to try" to
 * "Visited"? Yes once you've scored it in the Ratings table while it is still
 * filed as want-to-try: rating a place is a pretty good sign you've been.
 *
 * `scores` is MY rating doc's `scores` map (category key → 1–5). Anything that
 * isn't a 1–5 number (a cleared star, junk) doesn't count as a rating.
 */
export function shouldSuggestVisited(status, scores) {
  if (status !== 'want-to-try') return false;
  if (!scores || typeof scores !== 'object') return false;
  return Object.values(scores).some(v => typeof v === 'number' && v >= 1 && v <= 5);
}
