// ============================================================
// STUDIO STRONG — paper trading game for reelcall.app/paper.html (v1.0, Dec 26 2026)
// ============================================================
// A practice account with fictional money ($30,000 to start) that copies a Schwab CASH account (shares and ETFs only, no margin, no short
// selling), plus a second fictional portfolio of the five TSP funds. NOTHING HERE TOUCHES A BROKER: no real order is ever placed, no real
// money moves, and no credentials are read or stored. Prices come from Yahoo; fills are simulated from its 5-minute bars (rules in engine.ts).
//
//   POST ?key=BRIEF_PAGE_KEY   body: { action, ... }   (verify_jwt false, CORS *)
//   state                 the whole practice account: cash, positions, orders, trades, statistics, graduation checks, and any fills that
//                         happened while the page was closed (orders are checked against the bars since they were placed)
//   quote {symbol}        price, name and kind of one symbol, and whether the practice account can trade it
//   quotes {symbols}      up to 8 prices at once with today's change and the last three days' range (the "My standards" cards)
//   preview {ticket}      check an order and say what it would cost and risk, without placing it
//   place {ticket}        place a practice order (market, limit, stop, stop-limit; day or GTC; bracket entry+stop+target; stop+target pair)
//   cancel {id}           cancel a working order (the whole pair or bracket it belongs to)
//   change {id, patch}    change a working order's limit, stop, quantity or timing
//   lesson {tradeId, ...} save the lessons-learned note on a closed trade
//   rules {rules}         save the player's own rules (risk per trade, positions at once, graduation checks)
//   reset {confirm}       throw the practice account away and start again with fresh money
//   tsp / tsp_setup / tsp_move / tsp_cancel    the paper TSP sleeve (tsp.ts)
//
// Tables: paper_accounts, paper_orders, paper_trades, paper_fills, paper_snapshots, paper_tsp, paper_tsp_moves (backend/sql/paper.sql).
// Two calls at once can't both apply the same fill: every change goes through a compare-and-swap on paper_accounts.updated_at.
// Secrets (project-wide, already set): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, BRIEF_PAGE_KEY
// ============================================================

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.47.10";
import * as E from "./engine.ts";
import { fetchDaily, fetchMarkets, nyDayOf, type Quote } from "./bars.ts";
import * as T from "./tsp.ts";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const PAGE_KEY = env("BRIEF_PAGE_KEY");
const OWNER = "dave";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
class HttpError extends Error { status: number; constructor(m: string, status = 400) { super(m); this.status = status; } }
const bad = (m: string, status = 400): never => { throw new HttpError(m, status); };

const LESSON_TAGS = ["followed_plan", "chased_entry", "no_stop", "moved_stop", "too_big", "cut_early", "held_too_long", "fomo", "good_patience", "news_surprise"];
const DAY = 86_400_000;
type Row = Record<string, unknown>;
const ms = (v: unknown): number | null => (v ? new Date(String(v)).getTime() : null);
const iso = (n: number | null): string | null => (n == null ? null : new Date(n).toISOString());
const nn = (v: unknown): number | null => (v == null ? null : Number(v));
const str = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const uuidOrNull = (v: unknown) => (typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : null);

