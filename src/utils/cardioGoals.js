// The three kinds of cardio on the Goals page, after Andrew Huberman's advice.
// `from`/`to` are shares of max heart rate.
export const CARDIO_GOALS = [
  {
    key: 'long',
    title: 'Long, low intensity',
    tag: 'Zone 2',
    duration: '45–75 min',
    from: 0.6,
    to: 0.7,
    feel: 'Nose-breathing pace; you can hold a conversation',
    why: 'Improves stroke volume (blood pumped per beat) and mitochondrial efficiency.',
    examples: 'Brisk walking, rucking or weighted hike, jogging, cycling, swimming',
  },
  {
    key: 'tempo',
    title: 'Moderate intensity',
    tag: 'Tempo',
    duration: '25–35 min',
    from: 0.75,
    to: 0.85,
    feel: 'Breathing hard; talking is difficult',
    why: 'Builds sustained cardiovascular stamina and lactate clearance.',
    examples: 'Faster-paced run, rowing, stair climber, steady cycling',
  },
  {
    key: 'intervals',
    title: 'High-intensity intervals',
    tag: 'HIIT / VO₂ max',
    duration: '6–17 min',
    durationNote: 'total work and rest',
    from: 0.9,
    to: 0.95,
    feel: 'All-out sprint effort',
    why: 'Maximizes VO₂ max and peak cardiac output.',
    examples: '8–12 rounds of 20–30 seconds all-out with 10 seconds rest, on an Assault bike, rower or uphill sprints',
  },
];

export const CARDIO_NOTES = [
  { label: 'Weekly total', text: 'Alongside one dedicated Zone 2 workout, 150–200 total minutes of Zone 2 movement a week, through daily brisk walks and active errands.' },
  { label: 'Recovery', text: 'Do cardio on non-lifting days, and leave at least 48 hours between heavy lower-body lifting and high-intensity sprints.' },
];

export const percentRange = (g) => `${Math.round(g.from * 100)}–${Math.round(g.to * 100)}%`;

/** "111–130 bpm", or null when max heart rate isn't known. */
export function bpmRange(g, maxHr) {
  return maxHr ? `${Math.round(g.from * maxHr)}–${Math.round(g.to * maxHr)} bpm` : null;
}
