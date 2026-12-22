/**
 * The locations for an account that hasn't saved a list: the places it has
 * trained, most sessions first (ties to the more recent), then a couple of
 * general ones. The first is where a new workout starts.
 *
 * ⚠️ MIRRORS the phone app's defaultGyms in src/utils/gymList.ts — keep in sync.
 */
export function defaultGyms(workouts) {
  const used = new Map();
  for (const w of Array.isArray(workouts) ? workouts : []) {
    const name = typeof w?.gym === 'string' ? w.gym.trim() : '';
    if (!name) continue;
    const date = String(w.date || '');
    const g = used.get(name.toLowerCase());
    if (!g) used.set(name.toLowerCase(), { name, count: 1, last: date });
    else { g.count += 1; if (date > g.last) g.last = date; }
  }
  if (used.size === 0) return ['Gym', 'Home', 'Other'];
  return [
    ...[...used.values()].sort((a, b) => b.count - a.count || b.last.localeCompare(a.last)).map(g => g.name),
    ...['Home', 'Other'].filter(g => !used.has(g.toLowerCase())),
  ];
}
