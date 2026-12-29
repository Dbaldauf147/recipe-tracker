import { useState } from 'react';
import styles from './SidebarFlyout.module.css';

// Where there is no hover (touch), or the sidebar is the phone drawer, the
// entries unfold in place on tap instead of flying out beside the sidebar.
const TAP_TO_OPEN = '(hover: none), (max-width: 768px)';

/**
 * A classic-sidebar entry whose sub-pages stay hidden until it is pointed at.
 * Clicking the entry itself opens its first sub-page; on touch it toggles the
 * list. From the keyboard, focusing it opens the list and Escape closes it.
 */
export function SidebarFlyout({ item, view, onNav, itemClass, activeClass, iconClass }) {
  const [open, setOpen] = useState(false);
  const active = item.submenu.some(s => s.action === view);

  return (
    <div
      className={styles.wrap}
      onPointerEnter={e => { if (e.pointerType === 'mouse') setOpen(true); }}
      onPointerLeave={e => { if (e.pointerType === 'mouse') setOpen(false); }}
      onFocus={e => { if (e.target.matches(':focus-visible')) setOpen(true); }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}
    >
      <button
        className={`${itemClass}${active ? ` ${activeClass}` : ''}`}
        aria-expanded={open}
        onClick={() => {
          if (window.matchMedia(TAP_TO_OPEN).matches) {
            setOpen(o => !o);
          } else {
            setOpen(false);
            onNav(item.submenu[0]);
          }
        }}
      >
        <span className={`material-symbols-outlined ${iconClass}`}>{item.icon}</span>
        {item.label}
        <span className={`material-symbols-outlined ${styles.chevron}`} aria-hidden="true">chevron_right</span>
      </button>
      {open && (
        <div className={styles.flyout}>
          <div className={styles.panel} role="group" aria-label={item.label}>
            {item.submenu.map(sub => (
              <button
                key={sub.action}
                className={`${styles.subItem}${view === sub.action ? ` ${styles.subItemActive}` : ''}`}
                onClick={() => { setOpen(false); onNav(sub); }}
              >
                {sub.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
