// Pure maths for the Garmin card (no Deno calls, so it can be tested in Node).
// The question: "Am I getting better?" answered the simple way: yesterday, this past week, this past month and the past
// 12 months, side by side, for a handful of measures.
// A change only counts as real when it is bigger than the day-to-day wobble (about 2 standard errors) AND bigger than a
// small practical floor for that measure. Otherwise it is "steady". Too few days -> "unknown" (not enough history yet).
// Facts about the watch numbers only. Nothing here is medical advice.

export interface Act { minutes: number | null; type?: string | null; miles?: number | null }
export interface DayRow {
  day: string; steps: number | null; distance_mi: number | null; intensity_min: number | null;
  resting_hr: number | null; avg_stress: number | null; sleep_min: number | null; sleep_score: number | null; sleep_respiration: number | null;
  hrv_ms: number | null; activities: Act[] | null;
}
export type Verdict = "better" | "worse" | "up" | "down" | "steady" | "unknown";   // up / down: for measures with no good or bad direction

export const shift = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);

export interface Metric {
  key: string; label: string; unit: string; better: "higher" | "lower" | "neutral"; digits: number; main: boolean;
  floor: number;      // smallest change, in the metric's own units, that is worth calling real
  overnight?: boolean; // measured while asleep: this morning's row already holds last night's number
  get: (r: DayRow) => number | null;
}
export const METRICS: Metric[] = [
  // The ones Dave asked for first: sleep score, resting heart rate, stress, respiration, steps.
  { key: "sleep_score", label: "Sleep score", unit: "", better: "higher", digits: 0, main: true, floor: 3, overnight: true, get: (r) => r.sleep_score },
  { key: "resting_hr", label: "Resting heart rate", unit: "bpm", better: "lower", digits: 1, main: true, floor: 1, get: (r) => r.resting_hr },
  { key: "avg_stress", label: "Stress level", unit: "", better: "lower", digits: 0, main: true, floor: 2, get: (r) => r.avg_stress },
  { key: "sleep_respiration", label: "Respiration (asleep)", unit: "breaths/min", better: "neutral", digits: 1, main: true, floor: 0.5, overnight: true, get: (r) => r.sleep_respiration },
  { key: "steps", label: "Steps", unit: "", better: "higher", digits: 0, main: true, floor: 400, get: (r) => r.steps },
  // Behind a fold.
  { key: "sleep_min", label: "Sleep time", unit: "min", better: "higher", digits: 0, main: false, floor: 10, overnight: true, get: (r) => r.sleep_min },
  { key: "hrv_ms", label: "Overnight HRV", unit: "ms", better: "higher", digits: 0, main: false, floor: 2, overnight: true, get: (r) => r.hrv_ms },
  { key: "intensity_min", label: "Intensity minutes", unit: "min", better: "higher", digits: 0, main: false, floor: 8, get: (r) => r.intensity_min },
];

const MIN = { week: 4, month: 15, yearOlder: 45, monthOlder: 10 };

export function values(rows: DayRow[], m: Metric, from: string, to: string): number[] {
  const out: number[] = [];
  for (const r of rows) if (r.day >= from && r.day <= to) { const v = m.get(r); if (v !== null && Number.isFinite(v)) out.push(v); }
  return out;
}
export function stats(v: number[]) {
  const n = v.length;
  if (!n) return { n: 0, mean: null as number | null, sd: 0 };
  const mean = v.reduce((a, b) => a + b, 0) / n;
  return { n, mean, sd: n > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0 };
}

