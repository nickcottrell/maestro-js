# spectra-demo

A static GitHub Pages site that demonstrates the cue-vox chassis at compact
scale. Same shape as production, smaller substrate, local-only persistence.
The chassis IS the demo — not a screenshot tour, not a marketing page.

**Status:** v0.1.0 (pre-fan-out scaffold). See `CONTRACTS.md` for swarm
boundaries.

---

## What this is

A two-pane chassis running entirely in the browser:

- **Pipeline** (main) — Today, Projects, Routines, Bands, Horizon. Rendered
  from a synthetic flat-file substrate (`src/substrate.json`).
- **Chat** (aside) — Open-model client-side conversation. Default 0.5B Qwen
  via WebLLM, with a 1.5B variant as a tunable upgrade. Three-cap compute
  guard. Scripted fallback when caps trip.
- **Thermal tokens** — Half-life decay primitive shared across both surfaces.
  Tab-scoped storage.
- **Pirate slider** — Stupid decoder demonstrating how a slider input IS the
  dispatch, not a hidden tuning knob.
- **Presence dot** — One pulsing-dot primitive, multi-source. Replaces the
  spinner/avatar split.

Everything that production cue-vox does on a much larger substrate, the demo
does on a small one. The point is the *shape* of the chassis, not the
specifics of any particular week.

---

## Trust model

- **Local-only persistence.** `sessionStorage` for thermal tokens (dies on
  tab close). `localStorage` for the model-size preference and the daily-call
  counter (both bounded, both clearable).
- **Synthetic persona only.** No real user data ever lands here. The
  substrate is hand-authored to read like a real week without being any
  specific person's week.
- **No telemetry, no remote write.** Outbound network traffic is limited to
  the static asset GETs and (if the user opts in) the WebLLM model weights
  from a public CDN.
- **Constitution → doctrine → statute → regulation.** The full governance
  ladder is mirrored at demo scale under `docs/policies/`. Not skipping the
  ladder is the load-bearing move.

For the per-axiom specifics see `docs/policies/constitutional-foundation.md`.

---

## Run locally

The site is static. From the repo root:

```
python3 -m http.server 8000
```

then open <http://localhost:8000>. No build step, no package manager, no
toolchain.

Opening `index.html` directly via `file://` mostly works but ES module
imports are stricter under file URLs — use the local server for the smoother
path.

---

## Repo layout

```
index.html                         shell (Ninja A)
src/
  chassis.css                      surface layout + chrome (Ninja A)
  haberdash-compact.css            Haberdash subset port (Ninja A)
  presence.js                      multi-source presence primitive (Ninja A)
  tokens.js                        thermal token API (Ninja B)
  chat.js                          chat surface (Ninja B)
  pirate-slider.js                 slider → token bridge (Ninja B)
  webllm-loader.js                 model loader (Ninja B)
  scripted-fallback.json           cap-trip corpus (Ninja B)
  substrate.json                   synthetic week (Ninja C)
  pipeline.js                      pipeline renderer (Ninja C)
  seeds/                           substrate inputs (Ninja C)
docs/policies/
  constitutional-foundation.md     root axioms (Ninja A)
  doctrines/                       always-on doctrines (Ninja A)
  statutes/                        operational rules (Ninja A)
  regulations/                     procedural specifics (Ninja A)
.github/workflows/pages.yml        static deploy (Ninja A)
CONTRACTS.md                       swarm interface, frozen at v0.1.0
```

---

## Contributing (during swarm)

Read `CONTRACTS.md` first. It defines:

- **File ownership.** Each ninja owns specific files. No file is edited by
  more than one owner.
- **DOM hook manifest.** The shell ships every `data-cue-*` hook present.
  Renderers populate at runtime via DOM query. Renderers may only mutate
  inside their own `[data-cue-surface="…"]` subtree.
- **The `tokens.js` API.** Frozen surface. Owned by Ninja B, consumed by the
  others read-only.

If your change requires editing a file you don't own, surface it as a
contract question instead of editing across the boundary. Bump `VERSION` in
`CONTRACTS.md` when any contract surface changes.

---

## Conventions

- **Separation of concerns.** Semantic HTML, no inline styles, no
  class-as-presentation.
- **Reusable / composable elements.** 3DMATH philosophy. Components, not
  one-off blocks.
- **Haberdash design system.** The compact port lives in
  `src/haberdash-compact.css`. No external CDN dependency for the demo.
- **No emojis** in source files unless deliberately part of a payload.
