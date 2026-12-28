// Saved Vercel deployments. Vercel deletes most after about 30 days, so a daily
// job (api/save-deployments.js) copies them to users/{uid}/deployments/{month},
// and older ones can be imported once from GitHub's own record. Each month is
// one JSON string, because a Firestore document can only index so many entries.

const LINKS = /^https:\/\/(github|vercel)\.com\//;
const link = v => (typeof v === 'string' && LINKS.test(v) ? v.slice(0, 300) : null);
const fromGitHub = d => String(d.id).startsWith('gh-');

/** The deployments in `list` that are well formed, with only the known fields. */
export function cleanDeployments(list) {
  return (Array.isArray(list) ? list : []).filter(d => d && d.id && Number.isFinite(d.at) && d.repo).map(d => ({
    id: String(d.id).slice(0, 80),
    at: d.at,
    repo: String(d.repo).slice(0, 100),
    sha: String(d.sha || '').slice(0, 40),
    state: String(d.state || '').slice(0, 20),
    title: String(d.title || '').slice(0, 200),
    pr: Number(d.pr) || null,
    prUrl: link(d.prUrl),
    url: link(d.url),
  }));
}

/**
 * Lists of deployments as one, newest first; a later list wins. GitHub's copy
 * of a deployment is dropped when Vercel's own is there.
 */
export function mergeDeployments(...lists) {
  const byId = new Map(lists.flat().map(d => [d.id, d]));
  const own = new Set([...byId.values()].filter(d => !fromGitHub(d) && d.sha).map(d => `${d.repo} ${d.sha}`));
  return [...byId.values()].filter(d => !fromGitHub(d) || !own.has(`${d.repo} ${d.sha}`)).sort((a, b) => b.at - a.at);
}

export const monthOf = at => new Date(at).toISOString().slice(0, 7);

/** A month document's deployments. Throws if it can't be read, so it is never overwritten as empty. */
export const readMonth = doc => (doc?.rows ? cleanDeployments(JSON.parse(doc.rows)) : []);

/** { 'YYYY-MM': deployments }. */
export function byMonth(list) {
  const out = {};
  for (const d of list) (out[monthOf(d.at)] ||= []).push(d);
  return out;
}

/** `list` added to the saved month documents → { month: document } for those that changed. */
export function addToMonths(saved, list) {
  const out = {};
  for (const [month, rows] of Object.entries(byMonth(cleanDeployments(list)))) {
    const next = JSON.stringify(mergeDeployments(readMonth(saved[month]), rows));
    if (next !== saved[month]?.rows) out[month] = { rows: next };
  }
  return out;
}

/**
 * The first day from which every deployment is on record. `kept` is the first
 * day Vercel itself still has in full. Saved history only reaches further back
 * if saving never stopped for long enough to leave a hole before `kept`.
 */
export function completeSince(log, kept) {
  const from = log?.completeFrom;
  return from && from < kept && log.savedTo >= kept ? from : kept;
}
