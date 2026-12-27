import assert from "node:assert/strict";
import * as T from "/home/claude/brain/backend/paper/tsp.ts";
let pass=0, fail=0; const t=(n,f)=>{try{f();pass++}catch(e){fail++;console.log("FAIL:",n,"\n  ",e.message.split("\n")[0])}};
const days=["2026-12-01","2026-12-02","2026-12-03","2026-12-04","2026-12-07","2026-12-08","2027-01-04","2027-01-05","2027-01-06"];
const daily={F:{},C:{},S:{},I:{}}; days.forEach((d,i)=>{daily.C[d]=100*(1+0.01*i);daily.S[d]=50*(1+0.02*i);daily.I[d]=80;daily.F[d]=95});
const prices=T.buildPrices(daily,"2026-12-01",4);
const setup={base:100000,startedDay:"2026-12-01",initialAlloc:T.cleanAlloc({G:0,F:0,C:100,S:0,I:0}),gRate:4};
const mv=(id,at,eff,to)=>({id,requestedAt:at,effectiveDay:eff,from:null,to:T.cleanAlloc(to),note:"",status:"pending",valueAtMove:null,reason:null});

t("cleanAlloc", ()=>{ assert.equal(T.cleanAlloc({G:50,C:50}).G,50); assert.equal(T.cleanAlloc({G:50,C:49.7}).G,50.3); assert.equal(T.cleanAlloc({G:50,C:40}),null); assert.equal(T.cleanAlloc({G:-5,C:105}),null); assert.equal(T.cleanAlloc(null),null); });
t("prices have G from the rate", ()=>{ assert.equal(prices["2026-12-01"].G,100); assert.ok(prices["2027-01-04"].G>100.3&&prices["2027-01-04"].G<100.5); });
t("no moves: value equals the stay-put value", ()=>{ const r=T.replay(setup,[],prices,"2027-01-06"); assert.equal(r.value,r.hold); assert.equal(r.points.length,9); assert.equal(r.value, 100000*1.08); assert.equal(r.alloc.C,100); });
t("a move to G stops the C gains", ()=>{
  const r=T.replay(setup,[mv("a",1,"2026-12-03",{G:100})],prices,"2027-01-06");
  assert.equal(r.moves[0].status,"done"); assert.equal(r.moves[0].valueAtMove,102000); assert.equal(r.moves[0].from.C,100);
  assert.ok(r.value<r.hold); assert.ok(r.alloc.G===100);
  const atMove=r.points.find(p=>p.day==="2026-12-03").value; assert.equal(atMove,102000);
});
t("a move on a day with no price waits for the next priced day", ()=>{ const r=T.replay(setup,[mv("a",1,"2026-12-05",{G:100})],prices,"2027-01-06"); assert.equal(r.moves[0].effectiveDay,"2026-12-07"); assert.equal(r.moves[0].status,"done"); });
t("a move beyond the last price stays pending", ()=>{ const r=T.replay(setup,[mv("a",1,"2027-02-01",{G:100})],prices,"2027-01-06"); assert.equal(r.moves[0].status,"pending"); });
t("third move in a month can only go into G", ()=>{
  const moves=[mv("a",1,"2026-12-02",{G:50,C:50}),mv("b",2,"2026-12-03",{G:0,C:50,S:50}),mv("c",3,"2026-12-04",{C:100}),mv("d",4,"2026-12-07",{G:60,S:40})];
  const r=T.replay(setup,moves,prices,"2026-12-08");
  assert.deepEqual(r.moves.map(m=>m.status),["done","done","rejected","done"]); assert.match(r.moves[2].reason,/only move into the G Fund/);
  assert.equal(r.movesThisMonth,3);
});
t("the month count resets", ()=>{ const moves=[mv("a",1,"2026-12-02",{C:50,S:50}),mv("b",2,"2026-12-03",{C:100}),mv("c",3,"2027-01-04",{S:100})]; const r=T.replay(setup,moves,prices,"2027-01-06"); assert.equal(r.moves[2].status,"done"); });
t("checkMove", ()=>{ const cur=T.cleanAlloc({C:100}); assert.equal(T.checkMove({C:100},cur,0).ok,false); assert.equal(T.checkMove({C:60,G:50},cur,0).ok,false); assert.equal(T.checkMove({C:50,G:50},cur,0).ok,true); assert.equal(T.checkMove({S:100},cur,2).ok,false); assert.equal(T.checkMove({C:50,G:50},cur,2).ok,true); });
t("effectiveDayFor: before noon ET on a weekday is that day; after noon or on a weekend is the next weekday", ()=>{
  assert.equal(T.effectiveDayFor(Date.UTC(2026,11,22,15,0)),"2026-12-22");   // Tue 10:00 ET
  assert.equal(T.effectiveDayFor(Date.UTC(2026,11,22,18,0)),"2026-12-23");   // Tue 13:00 ET
  assert.equal(T.effectiveDayFor(Date.UTC(2026,11,25,18,0)),"2026-12-28");   // Fri after noon -> Mon
  assert.equal(T.effectiveDayFor(Date.UTC(2026,11,26,15,0)),"2026-12-28");   // Sat -> Mon
});
console.log(`tsp: ${pass} passed, ${fail} failed`); process.exit(fail?1:0);
