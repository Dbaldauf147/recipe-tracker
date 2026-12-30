// The Relationships, Finance and Personal Development tabs of the Goals page. Open a goal to log a day,
// change it, or see its history.
import { useEffect, useMemo, useRef, useState } from 'react';
import { TREND_MONTHS, TREND_WEEKS, isGoalOn, summarizeGoals } from '../utils/goals';
import { canBeGoal, habitGoal, isDoneMark, withMark } from '../utils/habitGoals';
import { monthlyDueIn, periodKey, tracksDate } from '../utils/habitOutstanding';
import { LIFE_TYPES, SCREEN_GOAL, hasScreenTime, isDaily, lifeGoalList, lifeGoals, lifeNumber, monthOfWeek, pullVersion, withLog } from '../utils/lifeGoals';
import { loadHabitMarks, loadLifeGoals, loadScreenDays, saveHabitMark, saveLifeGoalList, saveLifeGoalLog } from '../utils/lifeGoalsStore';
import { isoDate, parseDate, weekDates } from '../utils/weekGoals';
import { GoalHistory } from './GoalHistory';
import { GoalsTable } from './GoalsTable';
import styles from './WeeklyGoalsPage.module.css';

/** A text box that saves when you leave it or press Enter. `parse` returns null
 *  for something unusable, which puts the old value back. */
