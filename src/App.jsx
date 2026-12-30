import { readDailyLog } from './utils/dailyLogLocal';
import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useRecipes } from './hooks/useRecipes';
import { useAuth } from './contexts/AuthContext';
import { saveField, loadField, loadDailyLogFromFirestore, appendAutoWeekHistory, runShoppingListAutoSave, getPendingRequests, getPendingSharedRecipes, loadFriends, loadFriendShoppingList, loadFriendEatingOut, getUsername, noteWeeklyPlanChange, loadAppDefaults, saveAppDefault } from './utils/firestoreSync';
import { COMBINED_WEARABLES, OWNER_EMAIL, PAGE_ACCESS_KEY, canViewPage, isPageToggleable, isPageVisible, pageLabel, readCachedPageAccess, cachePageAccess } from './utils/pageAccess';
import { trackPageView } from './utils/trackPageView';
import { todayKey } from './utils/localDate';
import { autoWeekEntries } from './utils/autoWeekHistory';
import { autoSaveShoppingList, appendResetEntry } from './utils/shoppingListAutoSave';
import { weeklyAutoPicks, buildIngredientEatenMap } from './utils/pantryAutoAdd';
import { lastShoppingListExtras } from './utils/shoppingHistory';
import { recordStageSnapshot } from './utils/recipeStageHistory';
import { BUILD_LABEL, forceAppUpdate } from './utils/forceUpdate';
import { countOutstandingHabits } from './utils/habitOutstanding';
import { recordHabitStatusSnapshot } from './utils/habitStatusHistory';
import { loadHabitLog } from './utils/habitLogYears';
import { LoadingScreen } from './components/LoadingScreen';
import { RecipeList } from './components/RecipeList';
import { RecipeDetail } from './components/RecipeDetail';
import { WeightTracker, checkWeighReminder } from './components/WeightTracker';
import { AccountSettings } from './components/AccountSettings';
import { RecipeForm } from './components/RecipeForm';
import { IngredientsPage } from './components/IngredientsPage';
import { loadIngredientsFromFirestore } from './utils/ingredientsStore';
import { FriendsPage } from './components/FriendsPage';
import { ShoppingListPage } from './components/ShoppingListPage';
import { HistoryPage } from './components/HistoryPage';
import { SpecialMealsPage } from './components/SpecialMealsPage';
import { NutrientSearchPage } from './components/NutrientSearchPage';
import { KeyIngredientsPage } from './components/KeyIngredientsPage';
import { ImportRecipePage } from './components/ImportRecipePage';
import { LoginPage } from './components/LoginPage';
import { OnboardingPage } from './components/OnboardingPage';
import { AdminDashboard } from './components/AdminDashboard';
import { ClaudeUsagePage } from './components/ClaudeUsagePage';
import { YearReviewPage } from './components/YearReviewPage';
import { SharedRecipePage } from './components/SharedRecipePage';
import { AirFryerSharePage } from './components/AirFryerSharePage';
import { SharedSpotPage } from './components/SharedSpotPage';
import { spotShareToken } from './utils/spotShareLink';
import { airFryerShareRoute } from './utils/airFryerShareRoute';
import { cookbookShareRoute } from './utils/cookbookShareRoute';
import { CookbookPage } from './components/CookbookPage';
import { GoalsPage } from './components/GoalsPage';
import { SeasonalGuidePage } from './components/SeasonalGuidePage';
import { AirFryerPage } from './components/AirFryerPage';
import { SourcesPage } from './components/SourcesPage';
import { NutritionGoalsPage } from './components/NutritionGoalsPage';
import { DailyTrackerPage } from './components/DailyTrackerPage';
import { DesignMealPage } from './components/DesignMealPage';
import { BarcodeScannerPage } from './components/BarcodeScannerPage';
import { RecipeSetupPage } from './components/RecipeSetupPage';
import { ProfilePage } from './components/ProfilePage';
import { WorkoutPage } from './components/WorkoutPage';
import { WeekPlanPage } from './components/WeekPlanPage';
import { WeeklyGoalsPage } from './components/WeeklyGoalsPage';
import { HabitsPage } from './components/HabitsPage';
import { WearablesPage } from './components/WearablesPage';
import { BiomarkersPage } from './components/BiomarkersPage';
import { StorageBanner } from './components/StorageBanner';
import { FeaturesPage } from './components/FeaturesPage';
import { EatingOutPage } from './components/EatingOutPage';
import { UpdatePill } from './components/UpdatePill';
import { NutritionOnboarding } from './components/NutritionOnboarding';
import { EditorialNav } from './components/EditorialNav';
import { SidebarFlyout } from './components/SidebarFlyout';
import { EditorialHome } from './components/EditorialHome';
import { HOME_VIEW, LAYOUT_KEY, isEditorialEnabled, setEditorialEnabled, initialView, groupNavItems } from './utils/editorialLayout';
import React from 'react';
import { adjustmentsOnAddToWeek, recipesToStartFromLog, stageFromLogSince } from './utils/recipeStage';
import styles from './App.module.css';
import { splitSourcePhoto, applySourcePhoto } from './utils/sourcePhoto';

function HelpBubble({ user, currentView }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return;
    function handleClick(e) {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open]);

  async function handleSubmit() {
    if (!message.trim()) return;
    setSending(true);
    try {
      await fetch('/api/notify-signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'issue',
          message: message.trim(),
          page: currentView || 'unknown',
          userEmail: user?.email || '',
          userName: user?.displayName || '',
        }),
      });
      setSent(true);
      setMessage('');
      setTimeout(() => { setSent(false); setOpen(false); }, 2000);
    } catch {
      // silently fail
    } finally {
      setSending(false);
    }
  }

  return (
    <div ref={ref} className={styles.helpBubble}>
      {open && (
        <div className={styles.helpPanel}>
          {sent ? (
            <p className={styles.helpSent}>Thanks! We received your report.</p>
          ) : (
            <>
              <h4 className={styles.helpTitle}>Report an Issue</h4>
              <textarea
                className={styles.helpTextarea}
                rows={4}
                value={message}
                onChange={e => setMessage(e.target.value)}
                placeholder="Describe the issue you're experiencing..."
                disabled={sending}
              />
              <button
                className={styles.helpSubmit}
                onClick={handleSubmit}
                disabled={!message.trim() || sending}
              >
                {sending ? 'Sending...' : 'Send Report'}
              </button>
            </>
          )}
        </div>
      )}
      <button
        className={styles.helpBtn}
        onClick={() => { setOpen(o => !o); setSent(false); }}
        aria-label="Report an issue"
      >
        <span className={styles.helpBtnText}>Report an Issue</span>
      </button>
    </div>
  );
}

/**
 * Owner-only pill, one per page: switches this page on or off for every OTHER
 * account. Renders nothing for anyone else, and nothing on the pages that
 * aren't toggleable (see TOGGLEABLE_PAGES in utils/pageAccess.js).
 */
function PageAccessToggle({ pageKey, access, onChange, user }) {
  const [saving, setSaving] = useState(false);
  if (user?.email !== OWNER_EMAIL || !isPageToggleable(pageKey)) return null;

  const shared = isPageVisible(access, pageKey);

  async function handleToggle() {
    const next = { ...(access || {}), [pageKey]: !shared };
    setSaving(true);
    onChange(next); // optimistic — the sidebar reflects it immediately
    try {
      await saveAppDefault(user.uid, PAGE_ACCESS_KEY, next);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.pageAccess}>
      <button
        className={`${styles.pageAccessBtn}${shared ? '' : ` ${styles.pageAccessBtnOff}`}`}
        onClick={handleToggle}
        disabled={saving}
        title={shared
          ? `${pageLabel(pageKey)} is visible to other users — click to hide it`
          : `${pageLabel(pageKey)} is hidden from other users — click to share it`}
      >
        <span className={`material-symbols-outlined ${styles.pageAccessIcon}`}>
          {shared ? 'visibility' : 'visibility_off'}
        </span>
        <span className={styles.pageAccessText}>
          {shared ? 'Visible to others' : 'Hidden from others'}
        </span>
      </button>
    </div>
  );
}

class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: '2rem', color: 'red' }}>
          <h2>Something went wrong</h2>
          <pre style={{ whiteSpace: 'pre-wrap' }}>{this.state.error.message}{'\n'}{this.state.error.stack}</pre>
          <button onClick={() => this.setState({ error: null })}>Try again</button>
        </div>
      );
    }
    return this.props.children;
  }
}

