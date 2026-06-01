// infer/policies.js — the capsule's governance, made explicit.
//
// These mirror maestro's policy layers (doctrine / statute / regulation), but
// each one describes behavior the pipeline ACTUALLY enforces — not decoration.
// `enforced` names the code that carries it. The `policy` skill surfaces these
// so the system can explain how it decides. Adding an enforced policy = adding
// a gate/stage; this registry keeps them legible and citable.

export const POLICIES = [
  { name: "dumb-by-design", layer: "doctrine", enforced: "db.js + cache",
    rule: "Infer at write-time, serve reads dumb-fast. The model crystallizes answers into the local cache; repeats serve from the flat store with zero inference." },
  { name: "spectral-routing", layer: "doctrine", enforced: "spectral.js",
    rule: "Routing decisions are soft-bool reads of a tunable colorspace band, not hard thresholds. Uncertainty widens the band instead of coin-flipping a cutoff." },
  { name: "source-fidelity", layer: "doctrine", enforced: "grounded tools + cache",
    rule: "Answers come from grounded/cached sources where possible; the system does not fabricate substrate (names, dates, numbers) it was not given." },
  { name: "cost-governor", layer: "statute", enforced: "ingress route gate",
    rule: "The 0.5B handles single-answer turns; the 1.5B is reserved for multi-step work — cheap model + cache carry the easy mass." },
  { name: "correctness-risk-escalation", layer: "statute", enforced: "ingress risk axis",
    rule: "Checkable yes/no factual claims escalate to the 1.5B regardless of complexity — the 0.5B is confidently wrong on these." },
  { name: "deterministic-tools", layer: "statute", enforced: "ingress tool-steering",
    rule: "Tools route by embedding steer-vectors and explicit command parsing — never by the small model guessing a tool name." },
  { name: "temporally-neutral", layer: "statute", enforced: "db log + panel",
    rule: "Stored and logged descriptions use state and counts, never relative time — they stay true whenever re-read." },
  { name: "continuity", layer: "regulation", enforced: "resolve.js",
    rule: "Follow-up references (it / that / this) resolve against the recent topic by deterministic substitution before routing." },
];

export function list() { return POLICIES.slice(); }
export function byLayer(layer) { return POLICIES.filter((p) => p.layer === layer); }
export function get(name) { return POLICIES.find((p) => p.name === name) || null; }

if (typeof window !== "undefined") window.InferPolicies = { list, byLayer, get, POLICIES };
