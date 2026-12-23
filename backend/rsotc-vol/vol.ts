// ============================================================
// Realized volatility for the rsotc-vol function (pure: no Deno or database calls, so it can be unit tested).
// "Realized" volatility is how much a stock has actually been moving: the spread of its daily moves over the last N trading days, scaled to a
// year (x sqrt of 252 trading days). Act sets it beside the implied volatility (IV) Dave types from his option chain.
// Daily closes come from the same Yahoo "spark" lookup the other Act functions use, asked for 3 months of 1-day bars.
// ============================================================

export type Vol = {
  rv20: number | null;   // % a year, last 20 trading days (null when there are fewer than 21 closes or a bar looks like a split)
  rv60: number | null;   // % a year, last 60 trading days
  closes: number;        // how many daily closes were used
  asof: string | null;   // exchange date of the newest close, YYYY-MM-DD
  last: number | null;   // that close
};

type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

// Plain US stocks and ETFs only: 1 to 5 capital letters. Futures, indexes ($VIX, /ZW) and anything odd are left out.
const PLAIN = /^[A-Z]{1,5}$/;
export function cleanTickers(x: unknown): string[] {
  const list = Array.isArray(x) ? x : [];
  const out: string[] = [];
  for (const v of list) {
    const t = String(v ?? "").trim().toUpperCase();
    if (PLAIN.test(t) && !out.includes(t)) out.push(t);
    if (out.length >= 20) break;
  }
  return out;
}

// Sample standard deviation of the last n daily log moves, x sqrt(252), in percent with one decimal.
// Yahoo's closes are already adjusted for splits, so this is only a guard against a bad bar: a single move of -50% or +100% or more inside the
// window gives no number rather than a wrong one.
export function realizedVol(closes: number[], n: number): number | null {
  if (closes.length < n + 1) return null;
  const c = closes.slice(-(n + 1));
  const r: number[] = [];
  for (let i = 1; i < c.length; i++) {
    const m = Math.log(c[i] / c[i - 1]);
    if (!isFinite(m) || Math.abs(m) > 0.7) return null;
    r.push(m);
  }
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const v = r.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (r.length - 1);
  return Math.round(Math.sqrt(v) * Math.sqrt(252) * 1000) / 10;
}

type SparkBody = { spark?: { result?: Array<{ symbol: string; response?: Array<{ meta?: { gmtoffset?: number }; timestamp?: number[]; indicators?: { quote?: Array<{ close?: Array<number | null> }> } }> }> } };

// One symbol's answer -> its volatility, or null when Yahoo gave no usable closes.
export function volOf(r: NonNullable<NonNullable<SparkBody["spark"]>["result"]>[number]): Vol | null {
  const resp = r.response?.[0];
  const close = resp?.indicators?.quote?.[0]?.close;
  if (!resp || !Array.isArray(close)) return null;
  const ts = resp.timestamp ?? [];
  const closes: number[] = [];
  let lastTs: number | null = null;
  close.forEach((c, i) => { if (typeof c === "number" && isFinite(c) && c > 0) { closes.push(c); lastTs = ts[i] ?? lastTs; } });   // today's unfinished bar comes back null and is skipped
  if (closes.length < 2) return null;
  const off = typeof resp.meta?.gmtoffset === "number" ? resp.meta.gmtoffset : 0;
  const asof = lastTs != null ? new Date((lastTs + off) * 1000).toISOString().slice(0, 10) : null;
  const rv20 = realizedVol(closes, 20), rv60 = realizedVol(closes, 60);
  if (rv20 == null && rv60 == null) return null;
  return { rv20, rv60, closes: closes.length, asof, last: Math.round(closes[closes.length - 1] * 100) / 100 };
}

// One call per 15 symbols, in parallel, each given 6 seconds. A symbol that doesn't answer is simply left out.
export async function fetchVols(tickers: string[], fetchFn: FetchLike = fetch as unknown as FetchLike): Promise<Record<string, Vol>> {
  const chunks: string[][] = [];
  for (let i = 0; i < tickers.length; i += 15) chunks.push(tickers.slice(i, i + 15));
  const out: Record<string, Vol> = {};
  await Promise.all(chunks.map(async (chunk) => {
    try {
      const url = "https://query1.finance.yahoo.com/v7/finance/spark?range=3mo&interval=1d&symbols=" + encodeURIComponent(chunk.join(","));
      const res = await fetchFn(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(6000) });
      if (!res.ok) return;
      const body = await res.json() as SparkBody;
      for (const r of body?.spark?.result ?? []) {
        if (!chunk.includes(r.symbol)) continue;
        const v = volOf(r);
        if (v) out[r.symbol] = v;
      }
    } catch (e) { console.error("vol", (e as Error).message); }
  }));
  return out;
}

// Daily closes change once a day, so an answer is kept for 6 hours; a symbol with no answer is not asked again for 5 minutes.
const memory = new Map<string, { at: number; vol: Vol | null }>();
const OK_MS = 6 * 3600_000, MISS_MS = 5 * 60_000;
export async function volsFor(tickers: string[], now = Date.now(), fetchFn?: FetchLike): Promise<Record<string, Vol>> {
  const want = cleanTickers(tickers);
  const stale = want.filter((t) => { const m = memory.get(t); return !m || now - m.at >= (m.vol ? OK_MS : MISS_MS); });
  if (stale.length) {
    const got = await fetchVols(stale, fetchFn);
    for (const t of stale) memory.set(t, { at: now, vol: got[t] ?? null });
  }
  const out: Record<string, Vol> = {};
  for (const t of want) { const m = memory.get(t); if (m?.vol) out[t] = m.vol; }
  return out;
}
export const forgetVols = () => memory.clear();
