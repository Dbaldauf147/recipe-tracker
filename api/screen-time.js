/**
 * App screen time from iOS Shortcuts automations (see lib/screenTime.js).
 *
 * Same per-user Siri token as /api/shopping-add, so the PrepDay app's
 * Preferences page can hand out ready-to-paste URLs.
 *
 *   GET /api/screen-time?uid=…&token=…&event=open     Instagram opened
 *   GET /api/screen-time?uid=…&token=…&event=close    Instagram closed
 *   GET /api/screen-time?uid=…&token=…&event=threshold&minutes=N
 *        Screen Time usage mark from the PrepDay app's DeviceActivity
 *        monitor: N minutes used today (stored as the day's minimum total)
 *   GET /api/screen-time?uid=…&token=…&action=email   email today's summary
 *   GET /api/screen-time?uid=…&token=…                summary as JSON
 *
 * Optional: app=<slug> (default instagram), tz=<IANA zone> (default Eastern).
 * POST with the same fields in a JSON body works too.
 *
 * The email only ever goes to the account's own address: the token is pasted
 * into Shortcuts, so it must not be able to mail anyone else.
 */

/* global process */
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { sendMail } from '../lib/mailer.js';
import {
  applyEvent, applyThreshold, cleanApp, cleanTz, dateKeyIn, summarizeScreenTime, renderScreenTimeEmail, fmtMinutes,
} from '../lib/screenTime.js';

if (getApps().length === 0) {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT
    ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
    : null;
  if (serviceAccount) initializeApp({ credential: cert(serviceAccount) });
  else initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'sunday-routine' });
}

const db = getFirestore();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function accountEmail(uid, userData) {
  const fromDoc = String(userData?.email || '').trim();
  if (EMAIL_RE.test(fromDoc)) return fromDoc;
  try {
    const rec = await getAuth().getUser(uid);
    return EMAIL_RE.test(rec.email || '') ? rec.email : null;
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Use GET or POST' });
  }
  const params = (req.method === 'GET' ? req.query : req.body) || {};
  const { uid, token, event, action } = params;

  if (!uid || typeof uid !== 'string') return res.status(400).json({ error: 'Missing uid' });
  if (!token) return res.status(401).json({ error: 'Missing token' });
  const app = cleanApp(params.app);
  if (!app) return res.status(400).json({ error: 'app must be a short name like "instagram"' });
  const tz = cleanTz(params.tz);
  if (event && event !== 'open' && event !== 'close' && event !== 'threshold') {
    return res.status(400).json({ error: 'event must be "open", "close" or "threshold"' });
  }

  let userSnap;
  try {
    userSnap = await db.collection('users').doc(uid).get();
  } catch (err) {
    console.error('screen-time user lookup error:', err);
    return res.status(500).json({ error: 'User lookup failed' });
  }
  const userData = userSnap.exists ? userSnap.data() : null;
  if (!userData?.siriToken || token !== userData.siriToken) {
    return res.status(401).json({ error: 'Invalid token' });
  }

  const ref = db.doc(`users/${uid}/data/screenTime`);
  const now = Date.now();

  try {
    if (event === 'threshold') {
      const result = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const todayKey = dateKeyIn(now, tz);
        const prev = snap.exists ? snap.data()?.days?.[todayKey]?.[app] : undefined;
        const next = applyThreshold(prev, params.minutes, now, tz);
        if (!next) return null;
        tx.set(ref, {
          days: { [next.dateKey]: { [app]: next.seconds } },
          lastThresholdAt: now,
          updatedAt: now,
        }, { merge: true });
        return next;
      });
      return res.status(200).json({ ok: true, event, app, ...(result ? { recorded: result } : { ignored: true }) });
    }

    if (event) {
      const result = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const prevOpenAt = snap.exists ? snap.data()?.open?.[app] : undefined;
        const { openAt, credit } = applyEvent(prevOpenAt, event, now, tz);
        const update = { open: { [app]: openAt ?? FieldValue.delete() }, updatedAt: now };
        if (credit) {
          update.days = { [credit.dateKey]: { [app]: FieldValue.increment(credit.seconds) } };
        }
        tx.set(ref, update, { merge: true });
        return credit;
      });
      return res.status(200).json({
        ok: true,
        event,
        app,
        ...(result ? { credited: result } : {}),
      });
    }

    const snap = await ref.get();
    const days = snap.exists ? (snap.data()?.days || {}) : {};
    const summary = summarizeScreenTime(days, dateKeyIn(now, tz), app);

    if (action === 'email') {
      const to = await accountEmail(uid, userData);
      if (!to) return res.status(400).json({ error: 'No email address on this account' });
      const mail = renderScreenTimeEmail(summary);
      await sendMail({ to, ...mail });
      return res.status(200).json({ ok: true, sentTo: to, subject: mail.subject });
    }
    if (action) return res.status(400).json({ error: 'action must be "email"' });

    return res.status(200).json({
      ok: true,
      ...summary,
      text: `${fmtMinutes(summary.today)} today · 7-day avg ${fmtMinutes(summary.avg7)}`,
    });
  } catch (err) {
    console.error('screen-time error:', err);
    return res.status(500).json({ error: err.message || 'Failed' });
  }
}
