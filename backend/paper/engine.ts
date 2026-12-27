// ============================================================
// STUDIO STRONG — paper trading engine (v1.0, Dec 26 2026)
// ============================================================
// The rules of the practice account, as plain functions with no network and no database, so every rule can be unit tested.
// The practice account copies a Schwab CASH account: shares and ETFs only, no margin, no short selling, money has to be there before a
// buy, and shares have to be owned before a sell. Nothing here talks to a broker; the money is fictional.
//
// How a fill is decided (this is the whole simulation, and the page says the same in "How it works"):
//   - Prices are Yahoo 5-minute bars (open, high, low, close). An order is checked against the bars that START after it was placed, so it
//     can never use a price from before it existed.
//   - Market order, market open: fills at the last price when placed. Market closed: fills at the open of the first bar of the next session.
//   - Limit buy fills if a bar trades down to the limit (at the open if the bar opens below it). Limit sell, the mirror image.
//   - Stop sell fills if a bar trades down to the stop (at the open if the bar gaps below it): the stop becomes a market order, so a gap fills
//     worse than the stop. Buy stop, the mirror image. Stop-limit: the stop triggers it, then it behaves as a limit order.
//   - If one bar touches both a stop and a target, the stop is assumed to have come first.
//   - A bracket (entry, then stop and target as a pair): the stop and target start working on the bar AFTER the entry fills, and when one
//     fills the other is canceled.
//   - Day orders end at the close of their session; good-till-canceled (GTC) orders end after 60 days, like at Schwab.
//   - No commissions (Schwab charges none on stocks and ETFs), no slippage, no partial fills, and no settlement waiting period.
//   - Only the regular session (9:30 AM to 4:00 PM Eastern) is modeled. Schwab's extended-hours and overnight trading are not.
// ============================================================

export const BAR_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const GTC_DAYS = 60;

export type Side = "buy" | "sell";
export type OType = "market" | "limit" | "stop" | "stop_limit";
export type Role = "entry" | "stop" | "target" | "exit";
export type Status = "pending" | "working" | "filled" | "canceled" | "rejected" | "expired";

export interface Bar { t: number; o: number; h: number; l: number; c: number }
export interface Market { price: number | null; bars: Bar[]; open: boolean; sessionEnd: number | null; kind?: string | null; name?: string | null }
export interface Plan { source: "randy" | "self"; setupId?: string | null; entry?: number | null; stop?: number | null; targets?: number[]; label?: string | null }
export interface Change { at: number; field: "limit" | "stop" | "qty" | "tif"; from: number | string | null; to: number | string | null }
export interface Order {
  id: string; symbol: string; side: Side; qty: number; type: OType; limit: number | null; stop: number | null; tif: "day" | "gtc"; status: Status;
  groupId: string | null; groupKind: "oco" | "bracket" | null; parentId: string | null; role: Role; setupId: string | null; plan: Plan | null;
  triggered: boolean; createdAt: number; activatedAt: number | null; filledAt: number | null; fillPrice: number | null; closedReason: string | null; changes: Change[];
}
export interface Flags { stop_set: boolean | null; stop_kept: boolean | null; sized_ok: boolean | null; entry_ok: boolean | null; exit_planned: boolean | null }
export interface Lesson { tags: string[]; plan_said: string; did: string; next: string; reviewedAt: number }
export interface Trade {
  id: string; symbol: string; status: "open" | "closed"; openedAt: number; closedAt: number | null; qtyOpen: number; qtyMax: number; avgEntry: number;
  soldQty: number; soldValue: number; realized: number; plan: Plan | null; equityAtOpen: number | null; exitKind: string | null; r: number | null;
  flags: Flags; lesson: Lesson | null;
}
export interface Fill { id: string; orderId: string; tradeId: string; symbol: string; side: Side; qty: number; price: number; at: number; role: Role }
export interface Grad { trades: number; discipline: number; avg_r: number; max_dd_pct: number }
export interface Rules { risk_pct: number; max_positions: number; max_position_pct: number; grad: Grad }
export interface State { cash: number; startCash: number; orders: Order[]; trades: Trade[]; fills: Fill[]; rules: Rules }
export interface Ticket {
  symbol: string; side: Side; qty: number; type: OType; limit?: number | null; stop?: number | null; tif?: "day" | "gtc";
  exits?: { stop?: number | null; target?: number | null } | null;     // buy only: stop and target that start working once the entry fills
  oco?: { stop?: number | null; target?: number | null } | null;      // sell only: a stop and a target on shares already owned, one cancels the other
  plan?: Plan | null; setupId?: string | null;
}
export interface Check { ok: boolean; errors: string[]; warnings: string[]; est: Est | null }
export interface Est { price: number; ref: number; cost: number; riskUsd: number | null; riskPct: number | null; positionPct: number | null; equity: number; buyingPower: number; qtyByRule: number | null }
export interface Event { at: number; symbol: string; text: string; kind: "fill" | "cancel" | "expire" | "trigger" | "reject" }

export const DEFAULT_RULES: Rules = { risk_pct: 1, max_positions: 3, max_position_pct: 25, grad: { trades: 20, discipline: 80, avg_r: 0, max_dd_pct: 10 } };
export function cleanRules(x: unknown): Rules {
  const r = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const g = (r.grad && typeof r.grad === "object" ? r.grad : {}) as Record<string, unknown>;
  const num = (v: unknown, d: number, lo: number, hi: number) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };
  const D = DEFAULT_RULES;
  return {
    risk_pct: num(r.risk_pct, D.risk_pct, 0.05, 25), max_positions: Math.round(num(r.max_positions, D.max_positions, 1, 50)), max_position_pct: num(r.max_position_pct, D.max_position_pct, 1, 100),
    grad: { trades: Math.round(num(g.trades, D.grad.trades, 1, 1000)), discipline: num(g.discipline, D.grad.discipline, 1, 100), avg_r: num(g.avg_r, D.grad.avg_r, -5, 20), max_dd_pct: num(g.max_dd_pct, D.grad.max_dd_pct, 1, 90) },
  };
}

