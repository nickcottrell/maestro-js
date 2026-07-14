// gallery.js — static gallery strip + lightbox slideshow.
//
// Ported from cue-vox's createGalleryStrip + lightbox, stripped of the vault
// ports, keeper branches, video promotion, and socket caption-updates. What
// remains is the reusable core: a thumbnail strip that opens a fullscreen
// slideshow with captions, prev/next, keyboard, and auto-advance.
//
// Decoupled by design: it listens for the `lineone:project` DOM event that
// app.js fires on ?project= boot, and renders that project's slides into the
// conversation. It never reaches into app.js — the event is the whole contract.
//
// Public API (window.LineOneGallery): renderStrip(target, project), open(images, i).
(function () {
  "use strict";

  // Slide srcs in projects.json are relative to the portfolio root. Line One
  // lives under /maestro-js/, so relative paths won't resolve here — prefix the
  // portfolio base. Absolute (http / root-relative) srcs pass through untouched.
  var PORTFOLIO_BASE = "https://nickcottrell.github.io/";
  function resolveUrl(src) {
    if (!src) return "";
    if (/^https?:\/\//i.test(src) || src.charAt(0) === "/") return src;
    return PORTFOLIO_BASE + src;
  }

  // ---------- lightbox (a single reused overlay) ----------
  var lb = null;          // { root, img, caption, counter }
  var lbImages = [];
  var lbIndex = 0;
  var autoTimer = null;

  function stopAuto() { if (autoTimer) { clearInterval(autoTimer); autoTimer = null; } }
  function startAuto() { stopAuto(); autoTimer = setInterval(function () { step(1); }, 5000); }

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
    prev.addEventListener("click", function () { stopAuto(); step(-1); });
    var counter = document.createElement("span");
    counter.className = "lb__counter";
    var next = document.createElement("button");
    next.type = "button"; next.className = "lb__nav"; next.setAttribute("aria-label", "next");
    next.textContent = "›";
    next.addEventListener("click", function () { stopAuto(); step(1); });
    bar.appendChild(prev); bar.appendChild(counter); bar.appendChild(next);

    stage.appendChild(closeBtn);
    stage.appendChild(img);
    stage.appendChild(caption);
    stage.appendChild(bar);
    root.appendChild(backdrop);
    root.appendChild(stage);
    document.body.appendChild(root);

    lb = { root: root, img: img, caption: caption, counter: counter };
    return lb;
  }

  function render() {
    var im = lbImages[lbIndex];
    if (!im) return;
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
    else if (e.key === "ArrowRight") { stopAuto(); step(1); }
    else if (e.key === "ArrowLeft") { stopAuto(); step(-1); }
  }

  function open(images, index) {
    lbImages = images || [];
    lbIndex = index || 0;
    if (!lbImages.length) return;
    ensureLightbox();
    render();
    lb.root.hidden = false;
    document.addEventListener("keydown", onKey);
    startAuto();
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

  // ---------- boot: arrive from ?project= ----------
  function renderInConversation(project) {
    var conv = document.getElementById("conversation");
    if (!conv || !project || !(project.slides || []).length) return;

    var card = document.createElement("article");
    card.className = "card assistant gallery-card";
    card.dataset.project = project.id || "";
    renderStrip(card, project);
    conv.appendChild(card);
    conv.scrollTop = conv.scrollHeight;

    // Auto-launch the slideshow — the point of "Discuss this project". Delay a
    // beat so the greeting renders underneath first; dismiss (Esc / ✕ / backdrop)
    // drops you back into the conversation with the strip still there.
    setTimeout(function () { open(project.slides, 0); }, 500);
  }

  document.addEventListener("lineone:project", function (e) {
    if (e && e.detail) { renderInConversation(e.detail); }
  });

  window.LineOneGallery = { renderStrip: renderStrip, open: open, resolveUrl: resolveUrl };
})();
