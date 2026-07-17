// infer/engine.js — the single-engine, multi-model foundation.
//
// Validated by probe-dual.html: ONE MLCEngine holds both Qwens at once and you
// select per call with the `model:` field. This is the only correct way to run
// the cascade in-browser — two separate engines fight over the one WebGPU
// device and crash it. Everything in the infer/ pipeline calls through here.
//
// Roles (not just sizes): ingress = 0.5B fast triage; realtime = 1.5B workhorse.
// Calls are serialized — one engine can't run two inferences at once.
//
// RESILIENCE (2026-06-01): the 1.5B is an ENHANCEMENT, not a dependency. The
// whole cascade must run on the 0.5B alone. Three layers protect the boot:
//   1. Capability gate — constrained devices (phones) only attempt the 0.5B.
//      Loading ~1.35 GB of weights into a mobile tab is an OOM kill, not a
//      catchable error, so we never attempt it where it cannot survive.
//   2. Tiered, attempt-and-verify load — always bring up the 0.5B first; add
//      the 1.5B only where the device can plausibly hold it, and verify.
//   3. One-strike crash-loop breaker — a localStorage dirty bit wraps the heavy
//      load. An OOM tab-kill runs no JS afterward, so it cannot be caught; the
//      bit survives the reload. If it is still set on the next boot, the prior
//      attempt took the tab down — we stay scripted and require an explicit
//      retry instead of crash-looping.
//
// `generate(role)` is the single source of truth for the cascade tier: a
// "realtime" call transparently down-routes to the 0.5B when the 1.5B is not
// resident, so callers (realtime.js, summary.js) never branch on availability.

import { make as makeLog } from "../log.js";
const log = makeLog("engine");

const ESM = "https://esm.run/@mlc-ai/web-llm";

// Role → model id. Swap the realtime id to the 3B here if the machine has the
// headroom (probe with 0.5B+3B first). Keep roles stable; sizes are tunable.
export const MODELS = {
  ingress: "Qwen2.5-0.5B-Instruct-q4f16_1-MLC",
  realtime: "Qwen2.5-1.5B-Instruct-q4f16_1-MLC",
};

// localStorage key for the crash-loop breaker dirty bit. Set before the heavy
// GPU load, cleared the instant it succeeds OR throws a catchable error. If it
// is found set on boot, the previous attempt neither finished nor threw — the
// only thing that does that is an OS-level OOM tab-kill.
const DIRTY_KEY = "maestro-js:engine-load-inflight";

let engine = null;
let ready = false;
let resident = { ingress: false, realtime: false }; // which models are actually loaded
let lastTier = "scripted"; // "dual" | "small" | "scripted"
let queue = Promise.resolve(); // serialization chain — no concurrent generate()
let downRouteLogged = false;   // log the realtime→ingress down-route once

export function webgpuAvailable() {
  return typeof navigator !== "undefined" && !!navigator.gpu;
}

export function isReady() { return ready; }

// "dual" (0.5B + 1.5B) | "small" (0.5B only) | "scripted" (no engine).
export function tier() { return lastTier; }

// Snapshot of which models are resident — the truth the cascade reads.
export function residentModels() { return Object.assign({}, resident); }

// ---------- capability gate ----------

// Classify the device's ability to hold the heavy (dual-model) load.
// "constrained" → only the 0.5B is attempted. "capable" → both are attempted.
// Conservative by design: when in doubt about a touch/Apple device, constrain.
export function deviceClass() {
  if (typeof navigator === "undefined") return "constrained";
  const ua = navigator.userAgent || "";
  // Phones and small tablets. iPadOS 13+ masquerades as "Macintosh" but reports
  // touch points, so we catch it via maxTouchPoints rather than the UA string.
  const mobileUA = /iPhone|iPod|Android|Mobile|Silk|Kindle|iPad/i.test(ua);
  const iPadOSDesktop = /Macintosh/.test(ua) &&
    typeof navigator.maxTouchPoints === "number" && navigator.maxTouchPoints > 1;
  // navigator.deviceMemory (GB) is Chromium-only; absent on Safari. When present
  // and low, it is a strong constrained signal.
  const lowMem = typeof navigator.deviceMemory === "number" &&
    navigator.deviceMemory > 0 && navigator.deviceMemory < 4;
  if (mobileUA || iPadOSDesktop || lowMem) return "constrained";
  return "capable";
}

