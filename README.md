# spectra-demo

GitHub Pages demo of the cue-vox chassis at compact scale. Same shape, smaller substrate.

**Status:** v0 — pre-fan-out scaffold. See `CONTRACTS.md` for the swarm boundaries.

## What this is

The chassis IS the demo. Not a screenshot tour. The pipeline view, the chat sidebar, the talk-like-a-pirate slider, the thermal token decay — all wired to the same primitives as production cue-vox, just running locally in the browser with a synthetic substrate.

## Trust model

- Local-only persistence. `sessionStorage` for tokens, dies with the tab.
- No real user data. Synthetic persona only.
- Open-model client-side (WebLLM/Qwen). No GPU host, no API key exposure.
- Three-cap compute guard with full scripted-mode fallback.
- Constitutional foundation + doctrine ladder mirrored at demo scale (see `docs/policies/`).

## Run

Static site. Open `index.html` or serve `python3 -m http.server`.

## Contributing (during swarm)

Read `CONTRACTS.md`. Edit only the files your slice owns. Don't touch each other's surfaces.
