// ============================================================
// STUDIO STRONG — Act page "Randy's latest" strip (v1.0, Dec 8 2026)
// ============================================================
// Answers one question for reelcall.app/act.html: is this page up to date with Randy? It returns his newest post, the posts of the last
// few days with the tickers he tagged on each, when the 30-minute feed check last ran, and whether anything of his is still waiting
// to be read by the update task. It is read-only and reads the same tables the page already draws from (SQL: rsotc_act_pulse).
//
//   POST ?key=BRIEF_PAGE_KEY   body: { days? }   (verify_jwt false, CORS *)
//   → { ok, pulse: { now, newest_post, posts[], last_feed_check, last_comment_check, check_overdue, waiting, setups_updated_at } }
//
// Never writes. Never places an order. Secrets (project-wide, already set): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, BRIEF_PAGE_KEY
// ============================================================

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.47.10";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const PAGE_KEY = env("BRIEF_PAGE_KEY");
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const key = new URL(req.url).searchParams.get("key") || "";
  if (!PAGE_KEY || key !== PAGE_KEY) return json({ error: "Invalid or missing key" }, 401);
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const n = Number(body?.days);
    const days = Number.isFinite(n) ? Math.max(1, Math.min(30, Math.round(n))) : 5;
    const { data, error } = await db.rpc("rsotc_act_pulse", { days });
    if (error) return json({ error: "Couldn't read the feed status." }, 500);
    return json({ ok: true, pulse: data });
  } catch (_e) {
    return json({ error: "Something went wrong on the server." }, 500);
  }
});
