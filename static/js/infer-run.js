// infer-run.js — driver for the standalone pipeline loop (infer.html).
//
// Loads the single engine (both models), feeds typed input through the full
// pipeline, and shows EVERYTHING: the ingress decision, the flux hits (with the
// `why`), the source (db/fast/realtime/tool), latency, and the live Virtual DB.
// Stub tools stand in for the real substrate so the tool route is exercisable.
// This is the iteration loop — watch it work, tune the submodules, repeat.

import * as engine from "./infer/engine.js?v=v0.6.4";
import * as pipeline from "./infer/pipeline.js";
import * as db from "./infer/db.js";
import { make as makeLog } from "./log.js";

const log = makeLog("run");
const BUILD = "infer-loop-1";
console.log("%c infer-run " + BUILD + " ", "background:#7d2fb4;color:#fff;font-weight:700;padding:3px 8px;border-radius:4px");

// Stub tools — canned substrate so the tool route works without the legacy chat.
const TOOLS = {
  whats_hot: async () => "3 tracks heating up — forward-vol, embedding-canon, vrgb-lineage.",
  whats_drifting: async () => "embedding-canon has gone quiet this week.",
  today: async () => "Saturday. clear skies. light load, platform ops.",
};

const $ = (id) => document.getElementById(id);

function logline(msg) {
  const pane = $("log");
  const d = document.createElement("div");
  d.className = "log__line";
  d.textContent = msg;
  pane.insertBefore(d, pane.firstChild);
  while (pane.childElementCount > 80) pane.removeChild(pane.lastChild);
}

const SRC_CLASS = { db: "text-success", realtime: "text-info", fast: "text-warning", tool: "text-secondary" };

function renderTrace(res, ms) {
  const d = res.decision;
  $("t-source").textContent = res.source + (res.hit ? " (cache)" : "");
  $("t-source").className = "badge " + (SRC_CLASS[res.source] || "");
  $("t-route").textContent = d.route + (d.tool ? "/" + d.tool : "");
  $("t-rating").textContent = "r" + d.rating;
  $("t-tags").textContent = (d.tags || []).map((t) => "#" + t).join(" ");
  $("t-via").textContent = d.via;
  $("t-ms").textContent = ms + " ms";

  const hl = $("hits");
  hl.innerHTML = "";
  if (!res.hits || !res.hits.length) {
    hl.innerHTML = "<div class='text-secondary font-sm'>no flux context retrieved</div>";
  } else {
    for (const h of res.hits) {
      const row = document.createElement("div");
      row.className = "hit";
      const why = [];
      if (h.why.tags.length) why.push("tags:" + h.why.tags.join(","));
      if (h.why.keywords.length) why.push("kw:" + h.why.keywords.join(","));
      row.innerHTML = "<span class='hit__q'></span> <span class='text-secondary font-sm hit__why'></span>";
      row.querySelector(".hit__q").textContent = h.record.canonical;
      row.querySelector(".hit__why").textContent = "(" + (why.join(" · ") || "recency") + ")";
      hl.appendChild(row);
    }
  }
}

function renderDB() {
  const rows = db.snapshot();
  $("db-count").textContent = rows.length;
  const list = $("db-list");
  list.innerHTML = "";
  for (const r of rows.slice().reverse()) {
    const row = document.createElement("div");
    row.className = "db-row";
    const tag = document.createElement("span");
    tag.className = "badge " + (r.state === "settled" ? "text-success" : "text-info");
    tag.textContent = r.state + (r.volatile ? " · vol" : "");
    const body = document.createElement("span");
    body.className = "db-row__body";
    body.textContent = r.service + " · " + r.content;
    row.appendChild(tag);
    row.appendChild(body);
    list.appendChild(row);
  }
}

async function send() {
  const input = $("input");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  logline("→ " + text);
  $("reply").textContent = "…";
  const t0 = Date.now();
  let res;
  try { res = await pipeline.run(text, { tools: TOOLS }); }
  catch (e) { logline("pipeline error: " + e.message); $("reply").textContent = "(error: " + e.message + ")"; return; }
  const ms = Date.now() - t0;
  $("reply").textContent = res.reply || "(empty)";
  renderTrace(res, ms);
  renderDB();
  logline("← [" + res.source + (res.hit ? "·cache" : "") + "] " + ms + "ms · " + (res.reply || "").slice(0, 40));
}

async function boot() {
  $("load").disabled = true;
  $("status").textContent = "loading both models into one engine…";
  const ok = await engine.load((r) => {
    if (r && typeof r.progress === "number") $("status").textContent = "loading… " + Math.round(r.progress * 100) + "% " + (r.text || "");
  });
  if (!ok) {
    $("status").textContent = "engine unavailable (no WebGPU or load failed) — check console";
    $("status").className = "text-error";
    return;
  }
  $("status").textContent = "engine ready · 0.5B + 1.5B resident";
  $("status").className = "text-success";
  $("input").disabled = false;
  $("send").disabled = false;
  $("input").focus();
  logline("engine ready — type something");
}

function wire() {
  $("load").addEventListener("click", () => boot().catch((e) => logline("boot error: " + e.message)));
  $("send").addEventListener("click", () => send().catch((e) => logline("send error: " + e.message)));
  $("input").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); send(); } });
  $("clear").addEventListener("click", () => { db.clear(); renderDB(); logline("virtual DB cleared"); });
  logline("ready · load the engine to begin");
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
else wire();
