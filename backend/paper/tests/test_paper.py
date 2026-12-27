import json, sys, urllib.request
from playwright.sync_api import sync_playwright

PAGE = "file:///home/claude/brain/paper.html"
KEY = "testkey_testkey_testkey_1234"
SRV = "http://127.0.0.1:8787"
fails = []

def check(name, cond, extra=""):
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else "  -> " + str(extra)[:500]))
    if not cond: fails.append(name)

def srv(path, body):
    r = urllib.request.Request(SRV + path + "?key=" + KEY, data=json.dumps(body).encode(), method="POST")
    raw = urllib.request.urlopen(r, timeout=60).read()
    try: return json.loads(raw)
    except Exception: return raw

def set_time(iso):
    import datetime
    ms = 0 if not iso else int(datetime.datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000)
    srv("/__time", {"ms": ms})

set_time(None)
spy = srv("/", {"action": "quote", "symbol": "SPY"})["price"]
print("SPY now", spy)

def T(label, price, hit=None, potential=False):
    return {"label": label, "price": price, "hit": hit, "zone": None, "potential": potential, "note": None}
n = [0]
def setup(t, d, price, entry, stop, targets, g="ready", upd="2026-12-24T15:00:00Z", vehicles=None, status="active"):
    n[0] += 1
    to_entry = round((entry - price) / price * 100, 1) if entry and price else None
    return {"id": "11111111-1111-4111-8111-%012d" % n[0], "ticker": t, "direction": d, "status": status, "tf": "daily", "instrument": "future" if t.startswith("/") else "equity",
            "price": price, "vehicles": vehicles or [],
            "randy": {"entry": entry, "stop": stop, "invalidation": None, "targets": targets, "entry_note": None, "stop_note": None, "notes": "n", "link": None, "updated_at": upd, "last_event": None},
            "pct": {"to_entry": to_entry, "to_stop": None}, "missing": [], "placeable": {"ok": True, "blockers": [], "notes": []}, "group": g, "est": None, "plan": None}

def board():
    s = [
        setup("SPY", "long", spy, round(spy * 0.98, 2), round(spy * 0.95, 2), [T("T1", round(spy * 1.05, 2)), T("T2", round(spy * 1.10, 2))]),
        setup("QQQ", "short", 100.0, 101.0, 105.0, [T("T1", 95.0)], g="etf", vehicles=[{"t": "SQQQ", "lev": -3, "name": "ProShares UltraPro Short QQQ", "kind": "convert"}]),
        setup("/NG", "long", 3.5, 3.4, 3.2, [T("T1", 3.9)], g="etf", vehicles=[{"t": "UNG", "lev": 1, "name": "US Natural Gas Fund", "kind": "convert"}]),
        setup("IDEA", "long", 20.0, 21.0, 19.0, [T("T1", 25.0)]),
        setup("DONE", "long", 20.0, 21.0, 19.0, [T("T1", 25.0)]),
        setup("OLDX", "long", 15.0, 15.0, 14.0, [T("T1", 18.0)], upd="2026-11-01T15:00:00Z"),
        setup("BLKD", "short", 60.0, 61.0, 64.0, [T("T1", 55.0)], g="blocked"),
        setup("/CL", "short", 58.0, 59.0, 62.0, [T("T1", 54.0)], g="blocked"),
        setup("RUNN", "long", 10.5, 10.0, 9.0, [T("T1", 12.0, hit="Dec 18")]),
    ]
    return {"ok": True, "today": "2026-12-26", "settings": {}, "mode": "live", "prices_ok": True, "counts": {}, "setups": s}
B = board()
ID = {s["ticker"]: s["id"] for s in B["setups"]}

