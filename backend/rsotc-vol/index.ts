// ============================================================
// STUDIO STRONG — Act page "recent movement" helper (v1.0, Dec 22 2026)
// ============================================================
// Answers one question for the "As an option" box on reelcall.app/act.html: how much has this stock really been moving lately? It returns
// the realized volatility of each plain stock or ETF asked for (last 20 and last 60 trading days, as % a year), worked out from Yahoo's daily
// closes (vol.ts), so the page can set it beside the implied volatility (IV) Dave types from his chain.
//
//   POST ?key=BRIEF_PAGE_KEY   body: { tickers: ["PANW", ...] }   (verify_jwt false, CORS *; the page also sends action: "vol", which is ignored)
//   → { ok, vol: { PANW: { rv20, rv60, closes, asof, last } }, note }      a ticker with no usable data is simply missing from `vol`
//
// Read-only. Stores nothing, places nothing, picks nothing, and says nothing about where a price is going: it is past movement only.
// Secrets (project-wide, already set): BRIEF_PAGE_KEY
// ============================================================

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { cleanTickers, volsFor } from "./vol.ts";

const PAGE_KEY = Deno.env.get("BRIEF_PAGE_KEY") ?? "";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const key = new URL(req.url).searchParams.get("key") || "";
  if (!PAGE_KEY || key !== PAGE_KEY) return json({ error: "Invalid or missing key" }, 401);
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const tickers = cleanTickers(body?.tickers);
    if (!tickers.length) return json({ error: "Send tickers: plain stock or ETF symbols like PANW." }, 400);
    const vol = await volsFor(tickers);
    return json({ ok: true, vol, note: "Realized volatility from Yahoo daily closes, scaled to a year (252 trading days). Past movement, not a forecast." });
  } catch (_e) {
    return json({ error: "Something went wrong on the server." }, 500);
  }
});