export const r2 = (n: number) => Math.round(n * 100) / 100;
export const money = (n: number) => (n < 0 ? "−$" : "$") + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
export const nyDay = (ms: number) => nyFmt.format(new Date(ms));
const uid = () => crypto.randomUUID();

export const openTrade = (s: State, sym: string): Trade | null => s.trades.find((t) => t.symbol === sym && t.status === "open") ?? null;
const isStopType = (o: Order) => o.type === "stop" || o.type === "stop_limit";
const live = (o: Order) => o.status === "working" || o.status === "pending";

// Shares tied up by working sell orders. A stop and a target in one group count once (the larger), because only one of them can fill.
export function reservedShares(s: State, sym: string, except?: Order): number {
  const groups = new Map<string, number>(); let solo = 0;
  for (const o of s.orders) {
    if (o.symbol !== sym || o.side !== "sell" || o.status !== "working" || (except && (o.id === except.id || (except.groupId != null && o.groupId === except.groupId)))) continue;
    if (o.groupId && o.groupKind) groups.set(o.groupId, Math.max(groups.get(o.groupId) ?? 0, o.qty)); else solo += o.qty;
  }
  let t = solo; for (const v of groups.values()) t += v; return t;
}
// Cash tied up by working buy orders, at the price each would pay at most (a market order is held at 2% above the last price).
export function reservedCash(s: State, prices: Record<string, number>, exceptId?: string): number {
  let t = 0;
  for (const o of s.orders) {
    if (o.side !== "buy" || o.status !== "working" || o.id === exceptId) continue;
    const ref = o.type === "limit" || o.type === "stop_limit" ? (o.limit ?? 0) : o.type === "stop" ? (o.stop ?? 0) : (prices[o.symbol] ?? 0) * 1.02;
    t += o.qty * ref;
  }
  return r2(t);
}
export function equityOf(s: State, prices: Record<string, number>): number {
  let v = s.cash;
  for (const t of s.trades) if (t.status === "open") v += t.qtyOpen * (prices[t.symbol] ?? t.avgEntry);
  return r2(v);
}
const costBasisEquity = (s: State) => r2(s.cash + s.trades.reduce((a, t) => a + (t.status === "open" ? t.qtyOpen * t.avgEntry : 0), 0));

// Shares of one trade that a working stop covers (a stop in a group counts once).
export function protectedQty(s: State, sym: string): number {
  const groups = new Map<string, number>(); let solo = 0;
  for (const o of s.orders) {
    if (o.symbol !== sym || o.side !== "sell" || o.status !== "working" || !isStopType(o)) continue;
    if (o.groupId && o.groupKind) groups.set(o.groupId, Math.max(groups.get(o.groupId) ?? 0, o.qty)); else solo += o.qty;
  }
  let t = solo; for (const v of groups.values()) t += v; return t;
}
export function workingStop(s: State, sym: string): number | null {
  const stops = s.orders.filter((o) => o.symbol === sym && o.side === "sell" && o.status === "working" && isStopType(o) && o.stop != null).map((o) => o.stop as number);
  return stops.length ? Math.max(...stops) : null;
}

// ── Checking a ticket (the preview) ─────────────────────────────────────────────
const given = (v: unknown) => v != null && v !== "";
const cleanPx = (n: unknown): number | null => { const v = Number(n); return n != null && n !== "" && Number.isFinite(v) && v > 0 ? Math.round(v * 10000) / 10000 : null; };
const KIND_WORDS: Record<string, string> = { FUTURE: "futures contract", INDEX: "index", CRYPTOCURRENCY: "crypto coin", CURRENCY: "currency", MUTUALFUND: "mutual fund", OPTION: "option" };

