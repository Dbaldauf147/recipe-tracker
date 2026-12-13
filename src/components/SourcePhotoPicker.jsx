import { useEffect, useState } from 'react';
import { fetchSourceImages, proxiedImageUrl, sourcePhotoDataUrl } from '../utils/sourcePhoto';
import styles from './RecipeForm.module.css';

// Smaller than this is an icon or a button, not a photo of the dish.
const MIN_PHOTO_PX = 150;

/**
 * Import review: the photos on the recipe's source (the website's pictures, the
 * video's cover frame, a photo post's slides) as tiles. Picking one hands its
 * compressed data URL to `onChange`; it becomes the recipe's photo on save.
 */
export function SourcePhotoPicker({ sourceUrl, value, onChange }) {
  const [images, setImages] = useState([]);
  const [status, setStatus] = useState('idle'); // idle | loading | done
  const [hidden, setHidden] = useState(() => new Set());
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setImages([]);
    setHidden(new Set());
    setError('');
    if (!sourceUrl) { setStatus('idle'); return undefined; }
    setStatus('loading');
    fetchSourceImages(sourceUrl).then(list => {
      if (cancelled) return;
      setImages(list);
      setStatus('done');
    });
    return () => { cancelled = true; };
  }, [sourceUrl]);

  if (status === 'idle') return null;

  const hide = url => setHidden(prev => new Set(prev).add(url));
  const visible = images.filter(url => !hidden.has(url));

  async function pick(url) {
    if (value?.url === url) { onChange(null); return; }
    setPending(url);
    setError('');
    try {
      const dataUrl = await sourcePhotoDataUrl(url);
      onChange({ url, dataUrl });
    } catch (err) {
      setError(err.message || "Couldn't load that photo.");
    } finally {
      setPending('');
    }
  }

  return (
    <div className={styles.sourcePhotos} data-testid="source-photo-picker">
      <div className={styles.sourcePhotosHead}>
        <span className={styles.sourcePhotosTitle}>Photo</span>
        {value && (
          <button type="button" className={styles.sourcePhotosClear} onClick={() => onChange(null)}>
            No photo
          </button>
        )}
      </div>
      {status === 'loading' ? (
        <p className={styles.sourcePhotosHint}>Looking for photos on the source...</p>
      ) : visible.length === 0 ? (
        <p className={styles.sourcePhotosHint}>No photos found on the source.</p>
      ) : (
        <>
          <p className={styles.sourcePhotosHint}>
            {value ? 'This photo will be saved with the recipe.' : 'Tap a photo from the source to use it for this recipe.'}
          </p>
          <div className={styles.sourcePhotoGrid}>
            {visible.map(url => {
              const selected = value?.url === url;
              return (
                <button
                  key={url}
                  type="button"
                  className={`${styles.sourcePhotoTile} ${selected ? styles.sourcePhotoTileSelected : ''}`}
                  onClick={() => pick(url)}
                  disabled={!!pending}
                  aria-pressed={selected}
                  title={selected ? 'Using this photo (tap to remove)' : 'Use this photo'}
                  data-testid="source-photo-tile"
                >
                  <img
                    src={proxiedImageUrl(url)}
                    alt=""
                    loading="lazy"
                    onError={() => hide(url)}
                    onLoad={e => {
                      const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                      if (w < MIN_PHOTO_PX || h < MIN_PHOTO_PX) hide(url);
                    }}
                  />
                  {selected && <span className={styles.sourcePhotoCheck} aria-hidden="true">&#10003;</span>}
                  {pending === url && <span className={styles.sourcePhotoBusy}>Loading...</span>}
                </button>
              );
            })}
          </div>
        </>
      )}
      {error && <p className={styles.sourcePhotosError}>{error}</p>}
    </div>
  );
}
