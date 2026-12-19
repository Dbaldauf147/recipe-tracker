// "Fill my Amazon cart" — turn the shopping list's per-item product links into
// one Amazon add-to-cart URL. No API key, no login: Amazon's cart-add endpoint
// takes ASIN.n / Quantity.n pairs and shows a confirm page that drops them all
// into the cart.
//
// The product choice is the user's, made once per ingredient: whatever link is
// set on the item (shopLinks, or the ingredient DB / recipe link from the
// website). If that link is an Amazon or Whole Foods product page we can read
// the ASIN out of it; anything else (a Trader Joe's page, a short a.co link we
// can't resolve offline) is reported back as "no Amazon product yet".
//
// Same logic as the PrepDay phone app's src/utils/amazonCart.ts — keep the two
// in step. Pure, so it runs under `npm test`.

const ASIN_RE = /^[A-Z0-9]{10}$/;

/** True for amazon.com, smile.amazon.com, amazon.co.uk, … */
function isAmazonHost(host) {
  return /(^|\.)amazon\.[a-z.]+$/i.test(host);
}

function isWholeFoodsHost(host) {
  return /(^|\.)wholefoodsmarket\.com$/i.test(host);
}

/**
 * The ASIN in an Amazon or Whole Foods product link, upper-cased, or null.
 *
 * Amazon:      /dp/B07…, /gp/product/B07…, /gp/aw/d/B07…, /o/ASIN/B07…, ?asin=B07…
 * Whole Foods: /product/365-by-whole-foods-market-…-b074h5qzqk (ASIN is the
 *              last dash-separated piece of the slug).
 */
export function extractAsin(link) {
  const raw = (link || '').trim();
  if (!raw) return null;
  // A bare 10-char ASIN pasted on its own is fine too.
  if (ASIN_RE.test(raw.toUpperCase()) && /\d/.test(raw)) return raw.toUpperCase();
  // Split by hand rather than `new URL()`: React Native's URL leaves
  // hostname / pathname / searchParams unimplemented on some versions.
  const m0 = raw.match(/^(?:https?:\/\/)?([^/?#]+)([^?#]*)(?:\?([^#]*))?/i);
  if (!m0) return null;
  const host = m0[1].replace(/:\d+$/, '');
  const pathname = m0[2] || '/';
  const query = m0[3] || '';
  if (isAmazonHost(host)) {
    const m = pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d|o\/ASIN|exec\/obidos\/ASIN)\/([A-Za-z0-9]{10})(?:[/?]|$)/);
    if (m) return m[1].toUpperCase();
    const q = query.match(/(?:^|&)asin=([A-Za-z0-9]{10})(?:&|$)/i);
    if (q) return q[1].toUpperCase();
    return null;
  }

  if (isWholeFoodsHost(host)) {
    const m = pathname.match(/\/product\/[^/]*?-?([A-Za-z0-9]{10})\/?$/);
    // ASINs for grocery start with B0; require that here so a slug that just
    // happens to end in a 10-letter word isn't mistaken for one.
    if (m && /^b0/i.test(m[1])) return m[1].toUpperCase();
    return null;
  }

  return null;
}

/** Amazon caps the cart-add form; stay well inside it. */
export const MAX_CART_LINES = 50;

/** lines: [{ asin, quantity }] → add-to-cart URL, or null when empty. */
export function buildAmazonCartUrl(lines, baseUrl = 'https://www.amazon.com') {
  if (lines.length === 0) return null;
  const params = lines.slice(0, MAX_CART_LINES).map((l, i) => {
    const n = i + 1;
    const qty = Math.max(1, Math.round(l.quantity || 1));
    return `ASIN.${n}=${encodeURIComponent(l.asin)}&Quantity.${n}=${qty}`;
  });
  return `${baseUrl}/gp/aws/cart/add.html?${params.join('&')}`;
}

/**
 * items: [{ name, link, quantity? }] →
 *   { lines: [{ asin, quantity, names }], missing: [name], url | null }
 * Quantity defaults to 1 package — recipe grams don't map to package counts.
 */
export function planAmazonCart(items) {
  const byAsin = new Map();
  const missing = [];
  for (const item of items) {
    const asin = extractAsin(item.link);
    if (!asin) { missing.push(item.name); continue; }
    const qty = Math.max(1, Math.round(item.quantity || 1));
    const existing = byAsin.get(asin);
    if (existing) {
      existing.quantity += qty;
      existing.names.push(item.name);
    } else {
      byAsin.set(asin, { asin, quantity: qty, names: [item.name] });
    }
  }
  const lines = Array.from(byAsin.values());
  return { lines, missing, url: buildAmazonCartUrl(lines) };
}