// ── Row <-> engine objects ─────────────────────────────────────────────────────
const orderFrom = (r: Row): E.Order => ({
  id: String(r.id), symbol: String(r.symbol), side: r.side as E.Side, qty: Number(r.qty), type: r.type as E.OType, limit: nn(r.limit_price), stop: nn(r.stop_price), tif: r.tif as "day" | "gtc",
  status: r.status as E.Status, groupId: (r.group_id as string) ?? null, groupKind: (r.group_kind as "oco" | "bracket") ?? null, parentId: (r.parent_id as string) ?? null, role: r.role as E.Role,
  setupId: (r.setup_id as string) ?? null, plan: (r.plan as E.Plan) ?? null, triggered: !!r.triggered, createdAt: ms(r.created_at) as number, activatedAt: ms(r.activated_at), filledAt: ms(r.filled_at),
  fillPrice: nn(r.fill_price), closedReason: (r.closed_reason as string) ?? null, changes: Array.isArray(r.changes) ? (r.changes as E.Change[]) : [],
});
const orderRow = (o: E.Order): Row => ({
  id: o.id, owner: OWNER, symbol: o.symbol, side: o.side, qty: o.qty, type: o.type, limit_price: o.limit, stop_price: o.stop, tif: o.tif, status: o.status, group_id: o.groupId, group_kind: o.groupKind,
  parent_id: o.parentId, role: o.role, setup_id: o.setupId, plan: o.plan, triggered: o.triggered, created_at: iso(o.createdAt), activated_at: iso(o.activatedAt), filled_at: iso(o.filledAt),
  fill_price: o.fillPrice, closed_reason: o.closedReason, changes: o.changes,
});
const tradeFrom = (r: Row): E.Trade => ({
  id: String(r.id), symbol: String(r.symbol), status: r.status as "open" | "closed", openedAt: ms(r.opened_at) as number, closedAt: ms(r.closed_at), qtyOpen: Number(r.qty_open), qtyMax: Number(r.qty_max),
  avgEntry: Number(r.avg_entry), soldQty: Number(r.sold_qty), soldValue: Number(r.sold_value), realized: Number(r.realized), plan: (r.plan as E.Plan) ?? null, equityAtOpen: nn(r.equity_at_open),
  exitKind: (r.exit_kind as string) ?? null, r: nn(r.r_multiple), flags: (r.flags as E.Flags) ?? { stop_set: null, stop_kept: null, sized_ok: null, entry_ok: null, exit_planned: null }, lesson: (r.lesson as E.Lesson) ?? null,
});
const tradeRow = (t: E.Trade): Row => ({
  id: t.id, owner: OWNER, symbol: t.symbol, status: t.status, opened_at: iso(t.openedAt), closed_at: iso(t.closedAt), qty_open: t.qtyOpen, qty_max: t.qtyMax, avg_entry: t.avgEntry, sold_qty: t.soldQty,
  sold_value: t.soldValue, realized: t.realized, plan: t.plan, equity_at_open: t.equityAtOpen, exit_kind: t.exitKind, r_multiple: t.r, flags: t.flags, lesson: t.lesson,
});
const fillRow = (f: E.Fill): Row => ({ id: f.id, owner: OWNER, order_id: f.orderId, trade_id: f.tradeId, symbol: f.symbol, side: f.side, qty: f.qty, price: f.price, at: iso(f.at), role: f.role });

// ── Loading, simulating and saving ─────────────────────────────────────────────
interface Ctx { acct: Row; s: E.State; markets: Record<string, Quote>; prices: Record<string, number>; now: number; events: E.Event[]; before: Map<string, string>; beforeCash: number; beforeRules: string }

async function load(extraSymbols: string[] = []): Promise<Ctx> {
  const now = Date.now();
  let { data: acct } = await db.from("paper_accounts").select("*").eq("owner", OWNER).maybeSingle();
  if (!acct) {
    const ins = await db.from("paper_accounts").insert({ owner: OWNER, rules: E.DEFAULT_RULES }).select("*").single();
    if (ins.error) { const again = await db.from("paper_accounts").select("*").eq("owner", OWNER).maybeSingle(); if (!again.data) throw new Error(ins.error.message); acct = again.data; } else acct = ins.data;
  }
  const [o, t] = await Promise.all([
    db.from("paper_orders").select("*").eq("owner", OWNER).order("created_at", { ascending: true }).limit(3000),
    db.from("paper_trades").select("*").eq("owner", OWNER).order("opened_at", { ascending: true }).limit(2000),
  ]);
  if (o.error) throw new Error(o.error.message); if (t.error) throw new Error(t.error.message);
  const s: E.State = { cash: Number(acct!.cash), startCash: Number(acct!.start_cash), orders: (o.data ?? []).map(orderFrom), trades: (t.data ?? []).map(tradeFrom), fills: [], rules: E.cleanRules(acct!.rules) };
  // Which symbols to fetch, and from when: the oldest working order on each, else the last three days.
  const wants: Record<string, number> = { SPY: now - 3 * DAY };
  for (const x of s.orders) if (x.status === "working" || x.status === "pending") wants[x.symbol] = Math.min(wants[x.symbol] ?? now, (x.activatedAt ?? x.createdAt) - 10 * 60_000);
  for (const x of s.trades) if (x.status === "open" && wants[x.symbol] == null) wants[x.symbol] = now - 3 * DAY;
  for (const sym of extraSymbols) if (wants[sym] == null) wants[sym] = now - 3 * DAY;
  const markets = await fetchMarkets(wants, now);
  const prices: Record<string, number> = {};
  for (const [k, q] of Object.entries(markets)) if (q.price != null) prices[k] = q.price;
  const before = new Map<string, string>();
  for (const x of s.orders) before.set("o" + x.id, JSON.stringify(orderRow(x)));
  for (const x of s.trades) before.set("t" + x.id, JSON.stringify(tradeRow(x)));
  const events = E.advance(s, markets, now);
  if (acct!.spy_start == null && prices.SPY) { await db.from("paper_accounts").update({ spy_start: prices.SPY }).eq("owner", OWNER); acct = { ...acct!, spy_start: prices.SPY }; }
  return { acct: acct!, s, markets, prices, now, events, before, beforeCash: Number(acct!.cash), beforeRules: JSON.stringify(E.cleanRules(acct!.rules)) };
}

