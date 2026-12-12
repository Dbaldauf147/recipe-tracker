// A restaurant shared from the Eating Out page as a prep-day.com link.
//
// The app writes sharedLinks/{token} = { spot, createdBy, createdByName } and
// texts `https://prep-day.com?spot=<token>`. The spot is a SNAPSHOT of only
// what a friend needs to find the place — name, categories, area, what to
// order, address, links. Notes, ratings and who you went with never leave the
// phone, so there is nothing private for this page to leak.

const TOKEN_RE = /^[A-Za-z0-9]{6,40}$/;

/** The token from `?spot=T`, tolerating a pasted-on full stop or `**`; else null. */
export function spotShareToken(search) {
  const raw = new URLSearchParams(search || '').get('spot');
  if (raw == null) return null;
  const token = raw.trim().replace(/[^A-Za-z0-9]+$/, '');
  return TOKEN_RE.test(token) ? token : '';
}

const MAPS_LINK_RE = /^https?:\/\/(www\.)?(google\.[^/]+\/maps|maps\.google\.|maps\.app\.goo\.gl|goo\.gl\/maps)/i;

export function isMapsLink(url) {
  return MAPS_LINK_RE.test(String(url || '').trim());
}

/**
 * Where "Open in Google Maps" goes. The saved link wins when it IS a Google
 * Maps link — that's the exact place, not a search — then a search on the
 * name and address, the coordinates, or the name and area.
 */
export function spotMapsUrl(spot) {
  const s = spot || {};
  if (isMapsLink(s.url)) return String(s.url).trim();
  const name = String(s.name || '').trim();
  const address = String(s.address || '').trim();
  let query = '';
  if (address) query = name ? `${name}, ${address}` : address;
  else if (Number.isFinite(s.lat) && Number.isFinite(s.lng)) query = `${s.lat},${s.lng}`;
  else if (name) query = [name, ...(s.locations || [])].map(x => String(x || '').trim()).filter(Boolean).join(', ');
  return query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}` : '';
}

/** The spot's own link (Instagram, website) when it's a web link and not the maps one. */
export function spotWebsiteUrl(spot) {
  const v = String(spot?.url || '').trim();
  if (!v || /\s/.test(v) || isMapsLink(v)) return '';
  if (/^https?:\/\//i.test(v)) return v;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return '';   // javascript:, mailto:, …
  return /^[^/]+\.[a-z]{2,}(\/|$|\?|#)/i.test(v) ? `https://${v}` : '';
}

/** Categories, merging the legacy `categories` field into `cuisines`, de-duplicated. */
export function spotCategoryList(spot) {
  const seen = new Set();
  const out = [];
  for (const c of [...(spot?.cuisines || []), ...(spot?.categories || [])]) {
    const t = String(c || '').trim();
    if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
  }
  return out;
}
