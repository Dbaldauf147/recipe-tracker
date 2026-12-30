// This browser's copy of the meal log — the one place that reads or writes it.
//
// Years of meals outgrow localStorage (about 5 MB for everything the site
// keeps). The write then throws, and callers that swallowed it left the copy on
// disk stuck at whatever last fit, or at just the days edited since. Everything
// reading that copy was then wrong while the Prepare grid, which holds the log
// in memory, looked right: the Week Plan's tiles said 29% tracked beside a grid
// saying 86%, and the quick map's Travel day button seemed to do nothing.
//
// So when the whole log doesn't fit, this tab keeps it in memory and every
// reader here gets that; the disk gets the newest stretch of days, for the next
// page load to start from until the server's copy arrives.

export const DAILY_LOG_KEY = 'sunday-daily-log';
/** How many of the newest days to try to keep on disk, largest first. */
export const FALLBACK_DAYS = [365, 180, 90, 45, 21, 0];
/** Left free when falling back, so the site's other saves still fit. */
export const HEADROOM = 200_000;

const isLog = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** `log` cut to its newest `count` days, always with `keepDates`. */
export function newestDays(log, count, keepDates = []) {
  const dates = Object.keys(log).sort();
  const keep = new Set([...dates.slice(Math.max(0, dates.length - count)), ...keepDates]);
  return Object.fromEntries(dates.filter(d => keep.has(d)).map(d => [d, log[d]]));
}

export function createDailyLogLocal(storage, { headroom = HEADROOM } = {}) {
  let memory = null; // the whole log, only while the disk can't hold it

  function readDisk() {
    try {
      const v = JSON.parse(storage.getItem(DAILY_LOG_KEY));
      return isLog(v) ? v : {};
    } catch {
      return {};
    }
  }

  return {
    /** The whole log. Treat it as read-only. */
    read: () => memory || readDisk(),

    /**
     * Replace the log. `keepDates` (edits not saved to the server yet) stay on
     * disk however little fits: a reload has nowhere else to get them from.
     */
    write(log, keepDates = []) {
      try {
        storage.setItem(DAILY_LOG_KEY, JSON.stringify(log));
        memory = null;
        return;
      } catch { /* full: fall back below */ }
      memory = log;
      for (const count of FALLBACK_DAYS) {
        const json = JSON.stringify(newestDays(log, count, keepDates));
        try {
          // Padded first to prove there's room to spare (JSON ignores spaces).
          if (count > 0) storage.setItem(DAILY_LOG_KEY, json + ' '.repeat(headroom));
          storage.setItem(DAILY_LOG_KEY, json);
          return;
        } catch { /* try fewer days */ }
      }
    },

    /** Another tab wrote the disk copy: take its days over the ones held here. */
    absorbDisk() {
      if (memory) memory = { ...memory, ...readDisk() };
    },

    /** Forget the copy in memory (a different account is signing in). */
    forget() { memory = null; },
  };
}

const noStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const local = createDailyLogLocal(typeof localStorage !== 'undefined' ? localStorage : noStorage);

export const readDailyLog = local.read;
export const writeDailyLog = local.write;
export const forgetDailyLog = local.forget;

if (typeof window !== 'undefined' && window.addEventListener) {
  // Registered as this module loads, so it runs before any page's own
  // `storage` listener re-reads the log.
  window.addEventListener('storage', (e) => { if (e.key === DAILY_LOG_KEY) local.absorbDisk(); });
}