// Writes what changed. The account row goes first with a compare-and-swap, so a second call that loaded the same state can't apply it twice.
async function save(c: Ctx): Promise<void> {
  const changedOrders = c.s.orders.filter((x) => c.before.get("o" + x.id) !== JSON.stringify(orderRow(x)));
  const changedTrades = c.s.trades.filter((x) => c.before.get("t" + x.id) !== JSON.stringify(tradeRow(x)));
  const rulesNow = JSON.stringify(c.s.rules);
  if (!changedOrders.length && !changedTrades.length && !c.s.fills.length && c.s.cash === c.beforeCash && rulesNow === c.beforeRules) return;
  const up = await db.from("paper_accounts").update({ cash: c.s.cash, rules: c.s.rules, updated_at: new Date().toISOString() }).eq("owner", OWNER).eq("updated_at", c.acct.updated_at as string).select("owner");
  if (up.error) throw new Error(up.error.message);
  if (!up.data || !up.data.length) bad("Something else changed your account at the same moment. Nothing was saved. Try again.", 409);
  if (changedOrders.length) { const r = await db.from("paper_orders").upsert(changedOrders.map(orderRow)); if (r.error) throw new Error(r.error.message); }
  if (changedTrades.length) { const r = await db.from("paper_trades").upsert(changedTrades.map(tradeRow)); if (r.error) throw new Error(r.error.message); }
  if (c.s.fills.length) { const r = await db.from("paper_fills").insert(c.s.fills.map(fillRow)); if (r.error) throw new Error(r.error.message); }
}

const avgExit = (t: E.Trade) => (t.soldQty ? Math.round((t.soldValue / t.soldQty) * 100) / 100 : null);
function tradeOut(s: E.State, t: E.Trade) {
  return { id: t.id, symbol: t.symbol, status: t.status, openedAt: t.openedAt, closedAt: t.closedAt, qty: t.qtyMax, qtyOpen: t.qtyOpen, avgEntry: t.avgEntry, avgExit: avgExit(t), realized: t.realized, exitKind: t.exitKind, r: t.r,
    plan: t.plan, flags: t.flags, disciplined: t.status === "closed" ? E.disciplined(t.flags) : null, lesson: t.lesson, facts: E.tradeFacts(s, t), stop: E.stopOfTrade(s, t) };
}