// Is `a` really different from `b`, and is that better or worse for this measure?
export function judge(a: number[], b: number[], m: Metric, minA: number, minB: number): { diff: number | null; verdict: Verdict } {
  const A = stats(a), B = stats(b);
  if (A.n < minA || B.n < minB || A.mean === null || B.mean === null) return { diff: null, verdict: "unknown" };
  const d = A.mean - B.mean;
  const se = Math.sqrt(A.sd ** 2 / A.n + B.sd ** 2 / B.n);
  const z = se > 0 ? d / se : (d === 0 ? 0 : Math.sign(d) * 99);
  const real = Math.abs(z) >= 2 && Math.abs(d) >= m.floor;
  if (!real) return { diff: d, verdict: "steady" };
  if (m.better === "neutral") return { diff: d, verdict: d > 0 ? "up" : "down" };
  return { diff: d, verdict: (d > 0) === (m.better === "higher") ? "better" : "worse" };
}

// Garmin's own sleep score bands: 80+ good or better, 60-79 fair, under 60 poor.
export function sleepBands(rows: DayRow[], m: Metric, end: string) {
  const share = (v: number[]) => v.length ? { good: v.filter((x) => x >= 80).length / v.length, poor: v.filter((x) => x < 60).length / v.length } : null;
  const mo = values(rows, m, shift(end, -29), end), yr = values(rows, m, shift(end, -364), end);
  if (mo.length < MIN.month) return null;
  return {
    nights: mo.length, good: mo.filter((x) => x >= 80).length, fair: mo.filter((x) => x >= 60 && x < 80).length, poor: mo.filter((x) => x < 60).length,
    lowest: Math.min(...mo), highest: Math.max(...mo),
    year: yr.length >= 60 ? share(yr) : null,   // share of the past 12 months' nights that were good (80+) / poor (<60)
  };
}

export function metricReport(rows: DayRow[], m: Metric, today: string) {
  // Overnight numbers are already in this morning's row; everything else runs through yesterday (today is still in progress).
  const todayVal = values(rows, m, today, today)[0] ?? null;
  const end = m.overnight && todayVal !== null ? today : shift(today, -1);
  const latest = values(rows, m, end, end)[0] ?? null;
  const wk = values(rows, m, shift(end, -6), end);
  const mo = values(rows, m, shift(end, -29), end);
  const yr = values(rows, m, shift(end, -364), end);
  const moBefore = values(rows, m, shift(end, -29), shift(end, -7));     // the rest of the month, without this week
  const yrBefore = values(rows, m, shift(end, -364), shift(end, -30));   // the year without this month
  const W = stats(wk), M = stats(mo), Y = stats(yr);
  return {
    key: m.key, label: m.label, unit: m.unit, better: m.better, digits: m.digits, main: m.main,
    latest, latest_label: m.overnight && end === today ? "Last night" : "Yesterday", latest_day: end,
    week: W.n >= MIN.week ? W.mean : null, month: M.n >= MIN.month ? M.mean : null, year: Y.n >= 60 ? Y.mean : null,
    days: { week: W.n, month: M.n, year: Y.n },
    week_vs_month: judge(wk, moBefore, m, MIN.week, MIN.monthOlder), month_vs_year: judge(mo, yrBefore, m, MIN.month, MIN.yearOlder),
    bands: m.key === "sleep_score" ? sleepBands(rows, m, end) : null,
  };
}
export type MetricReport = ReturnType<typeof metricReport>;

export function headline(reports: MetricReport[], historyDays: number) {
  const known = reports.filter((r) => r.better !== "neutral" && r.month_vs_year.verdict !== "unknown");
  const better = known.filter((r) => r.month_vs_year.verdict === "better").length;
  const worse = known.filter((r) => r.month_vs_year.verdict === "worse").length;
  const steady = known.length - better - worse;
  const text = known.length
    ? `Past 30 days vs your longer average: ${better} better, ${worse} slipped, ${steady} steady.`
    : `Only ${historyDays} day${historyDays === 1 ? "" : "s"} of history so far. The 12-month comparison appears as older days load.`;
  return { text, better, worse, steady, known: known.length };
}

