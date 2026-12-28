import { useEffect, useState } from 'react';

const DAY = 86400000;
const REFRESH_MS = 60000;

/**
 * Vercel production deployments over the last `days`, refreshed every minute
 * while the page is on screen. → { list: [...] | null, error, code }
 */
export function useDeployments(user, days) {
  const [state, setState] = useState({ list: null, error: '', code: '' });

  useEffect(() => {
    if (!user?.uid) return;
    let stopped = false;
    async function load(since) {
      try {
        const res = await fetch(`/api/deployments?since=${since}`, { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
        const body = await res.json().catch(() => ({}));
        if (stopped) return false;
        if (!res.ok) { setState(s => ({ ...s, error: body.error || 'Could not load deployments.', code: body.code || '' })); return false; }
        // Kept by id: a refresh updates the states of recent ones and adds new ones.
        setState(s => ({ list: [...new Map([...(s.list || []), ...body.deployments].map(d => [d.id, d])).values()], error: '', code: '' }));
        return true;
      } catch {
        if (!stopped) setState(s => ({ ...s, error: 'Could not load deployments.', code: '' }));
        return false;
      }
    }
    // The whole range until it has arrived once, then only the last day.
    let complete = false;
    let busy = false;
    async function refresh() {
      if (busy || document.visibilityState !== 'visible') return;
      busy = true;
      const ok = await load(Date.now() - (complete ? 1 : days) * DAY);
      complete ||= ok;
      busy = false;
    }
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => { stopped = true; clearInterval(timer); };
  }, [user, days]);

  return state;
}