async function stateOut(c: Ctx) {
  const { s, prices, now } = c;
  const sum = E.summary(s, prices);
  const snapsQ = await db.from("paper_snapshots").select("day,equity,cash,spy").eq("owner", OWNER).order("day", { ascending: true }).limit(800);
  let snaps: { day: string; equity: number; cash: number; spy: number | null }[] = (snapsQ.data ?? []).map((x: Row) => ({ day: String(x.day), equity: Number(x.equity), cash: Number(x.cash), spy: nn(x.spy) }));
  // Today's point: the account's value now and SPY now (only when every open position has a price, so a missing quote can't draw a false dip).
  const priced = s.trades.filter((t) => t.status === "open").every((t) => prices[t.symbol] != null);
  if (priced && prices.SPY) {
    const day = nyDayOf(now);
    const row = { owner: OWNER, day, equity: sum.equity, cash: s.cash, spy: prices.SPY };
    const w = await db.from("paper_snapshots").upsert(row); if (w.error) console.error("snapshot", w.error.message);
    snaps = snaps.filter((x) => x.day !== day); snaps.push({ day, equity: sum.equity, cash: s.cash, spy: prices.SPY });
  }
  const st = E.stats(s, snaps);
  const spyStart = nn(c.acct.spy_start);
  const spyNow = prices.SPY ?? null;
  const fillsQ = await db.from("paper_fills").select("symbol,side,qty,price,at,role").eq("owner", OWNER).order("at", { ascending: false }).limit(30);
  const live = s.orders.filter((o) => o.status === "working" || o.status === "pending");
  const done = s.orders.filter((o) => !(o.status === "working" || o.status === "pending")).sort((a, b) => b.createdAt - a.createdAt).slice(0, 25);
  const trades = s.trades.map((t) => tradeOut(s, t));
  return {
    ok: true, now, events: c.events,
    account: { startCash: s.startCash, cash: s.cash, startedAt: ms(c.acct.started_at), rules: s.rules },
    summary: sum,
    spy: { price: spyNow, start: spyStart, sinceStartPct: spyStart && spyNow ? Math.round(((spyNow - spyStart) / spyStart) * 1000) / 10 : null },
    market: { open: c.markets.SPY?.open ?? null, sessionEnd: c.markets.SPY?.sessionEnd ?? null, asOf: c.markets.SPY?.asOf ?? null },
    orders: { live, recent: done },
    trades: { open: trades.filter((t) => t.status === "open"), closed: trades.filter((t) => t.status === "closed").sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0)) },
    stats: st, snapshots: snaps.slice(-250), fills: (fillsQ.data ?? []).map((f: Row) => ({ ...f, at: ms(f.at) })), lessonTags: LESSON_TAGS,
  };
}

// ── Actions ─────────────────────────────────────────────────────────────────────
function cleanTicket(x: unknown): E.Ticket {
  const b = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const px = (v: unknown) => (v == null || v === "" ? null : Number(v));
  const pair = (v: unknown) => (v && typeof v === "object" ? { stop: px((v as Record<string, unknown>).stop), target: px((v as Record<string, unknown>).target) } : null);
  const p = b.plan && typeof b.plan === "object" ? (b.plan as Record<string, unknown>) : null;
  const plan: E.Plan | null = p ? {
    source: p.source === "randy" ? "randy" : "self", setupId: uuidOrNull(p.setupId), entry: px(p.entry), stop: px(p.stop),
    targets: Array.isArray(p.targets) ? p.targets.map(Number).filter((n) => Number.isFinite(n) && n > 0).slice(0, 5) : [], label: p.label ? str(p.label, 40) : null,
  } : null;
  return {
    symbol: str(b.symbol, 8).toUpperCase(), side: b.side === "sell" ? "sell" : "buy", qty: Number(b.qty), type: (["market", "limit", "stop", "stop_limit"].includes(String(b.type)) ? b.type : "market") as E.OType,
    limit: px(b.limit), stop: px(b.stop), tif: b.tif === "gtc" ? "gtc" : "day", exits: pair(b.exits), oco: pair(b.oco), plan, setupId: plan?.setupId ?? null,
  };
}

async function handleState() { const c = await load(); await save(c); return json(await stateOut(c)); }

