// line-one.js -- the front door's client behavior.
//
// The rope runs HERE, in the page, before anything leaves: deterministic checks
// gate the message first. Only what passes is posted to /api/line-one/intake,
// which (locally) lands it in the Jeff vault. The browser holds no secret -- it
// has a write-only capability and nothing more.

// --- sandbox gate (soft, client-side) ---
// A static page cannot truly authenticate -- this is obscurity, not security.
// It keeps casual visitors out of the sandbox; anyone who reads this file can
// bypass it, and nothing sensitive sits behind it. The backdoor is the URL
// fragment: line-one.html#your-phrase. Only the phrase's hash lives here.
// Set your own: printf '%s' 'your phrase' | shasum -a 256
(function () {
    "use strict";

    var GATE_HASH = "e2186dbdb1bb4193608605e84f33208765b5693b55edd4f730a719a100eeea6f"; // "change-me"
    var GATE_KEY = "line-one:sandbox";

    function open() { document.body.dataset.gate = "open"; }
    function lock() { document.body.dataset.gate = "locked"; }

    // Already unlocked on this device? Stay open.
    if (localStorage.getItem(GATE_KEY) === "1") { open(); return; }

    var frag = (location.hash || "").replace(/^#/, "");
    try { frag = decodeURIComponent(frag); } catch (e) { /* keep raw */ }
    frag = frag.trim();

    if (!frag || !window.crypto || !crypto.subtle) { lock(); return; }

    crypto.subtle.digest("SHA-256", new TextEncoder().encode(frag)).then(function (buf) {
        var hex = Array.prototype.map.call(new Uint8Array(buf), function (b) {
            return ("0" + b.toString(16)).slice(-2);
        }).join("");
        if (hex === GATE_HASH) {
            localStorage.setItem(GATE_KEY, "1");
            open();
        } else {
            lock();
        }
    }).catch(function () { lock(); });
})();

(function () {
    "use strict";

    var form = document.getElementById("lineOneForm");
    var message = document.getElementById("messageInput");
    var sender = document.getElementById("senderInput");
    var status = document.getElementById("status");
    var button = document.getElementById("sendButton");

    var MAX = 4000;

    // The rope: deterministic, no model. Returns a problem string, or null to pass.
    function gate(text) {
        var t = (text || "").trim();
        if (!t) return "Say something first.";
        if (t.length > MAX) return "That's a bit long -- trim it down.";
        return null;
    }

    function setStatus(text, kind) {
        status.textContent = text;
        status.dataset.kind = kind || "";
    }

    form.addEventListener("submit", function (e) {
        e.preventDefault();

        var text = message.value;
        var problem = gate(text);
        if (problem) {
            setStatus(problem, "error");
            message.focus();
            return;
        }

        button.disabled = true;
        setStatus("Sending...", "");

        fetch("/api/line-one/intake", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                message: text.trim(),
                sender: (sender.value || "").trim() || null,
                channel: "web"
            })
        })
            .then(function (r) {
                return r.json().then(function (body) {
                    return { ok: r.ok, body: body };
                });
            })
            .then(function (res) {
                if (res.ok && res.body.landed) {
                    setStatus("Landed. Your message is in.", "ok");
                    form.reset();
                } else {
                    var why = res.body && res.body.error ? res.body.error : "something went sideways";
                    setStatus("Held: " + why, "error");
                }
            })
            .catch(function () {
                setStatus("Couldn't reach the door. Try again.", "error");
            })
            .finally(function () {
                button.disabled = false;
            });
    });
})();
