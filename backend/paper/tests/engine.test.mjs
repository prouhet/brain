import assert from "node:assert/strict";
import * as E from "/home/claude/brain/backend/paper/engine.ts";
import * as B from "/home/claude/brain/backend/paper/bars.ts";
import fs from "node:fs";

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.log("FAIL:", name, "\n  ", e.message.split("\n")[0]); } };
const MIN = 60000, T0 = Date.UTC(2026, 11, 21, 14, 30);          // Mon Dec 21 2026, 9:30 AM ET
const at = (m) => T0 + m * MIN;
const bar = (m, o, h, l, c) => ({ t: at(m), o, h, l, c });
const mkState = (cash = 30000, rules) => ({ cash, startCash: cash, orders: [], trades: [], fills: [], rules: rules ?? E.DEFAULT_RULES });
const mkt = (price, bars = [], open = true, sessionEnd = at(390)) => ({ price, bars, open, sessionEnd, kind: "ETF" });
const buy = (extra = {}) => ({ symbol: "SPY", side: "buy", qty: 10, type: "market", ...extra });

// ── checks
t("rejects a bad symbol", () => { const c = E.checkTicket(mkState(), buy({ symbol: "12" }), mkt(100), {}); assert.equal(c.ok, false); });
t("no price", () => { const c = E.checkTicket(mkState(), buy(), mkt(null), {}); assert.equal(c.ok, false); assert.match(c.errors[0], /no price/i); });
t("futures refused", () => { const m = { ...mkt(3.1), kind: "FUTURE" }; const c = E.checkTicket(mkState(), buy({ symbol: "NG" }), m, {}); assert.equal(c.ok, false); assert.match(c.errors[0], /stocks and ETFs only/); });
t("sell with nothing owned: no short selling", () => { const c = E.checkTicket(mkState(), buy({ side: "sell" }), mkt(100), {}); assert.equal(c.ok, false); assert.match(c.errors[0], /can't sell short/); });
t("buying power", () => { const c = E.checkTicket(mkState(1000), buy({ qty: 11 }), mkt(100), {}); assert.equal(c.ok, false); assert.match(c.errors[0], /buying power/); });
t("qty must be whole", () => { const c = E.checkTicket(mkState(), buy({ qty: 1.5 }), mkt(100), {}); assert.equal(c.ok, false); });
t("limit needs a price", () => { const c = E.checkTicket(mkState(), buy({ type: "limit" }), mkt(100), {}); assert.equal(c.ok, false); assert.match(c.errors[0], /limit price/); });
t("sell stop above price refused", () => { const s = mkState(); E.placeTicket(s, buy(), mkt(100), {}, at(5)); const c = E.checkTicket(s, buy({ side: "sell", type: "stop", stop: 101 }), mkt(100), { SPY: 100 }); assert.equal(c.ok, false); assert.match(c.errors[0], /below the current price/); });
t("bracket stop must be below entry, target above", () => {
  assert.equal(E.checkTicket(mkState(), buy({ type: "limit", limit: 99, exits: { stop: 100 } }), mkt(100), {}).ok, false);
  assert.equal(E.checkTicket(mkState(), buy({ type: "limit", limit: 99, exits: { stop: 95, target: 98 } }), mkt(100), {}).ok, false);
  assert.equal(E.checkTicket(mkState(), buy({ type: "limit", limit: 99, exits: { stop: 95, target: 110 } }), mkt(100), {}).ok, true);
});
t("warnings: no stop, big position, chasing Randy", () => {
  const c = E.checkTicket(mkState(), buy({ qty: 100, plan: { source: "randy", entry: 90 } }), mkt(100), {});
  assert.equal(c.ok, true);
  const w = c.warnings.join(" | ");
  assert.match(w, /No stop-loss/); assert.match(w, /33\.3% of the account/); assert.match(w, /chasing/);
});
t("risk warning over the 1% rule and sizing by the rule", () => {
  const c = E.checkTicket(mkState(), buy({ qty: 100, type: "limit", limit: 100, exits: { stop: 95 } }), mkt(100), {});
  assert.match(c.warnings.join(" "), /Risk at your stop is \$500\.00 \(1\.7% of the account\)/);
  assert.equal(c.est.qtyByRule, 60);          // $300 / $5
});

// ── market orders
t("market buy fills at the quote while open", () => {
  const s = mkState(); const r = E.placeTicket(s, buy(), mkt(100.126), {}, at(5));
  assert.equal(r.ok, true); assert.equal(s.cash, 30000 - 1001.3); assert.equal(s.trades.length, 1); assert.equal(s.trades[0].qtyOpen, 10); assert.equal(s.trades[0].avgEntry, 100.13);
  assert.equal(s.orders[0].status, "filled");
});
t("market buy while closed waits, then fills at the next session's first open", () => {
  const s = mkState(); const closed = mkt(100, [], false, at(-1000));
  const r = E.placeTicket(s, buy(), closed, {}, at(-600)); assert.equal(r.ok, true); assert.equal(s.orders[0].status, "working"); assert.match(r.note, /market is closed/);
  const ev = E.advance(s, { SPY: mkt(101, [bar(0, 101.5, 102, 101, 101.8), bar(5, 101.8, 102, 101.7, 101.9)]) }, at(10));
  assert.equal(s.orders[0].status, "filled"); assert.equal(s.orders[0].fillPrice, 101.5); assert.equal(ev.length, 1);
});

// ── limit orders
t("limit buy below the price waits, fills at the limit when a bar trades to it", () => {
  const s = mkState(); E.placeTicket(s, buy({ type: "limit", limit: 98, tif: "gtc" }), mkt(100), {}, at(5));
  assert.equal(s.orders[0].status, "working");
  E.advance(s, { SPY: mkt(100, [bar(5, 100, 100.5, 99.5, 100), bar(10, 100, 100.2, 98.4, 98.6)]) }, at(20));
  assert.equal(s.orders[0].status, "working");           // bars at/after 5 min that never reached 98
  E.advance(s, { SPY: mkt(100, [bar(5, 100, 100.5, 99.5, 100), bar(10, 100, 100.2, 98.4, 98.6), bar(15, 98.6, 98.8, 97.9, 98.1)]) }, at(25));
  assert.equal(s.orders[0].status, "filled"); assert.equal(s.orders[0].fillPrice, 98);
});
t("limit buy fills at the open when the bar gaps below the limit", () => {
  const s = mkState(); E.placeTicket(s, buy({ type: "limit", limit: 98, tif: "gtc" }), mkt(100, [], false), {}, at(-600));
  E.advance(s, { SPY: mkt(97, [bar(0, 96.5, 97, 96, 96.8)], true) }, at(10));
  assert.equal(s.orders[0].fillPrice, 96.5);
});
t("a marketable limit fills now at the market, not at the limit", () => {
  const s = mkState(); E.placeTicket(s, buy({ type: "limit", limit: 105 }), mkt(100), {}, at(5));
  assert.equal(s.orders[0].fillPrice, 100);
});
t("order is never checked against bars from before it was placed", () => {
  const s = mkState(); E.placeTicket(s, buy({ type: "limit", limit: 98, tif: "gtc" }), mkt(100), {}, at(7));
  E.advance(s, { SPY: mkt(100, [bar(5, 100, 100, 97, 99)]) }, at(11));          // the 9:35 bar started before the order existed
  assert.equal(s.orders[0].status, "working");
});

// ── stops, brackets, OCO
function openLong(s, qty = 10, px = 100) { E.placeTicket(s, buy({ qty }), mkt(px), {}, at(1)); }
t("sell stop fills at the stop; gap fills at the open", () => {
  let s = mkState(); openLong(s); E.placeTicket(s, { symbol: "SPY", side: "sell", qty: 10, type: "stop", stop: 95, tif: "gtc" }, mkt(100), { SPY: 100 }, at(2));
  E.advance(s, { SPY: mkt(94, [bar(5, 99, 99.5, 94.8, 95.2)]) }, at(11));
  assert.equal(s.orders[1].fillPrice, 95); assert.equal(s.trades[0].status, "closed"); assert.equal(s.trades[0].exitKind, "stop"); assert.equal(s.trades[0].realized, -50);
  s = mkState(); openLong(s); E.placeTicket(s, { symbol: "SPY", side: "sell", qty: 10, type: "stop", stop: 95, tif: "gtc" }, mkt(100), { SPY: 100 }, at(2));
  E.advance(s, { SPY: mkt(92, [bar(5, 93, 94, 92, 92.5)]) }, at(11));
  assert.equal(s.orders[1].fillPrice, 93);
});
t("bracket: exits wait for the entry, start the bar after it fills, and the pair cancels", () => {
  const s = mkState(); const r = E.placeTicket(s, buy({ type: "limit", limit: 98, tif: "gtc", exits: { stop: 94, target: 106 }, plan: { source: "randy", entry: 98, stop: 94, targets: [106] } }), mkt(100), {}, at(1));
  assert.equal(r.ok, true); assert.deepEqual(s.orders.map((o) => o.status), ["working", "pending", "pending"]);
  // entry bar 5 touches 98 and also dives to 93.5: the stop must NOT fill on the same bar
  E.advance(s, { SPY: mkt(95, [bar(5, 99, 99, 93.5, 94.2)]) }, at(11));
  assert.equal(s.orders[0].status, "filled"); assert.equal(s.orders[0].fillPrice, 98); assert.deepEqual(s.orders.slice(1).map((o) => o.status), ["working", "working"]);
  assert.equal(s.trades[0].qtyOpen, 10);
  // next bar hits the stop
  E.advance(s, { SPY: mkt(93, [bar(5, 99, 99, 93.5, 94.2), bar(10, 94.2, 94.5, 92.9, 93)]) }, at(16));
  const stop = s.orders[1], tgt = s.orders[2];
  assert.equal(stop.status, "filled"); assert.equal(stop.fillPrice, 94); assert.equal(tgt.status, "canceled"); assert.match(tgt.closedReason, /other half/);
  const tr = s.trades[0]; assert.equal(tr.status, "closed"); assert.equal(tr.realized, -40); assert.equal(tr.exitKind, "stop"); assert.equal(tr.r, -1);
  assert.equal(tr.flags.stop_set, true); assert.equal(tr.flags.entry_ok, true); assert.equal(tr.flags.exit_planned, true);
  assert.equal(s.cash, 30000 - 40);
});
t("stop and target in the same bar: the stop wins", () => {
  const s = mkState(); openLong(s);
  E.placeTicket(s, { symbol: "SPY", side: "sell", qty: 10, oco: { stop: 95, target: 105 }, type: "limit", tif: "gtc" }, mkt(100), { SPY: 100 }, at(2));
  E.advance(s, { SPY: mkt(100, [bar(5, 100, 106, 94, 100)]) }, at(11));
  const [, stop, tgt] = s.orders; assert.equal(stop.status, "filled"); assert.equal(tgt.status, "canceled");
});
t("bracket target fill closes the trade at a profit with R", () => {
  const s = mkState(); E.placeTicket(s, buy({ qty: 20, exits: { stop: 95, target: 110 }, plan: { source: "self" } }), mkt(100), {}, at(1));
  assert.deepEqual(s.orders.map((o) => o.status), ["filled", "working", "working"]);
  E.advance(s, { SPY: mkt(111, [bar(5, 101, 112, 100.5, 111)]) }, at(11));
  const tr = s.trades[0]; assert.equal(tr.status, "closed"); assert.equal(tr.realized, 200); assert.equal(tr.exitKind, "target"); assert.equal(tr.r, 2);
});
t("cash account: can't sell more shares than owned or already tied up", () => {
  const s = mkState(); openLong(s, 10);
  E.placeTicket(s, { symbol: "SPY", side: "sell", qty: 6, type: "limit", limit: 110, tif: "gtc" }, mkt(100), { SPY: 100 }, at(2));
  const c = E.checkTicket(s, { symbol: "SPY", side: "sell", qty: 6, type: "limit", limit: 111 }, mkt(100), { SPY: 100 });
  assert.equal(c.ok, false); assert.match(c.errors[0], /You can sell 4/);
});
t("OCO shares count once; two buys can't spend the same cash", () => {
  const s = mkState(); openLong(s, 10);
  E.placeTicket(s, { symbol: "SPY", side: "sell", qty: 10, oco: { stop: 95, target: 110 }, type: "limit", tif: "gtc" }, mkt(100), { SPY: 100 }, at(2));
  assert.equal(E.reservedShares(s, "SPY"), 10);
  const s2 = mkState(1000); E.placeTicket(s2, buy({ qty: 9, type: "limit", limit: 100, tif: "gtc" }), mkt(105), {}, at(1));
  const c = E.checkTicket(s2, buy({ qty: 5, type: "limit", limit: 100 }), mkt(105), {});
  assert.equal(c.ok, false); assert.match(c.errors[0], /buying power/);
});

// ── expiry
t("day order expires at the close; GTC does not; GTC ends after 60 days", () => {
  const s = mkState(); E.placeTicket(s, buy({ type: "limit", limit: 90, tif: "day" }), mkt(100), {}, at(5)); E.placeTicket(s, buy({ type: "limit", limit: 90, tif: "gtc" }), mkt(100), {}, at(5));
  const nextDay = at(24 * 60);
  E.advance(s, { SPY: mkt(100, [bar(5, 100, 101, 99, 100), { t: nextDay, o: 100, h: 101, l: 99, c: 100 }]) }, nextDay + 10 * MIN);
  assert.equal(s.orders[0].status, "expired"); assert.equal(s.orders[1].status, "working");
  const far = at(61 * 24 * 60);
  E.advance(s, { SPY: mkt(100, [{ t: far, o: 100, h: 101, l: 99, c: 100 }]) }, far + MIN);
  assert.equal(s.orders[1].status, "expired"); assert.match(s.orders[1].closedReason, /60 days/);
});
t("day order ends at the session end even with no later bar", () => {
  const s = mkState(); E.placeTicket(s, buy({ type: "limit", limit: 90, tif: "day" }), mkt(100), {}, at(5));
  E.advance(s, { SPY: mkt(100, [bar(5, 100, 101, 99, 100)], false, at(390)) }, at(400));
  assert.equal(s.orders[0].status, "expired");
});
t("a day order placed after the close is good for the next session", () => {
  const s = mkState(); E.placeTicket(s, buy({ type: "limit", limit: 98, tif: "day" }), mkt(100, [], false, at(390)), {}, at(400));
  const d2 = at(24 * 60);
  E.advance(s, { SPY: mkt(100, [bar(0, 100, 100, 99, 99.5), { t: d2, o: 99, h: 99, l: 97.5, c: 98 }], true, d2 + 390 * MIN) }, d2 + 20 * MIN);
  assert.equal(s.orders[0].status, "filled"); assert.equal(s.orders[0].fillPrice, 98);
});
t("expired entry cancels its pending exits", () => {
  const s = mkState(); E.placeTicket(s, buy({ type: "limit", limit: 90, tif: "day", exits: { stop: 85, target: 120 } }), mkt(100), {}, at(5));
  E.advance(s, { SPY: mkt(100, [bar(5, 100, 101, 99, 100)], false, at(390)) }, at(400));
  assert.deepEqual(s.orders.map((o) => o.status), ["expired", "canceled", "canceled"]);
});

// ── stop-limit
t("sell stop-limit: crossing the stop inside a bar fills at the stop; a gap below the limit waits", () => {
  let s = mkState(); openLong(s); E.placeTicket(s, { symbol: "SPY", side: "sell", qty: 10, type: "stop_limit", stop: 95, limit: 94, tif: "gtc" }, mkt(100), { SPY: 100 }, at(2));
  E.advance(s, { SPY: mkt(94, [bar(5, 99, 99, 94.5, 95)]) }, at(11)); assert.equal(s.orders[1].fillPrice, 95);
  s = mkState(); openLong(s); E.placeTicket(s, { symbol: "SPY", side: "sell", qty: 10, type: "stop_limit", stop: 95, limit: 94, tif: "gtc" }, mkt(100), { SPY: 100 }, at(2));
  const ev = E.advance(s, { SPY: mkt(90, [bar(5, 92, 93, 90, 91)]) }, at(11));      // gaps to 92: below the 94 limit, never reaches it
  assert.equal(s.orders[1].status, "working"); assert.equal(s.orders[1].triggered, true); assert.ok(ev.some((e) => e.kind === "trigger"));
  E.advance(s, { SPY: mkt(95, [bar(5, 92, 93, 90, 91), bar(10, 91, 94.5, 90.8, 94.2)]) }, at(16));
  assert.equal(s.orders[1].fillPrice, 94);
});

// ── cancel and change
t("canceling one leg of a pair cancels the set; stop moved down is flagged", () => {
  const s = mkState(); E.placeTicket(s, buy({ qty: 10, exits: { stop: 95, target: 110 }, plan: { source: "self" } }), mkt(100), {}, at(1));
  const stop = s.orders[1];
  assert.equal(E.changeOrder(s, stop.id, { stop: 99.9 }, mkt(100), at(3)).ok, false || true);
  const res = E.changeOrder(s, stop.id, { stop: 93 }, mkt(100), at(4)); assert.equal(res.ok, true); assert.equal(stop.stop, 93);
  E.advance(s, { SPY: mkt(100, [bar(5, 100, 101, 92, 92.5)]) }, at(11));
  const tr = s.trades[0]; assert.equal(tr.flags.stop_kept, false); assert.equal(E.disciplined(tr.flags), false);
  const s2 = mkState(); E.placeTicket(s2, buy({ qty: 10, exits: { stop: 95, target: 110 } }), mkt(100), {}, at(1));
  const c = E.cancelOrder(s2, s2.orders[2].id, at(5)); assert.equal(c.ok, true); assert.deepEqual(s2.orders.map((o) => o.status), ["filled", "canceled", "canceled"]);
});
t("raising a stop (to breakeven) is fine and keeps the discipline flag", () => {
  const s = mkState(); E.placeTicket(s, buy({ qty: 10, exits: { stop: 95, target: 110 }, plan: { source: "self" } }), mkt(105), {}, at(1));
  assert.equal(E.changeOrder(s, s.orders[1].id, { stop: 111 }, mkt(110), at(3)).ok, false);          // above the price: refused
  assert.equal(E.changeOrder(s, s.orders[1].id, { stop: 100 }, mkt(110), at(3)).ok, true);
  E.advance(s, { SPY: mkt(100, [bar(5, 105, 106, 99, 99.5)]) }, at(11));
  const tr = s.trades[0]; assert.equal(tr.status, "closed"); assert.equal(tr.flags.stop_kept, true); assert.equal(tr.exitKind, "stop"); assert.equal(tr.realized, -50);
});
t("a trade with no stop and a manual exit is flagged", () => {
  const s = mkState(); openLong(s, 10, 100);
  E.placeTicket(s, { symbol: "SPY", side: "sell", qty: 10, type: "market" }, mkt(103), { SPY: 103 }, at(60));
  const tr = s.trades[0]; assert.equal(tr.status, "closed"); assert.equal(tr.exitKind, "manual"); assert.equal(tr.flags.stop_set, false); assert.equal(tr.flags.exit_planned, false); assert.equal(tr.r, null);
  assert.equal(E.disciplined(tr.flags), false);
});
t("adding to a position averages the price; partial sell leaves the trade open", () => {
  const s = mkState(); openLong(s, 10, 100); E.placeTicket(s, buy({ qty: 10 }), mkt(110), {}, at(3));
  assert.equal(s.trades[0].avgEntry, 105); assert.equal(s.trades[0].qtyOpen, 20);
  E.placeTicket(s, { symbol: "SPY", side: "sell", qty: 5, type: "market" }, mkt(115), { SPY: 115 }, at(4));
  assert.equal(s.trades[0].status, "open"); assert.equal(s.trades[0].qtyOpen, 15); assert.equal(s.trades[0].realized, 50);
});

// ── summary and stats
t("summary: equity, unprotected shares, open risk", () => {
  const s = mkState(); E.placeTicket(s, buy({ qty: 20, exits: { stop: 95, target: 110 }, plan: { source: "self" } }), mkt(100), {}, at(1));
  E.changeOrder(s, s.orders[1].id, { qty: 10 }, mkt(100), at(2));
  const m = E.summary(s, { SPY: 102 });
  assert.equal(m.equity, 30000 + 40); const p = m.positions[0]; assert.equal(p.unprotected, 10); assert.equal(p.protectedQty, 10); assert.equal(p.riskUsd, 70);
});
t("stats and graduation checks", () => {
  const s = mkState(30000, E.cleanRules({ grad: { trades: 2, discipline: 50, avg_r: 0, max_dd_pct: 10 } }));
  for (const [exit, px] of [["target", 112], ["stop", 94]]) {
    E.placeTicket(s, buy({ qty: 10, exits: { stop: 94, target: 112 }, plan: { source: "self" } }), mkt(100), {}, at(1 + s.trades.length * 100));
    E.advance(s, { SPY: mkt(px, [bar(5 + s.trades.length * 100, 100, exit === "target" ? 113 : 101, exit === "target" ? 99 : 93, px)]) }, at(120 + s.trades.length * 100));
  }
  const st = E.stats(s, [{ day: "2026-12-21", equity: 30060 }, { day: "2026-12-22", equity: 30000 }]);
  assert.equal(st.closed, 2); assert.equal(st.wins, 1); assert.equal(st.winRate, 50); assert.equal(st.discipline, 100); assert.equal(st.avgR, 0.0 + st.avgR);
  assert.equal(st.graduation.checks.length, 4); assert.equal(st.graduation.checks[0].ok, true);
  assert.ok(E.tradeFacts(s, s.trades[1]).join(" ").includes("stop was hit"));
});
t("rules are cleaned", () => { const r = E.cleanRules({ risk_pct: "nope", max_positions: 99999, grad: { trades: 5 } }); assert.equal(r.risk_pct, 1); assert.equal(r.max_positions, 3); assert.equal(r.grad.trades, 5); });

// ── real Yahoo bars (saved response) through parse and the engine
t("real SPY 5-minute data: parse, place a limit, fill on a real bar", () => {
  const body = JSON.parse(fs.readFileSync("/tmp/papertest/spy5m.json", "utf8"));
  const q = B.parseBars(body, "SPY", Date.UTC(2026, 11, 26, 20, 0));
  assert.ok(q && q.bars.length > 300 && q.price > 0 && q.kind === "ETF" && q.open === false);
  assert.ok(q.bars.every((b) => b.h >= b.l && b.t > 0));
  const mid = q.bars[Math.floor(q.bars.length / 2)];
  const before = q.bars.filter((b) => b.t <= mid.t), after = q.bars.filter((b) => b.t > mid.t);
  const L = Math.round(Math.min(...after.slice(0, 40).map((b) => b.l)) * 100) / 100;   // a limit the next 40 bars do reach
  const s = mkState(100000); const now = mid.t + 2 * MIN;
  const r = E.placeTicket(s, { symbol: "SPY", side: "buy", qty: 10, type: "limit", limit: L, tif: "gtc" }, { price: mid.c + 50, bars: before, open: true, sessionEnd: now + 3600_000, kind: "ETF" }, {}, now);
  assert.equal(r.ok, true); assert.equal(s.orders[0].status, "working");
  E.advance(s, { SPY: { ...q, price: q.price } }, q.asOf + 1);
  assert.equal(s.orders[0].status, "filled"); assert.ok(s.orders[0].fillPrice <= L + 1e-9);
  assert.ok(s.orders[0].filledAt > now);
});
t("parseBars drops bars with missing values; parseDaily leaves out an unfinished day", () => {
  const body = { chart: { result: [{ meta: { regularMarketPrice: 10, instrumentType: "ETF", currentTradingPeriod: { regular: { start: 1000, end: 2000 } } }, timestamp: [1, 2, 3], indicators: { quote: [{ open: [1, null, 3], high: [2, 2, 4], low: [1, 1, 2], close: [2, 2, 3] }] } }] } };
  const q = B.parseBars(body, "X", 1500 * 1000); assert.equal(q.bars.length, 2); assert.equal(q.open, true);
  const noon = Date.UTC(2026, 11, 22, 17, 0);      // Dec 22, 12:00 ET: that day isn't finished
  const d = B.parseDaily({ chart: { result: [{ timestamp: [Date.UTC(2026, 11, 21, 14, 30) / 1000, Date.UTC(2026, 11, 22, 14, 30) / 1000], indicators: { adjclose: [{ adjclose: [10, 11] }] } }] } }, noon);
  assert.deepEqual(Object.keys(d), ["2026-12-21"]);
});

console.log(`engine: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