export function checkTicket(s: State, t: Ticket, m: Market | undefined, prices: Record<string, number>): Check {
  const errors: string[] = [], warnings: string[] = [];
  const sym = String(t.symbol || "").toUpperCase().trim();
  const fail = (msg: string): Check => ({ ok: false, errors: [...errors, msg], warnings, est: null });
  if (!/^[A-Z]{1,5}$/.test(sym)) return fail("Type a stock or ETF symbol, like SPY.");
  const price = m && m.price != null && m.price > 0 ? m.price : null;
  if (price == null) return fail(`There is no price for ${sym} right now, so the order can't be checked.`);
  if (m?.kind && m.kind !== "EQUITY" && m.kind !== "ETF") return fail(`${sym} is a ${KIND_WORDS[m.kind] ?? "kind of product"}. The practice account copies a Schwab cash account, so it covers stocks and ETFs only.`);
  if (t.side !== "buy" && t.side !== "sell") return fail("Choose Buy or Sell.");
  const qty = Number(t.qty);
  if (!Number.isInteger(qty) || qty < 1) return fail("Quantity must be a whole number of shares, 1 or more.");
  if (qty > 1_000_000) return fail("That quantity is too large.");
  const live30 = s.orders.filter((o) => live(o)).length;
  if (live30 >= 40) return fail("You have 40 open orders. Cancel some before adding more.");
  const tif = t.tif === "gtc" ? "gtc" : "day";
  const oco = t.side === "sell" && t.oco ? t.oco : null;
  const exits = t.side === "buy" && t.exits ? t.exits : null;

  // Prices on the order
  const limit = cleanPx(t.limit), stop = cleanPx(t.stop);
  let type: OType = t.type;
  if (oco) type = "limit";
  if (!["market", "limit", "stop", "stop_limit"].includes(type)) return fail("Choose an order type.");
  if (!oco) {
    if ((type === "limit" || type === "stop_limit") && limit == null) return fail("Type a limit price.");
    if ((type === "stop" || type === "stop_limit") && stop == null) return fail("Type a stop price.");
  }
  // A stop on the wrong side of the price would trigger the moment it's placed. Schwab turns those away, so does this.
  if (!oco && (type === "stop" || type === "stop_limit") && stop != null) {
    if (t.side === "sell" && stop >= price) return fail(`A sell stop has to be below the current price (${money(price)}). At ${money(stop)} it would trigger at once.`);
    if (t.side === "buy" && stop <= price) return fail(`A buy stop has to be above the current price (${money(price)}). At ${money(stop)} it would trigger at once.`);
  }
  if (type === "stop_limit" && stop != null && limit != null) {
    if (t.side === "sell" && limit > stop) warnings.push("The limit is above the stop on a sell. After the stop triggers, the order may not fill unless the price comes back up.");
    if (t.side === "buy" && limit < stop) warnings.push("The limit is below the stop on a buy. After the stop triggers, the order may not fill unless the price comes back down.");
  }

  // What the order would pay or collect, at the reference price
  const ref = oco ? price : type === "limit" || type === "stop_limit" ? (limit as number) : type === "stop" ? (stop as number) : price;
  const equity = equityOf(s, { ...prices, [sym]: price });
  const bp = r2(s.cash - reservedCash(s, { ...prices, [sym]: price }));

  if (t.side === "buy") {
    const cost = r2(qty * ref);
    if (cost > bp) return fail(`Not enough buying power. This order needs ${money(cost)} and you have ${money(Math.max(bp, 0))} available${bp < s.cash ? " (some cash is held for your working buy orders)" : ""}.`);
    if (exits) {
      const xs = cleanPx(exits.stop), xt = cleanPx(exits.target);
      if (given(exits.stop) && xs == null) return fail("The stop-loss price isn't a number.");
      if (given(exits.target) && xt == null) return fail("The target price isn't a number.");
      if (xs != null && xs >= ref) return fail(`The stop-loss (${money(xs)}) has to be below the buy price (${money(ref)}).`);
      if (xt != null && xt <= ref) return fail(`The target (${money(xt)}) has to be above the buy price (${money(ref)}).`);
    }
    const stopForRisk = exits ? cleanPx(exits.stop) : null;
    const riskUsd = stopForRisk != null ? r2(qty * (ref - stopForRisk)) : null;
    const riskPct = riskUsd != null && equity > 0 ? Math.round((riskUsd / equity) * 1000) / 10 : null;
    const positionValue = (openTrade(s, sym)?.qtyOpen ?? 0) * price + cost;
    const positionPct = equity > 0 ? Math.round((positionValue / equity) * 1000) / 10 : null;
    const qtyByRule = stopForRisk != null && ref > stopForRisk ? Math.max(0, Math.floor((equity * s.rules.risk_pct / 100) / (ref - stopForRisk))) : null;
    if (!exits || cleanPx(exits.stop) == null) warnings.push("No stop-loss is attached. Nothing limits the loss if the price keeps falling.");
    if (riskUsd != null && riskUsd > equity * s.rules.risk_pct / 100 * 1.1) warnings.push(`Risk at your stop is ${money(riskUsd)} (${riskPct}% of the account). Your rule is ${s.rules.risk_pct}%.`);
    if (positionPct != null && positionPct > s.rules.max_position_pct) warnings.push(`This would put ${positionPct}% of the account in ${sym}. Your rule is ${s.rules.max_position_pct}% in one position.`);
    const nOpen = s.trades.filter((x) => x.status === "open").length;
    if (!openTrade(s, sym) && nOpen >= s.rules.max_positions) warnings.push(`You already have ${nOpen} open positions. Your rule is ${s.rules.max_positions} at a time.`);
    const pe = t.plan?.entry;
    if (t.plan?.source === "randy" && pe != null && ref > pe * 1.01) warnings.push(`This buys ${(((ref - pe) / pe) * 100).toFixed(1)}% above Randy's entry (${money(pe)}). That is chasing it.`);
    return { ok: true, errors, warnings, est: { price, ref, cost, riskUsd, riskPct, positionPct, equity, buyingPower: bp, qtyByRule } };
  }

  // Sell (cash account: only shares you own)
  const tr = openTrade(s, sym);
  if (!tr) return fail(`You don't own any ${sym}, and a cash account can't sell short. To practice a short idea, buy an inverse ETF instead.`);
  const free = tr.qtyOpen - reservedShares(s, sym);
  if (qty > free) return fail(free <= 0 ? `All ${tr.qtyOpen} of your ${sym} shares are already tied up in working sell orders.` : `You can sell ${free} ${sym} shares right now. You hold ${tr.qtyOpen}, and ${tr.qtyOpen - free} are tied up in working sell orders.`);
  if (oco) {
    const xs = cleanPx(oco.stop), xt = cleanPx(oco.target);
    if (xs == null || xt == null) return fail("A stop and target pair needs both prices.");
    if (xs >= price) return fail(`The stop (${money(xs)}) has to be below the current price (${money(price)}).`);
    if (xt <= price) return fail(`The target (${money(xt)}) has to be above the current price (${money(price)}).`);
  }
  const proceeds = r2(qty * ref);
  return { ok: true, errors, warnings, est: { price, ref, cost: proceeds, riskUsd: null, riskPct: null, positionPct: null, equity, buyingPower: bp, qtyByRule: null } };
}