def run(fn, dark=False, width=420, shot=None):
    errs = []
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={"width": width, "height": 900}, color_scheme="dark" if dark else "light")
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: (errs.append(str(e)), print("PAGEERR", e)))
        pg.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" and "fonts.g" not in m.text and "ERR_" not in m.text else None)
        pg.add_init_script("localStorage.setItem('brain-key','%s');" % KEY)
        def handle(route):
            req = route.request
            hdr = {"access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "POST, OPTIONS"}
            if req.method == "OPTIONS": return route.fulfill(status=200, headers=hdr, body="ok")
            def ok(d, st=200): route.fulfill(status=st, content_type="application/json", headers=hdr, body=json.dumps(d))
            if "/functions/v1/paper" in req.url:
                r = urllib.request.Request(SRV + "/?key=" + KEY, data=(req.post_data or "{}").encode(), method="POST")
                try:
                    resp = urllib.request.urlopen(r, timeout=90); return route.fulfill(status=resp.status, content_type="application/json", headers=hdr, body=resp.read())
                except urllib.error.HTTPError as e:
                    return route.fulfill(status=e.code, content_type="application/json", headers=hdr, body=e.read())
            body = json.loads(req.post_data or "{}"); a = body.get("action")
            if "rsotc-ladders" in req.url:
                items = {}
                for s in B["setups"]:
                    rt = {"kind": "active"}
                    if s["ticker"] == "IDEA": rt = {"kind": "idea"}
                    if s["ticker"] == "DONE": rt = {"kind": "done"}
                    items[s["id"]] = {"first": "2026-12-01", "last": s["randy"]["updated_at"][:10], "rt": rt, "read": None}
                return ok({"ok": True, "items": items})
            if "rsotc-act" in req.url:
                if a == "board": return ok(B)
                if a == "vehicle":
                    v = body.get("vehicle")
                    base = next(s for s in B["setups"] if s["id"] == body.get("setup_id"))
                    px = 20.0 if v == "SQQQ" else 10.0
                    view = {"id": base["id"], "ticker": v, "direction": "long", "price": px, "vehicles": [], "randy": {"entry": px * 1.02, "stop": px * 0.95, "targets": [T("T1", px * 1.1)]}}
                    return ok({"ok": True, "setup": view, "via": {"words": "Randy's levels converted to %s (estimates)." % v}})
            return ok({"ok": True})
        ctx.route("**/functions/v1/**", handle)
        pg.goto(PAGE); pg.wait_for_timeout(2500)
        res = fn(pg)
        if shot: pg.screenshot(path=shot, full_page=True)
        b.close()
    return res, errs

def load_and_basic(pg):
    out = {}
    out["tiles"] = pg.locator("#sumBox .tile .v").all_inner_texts()
    out["std"] = pg.locator("#stdBox .std").all_inner_texts()
    out["setups"] = pg.locator("#randyBox .setup").all_inner_texts()
    out["tickers"] = [t.strip() for t in pg.locator("#randyBox .setup .tk").all_inner_texts()]
    out["nav"] = pg.locator("#ssnav a").all_inner_texts()
    out["quick"] = pg.locator("#quick button").all_inner_texts()
    return out

res, errs = run(load_and_basic, shot="/tmp/papertest/shots/trade_light.png")
check("account opens with $30,000", res["tiles"] and res["tiles"][0] == "$30,000.00", res["tiles"])
check("two standards: silver and natural gas, with prices", len(res["std"]) == 2 and "Silver" in res["std"][0] and "SLV" in res["std"][0] and "$" in res["std"][0] and "Natural gas" in res["std"][1] and "UNG" in res["std"][1] and "futures" in res["std"][1], res["std"])
check("natural gas standard flags Randy's /NG setup", "Randy:" in res["std"][1] and "/NG" in res["std"][1], res["std"][1][:400])
check("Randy list: practiceable setups only, closest first", res["tickers"][:3] == ["QQQ", "SPY", "/NG"] and "RUNN" in res["tickers"], res["tickers"])
check("Randy list leaves out idea, done, old, blocked, futures with no ETF", not any(t in res["tickers"] for t in ["IDEA", "DONE", "OLDX", "BLKD", "/CL"]), res["tickers"])
check("short idea offers an inverse ETF, not a direct buy", "SQQQ" in res["setups"][0] and "Practice buying QQQ" not in res["setups"][0], res["setups"][0])
check("Paper is in the top bar", "Paper" in res["nav"], res["nav"])
check("quick picks are the standards plus SPY", res["quick"] == ["SLV", "UNG", "SPY"], res["quick"])
check("no page errors on load", not errs, errs)

# ── Trade flow: Randy's SPY setup -> ticket -> review -> place a limit bracket -> change -> cancel
def trade_flow(pg):
    o = {}
    pg.locator('#randyBox .setup:has-text("SPY") button:has-text("Practice buying SPY")').click(); pg.wait_for_timeout(1500)
    o["sym"] = pg.input_value("#tkSym"); o["type"] = pg.input_value("#tkType"); o["limit"] = pg.input_value("#tkLimit")
    o["xstop"] = pg.input_value("#tkXStop"); o["xtarget"] = pg.input_value("#tkXTarget"); o["qty"] = pg.input_value("#tkQty"); o["tif"] = pg.input_value("#tkTif")
    o["plan"] = pg.inner_text("#tkPlan"); o["quote"] = pg.inner_text("#tkQuote")
    o["sizer"] = pg.inner_text("#sizer") if pg.locator("#sizer").is_visible() else ""
    pg.click("#tkGo"); pg.wait_for_selector("#sheet[open]"); pg.wait_for_timeout(300)
    o["review"] = pg.inner_text("#sheetB"); o["placeEnabled"] = pg.locator("#sheetF button:has-text('Place practice order')").is_enabled()
    pg.screenshot(path="/tmp/papertest/shots/review.png")
    pg.click("#sheetF button:has-text('Place practice order')"); pg.wait_for_timeout(2500)
    o["sheetClosed"] = not pg.locator("#sheet").evaluate("e=>e.open")
    o["orders"] = pg.locator("#ordersBox .ogrp").all_inner_texts(); o["nTrade"] = pg.inner_text("#nTrade")
    o["tiles"] = pg.locator("#sumBox .tile .v").all_inner_texts()
    # change the limit
    pg.locator('#ordersBox .oline:has-text("Entry") button:has-text("Change")').click(); pg.wait_for_selector("#sheet[open]")
    newlim = round(spy * 0.97, 2)
    pg.locator("#sheetB input").first.fill(str(newlim)); pg.click("#sheetF button:has-text('Save change')"); pg.wait_for_timeout(2000)
    o["afterChange"] = pg.inner_text("#ordersBox"); o["newlim"] = newlim
    # a stop that is too high is refused
    pg.locator('#ordersBox .oline:has-text("Stop-loss") button:has-text("Change")').click(); pg.wait_for_selector("#sheet[open]")
    pg.locator("#sheetB input").first.fill(str(round(spy * 1.5, 2))); pg.click("#sheetF button:has-text('Save change')"); pg.wait_for_timeout(1500)
    o["badStop"] = pg.inner_text("#sheetB"); pg.click("#sheetF button:has-text('Close')")
    # cancel the group
    pg.click('#ordersBox button:has-text("Cancel all")'); pg.wait_for_selector("#sheet[open]"); pg.click("#sheetF button:has-text('Cancel them')"); pg.wait_for_timeout(2000)
    o["afterCancel"] = pg.inner_text("#ordersBox")
    return o

res, errs = run(trade_flow)
check("Trade this prefills SPY as a limit buy at Randy's entry", res["sym"] == "SPY" and res["type"] == "limit" and res["tif"] == "gtc" and float(res["limit"]) == round(spy * 0.98, 2), res)
check("exits prefilled from Randy's stop and first target", float(res["xstop"]) == round(spy * 0.95, 2) and float(res["xtarget"]) == round(spy * 1.05, 2), res)
risk = 30000 * 0.01; exp_qty = int(risk // (round(spy * 0.98, 2) - round(spy * 0.95, 2)))
check("quantity sized by the 1% rule (capped by cash)", int(res["qty"]) == min(exp_qty, int(30000 // round(spy * 0.98, 2))), (res["qty"], exp_qty))
check("plan note and live quote shown", "Randy's plan" in res["plan"] and "SPY" in res["quote"] and "$" in res["quote"], (res["plan"], res["quote"]))
check("review sheet shows cost, risk and the Randy plan, place enabled", "Estimated cost" in res["review"] and "Risk at your stop" in res["review"] and "Randy" in res["review"] and res["placeEnabled"], res["review"])
check("placing creates a bracket group of 3 orders", res["sheetClosed"] and len(res["orders"]) == 1 and "with exits" in res["orders"][0] and "Stop-loss" in res["orders"][0] and "Target" in res["orders"][0] and res["nTrade"] == "3", (res["orders"], res["nTrade"]))
check("working buy doesn't change account value", res["tiles"][0] == "$30,000.00", res["tiles"])
check("change order updates the limit", f"limit {res['newlim']:.2f}" in res["afterChange"], res["afterChange"])
check("a stop above the price is refused with a reason", "has to be below" in res["badStop"], res["badStop"])
check("cancel all clears the group", "No working orders" in res["afterCancel"], res["afterCancel"])
check("no page errors in trade flow", not errs, errs)

# ── Fill, protect, sell, lesson (the server's clock is set to a past trading day so bars exist)
def fill_flow(pg):
    o = {}
    set_time("2026-12-22T15:00:00Z")
    pg.click("#tkClear")
    pg.fill("#tkSym", "SPY"); pg.click("#tkLook"); pg.wait_for_timeout(1500)
    q = pg.inner_text("#tkQuote"); o["quote"] = q
    pg.fill("#tkQty", "10"); pg.select_option("#tkType", "market")
    pg.fill("#tkXStop", str(round(spy * 0.8, 2))); pg.fill("#tkXTarget", str(round(spy * 1.5, 2)))
    pg.click("#tkGo"); pg.wait_for_selector("#sheet[open]"); pg.wait_for_timeout(300)
    pg.click("#sheetF button:has-text('Place practice order')"); pg.wait_for_timeout(2500)
    o["working"] = pg.inner_text("#ordersBox")
    set_time("2026-12-22T16:30:00Z")
    pg.click('#sumBox button:has-text("Refresh")'); pg.wait_for_timeout(3000)
    pg.click('[data-tab="port"]'); pg.wait_for_timeout(500)
    o["port"] = pg.inner_text("#portBox")
    o["tiles"] = pg.locator("#sumBox .tile .v").all_inner_texts()
    pg.screenshot(path="/tmp/papertest/shots/port.png", full_page=True)
    # cancel exits, then sell all
    pg.click('[data-tab="trade"]'); pg.wait_for_timeout(300)
    o["live_after_fill"] = pg.inner_text("#ordersBox")
    pg.click('#ordersBox button:has-text("Cancel all")'); pg.wait_for_selector("#sheet[open]"); pg.click("#sheetF button:has-text('Cancel them')"); pg.wait_for_timeout(2000)
    pg.click('[data-tab="port"]'); pg.wait_for_timeout(400)
    o["unprot"] = pg.inner_text("#portBox .pos")
    pg.click('#portBox .pos button:has-text("Sell all")'); pg.wait_for_timeout(1500)
    o["sellTicket"] = (pg.input_value("#tkSym"), pg.input_value("#tkQty"), pg.input_value("#tkType"), pg.locator("#tkSide button[aria-pressed=true]").inner_text())
    set_time("2026-12-22T17:30:00Z")
    pg.click("#tkGo"); pg.wait_for_selector("#sheet[open]"); pg.wait_for_timeout(300)
    o["sellReview"] = pg.inner_text("#sheetB")
    pg.click("#sheetF button:has-text('Place practice order')"); pg.wait_for_timeout(2500)
    set_time("2026-12-22T19:30:00Z")
    pg.click('#sumBox button:has-text("Refresh")'); pg.wait_for_timeout(3000)
    pg.click('[data-tab="lessons"]'); pg.wait_for_timeout(500)
    o["lessons"] = pg.inner_text("#lessBox"); o["nLessons"] = pg.inner_text("#nLessons")
    pg.screenshot(path="/tmp/papertest/shots/lessons.png", full_page=True)
    # write a lesson
    pg.locator('.trade .chip:has-text("Followed my plan")').click()
    pg.locator('.trade textarea').nth(1).fill("Sold by hand to test the flow."); pg.locator('.trade textarea').nth(2).fill("Set the exits before I sell.")
    pg.click('.trade button:has-text("Save lesson")'); pg.wait_for_timeout(2000)
    o["saved"] = pg.inner_text("#lessBox .trade .lsaved"); o["nLessons2"] = pg.inner_text("#nLessons")
    return o

res, errs = run(fill_flow)
check("quote shows SPY before ordering", "SPY" in res["quote"], res["quote"])
check("market buy on a closed clock stays working until bars exist", "Entry" in res["working"] or "with exits" in res["working"], res["working"])
check("after bars exist the buy filled: SPY position with a stop", "SPY" in res["port"] and "10 shares" in res["port"] and "STOP" in res["port"].upper(), res["port"][:600])
check("exits are working after the fill", "Stop-loss" in res["live_after_fill"] and "Target" in res["live_after_fill"] and "Starts after" not in res["live_after_fill"], res["live_after_fill"])
check("unprotected position warns once exits are canceled", "no stop" in res["unprot"].lower(), res["unprot"])
check("Sell all prefills a market sell of 10 SPY", res["sellTicket"][0] == "SPY" and res["sellTicket"][1] == "10" and res["sellTicket"][2] == "market" and res["sellTicket"][3] == "Sell", res["sellTicket"])
check("sell review shows proceeds", "Estimated proceeds" in res["sellReview"], res["sellReview"])
check("a finished trade appears under Lessons with facts and the form", "Finished trades" in res["lessons"] and "SPY" in res["lessons"] and "Bought 10 SPY" in res["lessons"] and "Save lesson" in res["lessons"] and res["nLessons"] == "1", res["lessons"][:900])
check("the lesson saves and shows back", "Sold by hand" in res["saved"] and "followed my plan" in res["saved"].lower() and "Set the exits" in res["saved"], res["saved"])
check("review count clears after saving", res["nLessons2"] == "", res["nLessons2"])
check("no page errors in fill flow", not errs, errs)

# ── TSP and reset
def tsp_flow(pg):
    o = {}
    set_time(None)
    pg.click('[data-tab="tsp"]'); pg.wait_for_timeout(2500)
    o["setup"] = pg.inner_text("#tspBox")
    pg.click('#tspBox button:has-text("Start TSP practice")'); pg.wait_for_timeout(6000)
    o["dash"] = pg.inner_text("#tspBox")
    pg.screenshot(path="/tmp/papertest/shots/tsp.png", full_page=True)
    inputs = pg.locator("#tspBox form .alrow input")
    vals = [100, 0, 0, 0, 0]
    for i, v in enumerate(vals): inputs.nth(i).fill(str(v))
    pg.fill("#tspBox form textarea", "Going defensive for the test")
    pg.click('#tspBox button:has-text("Make this move")'); pg.wait_for_timeout(6000)
    o["afterMove"] = pg.inner_text("#tspBox")
    # reset
    pg.click('[data-tab="port"]'); pg.wait_for_timeout(300)
    pg.click('#portBox button:has-text("Start over")'); pg.wait_for_selector("#sheet[open]"); pg.click("#sheetF button:has-text('Yes, erase')"); pg.wait_for_timeout(3500)
    o["afterReset"] = pg.locator("#sumBox .tile .v").all_inner_texts()
    o["positions"] = pg.inner_text("#portBox")[:300]
    return o

res, errs = run(tsp_flow)
check("TSP asks for a split first", "Start your TSP practice" in res["setup"], res["setup"][:300])
check("TSP shows a $100,000 balance with five funds", "$100,000" in res["dash"] and "G Fund" in res["dash"] and "C Fund" in res["dash"] and "Move money between funds" in res["dash"], res["dash"][:800])
check("a TSP move is recorded", "Going defensive" in res["afterMove"] and ("done" in res["afterMove"].lower() or "waiting" in res["afterMove"].lower()), res["afterMove"][-500:])
check("start over returns to $30,000", res["afterReset"] and res["afterReset"][0] == "$30,000.00" and "No open positions" in res["positions"], (res["afterReset"], res["positions"]))
check("no page errors in TSP flow", not errs, errs)

# ── Visuals: dark, and a wide screen
res, errs = run(lambda pg: pg.wait_for_timeout(500), dark=True, shot="/tmp/papertest/shots/trade_dark.png")
res, errs2 = run(lambda pg: pg.wait_for_timeout(500), width=900, shot="/tmp/papertest/shots/trade_wide.png")
check("no errors in dark or wide", not errs and not errs2, (errs, errs2))

print("\nFAILS:", fails if fails else "none")
sys.exit(1 if fails else 0)
