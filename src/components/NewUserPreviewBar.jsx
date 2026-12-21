import { useEffect, useRef, useState } from 'react';
import { IS_NEW_USER_PREVIEW } from '../utils/newUserPreview';
import { resetNewUserPreview } from '../utils/installNewUserPreview';
import styles from './NewUserPreviewBar.module.css';

/**
 * The only thing on /new-user that a real new user wouldn't see. Folded to a
 * small button so it doesn't cover the screens being looked at (at full width
 * it sat on top of onboarding's Continue on a phone); tap to open, tap to reset.
 */
export function NewUserPreviewBar() {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    function close(e) {
      if (!ref.current?.contains(e.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  if (!IS_NEW_USER_PREVIEW) return null;
  return (
    <div ref={ref} className={styles.bar}>
      <button
        type="button"
        className={styles.toggle}
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        aria-label="New user preview options"
      >
        {open ? '×' : '↺'}
      </button>
      {open && (
        <button type="button" className={styles.reset} onClick={resetNewUserPreview}>
          Reset to default
        </button>
      )}
    </div>
  );
}
