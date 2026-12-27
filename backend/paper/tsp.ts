// ============================================================
// STUDIO STRONG — paper TSP sleeve (v1.0, Dec 26 2026)
// ============================================================
// A second fictional portfolio of the five Thrift Savings Plan funds, beside the stocks-and-ETFs account.
// The TSP's own site can't be read by this page, so the funds are followed through stand-ins:
//   C = S&P 500 total return index (^SP500TR)      S = Vanguard Extended Market ETF (VXF)      I = iShares MSCI EAFE ETF (EFA)
//   F = iShares Core US Aggregate Bond ETF (AGG)   G = no market price: a fixed yearly rate, set by the player (default 4%)
// Stand-ins use dividend-adjusted closes, so they behave like the real funds, which reinvest. They are close, not exact.
//
// Rules copied from the real plan (check tsp.gov before relying on them):
//   - A move is a new split of the whole balance, priced at the day's closing share price.
//   - A request made before noon Eastern on a business day is priced that day; later ones the next business day.
//   - Two moves a month can go anywhere. After that, money can only move INTO the G Fund.
// The balance is not stored: it is worked out from the starting split, the moves and the prices every time, so a revised
// dividend adjustment can never make the balance drift.
// ============================================================

export const FUNDS = ["G", "F", "C", "S", "I"] as const;
export type Fund = (typeof FUNDS)[number];
export type Alloc = Record<Fund, number>;
export type DayPrices = Record<string, Alloc>;
export const PROXY: Record<Exclude<Fund, "G">, string> = { F: "AGG", C: "^SP500TR", S: "VXF", I: "EFA" };
export const FUND_NAMES: Record<Fund, string> = { G: "Government Securities", F: "Fixed Income Index", C: "Common Stock Index (S&P 500)", S: "Small Cap Stock Index", I: "International Stock Index" };
export const FREE_MOVES_PER_MONTH = 2;

export interface Move { id: string; requestedAt: number; effectiveDay: string; from: Alloc | null; to: Alloc; note: string; status: "pending" | "done" | "rejected"; valueAtMove: number | null; reason: string | null }
export interface TspSetup { base: number; startedDay: string; initialAlloc: Alloc; gRate: number }

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const zero = (): Alloc => ({ G: 0, F: 0, C: 0, S: 0, I: 0 });
const dayNum = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000;
const addDays = (d: string, n: number) => new Date((dayNum(d) + n) * 86_400_000).toISOString().slice(0, 10);

// A split of the balance, in percent. Each fund 0 to 100, the total 100 (within half a point); returned to exactly 100.
export function cleanAlloc(x: unknown): Alloc | null {
  if (!x || typeof x !== "object") return null;
  const a = zero(); let sum = 0;
  for (const f of FUNDS) { const v = Number((x as Record<string, unknown>)[f] ?? 0); if (!Number.isFinite(v) || v < 0 || v > 100) return null; a[f] = r1(v); sum += a[f]; }
  if (Math.abs(sum - 100) > 0.5) return null;
  const big = FUNDS.reduce((m, f) => (a[f] > a[m] ? f : m), "G" as Fund);
  a[big] = r1(a[big] + (100 - sum));
  return a;
}

// G Fund stand-in: starts at 100 on the starting day and grows at the yearly rate, a little each calendar day.
export const gPrice = (day: string, startDay: string, ratePct: number) => 100 * Math.pow(1 + ratePct / 100, (dayNum(day) - dayNum(startDay)) / 365);

// Joins the four stand-in series into one price per fund per day, for days that all four have. G is added from the rate.
export function buildPrices(daily: Record<Exclude<Fund, "G">, Record<string, number>>, startDay: string, gRate: number): DayPrices {
  const out: DayPrices = {};
  const days = Object.keys(daily.C).filter((d) => d >= startDay && daily.F[d] != null && daily.S[d] != null && daily.I[d] != null).sort();
  for (const d of days) out[d] = { G: gPrice(d, startDay, gRate), F: daily.F[d], C: daily.C[d], S: daily.S[d], I: daily.I[d] };
  return out;
}

// The business day a move requested at `ms` is priced on: today if it's before noon Eastern on a weekday, otherwise the next weekday.
// (Holidays aren't known here; a move aimed at one is priced on the next day that has a price.)
export function effectiveDayFor(ms: number): string {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", hour12: false }).formatToParts(new Date(ms));
  const wd = p.find((x) => x.type === "weekday")?.value ?? "Mon", hr = Number(p.find((x) => x.type === "hour")?.value) % 24;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(ms));
  const weekend = wd === "Sat" || wd === "Sun";
  let d = !weekend && hr < 12 ? today : addDays(today, 1);
  for (let i = 0; i < 4; i++) { const w = new Date(dayNum(d) * 86_400_000).getUTCDay(); if (w === 0 || w === 6) d = addDays(d, 1); else break; }
  return d;
}