// ── Placing ──────────────────────────────────────────────────────────────────────
function mkOrder(p: Partial<Order> & Pick<Order, "symbol" | "side" | "qty" | "type" | "role">, now: number): Order {
  return { id: uid(), limit: null, stop: null, tif: "day", status: "working", groupId: null, groupKind: null, parentId: null, setupId: null, plan: null, triggered: false,
    createdAt: now, activatedAt: now, filledAt: null, fillPrice: null, closedReason: null, changes: [], ...p };
}

export interface Placed { ok: boolean; error?: string; orders: Order[]; events: Event[]; note: string }
export function placeTicket(s: State, t: Ticket, m: Market | undefined, prices: Record<string, number>, now: number): Placed {
  const chk = checkTicket(s, t, m, prices);
  if (!chk.ok) return { ok: false, error: chk.errors[0], orders: [], events: [], note: "" };
  const sym = String(t.symbol).toUpperCase().trim();
  const tif = t.tif === "gtc" ? "gtc" : "day";
  const made: Order[] = [];
  const plan = t.plan ?? null, setupId = t.setupId ?? null;
  if (t.side === "sell" && t.oco) {
    const g = uid();
    const stopO = mkOrder({ symbol: sym, side: "sell", qty: t.qty, type: "stop", stop: cleanPx(t.oco.stop), tif, role: "stop", groupId: g, groupKind: "oco", plan, setupId }, now);
    const tgtO = mkOrder({ symbol: sym, side: "sell", qty: t.qty, type: "limit", limit: cleanPx(t.oco.target), tif, role: "target", groupId: g, groupKind: "oco", plan, setupId }, now);
    made.push(stopO, tgtO);
    const tr = openTrade(s, sym);
    if (tr && tr.plan && tr.plan.stop == null) tr.plan = { ...tr.plan, stop: cleanPx(t.oco.stop) };
  } else {
    const role: Role = t.side === "buy" ? "entry" : t.type === "stop" || t.type === "stop_limit" ? "stop" : t.type === "limit" ? "target" : "exit";
    const o = mkOrder({ symbol: sym, side: t.side, qty: t.qty, type: t.type, limit: cleanPx(t.limit), stop: cleanPx(t.stop), tif, role, plan, setupId }, now);
    made.push(o);
    if (t.side === "sell" && role === "stop") { const tr = openTrade(s, sym); if (tr && tr.plan == null) tr.plan = { source: "self", stop: o.stop }; else if (tr && tr.plan && tr.plan.stop == null) tr.plan = { ...tr.plan, stop: o.stop }; }
    if (t.side === "buy" && t.exits && (cleanPx(t.exits.stop) != null || cleanPx(t.exits.target) != null)) {
      const g = uid(); o.groupId = g; o.groupKind = "bracket";
      const xs = cleanPx(t.exits.stop), xt = cleanPx(t.exits.target);
      const kids: Order[] = [];
      if (xs != null) kids.push(mkOrder({ symbol: sym, side: "sell", qty: t.qty, type: "stop", stop: xs, tif: "gtc", role: "stop", groupId: g, groupKind: "bracket", parentId: o.id, status: "pending", activatedAt: null, plan, setupId }, now));
      if (xt != null) kids.push(mkOrder({ symbol: sym, side: "sell", qty: t.qty, type: "limit", limit: xt, tif: "gtc", role: "target", groupId: g, groupKind: "bracket", parentId: o.id, status: "pending", activatedAt: null, plan, setupId }, now));
      if (o.plan) o.plan = { ...o.plan, stop: o.plan.stop ?? xs }; else o.plan = { source: "self", stop: xs, targets: xt != null ? [xt] : [] };
      for (const k of kids) k.plan = o.plan;
      made.push(...kids);
    }
  }
  s.orders.push(...made);
  const events: Event[] = [];
  const price = m?.price ?? null;
  // A market order, or a limit that is already marketable, fills now if the market is open.
  if (m?.open && price != null) {
    for (const o of made) {
      if (o.status !== "working") continue;
      let px: number | null = null;
      if (o.type === "market") px = price;
      else if (o.type === "limit" && o.side === "buy" && o.limit != null && price <= o.limit) px = price;
      else if (o.type === "limit" && o.side === "sell" && o.limit != null && price >= o.limit) px = price;
      if (px != null) fillOrder(s, o, px, now, now, events);
    }
  }
  const stillWorking = made.some((o) => o.status === "working" || o.status === "pending");
  const note = !made.some((o) => o.status === "filled") && stillWorking && !m?.open ? "The market is closed. The order is working and will be checked when it opens." : "";
  return { ok: true, orders: made, events, note };
}

// ── Fills ────────────────────────────────────────────────────────────────────────
function cancelLive(s: State, o: Order, reason: string, at: number, events: Event[]) {
  if (!live(o)) return;
  o.status = "canceled"; o.closedReason = reason;
  events.push({ at, symbol: o.symbol, text: `${o.side === "buy" ? "Buy" : "Sell"} ${o.qty} ${o.symbol} (${o.role}) canceled: ${reason}.`, kind: "cancel" });
}

