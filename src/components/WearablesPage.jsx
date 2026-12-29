import { WhoopPage } from './WhoopPage';
import { OuraPage } from './OuraPage';
import { CombinedWearables } from './CombinedWearables';
import styles from './WearablesPage.module.css';

const LABELS = { wearables: 'Combined', whoop: 'Whoop', oura: 'Oura' };

/**
 * Whoop and Oura behind one Settings entry: one tab for both together, then a
 * tab each. `tab` is still the page's own view key, so old #whoop / #oura
 * links, the return from either sign-in, and the owner's per-page visibility
 * switch all work per device.
 * `tabs` holds only the ones this account may see.
 */
export function WearablesPage({ tab, tabs, onTab, user, ouraReturned, onClose }) {
  return (
    <>
      {tabs.length > 1 && (
        <div className={styles.tabs} role="tablist" aria-label="Wearable">
          {tabs.map(key => (
            <button
              key={key}
              role="tab"
              aria-selected={key === tab}
              className={`${styles.tab}${key === tab ? ` ${styles.tabActive}` : ''}`}
              onClick={() => { if (key !== tab) onTab(key); }}
            >
              {LABELS[key]}
            </button>
          ))}
        </div>
      )}
      {tab === 'wearables' && <CombinedWearables user={user} onTab={onTab} onClose={onClose} />}
      {tab === 'oura' && <OuraPage user={user} returned={ouraReturned} onClose={onClose} />}
      {tab === 'whoop' && <WhoopPage user={user} onClose={onClose} />}
    </>
  );
}
