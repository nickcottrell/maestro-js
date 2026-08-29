// gallery.js — static gallery strip + lightbox slideshow.
//
// Ported from cue-vox's createGalleryStrip + lightbox, stripped of the vault
// ports, keeper branches, video promotion, and socket caption-updates. What
// remains is the reusable core: a thumbnail strip that opens a fullscreen
// slideshow with captions, prev/next, keyboard, swipe, pause, and auto-advance.
//
// Decoupled by design: it listens for the `lineone:project` DOM event that
// app.js fires on ?project= boot, and renders that project's slides into the
// conversation. It never reaches into app.js — the event is the whole contract.
//
// THE DROP. present() is the single funnel through which a project lands in the
// thread, so a gallery is never dumped in silently. Both doors use it — arriving
// via ?project= (the portfolio "Discuss" button) and asking in chat ("show me
// cognixion"). It renders a persistent thumbnail strip, optionally launches the
// lightbox, and frames the moment with an in-character intro line: Line One
// introduces itself on first contact ("Hello — I'm Line One, an agent of Brand
// Magical. Let's talk about X.") and stays lighter on later drops in the same
// session. The intro text is session-aware via introFor(); a caller that speaks
// through its own reply channel (the in-chat path) passes intro:false and uses
// introFor() as the turn's reply so there's no double card.
//
// Public API (window.LineOneGallery):
//   present(project, {launch, intro})  — the drop: intro + strip + optional launch
//   introFor(project)                  — session-aware intro string (advances state)
//   renderStrip(target, project)       — just the thumbnail strip
//   open(images, i)                    — just the lightbox
(function () {
  "use strict";

  // Slide srcs in projects.json are relative to the portfolio root. Line One lives
  // under /maestro-js/, so relative paths won't resolve here — prefix the portfolio
  // base that app.js resolved from the referrer (read lazily to avoid a load-order
  // race). Absolute (http / root-relative) srcs pass through untouched.
  function resolveUrl(src) {
    if (!src) return "";
    if (/^https?:\/\//i.test(src) || src.charAt(0) === "/") return src;
    var base = (window.LineOnePortfolioBase || "https://nickcottrell.github.io").replace(/\/$/, "");
    return base + "/" + src;
  }

  // ---------- lightbox (a single reused overlay) ----------
  var lb = null;          // { root, img, caption, counter, pause }
  var lbImages = [];
  var lbIndex = 0;
  var autoTimer = null;
  var paused = false;     // explicit user pause — survives manual nav

  function stopAuto() { if (autoTimer) { clearInterval(autoTimer); autoTimer = null; } }
  // Restart the auto-advance clock. Manual nav (arrows, swipe, prev/next) calls
  // this so the slideshow keeps cycling instead of dying on first touch — but an
  // explicit pause wins, so a paused deck stays put.
  function startAuto() {
    stopAuto();
    if (paused) return;
    autoTimer = setInterval(function () { step(1); }, 5000);
  }
  function setPaused(next) {
    paused = next;
    if (lb && lb.pause) {
      lb.pause.textContent = paused ? "▶" : "❚❚";
      lb.pause.setAttribute("aria-label", paused ? "play" : "pause");
    }
    if (paused) stopAuto(); else startAuto();
  }

  function ensureLightbox() {
    if (lb) return lb;
    var root = document.createElement("div");
    root.className = "lb";
    root.hidden = true;

    var backdrop = document.createElement("div");
    backdrop.className = "lb__backdrop";
    backdrop.addEventListener("click", close);

    var stage = document.createElement("div");
    stage.className = "lb__stage";

    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "lb__close";
    closeBtn.setAttribute("aria-label", "close");
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", close);

    var img = document.createElement("img");
    img.className = "lb__img";
    img.alt = "";

    var caption = document.createElement("div");
    caption.className = "lb__caption";

    var bar = document.createElement("div");
    bar.className = "lb__bar";
    var prev = document.createElement("button");
    prev.type = "button"; prev.className = "lb__nav"; prev.setAttribute("aria-label", "previous");
    prev.textContent = "‹";
    prev.addEventListener("click", function () { step(-1); startAuto(); });
    var pause = document.createElement("button");
    pause.type = "button"; pause.className = "lb__pause";
    pause.textContent = "❚❚"; pause.setAttribute("aria-label", "pause");
    pause.addEventListener("click", function () { setPaused(!paused); });
    var counter = document.createElement("span");
    counter.className = "lb__counter";
    var next = document.createElement("button");
    next.type = "button"; next.className = "lb__nav"; next.setAttribute("aria-label", "next");
    next.textContent = "›";
    next.addEventListener("click", function () { step(1); startAuto(); });
    bar.appendChild(prev); bar.appendChild(pause); bar.appendChild(counter); bar.appendChild(next);

    // Swipe on the stage — a horizontal drag past the threshold steps and keeps
    // the clock running. A tap (dx ~ 0) falls through to the buttons untouched.
    var touchX = 0;
    stage.addEventListener("touchstart", function (e) {
      touchX = e.changedTouches[0].clientX;
    }, { passive: true });
    stage.addEventListener("touchend", function (e) {
      var dx = e.changedTouches[0].clientX - touchX;
      if (Math.abs(dx) > 40) { step(dx < 0 ? 1 : -1); startAuto(); }
    }, { passive: true });

    stage.appendChild(closeBtn);
    stage.appendChild(img);
    stage.appendChild(caption);
    stage.appendChild(bar);
    root.appendChild(backdrop);
    root.appendChild(stage);
    document.body.appendChild(root);

    lb = { root: root, img: img, caption: caption, counter: counter, pause: pause };
    return lb;
  }

  function render() {
    var im = lbImages[lbIndex];
    if (!im) return;
    // Loading state — dim + blur the frame until the new slide decodes, so a slow
    // image reads as "loading" instead of a blank stage. Cleared on load/error.
    lb.img.classList.add("is-loading");
    lb.img.onload = function () { lb.img.classList.remove("is-loading"); };
    lb.img.onerror = function () { lb.img.classList.remove("is-loading"); };
    lb.img.src = resolveUrl(im.src);
    lb.img.alt = im.caption || "";
    lb.caption.textContent = im.caption || "";
    lb.counter.textContent = (lbIndex + 1) + " / " + lbImages.length;
  }

  function step(delta) {
    if (!lbImages.length) return;
    lbIndex = (lbIndex + delta + lbImages.length) % lbImages.length;
    render();
  }

  function onKey(e) {
    if (e.key === "Escape") { close(); }
    else if (e.key === "ArrowRight") { step(1); startAuto(); }
    else if (e.key === "ArrowLeft") { step(-1); startAuto(); }
    else if (e.key === " ") { e.preventDefault(); setPaused(!paused); }
  }

  function open(images, index) {
    lbImages = images || [];
    lbIndex = index || 0;
    if (!lbImages.length) return;
    ensureLightbox();
    paused = false;
    setPaused(false); // syncs the button glyph, then starts the clock
    render();
    lb.root.hidden = false;
    document.addEventListener("keydown", onKey);
  }

  function close() {
    stopAuto();
    if (lb) { lb.root.hidden = true; }
    document.removeEventListener("keydown", onKey);
  }

  // ---------- strip ----------
  function renderStrip(target, project) {
    var images = (project && project.slides) || [];
    if (!target || !images.length) return null;

    var wrap = document.createElement("div");
    wrap.className = "gallery-strip";

    var title = document.createElement("p");
    title.className = "gallery-strip__title";
    title.textContent = project.subtitle
      ? project.title + " — " + project.subtitle
      : (project.title || "");
    wrap.appendChild(title);

    var track = document.createElement("div");
    track.className = "gallery-strip__track";
    images.forEach(function (im, i) {
      var item = document.createElement("button");
      item.type = "button";
      item.className = "gallery-strip__item";
      var thumb = document.createElement("img");
      thumb.className = "gallery-strip__thumb";
      thumb.loading = "lazy";
      thumb.alt = im.caption || (project.title + " slide " + (i + 1));
      thumb.src = resolveUrl(im.src);
      thumb.addEventListener("error", function () { item.classList.add("gallery-strip__item--error"); });
      item.appendChild(thumb);
      item.addEventListener("click", function () { open(images, i); });
      track.appendChild(item);
    });
    wrap.appendChild(track);
    target.appendChild(wrap);
    return wrap;
  }

  // ---------- the drop: intro + strip + optional launch ----------

  // Session-aware intro. First contact self-introduces; later drops stay light.
  // Advances the introduced flag as a side effect, so call it ONCE per drop.
  var introduced = false;
  function introFor(project) {
    var name = project.title + (project.subtitle ? " — " + project.subtitle : "");
    var parts = [];
    if (!introduced) {
      introduced = true;
      parts.push("Hello — I'm Line One, an agent of Brand Magical. Let's talk about " + name + ".");
    } else {
      parts.push("Let's talk about " + name + ".");
    }
    // Overarching teaser (the group narrative) -> the opener "what you can ask about".
    if (project.teaser || project.caption) parts.push(project.teaser || project.caption);
    return parts.join("\n\n");
  }

  // A plain assistant card for the intro line. Mirrors drawer-chat's appendCard
  // markup so the lifted card styles apply; standalone so gallery doesn't depend
  // on app.js/drawer-chat message helpers existing when it runs.
  function addAssistantCard(text) {
    var conv = document.getElementById("conversation");
    if (!conv) return;
    var card = document.createElement("article");
    card.className = "card assistant";
    var header = document.createElement("header");
    header.className = "card__header";
    var icon = document.createElement("span");
    icon.className = "card__icon"; icon.setAttribute("aria-hidden", "true");
    icon.textContent = "\u{1F916}";
    var title = document.createElement("h3");
    title.className = "card__title"; title.textContent = "Assistant";
    header.appendChild(icon); header.appendChild(title);
    var body = document.createElement("div");
    body.className = "card__body";
    var p = document.createElement("p");
    p.style.whiteSpace = "pre-wrap";
    p.textContent = text;
    body.appendChild(p);
    card.appendChild(header); card.appendChild(body);
    conv.appendChild(card);
  }

  // present(project, opts) — the single place a project lands in the thread.
  //   opts.launch  (bool)  auto-open the slideshow after the strip renders.
  //   opts.intro   (bool)  render + speak the intro here (default true). The
  //                        in-chat path passes false — it returns introFor() as
  //                        the turn's reply, its own renderer speaks.
  //   opts.gated   (bool)  boot path (?project=): render the strip + a small
  //                        Start button instead of auto-launching. The tap is a
  //                        real user gesture — which is what unlocks audio — so
  //                        it fires the slideshow AND the spoken intro together,
  //                        the autoplay a cold page load can't do on its own.
  function present(project, opts) {
    opts = opts || {};
    var conv = document.getElementById("conversation");
    if (!conv || !project) return;

    var slides = project.slides || [];
    // Enter the rail where the Discuss link pointed: match ?image= (the filename)
    // against the slide srcs. Falls back to the start of the set if absent/unmatched.
    var entryIdx = 0;
    if (window.LineOneEntryImage && slides.length) {
      for (var _k = 0; _k < slides.length; _k++) {
        if ((slides[_k].src || "").split("/").pop() === window.LineOneEntryImage) { entryIdx = _k; break; }
      }
    }
    var intro = introFor(project);
    // Render + speak the intro through the conversation layer's say() (TTS +
    // the same tail as a normal reply); silent-card fallback if it isn't exposed.
    var speakIntro = function () {
      if (typeof window !== "undefined" && window.LineOneChat && window.LineOneChat.say) {
        window.LineOneChat.say(intro);
      } else {
        addAssistantCard(intro);
      }
    };

    function appendStrip() {
      if (!slides.length) return;
      var card = document.createElement("article");
      card.className = "card assistant gallery-card";
      card.dataset.project = project.id || "";
      renderStrip(card, project);
      conv.appendChild(card);
    }

    // Gated boot (?project= — a shared "magic" portfolio link). The recipient
    // was handed this link and may not know what it is, so the card is a lock-up
    // addressed to them: a generic wrapper (what this is + what to do + who made
    // it) around a FEATURED project element (the metadata as the hero), with the
    // Play + LinkedIn actions floated right. Nothing auto-plays; Play unlocks audio.
    if (opts.gated) {
      var card = document.createElement("article");
      card.className = "card assistant gallery-card gallery-invite";
      card.dataset.project = project.id || "";

      var body = document.createElement("div");
      body.className = "card__body gallery-invite__body";

      // --- generic wrapper: addressed to whoever opened the link ---
      var headline = document.createElement("h2");
      headline.className = "gallery-invite__headline";
      headline.textContent = "Welcome to Line One";
      body.appendChild(headline);

      var lead = document.createElement("p");
      lead.className = "gallery-invite__lead";
      lead.textContent = "You hit Discuss on this project. Press Play and Line One "
        + "walks you through it, slide by slide. Want to talk it over with Nick? "
        + "He's on LinkedIn.";
      body.appendChild(lead);

      // --- featured element: the project itself (metadata as the hero) ---
      var feature = document.createElement("section");
      feature.className = "gallery-invite__feature";

      var title = document.createElement("h3");
      title.className = "gallery-invite__title";
      title.textContent = project.title || "Project";
      feature.appendChild(title);

      if (project.subtitle) {
        var sub = document.createElement("p");
        sub.className = "gallery-invite__subtitle";
        sub.textContent = project.subtitle;
        feature.appendChild(sub);
      }

      var blurb = project.teaser || project.caption;
      if (blurb) {
        var desc = document.createElement("p");
        desc.className = "gallery-invite__desc";
        desc.textContent = blurb;
        feature.appendChild(desc);
      }

      if (slides.length) renderStrip(feature, project);

      var meta = document.createElement("p");
      meta.className = "gallery-invite__meta";
      var count = slides.length
        ? slides.length + (slides.length === 1 ? " slide" : " slides") + " · "
        : "";
      meta.textContent = count + "guided walkthrough with audio";
      feature.appendChild(meta);

      body.appendChild(feature);

      // --- actions floated right: Play (primary) + LinkedIn (new window) ---
      var actions = document.createElement("div");
      actions.className = "gallery-invite__actions";

      var playBtn = document.createElement("button");
      playBtn.type = "button";
      playBtn.className = "btn btn--sm btn--primary gallery-invite__play";
      playBtn.textContent = "▶ Play";
      var started = false;
      playBtn.addEventListener("click", function () {
        if (!started) {
          started = true;
          // First click is the gesture that unlocks audio — prime the speech
          // queue synchronously, then fire the intro and launch together. Later
          // clicks just re-open the deck (no repeated intro).
          try {
            if (window.speechSynthesis) {
              var u = new SpeechSynthesisUtterance(" "); u.volume = 0;
              window.speechSynthesis.speak(u);
            }
          } catch (e) { /* ignore */ }
          speakIntro();
          playBtn.textContent = "▶ Replay";
        }
        if (slides.length) open(slides, entryIdx);
      });
      actions.appendChild(playBtn);

      var linkedin = document.createElement("a");
      linkedin.className = "btn btn--sm btn--secondary gallery-invite__linkedin";
      linkedin.href = "https://www.linkedin.com/in/nickcottrell";
      linkedin.target = "_blank";
      linkedin.rel = "noopener noreferrer";
      linkedin.textContent = "LinkedIn ↗";
      actions.appendChild(linkedin);

      body.appendChild(actions);

      // --- footnote: this is a personal share, not a public post ---
      var foot = document.createElement("p");
      foot.className = "gallery-invite__foot";
      foot.textContent = "Shared in a protected context. Please don't redistribute.";
      body.appendChild(foot);

      card.appendChild(body);
      conv.appendChild(card);
      conv.scrollTop = conv.scrollHeight;
      return;
    }

    if (opts.intro !== false) { speakIntro(); }
    appendStrip();
    conv.scrollTop = conv.scrollHeight;

    // Auto-launch — the in-chat "Discuss this project" paths. Delay a beat so the
    // intro + strip render underneath first; dismiss drops back into the thread
    // with the strip still there.
    if (opts.launch && slides.length) {
      setTimeout(function () { open(slides, entryIdx); }, 500);
    }
  }

  // ---------- boot: arrive from ?project= ----------
  document.addEventListener("lineone:project", function (e) {
    if (e && e.detail) { present(e.detail, { gated: true }); }
  });

  window.LineOneGallery = {
    present: present,
    introFor: introFor,
    renderStrip: renderStrip,
    open: open,
    resolveUrl: resolveUrl,
  };
})();