async function handleQuote(body: Row) {
  const sym = str(body.symbol, 8).toUpperCase();
  if (!/^[A-Z]{1,5}$/.test(sym)) bad("Type a stock or ETF symbol, like SPY.");
  const now = Date.now();
  const m = (await fetchMarkets({ [sym]: now - 3 * DAY }, now))[sym];
  if (!m || m.price == null) return json({ ok: true, symbol: sym, found: false, supported: false, reason: `No price found for ${sym}. Check the symbol.` });
  const supported = m.kind === "EQUITY" || m.kind === "ETF";
  return json({ ok: true, symbol: sym, found: true, name: m.name, kind: m.kind, price: m.price, changePct: m.changePct, open: m.open, asOf: m.asOf, supported, reason: supported ? null : `${sym} isn't a stock or ETF. The practice account copies a Schwab cash account, so it covers stocks and ETFs only.` });
}

// Several prices at once, for the "My standards" cards: price, today's change, and the last three days' range (from the same 5-minute bars the fills use).
async function handleQuotes(body: Row) {
  const syms = [...new Set((Array.isArray(body.symbols) ? body.symbols : []).map((x) => str(x, 8).toUpperCase()).filter((x) => /^[A-Z]{1,5}$/.test(x)))].slice(0, 8);
  if (!syms.length) bad("Send up to 8 symbols.");
  const now = Date.now();
  const want: Record<string, number> = {}; for (const x of syms) want[x] = now - 3 * DAY;
  const m = await fetchMarkets(want, now);
  const items = syms.map((x) => {
    const q = m[x];
    if (!q || q.price == null) return { symbol: x, found: false };
    const hi = q.bars.length ? Math.max(...q.bars.map((b) => b.h)) : null, lo = q.bars.length ? Math.min(...q.bars.map((b) => b.l)) : null;
    const first = q.bars.length ? q.bars[0].o : null;
    const r1 = (n: number) => Math.round(n * 10) / 10;
    return { symbol: x, found: true, name: q.name ?? null, kind: q.kind ?? null, price: q.price, changePct: q.changePct, open: q.open, asOf: q.asOf, high3: hi, low3: lo, since3Pct: first && first > 0 ? r1(((q.price - first) / first) * 100) : null };
  });
  return json({ ok: true, items });
}

async function handlePreview(body: Row) {
  const t = cleanTicket(body.ticket);
  const c = await load(t.symbol ? [t.symbol] : []);
  await save(c);
  const chk = E.checkTicket(c.s, t, c.markets[t.symbol], c.prices);
  return json({ ok: true, check: chk, price: c.prices[t.symbol] ?? null, open: c.markets[t.symbol]?.open ?? null, events: c.events });
}

async function handlePlace(body: Row) {
  const t = cleanTicket(body.ticket);
  const c = await load(t.symbol ? [t.symbol] : []);
  const r = E.placeTicket(c.s, t, c.markets[t.symbol], c.prices, c.now);
  if (!r.ok) { await save(c); return json({ ok: false, error: r.error, events: c.events }, 200); }
  c.events.push(...r.events);
  await save(c);
  return json({ ...(await stateOut(c)), placed: { ids: r.orders.map((o) => o.id), note: r.note, filled: r.orders.some((o) => o.status === "filled") } });
}

async function handleCancel(body: Row) {
  const c = await load();
  const r = E.cancelOrder(c.s, str(body.id, 64), c.now);
  if (!r.ok) { await save(c); return json({ ok: false, error: r.error }, 200); }
  c.events.push(...r.events); await save(c); return json(await stateOut(c));
}

async function handleChange(body: Row) {
  const id = str(body.id, 64);
  const c0 = await load();
  const o = c0.s.orders.find((x) => x.id === id);
  const r = E.changeOrder(c0.s, id, (body.patch && typeof body.patch === "object" ? body.patch : {}) as Record<string, unknown>, o ? c0.markets[o.symbol] : undefined, c0.now);
  if (!r.ok) { await save(c0); return json({ ok: false, error: r.error }, 200); }
  await save(c0); return json(await stateOut(c0));
}

async function handleLesson(body: Row) {
  const id = str(body.tradeId, 64);
  const c = await load();
  const t = c.s.trades.find((x) => x.id === id);
  if (!t) bad("That trade isn't there.", 404);
  if (t!.status !== "closed") bad("A lesson goes on a closed trade.");
  const tags = (Array.isArray(body.tags) ? body.tags : []).map(String).filter((x) => LESSON_TAGS.includes(x)).slice(0, 8);
  t!.lesson = { tags: [...new Set(tags)], plan_said: str(body.plan_said, 600), did: str(body.did, 600), next: str(body.next, 600), reviewedAt: c.now };
  await save(c); return json(await stateOut(c));
}

