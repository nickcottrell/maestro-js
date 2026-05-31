// runtime-lab.js — the Inference panel. PURE MONITOR.
//
// This surface does NOT run a model or a runtime of its own. The runtime lives
// in the chat (drawer-chat.js) and POWERS the actual chat interface — converse
// replies serve DB-first, misses crystallize in the background. This panel just
// listens on a BroadcastChannel and renders what the chat's runtime is doing:
//   - the falsifiable triple + ledger (realtime dashboard)
//   - the models' realtime context (the live buffer)
//   - a log of each converse reply and how it was served
//
// No Ask box, no synthetic stream — the chat input is the only interface.

import { make as makeLog } from "./log.js";
const log = makeLog("infer-panel");

const $ = (id) => document.getElementById(id);

let liveMode = false;
let inferBus = null;
let helloTimer = null;

function pct(x) { return (x * 100).toFixed(1) + "%"; }

const STATUS_CLASS = { ok: "text-success", loading: "text-warning", err: "text-error" };
function setStatus(el, msg, cls) {
  const node = $(el);
  if (!node) return;
  node.textContent = msg;
  node.className = "badge " + (STATUS_CLASS[cls] || "text-secondary");
}

function logLine(msg) {
  const pane = $("lab-log");
  if (!pane) return;
  const line = document.createElement("div");
  line.className = "lab-log__line";
  line.textContent = msg;
  pane.insertBefore(line, pane.firstChild);
  while (pane.childElementCount > 60) pane.removeChild(pane.lastChild);
}

// ---------- rendering (driven entirely by the chat's broadcasts) ----------

function paintDash(s) {
  $("m-queries").textContent = s.queries;
  $("m-dbhits").textContent = s.dbHits;
  $("m-bufferhits").textContent = s.bufferHits;
  $("m-cold").textContent = s.coldServes;
  $("m-commits").textContent = s.commits;
  $("m-buffer").textContent = s.bufferSize;
  $("m-small").textContent = s.smallInvocations;
  $("m-large").textContent = s.largeInvocations;
  $("m-revisecycles").textContent = s.reviseCycles;

  $("r-dbrate").textContent = pct(s.dbHitRate);
  $("r-inffree").textContent = pct(s.inferenceFreeRate);
  $("r-largeq").textContent = s.largePerQuery.toFixed(3);

  const q = s.queries || 1;
  $("bar-db").style.width = pct(s.dbHits / q);
  $("bar-buffer").style.width = pct(s.bufferHits / q);
  $("bar-cold").style.width = pct(s.coldServes / q);
}

// Per-service strip: one chip per service stream, showing its query/hit/commit
// counts. Volatile services (live substrate) are flagged.
function paintServices(services) {
  const host = $("services");
  if (!host) return;
  host.innerHTML = "";
  services
    .slice()
    .sort((a, b) => b.queries - a.queries)
    .forEach((s) => {
      const chip = document.createElement("span");
      chip.className = "stat";
      const flag = s.volatile ? "~" : "◆";
      chip.innerHTML = "";
      const n = document.createElement("span");
      n.className = "stat__n";
      n.textContent = s.queries;
      const l = document.createElement("span");
      l.className = "stat__l";
      l.textContent = flag + s.name + (s.commits ? " ·" + s.commits + "c" : "");
      chip.appendChild(n);
      chip.appendChild(l);
      host.appendChild(chip);
    });
}

// The monitor's heart: a live feed of the mock-DB entries living in the realtime
// window, summarized in TEMPORALLY NEUTRAL language — state + counts, never
// "5s ago" / "just now" (those go stale on re-read). Per the temporally-neutral
// descriptions policy. State words (held in realtime / settled) and revision
// counts stay true whenever the line is read.
function neutralSummary(it) {
  const state = it.state === "committed" ? "settled" : "held in realtime";
  const rev = it.cycles ? "revised " + it.cycles + "×" : "unrevised";
  return state + " · " + rev;
}