// Dave's own daily goals: a 2-mile walk and 15 minutes of exercise.
// A walk is a WALK THE WATCH REGISTERED AS AN ACTIVITY (type walking, casual walking, speed walking), not the day's step distance:
// his steps include the whole day on his feet, and the goal is the walk he went out and did.
export const WALK_MI = 2, EXERCISE_MIN = 15;
const actMinutes = (r: DayRow) => (r.activities ?? []).reduce((a, x) => a + (x.minutes ?? 0), 0);
export const isWalk = (a: Act) => /walk/i.test(String(a.type ?? ""));
export const walkMiles = (r: DayRow | undefined) => (r?.activities ?? []).filter(isWalk).reduce((a, x) => a + (x.miles ?? 0), 0);
export const walkCount = (r: DayRow | undefined) => (r?.activities ?? []).filter(isWalk).length;
export const walkDone = (r: DayRow | undefined) => !!r && walkMiles(r) >= WALK_MI;
export const exerciseDone = (r: DayRow | undefined) => !!r && (actMinutes(r) >= EXERCISE_MIN || (r.intensity_min ?? 0) >= EXERCISE_MIN);

export function goals(rows: DayRow[], today: string) {
  const by = new Map(rows.map((r) => [r.day, r]));
  const t = by.get(today);
  const span = (n: number) => Array.from({ length: n }, (_, i) => by.get(shift(today, -1 - i)));
  const count = (list: (DayRow | undefined)[]) => ({ walk: list.filter(walkDone).length, exercise: list.filter(exerciseDone).length, of: list.filter(Boolean).length });
  return {
    targets: { walk_mi: WALK_MI, exercise_min: EXERCISE_MIN },
    today: { walk_mi: walkMiles(t), walks: walkCount(t), distance_mi: t?.distance_mi ?? null, steps: t?.steps ?? null, intensity_min: t?.intensity_min ?? null, activity_min: t ? actMinutes(t) : null, walk_done: walkDone(t), exercise_done: exerciseDone(t) },
    last7: count(span(7)), last30: count(span(30)),
  };
}

// 2027 goal: 730 miles over the year, which is exactly 2 miles a day. Miles are the walks the watch registered as activities (not step distance).
export const YEAR_GOAL = { year: 2027, miles: 730 };
export function yearGoal(rows: DayRow[], today: string) {
  const y = Number(today.slice(0, 4));
  if (y !== YEAR_GOAL.year) return null;
  const start = `${y}-01-01`, daysInYear = (Date.parse(`${y + 1}-01-01T12:00:00Z`) - Date.parse(`${y}-01-01T12:00:00Z`)) / 86_400_000;
  const through = shift(today, -1);                                             // full days done
  const done = Math.round((Date.parse(through + "T12:00:00Z") - Date.parse(start + "T12:00:00Z")) / 86_400_000) + 1;   // 0 on Jan 1
  const inYear = rows.filter((r) => r.day >= start && r.day <= through);
  const ytd = inYear.reduce((a, r) => a + walkMiles(r), 0);
  const todayMi = walkMiles(rows.find((r) => r.day === today));
  const perDay = YEAR_GOAL.miles / daysInYear, expected = perDay * Math.max(0, done);
  const left = daysInYear - Math.max(0, done);                                  // today counts as a day still to walk
  return {
    year: y, target_mi: YEAR_GOAL.miles, per_day_mi: perDay, days_done: Math.max(0, done), days_in_year: daysInYear,
    ytd_mi: ytd, today_mi: todayMi, expected_mi: expected, ahead_mi: ytd - expected, days_with_data: inYear.length,
    pace_mi_per_day: done >= 7 ? ytd / done : null,
    projected_mi: done >= 7 ? (ytd / done) * daysInYear : null,
    need_per_day_mi: left > 0 ? Math.max(0, YEAR_GOAL.miles - ytd) / left : null, days_left: left,
  };
}

export function analyze(rows: DayRow[], today: string) {
  const metrics = METRICS.map((m) => metricReport(rows, m, today));
  return { through: shift(today, -1), headline: headline(metrics, rows.length), metrics, goals: goals(rows, today), year_goal: yearGoal(rows, today) };
}
