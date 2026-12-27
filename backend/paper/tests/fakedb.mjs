import { randomUUID } from "node:crypto";
const PK = { paper_accounts: ["owner"], paper_tsp: ["owner"], paper_snapshots: ["owner", "day"] };
export function makeDb() {
  const tables = {};
  const T = (n) => (tables[n] ??= []);
  const key = (n, r) => (PK[n] || ["id"]).map((k) => r[k]).join("|");
  const defaults = (n, r) => {
    const now = new Date().toISOString();
    if (n === "paper_accounts") return { start_cash: 30000, cash: 30000, started_at: now, spy_start: null, rules: {}, updated_at: now, ...r };
    if (n === "paper_orders") return { id: randomUUID(), status: "working", tif: "day", triggered: false, created_at: now, changes: [], ...r };
    if (n === "paper_trades") return { id: randomUUID(), status: "open", flags: {}, ...r };
    if (n === "paper_fills" || n === "paper_tsp_moves") return { id: randomUUID(), ...(n === "paper_tsp_moves" ? { requested_at: now, status: "pending" } : {}), ...r };
    return { ...r };
  };
  class Q {
    constructor(n) { this.n = n; this.f = []; this.op = "select"; this.ord = null; this.lim = null; this.rows = null; this.patch = null; this.retSel = false; this.one = null; }
    select() { if (this.op !== "select") this.retSel = true; return this; }
    insert(r) { this.op = "insert"; this.rows = Array.isArray(r) ? r : [r]; return this; }
    upsert(r) { this.op = "upsert"; this.rows = Array.isArray(r) ? r : [r]; return this; }
    update(p) { this.op = "update"; this.patch = p; return this; }
    delete() { this.op = "delete"; return this; }
    eq(k, v) { this.f.push([k, v]); return this; }
    order(k, o) { this.ord = [k, o?.ascending !== false]; return this; }
    limit(n) { this.lim = n; return this; }
    maybeSingle() { this.one = "maybe"; return this; }
    single() { this.one = "single"; return this; }
    match(r) { return this.f.every(([k, v]) => String(r[k]) === String(v)); }
    run() {
      const t = T(this.n);
      let out = [];
      if (this.op === "insert") { for (const r of this.rows) { const d = defaults(this.n, r); if ((PK[this.n] || ["id"]).length && t.some((x) => key(this.n, x) === key(this.n, d))) return { data: null, error: { message: "duplicate key" } }; t.push(d); out.push(d); } }
      else if (this.op === "upsert") { for (const r of this.rows) { const i = t.findIndex((x) => key(this.n, x) === key(this.n, r)); if (i >= 0) { t[i] = { ...t[i], ...r }; out.push(t[i]); } else { const d = defaults(this.n, r); t.push(d); out.push(d); } } }
      else if (this.op === "update") { for (const r of t) if (this.match(r)) { Object.assign(r, this.patch); out.push(r); } }
      else if (this.op === "delete") { const keep = t.filter((r) => !this.match(r)); out = t.filter((r) => this.match(r)); tables[this.n] = keep; }
      else { out = t.filter((r) => this.match(r)); if (this.ord) { const [k, asc] = this.ord; out = [...out].sort((a, b) => (a[k] > b[k] ? 1 : a[k] < b[k] ? -1 : 0) * (asc ? 1 : -1)); } if (this.lim != null) out = out.slice(0, this.lim); }
      out = out.map((r) => JSON.parse(JSON.stringify(r)));
      if (this.one) { if (this.one === "single" && out.length !== 1) return { data: null, error: { message: "no single row" } }; return { data: out[0] ?? null, error: null }; }
      return { data: out, error: null };
    }
    then(res, rej) { try { res(this.run()); } catch (e) { rej ? rej(e) : (() => { throw e; })(); } }
  }
  return { from: (n) => new Q(n), tables };
}