function paintMockDB(items) {
  items = items || [];
  $("ctx-count").textContent = items.length;
  $("ctx-empty").style.display = items.length ? "none" : "";
  const list = $("ctx-list");
  list.innerHTML = "";
  for (const it of items) {
    const row = document.createElement("div");
    row.className = "ctx-row";

    const head = document.createElement("div");
    head.className = "ctx-row__head";
    const q = document.createElement("span");
    q.className = "ctx-row__q";
    q.textContent = it.service + " · " + it.key;
    const badge = document.createElement("span");
    badge.className = "badge " + (it.state === "committed" ? "text-success" : "text-info");
    badge.textContent = neutralSummary(it);
    head.appendChild(q);
    head.appendChild(badge);
    row.appendChild(head);

    const val = document.createElement("div");
    val.className = "ctx-row__val" + (it.cycles ? " ctx-row__val--revised" : "");
    val.textContent = it.value || "…awaiting first draft";
    row.appendChild(val);

    list.appendChild(row);
  }
}

// ---------- live observation ----------

function enterLiveMode() {
  if (liveMode) return;
  liveMode = true;
  const waiting = $("waiting");
  if (waiting) waiting.classList.add("hidden");
  const badge = $("live-badge");
  if (badge) badge.classList.remove("hidden");
  setStatus("small-status", "● live", "ok");
  logLine("◉ live — powering the chat");
}

function setupBus() {
  if (typeof BroadcastChannel === "undefined") {
    const w = $("waiting");
    if (w) w.textContent = "BroadcastChannel unavailable in this browser — cannot observe the chat.";
    return;
  }
  inferBus = new BroadcastChannel("maestro-inference");
  inferBus.onmessage = (e) => {
    const msg = e.data || {};
    if (msg.kind === "snapshot") {
      enterLiveMode();
      if (msg.dash) paintDash(msg.dash);
      if (msg.dbItems) paintMockDB(msg.dbItems);
      if (msg.services) paintServices(msg.services);
      // Only assert "online" here. The loading/progress/failed states are owned
      // by the dedicated reviser-* messages so the 1.5s heartbeat can't stomp them.
      if (msg.largeReady) setStatus("large-status", "● reviser online", "ok");
    } else if (msg.kind === "soften") {
      enterLiveMode();
      logLine("~ soften: " + String(msg.raw || "").slice(0, 22) + " → " + String(msg.canonical || "").slice(0, 22) + " [" + msg.service + "]");
    } else if (msg.kind === "reviser-progress") {
      enterLiveMode();
      setStatus("large-status", "reviser " + Math.round(msg.progress * 100) + "%", "loading");
    } else if (msg.kind === "reviser-failed") {
      enterLiveMode();
      setStatus("large-status", "unavailable — single-model", "err");
      logLine("· reviser unavailable (" + msg.reason + ") — running single-model");
    } else if (msg.kind === "served") {
      enterLiveMode();
      const via = msg.via || "";
      const tag = via === "db" ? "DB·realtime"
        : via === "model" ? "model·fresh"
        : via.startsWith("tool:") ? "grounded·" + via.slice(5)
        : via;
      const svc = msg.service ? " {" + msg.service + "}" : "";
      logLine("[" + tag + "]" + svc + " " + String(msg.query || "").slice(0, 32));
    } else if (msg.kind === "notice") {
      logLine("· " + msg.text);
    }
  };

  // Ping hello so the chat brings the 1.5B reviser online. The chat heartbeats
  // snapshots regardless, so we go live as soon as one arrives. Keep pinging
  // until we're live (chat may open after us), then stop.
  let pings = 0;
  helloTimer = setInterval(() => {
    if (liveMode || pings++ > 120) { clearInterval(helloTimer); helloTimer = null; return; }
    try { inferBus.postMessage({ kind: "panel-hello" }); } catch (e) { /* closed */ }
  }, 800);
}

function wire() {
  setupBus();
  log.boot("inference panel · observing maestro-inference channel");
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", wire);
} else {
  wire();
}