// ---------- crash-loop breaker ----------

function setDirty() { try { localStorage.setItem(DIRTY_KEY, String(Date.now())); } catch (e) { /* ignore */ } }
function clearDirty() { try { localStorage.removeItem(DIRTY_KEY); } catch (e) { /* ignore */ } }

// True when a previous boot started a heavy load that never finished or threw —
// i.e. it OOM-killed the tab. One-strike: presence of the bit trips the breaker.
export function breakerTripped() {
  try { return localStorage.getItem(DIRTY_KEY) != null; } catch (e) { return false; }
}

// ---------- load ----------

// load(onProgress, opts) — bring the engine up. Returns true if ANY model loaded
// (tier "dual" or "small"), false if we degraded to scripted. Never throws.
//   opts.force      → bypass the crash-loop breaker (explicit user retry).
//   opts.includeBig → override the capability gate for the 1.5B (true/false).
//                     Defaults to deviceClass() === "capable".
export async function load(onProgress, opts = {}) {
  if (ready) return true;
  if (!webgpuAvailable()) {
    log.warn("WebGPU unavailable — engine cannot load; staying scripted");
    lastTier = "scripted";
    return false;
  }

  const force = !!opts.force;

  // One-strike breaker. An OOM kill is uncatchable, so this dirty bit surviving
  // a reload is the only signal we get that last boot's load was fatal.
  if (!force && breakerTripped()) {
    log.warn("load breaker TRIPPED — previous attempt never finished (likely OOM); staying scripted. Explicit retry required.");
    lastTier = "scripted";
    return false;
  }

  let webllm;
  try {
    webllm = await import(ESM);
  } catch (e) {
    log.error("WebLLM ESM import failed", e);
    lastTier = "scripted";
    return false;
  }
  if (typeof webllm.CreateMLCEngine !== "function") {
    log.error("WebLLM has no CreateMLCEngine export");
    lastTier = "scripted";
    return false;
  }

  // Decide the target set. Always include the 0.5B. Add the 1.5B only when the
  // device can plausibly hold it (or the caller forced it on/off).
  const wantBig = force
    ? (opts.includeBig === true)        // forced retry: conservative unless told otherwise
    : (opts.includeBig != null ? !!opts.includeBig : deviceClass() === "capable");

  // Attempt the richest survivable set first, then degrade. The dirty bit wraps
  // each attempt: a catchable throw clears it (we handled it) and falls to the
  // next set; an OOM kill leaves it set for the breaker to catch next boot.
  const sets = wantBig
    ? [[MODELS.ingress, MODELS.realtime], [MODELS.ingress]]
    : [[MODELS.ingress]];

  for (const ids of sets) {
    const t0 = Date.now();
    log.beat("loading engine with " + ids.length + " model(s): " + ids.join(", ") + " · device=" + deviceClass());
    setDirty();
    try {
      engine = await webllm.CreateMLCEngine(ids, {
        initProgressCallback: (r) => { if (typeof onProgress === "function") onProgress(r); },
      });
      clearDirty();
      resident.ingress = ids.indexOf(MODELS.ingress) !== -1;
      resident.realtime = ids.indexOf(MODELS.realtime) !== -1;
      ready = true;
      lastTier = resident.realtime ? "dual" : "small";
      log.beat("engine ready · tier=" + lastTier + " · " + ids.join(", ") + " · " + ((Date.now() - t0) / 1000).toFixed(1) + "s");
      return true;
    } catch (e) {
      // Catchable failure — clear the bit so the breaker does not false-trip,
      // then fall through to the next (smaller) set.
      clearDirty();
      log.warn("load failed for set [" + ids.join(", ") + "] — falling back", e);
    }
  }

  lastTier = "scripted";
  log.error("all load attempts failed — degrading to scripted");
  return false;
}

