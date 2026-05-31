// infer/engine.js — the single-engine, multi-model foundation.
//
// Validated by probe-dual.html: ONE MLCEngine holds both Qwens at once and you
// select per call with the `model:` field. This is the only correct way to run
// the cascade in-browser — two separate engines fight over the one WebGPU
// device and crash it. Everything in the infer/ pipeline calls through here.
//
// Roles (not just sizes): ingress = 0.5B fast triage; realtime = 1.5B workhorse.
// Calls are serialized — one engine can't run two inferences at once.

import { make as makeLog } from "../log.js";
const log = makeLog("engine");

const ESM = "https://esm.run/@mlc-ai/web-llm";

// Role → model id. Swap the realtime id to the 3B here if the machine has the
// headroom (probe with 0.5B+3B first). Keep roles stable; sizes are tunable.
export const MODELS = {
  ingress: "Qwen2.5-0.5B-Instruct-q4f16_1-MLC",
  realtime: "Qwen2.5-1.5B-Instruct-q4f16_1-MLC",
};

let engine = null;
let ready = false;
let queue = Promise.resolve(); // serialization chain — no concurrent generate()

export function webgpuAvailable() {
  return typeof navigator !== "undefined" && !!navigator.gpu;
}

export function isReady() { return ready; }

// Load BOTH models into one engine. Returns true on success, false if WebGPU /
// import / load fails (caller decides how to degrade — never throws).
export async function load(onProgress) {
  if (ready) return true;
  if (!webgpuAvailable()) {
    log.warn("WebGPU unavailable — engine cannot load");
    return false;
  }
  let webllm;
  try {
    webllm = await import(ESM);
  } catch (e) {
    log.error("WebLLM ESM import failed", e);
    return false;
  }
  if (typeof webllm.CreateMLCEngine !== "function") {
    log.error("WebLLM has no CreateMLCEngine export");
    return false;
  }
  const ids = [MODELS.ingress, MODELS.realtime];
  const t0 = Date.now();
  try {
    log.beat("loading one engine with " + ids.length + " models: " + ids.join(", "));
    engine = await webllm.CreateMLCEngine(ids, {
      initProgressCallback: (r) => { if (typeof onProgress === "function") onProgress(r); },
    });
    ready = true;
    log.beat("engine ready · both models resident · " + ((Date.now() - t0) / 1000).toFixed(1) + "s");
    return true;
  } catch (e) {
    log.error("engine load failed", e);
    return false;
  }
}

// generate(role, messages, opts) — role is "ingress" | "realtime" (or a raw
// model id). Serialized through the single engine; returns the completion text.
// Rejects if the engine isn't ready — callers wrap and degrade.
export function generate(role, messages, opts) {
  const modelId = MODELS[role] || role;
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
    log.info("gen " + role + " · " + text.length + " chars · " + (Date.now() - t0) + "ms");
    return text;
  };
  // Chain regardless of prior outcome so one failure can't wedge the queue.
  const p = queue.then(run, run);
  queue = p.then(() => {}, () => {});
  return p;
}

if (typeof window !== "undefined") {
  window.InferEngine = { load, generate, isReady, webgpuAvailable, MODELS };
}