function fillOrder(s: State, o: Order, price: number, at: number, activateKidsAt: number, events: Event[]) {
  price = r2(price);
  const value = r2(o.qty * price);
  if (o.side === "buy" && value > s.cash + 0.005) {
    o.status = "rejected"; o.closedReason = `Not enough cash when it filled at ${money(price)}`;
    events.push({ at, symbol: o.symbol, text: `Buy ${o.qty} ${o.symbol} was rejected: not enough cash at ${money(price)}.`, kind: "reject" });
    for (const k of s.orders) if (k.parentId === o.id) cancelLive(s, k, "the entry did not fill", at, events);
    return;
  }
  const eqBefore = costBasisEquity(s);
  o.status = "filled"; o.fillPrice = price; o.filledAt = at;
  let trade: Trade | null = openTrade(s, o.symbol);
  if (o.side === "buy") {
    s.cash = r2(s.cash - value);
    if (!trade) {
      trade = { id: uid(), symbol: o.symbol, status: "open", openedAt: at, closedAt: null, qtyOpen: o.qty, qtyMax: o.qty, avgEntry: price, soldQty: 0, soldValue: 0, realized: 0,
        plan: o.plan, equityAtOpen: eqBefore, exitKind: null, r: null, flags: { stop_set: null, stop_kept: null, sized_ok: null, entry_ok: null, exit_planned: null }, lesson: null };
      s.trades.push(trade);
    } else {
      trade.avgEntry = Math.round(((trade.avgEntry * trade.qtyOpen + price * o.qty) / (trade.qtyOpen + o.qty)) * 10000) / 10000;
      trade.qtyOpen += o.qty; trade.qtyMax = Math.max(trade.qtyMax, trade.qtyOpen);
    }
    events.push({ at, symbol: o.symbol, text: `Bought ${o.qty} ${o.symbol} at ${money(price)}.`, kind: "fill" });
  } else {
    s.cash = r2(s.cash + value);
    if (trade) {
      trade.realized = r2(trade.realized + (price - trade.avgEntry) * o.qty);
      trade.soldQty += o.qty; trade.soldValue = r2(trade.soldValue + value); trade.qtyOpen -= o.qty;
      const pl = r2((price - trade.avgEntry) * o.qty);
      events.push({ at, symbol: o.symbol, text: `Sold ${o.qty} ${o.symbol} at ${money(price)} (${o.role === "stop" ? "stop" : o.role === "target" ? "target" : "sell"}): ${pl >= 0 ? "+" : ""}${money(pl)}.`, kind: "fill" });
      if (trade.qtyOpen <= 0) {
        trade.qtyOpen = 0; trade.status = "closed"; trade.closedAt = at;
        trade.exitKind = o.role === "stop" ? "stop" : o.role === "target" ? "target" : "manual";
        const stopPx = stopOfTrade(s, trade);
        const risk = stopPx != null ? trade.qtyMax * (trade.avgEntry - stopPx) : 0;
        trade.r = risk > 0 ? Math.round((trade.realized / risk) * 100) / 100 : null;
        trade.flags = computeFlags(s, trade);
      }
    }
  }
  if (trade) s.fills.push({ id: uid(), orderId: o.id, tradeId: trade.id, symbol: o.symbol, side: o.side, qty: o.qty, price, at, role: o.role });
  // Groups: one exit cancels the other; a filled entry starts its exits; the exits start on the next bar.
  if (o.groupId) {
    if (o.role === "entry") for (const k of s.orders) if (k.parentId === o.id && k.status === "pending") { k.status = "working"; k.activatedAt = activateKidsAt; }
    if (o.role === "stop" || o.role === "target" || o.role === "exit") for (const k of s.orders) if (k.groupId === o.groupId && k.id !== o.id && k.role !== "entry") cancelLive(s, k, "the other half of the pair filled", at, events);
  }
}

// ── Discipline flags ────────────────────────────────────────────────────────────
function stopOrdersOf(s: State, t: Trade): Order[] {
  const from = t.openedAt - DAY_MS, to = t.closedAt ?? Number.MAX_SAFE_INTEGER;
  return s.orders.filter((o) => o.symbol === t.symbol && o.side === "sell" && (o.role === "stop" || isStopType(o)) && o.createdAt >= from && o.createdAt <= to && o.status !== "rejected");
}
export function stopOfTrade(s: State, t: Trade): number | null {
  if (t.plan?.stop != null) return t.plan.stop;
  const so = stopOrdersOf(s, t).sort((a, b) => a.createdAt - b.createdAt)[0];
  return so?.stop ?? null;
}
export function computeFlags(s: State, t: Trade): Flags {
  const stops = stopOrdersOf(s, t);
  const stop_set = stops.some((o) => o.createdAt <= t.openedAt + 15 * 60_000);
  const moved = stops.some((o) => o.changes.some((c) => c.field === "stop" && Number(c.to) < Number(c.from)));
  const removed = stops.some((o) => o.status === "canceled" && o.closedReason === "canceled by you" && !stops.some((x) => x !== o && x.createdAt >= o.createdAt && x.status !== "canceled"));
  const stop_kept = stops.length === 0 ? null : !(moved || removed);
  const sp = stopOfTrade(s, t);
  const sized_ok = sp != null && t.equityAtOpen != null && t.equityAtOpen > 0 ? t.qtyMax * (t.avgEntry - sp) <= t.equityAtOpen * s.rules.risk_pct / 100 * 1.1 : null;
  const pe = t.plan?.source === "randy" ? t.plan.entry : null;
  const entry_ok = pe != null ? t.avgEntry <= pe * 1.01 : null;
  const exit_planned = t.status === "closed" ? t.exitKind !== "manual" : null;
  return { stop_set, stop_kept, sized_ok, entry_ok, exit_planned };
}
export const disciplined = (f: Flags) => Object.values(f).every((v) => v !== false);