async function handleRules(body: Row) {
  const c = await load();
  c.s.rules = E.cleanRules(body.rules);
  await save(c); return json(await stateOut(c));
}

async function handleReset(body: Row) {
  if (body.confirm !== "RESET") bad("Send confirm: RESET to start over.");
  for (const t of ["paper_fills", "paper_orders", "paper_trades", "paper_snapshots", "paper_tsp_moves", "paper_tsp", "paper_accounts"]) {
    const r = await db.from(t).delete().eq("owner", OWNER); if (r.error) throw new Error(`${t}: ${r.error.message}`);
  }
  return json({ ok: true, reset: true });
}

// ── TSP sleeve ──────────────────────────────────────────────────────────────────
async function tspPrices(startDay: string, gRate: number, now: number) {
  const from = new Date(startDay + "T12:00:00Z").getTime() - 10 * DAY;
  const [F, C, S, I] = await Promise.all([fetchDaily(T.PROXY.F, from, now), fetchDaily(T.PROXY.C, from, now), fetchDaily(T.PROXY.S, from, now), fetchDaily(T.PROXY.I, from, now)]);
  return T.buildPrices({ F, C, S, I }, startDay, gRate);
}
const moveFrom = (r: Row): T.Move => ({ id: String(r.id), requestedAt: ms(r.requested_at) as number, effectiveDay: String(r.effective_day), from: (r.from_alloc as T.Alloc) ?? null, to: r.to_alloc as T.Alloc, note: String(r.note ?? ""), status: r.status as T.Move["status"], valueAtMove: nn(r.value_at_move), reason: (r.reason as string) ?? null });

async function tspView(now: number) {
  const { data: row } = await db.from("paper_tsp").select("*").eq("owner", OWNER).maybeSingle();
  const info = { standIns: { ...T.PROXY, G: "a fixed yearly rate" }, names: T.FUND_NAMES, freeMoves: T.FREE_MOVES_PER_MONTH };
  if (!row) return { ok: true, setup: false, ...info };
  const mq = await db.from("paper_tsp_moves").select("*").eq("owner", OWNER).order("requested_at", { ascending: true });
  const moves: T.Move[] = (mq.data ?? []).map((x: Row) => moveFrom(x));
  const setup: T.TspSetup = { base: Number(row.base), startedDay: String(row.started_day), initialAlloc: row.initial_alloc as T.Alloc, gRate: Number(row.g_rate) };
  const prices = await tspPrices(setup.startedDay, setup.gRate, now);
  if (!Object.keys(prices).length) return { ok: true, setup: true, ...info, error: "Couldn't get the fund stand-in prices right now. Try again in a minute." };
  const rp = T.replay(setup, moves, prices, nyDayOf(now));
  // Save any move whose status changed because its day was priced (done) or the month rule turned it down.
  for (const m of rp.moves) {
    const old = moves.find((x) => x.id === m.id);
    if (old && (old.status !== m.status || old.effectiveDay !== m.effectiveDay || old.valueAtMove !== m.valueAtMove || old.reason !== m.reason)) {
      await db.from("paper_tsp_moves").update({ status: m.status, effective_day: m.effectiveDay, from_alloc: m.from, value_at_move: m.valueAtMove, reason: m.reason, done_at: m.status === "done" ? new Date(now).toISOString() : null }).eq("id", m.id).eq("owner", OWNER);
    }
  }
  const pts = rp.points, step = Math.max(1, Math.ceil(pts.length / 160));
  const thin = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  return {
    ok: true, setup: true, ...info, base: setup.base, startedDay: setup.startedDay, gRate: setup.gRate, initialAlloc: setup.initialAlloc, lastDay: rp.lastDay, value: rp.value, hold: rp.hold,
    diff: rp.value != null && rp.hold != null ? Math.round((rp.value - rp.hold) * 100) / 100 : null, alloc: rp.alloc, fundValues: rp.fundValues, fundSince: rp.fundSince,
    movesThisMonth: rp.movesThisMonth, points: thin, moves: rp.moves.slice().sort((a, b) => b.requestedAt - a.requestedAt), nextDay: T.effectiveDayFor(now),
  };
}
async function handleTsp() { return json(await tspView(Date.now())); }

