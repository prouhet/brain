// ============================================================
// STUDIO STRONG OPEN BRAIN — Fitness history v1.0
// ============================================================
// Read only. Hands the brief page and the workout progress page (reelcall.app/workout.html) the saved
// workout logs, so they can work out when each exercise was last done, suggest numbers, and chart progress.
// It lives apart from the morning-brief function so the 5:30 cron that depends on that one is untouched.
//
//   POST ?key=BRIEF_PAGE_KEY   body: { action: "get", days?: 30..800 }   (default 500 days)
//   → { ok, today, logs: [{ date, workout: [{exercise,reps,weight,time}], summary: {time,calories,hr}, walk: {distance,time,hr} }] }
//   Oldest first. Empty exercise slots are left out. Nothing here writes.
//
// Secrets (project-wide, already set): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, BRIEF_PAGE_KEY; optional BRIEF_OWNER (default "dave").
// ============================================================

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.47.10";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const PAGE_KEY = env("BRIEF_PAGE_KEY");
const OWNER = env("BRIEF_OWNER", "dave");
const TZ = "America/Chicago";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const todayCentral = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);
const addDays = (date: string, n: number) => new Date(Date.parse(date + "T12:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
const str = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

function slot(s: unknown) {
  const o = (s ?? {}) as Record<string, unknown>;
  return { exercise: str(o.exercise, 80), reps: str(o.reps, 10), weight: str(o.weight, 10), time: str(o.time, 20) };
}
function obj(input: unknown, keys: string[], max: number) {
  const o = (input ?? {}) as Record<string, unknown>;
  return Object.fromEntries(keys.map((k) => [k, str(o[k], max)]));
}

async function handleGet(body: Record<string, unknown>) {
  const today = todayCentral();
  const days = Math.min(800, Math.max(30, Math.floor(Number(body.days)) || 500));
  const { data, error } = await db.from("fitness_logs")
    .select("log_date, workout, summary, walk")
    .eq("owner", OWNER)
    .gte("log_date", addDays(today, -days))
    .order("log_date", { ascending: true })
    .limit(1000);
  if (error) return json({ error: error.message }, 500);
  const logs = ((data || []) as { log_date: string; workout: unknown; summary: unknown; walk: unknown }[]).map((r) => ({
    date: r.log_date,
    workout: (Array.isArray(r.workout) ? r.workout : []).slice(0, 12).map(slot).filter((s) => s.exercise),
    summary: obj(r.summary, ["time", "calories", "hr"], 20),
    walk: obj(r.walk, ["distance", "time", "hr"], 20),
  }));
  return json({ ok: true, today, logs });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const key = new URL(req.url).searchParams.get("key") || "";
  if (!PAGE_KEY || key !== PAGE_KEY) return json({ error: "Invalid or missing key" }, 401);
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    if (body.action === "get") return await handleGet(body);
    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
