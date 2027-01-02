/* Studio Strong workout helpers, shared by brief.html (the exercise list on the workout card) and
 * workout.html (progress over time). Plain functions on window.FitLib, no network, no storage.
 *
 * Input is the list of saved workout logs from the fitness-history function:
 *   [{ date: "2027-01-02", workout: [{exercise, reps, weight, time}], summary: {time, calories, hr}, walk: {distance, time, hr} }]
 *
 * What it works out
 *   - names: "Nordics", "Nordic Flat" and "Nordic drops" are one exercise; "DB Hold @180lb" is "DB Hold" at 180 lb.
 *   - for a day: each exercise's last-done date, how often you usually do it, and whether you are due for it
 *   - suggested reps / weight / time: last time's numbers, nudged up when you have been flat or climbing
 *   - progress: one series per exercise, using the number that matters for it (hold time, reps or weight)
 */
(function (root) {
  "use strict";
  var DAY = 86400000;
  var MAX_SUGGEST = 7;        // a day's log has seven slots

  function daysBetween(a, b) { return Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / DAY); }
  function addDays(d, n) { return new Date(Date.parse(d + "T12:00:00Z") + n * DAY).toISOString().slice(0, 10); }

  // ── names ──────────────────────────────────────────────────
  function cleanName(raw) {
    return String(raw || "").replace(/\s*\([^)]*\)/g, "").replace(/\s*@\s*\d+(\.\d+)?\s*(lbs?|#)?/ig, "").replace(/\s+/g, " ").trim();
  }
  // Lower case, letters and digits only, plurals folded, words sorted: "Hold Push Up" and "Push up hold" match.
  function sortKey(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean)
      .map(function (w) { return w.length > 3 && /s$/.test(w) && !/ss$/.test(w) ? w.slice(0, -1) : w; }).sort().join(" ");
  }
  var ALIAS = {};
  [["sit up hold", "incline sit up hold"], ["hang hold", "hang"], ["nordic drop", "nordic"], ["nordic flat", "nordic"]]
    .forEach(function (p) { ALIAS[sortKey(p[0])] = sortKey(p[1]); });
  function exKey(raw) { var k = sortKey(cleanName(raw)); return ALIAS[k] || k; }

  // ── numbers ────────────────────────────────────────────────
  function num(v) { var n = parseFloat(String(v == null ? "" : v).replace(/[^0-9.]/g, "")); return isFinite(n) && String(v).trim() !== "" ? n : null; }
  // "1:10" → 70, ":60" → 60, "10:00" → 600. Anything else is no time.
  function parseTime(v) {
    var m = String(v == null ? "" : v).trim().match(/^(\d{0,3}):(\d{1,2})$/);
    if (!m) return null;
    var s = (+m[1] || 0) * 60 + (+m[2]);
    return s > 0 ? s : null;
  }
  function fmtTime(s) { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ":" + ("0" + (s % 60)).slice(-2); }
  function fmtNum(n) { return String(Math.round(n * 10) / 10); }
  function slotWeight(s) {
    var w = num(s.weight);
    if (w != null) return w;
    var m = /@\s*(\d+(?:\.\d+)?)/.exec(String(s.exercise || ""));
    return m ? parseFloat(m[1]) : null;
  }

  function agoText(d) {
    if (d <= 0) return "today";
    if (d === 1) return "yesterday";
    if (d < 60) return d + " days ago";
    return Math.round(d / 30) + " months ago";
  }

  // ── entries: every time an exercise was logged ─────────────
  function collect(logs, opts) {
    var before = opts && opts.before, upTo = opts && opts.upTo;
    var map = {};
    (logs || []).slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; }).forEach(function (l) {
      if (before && !(l.date < before)) return;
      if (upTo && l.date > upTo) return;
      (l.workout || []).forEach(function (s) {
        var key = exKey(s.exercise);
        if (!key) return;
        var ex = map[key] || (map[key] = { key: key, name: "", entries: [] });
        ex.name = cleanName(s.exercise) || ex.name;      // the most recent spelling wins
        ex.entries.push({ date: l.date, reps: num(s.reps), weight: slotWeight(s), time: parseTime(s.time) });
      });
    });
    return map;
  }
  var hasData = function (e) { return e.reps != null || e.weight != null || e.time != null; };

  // Which of reps / weight / time this exercise uses: the ones in at least 40% of its last five logs.
  function fieldsUsed(entries) {
    var last = entries.filter(hasData).slice(-5), n = last.length, f = { reps: false, weight: false, time: false };
    ["reps", "weight", "time"].forEach(function (k) {
      var c = last.filter(function (e) { return e[k] != null; }).length;
      f[k] = n > 0 && c * 5 >= n * 2;
    });
    return f;
  }
  // The number that says "better" for this exercise. Weight once the weight has actually moved, else hold time, else reps.
  function primaryMetric(entries) {
    var d = entries.filter(hasData), n = d.length;
    if (!n) return "none";
    var w = d.filter(function (e) { return e.weight != null; }), t = d.filter(function (e) { return e.time != null; }).length, r = d.filter(function (e) { return e.reps != null; }).length;
    var distinct = {}; w.slice(-8).forEach(function (e) { distinct[e.weight] = 1; });
    if (w.length * 10 >= n * 6 && Object.keys(distinct).length >= 2) return "weight";
    if (t * 2 >= n && t >= r) return "time";
    if (r * 2 >= n) return "reps";
    if (t) return "time";
    if (r) return "reps";
    return w.length ? "weight" : "none";
  }

  function distinctDates(entries) {
    var out = [];
    entries.forEach(function (e) { if (out[out.length - 1] !== e.date) out.push(e.date); });
    return out;
  }
  // How many days you usually leave between this exercise: the (lower) median of the last six gaps, never more than three weeks.
  function usualGap(dates) {
    var gaps = [];
    for (var i = 1; i < dates.length; i++) gaps.push(daysBetween(dates[i - 1], dates[i]));
    gaps = gaps.slice(-6).sort(function (a, b) { return a - b; });
    if (!gaps.length) return 7;
    return Math.min(21, Math.max(1, gaps[Math.floor((gaps.length - 1) / 2)]));
  }
  // An exercise is "in your rotation" when it has been done on at least two days and you are not long past your usual gap
  // for it (three gaps, at least ten days): one you tried for a few days and dropped falls out instead of topping the list.
  function inRotation(times, ago, gap) { return times >= 2 && ago <= Math.max(10, 3 * gap) && ago <= 60; }
  // About how many exercises you do in a session: the middle of your last ten logged workouts, between 4 and 7.
  function sessionSize(logs, date) {
    var sizes = (logs || []).filter(function (l) { return l.date < date && (l.workout || []).some(function (s) { return String(s.exercise || "").trim(); }); })
      .slice(-10).map(function (l) { return l.workout.filter(function (s) { return String(s.exercise || "").trim(); }).length; }).sort(function (a, b) { return a - b; });
    if (!sizes.length) return 6;
    return Math.min(MAX_SUGGEST, Math.max(4, sizes[Math.floor(sizes.length / 2)]));
  }

  // Last time's numbers, with a small step up: a hold or rep count goes up by the step you just made (at most 15 s / 2 reps),
  // or by 5 s / 1 rep when you repeated it. A weighted lift keeps its weight and adds a rep when the last two matched.
  function suggestFor(ex) {
    var d = ex.entries.filter(hasData);
    var out = { reps: "", weight: "", time: "", why: "" };
    if (!d.length) return out;
    var last = d[d.length - 1], prev = null;
    for (var i = d.length - 2; i >= 0; i--) { if (d[i].date !== last.date) { prev = d[i]; break; } }
    var f = ex.fields, m = ex.metric;
    if (f.reps && last.reps != null) out.reps = fmtNum(last.reps);
    if (f.weight && last.weight != null) out.weight = fmtNum(last.weight);
    if (f.time && last.time != null) out.time = fmtTime(last.time);
    var step;
    if (m === "time" && last.time != null) {
      var dt = prev && prev.time != null ? last.time - prev.time : 0;
      step = dt > 0 ? Math.min(dt, 15) : (dt === 0 && prev ? 5 : 0);
      if (step) { out.time = fmtTime(last.time + step); out.why = "+" + step + " s"; }
    } else if (m === "reps" && last.reps != null) {
      var dr = prev && prev.reps != null ? last.reps - prev.reps : 0;
      step = dr > 0 ? Math.min(dr, 2) : (dr === 0 && prev ? 1 : 0);
      if (step) { out.reps = fmtNum(last.reps + step); out.why = "+" + step + (step === 1 ? " rep" : " reps"); }
    } else if (m === "weight" && prev && f.reps && last.reps != null && last.weight === prev.weight && last.reps === prev.reps) {
      out.reps = fmtNum(last.reps + 1); out.why = "+1 rep";
    }
    return out;
  }

  function lastText(ex) {
    var d = ex.entries.filter(hasData), last = d[d.length - 1];
    if (!last) return "";
    var bits = [];
    if (ex.fields.weight && last.weight != null) bits.push(fmtNum(last.weight) + " lb");
    if (ex.fields.reps && last.reps != null) bits.push("\u00d7" + fmtNum(last.reps));
    if (ex.fields.time && last.time != null) bits.push(fmtTime(last.time));
    return bits.join(" \u00b7 ");
  }

  // ── the list on the card ───────────────────────────────────
  // For a day: every exercise you have logged before that day, most due first. `active` ones are in your rotation;
  // the most due of them, about a session's worth, carry `suggested`.
  function exerciseList(logs, date) {
    var map = collect(logs, { before: date }), list = [];
    Object.keys(map).forEach(function (k) {
      var ex = map[k], dates = distinctDates(ex.entries), lastDate = dates[dates.length - 1];
      var ago = daysBetween(lastDate, date), gap = usualGap(dates);
      ex.fields = fieldsUsed(ex.entries); ex.metric = primaryMetric(ex.entries);
      list.push({
        key: k, name: ex.name, lastDate: lastDate, daysAgo: ago, ago: agoText(ago), times: dates.length, gap: gap,
        ratio: ago / gap, metric: ex.metric, fields: ex.fields, last: lastText(ex), suggest: suggestFor(ex),
        active: inRotation(dates.length, ago, gap), suggested: false,
      });
    });
    list.sort(function (a, b) { return b.ratio - a.ratio || b.daysAgo - a.daysAgo || (a.name < b.name ? -1 : 1); });
    var n = 0, want = sessionSize(logs, date);
    list.forEach(function (x) { if (x.active && n < want) { x.suggested = true; n++; } });
    // active first (most due at the top), then the older ones, longest-ago last
    var act = list.filter(function (x) { return x.active; }), old = list.filter(function (x) { return !x.active; }).sort(function (a, b) { return a.daysAgo - b.daysAgo; });
    return act.concat(old);
  }

  // ── progress over time ─────────────────────────────────────
  // One series per exercise. A day with the same exercise twice counts its best value once.
  function progress(logs, today) {
    var map = collect(logs, { upTo: today }), out = [];
    Object.keys(map).forEach(function (k) {
      var ex = map[k], metric = primaryMetric(ex.entries), pts = [], byDate = {};
      ex.entries.filter(hasData).forEach(function (e) {
        var v = e[metric]; if (v == null) return;
        var p = byDate[e.date];
        if (!p) { p = byDate[e.date] = { date: e.date, value: v, reps: e.reps, weight: e.weight, time: e.time }; pts.push(p); }
        else if (v > p.value) { p.value = v; p.reps = e.reps; p.weight = e.weight; p.time = e.time; }
      });
      var dates = distinctDates(ex.entries), all = ex.entries.filter(hasData);
      var best = pts.reduce(function (b, p) { return !b || p.value > b.value ? p : b; }, null);
      out.push({
        key: k, name: ex.name, metric: metric, points: pts, times: dates.length, lastDate: dates[dates.length - 1],
        first: pts[0] || null, latest: pts[pts.length - 1] || null, best: best, fields: fieldsUsed(ex.entries), entries: all,
      });
    });
    out.sort(function (a, b) { return a.lastDate < b.lastDate ? 1 : a.lastDate > b.lastDate ? -1 : b.times - a.times; });
    return out;
  }
  function fmtMetric(metric, v) {
    if (v == null) return "";
    return metric === "time" ? fmtTime(v) : metric === "weight" ? fmtNum(v) + " lb" : fmtNum(v) + (metric === "reps" ? " reps" : "");
  }

  // Workout days, workout minutes and walk miles per week (weeks start Monday), the last `weeks` weeks ending with the one holding `today`.
  function weekStart(d) {
    var dow = new Date(d + "T12:00:00Z").getUTCDay();         // 0 = Sunday
    return addDays(d, -((dow + 6) % 7));
  }
  function weekly(logs, today, weeks) {
    var start = weekStart(today), rows = [];
    for (var i = weeks - 1; i >= 0; i--) rows.push({ start: addDays(start, -7 * i), days: 0, minutes: 0, miles: 0 });
    var idx = {}; rows.forEach(function (r, i) { idx[r.start] = i; });
    (logs || []).forEach(function (l) {
      var i = idx[weekStart(l.date)]; if (i == null || l.date > today) return;
      var did = (l.workout || []).some(function (s) { return String(s.exercise || "").trim(); });
      if (did) rows[i].days++;
      var t = parseTime(l.summary && l.summary.time); if (t) rows[i].minutes += t / 60;
      var mi = num(l.walk && l.walk.distance); if (mi) rows[i].miles += mi;
    });
    rows.forEach(function (r) { r.minutes = Math.round(r.minutes); r.miles = Math.round(r.miles * 10) / 10; });
    return rows;
  }

  var api = {
    daysBetween: daysBetween, addDays: addDays, cleanName: cleanName, exKey: exKey, parseTime: parseTime, fmtTime: fmtTime, fmtNum: fmtNum,
    agoText: agoText, exerciseList: exerciseList, progress: progress, fmtMetric: fmtMetric, weekly: weekly, weekStart: weekStart,
    MAX_SUGGEST: MAX_SUGGEST,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.FitLib = api;
})(typeof window !== "undefined" ? window : globalThis);
