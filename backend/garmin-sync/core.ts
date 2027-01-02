// Garmin client + day mapping for garmin-sync. No Deno calls in here, so it can be tested in Node.
// Endpoints: Garmin Connect Personal API (official, read-only, one key per person).
// Garmin does not publish the response shapes, so every answer is also kept as-is in garmin_daily.raw.
// v2: field names corrected to the ones the Personal API really uses (they differ from the Garmin app's own names).
// v2.1: distance path corrected from a real answer (movement.steps.distanceInMeters).

export const GARMIN_HOST = "https://personal.connectapi.garmin.com";
const TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";
type J = Record<string, unknown>;
export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export async function getToken(apiKey: string, f: Fetcher): Promise<string> {
  const r = await f(GARMIN_HOST + TOKEN_PATH, {
    method: "POST", headers: { Accept: "*/*", Authorization: `ApiKey ${apiKey}` }, signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`Garmin key not accepted (HTTP ${r.status}). It may be mistyped, deleted or expired.`);
  const t = (await r.text()).trim();
  if (!t) throw new Error("Garmin returned an empty token.");
  return t;
}

async function get(path: string, token: string, f: Fetcher): Promise<unknown> {
  const r = await f(GARMIN_HOST + path, {
    headers: { Accept: "application/json", Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

export const shiftDate = (d: string, n: number) =>
  new Date(Date.parse(d + "T12:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);

// Garmin's narrowest limit among these calls is 28 days.
export const MAX_DAYS = 28;

// Deliberately NOT requested: women's health, weight, food logs, GPS tracks.
const RANGE: Record<string, (a: string, b: string) => string> = {
  daily: (a, b) => `/usersummary-service/v2/dailysummaries?startDate=${a}&endDate=${b}`,
  activities: (a, b) => `/activitylist-service/activities/search/activities?start=0&limit=50&startDate=${a}&endDate=${b}`,
};
const PER_DAY: Record<string, (d: string) => string> = {
  sleep: (d) => `/sleep-service/sleep/dailySleep?date=${d}`,
  hrv: (d) => `/hrv-service/hrv/${d}`,
};

const isObj = (v: unknown): v is J => !!v && typeof v === "object" && !Array.isArray(v);
const DATE_KEYS = ["calendarDate", "summaryDate", "date", "startTimeLocal"];
const dateOf = (o: J): string | null => {
  for (const k of DATE_KEYS) if (typeof o[k] === "string" && /^\d{4}-\d\d-\d\d/.test(o[k] as string)) return (o[k] as string).slice(0, 10);
  return null;
};

// Collect the dated records wherever Garmin nests them (a bare list, {values: []}, {hrvSummaries: []}, ...).
// A dated record is not searched any deeper.
export function datedRecords(v: unknown, depth = 0): { date: string; rec: J }[] {
  if (depth > 4) return [];
  if (Array.isArray(v)) return v.flatMap((x) => datedRecords(x, depth + 1));
  if (!isObj(v)) return [];
  const date = dateOf(v);
  if (date) return [{ date, rec: v }];
  return Object.values(v).flatMap((x) => datedRecords(x, depth + 1));
}

// The finite, non-negative number at a dotted path, or null. Garmin uses negative numbers for "not enough data".
export function num(rec: unknown, path: string): number | null {
  let v: unknown = rec;
  for (const k of path.split(".")) { if (!isObj(v)) return null; v = v[k]; }
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}
const int = (v: number | null) => (v === null ? null : Math.round(v));
const miles = (m: number | null) => (m === null ? null : Math.round((m / 1609.344) * 100) / 100);

export interface Activity { name: string; type: string; start: string; miles: number | null; minutes: number | null; avg_hr: number | null; calories: number | null }
export function mapActivity(a: J): Activity {
  const t = isObj(a.activityType) ? a.activityType.typeKey : a.activityType;
  const secs = num(a, "duration");
  return {
    name: String(a.activityName ?? "").slice(0, 80), type: String(t ?? "").slice(0, 40), start: String(a.startTimeLocal ?? ""),
    miles: miles(num(a, "distance")), minutes: secs === null ? null : Math.round(secs / 60),
    avg_hr: int(num(a, "averageHR")), calories: int(num(a, "calories")),
  };
}

export interface DayRow {
  owner: string; day: string; steps: number | null; distance_mi: number | null; active_calories: number | null;
  intensity_min: number | null; resting_hr: number | null; avg_stress: number | null;
  body_battery_high: number | null; body_battery_low: number | null;
  sleep_min: number | null; sleep_score: number | null; hrv_ms: number | null;
  activities: Activity[]; raw: J; synced_at: string;
}

export function mapDay(owner: string, day: string, d: J | null, s: J | null, h: J | null, acts: J[], now: string): DayRow {
  const sleepSec = num(s, "sleepTimeSeconds");
  const mod = num(d, "intensityMinutes.moderate"), vig = num(d, "intensityMinutes.vigorous");
  return {
    owner, day,
    steps: int(num(d, "movement.steps.value")),
    distance_mi: miles(num(d, "movement.steps.distanceInMeters")),
    active_calories: int(num(d, "calories.burnedActive")),
    // Garmin counts vigorous minutes double toward the weekly goal.
    intensity_min: mod === null && vig === null ? null : int((mod ?? 0) + 2 * (vig ?? 0)),
    resting_hr: int(num(d, "heartRate.restingValue")),
    avg_stress: int(num(d, "stress.avgLevel")),
    body_battery_high: int(num(d, "bodyBattery.maxValue")),
    body_battery_low: int(num(d, "bodyBattery.minValue")),
    sleep_min: sleepSec === null ? null : Math.round(sleepSec / 60),
    sleep_score: int(num(s, "sleepScores.overall.value")),
    hrv_ms: int(num(h, "hrvSummary.lastNightAvg")),
    activities: acts.map(mapActivity), raw: { daily: d, sleep: s, hrv: h }, synced_at: now,
  };
}

// Columns each source fills. When a source failed for a day, its columns (and raw) are left out of that day's row,
// so a good earlier value is never overwritten with a blank.
const COLS: Record<string, string[]> = {
  daily: ["steps", "distance_mi", "active_calories", "intensity_min", "resting_hr", "avg_stress", "body_battery_high", "body_battery_low"],
  sleep: ["sleep_min", "sleep_score"], hrv: ["hrv_ms"], activities: ["activities"],
};
export function withoutFailed(row: DayRow, failed: string[]): Partial<DayRow> {
  if (!failed.length) return row;
  const drop = new Set(failed.flatMap((s) => COLS[s] ?? []).concat("raw"));
  return Object.fromEntries(Object.entries(row).filter(([k]) => !drop.has(k))) as Partial<DayRow>;
}

// opts.skipEmpty (history backfill): when Garmin has no daily numbers and no activities anywhere in the window, answer
// { empty: true } after the two range calls instead of asking for sleep and HRV day by day. stopped = Garmin said 429.
export async function pullDays(owner: string, apiKey: string, from: string, to: string, f: Fetcher, now = new Date().toISOString(), opts: { skipEmpty?: boolean } = {}) {
  const token = await getToken(apiKey, f);
  const problems: string[] = []; let stopped = false;
  // One call at a time. One failing call never costs the others, except "too many requests" (429), which stops the run.
  const ask = async (label: string, path: string): Promise<{ ok: boolean; v: unknown }> => {
    if (stopped) return { ok: false, v: null };
    try { return { ok: true, v: await get(path, token, f) }; }
    catch (e) {
      const m = (e as Error).message;
      if (m === "HTTP 429") { stopped = true; problems.push("Garmin said too many requests; stopped, the next run fills the rest"); }
      else problems.push(`${label}: ${m}`);
      return { ok: false, v: null };
    }
  };
  const daily = await ask("daily", RANGE.daily(from, to));
  const activities = await ask("activities", RANGE.activities(from, to));
  const dailyRecs = datedRecords(daily.v), actRecs = datedRecords(activities.v);
  if (opts.skipEmpty && !stopped) {
    // An error is not an empty window: the caller must not count it as "start of history".
    if (!daily.ok || !activities.ok) return { rows: [] as Partial<DayRow>[], problems, empty: false, failed: true, stopped };
    if (dailyRecs.length === 0 && actRecs.length === 0) return { rows: [] as Partial<DayRow>[], problems, empty: true, failed: false, stopped };
  }
  const rows: Partial<DayRow>[] = [];
  for (let day = to; day >= from; day = shiftDate(day, -1)) {   // newest first, in case the run is stopped
    const sleep = await ask(`sleep ${day}`, PER_DAY.sleep(day)), hrv = await ask(`hrv ${day}`, PER_DAY.hrv(day));
    const d = dailyRecs.find((r) => r.date === day)?.rec ?? null;
    const s = isObj(sleep.v) ? sleep.v : null, h = isObj(hrv.v) ? hrv.v : null;
    const acts = actRecs.filter((r) => r.date === day).map((r) => r.rec);
    if (!d && !s && !h && !acts.length) continue;
    const failed = Object.entries({ daily, activities, sleep, hrv }).filter(([, a]) => !a.ok).map(([n]) => n);
    rows.push(withoutFailed(mapDay(owner, day, d, s, h, acts, now), failed));
  }
  return { rows, problems, empty: false, failed: false, stopped };
}