// ── The simulation across new bars ──────────────────────────────────────────────
function tryFill(o: Order, b: Bar): number | null {
  const L = o.limit, S = o.stop;
  if (o.type === "market") return b.o;
  if (o.type === "limit" && L != null) {
    if (o.side === "buy") return b.l <= L ? Math.min(L, b.o) : null;
    return b.h >= L ? Math.max(L, b.o) : null;
  }
  if (o.type === "stop" && S != null) {
    if (o.side === "sell") return b.l <= S ? Math.min(S, b.o) : null;
    return b.h >= S ? Math.max(S, b.o) : null;
  }
  if (o.type === "stop_limit" && S != null && L != null) {
    if (!o.triggered) {
      const hit = o.side === "sell" ? b.l <= S : b.h >= S;
      if (!hit) return null;
      o.triggered = true;
      const gapped = o.side === "sell" ? b.o <= S : b.o >= S;
      if (!gapped) { return o.side === "sell" ? (L <= S ? S : null) : (L >= S ? S : null); }   // crossed the stop inside the bar: marketable limit fills at the stop
      return limitAfterOpen(o, b, L);
    }
    return limitAfterOpen(o, b, L);
  }
  return null;
}
function limitAfterOpen(o: Order, b: Bar, L: number): number | null {
  if (o.side === "sell") return b.o >= L ? b.o : b.h >= L ? L : null;
  return b.o <= L ? b.o : b.l <= L ? L : null;
}
const rank = (o: Order) => (isStopType(o) ? 0 : 1);   // when one bar touches a stop and a target, the stop is taken first

export function advance(s: State, markets: Record<string, Market>, now: number): Event[] {
  const events: Event[] = [];
  const syms = [...new Set(s.orders.filter(live).map((o) => o.symbol))];
  for (const sym of syms) {
    const m = markets[sym]; if (!m) continue;
    const bars = (m.bars ?? []).slice().sort((a, b) => a.t - b.t);
    const firstDay = (a: number) => { const b = bars.find((x) => x.t >= a); return b ? nyDay(b.t) : null; };
    for (const b of bars) {
      const cands = s.orders.filter((o) => o.symbol === sym && o.status === "working" && (o.activatedAt ?? o.createdAt) <= b.t);
      if (!cands.length) continue;
      for (const o of cands) {
        if (o.tif === "gtc" && b.t > o.createdAt + GTC_DAYS * DAY_MS) { o.status = "expired"; o.closedReason = "good-till-canceled orders last 60 days"; events.push({ at: b.t, symbol: sym, text: `${o.side === "buy" ? "Buy" : "Sell"} ${o.qty} ${sym} expired after 60 days.`, kind: "expire" }); expireKids(s, o, b.t, events); continue; }
        if (o.tif === "day") {
          const vd = firstDay(o.activatedAt ?? o.createdAt);
          if (vd && nyDay(b.t) > vd) { o.status = "expired"; o.closedReason = "day order, ended at the close"; events.push({ at: b.t, symbol: sym, text: `${o.side === "buy" ? "Buy" : "Sell"} ${o.qty} ${sym} (${o.role}) expired at the close.`, kind: "expire" }); expireKids(s, o, b.t, events); }
        }
      }
      const todo = cands.filter((o) => o.status === "working").sort((a, b2) => rank(a) - rank(b2) || a.createdAt - b2.createdAt);
      for (const o of todo) {
        if (o.status !== "working") continue;            // canceled by its pair earlier in this same bar
        const wasTriggered = o.triggered;
        const px = tryFill(o, b);
        if (!wasTriggered && o.triggered && px == null) events.push({ at: b.t, symbol: sym, text: `${o.symbol} stop-limit triggered at ${money(o.stop as number)}; its limit is ${money(o.limit as number)}.`, kind: "trigger" });
        if (px != null) fillOrder(s, o, px, b.t, b.t + BAR_MS, events);
      }
    }
    // Day orders whose session has ended with nothing more to look at
    for (const o of s.orders) {
      if (o.symbol !== sym || o.status !== "working" || o.tif !== "day") continue;
      const a = o.activatedAt ?? o.createdAt;
      const vd = firstDay(a);
      const ended = m.sessionEnd != null && now >= m.sessionEnd && a < m.sessionEnd && (vd ? vd === nyDay(m.sessionEnd - 1) : nyDay(a) === nyDay(m.sessionEnd - 1));
      if (ended) { o.status = "expired"; o.closedReason = "day order, ended at the close"; events.push({ at: m.sessionEnd as number, symbol: sym, text: `${o.side === "buy" ? "Buy" : "Sell"} ${o.qty} ${sym} (${o.role}) expired at the close.`, kind: "expire" }); expireKids(s, o, m.sessionEnd as number, events); }
    }
  }
  return events.sort((a, b) => a.at - b.at);
}
function expireKids(s: State, parent: Order, at: number, events: Event[]) {
  if (parent.role === "entry" && parent.groupId) for (const k of s.orders) if (k.parentId === parent.id) cancelLive(s, k, "the entry did not fill", at, events);
}

