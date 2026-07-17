/* Playback — second-screen client (static, Pages-hosted).
 *
 * A hosted surface like Pipeline. The ONLY thing that comes off the network is
 * the CONTENT: the media list + the audio itself, streamed from the CueSync
 * relay. Everything else is local — session state lives in localStorage, and
 * the "argue with the screen" conversation is handed to the main screen
 * (Line One) via window.opener, exactly as before.
 *
 * The anchor is always the audio timestamp. Listen, comment in realtime (pause
 * to argue), let the main screen argue back, then Summarize to wrap the session
 * into outputs. Vanilla JS, no framework, no backend.
 */
(function () {
    "use strict";

    // ---- relay: the content plane -----------------------------------------
    // Resolve in priority order so the surface is portable: an explicit
    // ?relay= deep-link wins, then a remembered choice, then the deployed
    // default. Reads need no auth; only a signed publish (the CLI) can write.
    var params = new URLSearchParams(location.search);
    // Permanent https relay: Caddy on the box (Let's Encrypt, auto-renew) fronts
    // the CueSync relay at relay.badscifi.ai. Stable, survives reboots, no
    // bandwidth cap. ?relay= still overrides for local/http testing.
    var DEFAULT_RELAY = "https://relay.badscifi.ai";
    var RELAY = (params.get("relay") || localStorage.getItem("tapeRelay") || DEFAULT_RELAY)
        .trim().replace(/\/+$/, "");
    if (params.get("relay")) { try { localStorage.setItem("tapeRelay", RELAY); } catch (e) {} }
    var TENANT = "tape_deck";

    function mediaUrl(file) {
        return RELAY + "/media/" + encodeURIComponent(file) + "?tenant=" + TENANT;
    }
    function subcontainerUrl() {
        return RELAY + "/subcontainer?tenant=" + TENANT;
    }

    // ---- elements ---------------------------------------------------------
    var el = function (id) { return document.getElementById(id); };
    var audio = el("audio");
    var playBtn = el("playBtn");
    var playGlyph = playBtn.querySelector(".player__play-glyph");
    var back15Btn = el("back15Btn");
    var fwd15Btn = el("fwd15Btn");
    var prevMarkBtn = el("prevMarkBtn");
    var nextMarkBtn = el("nextMarkBtn");
    var curTime = el("curTime");
    var durTime = el("durTime");
    var timeline = el("timeline");
    var timelineFill = el("timelineFill");
    var timelineHead = el("timelineHead");
    var timelineMarkers = el("timelineMarkers");
    var pinTime = el("pinTime");
    var commentList = el("commentList");
    var commentBox = el("commentBox");
    var commentBtn = el("commentBtn");
    var discussBtn = el("discussBtn");
    var micBtn = el("micBtn");
    var endBtn = el("endBtn");
    var resumeBtn = el("resumeBtn");
    var outputsSection = el("outputs");
    var outputTabs = el("outputTabs");
    var outputBody = el("outputBody");
    var outputDownload = el("outputDownload");
    var sessionState = el("sessionState");
    var sessionLabel = el("sessionLabel");
    var linkChip = el("linkChip");
    var sourceChip = el("sourceChip");
    var titleEl = el("playerTitle");
    var deckList = el("deckList");
    var toast = el("toast");

    var media = null;      // the chosen media item {slug,title,file,has_transcript}
    var session = null;    // the local session for that media
    var duration = 0;
    var lastComments = [];

    // ---- helpers ----------------------------------------------------------

    function fmt(seconds) {
        seconds = Math.max(0, Math.floor(seconds || 0));
        var h = Math.floor(seconds / 3600);
        var m = Math.floor((seconds % 3600) / 60);
        var s = seconds % 60;
        var mm = h ? String(m).padStart(2, "0") : String(m);
        var ss = String(s).padStart(2, "0");
        return (h ? h + ":" : "") + mm + ":" + ss;
    }

    function showToast(msg) {
        toast.textContent = msg;
        toast.hidden = false;
        clearTimeout(showToast._t);
        showToast._t = setTimeout(function () { toast.hidden = true; }, 2600);
    }

    function setState(kind, label) {
        sessionState.className = "state-dot state-dot--" + kind;
        if (label) { sessionLabel.textContent = label; }
    }

    function rid() {
        return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    }

    // ---- local session store (localStorage — the state plane) -------------
    // One resumable session per media slug. The relay never sees this; it is
    // the user's private working state, same shape the Flask store held.

    function skey(slug) { return "tapedeck:session:" + slug; }

    function loadSession(slug) {
        try { return JSON.parse(localStorage.getItem(skey(slug))) || null; }
        catch (e) { return null; }
    }
    function saveSession(s) {
        try { localStorage.setItem(skey(s.slug), JSON.stringify(s)); } catch (e) {}
    }
    function ensureSession(m) {
        var s = loadSession(m.slug);
        if (!s) {
            s = { id: rid(), slug: m.slug, title: m.title, status: "active",
                  comments: [], listened: [], outputs: [], startedAt: new Date().toISOString() };
            saveSession(s);
        }
        return s;
    }
    function addComment(t, author, body) {
        if (!session) { return; }
        session.comments.push({ id: rid(), t_seconds: t, author: author || "user",
                                body: body, at: new Date().toISOString() });
        saveSession(session);
        renderComments(session.comments);
    }

    // ---- transport --------------------------------------------------------

    function togglePlay() {
        if (audio.paused) { audio.play(); } else { audio.pause(); }
    }

    playBtn.addEventListener("click", togglePlay);
    // The button says the ACTION it performs — clearer than a glyph.
    audio.addEventListener("play", function () { playGlyph.textContent = "pause"; });
    audio.addEventListener("pause", function () { playGlyph.textContent = "resume"; });

    audio.addEventListener("loadedmetadata", function () {
        if (isFinite(audio.duration) && audio.duration > 0) { duration = audio.duration; }
        durTime.textContent = fmt(duration);
    });

    audio.addEventListener("timeupdate", function () {
        var t = audio.currentTime;
        curTime.textContent = fmt(t);
        pinTime.textContent = fmt(t);
        if (duration > 0) {
            var pct = (t / duration) * 100;
            timelineFill.style.width = pct + "%";
            timelineHead.style.left = pct + "%";
        }
    });

    audio.addEventListener("error", function () {
        // The most common failure on prod is mixed content: an https page can't
        // pull http media. Say so plainly instead of a silent dead player.
        var mixed = location.protocol === "https:" && RELAY.indexOf("http:") === 0;
        showToast(mixed ? "relay is http, this page is https — needs TLS on the relay"
                        : "could not load audio from the relay");
        setState("idle", "audio unavailable");
    });

    timeline.addEventListener("click", function (e) {
        if (duration <= 0) { return; }
        var rect = timeline.getBoundingClientRect();
        var frac = (e.clientX - rect.left) / rect.width;
        audio.currentTime = Math.max(0, Math.min(duration, frac * duration));
    });

    function dur() { return duration > 0 ? duration : (audio.duration || 0); }
    function seekBy(delta) {
        var d = dur();
        var t = audio.currentTime + delta;
        if (t < 0) { t = 0; }
        if (d > 0 && t > d) { t = d; }
        audio.currentTime = t;
    }
    function markerTimes() {
        return lastComments.map(function (c) { return c.t_seconds; })
            .sort(function (a, b) { return a - b; });
    }

    back15Btn.addEventListener("click", function () { seekBy(-15); });
    fwd15Btn.addEventListener("click", function () { seekBy(15); });
    prevMarkBtn.addEventListener("click", function () {
        var ts = markerTimes().filter(function (t) { return t < audio.currentTime - 0.75; });
        if (ts.length) { audio.currentTime = ts[ts.length - 1]; }
    });
    nextMarkBtn.addEventListener("click", function () {
        var ts = markerTimes().filter(function (t) { return t > audio.currentTime + 0.75; });
        if (ts.length) { audio.currentTime = ts[0]; }
    });

    // ---- rendering --------------------------------------------------------

    function renderMarkers(comments) {
        timelineMarkers.innerHTML = "";
        if (duration <= 0) { return; }
        comments.forEach(function (c) {
            var mk = document.createElement("div");
            mk.className = "timeline__marker" + (c.author === "user" ? "" : " timeline__marker--partner");
            mk.style.left = ((c.t_seconds / duration) * 100) + "%";
            mk.title = fmt(c.t_seconds) + " — " + c.body.slice(0, 60);
            mk.addEventListener("click", function (ev) {
                ev.stopPropagation();
                audio.currentTime = c.t_seconds;
            });
            timelineMarkers.appendChild(mk);
        });
    }
    function renderComments(comments) {
        lastComments = comments || [];
        renderMarkers(lastComments);      // comments live on the timeline as markers
        renderCommentList(lastComments);  // …and as a visible thread you can read back
    }
    // The visible proof a comment landed. Each row shows the moment (seeks on
    // click) and the words. This is what makes "respond in realtime" legible —
    // without it a saved comment is just an invisible timeline tick.
    function renderCommentList(comments) {
        if (!commentList) { return; }
        commentList.innerHTML = "";
        comments.slice().sort(function (a, b) { return a.t_seconds - b.t_seconds; })
            .forEach(function (c) {
                var li = document.createElement("li");
                li.className = "note" + (c.author === "user" ? "" : " note--partner");
                var at = document.createElement("button");
                at.type = "button";
                at.className = "note__at";
                at.textContent = fmt(c.t_seconds);
                at.title = "jump to this moment";
                at.addEventListener("click", function () { audio.currentTime = c.t_seconds; });
                var body = document.createElement("span");
                body.className = "note__body";
                body.textContent = c.body;
                li.appendChild(at);
                li.appendChild(body);
                commentList.appendChild(li);
            });
    }

    // ---- context for a moment (from the transcript, if published) ---------
    // The transcript is content too: if the subcontainer carries it, we pull a
    // window around the anchor to travel with the handoff. If not, the anchor
    // alone is still a valid place to talk — degrade gracefully.

    var _segments = null;   // null = not loaded, [] = none available
    function loadSegments() {
        if (_segments !== null) { return Promise.resolve(_segments); }
        if (!media || !media.has_transcript) { _segments = []; return Promise.resolve(_segments); }
        return fetch(mediaUrl(media.slug + ".transcript.json"))
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
                _segments = (d && Array.isArray(d.segments)) ? d.segments : [];
                return _segments;
            })
            .catch(function () { _segments = []; return _segments; });
    }
    function contextAt(t) {
        return loadSegments().then(function (segs) {
            var ctx = { timestamp: fmt(t), t_seconds: Math.floor(t), source: "none", excerpt: "" };
            if (!segs.length) { return ctx; }
            // The author is reviewing their own draft, so spoilers don't apply:
            // give a generous BACKWARD window (the lead-up carries the "why" of a
            // moment — motivation, stakes) plus a short look-ahead. Wide enough to
            // reason across a scene, bounded so the excerpt still fits the model.
            var lo = t - 240, hi = t + 30;
            var picked = segs.filter(function (s) {
                return Number(s.end || 0) >= lo && Number(s.start || 0) <= hi;
            });
            if (!picked.length) { return ctx; }
            var text = picked.map(function (s) { return (s.text || "").trim(); })
                .join(" ").trim();
            if (text) {
                ctx.source = "transcript";
                ctx.excerpt = text;
                ctx.covers = [fmt(Number(picked[0].start || 0)), fmt(Number(picked[picked.length - 1].end || 0))];
            }
            return ctx;
        });
    }

    // ---- comment / discuss: local cache first, Line One is additive -------
    // The session is a local cache. Comment ALWAYS saves your words to it, on
    // every device — that is the core loop (listen, respond, export/summarize,
    // all on-device). If a Line One tab is there, we ALSO hand the moment over,
    // but that is a bonus layered on top: it never gates or replaces the local
    // save, and never discards what you typed.
    function handToLineOne(kind, t, note) {
        if (!opener) { return; }
        contextAt(t).then(function (ctx) {
            try {
                opener.postMessage({
                    source: "playback", type: "handoff", kind: kind, t_seconds: t,
                    timestamp: fmt(t), title: media.title, context: ctx, note: note || "",
                }, openerOrigin);
            } catch (e) {}
        }).catch(function () {});
    }

    function onComment() {
        if (!session || session.status !== "active") { return; }
        var t = audio.currentTime;
        var text = commentBox.value.trim();
        if (!text) { commentBox.focus(); return; }
        addComment(t, "user", text);   // local cache, always — the record of truth
        commentBox.value = "";
        handToLineOne("comment", t, text);   // additive, only if a tab is listening
    }

    // Discuss is the hand-off verb: take this moment (and anything typed) over to
    // Line One to talk about. We still pin a local marker so the record is
    // complete; if there is no Line One, it degrades to a plain local pin.
    function discuss() {
        if (!session || session.status !== "active") { return; }
        var t = audio.currentTime;
        var text = commentBox.value.trim();
        addComment(t, "user", (text ? text + " " : "") + "[discuss]");
        commentBox.value = "";
        handToLineOne("discuss", t, text);
        if (!opener) { showToast("no Line One connected — pinned locally"); }
    }

    // ---- link chip: is the main screen actually listening? ----------------
    // Three states so a warn chip is diagnosable:
    //   linked  — pong received: opener + Line One listener both live
    //   waiting — opener exists but no pong yet (Line One's voice.js is stale)
    //   none    — no opener at all (opened as a direct tab, not from the Do menu)
    function setLink(state) {
        if (!linkChip) { return; }
        if (state === "linked") {
            linkChip.textContent = "Line One ●";
            linkChip.className = "chip chip--live";
            linkChip.title = "linked — Comment / Discuss reach the Line One chat";
        } else if (state === "waiting") {
            linkChip.textContent = "Line One — refresh it";
            linkChip.className = "chip chip--warn";
            linkChip.title = "opened from Line One, but its listener isn't answering — hard-refresh Line One";
        } else {
            linkChip.textContent = "no Line One";
            linkChip.className = "chip chip--warn";
            linkChip.title = "open the deck from Line One's Do menu (not a direct tab)";
        }
    }

    var _linked = false;
    window.addEventListener("message", function (ev) {
        var d = ev.data;
        if (!d || d.source !== "maestro-js") { return; }
        if (d.type === "pong") { _linked = true; setLink("linked"); return; }
        if (d.type === "seek") {
            // Line One cited a moment and the visitor tapped it — jump the tape
            // there. Best-effort play(): a cross-window tap isn't a user gesture
            // here, so autoplay may be blocked; the position still moves either way.
            var st = Number(d.t_seconds);
            if (isFinite(st) && st >= 0) {
                audio.currentTime = duration ? Math.min(duration, st) : st;
                try { audio.play(); } catch (e) {}
            }
            return;
        }
        if (d.type === "transport") {
            // Line One hit a transport control (agreeing to go back = play).
            // Best-effort: the audio was already unlocked by the reader's earlier
            // play, so resume works cross-window; pause always works.
            if (d.action === "play") { try { audio.play(); } catch (e) {} }
            else if (d.action === "pause") { try { audio.pause(); } catch (e) {} }
            return;
        }
        if (d.type === "captured" && session) {
            addComment(d.t_seconds || 0, d.author || "user", d.body || "");
        }
    });
    function refreshLink() {
        if (_linked) { return; }
        if (!opener) { setLink("none"); return; }
        setLink("waiting");
        try { opener.postMessage({ source: "playback", type: "ping" }, openerOrigin); } catch (e) {}
    }

    // ---- what was actually heard ------------------------------------------
    function playedRanges() {
        var out = [];
        try {
            var pr = audio.played;
            for (var i = 0; i < pr.length; i++) {
                out.push([Math.floor(pr.start(i)), Math.ceil(pr.end(i))]);
            }
        } catch (e) {}
        return out;
    }

    // ---- outputs — composed locally when the session is declared done ------
    // Deterministic records (Listened, Notes) + a deterministic Digest. On a
    // static surface there is no local model; a model-composed digest is the
    // main screen's job (hand the session over). These are the citable record.

    function mergeRanges(ranges) {
        var norm = (ranges || []).map(function (r) { return [Number(r[0]), Number(r[1])]; })
            .filter(function (r) { return r[1] > r[0]; })
            .sort(function (a, b) { return a[0] - b[0]; });
        var out = [];
        norm.forEach(function (r) {
            var last = out[out.length - 1];
            if (last && r[0] <= last[1] + 2.0) { last[1] = Math.max(last[1], r[1]); }
            else { out.push([r[0], r[1]]); }
        });
        return out;
    }
    function coverageLine(ranges) {
        var total = 0;
        ranges.forEach(function (r) { total += Math.floor(r[1] - r[0]); });
        var n = ranges.length;
        return Math.floor(total / 60) + "m " + (total % 60) + "s across " +
            n + " stretch" + (n === 1 ? "" : "es");
    }
    function underline(s) { return s + "\n" + new Array(s.length + 1).join("=") + "\n"; }

    function composeListened(m, comments, listened) {
        var ranges = mergeRanges(listened);
        var out = underline("Listened — " + m.title) + "\n";
        if (!ranges.length) { return out + "(no playback tracked this session)"; }
        out += "Heard " + coverageLine(ranges) + ":\n\n";
        var cs = comments.slice().sort(function (a, b) { return a.t_seconds - b.t_seconds; });
        ranges.forEach(function (r) {
            out += "▶ " + fmt(r[0]) + "–" + fmt(r[1]) + "\n";
            cs.forEach(function (c) {
                if (c.t_seconds >= r[0] && c.t_seconds <= r[1]) {
                    out += "    [" + fmt(c.t_seconds) + "] " +
                        (c.author === "user" ? "you" : c.author) + ": " + c.body.trim() + "\n";
                }
            });
            out += "\n";
        });
        return out.replace(/\s+$/, "");
    }
    function composeNotes(m, comments) {
        var out = underline("Notes — " + m.title) + "\n";
        if (!comments.length) { return out + "(no comments in this session)"; }
        comments.forEach(function (c) {
            out += "[" + fmt(c.t_seconds) + "] " + (c.author === "user" ? "You" : c.author) + ":\n";
            out += "  " + c.body.trim() + "\n\n";
        });
        return out.replace(/\s+$/, "");
    }
    function composeDigest(m, comments, listened) {
        var ranges = mergeRanges(listened);
        var out = underline("Session Digest — " + m.title) + "\n";
        var userC = comments.filter(function (c) { return c.author === "user"; });
        if (ranges.length) { out += "Heard " + coverageLine(ranges) + ". "; }
        out += "Left " + userC.length + " comment" + (userC.length === 1 ? "" : "s") + ".\n";
        if (userC.length) {
            out += "\nThroughline:\n";
            userC.forEach(function (c) {
                out += "  · [" + fmt(c.t_seconds) + "] " + c.body.trim() + "\n";
            });
        }
        out += "\n(Deterministic digest. For a model-composed narrative, hand the " +
            "session to the main screen.)";
        return out;
    }

    function composeOutputs() {
        var c = session.comments;
        return [
            { kind: "listened", title: "Listened", body: composeListened(media, c, session.listened) },
            { kind: "receipt", title: "Notes", body: composeNotes(media, c) },
            { kind: "digest", title: "Session Digest", body: composeDigest(media, c, session.listened) },
        ];
    }

    function endSession() {
        if (!session) { return; }
        endBtn.disabled = true;
        setState("busy", "summarizing…");
        session.listened = playedRanges();
        session.outputs = composeOutputs();
        session.status = "done";
        saveSession(session);
        renderOutputs(session.outputs);
        markDone();
    }
    function markDone() {
        setState("done", "session done");
        commentBtn.disabled = true;
        discussBtn.disabled = true;
        endBtn.disabled = true;
        commentBox.disabled = true;
        if (resumeBtn) { resumeBtn.hidden = false; }
    }
    // Done is not closed. Flip the session back to active so it takes new
    // comments again — the escape hatch when you land on a summarized session
    // (common on mobile, where the session was ended on that same device).
    function reopenSession() {
        if (!session) { return; }
        session.status = "active";
        saveSession(session);
        setState("active", "in session");
        commentBtn.disabled = false;
        discussBtn.disabled = false;
        endBtn.disabled = false;
        commentBox.disabled = false;
        if (resumeBtn) { resumeBtn.hidden = true; }
    }

    var currentOutput = null;
    var allOutputs = [];
    function showOutput(o, tab) {
        currentOutput = o;
        outputBody.textContent = o.body;
        Array.prototype.forEach.call(outputTabs.children, function (t) {
            t.classList.remove("outputs__tab--active");
        });
        if (tab) { tab.classList.add("outputs__tab--active"); }
    }
    function renderOutputs(outputs) {
        if (!outputs || !outputs.length) { return; }
        allOutputs = outputs;
        outputsSection.hidden = false;
        outputTabs.innerHTML = "";
        outputs.forEach(function (o) {
            var tab = document.createElement("button");
            tab.className = "outputs__tab";
            tab.textContent = o.title;
            tab.addEventListener("click", function () { showOutput(o, tab); });
            outputTabs.appendChild(tab);
        });
        showOutput(outputs[0], outputTabs.firstChild);
        outputsSection.scrollIntoView({ behavior: "smooth" });
    }
    function downloadOutput() {
        if (!allOutputs.length) { return; }
        var body = allOutputs.map(function (o) {
            return "=== " + o.title + " ===\n\n" + o.body;
        }).join("\n\n\n");
        var text = (media.title || "Session") + "\n\n" + body + "\n";
        var name = (media.slug || "session") + " - session.txt";
        var blob = new Blob([text], { type: "text/plain;charset=utf-8" });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }
    if (outputDownload) { outputDownload.addEventListener("click", downloadOutput); }

    // ---- voice: drive the main screen, or fall back to local STT ----------
    var opener = (window.opener && !window.opener.closed) ? window.opener : null;
    // window.opener.postMessage only ever reaches the opener, so "*" is safe and
    // robust across ports/hosts — a mismatched targetOrigin silently drops it.
    var openerOrigin = "*";

    // No Line One tab (real mobile is one tab at a time): bring up the direct-pin
    // composer — field in, Discuss out — so commenting still works and lands in
    // the local cache. When both windows are up, opener is set and Comment/Discuss
    // hand off to Line One instead.
    if (!opener) { document.documentElement.classList.add("pb-solo"); }

    refreshLink();
    [400, 1200, 2500, 5000].forEach(function (ms) { setTimeout(refreshLink, ms); });
    setInterval(refreshLink, 15000);

    var localRecog = null;
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
        localRecog = new SR();
        localRecog.continuous = false;
        localRecog.interimResults = true;
        localRecog.lang = "en-US";
        localRecog.addEventListener("result", function (e) {
            var text = "";
            for (var i = 0; i < e.results.length; i++) { text += e.results[i][0].transcript; }
            commentBox.value = text;
        });
        localRecog.addEventListener("end", function () { micBtn.classList.remove("mic--live"); });
    }
    if (!opener && !localRecog) {
        micBtn.disabled = true;
        micBtn.title = "no voice input — launch from the main screen's Do menu";
    } else if (opener) {
        micBtn.title = "speak via the main screen";
    }

    var voiceReqId = 0;
    function requestOpenerVoice() {
        return new Promise(function (resolve, reject) {
            var id = "pbv-" + (++voiceReqId);
            var settled = false;
            function cleanup() {
                if (settled) { return; }
                settled = true;
                window.removeEventListener("message", onMsg);
                clearTimeout(timer);
            }
            function onMsg(ev) {
                var d = ev.data;
                if (!d || d.source !== "maestro-js" || d.requestId !== id) { return; }
                if (d.type === "voice-interim") { commentBox.value = d.text || ""; return; }
                cleanup();
                if (d.type === "voice-result") { resolve(d.transcript || ""); }
                else { reject(new Error(d.error || "voice-error")); }
            }
            var timer = setTimeout(function () { cleanup(); reject(new Error("timeout")); }, 20000);
            window.addEventListener("message", onMsg);
            opener.postMessage({ source: "playback", type: "voice-request", requestId: id }, openerOrigin);
        });
    }
    function startLocalVoice() {
        if (!localRecog) { showToast("no voice input available here"); return; }
        commentBox.value = "";
        micBtn.classList.add("mic--live");
        try { localRecog.start(); } catch (e) { micBtn.classList.remove("mic--live"); }
    }
    micBtn.addEventListener("click", function () {
        if (micBtn.classList.contains("mic--live")) {
            if (localRecog) { try { localRecog.stop(); } catch (e) {} }
            micBtn.classList.remove("mic--live");
            return;
        }
        audio.pause();
        if (!opener) { startLocalVoice(); return; }
        commentBox.value = "";
        micBtn.classList.add("mic--live");
        requestOpenerVoice()
            .then(function (t) {
                micBtn.classList.remove("mic--live");
                commentBox.value = t;
                commentBox.focus();
            })
            .catch(function () {
                micBtn.classList.remove("mic--live");
                if (localRecog) { showToast("main screen busy — using local mic"); startLocalVoice(); }
                else { showToast("voice unavailable"); }
            });
    });

    // ---- wiring -----------------------------------------------------------
    commentBtn.addEventListener("click", onComment);
    discussBtn.addEventListener("click", discuss);
    endBtn.addEventListener("click", endSession);
    if (resumeBtn) { resumeBtn.addEventListener("click", reopenSession); }
    commentBox.addEventListener("keydown", function (e) {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { onComment(); }
    });
    document.addEventListener("keydown", function (e) {
        if (e.target === commentBox) { return; }
        if (e.code === "Space") { e.preventDefault(); togglePlay(); }
        else if (e.code === "ArrowLeft") { e.preventDefault(); seekBy(-5); }
        else if (e.code === "ArrowRight") { e.preventDefault(); seekBy(5); }
        else if (e.key === "m" || e.key === "M") {
            document.documentElement.classList.toggle("pb-narrow");   // preview narrow layout
        }
    });
    if (/[?&](narrow|mobile)=1/.test(location.search)) {
        document.documentElement.classList.add("pb-narrow");
    }

    // ---- boot: fetch the media list, mount the chosen one -----------------

    function mountMedia(m) {
        media = m;
        titleEl.textContent = m.title;
        document.title = "Playback — " + m.title;
        audio.src = mediaUrl(m.file);
        audio.load();
        sourceChip.textContent = "● " + (RELAY.replace(/^https?:\/\//, ""));
        sourceChip.className = "chip chip--live";
        sourceChip.title = "streaming content from " + RELAY;
        if (deckList) { deckList.hidden = true; }

        session = ensureSession(m);
        renderComments(session.comments);
        if (session.status === "done") {
            markDone();
            // Keep the export link live without expanding the outputs dump — the
            // default view stays clean (Summarize + export only). The dump is
            // recomposed on demand, not shown on reload.
            allOutputs = session.outputs || [];
        } else {
            setState("active", "in session");
        }
    }

    function renderDeck(items) {
        // >1 media: show a picker; the chosen one loads via ?slug=.
        if (!deckList) { return; }
        deckList.innerHTML = "";
        items.forEach(function (m) {
            var li = document.createElement("li");
            li.className = "deck-item card";
            var a = document.createElement("a");
            a.className = "deck-item__link";
            a.href = "?slug=" + encodeURIComponent(m.slug);
            var t = document.createElement("span");
            t.className = "deck-item__title";
            t.textContent = m.title;
            var meta = document.createElement("span");
            meta.className = "deck-item__meta";
            var chip = document.createElement("span");
            chip.className = "chip " + (m.has_transcript ? "chip--on" : "chip--off");
            chip.textContent = m.has_transcript ? "transcript ✓" : "no transcript";
            meta.appendChild(chip);
            a.appendChild(t); a.appendChild(meta);
            li.appendChild(a);
            deckList.appendChild(li);
        });
        deckList.hidden = false;
    }

    setState("busy", "loading…");
    fetch(subcontainerUrl())
        .then(function (r) {
            if (!r.ok) { throw new Error("relay " + r.status); }
            return r.json();
        })
        .then(function (data) {
            var sub = (data.manifest && data.manifest.subcontainer) || {};
            var items = sub.media || [];
            if (!items.length) { setState("idle", "nothing published yet"); return; }
            var want = params.get("slug");
            var chosen = want ? items.filter(function (m) { return m.slug === want; })[0] : null;
            if (chosen || items.length === 1) {
                mountMedia(chosen || items[0]);
            } else {
                renderDeck(items);
                setState("idle", "pick a tape");
            }
        })
        .catch(function (err) {
            setState("idle", "relay unreachable");
            showToast("could not reach the relay (" + err.message + ")");
        });
})();
