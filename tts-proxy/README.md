# edge-tts proxy

A ~200-line Deno service that gives the maestro-js demo **free Microsoft Edge
neural voices** (the "Samantha-class" British voices and friends). No API key,
no cost — it does the websocket + token dance that the browser can't do
cross-origin, and streams MP3 back.

## Why a backend at all

Microsoft's free Edge "Read Aloud" endpoint can't be called straight from the
page: it's CORS-locked and requires a signed `Sec-MS-GEC` token. This proxy
signs the token and relays the audio. It holds **no secret of ours** — the
`TrustedClientToken` baked into `server.ts` is the public value Microsoft ships
inside the Edge browser, identical to what the open-source `edge-tts` tool uses.

## Routes

| Route | Returns |
|---|---|
| `GET /tts?text=...&voice=en-GB-SoniaNeural[&rate=+0%][&pitch=+0Hz]` | `audio/mpeg` |
| `GET /voices` | full JSON voice list |
| `GET /` | health check |

## Deploy to Deno Deploy (free)

Two ways. Pick one.

### A. deployctl (fastest)

```
deno install -gArf jsr:@deno/deployctl
cd tts-proxy
deployctl deploy --project=maestro-js-tts server.ts
```

The first run opens a browser to authorize your Deno Deploy account. It prints
the live URL, e.g. `https://maestro-js-tts.deno.dev`.

### B. GitHub integration (push-to-deploy)

1. dash.deno.com -> New Project -> link the `nickcottrell/maestro-js` repo.
2. Entry point: `tts-proxy/server.ts`. Production branch: `main`.
3. Every push to `main` redeploys.

## Wire the demo to it

The client default is `https://maestro-js-tts.deno.dev/tts`
(in `static/js/voice.js`, `_edgeEndpoint`). If your Deno project name matches,
you're done. Otherwise either:

- edit `_edgeEndpoint` in `voice.js`, or
- override at runtime in the console:
  `SpectraVoice.setEdgeEndpoint("https://YOUR-PROJECT.deno.dev/tts")`

Then add your live origin to `ALLOWED_ORIGINS` in `server.ts` if it isn't
already (`https://nickcottrell.github.io` and localhost are pre-listed).

## Audition voices

In the browser console:

```
SpectraVoice.previewEdgeAll()                 // walk the curated set
SpectraVoice.previewEdge("en-GB-LibbyNeural") // one voice
SpectraVoice.setEdgeVoice("en-GB-LibbyNeural")// lock it in for the session
SpectraVoice.setUseEdge(false)                // fall back to system voice
```

If the proxy is ever down, `speak()` silently falls back to the browser's
built-in `speechSynthesis` — the demo never goes mute.

## Run locally

```
cd tts-proxy
deno run --allow-net server.ts
# serves on http://localhost:8000 by default
```

Point the demo at it with
`SpectraVoice.setEdgeEndpoint("http://localhost:8000/tts")`.