// ── Changing and canceling ──────────────────────────────────────────────────────
export function cancelOrder(s: State, id: string, now: number): { ok: boolean; error?: string; events: Event[] } {
  const o = s.orders.find((x) => x.id === id);
  if (!o) return { ok: false, error: "That order isn't there.", events: [] };
  if (!live(o)) return { ok: false, error: "That order is already done, so there's nothing to cancel.", events: [] };
  const events: Event[] = [];
  const set = o.groupId ? s.orders.filter((x) => x.groupId === o.groupId && live(x)) : [o];
  for (const x of set) cancelLive(s, x, "canceled by you", now, events);
  return { ok: true, events };
}
export function changeOrder(s: State, id: string, patch: { limit?: unknown; stop?: unknown; qty?: unknown; tif?: unknown }, m: Market | undefined, now: number): { ok: boolean; error?: string } {
  const o = s.orders.find((x) => x.id === id);
  if (!o) return { ok: false, error: "That order isn't there." };
  if (!live(o)) return { ok: false, error: "That order is already done, so it can't be changed." };
  const price = m?.price ?? null;
  const next = { limit: o.limit, stop: o.stop, qty: o.qty, tif: o.tif };
  if (patch.limit !== undefined) { if (o.type !== "limit" && o.type !== "stop_limit") return { ok: false, error: "This order has no limit price to change." }; const v = cleanPx(patch.limit); if (v == null) return { ok: false, error: "Type a limit price." }; next.limit = v; }
  if (patch.stop !== undefined) { if (o.type !== "stop" && o.type !== "stop_limit") return { ok: false, error: "This order has no stop price to change." }; const v = cleanPx(patch.stop); if (v == null) return { ok: false, error: "Type a stop price." }; next.stop = v; }
  if (patch.qty !== undefined) { const q = Number(patch.qty); if (!Number.isInteger(q) || q < 1) return { ok: false, error: "Quantity must be a whole number of shares." }; next.qty = q; }
  if (patch.tif !== undefined) next.tif = patch.tif === "gtc" ? "gtc" : "day";
  if (price != null && next.stop != null && (next.stop !== o.stop)) {
    if (o.side === "sell" && next.stop >= price) return { ok: false, error: `A sell stop has to be below the current price (${money(price)}).` };
    if (o.side === "buy" && next.stop <= price) return { ok: false, error: `A buy stop has to be above the current price (${money(price)}).` };
  }
  if (next.qty !== o.qty) {
    if (o.side === "sell") { const tr = openTrade(s, o.symbol); const free = (tr?.qtyOpen ?? 0) - reservedShares(s, o.symbol, o); if (o.status === "working" && next.qty > free) return { ok: false, error: `You can have at most ${free} ${o.symbol} shares in this order.` }; }
    else { const need = next.qty * (next.limit ?? next.stop ?? price ?? 0); const bp = s.cash - reservedCash(s, price != null ? { [o.symbol]: price } : {}, o.id); if (o.status === "working" && need > bp + 0.005) return { ok: false, error: `Not enough buying power for ${next.qty} shares (you have ${money(Math.max(bp, 0))} available).` }; }
  }
  if (next.limit !== o.limit && next.limit != null && o.status === "working" && o.side === "buy") { const need = o.qty * next.limit; const bp = s.cash - reservedCash(s, price != null ? { [o.symbol]: price } : {}, o.id); if (need > bp + 0.005) return { ok: false, error: `Not enough buying power at ${money(next.limit)} (you have ${money(Math.max(bp, 0))} available).` }; }
  const log = (field: Change["field"], from: Change["from"], to: Change["to"]) => { if (from !== to) o.changes.push({ at: now, field, from, to }); };
  log("limit", o.limit, next.limit); log("stop", o.stop, next.stop); log("qty", o.qty, next.qty); log("tif", o.tif, next.tif);
  o.limit = next.limit; o.stop = next.stop; o.qty = next.qty; o.tif = next.tif as "day" | "gtc";
  if (o.role === "entry" && o.groupId) for (const k of s.orders) if (k.parentId === o.id && live(k) && next.qty !== k.qty) { k.changes.push({ at: now, field: "qty", from: k.qty, to: next.qty }); k.qty = next.qty; }
  // A stop moved on a trade that has no stop figure yet becomes that trade's stop; if it was already set, the plan's stop stays as originally placed.
  return { ok: true };
}

// ── Summary and statistics ──────────────────────────────────────────────────────
export interface PositionRow { symbol: string; qty: number; avg: number; price: number | null; value: number; unrealized: number; unrealizedPct: number | null; stop: number | null; riskUsd: number | null; protectedQty: number; unprotected: number; pctOfEquity: number | null; tradeId: string; openedAt: number; plan: Plan | null }
export function summary(s: State, prices: Record<string, number>) {
  const equity = equityOf(s, prices);
  const positions: PositionRow[] = [];
  let unreal = 0, openRisk = 0;
  for (const t of s.trades) {
    if (t.status !== "open") continue;
    const p = prices[t.symbol] ?? null, px = p ?? t.avgEntry;
    const value = r2(t.qtyOpen * px), un = r2((px - t.avgEntry) * t.qtyOpen); unreal += un;
    const ws = workingStop(s, t.symbol), stop = ws ?? stopOfTrade(s, t);
    const prot = Math.min(protectedQty(s, t.symbol), t.qtyOpen);
    const riskUsd = ws != null ? r2(Math.max(0, (px - ws)) * prot) : null;
    if (riskUsd != null) openRisk += riskUsd;
    positions.push({ symbol: t.symbol, qty: t.qtyOpen, avg: t.avgEntry, price: p, value, unrealized: un, unrealizedPct: t.avgEntry > 0 ? Math.round(((px - t.avgEntry) / t.avgEntry) * 1000) / 10 : null, stop, riskUsd,
      protectedQty: prot, unprotected: t.qtyOpen - prot, pctOfEquity: equity > 0 ? Math.round((value / equity) * 1000) / 10 : null, tradeId: t.id, openedAt: t.openedAt, plan: t.plan });
  }
  const reserved = reservedCash(s, prices);
  const realized = r2(s.trades.reduce((a, t) => a + t.realized, 0));
  return { equity, cash: s.cash, buyingPower: r2(s.cash - reserved), reserved, positions, unrealized: r2(unreal), realized, openRisk: r2(openRisk), openRiskPct: equity > 0 ? Math.round((openRisk / equity) * 1000) / 10 : null,
    sinceStart: r2(equity - s.startCash), sinceStartPct: s.startCash > 0 ? Math.round(((equity - s.startCash) / s.startCash) * 1000) / 10 : null };
}

