// runtime-lab.js — the Inference panel. PURE MONITOR of the new infer/ pipeline.
//
// The chat (drawer-chat.js) is the source of truth; it broadcasts over the
// "maestro-inference" channel. We render whatever arrives — no model, no runtime
// of our own:
//   "snapshot" { db:[records], metrics:{queries,db,fresh,tool}, engine }
//   "served"   { source, hit, canonical, route, rating, tags, hits:[{canonical,why}] }
//
// Realtime window = the Virtual DB records (temporally neutral). Triple/bars =
// the served-source mix. Log = per-turn trace with the flux `why`.

import { make as makeLog } from "./log.js";
const log = makeLog("infer-panel");

// Panel build stamp — separate window from the chat, so it needs its OWN
// reload. If the header doesn't show THIS string, the panel is stale.
const PANEL_BUILD = "panel-6 · pairing + suite-latency";
console.log("%c runtime-lab " + PANEL_BUILD + " ", "background:#7d2fb4;color:#fff;font-weight:700;padding:3px 8px;border-radius:4px");

const $ = (id) => document.getElementById(id);

let liveMode = false;
let bus = null;
let helloTimer = null;

function pct(x) { return (x * 100).toFixed(1) + "%"; }

function setStatus(el, msg, cls) {
  const node = $(el);
  if (!node) return;
  node.textContent = msg;
  node.className = "badge " + (cls || "text-secondary");
}

// Pairing status display — one badge for the current state, plus a rolling log
// of every transition so the Monitor shows the whole pairing experience.
const PAIR_GLYPH = {
  connected: "● connected", pairing: "◌ pairing…", unpaired: "○ unpaired",
  failed: "✕ failed", unreachable: "⚠ unreachable", rejected: "✕ rejected", idle: "○ idle"
};
const PAIR_CLASS = {
  connected: "text-success", pairing: "text-warning", unpaired: "text-secondary",
  failed: "text-error", unreachable: "text-error", rejected: "text-error", idle: "text-secondary"
};
function paintPairing(msg) {
  const state = msg.state || (msg.paired ? "connected" : "unpaired");
  setStatus("pair-state", PAIR_GLYPH[state] || state, PAIR_CLASS[state] || "text-secondary");
  const b = $("pair-broker"); if (b) b.textContent = "broker " + (msg.broker || "—");
  if (!msg.text) return; // snapshot baseline carries no event text — badge only
  const pane = $("pair-log");
  if (!pane) return;
  const row = document.createElement("div");
  row.className = "ctx-row";
  const mark = document.createElement("span");
  mark.className = "badge " + (PAIR_CLASS[state] || "text-secondary");
  mark.textContent = state;
  const lbl = document.createElement("span");
  lbl.style.cssText = "margin-left:0.4em";
  lbl.textContent = msg.text;
  row.appendChild(mark); row.appendChild(lbl);
  pane.insertBefore(row, pane.firstChild);
  while (pane.childElementCount > 12) pane.removeChild(pane.lastChild);
}

function logline(msg) {
  const pane = $("lab-log");
  if (!pane) return;
  const d = document.createElement("div");
  d.className = "lab-log__line";
  d.textContent = msg;
  pane.insertBefore(d, pane.firstChild);
  while (pane.childElementCount > 80) pane.removeChild(pane.lastChild);
}

// ---------- render ----------

function paintMetrics(m) {
  if (!m) return;
  const q = m.queries || 1;
  $("m-queries").textContent = m.queries || 0;
  $("m-dbhits").textContent = m.db || 0;
  $("m-fresh").textContent = m.fresh || 0;
  $("m-tool").textContent = m.tool || 0;
  $("r-dbrate").textContent = pct((m.db || 0) / q);
  $("r-fresh").textContent = pct((m.fresh || 0) / q);
  $("r-tool").textContent = pct((m.tool || 0) / q);
  $("bar-db").style.width = pct((m.db || 0) / q);
  $("bar-fresh").style.width = pct((m.fresh || 0) / q);
  $("bar-tool").style.width = pct((m.tool || 0) / q);
}

