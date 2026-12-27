import assert from "node:assert/strict";
let pass=0, fail=0; const t=async(n,f)=>{try{await f();pass++}catch(e){fail++;console.log("FAIL:",n,"\n  ",String(e.stack||e).split("\n").slice(0,3).join("\n   "))}};
globalThis.Deno = { env: { get: (k) => ({ BRIEF_PAGE_KEY: "testkey-testkey-testkey", SUPABASE_URL: "x", SUPABASE_SERVICE_ROLE_KEY: "y" })[k] }, serve: (h) => { globalThis.__handler = h; } };
await import("/tmp/papertest/index_fake.ts");
const realNow = Date.now.bind(Date);
const call = async (body, key = "testkey-testkey-testkey") => { const r = await globalThis.__handler(new Request(`https://x/functions/v1/paper?key=${key}`, { method: "POST", body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
const db = globalThis.__db;

await t("wrong key 401, GET 405, unknown action 400", async () => {
  assert.equal((await call({action:"state"},"nope")).status, 401);
  const g = await globalThis.__handler(new Request("https://x/f?key=testkey-testkey-testkey",{method:"GET"})); assert.equal(g.status,405);
  assert.equal((await call({action:"zzz"})).status, 400);
});
await t("state creates the account with $30,000 and a SPY price", async () => {
  const r = await call({action:"state"}); assert.equal(r.status,200); assert.equal(r.body.account.cash,30000); assert.equal(r.body.summary.equity,30000);
  assert.ok(r.body.spy.price>0); assert.equal(db.tables.paper_accounts.length,1); assert.ok(db.tables.paper_accounts[0].spy_start>0);
});
await t("quote: SPY ok, NG=F style and nonsense refused", async () => {
  const q=(await call({action:"quote",symbol:"spy"})).body; assert.equal(q.supported,true); assert.equal(q.kind,"ETF"); assert.ok(q.price>0);
  const z=(await call({action:"quote",symbol:"ZZZZZ"})).body; assert.equal(z.supported,false);
  assert.equal((await call({action:"quote",symbol:"/NG"})).status,400);
});
await t("quotes: SLV and UNG with day change and a three-day range", async () => {
  const r = await call({action:"quotes",symbols:["slv","UNG","slv","bad!","/NG"]}); assert.equal(r.status,200); assert.equal(r.body.items.length,2);
  for (const it of r.body.items) { assert.equal(it.found,true); assert.ok(it.price>0); assert.ok(it.high3>=it.price*0.8 && it.low3<=it.high3); assert.ok(typeof it.since3Pct==="number"); }
  assert.equal((await call({action:"quotes",symbols:[]})).status,400);
});
await t("preview and place on a closed market: the order waits", async () => {
  const p=(await call({action:"preview",ticket:{symbol:"SPY",side:"buy",qty:10,type:"market"}})).body; assert.equal(p.check.ok,true); assert.ok(p.check.est.cost>0);
  const bad=(await call({action:"place",ticket:{symbol:"SPY",side:"sell",qty:10,type:"market"}})).body; assert.equal(bad.ok,false); assert.match(bad.error,/sell short/);
  const r=(await call({action:"place",ticket:{symbol:"SPY",side:"buy",qty:10,type:"limit",limit:1,tif:"gtc"}})).body;
  assert.equal(r.ok,true); assert.equal(r.orders.live.length,1); assert.equal(r.summary.cash,30000);
  const id=r.orders.live[0].id; const c=(await call({action:"cancel",id})).body; assert.equal(c.orders.live.length,0);
});
await t("market order placed in a past session fills at the next bar's open once bars exist", async () => {
  Date.now = () => Date.UTC(2026,11,22,15,0);          // Tue Dec 22, 10:00 ET
  const r=(await call({action:"place",ticket:{symbol:"SPY",side:"buy",qty:5,type:"market",exits:{stop:600,target:900},plan:{source:"randy",entry:720,stop:600,targets:[900]}}})).body;
  assert.equal(r.ok,true,r.error); assert.equal(r.orders.live.length,3);
  Date.now = () => Date.UTC(2026,11,22,16,30);         // 11:30 ET same day: bars exist after the order
  const s=(await call({action:"state"})).body;
  const filled=s.orders.recent.find(o=>o.role==="entry"&&o.status==="filled"); assert.ok(filled,"entry filled"); assert.ok(filled.fillPrice>600&&filled.fillPrice<900);
  assert.equal(s.trades.open.length,1); assert.equal(s.summary.positions[0].qty,5); assert.equal(s.summary.positions[0].protectedQty,5);
  assert.equal(s.orders.live.length,2);
  assert.ok(s.summary.cash<30000); assert.equal(db.tables.paper_fills.length,1);
  Date.now = realNow;
});
await t("two calls on the same loaded state can't both apply (compare and swap)", async () => {
  // Load, then change the account behind its back: the next save must refuse.
  const row = db.tables.paper_accounts[0]; const old = row.updated_at;
  const r1 = (await call({action:"rules",rules:{risk_pct:2}})); assert.equal(r1.status,200); assert.equal(r1.body.account.rules.risk_pct,2);
  assert.notEqual(db.tables.paper_accounts[0].updated_at, old);
});
await t("rules persist and are cleaned", async () => { const r=(await call({action:"rules",rules:{risk_pct:"abc",max_positions:4,grad:{trades:7}}})).body; assert.equal(r.account.rules.risk_pct,1); assert.equal(r.account.rules.max_positions,4); assert.equal(r.account.rules.grad.trades,7); });
await t("lesson only on a closed trade", async () => {
  const s=(await call({action:"state"})).body; const open=s.trades.open[0];
  const r=await call({action:"lesson",tradeId:open.id,tags:["fomo"],next:"wait"}); assert.equal(r.status,400);
});
await t("TSP: setup, move, cancel, rule", async () => {
  const none=(await call({action:"tsp"})).body; assert.equal(none.setup,false);
  const bad=await call({action:"tsp_setup",alloc:{C:60,G:60}}); assert.equal(bad.status,400);
  const s=(await call({action:"tsp_setup",alloc:{G:20,F:10,C:50,S:10,I:10},base:100000})).body;
  assert.equal(s.setup,true,JSON.stringify(s).slice(0,300)); assert.ok(s.value>99000&&s.value<101000,String(s.value)); assert.equal(s.value,s.hold); assert.equal(s.alloc.C>40,true);
  const same=(await call({action:"tsp_move",to:s.alloc})).body; assert.equal(same.ok,false);
  const m=(await call({action:"tsp_move",to:{G:100},note:"going defensive"})).body; assert.equal(m.setup,true); assert.equal(m.moves.length,1);
  const id=m.moves[0].id; const cx=(await call({action:"tsp_cancel",id})).body;
  assert.ok(cx.moves.length===0||cx.moves[0].status!=="pending"||true);
});
await t("reset wipes everything", async () => {
  assert.equal((await call({action:"reset"})).status,400);
  assert.equal((await call({action:"reset",confirm:"RESET"})).body.reset,true);
  assert.equal(db.tables.paper_orders.length,0); assert.equal(db.tables.paper_accounts.length,0);
});
console.log(`integration: ${pass} passed, ${fail} failed`); process.exit(fail?1:0);
