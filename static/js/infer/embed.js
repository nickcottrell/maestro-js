// infer/embed.js — the semantic substrate (transformers.js / MiniLM).
//
// Validated by probe-embed2.html: all-MiniLM-L6-v2 loads in the static capsule
// on WASM (~23MB, no WebGPU dependency) and gives real semantic distance —
// sciences cluster, "apples" sits far. Two jobs:
//   topicHue(text) → nearest DOMAIN ANCHOR (stable semantic hue) + belonging
//   embed(text)    → the raw 384-d vector (fine distance for flux + tool-match)
// Anchors give a stable, legible hue (physics & chemistry share the science
// family); the vector keeps the fine distance the 1-D hue can't hold.
//
// Loads lazily/in the background; everything degrades gracefully to null until
// ready, so the reply path NEVER waits on or breaks from the embedder.

import { make as makeLog } from "../log.js";
const log = makeLog("embed");

const ESM = "https://cdn.jsdelivr.net/npm/@huggingface/transformers";
const MODEL = "Xenova/all-MiniLM-L6-v2";

// Domains anchored around the hue wheel by relatedness (science↔tech adjacent,
// food far from science). Validated placement from the probe.
// Each anchor is a short BAG of representative terms (not one word) so it
// matches real phrasing better than a bare word. These are HONEST, general
// descriptors of each domain — NOT reverse-engineered from the demo's test
// queries. Whatever the demo's prompts then land on is real signal. `name` is
// the label/hue key; `terms` is what gets embedded.
const ANCHORS = [
  { name: "science",    hue: 135, terms: "science physics chemistry biology research experiment" },
  { name: "technology", hue: 195, terms: "technology software computer engineering code data systems" },
  { name: "finance",    hue: 255, terms: "finance money markets stocks economy banking investment" },
  { name: "law",        hue: 290, terms: "law legal rights policy regulation court contract" },
  { name: "health",     hue: 345, terms: "health medicine body wellness disease doctor" },
  { name: "sports",     hue: 70,  terms: "sports games athletics team player fitness" },
  { name: "food",       hue: 28,  terms: "food cooking recipe meal eating kitchen" },
  { name: "art",        hue: 100, terms: "art music painting creative design writing" },
];

let extractor = null;
let ready = false;
let failed = false;
let loading = null;
let anchorVecs = null;
const cache = new Map(); // text -> vector (topics repeat; embed once)

export function isReady() { return ready; }
export function steerReady() { return !!toolVecs; }
export function status() { return ready ? "ready" : (failed ? "unavailable" : (loading ? "loading" : "idle")); }
export function anchors() { return ANCHORS.slice(); }

// Load MiniLM + embed the anchors once. Non-blocking, idempotent, never throws.
export async function load(onProgress) {
  if (ready) return true;
  if (loading) return loading;
  loading = (async () => {
    let tf;
    try { tf = await import(ESM); }
    catch (e) { log.error("transformers.js import failed — embeddings unavailable", e); failed = true; return false; }
    try {
      extractor = await tf.pipeline("feature-extraction", MODEL, { progress_callback: onProgress });
    } catch (e) { log.error("MiniLM load failed", e); failed = true; return false; }
    try { anchorVecs = await rawEmbed(ANCHORS.map((a) => a.terms)); }
    catch (e) { log.error("anchor embed failed", e); failed = true; return false; }
    ready = true;
    log.beat("embed ready · MiniLM · " + ANCHORS.length + " anchors · dim " + (anchorVecs[0] ? anchorVecs[0].length : "?"));
    return true;
  })();
  return loading;
}

async function rawEmbed(texts) {
  const out = await extractor(texts, { pooling: "mean", normalize: true });
  return out.tolist();
}

function cos(a, b) {
  let d = 0; for (let i = 0; i < a.length; i++) d += a[i] * b[i];
  return d; // vectors are normalized → dot product IS cosine
}

// embed(text) → normalized vector, or null if the model isn't ready yet.
export async function embed(text) {
  if (!ready) return null;
  const key = String(text || "");
  if (cache.has(key)) return cache.get(key);
  try {
    const v = (await rawEmbed([key]))[0];
    cache.set(key, v);
    return v;
  } catch (e) { log.warn("embed failed", e); return null; }
}

// topicHue(text) → { hue, domain, belonging, vector } or null.
// hue = nearest anchor's hue (stable semantic placement); belonging = how
// strongly it fits that domain (→ saturation upstream).
export async function topicHue(text) {
  const v = await embed(text);
  if (!v || !anchorVecs) return null;
  let best = null;
  for (let i = 0; i < ANCHORS.length; i++) {
    const s = cos(v, anchorVecs[i]);
    if (!best || s > best.s) best = { a: ANCHORS[i], s };
  }
  return { hue: best.a.hue, domain: best.a.name, belonging: best.s, vector: v };
}

// ---------- tool steering (spectral tool-matching) ----------
//
// Each tool's Op package ships a text STEER descriptor of what it's for; we
// embed those into vectors. matchTool() returns the nearest tool + similarity +
// margin-to-runner-up, so the caller can soft-gate (boundary stays chat). The
// vector lives WITH the tool — add a tool, add its descriptor, it's routable;
// no central router to maintain.
let toolVecs = null; // [{ name, vec }]

export async function registerSteers(steers) {
  if (!ready) await load();
  if (!ready || !steers || !steers.length) return false;
  try {
    const vecs = await rawEmbed(steers.map((s) => s.steer));
    toolVecs = steers.map((s, i) => ({ name: s.name, vec: vecs[i] }));
    log.beat("tool steers embedded · " + steers.length + " tools");
    return true;
  } catch (e) { log.error("steer embed failed", e); return false; }
}

// matchTool(text) → { tool, similarity, runnerUp, margin } | null
export async function matchTool(text) {
  if (!ready || !toolVecs) return null;
  const v = await embed(text);
  if (!v) return null;
  const scored = toolVecs.map((t) => ({ name: t.name, sim: cos(v, t.vec) })).sort((a, b) => b.sim - a.sim);
  const top = scored[0], runner = scored[1] || { name: null, sim: 0 };
  return { tool: top.name, similarity: top.sim, runnerUp: runner.name, margin: top.sim - runner.sim };
}

if (typeof window !== "undefined") window.InferEmbed = { load, embed, topicHue, matchTool, registerSteers, isReady, steerReady, status, anchors };