// The realtime window: the Virtual DB records, temporally NEUTRAL (state +
// rating, never "Ns ago"). Newest first.
function paintDB(records) {
  records = records || [];
  $("ctx-count").textContent = records.length;
  $("m-records").textContent = records.length;
  $("ctx-empty").style.display = records.length ? "none" : "";
  const list = $("ctx-list");
  list.innerHTML = "";
  for (const r of records.slice().reverse()) {
    const row = document.createElement("div");
    row.className = "ctx-row";

    const head = document.createElement("div");
    head.className = "ctx-row__head";
    const q = document.createElement("span");
    q.className = "ctx-row__q";
    q.textContent = r.service + " · " + r.canonical;
    const badge = document.createElement("span");
    const isSummary = r.kind === "summary";
    badge.className = "badge " + (isSummary ? "text-warning" : r.state === "settled" ? "text-success" : "text-info");
    badge.textContent = (isSummary ? "↻ rollup · " : "") + r.state + (r.volatile ? " · volatile" : "") + (r.rating != null ? " · r" + r.rating : "");
    head.appendChild(q);
    head.appendChild(badge);
    row.appendChild(head);

    const val = document.createElement("div");
    val.className = "ctx-row__val";
    val.textContent = r.content || "";
    row.appendChild(val);

    list.appendChild(row);
  }
  paintServices(records);
}

// Service fleet derived from the records: one chip per service.
function paintServices(records) {
  const host = $("services");
  if (!host) return;
  const counts = {};
  for (const r of records) counts[r.service] = (counts[r.service] || 0) + 1;
  host.innerHTML = "";
  Object.keys(counts).sort((a, b) => counts[b] - counts[a]).forEach((name) => {
    const chip = document.createElement("span");
    chip.className = "stat";
    const n = document.createElement("span"); n.className = "stat__n"; n.textContent = counts[name];
    const l = document.createElement("span"); l.className = "stat__l"; l.textContent = name;
    chip.appendChild(n); chip.appendChild(l);
    host.appendChild(chip);
  });
}

function onServed(msg) {
  const tag = msg.source === "db" ? "DB·realtime"
    : msg.source === "tool" ? ("tool" + (msg.steer ? "·steer" + msg.steer.similarity.toFixed(2) : msg.via === "regex-cmd" ? "·cmd" : ""))
    : "model·" + (msg.source || "fresh");
  const why = (msg.hits || []).length ? " ⟵ " + msg.hits.map((h) => h.canonical + (h.score != null ? "(" + h.score.toFixed(1) + ")" : "")).join(", ") : "";
  const tags = (msg.tags || []).length ? " #" + msg.tags.join(" #") : "";
  const sp = msg.spectral || null;
  // Spectral read as TEXT (legible + pasteable) AND a swatch (eyeball-able):
  // hex, side, and estimate/confidence so you can read the colorspace position.
  const spText = (sp && sp.hex)
    ? " " + sp.hex + (sp.domain ? "·" + sp.domain + "(b" + (sp.belonging || 0).toFixed(2) + ")" : "")
        + "·" + sp.side + "(e" + sp.estimate.toFixed(2) + (sp.escalation != null ? " esc" + sp.escalation.toFixed(2) : "") + ")"
    : "";
  const rk = msg.risk && msg.risk.escalated ? " ⚠risk" + msg.risk.estimate.toFixed(2) + "→1.5B" : "";
  const nr = msg.steerNear ? " ~" + msg.steerNear.tool + "(" + msg.steerNear.similarity.toFixed(2) + ")" : "";
  const rs = msg.resolved ? " ↪from:\"" + String(msg.resolved.from).slice(0, 20) + "\"" : "";
  const line = document.createElement("div");
  line.className = "lab-log__line";
  if (sp && sp.hex) {
    const sw = document.createElement("span");
    sw.style.cssText = "display:inline-block;width:0.7em;height:0.7em;border-radius:2px;margin-right:0.35em;vertical-align:middle;background:" + sp.hex;
    line.appendChild(sw);
  }
  line.appendChild(document.createTextNode("[" + tag + (msg.hit ? "·cache" : "") + "]" + spText + rk + nr + rs + " \"" + String(msg.canonical || "").slice(0, 28) + "\" r" + (msg.rating != null ? msg.rating : "?") + tags + why));
  const pane = $("lab-log");
  if (pane) { pane.insertBefore(line, pane.firstChild); while (pane.childElementCount > 80) pane.removeChild(pane.lastChild); }
}

