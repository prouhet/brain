// STUDIO STRONG OPEN BRAIN — Insights v1.9
// The AI read on two pages: "Today's read" on act.html and "Your briefing" on gems.html.
//   POST ?key=BRIEF_PAGE_KEY   body: { action, ... }     (verify_jwt false, CORS *)
//   act   { narrate?, refresh? } → the shortlist, three sorting rules, a step plan and what changed, all worked out in code from rsotc-act's
//         board, plus (when narrate is true) a short plain-language read written by the model. Act never picks a setup, so the model is
//         told not to, and what it writes is checked before it is shown (insight.ts). If the model is down or fails the check, the read is
//         built in code from the counts instead (ai: false). Fresh first: setups Randy has not updated in two weeks, or whose latest note Jev
//         reads as over (rsotc_setup_reads), are counted apart (counts.old) and left out of the shortlists and the written read. Things he only mentioned in passing (a view in a video, a comment or his weekly
//         idea list, not a trade he has filed or called; rsotc_act_extras says which kind each setup is) are left out altogether: not listed and
//         not in counts.total (counts.ideas says how many). A setup he calls a live trade, or offers an objective entry on, in a video or a comment but has not filed on
//         his site yet stays in (kind "video", counts.video says how many) and the read says so in one clause. Nothing is deleted.
//         A ready setup Randy is already in (a target hit, or the price 3% or more past his entry) is counted apart (counts.running), kept out of the shortlists,
//         and its reward vs. risk is measured from the price once it is past his entry.
//   gems  { cands[], refresh? } → a briefing on the Hacker News posts the page is showing: what he is looking at, a woven synopsis, the
//         points worth knowing, and links to the posts worth opening in full. Links and titles come from the posts, never from the model.
// Nothing here changes a task, a setup, a plan or a saved post. State: brief_state rows `insight:act` and `insight:gems` (service role only).
// Secrets (project-wide, already set): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ANTHROPIC_API_KEY, BRIEF_PAGE_KEY. Optional: BRIEF_TRIGGER_KEY (also
// accepted as the key, like the scheduled jobs use), BRIEF_OWNER, ASK_MODEL, BRIEF_MODEL.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.47.10";
import {
  actFacts, actKey, actPrompt, cleanBriefing, cleanCands, cleanRead, diffSnap, extractJson, fallbackRead, gemsPrompt, idsKey, keptContext, markFreshness,
  readProblem, snapshot, todayCentral, type Change, type Extra, type Json, type Read, type Snap,
} from "./insight.ts";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const SUPABASE_URL = env("SUPABASE_URL");
const SERVICE_KEY = env("SUPABASE_SERVICE_ROLE_KEY");
const PAGE_KEY = env("BRIEF_PAGE_KEY");
const TRIGGER_KEY = env("BRIEF_TRIGGER_KEY");     // the server-side key the scheduled jobs use; accepted here too so the function can be exercised without the page key
const OWNER = env("BRIEF_OWNER", "dave");
const ANTHROPIC_API_KEY = env("ANTHROPIC_API_KEY");
const MODEL = env("ASK_MODEL", "claude-sonnet-5-5");
const FALLBACK_MODEL = env("BRIEF_MODEL", "claude-haiku-4-5-20251001");
const FALLBACK_KEEP_MS = 5 * 60_000;   // a plain fallback read is kept for five minutes, then the AI is tried again (one bad moment must not stick for the day)
const RETRY_NOTE = "\n\nYour last reply could not be read as JSON. Reply again with ONLY the JSON object. Inside every string use single quotes ('like this'), never double quotes, and keep each string short.";
const COOLDOWN_MS = 15_000;            // a second "write it again" inside this window gets the answer already written
const db = createClient(SUPABASE_URL, SERVICE_KEY);
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
class HttpError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }

async function getState(key: string): Promise<Json | null> {
  const { data, error } = await db.from("brief_state").select("value").eq("key", key).maybeSingle();
  if (error) { console.error("state read", error.message); return null; }
  return data && data.value && typeof data.value === "object" ? data.value as Json : null;
}
async function putState(key: string, value: unknown) {
  const { error } = await db.from("brief_state").upsert({ key, value, updated_at: new Date().toISOString() });
  if (error) console.error("state write", error.message);       // the answer is still returned; it just won't be remembered
}

