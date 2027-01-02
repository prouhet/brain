// ============================================================
// STUDIO STRONG BRAIN: Garmin Sync v2.1 (Jan 1, 2027)
// ============================================================
// Pulls each person's own Garmin numbers into public.garmin_daily, one row per person per day.
// Dave and Doreen each have their own Garmin account and their own key. Rows are stored by owner.
// Run by the Supabase cron job "garmin-sync".
//
//   POST ?key=BRIEF_TRIGGER_KEY[&owner=dave|doreen][&days=3]
//        owner left out -> everyone who has a key. days = how many days back, today included (1 to 28).
//        check=1 -> only test the key(s); saves nothing.
//   The answer lists dates and which numbers were filled, never the health numbers themselves.
//   POST ?key=...&owner=dave&backfill=1  -> history backfill: each call fetches the next older 14-day window (more recent
//        first), remembers where it stopped in public.garmin_backfill, and finishes (and unschedules the pg_cron job
//        "garmin-backfill" through public.garmin_backfill_finish) after 4 empty windows in a row or 6 years.
//
// Secrets: GARMIN_KEY_DAVE, GARMIN_KEY_DOREEN (each made at connect.garmin.com/app/settings/personalApiToken, lasts up to
// 1 year). Already set project-wide: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, BRIEF_TRIGGER_KEY.
// ============================================================
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.47.10";
import { getToken, MAX_DAYS, pullDays, shiftDate } from "./core.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const TRIGGER_KEY = env("BRIEF_TRIGGER_KEY");
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
const OWNERS: Record<string, string> = { dave: "GARMIN_KEY_DAVE", doreen: "GARMIN_KEY_DOREEN" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const todayCentral = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());

const WINDOW = 14, STOP_YEARS = 6, MAX_EMPTY = 4, TIME_BUDGET_MS = 100_000;

// One step of the history backfill: the next older window that has data. Idempotent; a lock stops two runs overlapping.
async function backfill(owner: string): Promise<Response> {
  if (!owner) return json({ error: "backfill needs owner=dave or owner=doreen" }, 400);
  const apiKey = env(OWNERS[owner]).trim();
  if (!apiKey) return json({ owner, status: "not connected" });
  const started = Date.now(), today = todayCentral(), floor = shiftDate(today, -365 * STOP_YEARS);
  // deno-lint-ignore no-explicit-any
  let st: any = (await db.from("garmin_backfill").select("*").eq("owner", owner).maybeSingle()).data;
  if (st?.done) return json({ owner, status: "done", oldest_day: st.oldest_day, days_saved: st.days_saved });
  if (st?.lock_until && Date.parse(st.lock_until) > Date.now()) return json({ owner, status: "busy" });
  if (!st) {
    const { data: m } = await db.from("garmin_daily").select("day").eq("owner", owner).order("day", { ascending: true }).limit(1);
    const first: string = m?.[0]?.day ?? today;
    st = { owner, next_to: shiftDate(first, -1), empty_windows: 0, done: false, oldest_day: m?.[0]?.day ?? null, days_saved: 0 };
  }
  await db.from("garmin_backfill").upsert({ ...st, lock_until: new Date(Date.now() + 150_000).toISOString(), updated_at: new Date().toISOString() }, { onConflict: "owner" });
  let { next_to, empty_windows, oldest_day, days_saved } = st as { next_to: string; empty_windows: number; oldest_day: string | null; days_saved: number };
  let note = "", finished = false, windows = 0, problemsSeen: string[] = [];
  try {
    while (true) {
      if (next_to < floor) { finished = true; note = `reached the ${STOP_YEARS}-year limit`; break; }
      if (Date.now() - started > TIME_BUDGET_MS) { note = "time budget used; the next run continues"; break; }
      const from = shiftDate(next_to, 1 - WINDOW);
      const r = await pullDays(owner, apiKey, from, next_to, fetch, new Date().toISOString(), { skipEmpty: true });
      windows++;
      problemsSeen = r.problems.slice(0, 5);
      for (const row of r.rows) {
        const { error } = await db.from("garmin_daily").upsert(row, { onConflict: "owner,day" });
        if (error) throw new Error("save failed: " + error.message);
        days_saved++;
        if (row.day && (!oldest_day || row.day < oldest_day)) oldest_day = row.day;
      }
      if (r.stopped) { note = "Garmin said too many requests; the next run continues from the same window"; break; }
      if (r.failed) { note = "Garmin refused this window (" + r.problems.join("; ").slice(0, 200) + "); not moving on"; break; }
      next_to = shiftDate(from, -1);
      if (r.empty) {
        empty_windows++;
        if (empty_windows >= MAX_EMPTY) { finished = true; note = `no numbers for ${MAX_EMPTY * WINDOW} days before ${shiftDate(next_to, MAX_EMPTY * WINDOW)}: start of history`; break; }
        continue;
      }
      empty_windows = 0;
      break;   // one window with data per run keeps each call short
    }
  } catch (e) {
    note = "error: " + (e as Error).message;
  }
  await db.from("garmin_backfill").upsert({ owner, next_to, empty_windows, done: finished, oldest_day, days_saved, lock_until: null, updated_at: new Date().toISOString() }, { onConflict: "owner" });
  if (finished) await db.rpc("garmin_backfill_finish");
  return json({ owner, status: finished ? "done" : "running", note, windows_tried: windows, next_to, oldest_day, days_saved, problems: problemsSeen });
}

Deno.serve(async (req) => {
  const q = new URL(req.url).searchParams;
  if (!TRIGGER_KEY || q.get("key") !== TRIGGER_KEY || req.method !== "POST") return json({ error: "Invalid or missing key" }, 401);
  const who = (q.get("owner") || "").toLowerCase();
  if (who && !OWNERS[who]) return json({ error: "owner must be dave or doreen" }, 400);
  if (q.get("backfill") === "1") return await backfill(who);
  const days = Math.min(MAX_DAYS, Math.max(1, Math.trunc(Number(q.get("days") || 3)) || 3));
  const to = todayCentral(), from = shiftDate(to, 1 - days);

  const people: Record<string, unknown> = {};
  for (const owner of who ? [who] : Object.keys(OWNERS)) {
    const apiKey = env(OWNERS[owner]).trim();
    if (!apiKey) { people[owner] = { status: "not connected" }; continue; }
    try {
      if (q.get("check") === "1") { await getToken(apiKey, fetch); people[owner] = { status: "key works" }; continue; }
      const { rows, problems } = await pullDays(owner, apiKey, from, to, fetch);
      for (const row of rows) {   // one by one: a partial day has fewer columns than a full one
        const { error } = await db.from("garmin_daily").upsert(row, { onConflict: "owner,day" });
        if (error) throw new Error("save failed: " + error.message);
      }
      people[owner] = {
        status: problems.length ? "partial" : "ok", problems,
        days: rows.map((r) => ({ day: r.day, filled: Object.entries(r).filter(([k, v]) => !["owner", "day", "raw", "synced_at", "activities"].includes(k) && v !== null).map(([k]) => k), activities: r.activities?.length ?? null })),
      };
    } catch (e) {
      console.error("garmin-sync", owner, (e as Error).message);
      people[owner] = { status: "error", error: (e as Error).message };
    }
  }
  const bad = Object.values(people).some((p) => (p as { status: string }).status === "error");
  return json({ ok: !bad, from, to, people }, bad ? 502 : 200);
});
