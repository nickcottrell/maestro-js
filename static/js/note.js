// ============================================
// maestro-js: note.js  — the public Note second screen
// ============================================
// Gate-then-note. Screen 1 is a segmented 4-cell lease code checked against the
// relay's /lease/check; screen 2 reveals the note field and Drop POSTs to
// /scratch. The code is the only credential; a landed note is untrusted inbound
// data sanitized on the relay's next pull — never a direct write.
//
// This page lives on Line One (a different origin than the relay), so it talks
// to the relay by absolute URL. The relay serves CORS '*' for reads and answers
// the OPTIONS preflight, so the cross-origin POST works. Classic script, string
// concatenation only — no template literals (house rule).

(function () {
    "use strict";

    var params = new URLSearchParams(window.location.search);

    // Tenant rides in the query string; default matches the pull pipeline.
    var tenant = params.get("tenant") || "field";
    var q = "?tenant=" + encodeURIComponent(tenant);

    // Relay is the content plane. ?relay= deep-link wins, then a remembered
    // choice, then the permanent https relay (Caddy on the box). Same pattern
    // as playback.js.
    var DEFAULT_RELAY = "https://relay.badscifi.ai";
    var RELAY = (params.get("relay") || localStorage.getItem("scratchRelay") || DEFAULT_RELAY)
        .replace(/\/+$/, "");
    if (params.get("relay")) { try { localStorage.setItem("scratchRelay", RELAY); } catch (e) {} }

    var gate = document.getElementById("gate");
    var note = document.getElementById("note");
    var cells = Array.prototype.slice.call(document.querySelectorAll(".scratch__cell"));
    var gateStatus = document.getElementById("gateStatus");
    var textField = document.getElementById("text");
    var noteStatus = document.getElementById("noteStatus");
    var dropBtn = document.getElementById("drop");
    var sessionState = document.getElementById("sessionState");
    var sessionLabel = document.getElementById("sessionLabel");
    var relayChip = document.getElementById("relayChip");

    var CODE_LEN = cells.length;
    var activeCode = null;
    var checking = false;

    // ---- on-device note encryption (fragment key) --------------------------
    // The minted link carries a 256-bit key in its #fragment (never sent to any
    // server). If present, the note body is AES-GCM encrypted here before it
    // leaves the device — the relay only ever holds ciphertext. No key, no
    // fragment (someone typed the code by hand): the note drops as plaintext,
    // and the header lock chip says so. String concat only (house rule).
    var encChip = document.getElementById("encChip");

    function b64urlToBytes(s) {
        s = s.replace(/-/g, "+").replace(/_/g, "/");
        while (s.length % 4) { s += "="; }
        var bin = atob(s);
        var out = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) { out[i] = bin.charCodeAt(i); }
        return out;
    }

    function bytesToB64url(bytes) {
        var bin = "";
        for (var i = 0; i < bytes.length; i++) { bin += String.fromCharCode(bytes[i]); }
        return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    // The key lives only in the fragment, which is never transmitted.
    var keyParam = null;
    if (window.location.hash) {
        try { keyParam = new URLSearchParams(window.location.hash.slice(1)).get("k"); } catch (e) {}
    }
    var cryptoKeyPromise = null;
    if (keyParam && window.crypto && window.crypto.subtle) {
        try {
            cryptoKeyPromise = crypto.subtle.importKey(
                "raw", b64urlToBytes(keyParam), { name: "AES-GCM" }, false, ["encrypt"]);
        } catch (e) { cryptoKeyPromise = null; }
    }

    function setEnc(on) {
        if (!encChip) { return; }
        encChip.textContent = on ? "encrypted ●" : "plaintext ○";
        encChip.className = "chip " + (on ? "chip--live" : "chip--off");
        encChip.title = on ? "encrypted on this device before sending"
                           : "no key in link — dropping as plaintext";
    }
    setEnc(!!cryptoKeyPromise);

    // Resolve the note body to send: an {v,iv,ct} envelope when armed, else the
    // plaintext. Fresh 96-bit IV per note. Rejects only on a real crypto fault.
    function encodeBody(plain) {
        if (!cryptoKeyPromise) { return Promise.resolve(plain); }
        var iv = crypto.getRandomValues(new Uint8Array(12));
        var data = new TextEncoder().encode(plain);
        return cryptoKeyPromise.then(function (key) {
            return crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, key, data);
        }).then(function (ctBuf) {
            return JSON.stringify({ v: 1, iv: bytesToB64url(iv),
                                    ct: bytesToB64url(new Uint8Array(ctBuf)) });
        });
    }

    // ---- status badge: what's connected this session ----
    function setSession(kind, label) {
        if (sessionState) { sessionState.className = "state-dot state-dot--" + kind; }
        if (sessionLabel && label) { sessionLabel.textContent = label; }
    }

    function setRelay(ok) {
        if (!relayChip) { return; }
        relayChip.textContent = ok ? "relay ●" : "relay ○";
        relayChip.className = "chip " + (ok ? "chip--live" : "chip--off");
        relayChip.title = ok ? "relay reachable" : "relay unreachable";
    }

    function probeRelay() {
        fetch(RELAY + "/health").then(function (r) { setRelay(r.ok); })
            .catch(function () { setRelay(false); });
    }

    function setStatus(el, msg, kind) {
        el.textContent = msg || "";
        el.classList.remove("scratch__status--ok", "scratch__status--bad");
        if (kind) { el.classList.add("scratch__status--" + kind); }
    }

    function currentCode() {
        return cells.map(function (c) { return c.value; }).join("").toUpperCase();
    }

    function clearCells() {
        cells.forEach(function (c) {
            c.value = "";
            c.classList.remove("scratch__cell--filled");
        });
        gate.classList.remove("scratch__gate--bad");
        cells[0].focus();
    }

    function unlock(source) {
        activeCode = currentCode();
        gate.hidden = true;
        note.hidden = false;
        setSession("active", "unlocked");
        setStatus(noteStatus, source ? ("Unlocked · " + source) : "Unlocked", "ok");
        textField.focus();
    }

    function checkCode() {
        var code = currentCode();
        if (code.length < CODE_LEN || checking) { return; }
        checking = true;
        setStatus(gateStatus, "Checking…");
        gate.classList.remove("scratch__gate--bad");

        fetch(RELAY + "/lease/check" + q + "&code=" + encodeURIComponent(code))
            .then(function (r) { return r.json(); })
            .then(function (d) {
                checking = false;
                setRelay(true);
                if (d && d.valid) {
                    unlock(d.source);
                } else {
                    gate.classList.add("scratch__gate--bad");
                    setStatus(gateStatus, "That code isn't live. Mint a fresh one.", "bad");
                    cells.forEach(function (c) { c.classList.remove("scratch__cell--filled"); });
                    cells[0].focus();
                    cells[0].select();
                }
            })
            .catch(function () {
                checking = false;
                setRelay(false);
                setStatus(gateStatus, "Couldn't reach the relay.", "bad");
            });
    }

    // ---- segmented cell behavior --------------------------------------------

    function fill(cell, ch) {
        cell.value = ch;
        cell.classList.toggle("scratch__cell--filled", !!ch);
    }

    cells.forEach(function (cell, i) {
        cell.addEventListener("input", function () {
            // Keep only the last typed char, uppercased.
            var ch = (cell.value.slice(-1) || "").toUpperCase();
            fill(cell, ch);
            if (ch && i < CODE_LEN - 1) { cells[i + 1].focus(); }
            if (currentCode().length === CODE_LEN) { checkCode(); }
        });

        cell.addEventListener("keydown", function (e) {
            if (e.key === "Backspace") {
                if (cell.value) {
                    fill(cell, "");
                } else if (i > 0) {
                    e.preventDefault();
                    fill(cells[i - 1], "");
                    cells[i - 1].focus();
                }
                setStatus(gateStatus, "Enter your code");
                gate.classList.remove("scratch__gate--bad");
            } else if (e.key === "ArrowLeft" && i > 0) {
                cells[i - 1].focus();
            } else if (e.key === "ArrowRight" && i < CODE_LEN - 1) {
                cells[i + 1].focus();
            } else if (e.key === "Enter") {
                checkCode();
            }
        });

        cell.addEventListener("paste", function (e) {
            e.preventDefault();
            var text = (e.clipboardData || window.clipboardData).getData("text") || "";
            var chars = text.trim().toUpperCase().replace(/\s+/g, "").split("");
            for (var k = 0; k < CODE_LEN; k++) {
                fill(cells[k], chars[k] || "");
            }
            var last = Math.min(chars.length, CODE_LEN) - 1;
            cells[Math.max(0, last)].focus();
            if (currentCode().length === CODE_LEN) { checkCode(); }
        });

        cell.addEventListener("focus", function () { cell.select(); });
    });

    // ---- drop ---------------------------------------------------------------

    // Ambient device signals, sent with the drop for the local recognition
    // (smell) check. All spoofable, all disclosed in the notice, all discarded
    // after the coordinate is computed. String concat only (house rule).
    function gatherSignals() {
        var s = {};
        try { s.ua = navigator.userAgent || ""; } catch (e) {}
        try { s.platform = navigator.platform || ""; } catch (e) {}
        try { s.language = navigator.language || ""; } catch (e) {}
        try { s.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) {}
        try { s.screen = (screen.width || 0) + "x" + (screen.height || 0); } catch (e) {}
        try { s.cores = String(navigator.hardwareConcurrency || ""); } catch (e) {}
        try { s.memory = String(navigator.deviceMemory || ""); } catch (e) {}
        return s;
    }

    function sendDrop(bodyText) {
        return fetch(RELAY + "/scratch" + q, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: activeCode, text: bodyText, signals: gatherSignals() })
        })
            .then(function (r) {
                return r.json().then(function (d) { return { ok: r.ok, body: d }; });
            })
            .then(function (res) {
                dropBtn.disabled = false;
                setRelay(true);
                if (res.ok && res.body && res.body.ok) {
                    textField.value = "";
                    setStatus(noteStatus, "Dropped. It arrives on the next sync.", "ok");
                    textField.focus();
                } else {
                    var why = (res.body && res.body.error) || "drop failed";
                    if (/lease/.test(why)) {
                        // Dead lease — back to the gate.
                        activeCode = null;
                        note.hidden = true;
                        gate.hidden = false;
                        clearCells();
                        setSession("idle", "locked");
                        setStatus(gateStatus, "Lease expired. Enter a fresh code.", "bad");
                    } else {
                        setStatus(noteStatus, why, "bad");
                    }
                }
            })
            .catch(function () {
                dropBtn.disabled = false;
                setRelay(false);
                setStatus(noteStatus, "Couldn't reach the relay.", "bad");
            });
    }

    function drop() {
        var text = textField.value.trim();
        if (!text) { textField.focus(); return; }
        if (!activeCode) { return; }

        dropBtn.disabled = true;
        setStatus(noteStatus, cryptoKeyPromise ? "Encrypting…" : "Dropping…");

        // Encrypt on-device (if armed), THEN send. A crypto fault fails closed —
        // we do not silently fall back to plaintext when a key was present.
        encodeBody(text).then(function (bodyText) {
            return sendDrop(bodyText);
        }).catch(function () {
            dropBtn.disabled = false;
            setStatus(noteStatus, "Couldn't encrypt the note.", "bad");
        });
    }

    dropBtn.addEventListener("click", drop);

    probeRelay();
    cells[0].focus();
})();