// ── The model call (falls back to the cheaper model if the first can't be used) ──
async function askModel(system: string, user: string, maxTokens: number): Promise<{ text: string; model: string; stop: string }> {
  for (const model of [...new Set([MODEL, FALLBACK_MODEL])]) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 55_000);
    try {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST", signal: ctl.signal,
        headers: { "Content-Type": "application/json", "x-api-key": ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
      });
      if (!res.ok) { console.error(`insights: ${model} ${res.status}`); continue; }
      const data = await res.json();
      const text = (data.content || []).map((c: { text?: string }) => c.text || "").join("").trim();
      if (text) return { text, model, stop: String(data.stop_reason || "") };
    } catch (e) { console.error(`insights: ${model} failed — ${(e as Error).name}`); } finally { clearTimeout(timer); }
  }
  throw new HttpError(502, "The AI step isn't available right now. Try again in a minute.");
}

// ── ACT ──
async function fetchBoard(): Promise<Json> {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 30_000);
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/rsotc-act?key=${encodeURIComponent(PAGE_KEY)}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "board" }), signal: ctl.signal,
    });
    const data = await res.json().catch(() => null) as Json | null;
    if (!res.ok || !data || data.error || !Array.isArray(data.setups)) throw new Error(String(res.status));
    return data;
  } catch { throw new HttpError(502, "Couldn't read Randy's setups right now. Try again in a moment."); }
  finally { clearTimeout(timer); }
}

// The day Randy last touched each setup, and Jev's read of his latest note. Same SQL the Act page uses. If it fails the board is used as it is
// (ages then come from each row's own date, and there are no Jev labels), so the read never depends on it.
async function fetchExtras(board: Json): Promise<Record<string, Extra> | null> {
  try {
    const ids = (Array.isArray(board.setups) ? board.setups as Json[] : []).map((s) => String(s.id)).filter((x) => /^[0-9a-f-]{36}$/i.test(x));
    if (!ids.length) return null;
    const { data, error } = await db.rpc("rsotc_act_extras", { prices: {}, only_ids: ids });
    if (error || !data || typeof data !== "object" || Array.isArray(data)) { if (error) console.error("insights: extras", error.message); return null; }
    return data as Record<string, Extra>;
  } catch (e) { console.error("insights: extras", (e as Error).message); return null; }
}

interface ActState { day: string; at: string; snap: Snap; prior: { day: string; snap: Snap } | null; key: string; read: Read | null; read_at: string; made_ms: number; read_why?: string; read_raw?: string }
const isState = (v: Json | null): v is Json & ActState => !!v && typeof v.day === "string" && !!v.snap && typeof v.snap === "object";

async function handleAct(b: Json) {
  const today = todayCentral(), narrate = b.narrate === true, refresh = b.refresh === true;
  const raw0 = await fetchBoard();
  const board = markFreshness(raw0, await fetchExtras(raw0));
  const facts = actFacts(board);
  const snap = snapshot(board), key = actKey(board, today);
  const raw = await getState("insight:act");
  const st = isState(raw) ? raw as ActState : null;
  // The comparison is with the last read from an EARLIER day, so "what changed" stays put all day instead of vanishing on the second look.
  const prior = st ? (st.day === today ? st.prior : { day: st.day, snap: st.snap }) : null;
  const changes: Change[] | null = prior ? diffSnap(prior.snap, snap) : null;

  const keep = !!st && st.key === key && !!st.read && (st.read.ai === true || Date.now() - (st.made_ms || 0) < FALLBACK_KEEP_MS);
  let read: Read | null = keep ? st!.read : null;
  let readAt = read && st ? st.read_at : "";
  const recent = !!st && Date.now() - (st.made_ms || 0) < COOLDOWN_MS;
  let generated = false, why = st && st.read_why || "", rawText = st && st.read_raw || "";
  if (narrate && (!read || (refresh && !recent))) {
    generated = true; why = ""; rawText = "";
    let made: Read | null = null;
    if (facts.counts.total > 0) {
      try {
        const p = actPrompt(facts, changes);
        let note = "";
        for (let attempt = 1; attempt <= 2 && !made; attempt++) {
          const out = await askModel(p.system, p.user + note, 900);
          const o = extractJson(out.text, "headline"), prob = readProblem(o);
          made = prob ? null : cleanRead(o);
          if (!made) {
            why = prob || "unusable"; rawText = `[${out.stop || "?"}, ${out.text.length} chars] ` + out.text.slice(0, 1800); console.error(`insights: act read turned away (try ${attempt}):`, why);
            note = `\n\nYour last reply was turned away (${why.slice(0, 60)}). Write it again: only describe the facts, no advice, nothing about what to do or not do, no prices, percentages or decimals. JSON only, and inside every string use single quotes ('like this'), never double quotes.`;
          }
        }
        if (made) { why = ""; rawText = ""; }
      } catch (e) { why = "model: " + (e as Error).message; console.error("insights: act read", why); }
    }
    read = made || fallbackRead(facts);
    readAt = new Date().toISOString();
  }
  const next: ActState = {
    day: today, at: new Date().toISOString(), snap, prior: st ? prior : null, key, read: read, read_at: readAt,
    made_ms: generated ? Date.now() : st ? st.made_ms || 0 : 0,
    read_why: why, read_raw: rawText,       // why the plain fallback was shown, and what the model wrote (private; read with SQL when something looks off)
  };
  await putState("insight:act", next);
  const { rows: _rows, ...pub } = facts;
  return json({ ok: true, at: next.at, ...pub, changes, since: prior ? prior.day : null, read, read_at: readAt || null });
}

