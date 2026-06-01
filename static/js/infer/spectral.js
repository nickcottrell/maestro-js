// infer/spectral.js — soft-bool gating over a hex colorspace.
//
// VRGB at the base primitive level. A fuzzy signal becomes a position on a
// spectrum: hue = the estimate (low↔high), saturation = confidence. A TUNABLE
// BAND gates it — and the band WIDENS as confidence drops, so uncertainty
// literally broadens the soft zone instead of collapsing to a coin flip at a
// hard threshold. "A bool is a degenerate zero-width band." Cheap by design:
// pure arithmetic, no inference. The estimate/confidence are computed upstream
// from free features; this module just maps signal → hex → soft-bool.
//
// Tunable submodule: threshold, margin, how much low-confidence widens, and the
// hue endpoints are all config (live via InferSpectral.configure).

import { make as makeLog } from "../log.js";
const log = makeLog("spectral");

const CFG = {
  THRESHOLD: 0.5,      // band center on the 0..1 estimate axis
  MARGIN: 0.12,        // base half-width of the soft (boundary) zone
  UNSURE_WIDEN: 0.25,  // low confidence widens the soft zone by up to this much
  HUE_LOW: 140,        // estimate 0 → green-ish (low / cheap / false)
  HUE_HIGH: 8,         // estimate 1 → red-ish (high / costly / true)
  LIGHT: 52,           // fixed lightness; saturation carries confidence
  BOUNDARY: "escalate", // soft-zone policy: "escalate" (toward high) | "cheap" (toward low)
};
export function configure(opts = {}) { for (const k in opts) if (k in CFG) CFG[k] = opts[k]; log.info("configured · " + JSON.stringify(CFG)); }
export function config() { return Object.assign({}, CFG); }

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// HSL → #rrggbb (no deps).
function hslHex(h, s, l) {
  s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => { const kk = k(n); return l - a * Math.max(-1, Math.min(kk - 3, Math.min(9 - kk, 1))); };
  const to = (x) => Math.round(255 * x).toString(16).padStart(2, "0");
  return "#" + to(f(0)) + to(f(8)) + to(f(4));
}

// Direct HSL→hex, for callers composing a swatch from multiple axes (e.g. the
// semantic swatch: H=domain, S=belonging, L=escalation).
export function hsl(h, s, l) { return hslHex(h, s, l); }

// hex(estimate, confidence) → the spectral address of a soft signal.
export function hex(estimate, confidence) {
  const e = clamp01(estimate), c = clamp01(confidence);
  const hue = CFG.HUE_LOW + (CFG.HUE_HIGH - CFG.HUE_LOW) * e;
  return hslHex(hue, Math.round(c * 100), CFG.LIGHT);
}

// gate(estimate, confidence) → { side, estimate, confidence, margin, hex }
//   side: "low" | "high" | "boundary". The boundary policy (escalate/cheap)
//   is applied by the CALLER via decide(); we just report the read so the
//   caller can log/surface the raw soft-bool.
export function gate(estimate, confidence, band) {
  // band optionally overrides the default complexity band, so the same
  // primitive serves multiple axes (complexity, correctness-risk, …).
  const TH = band && band.threshold != null ? band.threshold : CFG.THRESHOLD;
  const MG = band && band.margin != null ? band.margin : CFG.MARGIN;
  const UW = band && band.unsureWiden != null ? band.unsureWiden : CFG.UNSURE_WIDEN;
  const e = clamp01(estimate), c = clamp01(confidence);
  const margin = MG + (1 - c) * UW;
  const lo = TH - margin, hi = TH + margin;
  let side;
  if (e >= hi) side = "high";
  else if (e <= lo) side = "low";
  else side = "boundary";
  return { side, estimate: e, confidence: c, margin: +margin.toFixed(3), hex: hex(e, c) };
}

// Resolve a boundary read to a hard side using the configured policy.
export function resolve(read) {
  if (read.side !== "boundary") return read.side;
  return CFG.BOUNDARY === "cheap" ? "low" : "high";
}

if (typeof window !== "undefined") window.InferSpectral = { hex, gate, resolve, configure, config };