function CommitInput({ value, parse, onCommit, ...props }) {
  const [draft, setDraft] = useState(null);
  function commit() {
    if (draft == null) return;
    const next = parse(draft);
    setDraft(null);
    if (next != null && next !== value) onCommit(next);
  }
  return (
    <input
      {...props}
      value={draft ?? value}
      onChange={e => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
    />
  );
}

const cleanName = text => text.trim().slice(0, 60) || null;

function LogDays({ goal, days, weekStart, todayKey, onLog }) {
  const money = goal.type !== 'days';
  return (
    <fieldset className={styles.logDays}>
      <legend>{money ? 'Dollars each day' : 'Tick the days you did it'}</legend>
      <div className={`${styles.logGrid} ${money ? styles.money : ''}`}>
        {weekDates(weekStart).map(date => {
          const d = parseDate(date);
          const day = d.toLocaleDateString('en-US', { weekday: 'short' });
          const full = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
          const future = date > todayKey;
          if (!money) {
            const on = days[date] > 0;
            return (
              <button key={date} type="button" aria-pressed={on} aria-label={full} disabled={future} onClick={() => onLog(date, on ? 0 : 1)}>
                <span>{day} {d.getDate()}</span>{on ? '✓' : '·'}
              </button>
            );
          }
          return (
            <label key={date}>
              <span>{day} {d.getDate()}</span>
              <CommitInput
                inputMode="decimal" placeholder="$0" aria-label={`${goal.name}, ${full}`} disabled={future}
                value={days[date] ?? ''} parse={text => (text.trim() === '' ? 0 : lifeNumber(text))} onCommit={v => onLog(date, v)}
              />
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

const MARK_TEXT = { done: '✓', exceeded: '✓', skipped: 'Skip', missed: '✕' };

/** The same, for a goal that follows a habit: these are the habit's own marks. */
function MarkHabit({ habit, type, habitLog, weekStart, todayKey, onMark }) {
  const markOn = key => habitLog[key]?.[habit.id];
  if (type !== 'days') {
    const month = monthOfWeek(weekStart, todayKey);
    const key = type === 'monthly' ? month.slice(0, 7) : periodKey('Weekly', weekStart);
    const on = isDoneMark(markOn(key));
    return (
      <fieldset className={styles.logDays}>
        <legend>{type === 'monthly' ? `Mark ${parseDate(month).toLocaleDateString('en-US', { month: 'long' })}` : 'Mark this week'}</legend>
        <div className={`${styles.logGrid} ${styles.oneButton}`}>
          <button type="button" aria-pressed={on} onClick={() => onMark(key, on ? null : 'done')}>{on ? '✓ Done' : 'Mark done'}</button>
        </div>
      </fieldset>
    );
  }
  return (
    <fieldset className={styles.logDays}>
      <legend>Tick the days you did it</legend>
      <div className={styles.logGrid}>
        {weekDates(weekStart).map(date => {
          const d = parseDate(date);
          const mark = markOn(date);
          const on = isDoneMark(mark);
          const full = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
          return (
            <button
              key={date} type="button" aria-pressed={on}
              aria-label={`${full}${mark === 'skipped' ? ', skipped' : mark === 'missed' ? ', missed' : ''}`}
              disabled={date > todayKey || (!mark && !tracksDate(habit, d))}
              onClick={() => onMark(date, on ? null : 'done')}
            >
              <span>{d.toLocaleDateString('en-US', { weekday: 'short' })} {d.getDate()}</span>{MARK_TEXT[mark] || '·'}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

const ADD_TYPES = ['days', 'save', 'limit'];
const NAME_HINT = { relationships: 'Write to Grandma', finance: 'Pay down the card', personal: 'Practice guitar' };

function AddGoal({ area, disabled, habits, onAdd, onAddHabit, onAddScreen }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [type, setType] = useState('days');
  const [target, setTarget] = useState('1');
  const [habitId, setHabitId] = useState('');
  const fromHabit = type === 'habit';
  const habit = habits.find(h => h.id === habitId);
  const everyDay = type === 'daily';
  const amount = fromHabit || everyDay ? 7 : lifeNumber(target, LIFE_TYPES[type].max);
  const ready = fromHabit ? !!habit : type === 'screen' ? amount != null : cleanName(name) && amount != null && (amount > 0 || type === 'limit');

  if (!open) return <button type="button" className={styles.plainBtn} disabled={disabled} onClick={() => setOpen(true)}>+ Add a goal</button>;
  return (
    <form
      className={styles.fields}
      onSubmit={e => {
        e.preventDefault();
        if (!ready) return;
        if (type === 'screen') onAddScreen(Math.round(amount));
        else if (fromHabit) onAddHabit(habit);
        else if (everyDay) onAdd({ name: cleanName(name), type: 'days', target: 7, daily: true });
        else onAdd({ name: cleanName(name), type, target: type === 'days' ? Math.round(amount) || 1 : amount });
        setName('');
        setHabitId('');
        setType('days');
        setTarget('1');
        setOpen(false);
      }}
    >
      {!fromHabit && type !== 'screen' && <label>Goal<input autoFocus value={name} maxLength={60} placeholder={NAME_HINT[area]} onChange={e => setName(e.target.value)} /></label>}
      <label>Counts
        <select value={type} onChange={e => { setType(e.target.value); setTarget(String(LIFE_TYPES[e.target.value]?.target ?? 1)); }}>
          <option value="daily">Every day</option>
          {ADD_TYPES.map(k => <option key={k} value={k}>{LIFE_TYPES[k].label}</option>)}
          {onAddScreen && <option value="screen">Instagram minutes a day, at most</option>}
          {habits.length > 0 && <option value="habit">One of your habits</option>}
        </select>
      </label>
      {fromHabit && (
        <label>Habit
          <select value={habitId} onChange={e => setHabitId(e.target.value)}>
            <option value="">Choose…</option>
            {habits.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
          </select>
        </label>
      )}
      {!fromHabit && !everyDay && <label>{type === 'days' ? 'Days' : type === 'screen' ? 'Minutes' : 'Dollars'}<input className={styles.target} inputMode="decimal" value={target} onChange={e => setTarget(e.target.value)} /></label>}
      <button type="submit" className={styles.addBtn} disabled={!ready}>Add goal</button>
      <button type="button" className={styles.plainBtn} onClick={() => setOpen(false)}>Cancel</button>
    </form>
  );
}

export function LifeGoals({ area, user, weekStart }) {
  const uid = user?.uid;
  const [saved, setSaved] = useState({});
  const [marks, setMarks] = useState(null); // null: couldn't be loaded
  const [screenDays, setScreenDays] = useState(null); // null: couldn't be loaded
  const [load, setLoad] = useState('loading');
  const [saveFailed, setSaveFailed] = useState(false);
  const [openKey, setOpenKey] = useState(null);
  const [todayKey, setTodayKey] = useState(() => isoDate(new Date()));
  // Left open overnight, "today" has to move on.
  useEffect(() => {
    const timer = setInterval(() => setTodayKey(isoDate(new Date())), 30000);
    return () => clearInterval(timer);
  }, []);
  // Marks save one after another, so quick clicks land in order.
  const markChain = useRef(Promise.resolve());
  // Quick changes each build on the last, before a re-render.
  const savedRef = useRef(saved);

  useEffect(() => {
    let cancelled = false;
    const habitMarks = loadHabitMarks(uid).catch(err => {
      console.warn('Could not load habits', err);
      return null;
    });
    const screen = loadScreenDays(uid).catch(err => {
      console.warn('Could not load Instagram time', err);
      return null;
    });
    Promise.all([loadLifeGoals(uid), habitMarks, screen]).then(([all, found, days]) => {
      if (cancelled) return;
      setScreenDays(days);
      setMarks(found);
      savedRef.current = all;
      setSaved(all);
      setLoad('ready');
    }).catch(err => {
      console.warn('Could not load goals', err);
      if (!cancelled) setLoad('failed');
    });
    return () => { cancelled = true; };
  }, [uid]);

  function change(next, save) {
    savedRef.current = next;
    setSaved(next);
    save(next).then(() => setSaveFailed(false)).catch(err => {
      console.warn('Failed to save goals', err);
      setSaveFailed(true);
    });
  }
  const log = (id, date, value) => change(
    withLog(savedRef.current, id, date, value), all => saveLifeGoalLog(uid, id, date, all),
  );
  function markHabit(habitId, key, mark) {
    const before = marks.habitLog[key]?.[habitId] ?? null;
    const show = m => setMarks(prev => ({ ...prev, habitLog: withMark(prev.habitLog, { key, habitId, mark: m }) }));
    show(mark);
    markChain.current = markChain.current.then(() => saveHabitMark(uid, { key, habitId, mark })).then(() => setSaveFailed(false)).catch(err => {
      console.warn('Failed to save habit mark', err);
      show(before);
      setSaveFailed(true);
    });
  }
  const changeList = edit => {
    const now = savedRef.current;
    change(
      {
        ...now,
        goals: { ...now.goals, [area]: edit(lifeGoalList(now, area, marks?.habits, screenDays)) },
        // Without the habits or the Instagram time there was nothing to pull in yet.
        habitsPulled: { ...now.habitsPulled, [area]: marks?.habits.length && screenDays ? pullVersion(area) : now.habitsPulled?.[area] || 0 },
      },
      all => saveLifeGoalList(uid, area, all),
    );
  };
  const patch = (id, fields) => changeList(list => list.map(g => (g.id === id ? { ...g, ...fields } : g)));

  const goals = lifeGoalList(saved, area, marks?.habits, screenDays);
  const { defs, data, targets } = useMemo(() => lifeGoals(saved, area, todayKey, { ...marks, screenDays }), [saved, area, todayKey, marks, screenDays]);
  const summary = useMemo(() => {
    const s = summarizeGoals(weekStart, data, targets, defs);
    // In your own order: ticking a day would otherwise move the row you're in.
    return { ...s, rows: defs.map(d => s.rows.find(r => r.def === d)).filter(Boolean) };
  }, [weekStart, data, targets, defs]);

  const showsToday = weekDates(weekStart).includes(todayKey);
  /** A one-click tick for today (this week, for a weekly habit) on the row itself. */
  function todayButton(def) {
    const goal = goals.find(g => g.id === def.key);
    if (!showsToday || !isGoalOn(def, targets[def.key])) return null;
    const weekly = goal.type === 'times';
    const monthly = goal.type === 'monthly';
    let on;
    let toggle;
    if (goal.habitId) {
      if (!uid || !def.habit || (!weekly && !monthly && !tracksDate(def.habit, parseDate(todayKey)))) return null;
      if (monthly && !monthlyDueIn(def.habit, todayKey.slice(0, 7))) return null;
      const key = monthly ? todayKey.slice(0, 7) : weekly ? periodKey('Weekly', weekStart) : todayKey;
      on = isDoneMark(marks.habitLog[key]?.[goal.habitId]);
      toggle = () => markHabit(goal.habitId, key, on ? null : 'done');
    } else {
      if (goal.type !== 'days') return null;
      on = saved.logs?.[goal.id]?.[todayKey] > 0;
      toggle = () => log(goal.id, todayKey, on ? 0 : 1);
    }
    const when = monthly ? 'this month' : weekly ? 'this week' : 'today';
    return (
      <button
        type="button" className={styles.todayBtn} aria-pressed={on} aria-label={`${def.label}: done ${when}`}
        onClick={e => { e.stopPropagation(); toggle(); }}
      >{on ? `✓ Done ${when}` : `Mark ${when}`}</button>
    );
  }

  function renderEditor(def) {
    const goal = goals.find(g => g.id === def.key);
    const target = targets[def.key];
    const daily = isDaily(goal);
    const step = n => patch(goal.id, { target: Math.min(def.max, Math.max(0, target + n)) });
    return (
      <div className={styles.editor}>
        <p className={styles.goalNote}>{def.per}.</p>
        {goal.type === 'days' && (
          <div className={styles.goalKind}>
            <div className={styles.viewSwitch} role="group" aria-label={`Judge ${def.label}`}>
              {[[true, 'Daily goal'], [false, 'Weekly goal']].map(([value, label]) => (
                <button key={label} type="button" aria-pressed={daily === value} onClick={() => { if (daily !== value) patch(goal.id, { daily: value }); }}>{label}</button>
              ))}
            </div>
            <span>{daily ? 'Met or missed each day.' : 'Met or missed each week, by how many days you did it.'}</span>
          </div>
        )}
        {isGoalOn(def, target) && !goal.habitId && goal.type !== 'screen' && (
          <LogDays goal={goal} days={saved.logs?.[goal.id] || {}} weekStart={weekStart} todayKey={todayKey} onLog={(date, v) => log(goal.id, date, v)} />
        )}
        {isGoalOn(def, target) && goal.habitId && def.habit && uid && (
          <MarkHabit
            habit={def.habit} type={goal.type} habitLog={marks.habitLog} weekStart={weekStart} todayKey={todayKey}
            onMark={(key, mark) => markHabit(goal.habitId, key, mark)}
          />
        )}
        {isGoalOn(def, target) && <GoalHistory key={`${def.key}-${daily}`} def={def} target={target} weekStart={weekStart} data={data} />}
        <div className={styles.fields}>
          {daily ? null : LIFE_TYPES[goal.type].unit !== '$' ? (
            <div className={styles.stepper}>
              <button type="button" onClick={() => step(-def.step)} disabled={target <= 0} aria-label={`Lower the ${def.label} goal`}>−</button>
              <output aria-label={`${def.label} goal`}>{target}</output>
              <button type="button" onClick={() => step(def.step)} disabled={target >= def.max} aria-label={`Raise the ${def.label} goal`}>+</button>
            </div>
          ) : (
            <label>{LIFE_TYPES[goal.type].label}
              <CommitInput className={styles.target} inputMode="decimal" value={target} parse={lifeNumber} onCommit={v => patch(goal.id, { target: v })} />
            </label>
          )}
          <label>Name<CommitInput value={goal.name} maxLength={60} parse={cleanName} onCommit={name => patch(goal.id, { name })} /></label>
          <button
            type="button" className={styles.plainBtn}
            onClick={() => { if (window.confirm(`Remove “${goal.name}” from your goals?`)) { setOpenKey(null); changeList(list => list.filter(g => g.id !== goal.id)); } }}
          >Remove goal</button>
        </div>
        <p className={styles.goalNote}>Saves as you go.{def.kind === 'min' && !daily ? ' Set the goal to 0 to turn it off.' : ''}</p>
      </div>
    );
  }

  // Changes on top of a list that hasn't arrived would replace it.
  if (load === 'loading') return <p className={styles.loadingNote} role="status">Loading your goals…</p>;
  if (load === 'failed') return <p className={styles.notice}>Couldn’t load your goals. Check your connection and reload.</p>;

  const openOff = summary.off.find(d => d.key === openKey);
  return (
    <>
      <p className={styles.headline}>
        <strong>{summary.met} of {summary.rows.length}</strong> goals met{summary.running ? ' so far' : ''}
      </p>
      {saveFailed && <p className={styles.notice} role="alert">Your last change didn’t save. Check your connection and make it again.</p>}
      {!marks && goals.some(g => g.habitId) && <p className={styles.notice}>Couldn’t load your habits, so the goals that follow one are blank. Check your connection and reload.</p>}
      {!screenDays && goals.some(g => g.type === 'screen') && <p className={styles.notice}>Couldn’t load your Instagram time, so that goal is blank. Check your connection and reload.</p>}
      {summary.rows.length > 0 && <GoalsTable rows={summary.rows} weekStart={weekStart} openKey={openKey} setOpenKey={setOpenKey} renderEditor={renderEditor} action={todayButton} />}
      {summary.off.length > 0 && (
        <div className={styles.off}>
          <span>Turned off:</span>
          {summary.off.map(d => (
            <button key={d.key} type="button" onClick={() => setOpenKey(openKey === d.key ? null : d.key)} aria-expanded={openKey === d.key}>
              {d.icon} {d.label}
            </button>
          ))}
          {openOff && renderEditor(openOff)}
        </div>
      )}
      <div className={styles.addArea}>
        <AddGoal
          area={area}
          habits={(marks?.habits || []).filter(h => canBeGoal(h) && !goals.some(g => g.habitId === h.id))}
          onAddHabit={h => changeList(list => [...list, habitGoal(h)])}
          onAddScreen={area === 'personal' && hasScreenTime(screenDays) && !goals.some(g => g.type === 'screen')
            ? target => changeList(list => [...list, { ...SCREEN_GOAL, target }]) : undefined}
          onAdd={g => changeList(list => [...list, { ...g, id: `g${Date.now().toString(36)}`, icon: '🎯', since: todayKey }])}
        />
      </div>
      <p className={styles.footnote}>
        Click a goal to log it, change it or see past results. The percentages are how many finished weeks met it in the
        past {TREND_WEEKS} weeks and {TREND_MONTHS} months, judged against today’s goal; a daily goal counts days instead, and a monthly one months. Once you’ve started, a week with nothing
        logged counts as a miss, except for a spending limit, or a habit you skipped all week, which are left out.
      </p>
    </>
  );
}
