import { useEffect, useState } from 'react';
import { loadSharedSpot } from '../utils/firestoreSync';
import { spotMapsUrl, spotWebsiteUrl, spotCategoryList } from '../utils/spotShareLink';
import styles from './SharedSpotPage.module.css';

/**
 * A restaurant someone texted you from Prep Day — no account, no login.
 *
 * Whoever opens this wants one of two things: to know what the place is, and
 * to get there. So the page is the place's card and a big Google Maps button,
 * with the sender's name on top so the link doesn't read like spam.
 */
export function SharedSpotPage({ token }) {
  const [data, setData] = useState(null);
  const [state, setState] = useState(token ? 'loading' : 'missing'); // loading | ready | missing | error

  useEffect(() => {
    let cancelled = false;
    if (!token) return undefined;
    loadSharedSpot(token)
      .then(d => {
        if (cancelled) return;
        if (!d) { setState('missing'); return; }
        setData(d);
        setState('ready');
        if (d.spot?.name) document.title = `${d.spot.name} · Prep Day`;
      })
      .catch(() => { if (!cancelled) setState('error'); });
    return () => { cancelled = true; };
  }, [token]);

  const brandBar = (
    <header className={styles.brandBar}>
      <a className={styles.brandLink} href={window.location.origin}>
        <img className={styles.brandLogo} src="/prep-day-logo.png" alt="" />
        <span className={styles.brandName}>Prep Day</span>
      </a>
      <a className={styles.brandCta} href={window.location.origin}>Try it free</a>
    </header>
  );

  if (state !== 'ready') {
    return (
      <div className={styles.page}>
        {brandBar}
        <div className={styles.status}>
          {state === 'loading' && 'Loading…'}
          {state === 'missing' && 'This link has expired or was turned off.'}
          {state === 'error' && (
            <>
              Couldn’t load this place.
              <button className={styles.retry} onClick={() => window.location.reload()}>Try again</button>
            </>
          )}
        </div>
      </div>
    );
  }

  const spot = data.spot;
  const name = String(spot.name || '').trim() || 'A place to eat';
  const categories = spotCategoryList(spot);
  const locations = (spot.locations || []).map(l => String(l || '').trim()).filter(Boolean);
  const dish = String(spot.dish || '').trim();
  const address = String(spot.address || '').trim();
  const mapsUrl = spotMapsUrl(spot);
  const website = spotWebsiteUrl(spot);
  const image = /^https:\/\//i.test(String(spot.imageUrl || '')) ? spot.imageUrl : '';

  return (
    <div className={styles.page}>
      {brandBar}
      <main className={styles.container}>
        <p className={styles.from}>
          {data.sharedByName ? `${data.sharedByName} thinks you should try` : 'Someone thinks you should try'}
        </p>
        <article className={styles.card}>
          {image && <img className={styles.photo} src={image} alt="" />}
          <div className={styles.body}>
            <h1 className={styles.name}>{name}</h1>
            {(categories.length > 0 || locations.length > 0) && (
              <div className={styles.chips}>
                {categories.map(c => <span key={`c-${c}`} className={styles.chip}>{c}</span>)}
                {locations.map(l => <span key={`l-${l}`} className={`${styles.chip} ${styles.chipPlace}`}>{l}</span>)}
              </div>
            )}
            {dish && (
              <p className={styles.dish}><span className={styles.label}>Get</span>{dish}</p>
            )}
            {address && <p className={styles.address}>{address}</p>}
            <div className={styles.actions}>
              {mapsUrl && (
                <a className={styles.primary} href={mapsUrl} target="_blank" rel="noopener noreferrer">
                  Open in Google Maps
                </a>
              )}
              {website && (
                <a className={styles.secondary} href={website} target="_blank" rel="noopener noreferrer">
                  Website / Instagram
                </a>
              )}
            </div>
          </div>
        </article>
        <p className={styles.foot}>
          Keep your own list of places to try with <a href={window.location.origin}>Prep Day</a>.
        </p>
      </main>
    </div>
  );
}

export default SharedSpotPage;
