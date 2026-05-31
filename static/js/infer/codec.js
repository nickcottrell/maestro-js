// infer/codec.js — the shorthand codec (encode at egress, decode at the surface).
//
// The dense wire format the pipeline stores and the flux capacitor retrieves
// over. Line-oriented + sigil-delimited so it parses with a split (cheaper and
// more reliable from a small model than strict JSON). Same artifact at both
// ends: encode the answer core once, store it dense, decode at the talk-bot.
//
// Tunable submodule — sigils and which fields travel are config.

import { make as makeLog } from "../log.js";
const log = makeLog("codec");

const CFG = {
  REC: "§",     // record start
  SEP: " ¦ ",   // field delimiter (rare glyph → never collides with content)
  TOOL: "⚙",    // tool-call marker
};
export function configure(opts = {}) { for (const k in opts) if (k in CFG) CFG[k] = opts[k]; }
export function config() { return Object.assign({}, CFG); }

// encode({canonical, tags, rating, tool, answer}) → "§ q:… ¦ t:… ¦ r:… ¦ ⚙tool() ¦ a:…"
export function encode(r) {
  const parts = ["q:" + (r.canonical || "")];
  if (r.tags && r.tags.length) parts.push("t:" + r.tags.join(","));
  if (r.rating != null) parts.push("r:" + r.rating);
  if (r.tool) parts.push(CFG.TOOL + r.tool + "()");
  parts.push("a:" + (r.answer || ""));
  return CFG.REC + " " + parts.join(CFG.SEP);
}

// decode("§ …") → { canonical, tags[], rating, tool, answer }
export function decode(line) {
  const out = { canonical: "", tags: [], rating: null, tool: null, answer: "" };
  const body = String(line || "").replace(new RegExp("^\\" + CFG.REC + "\\s*"), "");
  for (const f of body.split(CFG.SEP)) {
    if (f.startsWith("q:")) out.canonical = f.slice(2);
    else if (f.startsWith("t:")) out.tags = f.slice(2).split(",").filter(Boolean);
    else if (f.startsWith("r:")) out.rating = parseInt(f.slice(2), 10);
    else if (f.startsWith(CFG.TOOL)) out.tool = f.slice(CFG.TOOL.length).replace(/\(\)$/, "");
    else if (f.startsWith("a:")) out.answer = f.slice(2);
  }
  return out;
}

if (typeof window !== "undefined") {
  window.InferCodec = { encode, decode, configure, config };
}
