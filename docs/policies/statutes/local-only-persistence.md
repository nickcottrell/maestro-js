# Local-Only Persistence

**Derives from:** `doctrines/data-sensitivity.md`.
**Status:** Operational statute.

---

## Rule

**No network call writes user data anywhere.** Every byte of user-touched
state lives in the browser, scoped to either the session or the device.

## Allowed writes

| Surface | Storage | Scope | Cleared |
|---|---|---|---|
| Tokens (`src/tokens.js`) | `sessionStorage["spectra-demo:tokens"]` | per tab | tab close |
| Model-size preference | `localStorage["spectra-demo:model-size"]` | per device | user clears site data |
| Daily-call counter | `localStorage["spectra-demo:daily-calls"]` | per device | user clears site data |
| Pirate slider position | thermal token (sessionStorage) | per tab | tab close |

## Forbidden writes

- `fetch` / `XMLHttpRequest` with method `POST`, `PUT`, `PATCH`, or `DELETE`
  carrying user-typed content. Period.
- WebSocket open. There is no upstream socket.
- `navigator.sendBeacon`. None of those.
- Form submission with `action` pointing off-origin.
- Service workers that sync to a backend.

## Allowed network

- `GET` for static site assets (CSS, JS, JSON) served from the same origin.
- `GET` for WebLLM model weights from the configured CDN. This is the only
  cross-origin request and it carries no user data.

## Verification

Anyone auditing the demo can:
1. Open DevTools → Network and watch every request.
2. Search the codebase for `fetch(`, `XMLHttpRequest`, `sendBeacon`,
   `WebSocket`. The only hits should be the static asset paths and the
   WebLLM model URL.
3. Type into the chat, send, and confirm no outbound POST appears.

If any future change adds an outbound write of user content, it violates
this statute and the PR should not merge.

---

**Established:** 2026-05-28