// Explicit user-driven retry after the breaker tripped. Conservative by default
// (0.5B only); pass { includeBig: true } to attempt the 1.5B again knowingly.
export async function retry(onProgress, opts = {}) {
  clearDirty();
  return load(onProgress, Object.assign({ force: true, includeBig: false }, opts));
}

// ---------- generate ----------

// Resolve a requested role to a role whose model is actually resident. This is
// where the cascade degrades: a "realtime" call falls to the 0.5B when the 1.5B
// is not loaded, so no caller has to know the tier.
function resolveRole(role) {
  if (!MODELS[role]) return role; // raw model id — pass through
  if (role === "realtime" && !resident.realtime && resident.ingress) {
    if (!downRouteLogged) {
      log.beat("down-route · realtime → ingress (1.5B not resident; cascade running on 0.5B)");
      downRouteLogged = true;
    }
    return "ingress";
  }
  return role;
}

// generate(role, messages, opts) — role is "ingress" | "realtime" (or a raw
// model id). Serialized through the single engine; returns the completion text.
// Rejects if the engine isn't ready — callers wrap and degrade.
export function generate(role, messages, opts) {
  const resolved = resolveRole(role);
  const modelId = MODELS[resolved] || resolved;
  const run = async () => {
    if (!ready || !engine) throw new Error("[engine] not ready");
    const params = Object.assign(
      { model: modelId, messages: messages, stream: false, temperature: 0.3, max_tokens: 160 },
      opts || {}
    );
    const t0 = Date.now();
    const reply = await engine.chat.completions.create(params);
    const text = reply && reply.choices && reply.choices[0]
      ? (reply.choices[0].message.content || "")
      : "";
    log.info("gen " + resolved + (resolved !== role ? " (from " + role + ")" : "") + " · " + text.length + " chars · " + (Date.now() - t0) + "ms");
    return text;
  };
  // Chain regardless of prior outcome so one failure can't wedge the queue.
  const p = queue.then(run, run);
  queue = p.then(() => {}, () => {});
  return p;
}

// generateStream(role, messages, opts, onDelta) — same serialized queue, but
// streams: onDelta(deltaText, accumulated) fires per chunk so the surface can
// render as it goes (kills dead-air; the blinking cursor rides the tail).
// Returns the full text when done.
export async function generateStream(role, messages, opts, onDelta) {
  const resolved = resolveRole(role);
  const modelId = MODELS[resolved] || resolved;
  const run = async () => {
    if (!ready || !engine) throw new Error("[engine] not ready");
    const params = Object.assign(
      { model: modelId, messages: messages, stream: true, temperature: 0.3, max_tokens: 160 },
      opts || {}
    );
    const t0 = Date.now();
    let full = "";
    const stream = await engine.chat.completions.create(params);
    for await (const chunk of stream) {
      const ch = chunk && chunk.choices && chunk.choices[0];
      const d = ch && ch.delta ? (ch.delta.content || "") : "";
      if (d) { full += d; if (onDelta) { try { onDelta(d, full); } catch (e) { /* render guard */ } } }
    }
    log.info("stream " + resolved + " · " + full.length + " chars · " + (Date.now() - t0) + "ms");
    return full;
  };
  const p = queue.then(run, run);
  queue = p.then(() => {}, () => {});
  return p;
}

if (typeof window !== "undefined") {
  window.InferEngine = {
    load, retry, generate, generateStream, isReady, tier, residentModels,
    webgpuAvailable, deviceClass, breakerTripped, MODELS,
  };
}