// ── GEMS ──
async function handleGems(b: Json) {
  const cands = cleanCands(b.cands);
  if (!cands.length) return json({ ok: true, empty: true, briefing: null });
  const key = idsKey(cands), refresh = b.refresh === true;
  const raw = await getState("insight:gems");
  const hit = raw && raw.ids_key === key && raw.briefing && typeof raw.briefing === "object";
  if (hit && (!refresh || Date.now() - Number(raw!.made_ms || 0) < COOLDOWN_MS)) {
    return json({ ok: true, cached: true, n: cands.length, at: raw!.at, briefing: relink(raw!.briefing as Json, cands) });
  }
  const { data: rows, error } = await db.from("hn_gems").select("title, why_tags, why_note, liked_at").eq("owner", OWNER).eq("state", "liked")
    .order("liked_at", { ascending: false, nullsFirst: false }).limit(400);
  if (error) console.error("gems kept", error.message);
  const kept = keptContext((rows || []) as Json[]);
  const p = gemsPrompt(cands, kept);
  let out = await askModel(p.system, p.user, 2400);
  let briefing = cleanBriefing(extractJson(out.text, "synopsis"), cands);
  if (!briefing) {
    // One more go, telling the model what went wrong. What it wrote is kept (private) so a failure can be read with SQL.
    console.error("insights: gems briefing unusable", out.model, out.stop, out.text.length);
    await putState("insight:gems_error", { at: new Date().toISOString(), try: 1, model: out.model, stop: out.stop, len: out.text.length, raw: out.text.slice(0, 2500) });
    out = await askModel(p.system, p.user + RETRY_NOTE, 2400);
    briefing = cleanBriefing(extractJson(out.text, "synopsis"), cands);
    if (!briefing) {
      console.error("insights: gems briefing unusable again", out.model, out.stop, out.text.length);
      await putState("insight:gems_error", { at: new Date().toISOString(), try: 2, model: out.model, stop: out.stop, len: out.text.length, raw: out.text.slice(0, 2500) });
      throw new HttpError(502, "The AI step didn't give a usable briefing. Try again.");
    }
  }
  const at = new Date().toISOString();
  await putState("insight:gems", { ids_key: key, at, made_ms: Date.now(), model: out.model, briefing });
  return json({ ok: true, cached: false, n: cands.length, at, briefing });
}
// A cached briefing is re-attached to the posts now on the page, so titles and links always come from the posts and never from storage.
function relink(b: Json, cands: ReturnType<typeof cleanCands>) {
  const by = new Map(cands.map((c) => [c.hn_id, c]));
  const ex = (Array.isArray(b.explore) ? b.explore : []) as Json[];
  return { ...b, explore: ex.map((e) => { const c = by.get(Number(e.hn_id)); return c ? { hn_id: c.hn_id, title: c.title, kind: c.kind, hn_link: c.hn_link, url: c.url, why: String(e.why ?? "") } : null; }).filter(Boolean) };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const key = new URL(req.url).searchParams.get("key") || "";
  if (!key || !((PAGE_KEY && key === PAGE_KEY) || (TRIGGER_KEY && key === TRIGGER_KEY))) return json({ error: "Invalid or missing key" }, 401);
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const b = await req.json().catch(() => ({})) as Json;
    switch (b.action) {
      case "act": return await handleAct(b);
      case "gems": return await handleGems(b);
      default: return json({ error: "Unknown action." }, 400);
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error("insights", (e as Error).message);
    return json({ error: "Something went wrong. Try again." }, 500);
  }
});
