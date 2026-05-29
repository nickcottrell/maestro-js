// substrate-date.js — re-anchor the synthetic week to the visitor's current
// date, so the fixture never reads stale.
//
// The substrate is authored around a fixed "today" (its `today` field). Without
// this, every date drifts further into the past as real time passes. We shift
// every date by the whole-day delta between the fixture's anchor and the
// visitor's local today, then recompute the derived labels. Relative offsets
// (a routine's week shape, an event's days_out) are preserved because the
// anchor and the events all move by the same delta.
//
// Classic script on purpose: both the drawer chat (a module) and pipeline.js
// (a classic script) call window.reanchorSubstrate(sub) after fetching the
// fixture — one mechanism, two consumers.
(function () {
  var WD_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var WD_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  var MONTHS = ["January", "February", "March", "April", "May", "June", "July",
    "August", "September", "October", "November", "December"];

  // Parse YYYY-MM-DD as LOCAL midnight (not UTC) to avoid off-by-one shifts.
  function parseISO(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  }
  function fmtISO(d) {
    var mo = d.getMonth() + 1;
    var da = d.getDate();
    return d.getFullYear() + "-" + (mo < 10 ? "0" + mo : mo) + "-" + (da < 10 ? "0" + da : da);
  }
  function addDays(d, n) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  }
  function dayDelta(a, b) {
    return Math.round((b - a) / 86400000);
  }
  function bucketFor(daysOut, d) {
    if (daysOut === 0) return "today";
    if (daysOut === 1) return "tomorrow";
    if (daysOut === -1) return "yesterday";
    return WD_LONG[d.getDay()];
  }

  function reanchorSubstrate(sub) {
    if (!sub) return sub;
    try {
      var anchor = parseISO(sub.today);
      if (!anchor) return sub;
      var now = new Date();
      var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      var delta = dayDelta(anchor, today); // 0 → shifts below are no-ops, sanitize still runs

      sub.today = fmtISO(today);
      sub.today_label = WD_LONG[today.getDay()] + ", " + MONTHS[today.getMonth()] + " " + today.getDate();

      // Routines: slide each day, recompute weekday + which day is today.
      (sub.routines || []).forEach(function (r) {
        (r.days || []).forEach(function (d) {
          var nd = parseISO(d.iso);
          if (!nd) return;
          nd = addDays(nd, delta);
          d.iso = fmtISO(nd);
          d.weekday = WD_SHORT[nd.getDay()];
          d.is_today = (d.iso === sub.today);
        });
      });

      // Calendar bands: slide item dates; days_out is unchanged but recomputed
      // for safety, and the weekday bucket label is refreshed.
      var bands = sub.bands || {};
      Object.keys(bands).forEach(function (k) {
        var items = (bands[k] && bands[k].items) || [];
        items.forEach(function (it) {
          var nd = parseISO(it.date);
          if (!nd) return;
          nd = addDays(nd, delta);
          it.date = fmtISO(nd);
          it.days_out = dayDelta(today, nd);
          it.bucket_label = bucketFor(it.days_out, nd);
        });
      });

      // Horizon: slide the far-future items so they stay in the future.
      (sub.horizon || []).forEach(function (h) {
        var nd = parseISO(h.date);
        if (nd) h.date = fmtISO(addDays(nd, delta));
      });

      // Sanitize routine states against today: a future day can never be
      // "done" — at most "committed" (you can plan it, not have finished it).
      // Then recompute is_today, the streak counts, and today_state from the
      // corrected days so the chat + pipeline stay honest.
      (sub.routines || []).forEach(function (r) {
        var c = { done: 0, committed: 0, potential: 0 };
        (r.days || []).forEach(function (d) {
          var dd = parseISO(d.iso);
          // A future day can only be COMMITTED (planned) — never "done" (you
          // haven't done it yet) and not a filled "potential" either, since
          // potential renders the same solid fill as done and reads as done.
          if (dd && dayDelta(today, dd) > 0 && (d.state === "done" || d.state === "potential")) {
            d.state = "committed";
          }
          d.is_today = (d.iso === sub.today);
          if (c[d.state] != null) c[d.state]++;
        });
        r.done_count = c.done;
        r.committed_count = c.committed;
        r.potential_count = c.potential;
        var todayDay = (r.days || []).filter(function (x) { return x.is_today; })[0];
        if (todayDay) r.today_state = todayDay.state;
      });

      if (window.console) console.log("[substrate-date] anchored → today " + sub.today + " (Δ" + delta + " days)");
      return sub;
    } catch (e) {
      if (window.console) console.warn("[substrate-date] reanchor failed; using fixture as-is", e);
      return sub;
    }
  }

  window.reanchorSubstrate = reanchorSubstrate;
})();
