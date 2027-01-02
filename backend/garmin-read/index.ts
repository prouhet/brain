// ============================================================
// STUDIO STRONG BRAIN: Garmin Read v1 (Jan 1, 2027)
// ============================================================
// Hands one person THEIR OWN Garmin numbers from public.garmin_daily. Who you are comes from the key, never from the
// request, so one person can never ask for the other's numbers.
//   Jarvis key (JARVIS_BRAIN_KEY)     -> Doreen, always
//   a personal brain key (ACCESS_KEYS) -> that person
//   BRIEF_PAGE_KEY                     -> Dave (his morning brief page)
//
//   POST, header x-brain-key: <key>, body { "days": 2 }   (1 to 28, today included)
// If the saved numbers are more than 15 minutes old it asks garmin-sync for fresh ones first; if that fails or is slow,
// it answers with what is saved and says when that was.
// ============================================================
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.47.10";

const env = (k: string) => Deno.env.get(k) ?? "";
const URL_BASE = env("SUPABASE_URL");
const db = createClient(URL_BASE, env("SUPABASE_SERVICE_ROLE_KEY"));
const ACCESS: Record<string, string> = JSON.parse(env("ACCESS_KEYS") || "{}");
const TZ = "America/Chicago";
const STALE_MS = 15 * 60_000;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const todayCentral = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
const shift = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
const hm = (m: number | null) => (m === null ? null : `${Math.floor(m / 60)}h ${m % 60}m`);

function ownerOf(key: string): string | null {
  if (!key) return null;
  if (env("JARVIS_BRAIN_KEY") && key === env("JARVIS_BRAIN_KEY")) return "doreen";
  if (Object.hasOwn(ACCESS, key)) { const o = String(ACCESS[key]).toLowerCase(); return o === "dave" || o === "doreen" ? o : null; }
  if (env("BRIEF_PAGE_KEY") && key === env("BRIEF_PAGE_KEY")) return "dave";
  return null;
}

async function read(owner: string, from: string) {
  const { data, error } = await db.from("garmin_daily")
    .select("day, steps, distance_mi, active_calories, intensity_min, resting_hr, avg_stress, body_battery_high, body_battery_low, sleep_min, sleep_score, hrv_ms, activities, synced_at")
    .eq("owner", owner).gte("day", from).order("day", { ascending: false });
  if (error) throw new Error(error.message);
  return data ?? [];
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const owner = ownerOf(req.headers.get("x-brain-key") || "");
  if (!owner) return json({ error: "Invalid or missing key" }, 401);
  const body = await req.json().catch(() => ({})) as { days?: unknown };
  const days = Math.min(28, Math.max(1, Math.trunc(Number(body.days ?? 2)) || 2));
  const today = todayCentral(), from = shift(today, 1 - days);
  try {
    let rows = await read(owner, from);
    const now = rows.find((r) => r.day === today);
    let refreshed = true;
    if (!now || Date.now() - Date.parse(now.synced_at) > STALE_MS) {
      try {
        const r = await fetch(`${URL_BASE}/functions/v1/garmin-sync?owner=${owner}&days=2&key=${encodeURIComponent(env("BRIEF_TRIGGER_KEY"))}`,
          { method: "POST", signal: AbortSignal.timeout(20_000) });
        refreshed = r.ok; await r.body?.cancel();
      } catch (e) { refreshed = false; console.error("garmin-read refresh", owner, (e as Error).name); }
      rows = await read(owner, from);
    }
    const last = rows.reduce((m, r) => (r.synced_at > m ? r.synced_at : m), "");
    return json({
      ok: true, person: owner, today, refreshed,
      last_synced: last ? new Date(last).toLocaleString("en-US", { timeZone: TZ, dateStyle: "medium", timeStyle: "short" }) : null,
      days: rows.map((r) => ({
        date: r.day, still_in_progress: r.day === today,
        steps: r.steps, distance_miles: r.distance_mi === null ? null : Number(r.distance_mi), active_calories: r.active_calories,
        intensity_minutes: r.intensity_min, resting_heart_rate: r.resting_hr, average_stress: r.avg_stress,
        body_battery_high: r.body_battery_high, body_battery_low: r.body_battery_low,
        sleep_night_before: hm(r.sleep_min), sleep_score: r.sleep_score, overnight_hrv_ms: r.hrv_ms,
        activities: r.activities,
      })),
    });
  } catch (e) {
    console.error("garmin-read", owner, (e as Error).message);
    return json({ ok: false, error: "Garmin numbers are unavailable right now." }, 500);
  }
});
