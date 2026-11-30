// infer/redact.js — the browser-side scrubber seam.
//
// Runs in JS, in the browser, BEFORE a summary is minted/hashed/logged — so PII
// never reaches the console wire, the port, or the card. Best-effort, not a wall:
// the air gap is the guarantee; this dials how clean the summary is for the
// moment the user chooses to export it off the gap. Tunable by level because the
// data is local and the user is sovereign.
//
// Level: "off" (keep everything — local, your call) · "low" (the core PII set) ·
// "high" (low + long digit runs). Patterns are cheap and conservative; they will
// miss things and occasionally over-match. That's the honest bar: "less", pushed
// toward "none", never "proven none".

import { make as makeLog } from "../log.js";
const log = makeLog("redact");

export function redact(text, level = "low") {
  if (level === "off") return { text: String(text || ""), hits: [], level };
  let out = String(text || "");
  const hits = [];
  const sub = (re, label, token) => { out = out.replace(re, () => { hits.push(label); return token; }); };

  // Order matters: email before handle (email holds @); card before phone (card
  // is a longer digit run and would be partly eaten by the phone pattern).
  sub(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, "email", "[email]");
  sub(/\bhttps?:\/\/[^\s)]+/g, "url", "[url]");
  sub(/\b\d{3}-\d{2}-\d{4}\b/g, "ssn", "[ssn]");
  sub(/\b(?:\d[ -]?){13,16}\b/g, "card", "[card]");
  sub(/\b(?:\+?\d{1,2}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, "phone", "[phone]");
  sub(/@[A-Za-z0-9_]{2,}/g, "handle", "[handle]");
  if (level === "high") sub(/\b\d{5,}\b/g, "longnum", "[num]");

  if (hits.length) log.info("scrubbed", { level, hits });
  return { text: out, hits, level };
}

if (typeof window !== "undefined") window.Redact = { redact };