async function handleTspSetup(body: Row) {
  const alloc = T.cleanAlloc(body.alloc);
  if (!alloc) bad("The five percentages have to add up to 100.");
  const base = Number(body.base ?? 100000);
  if (!Number.isFinite(base) || base < 1000 || base > 100_000_000) bad("The starting balance has to be between $1,000 and $100,000,000. It's practice money, so any round number works.");
  const gRate = body.g_rate == null || body.g_rate === "" ? 4 : Number(body.g_rate);
  if (!Number.isFinite(gRate) || gRate < 0 || gRate > 15) bad("The G Fund rate has to be between 0 and 15 percent a year.");
  const now = Date.now();
  const probe = await tspPrices("2000-01-01", gRate, now);
  const days = Object.keys(probe).sort();
  if (!days.length) bad("Couldn't get the fund stand-in prices right now. Try again in a minute.", 502);
  const startedDay = days[days.length - 1];
  await db.from("paper_tsp_moves").delete().eq("owner", OWNER);
  const r = await db.from("paper_tsp").upsert({ owner: OWNER, base, started_day: startedDay, units: {}, initial_units: {}, initial_alloc: alloc, g_rate: gRate, started_at: new Date(now).toISOString() });
  if (r.error) throw new Error(r.error.message);
  return json(await tspView(now));
}

async function handleTspMove(body: Row) {
  const now = Date.now();
  const v = await tspView(now) as Record<string, unknown>;
  if (!v.setup) bad("Set up the TSP sleeve first.");
  if (v.error) bad(String(v.error), 502);
  const chk = T.checkMove(body.to, (v.alloc as T.Alloc) ?? null, Number(v.movesThisMonth ?? 0));
  if (!chk.ok) return json({ ok: false, error: chk.error });
  const pend = (v.moves as T.Move[]).filter((m) => m.status === "pending").length;
  if (pend >= 3) bad("You already have 3 moves waiting to be priced.");
  const r = await db.from("paper_tsp_moves").insert({ owner: OWNER, requested_at: new Date(now).toISOString(), effective_day: T.effectiveDayFor(now), to_alloc: chk.alloc, note: str(body.note, 400), status: "pending" });
  if (r.error) throw new Error(r.error.message);
  return json({ ...(await tspView(now)), warning: chk.warning ?? null });
}

async function handleTspCancel(body: Row) {
  const id = str(body.id, 64);
  const q = await db.from("paper_tsp_moves").select("status").eq("owner", OWNER).eq("id", id).maybeSingle();
  if (!q.data) bad("That move isn't there.", 404);
  if (q.data!.status !== "pending") bad("That move has already been priced, so it can't be taken back.");
  await db.from("paper_tsp_moves").delete().eq("owner", OWNER).eq("id", id);
  return json(await tspView(Date.now()));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const key = new URL(req.url).searchParams.get("key") || "";
  if (!PAGE_KEY || key !== PAGE_KEY) return json({ error: "Invalid or missing key" }, 401);
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const parsed = await req.json().catch(() => null);
    const body = (parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}) as Row;
    switch (body.action) {
      case "state": return await handleState();
      case "quote": return await handleQuote(body);
      case "quotes": return await handleQuotes(body);
      case "preview": return await handlePreview(body);
      case "place": return await handlePlace(body);
      case "cancel": return await handleCancel(body);
      case "change": return await handleChange(body);
      case "lesson": return await handleLesson(body);
      case "rules": return await handleRules(body);
      case "reset": return await handleReset(body);
      case "tsp": return await handleTsp();
      case "tsp_setup": return await handleTspSetup(body);
      case "tsp_move": return await handleTspMove(body);
      case "tsp_cancel": return await handleTspCancel(body);
      default: return json({ error: "Unknown action." }, 400);
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "Something went wrong on the server." }, 500);
  }
});