export interface GradCheck { key: string; label: string; have: string; need: string; ok: boolean }
export function stats(s: State, snaps: { day: string; equity: number }[]) {
  const closed = s.trades.filter((t) => t.status === "closed");
  const wins = closed.filter((t) => t.realized > 0), losses = closed.filter((t) => t.realized < 0);
  const avgWin = wins.length ? r2(wins.reduce((a, t) => a + t.realized, 0) / wins.length) : null;
  const avgLoss = losses.length ? r2(Math.abs(losses.reduce((a, t) => a + t.realized, 0)) / losses.length) : null;
  const rs = closed.map((t) => t.r).filter((x): x is number => x != null);
  const avgR = rs.length ? Math.round((rs.reduce((a, b) => a + b, 0) / rs.length) * 100) / 100 : null;
  const good = closed.filter((t) => disciplined(t.flags)).length;
  const rate = (k: keyof Flags) => { const v = closed.map((t) => t.flags[k]).filter((x) => x != null); return v.length ? Math.round((v.filter(Boolean).length / v.length) * 100) : null; };
  let peak = s.startCash, dd = 0;
  for (const p of [...snaps].sort((a, b) => a.day.localeCompare(b.day))) { peak = Math.max(peak, p.equity); dd = Math.max(dd, peak > 0 ? ((peak - p.equity) / peak) * 100 : 0); }
  const g = s.rules.grad;
  const disc = closed.length ? Math.round((good / closed.length) * 100) : null;
  const ddv = Math.round(dd * 10) / 10;
  const checks: GradCheck[] = [
    { key: "trades", label: "Closed practice trades", have: String(closed.length), need: `${g.trades} or more`, ok: closed.length >= g.trades },
    { key: "discipline", label: "Trades that followed your own rules", have: disc == null ? "none yet" : disc + "%", need: `${g.discipline}% or more`, ok: disc != null && closed.length > 0 && disc >= g.discipline },
    { key: "avg_r", label: "Average result, in multiples of what you risked", have: avgR == null ? "none yet" : (avgR > 0 ? "+" : "") + avgR + "R", need: `above ${g.avg_r}R`, ok: avgR != null && avgR > g.avg_r },
    { key: "drawdown", label: "Biggest fall from the account's high", have: ddv + "%", need: `${g.max_dd_pct}% or less`, ok: closed.length > 0 && ddv <= g.max_dd_pct },
  ];
  return {
    closed: closed.length, wins: wins.length, losses: losses.length, winRate: closed.length ? Math.round((wins.length / closed.length) * 100) : null,
    avgWin, avgLoss, payoff: avgWin != null && avgLoss ? Math.round((avgWin / avgLoss) * 100) / 100 : null, avgR, totalRealized: r2(closed.reduce((a, t) => a + t.realized, 0)),
    discipline: disc, flagRates: { stop_set: rate("stop_set"), stop_kept: rate("stop_kept"), sized_ok: rate("sized_ok"), entry_ok: rate("entry_ok"), exit_planned: rate("exit_planned") },
    maxDrawdownPct: ddv, graduation: { checks, ready: checks.every((c) => c.ok) },
  };
}

// Plain sentences for the lessons screen: what the plan said and what happened.
export function tradeFacts(s: State, t: Trade): string[] {
  const out: string[] = [];
  const pl = t.plan;
  const sp = stopOfTrade(s, t);
  out.push(`Bought ${t.qtyMax} ${t.symbol} at ${money(t.avgEntry)}${pl?.source === "randy" && pl.entry != null ? `. Randy's entry was ${money(pl.entry)}${t.avgEntry > pl.entry ? ` (you paid ${(((t.avgEntry - pl.entry) / pl.entry) * 100).toFixed(1)}% more)` : ""}.` : "."}`);
  if (sp != null) { const risk = r2(t.qtyMax * (t.avgEntry - sp)); out.push(`Stop ${money(sp)}: risking ${money(risk)}${t.equityAtOpen ? ` (${((risk / t.equityAtOpen) * 100).toFixed(1)}% of the account; your rule is ${s.rules.risk_pct}%)` : ""}.`); }
  else out.push("No stop was set on this trade.");
  if (t.status === "closed") {
    const exit = t.soldQty ? r2(t.soldValue / t.soldQty) : null;
    out.push(`${t.exitKind === "stop" ? "The stop was hit" : t.exitKind === "target" ? "The target was hit" : "You sold it yourself"}${exit != null ? ` at about ${money(exit)}` : ""}: ${t.realized >= 0 ? "+" : ""}${money(t.realized)}${t.r != null ? ` (${t.r > 0 ? "+" : ""}${t.r}R)` : ""}.`);
    const f = t.flags, misses: string[] = [];
    if (f.stop_set === false) misses.push("no stop was set when you entered");
    if (f.stop_kept === false) misses.push("the stop was moved down or removed");
    if (f.sized_ok === false) misses.push("the size was bigger than your risk rule");
    if (f.entry_ok === false) misses.push("you paid more than 1% above Randy's entry");
    if (f.exit_planned === false) misses.push("you exited by hand instead of at the stop or target");
    out.push(misses.length ? `Where it left your plan: ${misses.join("; ")}.` : "You followed your own rules on this one.");
  }
  return out;
}
