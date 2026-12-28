// Production deployments across every Vercel project, for the Claude Usage page
// and the owner's weekly email.
/* global process */
const API = 'https://api.vercel.com/v7/deployments';
export const VERCEL_TEAM = process.env.DEPLOYMENTS_TEAM || 'dan-baldaufs-projects';
const DAY = 86400000;
const WINDOW_DAYS = 7; // read side by side: paging a busy year in one line is too slow
const AT_ONCE = 6;
const MAX_PAGES = 30; // per window, so a paging bug can't loop for ever

/** "Merge pull request #12 from x/y\n\nTitle" or "Title (#12)" → { title, pr }. */
export function changeTitle(message) {
  const lines = String(message || '').split('\n').map(l => l.trim()).filter(Boolean);
  const merge = lines[0]?.match(/^Merge pull request #(\d+)\b/);
  if (merge) return { title: lines[1] || lines[0], pr: Number(merge[1]) };
  const squash = lines[0]?.match(/^(.*\S)\s+\(#(\d+)\)$/);
  return squash ? { title: squash[1], pr: Number(squash[2]) } : { title: lines[0] || '', pr: null };
}

/** The few fields the page shows. */
export function compactDeployment(d) {
  const m = d.meta || {};
  const repo = m.githubCommitRepo || m.githubRepo || d.name;
  const org = m.githubCommitOrg || m.githubOrg;
  const { title, pr } = changeTitle(m.githubCommitMessage || m.gitCommitMessage);
  return {
    id: d.uid,
    at: d.createdAt ?? d.created,
    repo,
    sha: m.githubCommitSha || m.gitCommitSha || '',
    state: d.readyState || d.state || '',
    title: title.slice(0, 200),
    pr,
    prUrl: pr && org ? `https://github.com/${org}/${repo}/pull/${pr}` : null,
    url: d.inspectorUrl || null,
  };
}

export class VercelError extends Error {
  constructor(status) {
    super(`Vercel answered ${status}`);
    this.status = status;
  }
}

/** Every production deployment made from `since` to `now` (ms), newest first. */
export async function listDeployments({ token, team, since, now = Date.now(), get = fetch }) {
  const found = new Map();
  const windows = [];
  for (let to = now; to > since; to -= WINDOW_DAYS * DAY) windows.push([Math.max(since, to - WINDOW_DAYS * DAY), to]);

  async function readWindow([from, to]) {
    let until = to;
    for (let page = 0; page < MAX_PAGES && until; page += 1) {
      const q = new URLSearchParams({ target: 'production', limit: '100', since: String(from), until: String(until) });
      if (team) q.set('slug', team);
      const res = await get(`${API}?${q}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new VercelError(res.status);
      const body = await res.json();
      for (const d of body.deployments || []) found.set(d.uid, compactDeployment(d));
      until = body.pagination?.next || null;
    }
  }
  const worker = async () => { while (windows.length) await readWindow(windows.shift()); };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return [...found.values()].filter(d => d.at >= since).sort((a, b) => b.at - a.at);
}