// ---------- live wiring ----------

function enterLive(engineReady) {
  if (!liveMode) {
    liveMode = true;
    const w = $("waiting"); if (w) w.classList.add("hidden");
    const b = $("live-badge"); if (b) b.classList.remove("hidden");
    logline("◉ live — observing the pipeline");
  }
  setStatus("small-status", engineReady ? "● ready" : "loading…", engineReady ? "text-success" : "text-warning");
  setStatus("large-status", "0.5B+1.5B", "text-secondary");
}

function setupBus() {
  if (typeof BroadcastChannel === "undefined") {
    const w = $("waiting"); if (w) w.textContent = "BroadcastChannel unavailable — cannot observe the chat.";
    return;
  }
  bus = new BroadcastChannel("maestro-inference");
  bus.onmessage = (e) => {
    const msg = e.data || {};
    if (msg.kind === "snapshot") {
      enterLive(msg.engine);
      paintMetrics(msg.metrics);
      paintDB(msg.db);
      if (msg.pairing) paintPairing(msg.pairing);
      if (msg.embed) setStatus("large-status", "embed " + msg.embed + (msg.steer ? " · steer ✓" : " · steer —"),
        (msg.embed === "ready" && msg.steer) ? "text-success" : msg.embed === "unavailable" ? "text-error" : "text-warning");
    } else if (msg.kind === "pairing") {
      paintPairing(msg);
    } else if (msg.kind === "served") {
      enterLive(true);
      onServed(msg);
    } else if (msg.kind === "rollup") {
      enterLive(true);
      logline("↻ rollup — consolidated " + (msg.entries || 0) + " entries → summary" + (msg.summary ? ": " + String(msg.summary).slice(0, 60) : ""));
    } else if (msg.kind === "suite-start") {
      const r = $("suite-results"); if (r) r.innerHTML = "";
      setStatus("suite-score", "running…", "text-warning");
    } else if (msg.kind === "suite-step") {
      const r = $("suite-results");
      if (r) {
        const row = document.createElement("div");
        row.className = "ctx-row";
        const mark = document.createElement("span");
        mark.className = "badge " + (msg.pass ? "text-success" : "text-error");
        mark.textContent = msg.pass ? "✓" : "✗";
        const lbl = document.createElement("span");
        lbl.style.cssText = "margin-left:0.4em";
        var ms = (msg.ms != null) ? "  " + msg.ms + "ms" : "";
        lbl.textContent = msg.label + " — \"" + msg.q + "\" → " + msg.source + ms;
        row.appendChild(mark); row.appendChild(lbl);
        r.appendChild(row);
      }
    } else if (msg.kind === "suite-done") {
      const all = msg.passed === msg.total;
      setStatus("suite-score", msg.passed + "/" + msg.total, all ? "text-success" : "text-warning");
      const btn = $("suite-run"); if (btn) btn.disabled = false;
      logline("suite · " + msg.passed + "/" + msg.total + " green");
    }
  };
  let pings = 0;
  helloTimer = setInterval(() => {
    if (liveMode || pings++ > 120) { clearInterval(helloTimer); helloTimer = null; return; }
    try { bus.postMessage({ kind: "panel-hello" }); } catch (e) { /* closed */ }
  }, 800);
}

function wire() {
  // Build stamp stays in the console (logged at module load), not the title —
  // the header reads simply "Monitor".
  setupBus();
  // Run-suite button → tell the chat to run the validation suite (reverse channel).
  const sb = $("suite-run");
  if (sb) sb.addEventListener("click", () => {
    if (!bus) return;
    sb.disabled = true;
    setStatus("suite-score", "running…", "text-warning");
    try { bus.postMessage({ kind: "run-suite" }); } catch (e) { sb.disabled = false; }
  });
  log.boot("inference panel · observing maestro-inference (new pipeline) · " + PANEL_BUILD);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
else wire();