const ADMIN_UID = import.meta.env.VITE_ADMIN_UID;
function DeleteAccountButton({ onDeleted }) {
  const { deleteAccount } = useAuth();
  const [deleting, setDeleting] = useState(false);

  async function handleDelete() {
    if (!confirm('Are you sure you want to delete your account? This will permanently delete all your data and cannot be undone.')) return;
    if (!confirm('This is permanent. All recipes, meal logs, weight data, and settings will be lost. Continue?')) return;
    setDeleting(true);
    try {
      await deleteAccount();
      onDeleted();
    } catch (err) {
      alert(err.message || 'Failed to delete account. Try signing out and back in first.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <button className={styles.deleteAccountBtn} onClick={handleDelete} disabled={deleting}>
      {deleting ? 'Deleting...' : 'Delete Account'}
    </button>
  );
}

const WEEKLY_KEY = 'sunday-weekly-plan';
const WEEKLY_SERVINGS_KEY = 'sunday-weekly-servings';
const WEEK_MEAL_PLAN_KEY = 'sunday-week-meal-plan';
const WEEK_WORKOUT_PLAN_KEY = 'sunday-week-workout-plan';

function loadWeeklyPlan() {
  try {
    const data = localStorage.getItem(WEEKLY_KEY);
    return data ? JSON.parse(data) : [];
  } catch {
    return [];
  }
}

function loadWeeklyServings() {
  try {
    const data = localStorage.getItem(WEEKLY_SERVINGS_KEY);
    return data ? JSON.parse(data) : {};
  } catch {
    return {};
  }
}

// Day-aware meal plan: { 'YYYY-MM-DD': { breakfast:[id], lunch:[id], dinner:[id] } }
function loadWeekMealPlan() {
  try {
    const data = localStorage.getItem(WEEK_MEAL_PLAN_KEY);
    return data ? JSON.parse(data) : {};
  } catch {
    return {};
  }
}

// Recurring workout template keyed by weekday (Mon..Sun = 0..6): { 0:'weights', ... }
function loadWeekWorkoutPlan() {
  try {
    const data = localStorage.getItem(WEEK_WORKOUT_PLAN_KEY);
    return data ? JSON.parse(data) : {};
  } catch {
    return {};
  }
}

/**
 * Authenticated app content — rendered with key={user.uid} so it
 * remounts when the user changes, re-initializing all useState from localStorage.
 */
function AppContent({ user, logOut, isNewUser, restartOnboarding, showGoalsModal, onCloseGoalsModal, onCompleteGoals, deletionPendingAt, cancelDeletion }) {
  const { recipes, addRecipe, updateRecipe, deleteRecipe, getRecipe, importRecipes, refreshLinkedRecipes, deletedRecipes, restoreDeletedRecipe, purgeDeletedRecipe } =
    useRecipes();

  /**
   * Persist computed fields onto a recipe — and nothing else.
   *
   * Meals already logged keep the nutrition they were logged with, always: a
   * recipe's numbers changing (an edit, a better ingredient match) only affects
   * meals logged from then on. This used to offer to rewrite past meals to the
   * new numbers; that was removed deliberately — history is never updated.
   */
  const persistRecipeFields = useCallback((recipeId, updates) => {
    updateRecipe(recipeId, updates);
  }, [updateRecipe]);

  // Unique meal tags across all recipes, for the tag autocomplete in
  // RecipeDetail. Case-insensitive de-dupe, keeping the first-seen casing.
  const allTags = useMemo(() => {
    const seen = new Map();
    for (const r of recipes || []) {
      for (const t of r.customTags || []) {
        const key = String(t).trim().toLowerCase();
        if (key && !seen.has(key)) seen.set(key, String(t).trim());
      }
    }
    return Array.from(seen.values()).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' }),
    );
  }, [recipes]);

  /**
   * Keep the weekly recipe-stage count up to date (Meal History → Stages).
   *
   * Recorded here rather than on the page that charts it: the whole point is a
   * row per week, and a reading only taken when you happen to open Meal History
   * would leave months of holes. The snapshot is a no-op unless the counts
   * actually moved, so this costs nothing on an ordinary recipe edit.
   *
   * Owner-only: the stage history chart (Meal History → Stages, and the weekly
   * email's Recipes chart) is the owner's, even though every account can set
   * stages now.
   */
  useEffect(() => {
    if (!user?.uid || user.email?.toLowerCase() !== OWNER_EMAIL) return;
    if (!recipes.length) return;
    recordStageSnapshot(recipes, user.uid);
  }, [recipes, user]);

  // Logging a meal moves a recipe with no stage, or New, to Work in progress
  // (utils/recipeStage.recipesToStartFromLog). Read from the daily log rather
  // than hooked into each place that logs, so a meal logged on the phone, by
  // the auto-log cron or from any page here all count — this runs on load and
  // whenever a sync or a local log edit fires `firestore-sync`. Every account
  // (a guest's log stays local); the start day depends on the account
  // (stageFromLogSince).
  const stageSince = stageFromLogSince(user?.email);
  const [logTick, setLogTick] = useState(0);
  const updateRecipeRef = useRef(updateRecipe);
  updateRecipeRef.current = updateRecipe;
  useEffect(() => {
    const bump = () => setLogTick(t => t + 1);
    window.addEventListener('firestore-sync', bump);
    window.addEventListener('storage', bump);
    return () => {
      window.removeEventListener('firestore-sync', bump);
      window.removeEventListener('storage', bump);
    };
  }, []);
  useEffect(() => {
    if (!recipes.length) return;
    const log = readDailyLog();
    for (const id of recipesToStartFromLog(recipes, log, stageSince)) updateRecipeRef.current(id, { devStage: 'wip' });
  }, [stageSince, recipes, logTick]);

  // The optional Editorial layout (icon rail + Home dashboard). Off unless this
  // browser opted in from Settings; when off, nothing below changes behaviour.
  const [editorial, setEditorial] = useState(() => isEditorialEnabled());
  const [view, setView] = useState(() => initialView(window.location.hash, isEditorialEnabled()));
  // Home only exists in the Editorial layout. If it's switched off (here or in
  // another tab) while Home is showing, or Back lands on it, fall to Recipes.
  useEffect(() => {
    if (!editorial && view === HOME_VIEW) {
      setView('list');
      window.history.replaceState(null, '', '#list');
    }
  }, [editorial, view]);
  // Keep other open tabs of the app on the same layout.
  useEffect(() => {
    function handleLayoutStorage(e) {
      if (e.key === LAYOUT_KEY) setEditorial(isEditorialEnabled());
    }
    window.addEventListener('storage', handleLayoutStorage);
    return () => window.removeEventListener('storage', handleLayoutStorage);
  }, []);
  const [selectedId, setSelectedId] = useState(() => {
    const hash = window.location.hash.replace('#', '');
    if (!hash) return null;
    const parts = hash.split('/');
    return parts[1] || null;
  });
  const [viewHistory, setViewHistory] = useState([]);
  const [modalView, setModalView] = useState(null);

  // Which pages the owner has shared with everyone else. Seeded from the last
  // known value so the sidebar's first paint doesn't flash pages that are
  // switched off, then refreshed from the admin's shared-defaults doc.
  const [pageAccess, setPageAccess] = useState(readCachedPageAccess);
  useEffect(() => {
    // The owner reads their OWN copy — that's the doc the pill writes to, so
    // the switch state round-trips even where VITE_ADMIN_UID is stale.
    const sourceUid = user?.email === OWNER_EMAIL ? user.uid : ADMIN_UID;
    if (!user || !sourceUid) return;
    loadAppDefaults(sourceUid).then(d => {
      const next = d?.[PAGE_ACCESS_KEY];
      if (next && typeof next === 'object') {
        setPageAccess(next);
        cachePageAccess(next);
      }
    }).catch(() => { /* unreadable — everything stays visible */ });
  }, [user]);

  function updatePageAccess(next) {
    setPageAccess(next);
    cachePageAccess(next);
  }

  // The owner sees everything regardless; everyone else is bound by the map.
  const canView = useCallback(key => canViewPage(pageAccess, key, user), [pageAccess, user]);

  // Record each page the user lands on for the admin usage table. The tracker
  // self-guards on auth, so it's a no-op until signed in.
  useEffect(() => { trackPageView(view); }, [view]);

  // Handle the Whoop OAuth return: /?whoop=connected|error → open the Whoop
  // page and strip the query param so refreshes don't re-trigger it.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const whoop = params.get('whoop');
    if (whoop === 'connected' || whoop === 'error') {
      setView('whoop');
      params.delete('whoop');
      const qs = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
    }
  }, []);
  // Same for Oura: /?oura=connected|error. The outcome is kept so the page can
  // say when a sign-in didn't go through.
  const [ouraReturned, setOuraReturned] = useState(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const oura = params.get('oura');
    if (oura === 'connected' || oura === 'error') {
      setView('oura');
      setOuraReturned(oura);
      params.delete('oura');
      const qs = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
    }
  }, []);
  // Carries a chosen category across navigation into Eating Out so the page
  // can pre-filter. Reset to null when Eating Out closes.
  const [pendingEatingOutCategory, setPendingEatingOutCategory] = useState(null);
  // Holds a friend-shared recipe being viewed inline (without persisting it
  // to the user's own library). Cleared when the user navigates away.
  const [transientViewRecipe, setTransientViewRecipe] = useState(null);
  const [weeklyPlan, setWeeklyPlan] = useState(loadWeeklyPlan);
  const [weeklyServings, setWeeklyServings] = useState(loadWeeklyServings);
  const [weekMealPlan, setWeekMealPlan] = useState(loadWeekMealPlan);
  const [weekWorkoutPlan, setWeekWorkoutPlan] = useState(loadWeekWorkoutPlan);
  // Friends who have toggled "Share my shopping list" on for this user.
  // Each entry: { uid, username, meals: [<full recipe objects>] }.
  // Loaded once per session here so both ShoppingList and RecipeList can use it.
  const [sharedFromFriends, setSharedFromFriends] = useState([]);
  // Friends who have toggled "Share my eating out" on for this user.
  // Each entry: { uid, username, restaurants: [...] }.
  const [sharedEatingOutFromFriends, setSharedEatingOutFromFriends] = useState([]);
  // Friends who have voted on MY eating-out list (their top-3 picks).
  // Each entry: { uid, username, votes: [r1, r2, r3] }.
  const [eatingOutVotesFromFriends, setEatingOutVotesFromFriends] = useState([]);
  // Load (and re-load, via onFriendsChanged) the lists friends share with me.
  // Extracted so the Eating Out friends panel can refresh it after adding /
  // accepting a friend, making the new friend's spots appear without a reload.
  const refreshEatingOutFriends = useCallback(async () => {
    if (!user?.uid) {
      setSharedFromFriends([]);
      setSharedEatingOutFromFriends([]);
      setEatingOutVotesFromFriends([]);
      return;
    }
    try {
      const friends = await loadFriends(user.uid);
      const shoppingSharers = friends.filter(f => f.hasSharedShoppingWithMe);
      const eatingOutSharers = friends.filter(f => f.hasSharedEatingOutWithMe);
      const [shoppingLists, eatingOutLists] = await Promise.all([
        Promise.all(shoppingSharers.map(async f => {
          const data = await loadFriendShoppingList(f.uid);
          return {
            uid: f.uid,
            username: data.username || f.username || f.displayName || 'friend',
            meals: data.meals || [],
          };
        })),
        Promise.all(eatingOutSharers.map(async f => {
          const data = await loadFriendEatingOut(f.uid);
          return {
            uid: f.uid,
            username: data.username || f.username || f.displayName || 'friend',
            restaurants: data.restaurants || [],
          };
        })),
      ]);
      setSharedFromFriends(shoppingLists.filter(l => l.meals.length > 0));
      setSharedEatingOutFromFriends(eatingOutLists.filter(l => l.restaurants.length > 0));
      setEatingOutVotesFromFriends(
        friends
          .filter(f => f.votesOnMyEatingOutByCategory && Object.keys(f.votesOnMyEatingOutByCategory).length > 0)
          .map(f => ({
            uid: f.uid,
            username: f.username || f.displayName || 'friend',
            votesByCategory: f.votesOnMyEatingOutByCategory,
          })),
      );
    } catch { /* ignore */ }
  }, [user?.uid]);
  useEffect(() => { refreshEatingOutFriends(); }, [refreshEatingOutFriends]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [viewRecipeId, setViewRecipeId] = useState(null);
  const [weighNeedsLog, setWeighNeedsLog] = useState(() => checkWeighReminder());
  // Re-check when navigating back from weight tracker or when localStorage changes
  useEffect(() => {
    const recheck = () => setWeighNeedsLog(checkWeighReminder());
    window.addEventListener('storage', recheck);
    window.addEventListener('weight-logged', recheck);
    return () => { window.removeEventListener('storage', recheck); window.removeEventListener('weight-logged', recheck); };
  }, []);
  // Also recheck when view changes (e.g., navigating away from weight tracker)
  useEffect(() => { setWeighNeedsLog(checkWeighReminder()); }, [view]);
  const showWeighBanner = weighNeedsLog && (() => {
    try {
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      return ['lose', 'maintain', 'gain'].some(k => (stats.weightGoals || []).includes(k));
    } catch { return false; }
  })();
  const [pendingCount, setPendingCount] = useState(0);
  const [habitsOutstanding, setHabitsOutstanding] = useState(0);
  const [ingredientsVersion, setIngredientsVersion] = useState(0);
  const [myUsername, setMyUsername] = useState(null);
  const settingsRef = useRef(null);

  // Load the current user's @username so we can show it under the avatar
  // in the gear-icon dropdown — the Friends page already loads it the same way.
  useEffect(() => {
    if (!user?.uid) { setMyUsername(null); return; }
    let cancelled = false;
    getUsername(user.uid)
      .then(u => { if (!cancelled) setMyUsername(u || null); })
      .catch(() => { /* no username set yet — render falls back gracefully */ });
    return () => { cancelled = true; };
  }, [user?.uid]);

  // Post-onboarding redirect (e.g., to Nutrition Goals if user selected Track Nutrition)
  useEffect(() => {
    const postOnboarding = localStorage.getItem('sunday-post-onboarding');
    if (postOnboarding) {
      localStorage.removeItem('sunday-post-onboarding');
      setView(postOnboarding);
    }
  }, []);

  // Meal History fills itself in: each finished Sun–Sat week that has no entry
  // gets one from the meals planned / logged that week (the Week Plan writes
  // its placed meals into the daily log). Reads the live daily log and history
  // rather than localStorage, and writes in a transaction, so it never builds
  // a week from a half-synced log or overwrites history from another device.
  // Once per session — a finished week doesn't change.
  useEffect(() => {
    if (!user?.uid) return;
    let cancelled = false;
    (async () => {
      try {
        const dailyLog = await loadDailyLogFromFirestore(user.uid);
        if (cancelled || !dailyLog) return;
        const next = await appendAutoWeekHistory(user.uid, (history, doneWeeks) =>
          autoWeekEntries({ history, doneWeeks, dailyLog, todayKey: todayKey() }));
        if (!cancelled && next) {
          try { localStorage.setItem('sunday-plan-history', JSON.stringify(next)); } catch { /* quota — the snapshot listener re-hydrates it */ }
        }
      } catch (err) {
        console.warn('Meal History auto-week:', err);
      }
    })();
    return () => { cancelled = true; };
  }, [user?.uid]);

  // Shopping lists save themselves (utils/shoppingListAutoSave.js): once a
  // recipe on the list has been logged or has sat there 3 days, the list goes
  // into Meal History without waiting for Reset Shopping List. Runs are
  // chained so a save of the pre-removal list can't land after the next one.
  const shoppingSaveChain = useRef(Promise.resolve());
  const lastShoppingSaveAt = useRef(0);
  function queueShoppingAutoSave(plan) {
    if (!user?.uid) return;
    const uid = user.uid;
    lastShoppingSaveAt.current = Date.now();
    shoppingSaveChain.current = shoppingSaveChain.current.then(async () => {
      let extras = [];
      const dailyLog = readDailyLog();
      try { extras = (JSON.parse(localStorage.getItem('sunday-shop-extras') || '[]') || []).map(e => e?.ingredient); } catch { /* empty */ }
      const autoPicks = currentAutoPicks(extras);
      const next = await runShoppingListAutoSave(uid, (history, since) => autoSaveShoppingList({
        plan, since, history, dailyLog, extras, autoPicks, today: todayKey(), nowIso: new Date().toISOString(),
      }));
      if (next) {
        try { localStorage.setItem('sunday-plan-history', JSON.stringify(next)); } catch { /* quota — the snapshot listener re-hydrates it */ }
        // The Shopping List page's "Did you shop?" prompt listens for this.
        window.dispatchEvent(new Event('shopping-list-autosaved'));
      }
    }).catch(err => console.warn('Shopping list auto-save:', err));
  }
  // The week's auto-added snack + fruit — the same pick the Shopping List
  // shows (findTopSince over the pantry widgets), minus any already hand-added.
  const getRecipeRef = useRef(getRecipe);
  getRecipeRef.current = getRecipe;
  function currentAutoPicks(handExtras) {
    try {
      const read = k => JSON.parse(localStorage.getItem(k) || '[]') || [];
      const history = read('sunday-plan-history');
      const have = new Set((handExtras || []).map(n => String(n || '').trim().toLowerCase()));
      return weeklyAutoPicks({
        snacks: read('sunday-pantry-snacks'),
        fruit: read('sunday-pantry-fruit'),
        eatenMap: buildIngredientEatenMap(getRecipeRef.current),
        skipNames: lastShoppingListExtras(history, todayKey()),
      }).filter(n => !have.has(n.toLowerCase()));
    } catch {
      return [];
    }
  }
  const weeklyPlanRef = useRef(weeklyPlan);
  weeklyPlanRef.current = weeklyPlan;
  useEffect(() => {
    if (!user?.uid) return;
    const t = setTimeout(() => queueShoppingAutoSave(weeklyPlanRef.current), 2000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid, weeklyPlan]);
  // A meal just logged can be what marks the list as shopped. Synced data
  // fires this often, so at most one check a minute from here.
  useEffect(() => {
    if (!user?.uid) return;
    let t = null;
    function onSync() {
      if (Date.now() - lastShoppingSaveAt.current < 60000) return;
      clearTimeout(t);
      t = setTimeout(() => queueShoppingAutoSave(weeklyPlanRef.current), 3000);
    }
    window.addEventListener('firestore-sync', onSync);
    return () => { clearTimeout(t); window.removeEventListener('firestore-sync', onSync); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid]);

  // Re-read localStorage when remote Firestore data is synced
  useEffect(() => {
    function handleSync() {
      setWeeklyPlan(loadWeeklyPlan());
      setWeeklyServings(loadWeeklyServings());
      setWeekMealPlan(loadWeekMealPlan());
      setWeekWorkoutPlan(loadWeekWorkoutPlan());
      setIngredientsVersion(v => v + 1);
    }
    window.addEventListener('firestore-sync', handleSync);
    return () => window.removeEventListener('firestore-sync', handleSync);
  }, []);

  // One-time migration: set key ingredients for admin user
  useEffect(() => {
    if (!user || user.uid !== ADMIN_UID) return;
    if (localStorage.getItem('migration-key-ingredients-v1')) return;
    const ingredients = [
      'eggplant','seaweed','beets_pickled','alfalfa sprouts','olive(s)_pitted black',
      'asparagus','oregano_dried','orange(s)','chickpeas/garbanzo beans','shiitake mushrooms',
      'zucchini','green peas','red cabbage','green beans','collard greens','thyme_dried',
      'cauliflower','carrots_baby','hemp seeds','tumeric','brussel sprouts','lime(s)',
      'lentils_green','broccoli','lemon juice','ginger root','banana(s)','apple(s)_honey crisp',
      'cacao','rasberries','sweet potato(s)','bell pepper(s)','spinach','black beans','kale',
      'avocado(s)','blackberry(s)','blueberries','garlic','chia seeds','flaxseed meal',
      'tomato','cinnamon'
    ];
    localStorage.setItem('sunday-key-ingredients', JSON.stringify(ingredients));
    saveField(user.uid, 'keyIngredients', ingredients);
    localStorage.setItem('migration-key-ingredients-v1', 'done');
  }, [user]);

  // One-time migration: expand size variants for ingredients
  useEffect(() => {
    if (!user || user.uid !== ADMIN_UID) return;
    if (localStorage.getItem('migration-size-variants-v2')) return;
    import('./utils/ingredientsStore').then(({ loadIngredients, expandSizeVariants, saveIngredientsToFirestore }) => {
      const db = loadIngredients();
      if (db && db.length > 0) {
        const expanded = expandSizeVariants(db);
        console.log(`Size variant migration: ${db.length} → ${expanded.length} ingredients (${expanded.length - db.length} added)`);
        if (expanded.length > db.length) {
          saveIngredientsToFirestore(expanded);
        }
      }
      localStorage.setItem('migration-size-variants-v2', 'done');
    });
  }, [user]);

  // NOTE: the old on-page-load email reminder was removed (2026-06-22). It read
  // localStorage to decide whether the user had logged food/weight, which is
  // stale when the log was made on another device or before this tab synced —
  // so it emailed "don't forget to log your weight" even right after a weigh-in.
  // Reminders are now owned solely by the hourly server cron
  // (api/send-meal-prompt.js), which checks Firestore (the source of truth) with
  // the cadence-aware shouldWeighToday + weighedWithin suppression. The in-app
  // weigh-in banner below (weighNeedsLog) still uses checkWeighReminder for live
  // UI, but no longer sends email.

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    async function checkRequests() {
      try {
        const [reqs, shared] = await Promise.all([
          getPendingRequests(user.uid),
          getPendingSharedRecipes(user.uid),
        ]);
        if (!cancelled) setPendingCount(reqs.length + shared.length);
      } catch {}
    }
    checkRequests();
    const interval = setInterval(checkRequests, 30000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [user?.uid]);

  // Outstanding-habits count for the left-nav badge. Only the Habits-nav owner
  // sees the menu item, so only fetch for them. Reloads on navigation (so
  // logging a habit then leaving the page updates the badge) plus a periodic
  // tick to roll over at the end of a day/week/period. Mirrors the Habits
  // page's totalUnlogged via countOutstandingHabits — MANUAL habits only, so a
  // habit an enabled automation rule fills in never turns the badge red.
  useEffect(() => {
    if (user?.email !== 'baldaufdan@gmail.com') { setHabitsOutstanding(0); return; }
    let cancelled = false;
    async function refreshHabits() {
      try {
        const [habits, habitLog, automations] = await Promise.all([
          loadField(user.uid, 'habits'),
          loadHabitLog(user.uid),
          loadField(user.uid, 'habitAutomations'),
        ]);
        if (!cancelled) setHabitsOutstanding(countOutstandingHabits(habits, habitLog, automations));
        // The weekly habits-by-status count (Habits → KPI). Taken here, on every
        // visit, rather than only when the Habits page is open; a no-op unless
        // this week's counts moved.
        recordHabitStatusSnapshot(habits, user.uid).catch(err => console.warn('habit status history:', err));
      } catch {}
    }
    refreshHabits();
    const interval = setInterval(refreshHabits, 60000);
    window.addEventListener('habit-marked', refreshHabits); // marked on the Goals page
    return () => { cancelled = true; clearInterval(interval); window.removeEventListener('habit-marked', refreshHabits); };
  }, [user?.uid, user?.email, view]);

  // Pre-load ingredient database from Firestore so localStorage cache is fresh
  useEffect(() => {
    loadIngredientsFromFirestore().then(() => setIngredientsVersion(v => v + 1));
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    function handleClickOutside(e) {
      if (settingsRef.current && !settingsRef.current.contains(e.target)) {
        setSettingsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [settingsOpen]);

  // "Scan it in" on a recipe's nutrition breakdown, for an ingredient that
  // matched the wrong food: opens My Ingredients ready to add it under the
  // recipe's own name, so the next lookup finds it. "Use this" on a USDA
  // suggestion passes that food too, and the page opens on its review form.
  const [ingredientAddFor, setIngredientAddFor] = useState(null);
  const [ingredientAddFood, setIngredientAddFood] = useState(null);
  function addIngredientFromRecipe(name, usdaFood = null) {
    setIngredientAddFor(name);
    setIngredientAddFood(usdaFood);
    navigateTo('ingredients');
  }
  function clearIngredientAddFor() {
    setIngredientAddFor(null);
    setIngredientAddFood(null);
  }

  function navigateTo(nextView, nextSelectedId) {
    setViewHistory(prev => [...prev.slice(-19), { view, selectedId }]);
    if (nextSelectedId !== undefined) setSelectedId(nextSelectedId);
    setView(nextView);
    const hash = nextSelectedId !== undefined ? `${nextView}/${nextSelectedId}` : nextView;
    window.history.pushState({ view: nextView, selectedId: nextSelectedId ?? null }, '', `#${hash}`);
    window.scrollTo(0, 0);
    // When opening a recipe detail, force-refresh linked-recipe data so the
    // viewer always sees the owner's latest edits (instead of stale cache).
    if (nextView === 'detail') {
      refreshLinkedRecipes().catch(() => {});
    }
  }

  // Swap between tabs of one page: the URL follows, but no history entry is
  // added, so Back leaves the page rather than stepping through its tabs.
  function switchView(nextView) {
    setView(nextView);
    window.history.replaceState({ view: nextView, selectedId: null }, '', `#${nextView}`);
  }

  function goBack() {
    setViewHistory(prev => {
      if (prev.length === 0) {
        setView('list');
        setSelectedId(null);
        window.history.replaceState(null, '', '#list');
        return prev;
      }
      const next = [...prev];
      const last = next.pop();
      setView(last.view);
      setSelectedId(last.selectedId);
      const hash = last.selectedId ? `${last.view}/${last.selectedId}` : last.view;
      window.history.replaceState(null, '', `#${hash}`);
      return next;
    });
    window.scrollTo(0, 0);
  }

  useEffect(() => {
    function handlePopState() {
      goBack();
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);
  // `prevPlan` is what the plan looked like before this change. It's what lets
  // the sync layer hold the change against a snapshot that was already in
  // flight when we wrote — without it, a removed meal reappears.
  function saveWeek(plan, prevPlan) {
    // A recipe leaving the list may already count as shopped (logged, or on
    // the list 3+ days) — save the list as it stood before it goes.
    if (Array.isArray(prevPlan) && prevPlan.some(id => !plan.includes(id))) queueShoppingAutoSave(prevPlan);
    try { localStorage.setItem(WEEKLY_KEY, JSON.stringify(plan)); } catch {}
    noteWeeklyPlanChange(prevPlan, plan);
    if (user) saveField(user.uid, 'weeklyPlan', plan).catch(() => {});
  }

  function saveWeeklyServings(servings) {
    try { localStorage.setItem(WEEKLY_SERVINGS_KEY, JSON.stringify(servings)); } catch {}
    if (user) saveField(user.uid, 'weeklyServings', servings).catch(() => {});
  }

  function saveWeekMealPlan(next) {
    try { localStorage.setItem(WEEK_MEAL_PLAN_KEY, JSON.stringify(next)); } catch {}
    if (user) saveField(user.uid, 'weekMealPlan', next).catch(() => {});
  }

  // Replace the whole week meal plan at once (used by "Fill from This Week").
  function handleSetWeekMealPlan(next) {
    setWeekMealPlan(next);
    saveWeekMealPlan(next);
  }

  // Set the recipe ids for one (date, slot), pruning empty slots/days so the
  // stored object stays sparse.
  function handleSaveWeekMealPlan(date, slot, nextIds) {
    setWeekMealPlan(prev => {
      const day = { ...(prev[date] || {}) };
      if (nextIds.length === 0) delete day[slot]; else day[slot] = nextIds;
      const next = { ...prev };
      if (Object.keys(day).length === 0) delete next[date]; else next[date] = day;
      saveWeekMealPlan(next);
      return next;
    });
  }

  function saveWeekWorkoutPlan(next) {
    try { localStorage.setItem(WEEK_WORKOUT_PLAN_KEY, JSON.stringify(next)); } catch {}
    if (user) saveField(user.uid, 'weekWorkoutPlan', next).catch(() => {});
  }

  // WeekPlanPage hands up the full resolved Mon..Sun template; persist it.
  function handleSaveWeekWorkoutPlan(next) {
    setWeekWorkoutPlan(next);
    saveWeekWorkoutPlan(next);
  }

  function handleUpdateWeeklyServings(recipeId, newServings) {
    setWeeklyServings(prev => {
      const next = { ...prev, [recipeId]: newServings };
      saveWeeklyServings(next);
      return next;
    });
  }

  const [navVersion, setNavVersion] = useState(0);

  const { showNutrition, showWeightTab, showRotateHealthy } = useMemo(() => {
    try {
      const focus = JSON.parse(localStorage.getItem('sunday-user-focus') || '[]');
      const nutritionEnabled = !Array.isArray(focus) || focus.length === 0 || focus.includes('nutrition');
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      const goals = stats.mealTrackingGoals || [];
      return {
        showNutrition: nutritionEnabled,
        showTrackMeals: goals.includes('trackDaily') || goals.includes('trackWeekly'),
        showWeightTab: goals.includes('weighDaily') || goals.includes('weighWeekly') || goals.includes('weighBiweekly') || goals.includes('weighMonthly') || goals.includes('weighYearly'),
        showRotateHealthy: goals.includes('rotateHealthy'),
      };
    } catch { return { showNutrition: true, showTrackMeals: false, showWeightTab: false, showRotateHealthy: false }; }
  }, [navVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const needsHealthyFoods = showNutrition && showRotateHealthy && JSON.parse(localStorage.getItem('sunday-key-ingredients') || '[]').length === 0;

  // Listen for goal changes to update nav immediately
  useEffect(() => {
    function handleStorage(e) {
      if (e.key === 'sunday-body-stats' || e.key === 'sunday-nutrition-goals' || e.key === 'sunday-user-focus') {
        setNavVersion(v => v + 1);
      }
    }
    window.addEventListener('storage', handleStorage);
    // Also listen for custom event from auto-save
    function handleGoalUpdate() { setNavVersion(v => v + 1); }
    window.addEventListener('goals-updated', handleGoalUpdate);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('goals-updated', handleGoalUpdate);
    };
  }, []);

  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Whoop and Oura share one Settings entry and one tabbed page, which opens on
  // the two combined for anyone who may see both.
  const wearableTabs = [COMBINED_WEARABLES, 'whoop', 'oura'].filter(canView);

  const trainingOn = user?.email === 'baldaufdan@gmail.com' || localStorage.getItem('sunday-workout-enabled') === 'true';
  const ALL_NAV_ITEMS = [
    { label: 'Recipes', id: 'weekly-menu', icon: 'restaurant_menu' },
    ...(showNutrition ? [{ label: 'Nutrition', icon: 'clinical_notes', submenu: [
      { label: 'Nutrition Goals', action: 'nutrition-goals' },
      // Track Meals page hidden (its Daily Supplements panel moved to Week Plan).
      { label: 'Design a Meal', action: 'design-meal' },
      ...(showWeightTab ? [{ label: 'Weight', action: 'weight-tracker' }] : []),
      { label: 'Biomarkers', action: 'biomarkers' },
      ...(showRotateHealthy ? [{ label: 'Healthy Foods', action: 'key-ingredients' }] : []),
    ] }] : []),
    { label: 'Week Plan', action: 'week-plan', icon: 'calendar_month' },
    { label: 'Goals', action: 'goals', icon: 'trophy' },
    { label: 'Shopping List', action: 'shopping', icon: 'shopping_cart' },
    { label: 'Eating Out', action: 'eating-out', icon: 'restaurant' },
    { label: 'Air Fryer', action: 'air-fryer', icon: 'local_fire_department' },
    ...(trainingOn ? [{ label: 'Training', action: 'workout', icon: 'fitness_center' }] : []),
    ...(user?.email === 'baldaufdan@gmail.com' ? [{ label: 'Habits', action: 'habits', icon: 'checklist' }] : []),
  ];

  // Drop whatever the owner has switched off for other users, including
  // submenu entries — and the whole parent once its submenu empties out.
  const NAV_ITEMS = ALL_NAV_ITEMS.reduce((acc, item) => {
    if (item.submenu) {
      const submenu = item.submenu.filter(sub => canView(sub.action));
      if (submenu.length) acc.push({ ...item, submenu });
    } else if (canView(item.action)) {
      acc.push(item);
    }
    return acc;
  }, []);

  function toggleEditorialLayout() {
    const next = !editorial;
    setEditorialEnabled(next);
    setEditorial(next);
    setSettingsOpen(false);
    setSidebarOpen(false);
    if (next) navigateTo(HOME_VIEW);
  }

  function handleNavClick(item) {
    if (item.action === 'features') {
      navigateTo('features');
    } else if (item.action === 'workout') {
      navigateTo('workout');
    } else if (item.action === 'habits') {
      navigateTo('habits');
    } else if (item.action === 'shopping') {
      navigateTo('shopping');
    } else if (item.action === 'eating-out') {
      navigateTo('eating-out');
    } else if (item.action === 'air-fryer') {
      navigateTo('air-fryer');
    } else if (item.action === 'week-plan') {
      navigateTo('week-plan');
    } else if (item.action === 'goals') {
      navigateTo('goals');
    } else if (item.action === 'history') {
      navigateTo('history');
    } else if (item.action === 'key-ingredients') {
      setModalView('setup');
    } else if (item.action === 'import') {
      setModalView('import');
    } else if (item.action === 'nutrition-goals') {
      setModalView('nutrition-goals');
    } else if (item.action === 'daily-tracker') {
      navigateTo('daily-tracker');
    } else if (item.action === 'design-meal') {
      navigateTo('design-meal');
    } else if (item.action === 'weight-tracker') {
      navigateTo('weight-tracker');
    } else if (item.action === 'biomarkers') {
      navigateTo('biomarkers');
    } else if (item.action === 'barcode-scanner') {
      navigateTo('barcode-scanner');
    } else if (item.id) {
      if (view !== 'list') navigateTo('list');
      setTimeout(() => {
        const el = document.getElementById(item.id);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 0);
    }
  }

  function handleSelect(id) {
    setViewRecipeId(id);
  }

  function handleAdd(data) {
    addRecipe(data);
    setView('list');
    setViewHistory([]);
  }

  function handleUpdate(data) {
    updateRecipe(selectedId, data);
    setView('detail');
  }

  function handleDelete(id) {
    deleteRecipe(id);
    setSelectedId(null);
    setWeeklyPlan(prev => {
      const next = prev.filter(wid => wid !== id);
      saveWeek(next, prev);
      return next;
    });
    setWeeklyServings(prev => {
      const next = { ...prev };
      delete next[id];
      saveWeeklyServings(next);
      return next;
    });
    // Strip the deleted recipe from any day/slot of the week meal plan.
    setWeekMealPlan(prev => {
      let changed = false;
      const next = {};
      for (const [date, day] of Object.entries(prev)) {
        const nextDay = {};
        for (const [slot, ids] of Object.entries(day)) {
          const filtered = ids.filter(wid => wid !== id);
          if (filtered.length !== ids.length) changed = true;
          if (filtered.length) nextDay[slot] = filtered;
        }
        if (Object.keys(nextDay).length) next[date] = nextDay;
      }
      if (!changed) return prev;
      saveWeekMealPlan(next);
      return next;
    });
    setView('list');
    setViewHistory([]);
  }

  function handleAddToWeek(id) {
    // Another cook is coming, so a Work-in-progress recipe's "Adjustments
    // made" tick starts over (utils/recipeStage). Only on a real add.
    if (!weeklyPlanRef.current.includes(id)) {
      const reset = adjustmentsOnAddToWeek(getRecipe(id));
      if (reset) updateRecipe(id, reset);
    }
    setWeeklyPlan(prev => {
      const next = prev.includes(id) ? prev : [...prev, id];
      saveWeek(next, prev);
      return next;
    });
  }

  function handleRemoveFromWeek(id) {
    setWeeklyPlan(prev => {
      const next = prev.filter(wid => wid !== id);
      saveWeek(next, prev);
      return next;
    });
    setWeeklyServings(prev => {
      const next = { ...prev };
      delete next[id];
      saveWeeklyServings(next);
      return next;
    });
  }

  function handleClearWeek() {
    saveWeek([], weeklyPlan);
    setWeeklyPlan([]);
    saveWeeklyServings({});
    setWeeklyServings({});
  }

  function handleCategoryChange(id, newCategory) {
    updateRecipe(id, { category: newCategory });
  }

  // `extras` is the shopping list's hand-added items (names), passed by the
  // Shopping List page's reset so the archive keeps the whole list, not just
  // its recipes. The Air fryer page reads it back for "past 2 weeks".
  function handleSaveToHistory(extras = [], autoPicks = []) {
    if (weeklyPlan.length === 0) return;
    const entry = {
      date: todayKey(), // local, not UTC — a week saved at night is today's
      recipeIds: [...weeklyPlan],
      timestamp: new Date().toISOString(),
    };
    const extraNames = (Array.isArray(extras) ? extras : []).map(n => String(n || '').trim()).filter(Boolean);
    if (extraNames.length > 0) entry.extras = [...new Set(extraNames)];
    const pickNames = (Array.isArray(autoPicks) ? autoPicks : []).map(n => String(n || '').trim()).filter(Boolean);
    if (pickNames.length > 0) entry.autoPicks = pickNames;
    try {
      const existing = JSON.parse(localStorage.getItem('sunday-plan-history') || '[]');
      // Folds in this trip's auto-saved list, so one trip is one entry.
      const next = appendResetEntry(existing, entry, entry.date);
      localStorage.setItem('sunday-plan-history', JSON.stringify(next));
      if (user) saveField(user.uid, 'planHistory', next);
    } catch {}
  }

  // Settings + signed-in user. One block, shown at the foot of whichever
  // navigation is on screen, so the two layouts can't drift apart.
  const accountBlock = (
    <>
    <div className={styles.settingsWrapper} ref={settingsRef}>
      <button
        className={styles.settingsBtn}
        onClick={() => setSettingsOpen(prev => !prev)}
        aria-label="Settings"
      >
        <span className={`material-symbols-outlined ${styles.sidebarIcon}`}>settings</span>
        Settings
        {pendingCount > 0 && (
          <span className={styles.badge}>{pendingCount}</span>
        )}
      </button>
      {settingsOpen && (
        <div className={`${styles.settingsDropdown}${editorial ? ` ${styles.settingsDropdownEditorial}` : ''}`}>
          <div className={styles.settingsUserRow}>
            {user?.photoURL && (
              <img className={styles.avatar} src={user.photoURL} alt="" referrerPolicy="no-referrer" />
            )}
            <div className={styles.settingsUserInfo}>
              <span>{user?.displayName || 'Guest'}</span>
              {myUsername && <span className={styles.settingsUserHandle}>@{myUsername}</span>}
            </div>
          </div>
          <button className={styles.settingsMenuItem} onClick={() => { navigateTo('profile'); setSettingsOpen(false); }}>My Profile</button>
          <button className={styles.settingsMenuItem} onClick={() => { navigateTo('account-settings'); setSettingsOpen(false); }}>Account Settings</button>
          <button className={styles.settingsMenuItem} onClick={toggleEditorialLayout} data-testid="layout-toggle">
            {editorial ? 'Switch to classic layout' : 'Try the new layout'}
            {!editorial && <span className={styles.menuBetaTag}>Beta</span>}
          </button>
          {canView('friends') && (
            <button className={styles.settingsMenuItem} onClick={() => { navigateTo('friends'); setSettingsOpen(false); }}>
              Friends
              {pendingCount > 0 && <span className={styles.menuBadge}>{pendingCount}</span>}
            </button>
          )}
          <div className={styles.settingsDivider} />
          {(!!ADMIN_UID && user?.uid === ADMIN_UID) && (
            <button className={styles.settingsMenuItem} onClick={() => { navigateTo('admin'); setSettingsOpen(false); }}>Admin Dashboard</button>
          )}
          {user?.email === OWNER_EMAIL && (
            <button className={styles.settingsMenuItem} onClick={() => { navigateTo('claude-usage'); setSettingsOpen(false); }}>Claude Usage</button>
          )}
          {user?.email === OWNER_EMAIL && (
            <button className={styles.settingsMenuItem} onClick={() => { navigateTo('year-review'); setSettingsOpen(false); }}>Year in Review</button>
          )}
          {canView('history') && <button className={styles.settingsMenuItem} onClick={() => { navigateTo('history'); setSettingsOpen(false); }}>Meal History</button>}
          {canView('special-meals') && <button className={styles.settingsMenuItem} onClick={() => { navigateTo('special-meals'); setSettingsOpen(false); }}>Special Meals</button>}
          {canView('nutrient-search') && <button className={styles.settingsMenuItem} onClick={() => { navigateTo('nutrient-search'); setSettingsOpen(false); }}>Nutrient Search</button>}
          {wearableTabs.length > 0 && (
            <button className={styles.settingsMenuItem} onClick={() => { navigateTo(wearableTabs[0]); setSettingsOpen(false); }}>
              {pageLabel(wearableTabs[0])}
            </button>
          )}
          {canView('seasonal-guide') && <button className={styles.settingsMenuItem} onClick={() => { navigateTo('seasonal-guide'); setSettingsOpen(false); }}>Seasonal Guide</button>}
          {canView('sources') && <button className={styles.settingsMenuItem} onClick={() => { navigateTo('sources'); setSettingsOpen(false); }}>Sources</button>}
          {canView('features') && <button className={styles.settingsMenuItem} onClick={() => { navigateTo('features'); setSettingsOpen(false); }}>Features</button>}
          <div className={styles.settingsDivider} />
          {canView('ingredients') && <button className={styles.settingsMenuItem} onClick={() => { navigateTo('ingredients'); setSettingsOpen(false); }}>Ingredients</button>}
          <button className={styles.settingsMenuItem} onClick={() => { restartOnboarding(); setSettingsOpen(false); }}>Setup</button>
          <div className={styles.settingsDivider} />
          <button className={styles.settingsMenuItem} onClick={() => { logOut(); setSettingsOpen(false); }}>Sign Out</button>
          <div className={styles.settingsDivider} />
          {/* Which build this tab is actually running, and a way out when
              it isn't the deployed one. Without this, "I deployed that"
              vs "I don't see it" can only be settled by guessing. */}
          <div className={styles.settingsBuildRow}>
            <span className={styles.settingsBuild}>Build {BUILD_LABEL}</span>
            <button
              className={styles.settingsBuildBtn}
              onClick={() => { setSettingsOpen(false); forceAppUpdate(); }}
              title="Clear this app's cached copy and reload the newest deployed build"
            >
              Check for updates
            </button>
          </div>
        </div>
      )}
    </div>

    <div className={styles.sidebarUser}>
      {user?.photoURL ? (
        <img className={styles.sidebarAvatar} src={user.photoURL} alt="" referrerPolicy="no-referrer" />
      ) : (
        <div className={styles.sidebarAvatarPlaceholder}>{(user?.displayName || 'G')[0]}</div>
      )}
      <div className={styles.sidebarUserInfo}>
        <span className={styles.sidebarUserName}>{user?.displayName || 'Guest'}</span>
        <span className={styles.sidebarUserRole}>Home Chef</span>
      </div>
    </div>
    </>
  );

  return (
    <div className={styles.app}>
      {/* Mobile sidebar toggle */}
      <button className={styles.sidebarToggle} onClick={() => setSidebarOpen(p => !p)} aria-label="Toggle menu">
        <span className="material-symbols-outlined">{sidebarOpen ? 'close' : 'menu'}</span>
      </button>

      {/* Sidebar Navigation */}
      {editorial ? (
        <EditorialNav
          groups={groupNavItems(NAV_ITEMS)}
          view={view}
          homeActive={view === HOME_VIEW}
          onHome={() => { if (view !== HOME_VIEW) navigateTo(HOME_VIEW); setSidebarOpen(false); }}
          onNav={item => { handleNavClick(item); setSidebarOpen(false); }}
          badges={{ habits: habitsOutstanding }}
          open={sidebarOpen}
          pinned={settingsOpen}
          bottomAlert={pendingCount > 0}
        >
          {accountBlock}
        </EditorialNav>
      ) : (
      <aside className={`${styles.sidebar}${sidebarOpen ? ` ${styles.sidebarOpen}` : ''}`}>
        <div className={styles.sidebarLogo} onClick={() => { setView('list'); setSelectedId(null); setViewHistory([]); setSidebarOpen(false); }}>
          <div className={styles.sidebarLogoText}>Prep Day</div>
          <div className={styles.sidebarSubtext}>The Digital Epicurean</div>
        </div>

        <nav className={styles.sidebarNav}>
          {NAV_ITEMS.map(item => {
            if (item.submenu) {
              return (
                <SidebarFlyout
                  key={item.label}
                  item={item}
                  view={view}
                  onNav={sub => { handleNavClick(sub); setSidebarOpen(false); }}
                  itemClass={styles.sidebarItem}
                  activeClass={styles.sidebarItemActive}
                  iconClass={styles.sidebarIcon}
                />
              );
            }
            const isActive = item.action ? view === item.action : item.id && view === 'list';
            return (
              <button
                key={item.action || item.id}
                className={`${styles.sidebarItem}${isActive ? ` ${styles.sidebarItemActive}` : ''}`}
                onClick={() => { handleNavClick(item); setSidebarOpen(false); }}
              >
                <span className={`material-symbols-outlined ${styles.sidebarIcon}`}>{item.icon}</span>
                {item.label}
                {item.action === 'habits' && habitsOutstanding > 0 && (
                  <span className={styles.navCountBadge}>{habitsOutstanding}</span>
                )}
              </button>
            );
          })}
        </nav>

        <div className={styles.sidebarBottom}>
          {accountBlock}
        </div>
      </aside>
      )}

      <main className={`${styles.main}${editorial ? ` ${styles.mainEditorial}` : ''}`}>
        {/* Per-doc storage warning. Renders only if any Firestore doc is
            within ~25% of the 1 MB hard limit; otherwise null. */}
        <StorageBanner user={user} />

        {/* Soft-delete recovery banner — shows when an account is scheduled
            for permanent deletion. Always rendered above other banners since
            data loss prevention takes priority. */}
        {deletionPendingAt && (() => {
          const scheduledFor = new Date(new Date(deletionPendingAt).getTime() + 30 * 24 * 60 * 60 * 1000);
          const daysLeft = Math.max(0, Math.ceil((scheduledFor.getTime() - Date.now()) / (24 * 60 * 60 * 1000)));
          return (
            <div style={{ background: '#FEF2F2', border: '1px solid #FCA5A5', borderRadius: 8, padding: '0.75rem 1rem', margin: '0.5rem 1rem 1rem', display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '1.2rem' }}>⚠️</span>
              <div style={{ flex: 1, minWidth: 200 }}>
                <div style={{ fontWeight: 700, color: '#991B1B', fontSize: '0.95rem' }}>
                  Account scheduled for permanent deletion
                </div>
                <div style={{ fontSize: '0.85rem', color: '#7F1D1D', marginTop: 2 }}>
                  Your data will be permanently deleted on {scheduledFor.toLocaleDateString()} ({daysLeft} {daysLeft === 1 ? 'day' : 'days'} remaining).
                </div>
              </div>
              <button
                onClick={async () => {
                  try {
                    await cancelDeletion();
                  } catch (err) {
                    alert('Failed to cancel deletion. Please try again.');
                  }
                }}
                style={{ background: '#16A34A', color: '#fff', border: 'none', borderRadius: 6, padding: '0.5rem 1rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
              >
                Cancel deletion — keep my data
              </button>
            </div>
          );
        })()}

        {(() => {
          const items = [];
          if (showWeighBanner) items.push({ label: "Enter this week's weight", action: () => navigateTo('weight-tracker') });
          if (needsHealthyFoods) items.push({ label: 'Select Healthy Foods to Prioritize', action: () => navigateTo('setup') });
          if (items.length === 0) return null;
          return (
            <div className={styles.actionBanner}>
              <span className={styles.actionBannerTitle}>Action Required</span>
              <div className={styles.actionBannerItems}>
                {items.map((item, i) => (
                  <button key={i} className={styles.actionBannerItem} onClick={item.action}>
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          );
        })()}
        {/* Every page renders inside the boundary: a render crash in ONE page
            used to take out the whole app and leave a blank white screen with
            nothing to go on. Keyed by view so navigating away clears it. */}
        <ErrorBoundary key={view}>
        {/* A page the owner has switched off for other accounts. The nav entry
            is already gone; this catches a direct #hash link to it. */}
        {!canView(view) ? (
          <div className={styles.pageBlocked}>
            <span className={`material-symbols-outlined ${styles.pageBlockedIcon}`}>lock</span>
            <h2 className={styles.pageBlockedTitle}>{pageLabel(view)} isn't available</h2>
            <p className={styles.pageBlockedText}>This page isn't shared with your account right now.</p>
            <button className={styles.pageBlockedBtn} onClick={() => navigateTo('list')}>Back to Recipes</button>
          </div>
        ) : view === HOME_VIEW && editorial ? (
          <EditorialHome
            user={user}
            getRecipe={getRecipe}
            weeklyPlan={weeklyPlan}
            weekMealPlan={weekMealPlan}
            showNutrition={showNutrition}
            canView={canView}
            onOpen={navigateTo}
            onOpenRecipe={id => navigateTo('detail', id)}
            onOpenGoals={() => handleNavClick({ action: 'nutrition-goals' })}
          />
        ) : view === 'barcode-scanner' ? (
          <BarcodeScannerPage onClose={goBack} user={user} />
        ) : view === 'daily-tracker' ? (
          <DailyTrackerPage recipes={recipes} getRecipe={getRecipe} onClose={goBack} user={user} weeklyPlan={weeklyPlan} weeklyServings={weeklyServings} onViewRecipe={(id) => navigateTo('detail', id)} onImportRecipe={() => navigateTo('import')} />
        ) : view === 'design-meal' ? (() => {
          let savedGoals = null;
          try {
            const raw = localStorage.getItem('sunday-nutrition-goals');
            if (raw) savedGoals = JSON.parse(raw);
          } catch {}
          return (
            <DesignMealPage
              recipes={recipes}
              savedGoals={savedGoals}
              onBack={goBack}
              onSelect={id => navigateTo('detail', id)}
              onUpdateRecipe={updateRecipe}
              user={user}
            />
          );
        })() : view === 'account-settings' ? (
          <AccountSettings user={user} onClose={goBack} />
        ) : view === COMBINED_WEARABLES || view === 'whoop' || view === 'oura' ? (
          <WearablesPage tab={view} tabs={wearableTabs} onTab={switchView} user={user} ouraReturned={ouraReturned} onClose={goBack} />
        ) : view === 'biomarkers' ? (
          <BiomarkersPage user={user} onClose={goBack} />
        ) : view === 'weight-tracker' ? (
          <WeightTracker onClose={goBack} user={user} />
        ) : view === 'nutrition-goals' ? (() => {
          let savedGoals = {};
          let savedSelected = null;
          let savedStats = null;
          try {
            const raw = localStorage.getItem('sunday-nutrition-goals');
            if (raw) {
              savedGoals = JSON.parse(raw);
              savedSelected = Object.keys(savedGoals);
            }
          } catch {}
          try {
            const rawStats = localStorage.getItem('sunday-body-stats');
            if (rawStats) savedStats = JSON.parse(rawStats);
          } catch {}
          return (
            <NutritionGoalsPage
              initialSelected={savedSelected}
              initialTargets={savedSelected ? savedGoals : undefined}
              initialStats={savedStats}
              recipes={recipes}
              onComplete={(goals, stats) => {
                localStorage.setItem('sunday-nutrition-goals', JSON.stringify(goals));
                if (stats) localStorage.setItem('sunday-body-stats', JSON.stringify(stats));
                if (user) {
                  saveField(user.uid, 'nutritionGoals', goals);
                  if (stats) saveField(user.uid, 'bodyStats', stats);
                }
                // After first-time setup, go to import recipes
                if (!savedSelected) {
                  setShowImportModal(true);
                  setView('list');
                }
              }}
              onBack={goBack}
            />
          );
        })() : view === 'workout' ? (
          <WorkoutPage onBack={goBack} user={user} />
        ) : view === 'week-plan' ? (
          <WeekPlanPage
            recipes={recipes}
            getRecipe={getRecipe}
            user={user}
            weeklyPlan={weeklyPlan}
            weeklyServings={weeklyServings}
            weekMealPlan={weekMealPlan}
            weekWorkoutPlan={weekWorkoutPlan}
            onChangeMealPlan={handleSaveWeekMealPlan}
            onSetMealPlan={handleSetWeekMealPlan}
            onChangeWorkoutPlan={handleSaveWeekWorkoutPlan}
            onViewRecipe={(id) => navigateTo('detail', id)}
            onImportRecipe={() => navigateTo('import')}
            onOpenWorkout={() => navigateTo('workout')}
            onClose={goBack}
          />
        ) : view === 'goals' ? (
          <WeeklyGoalsPage user={user} onClose={goBack} showCardio={trainingOn && canView('workout')} />
        ) : view === 'habits' ? (
          <HabitsPage onBack={goBack} user={user} />
        ) : view === 'profile' ? (
          <ProfilePage
            recipes={recipes}
            dailyLog={readDailyLog()}
            planHistory={JSON.parse(localStorage.getItem('sunday-plan-history') || '[]')}
            onBack={goBack}
          />
        ) : view === 'features' ? (
          <FeaturesPage onClose={goBack} />
        ) : view === 'claude-usage' && user?.email === OWNER_EMAIL ? (
          <ClaudeUsagePage user={user} onClose={goBack} />
        ) : view === 'year-review' && user?.email === OWNER_EMAIL ? (
          <YearReviewPage user={user} onClose={goBack} />
        ) : view === 'admin' ? (
          <AdminDashboard onClose={goBack} />
        ) : view === 'import' ? (
          <ImportRecipePage
            onSave={handleAdd}
            onCancel={goBack}
            onGoToRecipes={() => navigateTo('list')}
          />
        ) : view === 'shopping' ? (
          <ShoppingListPage
            weeklyRecipes={weeklyPlan.map(id => getRecipe(id)).filter(Boolean)}
            weeklyServings={weeklyServings}
            getRecipe={getRecipe}
            sharedFromFriends={sharedFromFriends}
            onClose={goBack}
            onSaveToHistory={handleSaveToHistory}
            onViewRecipe={setViewRecipeId}
            onUpdateRecipe={updateRecipe}
          />
        ) : view === 'setup' ? (
          <OnboardingPage
            initialIngredients={JSON.parse(localStorage.getItem('sunday-key-ingredients') || '[]')}
            onComplete={(ingredients) => {
              localStorage.setItem('sunday-key-ingredients', JSON.stringify(ingredients));
              if (user) saveField(user.uid, 'keyIngredients', ingredients);
            }}
            onCancel={goBack}
          />
        ) : view === 'key-ingredients' ? (
          <KeyIngredientsPage
            recipes={recipes}
            getRecipe={getRecipe}
            onClose={goBack}
            onSetup={() => navigateTo('setup')}
          />
        ) : view === 'seasonal-guide' ? (
          <SeasonalGuidePage onClose={goBack} />
        ) : view === 'air-fryer' ? (
          <AirFryerPage onClose={goBack} user={user} recipes={recipes} weeklyRecipeIds={weeklyPlan} />
        ) : view === 'sources' ? (
          <SourcesPage onClose={goBack} />
        ) : view === 'eating-out' ? (
          <EatingOutPage
            user={user}
            sharedFromFriends={sharedEatingOutFromFriends}
            votesFromFriends={eatingOutVotesFromFriends}
            initialCategory={pendingEatingOutCategory}
            onFriendsChanged={refreshEatingOutFriends}
            onClose={() => { setPendingEatingOutCategory(null); goBack(); }}
          />
        ) : view === 'history' ? (
          <HistoryPage
            getRecipe={getRecipe}
            recipes={recipes}
            deletedRecipes={deletedRecipes}
            onRestoreDeleted={restoreDeletedRecipe}
            onPurgeDeleted={purgeDeletedRecipe}
            onClose={goBack}
          />
        ) : view === 'special-meals' ? (
          <SpecialMealsPage user={user} onClose={goBack} />
        ) : view === 'nutrient-search' ? (
          <NutrientSearchPage recipes={recipes} onViewRecipe={setViewRecipeId} onClose={goBack} />
        ) : view === 'ingredients' ? (
          <IngredientsPage onClose={() => { clearIngredientAddFor(); goBack(); }} user={user} addFor={ingredientAddFor} addForFood={ingredientAddFood} onAddForDone={clearIngredientAddFor} />
        ) : view === 'friends' ? (
          <FriendsPage
            onClose={() => {
              goBack();
              if (user) {
                Promise.all([
                  getPendingRequests(user.uid),
                  getPendingSharedRecipes(user.uid),
                ]).then(([r, s]) => setPendingCount(r.length + s.length)).catch(() => {});
              }
            }}
            addRecipe={addRecipe}
            importRecipes={importRecipes}
          />
        ) : view === 'detail' && (transientViewRecipe || selectedId) ? (
          <ErrorBoundary>
            <RecipeDetail
              recipe={transientViewRecipe || getRecipe(selectedId)}
              allTags={allTags}
              // The full recipe page folds too. It started popup-only, on the
              // argument that ingredients are the point of a page — but the
              // page is how Week Plan, Design a Meal and shared links all open
              // a recipe, so "the ingredients are folded away" held in two
              // places and not in the three you actually arrive from. One
              // behaviour everywhere beats a rule you have to remember.
              collapseIngredients
              onSave={handleUpdate}
              onDelete={handleDelete}
              onBack={() => { setTransientViewRecipe(null); goBack(); }}
              onAddToWeek={handleAddToWeek}
              onRemoveFromWeek={handleRemoveFromWeek}
              weeklyPlan={weeklyPlan}
              user={user}
              ingredientsVersion={ingredientsVersion}
              onViewSources={() => navigateTo('sources')}
              onAddIngredient={addIngredientFromRecipe}
              onPersistFields={transientViewRecipe || !selectedId
                ? undefined
                : (updates) => persistRecipeFields(selectedId, updates)}
            />
          </ErrorBoundary>
        ) : view === 'add' ? (
          <RecipeForm onSave={handleAdd} onCancel={goBack} />
        ) : (
          <div className={styles.homeLayout}>
            <RecipeList
              recipes={recipes}
              onSelect={handleSelect}
              onSelectShared={(meal, sharer) => {
                setTransientViewRecipe({
                  ...meal,
                  source: 'shared-link',
                  sharedFromUid: sharer.uid,
                  sharedFromRecipeId: meal.id,
                  sharedFrom: sharer.username,
                });
                navigateTo('detail');
              }}
              onAdd={() => setShowImportModal(true)}
              onImport={importRecipes}
              weeklyPlan={weeklyPlan}
              weeklyServings={weeklyServings}
              sharedFromFriends={sharedFromFriends}
              onAddToWeek={handleAddToWeek}
              onRemoveFromWeek={handleRemoveFromWeek}
              onClearWeek={handleClearWeek}
              onUpdateWeeklyServings={handleUpdateWeeklyServings}
              onCategoryChange={handleCategoryChange}
              getRecipe={getRecipe}
              onSaveToHistory={handleSaveToHistory}
              onAddRecipe={addRecipe}
              onDelete={handleDelete}
              onUpdateRecipe={updateRecipe}
              isNewUser={isNewUser}
            />
          </div>
        )}
        </ErrorBoundary>

      </main>

      {showImportModal && (
        <div className={styles.importModalOverlay} onClick={() => setShowImportModal(false)}>
          <div className={styles.importModalContent} onClick={e => e.stopPropagation()}>
            <button className={styles.importModalClose} onClick={() => setShowImportModal(false)}>&times;</button>
            <ImportRecipePage
              onSave={(data) => { addRecipe(data); setShowImportModal(false); }}
              onAddWithoutClose={(data) => { addRecipe(data); }}
              onCancel={() => setShowImportModal(false)}
              onGoToRecipes={() => { setShowImportModal(false); if (view !== 'list') navigateTo('list'); }}
              userRecipes={recipes}
            />
          </div>
        </div>
      )}

      {viewRecipeId && (() => {
        const recipe = getRecipe(viewRecipeId);
        if (!recipe) { setViewRecipeId(null); return null; }
        return (
          <div className={`${styles.importModalOverlay} ${styles.printableRecipe}`} onClick={() => setViewRecipeId(null)}>
            <div className={styles.importModalContent} onClick={e => e.stopPropagation()}>
              <button className={styles.importModalClose} onClick={() => setViewRecipeId(null)}>&times;</button>
              <RecipeDetail
                recipe={recipe}
                allTags={allTags}
                collapseIngredients
                onBack={() => setViewRecipeId(null)}
                onSave={(data) => { updateRecipe(viewRecipeId, data); }}
                onDelete={() => { handleDelete(viewRecipeId); setViewRecipeId(null); }}
                onAddToWeek={() => handleAddToWeek(viewRecipeId)}
                onRemoveFromWeek={() => handleRemoveFromWeek(viewRecipeId)}
                weeklyPlan={weeklyPlan}
                user={user}
                onAddIngredient={(name, usdaFood) => { setViewRecipeId(null); addIngredientFromRecipe(name, usdaFood); }}
                onPersistFields={(updates) => persistRecipeFields(viewRecipeId, updates)}
              />
            </div>
          </div>
        );
      })()}

      {showGoalsModal && (
        <GoalsPage
          asModal
          onComplete={(goals) => {
            onCompleteGoals(goals);
            onCloseGoalsModal();
          }}
          onSkip={onCloseGoalsModal}
          onBack={onCloseGoalsModal}
        />
      )}

      {modalView && (
        <div className={styles.importModalOverlay} onClick={() => setModalView(null)}>
          <div className={(modalView === 'nutrition-goals' || modalView === 'key-ingredients' || modalView === 'setup') ? styles.importModalContentWide : styles.importModalContent} onClick={e => e.stopPropagation()}>
            <button className={styles.importModalClose} onClick={() => setModalView(null)}>&times;</button>
            {modalView === 'nutrition-goals' ? (() => {
              let savedGoals = {};
              let savedSelected = null;
              let savedStats = null;
              try {
                const raw = localStorage.getItem('sunday-nutrition-goals');
                if (raw) {
                  savedGoals = JSON.parse(raw);
                  savedSelected = Object.keys(savedGoals);
                }
              } catch {}
              try {
                const rawStats = localStorage.getItem('sunday-body-stats');
                if (rawStats) savedStats = JSON.parse(rawStats);
              } catch {}
              return (
                <NutritionGoalsPage
                  initialSelected={savedSelected}
                  initialTargets={savedSelected ? savedGoals : undefined}
                  initialStats={savedStats}
                  recipes={recipes}
                  onComplete={(goals, stats) => {
                    localStorage.setItem('sunday-nutrition-goals', JSON.stringify(goals));
                    if (stats) localStorage.setItem('sunday-body-stats', JSON.stringify(stats));
                    if (user) {
                      saveField(user.uid, 'nutritionGoals', goals);
                      if (stats) saveField(user.uid, 'bodyStats', stats);
                    }
                  }}
                  onBack={() => setModalView(null)}
                />
              );
            })() : modalView === 'weight-tracker' ? (
              <WeightTracker onClose={() => setModalView(null)} user={user} />
            ) : modalView === 'key-ingredients' ? (
              <KeyIngredientsPage
                recipes={recipes}
                getRecipe={getRecipe}
                onClose={() => setModalView(null)}
                onSetup={() => setModalView('setup')}
              />
            ) : modalView === 'setup' ? (
              <OnboardingPage
                initialIngredients={JSON.parse(localStorage.getItem('sunday-key-ingredients') || '[]')}
                onComplete={(ingredients) => {
                  localStorage.setItem('sunday-key-ingredients', JSON.stringify(ingredients));
                  if (user) saveField(user.uid, 'keyIngredients', ingredients);
                }}
                onCancel={() => setModalView(null)}
                onViewSinceEaten={() => setModalView('key-ingredients')}
              />
            ) : modalView === 'import' ? (
              <ImportRecipePage
                onSave={(data) => { addRecipe(data); setModalView(null); }}
                onAddWithoutClose={(data) => { addRecipe(data); }}
                onCancel={() => setModalView(null)}
                onGoToRecipes={() => { setModalView(null); if (view !== 'list') navigateTo('list'); }}
                userRecipes={recipes}
              />
            ) : null}
          </div>
        </div>
      )}

      {/* Suppressed while a recipe/import overlay is up: that's not "this page". */}
      <PageAccessToggle
        pageKey={viewRecipeId || showImportModal ? null : (modalView || view)}
        access={pageAccess}
        onChange={updatePageAccess}
        user={user}
      />
      <HelpBubble user={user} currentView={view} />
      <UpdatePill />
    </div>
  );
}

// Views: "list" | "detail" | "add"
function App() {
  const {
    user, loading, dataReady, isGuest, currentOnboardingStep, justOnboarded, logOut,
    completeGoals, skipGoals, goBackOnboarding, advanceOnboarding,
    completeNutritionGoals, completeKeyIngredients, completeRecipeSetup,
    restartOnboarding, cancelOnboarding, hasCompletedOnboarding,
    deletionPendingAt, cancelDeletion,
  } = useAuth();

  const params = new URLSearchParams(window.location.search);

  const shareToken = params.get('share');
  if (shareToken) {
    return <SharedRecipePage token={shareToken} user={user} />;
  }

  // A restaurant texted from the Eating Out page. Public, so it sits ahead of
  // the auth gate like the links around it.
  const spotToken = spotShareToken(window.location.search);
  if (spotToken !== null) {
    return <SharedSpotPage token={spotToken} />;
  }

  // The air fryer table on a public url. Returned BEFORE the auth gate below —
  // ahead of `loading`, the login page and onboarding — because the whole point
  // is a link that works for somebody who has never heard of Prep Day. A signed-in
  // owner following their own link lands here too, and should: the link is how
  // you check what everyone else is seeing.
  //
  // /air-fryer/<token> is the link we hand out; ?airfryer=<token> is the same
  // page, kept because a url that survives being retyped is worth ten bytes.
  // Matched loosely (see airFryerShareRoute): a pasted link with `**` or a
  // full stop on the end used to fall through to the login page.
  const airFryerToken = airFryerShareRoute(window.location.pathname, window.location.search);
  if (airFryerToken !== null) {
    return <AirFryerSharePage token={airFryerToken} />;
  }

  // The public cookbook — every recipe, no login. Before the auth gate for the
  // same reason as the air fryer link above.
  const cookbook = cookbookShareRoute(window.location.pathname, window.location.search);
  if (cookbook !== null) {
    return <CookbookPage token={cookbook.token} recipeId={cookbook.recipeId} user={user} authLoading={loading} />;
  }

  if (loading || (user && !dataReady)) {
    return <LoadingScreen />;
  }

  if (!user && !isGuest) {
    return <LoginPage />;
  }

  const onboardingBack = hasCompletedOnboarding ? cancelOnboarding : logOut;

  if (currentOnboardingStep === 'goals') {
    const goalsSkip = hasCompletedOnboarding ? cancelOnboarding : skipGoals;
    const goalsBack = hasCompletedOnboarding ? cancelOnboarding : logOut;
    return (
      <ErrorBoundary>
        <AppContent
          key={user?.uid || 'guest'}
          user={user}
          logOut={logOut}
          isNewUser={false}
          restartOnboarding={restartOnboarding}
          showGoalsModal={false}
          onCloseGoalsModal={cancelOnboarding}
          onCompleteGoals={completeGoals}
          deletionPendingAt={deletionPendingAt}
          cancelDeletion={cancelDeletion}
        />
        <GoalsPage asModal onComplete={completeGoals} onSkip={goalsSkip} onBack={goalsBack} />
      </ErrorBoundary>
    );
  }

  if (currentOnboardingStep === 'nutrition-goals') {
    return <NutritionOnboarding onComplete={completeNutritionGoals} onBack={goBackOnboarding} />;
  }

  if (currentOnboardingStep === 'weight-setup') {
    return <WeightTracker onClose={advanceOnboarding} user={user} isOnboarding />;
  }

  if (currentOnboardingStep === 'key-ingredients') {
    return <OnboardingPage onComplete={completeKeyIngredients} onCancel={goBackOnboarding} onSkip={advanceOnboarding} />;
  }

  if (currentOnboardingStep === 'recipe-setup') {
    const onboardingAddRecipe = (input) => {
      const [data, sourcePhoto] = splitSourcePhoto(input);
      const newRecipe = { ...data, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
      applySourcePhoto(newRecipe.id, sourcePhoto);
      try {
        const existing = JSON.parse(localStorage.getItem('recipe-tracker-recipes') || '[]');
        const next = [newRecipe, ...existing];
        localStorage.setItem('recipe-tracker-recipes', JSON.stringify(next));
        if (user) saveField(user.uid, 'recipes', next);
      } catch {}
    };
    return <ImportRecipePage onSave={(data) => { onboardingAddRecipe(data); completeRecipeSetup(); }} onAddWithoutClose={(data) => { onboardingAddRecipe(data); }} onCancel={completeRecipeSetup} userRecipes={[]} isOnboarding />;
  }

  // key={user?.uid} forces full remount when the user changes,
  // so all useState initializers re-read from freshly-hydrated localStorage
  return (
    <ErrorBoundary>
      <AppContent
        key={user?.uid || 'guest'}
        user={user}
        logOut={logOut}
        isNewUser={justOnboarded}
        restartOnboarding={restartOnboarding}
        showGoalsModal={hasCompletedOnboarding && currentOnboardingStep === 'goals'}
        onCloseGoalsModal={cancelOnboarding}
        onCompleteGoals={completeGoals}
        deletionPendingAt={deletionPendingAt}
        cancelDeletion={cancelDeletion}
      />
    </ErrorBoundary>
  );
}

export default App;
