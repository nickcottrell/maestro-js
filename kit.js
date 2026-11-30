/* kit.js — tiny, self-contained runtime clock for the Line One showcase.
 *
 * No dependency on app.js, the broker, or any module. Two pieces:
 *   1. A large "heartbeat" stopwatch that counts up and whose LABEL changes
 *      with the runtime state (idle for / thinking for / speaking for …).
 *      The count resets on each state change — the clock measures time-in-
 *      state, which is what the real runtime surfaces.
 *   2. A compact inline elapsed clock (session-long, never resets).
 *
 * The companion state-dot (if present) is driven to match the active state so
 * the showcase reads as one live surface.
 */
(function () {
  "use strict";

  // Demo state cycle. Each entry: the state-dot data-state + the clock label.
  // Durations are short so the showcase visibly moves through the cycle.
  var CYCLE = [
    { state: "idle",         label: "idle for",         hold: 4000 },
    { state: "recording",    label: "recording for",    hold: 2500 },
    { state: "transcribing", label: "transcribing for", hold: 2000 },
    { state: "thinking",     label: "thinking for",     hold: 3500 },
    { state: "speaking",     label: "speaking for",     hold: 3000 }
  ];

  function pad(n) { return n < 10 ? "0" + n : "" + n; }

  // Format elapsed ms as s → m:ss → h:mm:ss, the runtime-clock convention.
  function fmt(ms) {
    var total = Math.floor(ms / 1000);
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    if (h > 0) return h + ":" + pad(m) + ":" + pad(s);
    if (m > 0) return m + ":" + pad(s);
    return s + "s";
  }

  function start() {
    var timeEl  = document.getElementById("kitClockTime");
    var labelEl = document.getElementById("kitClockLabel");
    var dotEl   = document.getElementById("kitClockDot");
    var inlineEl = document.getElementById("kitClockInline");
    if (!timeEl) return;

    var idx = 0;
    var stateStart = Date.now();   // when the current state began (resets)
    var sessionStart = Date.now(); // never resets — the inline clock

    function applyState() {
      var step = CYCLE[idx];
      if (labelEl) labelEl.textContent = step.label;
      if (dotEl) dotEl.setAttribute("data-state", step.state);
      stateStart = Date.now();
    }

    function tick() {
      timeEl.textContent = fmt(Date.now() - stateStart);
      if (inlineEl) inlineEl.textContent = fmt(Date.now() - sessionStart);
      // Advance to the next state once this one has held long enough.
      if (Date.now() - stateStart >= CYCLE[idx].hold) {
        idx = (idx + 1) % CYCLE.length;
        applyState();
      }
    }

    applyState();
    tick();
    setInterval(tick, 250);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
