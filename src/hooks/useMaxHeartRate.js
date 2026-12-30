import { useState, useEffect } from 'react';
import { loadField, saveField } from '../utils/firestoreSync';
import { estimateMaxHeartRate, isMaxHeartRate } from '../utils/heartRateZones';

function estimateFromBodyStats() {
  try { return estimateMaxHeartRate(JSON.parse(localStorage.getItem('sunday-body-stats'))?.age); } catch { return null; }
}

/** Your max heart rate: what you entered, else an estimate from your age. */
export function useMaxHeartRate(user) {
  const [own, setOwn] = useState(null);
  const [estimate] = useState(estimateFromBodyStats);
  useEffect(() => {
    if (!user?.uid) return undefined;
    let cancelled = false;
    loadField(user.uid, 'maxHeartRate').then(v => { if (!cancelled && isMaxHeartRate(v)) setOwn(v); });
    return () => { cancelled = true; };
  }, [user?.uid]);
  return {
    value: own || estimate,
    own,
    estimate,
    // null goes back to the estimate.
    save: (v) => { setOwn(v); return saveField(user.uid, 'maxHeartRate', v); },
  };
}