const valueOn = (u: Alloc, p: Alloc) => FUNDS.reduce((a, f) => a + u[f] * p[f], 0);
const allocOf = (u: Alloc, p: Alloc): Alloc => { const v = valueOn(u, p); const a = zero(); if (v > 0) for (const f of FUNDS) a[f] = r1((u[f] * p[f] / v) * 100); return a; };

export interface Point { day: string; value: number; hold: number }
export interface Replay { setup: TspSetup; moves: Move[]; units: Alloc; points: Point[]; lastDay: string | null; value: number | null; hold: number | null; alloc: Alloc | null; fundValues: Alloc | null; movesThisMonth: number; fundSince: Alloc | null }

export function replay(setup: TspSetup, movesIn: Move[], prices: DayPrices, nowDay: string): Replay {
  const days = Object.keys(prices).filter((d) => d >= setup.startedDay).sort();
  const moves = movesIn.map((m) => ({ ...m, to: { ...m.to }, from: m.from ? { ...m.from } : null }));
  const queue = moves.filter((m) => m.status !== "rejected").sort((a, b) => a.requestedAt - b.requestedAt);
  const p0 = days.length ? prices[days[0]] : null;
  const units = zero();
  if (p0) for (const f of FUNDS) units[f] = (setup.base * setup.initialAlloc[f] / 100) / p0[f];
  const init = { ...units };
  const points: Point[] = [];
  const doneInMonth: Record<string, number> = {};
  let qi = 0;
  for (const d of days) {
    const p = prices[d];
    while (qi < queue.length && queue[qi].effectiveDay <= d) {
      const m = queue[qi++];
      const cur = allocOf(units, p), month = d.slice(0, 7);
      if ((doneInMonth[month] ?? 0) >= FREE_MOVES_PER_MONTH) {
        const bad = FUNDS.find((f) => f !== "G" && m.to[f] > cur[f] + 0.05);
        if (bad) { m.status = "rejected"; m.reason = `The TSP allows ${FREE_MOVES_PER_MONTH} moves a month between any funds. After that, money can only move into the G Fund. This one adds to ${bad}.`; m.effectiveDay = d; continue; }
      }
      const v = valueOn(units, p);
      m.from = cur; m.valueAtMove = r2(v); m.status = "done"; m.reason = null; m.effectiveDay = d;
      for (const f of FUNDS) units[f] = (v * m.to[f] / 100) / p[f];
      doneInMonth[month] = (doneInMonth[month] ?? 0) + 1;
    }
    points.push({ day: d, value: r2(valueOn(units, p)), hold: r2(valueOn(init, p)) });
  }
  const last = days.length ? days[days.length - 1] : null, pl = last ? prices[last] : null;
  const fundSince = pl && p0 ? (() => { const a = zero(); for (const f of FUNDS) a[f] = r1((pl[f] / p0[f] - 1) * 100); return a; })() : null;
  return {
    setup, moves, units, points, lastDay: last, value: points.length ? points[points.length - 1].value : null, hold: points.length ? points[points.length - 1].hold : null,
    alloc: pl ? allocOf(units, pl) : null, fundValues: pl ? (() => { const a = zero(); for (const f of FUNDS) a[f] = r2(units[f] * pl[f]); return a; })() : null,
    movesThisMonth: doneInMonth[nowDay.slice(0, 7)] ?? 0, fundSince,
  };
}

// What the page needs to know before it lets a move through: the request's own checks. The month rule is applied when the move is priced.
export function checkMove(to: unknown, current: Alloc | null, movesThisMonth: number): { ok: boolean; error?: string; alloc?: Alloc; warning?: string } {
  const a = cleanAlloc(to);
  if (!a) return { ok: false, error: "The five percentages have to add up to 100." };
  if (current && FUNDS.every((f) => Math.abs(a[f] - current[f]) < 0.05)) return { ok: false, error: "That's the split you already have." };
  let warning: string | undefined;
  if (current && movesThisMonth >= FREE_MOVES_PER_MONTH) {
    const bad = FUNDS.find((f) => f !== "G" && a[f] > current[f] + 0.05);
    if (bad) return { ok: false, error: `You've used your ${FREE_MOVES_PER_MONTH} moves for this month. Until next month money can only move into the G Fund, and this adds to ${bad}.` };
    warning = "This is a move into the G Fund only, which the TSP still allows after two moves.";
  }
  return { ok: true, alloc: a, warning };
}
