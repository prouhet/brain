// ============================================================
// STUDIO STRONG BRAIN: Brief "Garmin" v1 (Jan 1, 2027)
// ============================================================
// Feeds the Garmin card on Dave's morning-brief page (reelcall.app/brief.html): today against his goals (a 2-mile walk, counted from the walks the watch registered as activities, not steps, and
// 15 minutes of exercise), and "am I getting better?" as yesterday / past week / past month / past 12 months side by side
// for the measures he asked for (sleep score, resting heart rate, stress, respiration, steps) plus three more behind a fold,
// and his 2027 goal: 730 miles in the year (2 miles a day), with pace and projection, with a better / steady / slipped verdict.
//
//   POST ?key=BRIEF_PAGE_KEY   body: { action: "get" }
//   -> { ok, today, through, last_synced, history: { days, since, loading }, headline, metrics, goals, year_goal }
//
// This page key is Dave's, so it only ever reads owner "dave". Doreen's rows are never read here.
// If today's saved numbers are more than 15 minutes old it asks garmin-sync for fresh ones first (best effort).
// Read only. Secrets (all already set): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, BRIEF_PAGE_KEY, BRIEF_TRIGGER_KEY
// ============================================================
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.47.10";
import { analyze, shift, type DayRow } from "./trends.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const URL_BASE = env("SUPABASE_URL");
const PAGE_KEY = env("BRIEF_PAGE_KEY");
const OWNER = "dave";
const TZ = "America/Chicago";
const STALE_MS = 15 * 60_000;
const db = createClient(URL_BASE, env("SUPABASE_SERVICE_ROLE_KEY"));
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const todayCentral = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
const COLS = "day, steps, distance_mi, intensity_min, resting_hr, avg_stress, sleep_min, sleep_score, sleep_respiration, hrv_ms, activities, synced_at";

async function load(from: string) {
  const { data, error } = await db.from("garmin_daily").select(COLS).eq("owner", OWNER).gte("day", from).order("day", { ascending: true }).limit(1000);
  if (error) throw new Error(error.message);
  return (data ?? []) as (DayRow & { synced_at: string })[];
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const q = new URL(req.url).searchParams;
  if (req.method !== "POST" || !PAGE_KEY || q.get("key") !== PAGE_KEY) return json({ error: "Invalid or missing key" }, 401);
  const today = todayCentral(), from = shift(today, -400);
  try {
    let rows = await load(from);
    const t = rows.find((r) => r.day === today);
    let refreshed = true;
    if (!t || Date.now() - Date.parse(t.synced_at) > STALE_MS) {
      try {
        const r = await fetch(`${URL_BASE}/functions/v1/garmin-sync?owner=${OWNER}&days=2&key=${encodeURIComponent(env("BRIEF_TRIGGER_KEY"))}`, { method: "POST", signal: AbortSignal.timeout(20_000) });
        refreshed = r.ok; await r.body?.cancel();
      } catch (e) { refreshed = false; console.error("garmin-brief refresh", (e as Error).name); }
      rows = await load(from);
    }
    const [{ count }, { data: first }, { data: bf }] = await Promise.all([
      db.from("garmin_daily").select("day", { count: "exact", head: true }).eq("owner", OWNER),
      db.from("garmin_daily").select("day").eq("owner", OWNER).order("day", { ascending: true }).limit(1),
      db.from("garmin_backfill").select("done, oldest_day").eq("owner", OWNER).maybeSingle(),
    ]);
    const last = rows.reduce((m, r) => (r.synced_at > m ? r.synced_at : m), "");
    const a = analyze(rows, today);
    return json({
      ok: true, today, refreshed,
      last_synced: last ? new Date(last).toLocaleString("en-US", { timeZone: TZ, dateStyle: "medium", timeStyle: "short" }) : null,
      history: { days: count ?? rows.length, since: first?.[0]?.day ?? null, loading: !!bf && !bf.done },
      ...a,
    });
  } catch (e) {
    console.error("garmin-brief", (e as Error).message);
    return json({ ok: false, error: "Garmin numbers are unavailable right now." }, 500);
  }
});
