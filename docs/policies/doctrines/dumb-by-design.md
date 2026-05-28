# Dumb by Design (compact)

**Derives from:** `constitutional-foundation.md` (reserved powers).
**Status:** Always-on doctrine.

---

## Principle

The simplest, most durable solution is the one that requires the least
intelligence to operate. The demo is intentionally dumb where it can be:

- The pipeline reads a flat JSON file (`src/substrate.json`). It does not
  query a backend, does not infer missing fields, does not "smart-merge"
  anything. What's in the file is what renders.
- The pirate slider is a stupid decoder. Position 0..100 maps to a literal
  prompt prefix. There is no NLU layer "reading the user's intent."
- The fallback corpus (`src/scripted-fallback.json`) is a flat lookup table.
  When the compute cap trips, we serve the script. No inference, no
  paraphrase, no fuzz.
- The presence dot is one custom event with a boolean. Sources publish,
  the dot reacts. No state machine, no orchestrator.

## What dumb looks like in this demo

- Tokens decay on read using a closed-form half-life. No background timer,
  no scheduler, no "smart eviction."
- Slider value is committed synchronously to the thermal token before any
  consumer reads it. No race, no event bus debounce.
- The substrate file is anchored to a fixed week. No "what day is it?"
  inference at render time.

## Anti-patterns we refuse

- Reaching for an LLM to format what could have been a static string.
- Adding a caching layer over a query that could have been a static file.
- Building 3-fallback URL resolvers — fix the data, not the resolver.
- Hiding state in closures when a flat dataset would do.
- "Smart" composition where a switch statement is honest.

## Cost of dumb

Dumb is *hard*. It takes more design work up front, and it shows the seams.
Both are features. The seams are how the user audits what the system is doing.

---

**Established:** 2026-05-28
**Mirror of:** `maestro/docs/policies/dumb-by-design.md`
