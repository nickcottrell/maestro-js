# spectra-demo

A static deployment of the maestro pipeline window — projects, routines, bands, and horizon — running entirely in the browser against a synthetic substrate.

## What this is

The pipeline surface lifted from `tools/pipeline/web/` and served as a single static page. No backend, no API key, no telemetry. All interactions are local (slider deltas, note edits, routine toggles) and reset on reload.

Locked at the current Spectra theme.

## Run locally

```
python3 -m http.server 8000
```

Open <http://localhost:8000>.

## Layout

```
index.html                 lifted pipeline dashboard
static/
  css/pipeline.css         lifted layout + components
  css/spectra-theme.css    snapshot of the current VRGB tokens
  js/pipeline.js           render + interaction, reads data/substrate.json
data/
  substrate.json           synthetic mid-week (Wed 2026-05-27)
.github/workflows/pages.yml  static deploy
```
