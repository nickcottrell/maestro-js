// infer/vpool.js — the browser Virtual Token Pool (the hot layer).
//
// Holds summary tokens in memory (dies with the session), and for each one:
//   1. redact() the summary          (scrub before anything persists)
//   2. mintToken() to the contract    (hash over the redacted text)
//   3. pool it                        (hot, prunes on expiry)
//   4. NARRATE it to the console      (the wire the Jeff tokenizer consumes)
//
// Step 4 is the whole point of the console: one stable, grep-able line per token
// is the serialization the Jeff tokenizer consumes. Zero transcript reaches
// here — only summaries. Raw turns never enter this pool.

import { mintToken } from "./token-schema.js";
import { redact } from "./redact.js";
import { make as makeLog } from "../log.js";
const log = makeLog("vpool");

const POOL = [];
let REDACT_LEVEL = "low";   // tunable export dial (see redact.js)
let SESSION = "";

export function configure({ redactLevel, session } = {}) {
  if (redactLevel) REDACT_LEVEL = redactLevel;
  if (session != null) SESSION = session;
}

// The wire marker. One prefix the tokenizer greps for; everything after is the
// token JSON. Stable on purpose — it is a contract, not a log aesthetic.
export const WIRE = "⟦TOKEN⟧";

// Mint one virtual token from a summary. Redacts, mints, pools, narrates.
export async function mint(summaryText, { tags = [], entries = 0 } = {}) {
  const red = redact(summaryText, REDACT_LEVEL);
  const tok = await mintToken({
    tier: "virtual",
    content: red.text,
    tags: tags.concat(red.hits.length ? ["redacted"] : []),
    session: SESSION,
  });
  POOL.push(tok);
  prune();
  // THE WIRE: prefix + token JSON, one line. No transcript, ever.
  console.log(WIRE + " " + JSON.stringify(tok));
  log.beat("virtual · " + tok.content_hash.slice(7, 19) + " · " + tok.content.length + " chars"
    + (red.hits.length ? " · scrubbed " + red.hits.join(",") : ""));
  return tok;
}

function prune() {
  const now = Date.now();
  for (let i = POOL.length - 1; i >= 0; i--) {
    if (Date.parse(POOL[i].expires_at) <= now) POOL.splice(i, 1);
  }
}
export function live() { prune(); return POOL.slice(); }
export function clear() { POOL.length = 0; }

if (typeof window !== "undefined") window.VPool = { mint, live, clear, configure, WIRE };
