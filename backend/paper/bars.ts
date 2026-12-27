// ============================================================
// Yahoo prices for the paper trading function (no Deno-only calls, so it can be unit tested).
// Two shapes, both from Yahoo's public chart endpoint:
//   5-minute bars (open, high, low, close) for stocks and ETFs: what the order engine checks fills against
//   daily adjusted closes (dividends included) for the stand-ins of the five TSP funds
// A symbol that doesn't answer is simply left out; the engine then leaves its orders as they are.
// ============================================================
import type { Bar, Market } from "./engine.ts";

type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
const DAY_MS = 86_400_000;
const nyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
export const nyDayOf = (ms: number) => nyFmt.format(new Date(ms));

interface ChartMeta { regularMarketPrice?: number; regularMarketTime?: number; regularMarketChangePercent?: number; instrumentType?: string; longName?: string; shortName?: string; currentTradingPeriod?: { regular?: { start?: number; end?: number } } }
interface ChartResult { meta?: ChartMeta; timestamp?: number[]; indicators?: { quote?: Array<{ open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[] }>; adjclose?: Array<{ adjclose?: (number | null)[] }> } }

export interface Quote extends Market { symbol: string; changePct: number | null; asOf: number | null }

export function parseBars(body: unknown, symbol: string, now: number): Quote | null {
  const r = ((body as { chart?: { result?: ChartResult[] } })?.chart?.result ?? [])[0];
  if (!r || !r.meta) return null;
  const q = r.indicators?.quote?.[0];
  const ts = r.timestamp ?? [];
  const bars: Bar[] = [];
  if (q) for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if (o == null || h == null || l == null || c == null || !(o > 0) || !(h > 0) || !(l > 0) || !(c > 0)) continue;
    bars.push({ t: ts[i] * 1000, o, h, l, c });
  }
  const reg = r.meta.currentTradingPeriod?.regular;
  const start = reg?.start != null ? reg.start * 1000 : null, end = reg?.end != null ? reg.end * 1000 : null;
  const price = typeof r.meta.regularMarketPrice === "number" && r.meta.regularMarketPrice > 0 ? r.meta.regularMarketPrice : (bars.length ? bars[bars.length - 1].c : null);
  return {
    symbol, price, bars, open: start != null && end != null && now >= start && now < end, sessionEnd: end,
    kind: r.meta.instrumentType ?? null, name: r.meta.longName ?? r.meta.shortName ?? null,
    changePct: typeof r.meta.regularMarketChangePercent === "number" ? Math.round(r.meta.regularMarketChangePercent * 100) / 100 : null,
    asOf: r.meta.regularMarketTime != null ? r.meta.regularMarketTime * 1000 : null,
  };
}

const memory = new Map<string, { at: number; q: Quote | null }>();
const TTL_MS = 20_000;
export const forgetBars = () => memory.clear();

// One 5-minute chart per symbol, from `fromMs` (clamped to the last 58 days, the most Yahoo keeps at this size) up to now.
export async function fetchMarket(symbol: string, fromMs: number, now: number, fetchFn: FetchLike = fetch as unknown as FetchLike): Promise<Quote | null> {
  const from = Math.max(fromMs, now - 58 * DAY_MS);
  const p1 = Math.floor((Math.floor(from / 60_000) * 60_000) / 1000);
  const key = symbol + "|" + Math.floor(p1 / 300);
  const hit = memory.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.q;
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${p1}&period2=${Math.floor(now / 1000) + 3600}&interval=5m&includePrePost=false`;
    const res = await fetchFn(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(7000) });
    if (!res.ok) return null;
    const q = parseBars(await res.json(), symbol, now);
    memory.set(key, { at: now, q });
    return q;
  } catch (e) { console.error("paper bars", symbol, (e as Error).message); return null; }
}

export async function fetchMarkets(wants: Record<string, number>, now: number, fetchFn?: FetchLike): Promise<Record<string, Quote>> {
  const out: Record<string, Quote> = {};
  await Promise.all(Object.entries(wants).map(async ([sym, from]) => { const q = await fetchMarket(sym, from, now, fetchFn); if (q) out[sym] = q; }));
  return out;
}

// ── Daily adjusted closes, for the TSP stand-ins ───────────────────────────────
// Returns { 'YYYY-MM-DD': adjusted close } for finished days only. Today's bar is left out until about half an hour after the close, because a
// TSP share price is the day's final one.
export function parseDaily(body: unknown, now: number): Record<string, number> {
  const r = ((body as { chart?: { result?: ChartResult[] } })?.chart?.result ?? [])[0];
  const out: Record<string, number> = {};
  if (!r) return out;
  const ts = r.timestamp ?? [];
  const adj = r.indicators?.adjclose?.[0]?.adjclose ?? r.indicators?.quote?.[0]?.close ?? [];
  const today = nyDayOf(now);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", hour12: false }).formatToParts(new Date(now));
  const mins = (Number(parts.find((p) => p.type === "hour")?.value) % 24) * 60 + Number(parts.find((p) => p.type === "minute")?.value);
  const todayDone = mins >= 16 * 60 + 30;
  for (let i = 0; i < ts.length; i++) {
    const v = adj[i];
    if (v == null || !(v > 0)) continue;
    const d = nyDayOf(ts[i] * 1000);
    if (d === today && !todayDone) continue;
    out[d] = v;
  }
  return out;
}
export async function fetchDaily(symbol: string, fromMs: number, now: number, fetchFn: FetchLike = fetch as unknown as FetchLike): Promise<Record<string, number>> {
  try {
    const p1 = Math.floor((fromMs - 7 * DAY_MS) / 1000);
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${p1}&period2=${Math.floor(now / 1000) + 3600}&interval=1d&includeAdjustedClose=true`;
    const res = await fetchFn(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(7000) });
    if (!res.ok) return {};
    return parseDaily(await res.json(), now);
  } catch (e) { console.error("paper daily", symbol, (e as Error).message); return {}; }
}
