/* =========================================================
   SKAMMER'S TUBE — interface engine
   Live mode talks to the local yt-dlp API; preview mode
   simulates the pipeline when the engine is unavailable.
   ========================================================= */

(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Optional remote backend (set <meta name="skammers-api" content="https://...">).
  // Empty means same-origin, which is how the local server runs.
  // A ?api=https://... link overrides and remembers the backend, so a tunnel URL
  // can change without rebuilding the site.
  const API_BASE = (() => {
    const KEY = "skammers-api-base";
    let stored = "";
    try {
      const param = new URLSearchParams(window.location.search).get("api");
      if (param) {
        const cleaned = param.trim().replace(/\/+$/, "");
        if (/^https?:\/\/[^\s]+$/i.test(cleaned)) {
          localStorage.setItem(KEY, cleaned);
          stored = cleaned;
        }
      }
      if (!stored) stored = (localStorage.getItem(KEY) || "").trim();
    } catch {
      stored = "";
    }
    const meta = document.querySelector('meta[name="skammers-api"]');
    const value = (stored || window.SKAMMER_API_BASE || (meta && meta.content) || "").trim();
    return value.replace(/\/+$/, "");
  })();
  const apiUrl = (path) => `${API_BASE}${path}`;

  /* ---------------------------------------------------------
     Elements
  --------------------------------------------------------- */
  const header = $(".site-header");
  const menuBtn = $("#menuBtn");
  const mainNav = $("#mainNav");
  const cursorGlow = $("#cursorGlow");
  const starsCanvas = $("#stars");
  const tabs = $$(".platform-tab");
  const tabIndicator = $("#tabIndicator");
  const urlForm = $("#urlForm");
  const urlInput = $("#mediaUrl");
  const urlShell = $("#urlShell");
  const urlIcon = $("#urlIcon");
  const pasteBtn = $("#pasteBtn");
  const analyzeBtn = $("#analyzeBtn");
  const hintMsg = $("#hintMsg");
  const sampleBtn = $("#sampleBtn");
  const stage = $("#stage");
  const idleState = $("#idleState");
  const skeletonState = $("#skeletonState");
  const resultState = $("#resultState");
  const coverImg = $("#coverImg");
  const coverFallback = $("#coverFallback");
  const coverPlatform = $("#coverPlatform");
  const coverDemo = $("#coverDemo");
  const coverDuration = $("#coverDuration");
  const resultEyebrow = $("#resultEyebrow");
  const resultTitle = $("#resultTitle");
  const resultAuthor = $("#resultAuthor");
  const resultKind = $("#resultKind");
  const resultMeta = $("#resultMeta");
  const formatSwitch = $("#formatSwitch");
  const qualityChips = $("#qualityChips");
  const downloadBtn = $("#downloadBtn");
  const dlFormat = $("#dlFormat");
  const dlDetail = $("#dlDetail");
  const dlProgress = $("#dlProgress");
  const progressStage = $("#progressStage");
  const progressPct = $("#progressPct");
  const progressFill = $("#progressFill");
  const progressNote = $("#progressNote");
  const cancelBtn = $("#cancelBtn");
  const dlSuccess = $("#dlSuccess");
  const successTitle = $("#successTitle");
  const successFormat = $("#successFormat");
  const successSuffix = $("#successSuffix");
  const saveFileBtn = $("#saveFileBtn");
  const finePrint = $("#finePrint");
  const resetBtn = $("#resetBtn");
  const recentPanel = $("#recentPanel");
  const recentList = $("#recentList");
  const clearHistoryBtn = $("#clearHistory");
  const toastStack = $("#toastStack");

  const ICONS = {
    youtube: '<svg viewBox="0 0 24 24"><use href="#i-youtube"/></svg>',
    instagram: '<svg viewBox="0 0 24 24"><use href="#i-instagram"/></svg>',
    link: '<svg viewBox="0 0 24 24"><use href="#i-link"/></svg>',
    check: '<svg viewBox="0 0 24 24"><use href="#i-check"/></svg>',
    warn: '<svg viewBox="0 0 24 24"><use href="#i-bolt"/></svg>',
    music: '<svg viewBox="0 0 24 24"><use href="#i-music"/></svg>',
    video: '<svg viewBox="0 0 24 24"><use href="#i-video"/></svg>'
  };

  const SAMPLE_URL = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";

  /* ---------------------------------------------------------
     State
  --------------------------------------------------------- */
  let activePlatform = "auto";
  let current = null;
  let analyzing = false;
  let progressTimer = null;
  let jobPollTimer = null;
  let downloadRunning = false;
  let analyzeToken = 0;
  let engineLive = false;
  let activeJobId = null;
  let downloadSession = 0;

  const DEMO = {
    youtube: [
      { title: "Midnight Skyline", artist: "Nova Reverie", seconds: 222 },
      { title: "Neon Afterglow", artist: "Echo District", seconds: 198 },
      { title: "Gravity // Slowed", artist: "Lunar Arcade", seconds: 254 },
      { title: "Velvet Static", artist: "The Night Shift", seconds: 176 },
      { title: "Chrome Hearts", artist: "Kida Wave", seconds: 205 },
      { title: "Satellite Dreams", artist: "Polaris Kid", seconds: 241 }
    ],
    instagram: [
      { title: "Sunset Reel — Original Audio", artist: "@skammers.lab", seconds: 28 },
      { title: "Night Drive Aesthetic", artist: "@neon.frames", seconds: 19 },
      { title: "Studio Session Snippet", artist: "@echo.district", seconds: 42 },
      { title: "Golden Hour Loop", artist: "@luna.visuals", seconds: 24 },
      { title: "Bass Check", artist: "@lowend.theory", seconds: 33 }
    ]
  };

  const QUALITIES = {
    mp3: [
      { id: "128", label: "128 kbps" },
      { id: "192", label: "192 kbps" },
      { id: "320", label: "320 kbps" }
    ],
    mp4: [
      { id: "720", label: "720p HD" },
      { id: "1080", label: "1080p Full HD" },
      { id: "2160", label: "4K Ultra" }
    ]
  };

  const DEFAULT_QUALITY = { mp3: "320", mp4: "1080" };

  /* ---------------------------------------------------------
     Utilities
  --------------------------------------------------------- */
  const pad = (n) => String(n).padStart(2, "0");

  function formatDuration(seconds) {
    if (!seconds || seconds <= 0) return "—";
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${pad(m)}:${pad(s)}`;
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function defaultQualityFor(format) {
    if (format === "mp3") return "320";
    if (current && Array.isArray(current.availableHeights) && current.availableHeights.length) {
      const max = current.maxHeight || Math.max(...current.availableHeights);
      const allowed = QUALITIES.mp4.map((q) => Number(q.id)).filter((h) => h <= max);
      if (allowed.length) return String(allowed[allowed.length - 1]);
      return "720";
    }
    return DEFAULT_QUALITY[format];
  }

  function applyEngineMode(live) {
    engineLive = live;
    document.body.classList.toggle("engine-live", live);
    coverDemo.textContent = live ? "LIVE ENGINE" : "PREVIEW BUILD";
    progressNote.textContent = live ? "LIVE EXTRACTION" : "SIMULATED PIPELINE";
    finePrint.textContent = live
      ? "Live engine. Only download media you own or have permission to use."
      : "Preview build. Only download media you own or have permission to use.";
  }

  async function detectEngine() {
    try {
      const res = await fetch(apiUrl("/api/health"), { cache: "no-store" });
      if (!res.ok) throw new Error("Engine offline");
      const data = await res.json();
      applyEngineMode(Boolean(data && data.ok));
    } catch {
      applyEngineMode(false);
    }
  }

  async function apiResolve(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 85000);
    try {
      const res = await fetch(apiUrl("/api/resolve"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
        signal: controller.signal
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "Could not resolve that link.");
      return data.media;
    } catch (error) {
      if (error.name === "AbortError") throw new Error("The extraction engine timed out. Try again.");
      if (error instanceof TypeError) throw new Error("Lost connection to the local engine. Reload and try again.");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  function hashString(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i += 1) {
      hash = (hash << 5) - hash + str.charCodeAt(i);
      hash |= 0;
    }
    return Math.abs(hash);
  }

  function estimateSize(seconds, format, quality) {
    if (format === "mp3") {
      const kbps = Number(quality);
      const mb = (seconds * kbps) / 8 / 1024;
      return `${mb < 1 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
    }
    const perMin = { "720": 5.5, "1080": 11, "2160": 38 }[quality] || 11;
    const mb = (seconds / 60) * perMin;
    return `${mb < 1 ? mb.toFixed(2) : Math.round(mb)} MB`;
  }

  function parseLink(raw) {
    if (!raw) return null;
    let value = raw.trim();
    if (!value) return null;
    if (!/^[a-z]+:\/\//i.test(value)) value = `https://${value}`;

    let url;
    try {
      url = new URL(value);
    } catch {
      return null;
    }

    if (!/^https?:$/.test(url.protocol)) return null;
    const host = url.hostname.replace(/^www\./i, "").toLowerCase();
    const path = url.pathname;

    if (host === "youtu.be") {
      const id = path.split("/").filter(Boolean)[0];
      if (id && /^[A-Za-z0-9_-]{6,20}$/.test(id)) {
        return { platform: "youtube", id, source: "youtube" };
      }
      return null;
    }

    if (host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com")) {
      let id = url.searchParams.get("v");
      if (!id) {
        const m = path.match(/\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{6,20})/);
        if (m) id = m[1];
      }
      if (id && /^[A-Za-z0-9_-]{6,20}$/.test(id)) {
        return { platform: "youtube", id, source: "youtube" };
      }
      return null;
    }

    if (host === "instagram.com" || host.endsWith(".instagram.com") || host === "instagr.am") {
      const m = path.match(/\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
      if (m) {
        return {
          platform: "instagram",
          id: m[2],
          kind: m[1] === "reels" ? "reel" : m[1],
          source: "instagram"
        };
      }
      return null;
    }

    return null;
  }

  function setHint(message, state = "") {
    hintMsg.textContent = message;
    hintMsg.classList.toggle("is-ok", state === "ok");
    hintMsg.classList.toggle("is-error", state === "error");
  }

  function toast(title, message, type = "info") {
    const el = document.createElement("div");
    el.className = `toast toast--${type}`;
    el.innerHTML = `
      <span class="toast-icon">${type === "warn" ? ICONS.warn : type === "ok" ? ICONS.check : ICONS.link}</span>
      <p><strong>${title}</strong>${message}</p>
    `;
    toastStack.appendChild(el);
    window.setTimeout(() => {
      el.classList.add("is-out");
      el.addEventListener("animationend", () => el.remove(), { once: true });
    }, 4200);
  }

  /* ---------------------------------------------------------
     Header + nav
  --------------------------------------------------------- */
  function onScroll() {
    header.classList.toggle("is-scrolled", window.scrollY > 24);
  }
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });

  function closeMenu() {
    mainNav.classList.remove("is-open");
    menuBtn.setAttribute("aria-expanded", "false");
    document.body.classList.remove("menu-open");
  }

  menuBtn.addEventListener("click", () => {
    const open = mainNav.classList.toggle("is-open");
    menuBtn.setAttribute("aria-expanded", String(open));
    document.body.classList.toggle("menu-open", open);
  });

  $$("#mainNav a").forEach((link) => link.addEventListener("click", closeMenu));

  document.addEventListener("click", (e) => {
    if (!mainNav.classList.contains("is-open")) return;
    if (mainNav.contains(e.target) || menuBtn.contains(e.target)) return;
    closeMenu();
  });

  window.addEventListener("resize", () => {
    if (window.innerWidth > 900) closeMenu();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMenu();
    if (e.key === "/" && document.activeElement !== urlInput && !/input|textarea/i.test(document.activeElement.tagName)) {
      e.preventDefault();
      urlInput.focus();
    }
  });

  /* ---------------------------------------------------------
     Cursor glow
  --------------------------------------------------------- */
  if (!prefersReduced && window.matchMedia("(pointer: fine)").matches) {
    let raf = null;
    let x = 0;
    let y = 0;
    window.addEventListener("pointermove", (e) => {
      x = e.clientX;
      y = e.clientY;
      document.body.classList.add("has-cursor");
      if (raf) return;
      raf = requestAnimationFrame(() => {
        cursorGlow.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
        raf = null;
      });
    });
    document.addEventListener("pointerleave", () => document.body.classList.remove("has-cursor"));
  }

  /* ---------------------------------------------------------
     Starfield
  --------------------------------------------------------- */
  if (starsCanvas && !prefersReduced) {
    const ctx = starsCanvas.getContext("2d");
    let width = 0;
    let height = 0;
    let dpr = 1;
    let particles = [];
    let animationId = null;

    function resizeStars() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      starsCanvas.width = width * dpr;
      starsCanvas.height = height * dpr;
      starsCanvas.style.width = `${width}px`;
      starsCanvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const count = Math.min(130, Math.round((width * height) / 14000));
      particles = Array.from({ length: count }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        r: Math.random() * 1.5 + 0.25,
        vx: (Math.random() - 0.5) * 0.12,
        vy: (Math.random() - 0.5) * 0.12,
        alpha: Math.random() * 0.55 + 0.15,
        phase: Math.random() * Math.PI * 2,
        speed: Math.random() * 0.015 + 0.004,
        hue: Math.random() > 0.82 ? "pink" : Math.random() > 0.7 ? "violet" : "cyan"
      }));
    }

    function drawStars(t) {
      ctx.clearRect(0, 0, width, height);
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < -4) p.x = width + 4;
        if (p.x > width + 4) p.x = -4;
        if (p.y < -4) p.y = height + 4;
        if (p.y > height + 4) p.y = -4;

        const twinkle = 0.65 + Math.sin(t * p.speed + p.phase) * 0.35;
        const alpha = p.alpha * twinkle;
        const color =
          p.hue === "pink"
            ? `rgba(255, 120, 180, ${alpha})`
            : p.hue === "violet"
            ? `rgba(160, 130, 255, ${alpha})`
            : `rgba(130, 240, 255, ${alpha})`;

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();

        if (p.r > 1.15) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r * 3.4, 0, Math.PI * 2);
          ctx.fillStyle =
            p.hue === "pink"
              ? `rgba(255, 61, 154, ${alpha * 0.08})`
              : `rgba(70, 245, 255, ${alpha * 0.08})`;
          ctx.fill();
        }
      }
      animationId = requestAnimationFrame(drawStars);
    }

    resizeStars();
    animationId = requestAnimationFrame(drawStars);

    let resizeTimeout;
    window.addEventListener("resize", () => {
      window.clearTimeout(resizeTimeout);
      resizeTimeout = window.setTimeout(resizeStars, 160);
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        cancelAnimationFrame(animationId);
        animationId = null;
      } else if (!animationId) {
        animationId = requestAnimationFrame(drawStars);
      }
    });
  }

  /* ---------------------------------------------------------
     Reveal on scroll
  --------------------------------------------------------- */
  const revealEls = $$(".reveal");
  if ("IntersectionObserver" in window && !prefersReduced) {
    const revealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("in");
            revealObserver.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: "0px 0px -40px 0px" }
    );
    revealEls.forEach((el, i) => {
      el.style.transitionDelay = `${Math.min((i % 5) * 45, 180)}ms`;
      revealObserver.observe(el);
    });
  } else {
    revealEls.forEach((el) => el.classList.add("in"));
  }

  /* ---------------------------------------------------------
     Animated counters
  --------------------------------------------------------- */
  const counters = $$(".stat-num[data-count]");
  if ("IntersectionObserver" in window && !prefersReduced) {
    const counterObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const el = entry.target;
          const target = Number(el.dataset.count);
          const suffix = el.dataset.suffix || "";
          const start = performance.now();
          const duration = 1100;

          function tick(now) {
            const p = Math.min((now - start) / duration, 1);
            const eased = 1 - Math.pow(1 - p, 3);
            el.textContent = `${Math.round(target * eased)}${suffix}`;
            if (p < 1) requestAnimationFrame(tick);
            else el.textContent = `${target}${suffix}`;
          }
          requestAnimationFrame(tick);
          counterObserver.unobserve(el);
        });
      },
      { threshold: 0.6 }
    );
    counters.forEach((el) => counterObserver.observe(el));
  }

  /* ---------------------------------------------------------
     Platform tabs + indicator
  --------------------------------------------------------- */
  function moveIndicator() {
    const active = tabs.find((t) => t.classList.contains("is-active"));
    if (!active) return;
    tabIndicator.style.width = `${active.offsetWidth}px`;
    tabIndicator.style.transform = `translateX(${active.offsetLeft - 5}px)`;
  }

  function setActiveTab(platform) {
    activePlatform = platform;
    tabs.forEach((tab) => {
      const on = tab.dataset.platform === platform;
      tab.classList.toggle("is-active", on);
      tab.setAttribute("aria-selected", String(on));
    });
    moveIndicator();
  }

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      setActiveTab(tab.dataset.platform);
      const map = {
        auto: "Paste a YouTube or Instagram link…",
        youtube: "Paste a YouTube video, Short or live link…",
        instagram: "Paste an Instagram reel, post or IGTV link…"
      };
      urlInput.placeholder = map[activePlatform];
      urlInput.focus();
    });
  });

  window.addEventListener("load", moveIndicator);
  window.addEventListener("resize", moveIndicator);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(moveIndicator);
  window.setTimeout(moveIndicator, 60);

  /* ---------------------------------------------------------
     Link detection
  --------------------------------------------------------- */
  function updateDetection() {
    const raw = urlInput.value.trim();
    urlShell.classList.remove("is-invalid");

    if (!raw) {
      urlShell.dataset.platform = "";
      urlIcon.innerHTML = ICONS.link;
      setHint("Supports youtube.com, youtu.be, instagram.com/reel · paste & go.");
      return;
    }

    const parsed = parseLink(raw);
    if (parsed) {
      urlShell.dataset.platform = parsed.platform;
      urlIcon.innerHTML = ICONS[parsed.platform];
      setHint(
        `${parsed.platform === "youtube" ? "YouTube" : "Instagram"} signal detected · ID ${parsed.id}`,
        "ok"
      );
    } else {
      urlShell.dataset.platform = "";
      urlIcon.innerHTML = ICONS.link;
      setHint("Link not recognized. Use a public YouTube or Instagram URL.", "error");
    }
  }

  urlInput.addEventListener("input", updateDetection);

  pasteBtn.addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        urlInput.value = text.trim();
        updateDetection();
        urlInput.focus();
        toast("Link pasted", "Ready to analyze.", "ok");
      } else {
        urlInput.focus();
        toast("Clipboard is empty", "Paste your link manually.", "warn");
      }
    } catch {
      urlInput.focus();
      toast("Clipboard blocked", "Use Ctrl/Cmd + V to paste the link.", "warn");
    }
  });

  sampleBtn.addEventListener("click", () => {
    urlInput.value = SAMPLE_URL;
    setActiveTab("auto");
    updateDetection();
    urlInput.focus();
    analyzeLink();
  });

  urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      urlForm.requestSubmit();
    }
  });

  /* ---------------------------------------------------------
     Analyze
  --------------------------------------------------------- */
  urlForm.addEventListener("submit", (e) => {
    e.preventDefault();
    analyzeLink();
  });

  function setLoading(on) {
    analyzing = on;
    analyzeBtn.classList.toggle("is-loading", on);
    analyzeBtn.disabled = on;
    urlInput.disabled = on;
    pasteBtn.disabled = on;
  }

  function showStage(which) {
    idleState.hidden = which !== "idle";
    skeletonState.hidden = which !== "skeleton";
    resultState.hidden = which !== "result";
  }

  async function analyzeLink() {
    if (analyzing) return;
    const raw = urlInput.value.trim();

    if (!raw) {
      urlShell.classList.add("is-invalid");
      setHint("Paste a link first — or try the sample.", "error");
      urlInput.focus();
      toast("No link detected", "Drop a YouTube or Instagram URL into the console.", "warn");
      return;
    }

    const parsed = parseLink(raw);
    if (!parsed) {
      urlShell.classList.add("is-invalid");
      setHint("That doesn't look like a YouTube or Instagram link.", "error");
      urlInput.focus();
      toast("Unrecognized link", "Use a public YouTube or Instagram URL.", "warn");
      return;
    }

    if (downloadRunning) cancelActiveJobSilently();

    setActiveTab(parsed.platform);
    setLoading(true);
    showStage("skeleton");
    setHint(engineLive ? "Extracting metadata · the engine is reading the source…" : "Analyzing signal · resolving metadata…");

    const token = ++analyzeToken;

    try {
      let media = null;
      if (engineLive) {
        media = await apiResolve(raw);
      } else {
        await wait(1000);
      }
      if (token !== analyzeToken) return;

      buildResult(parsed, media);
      showStage("result");
      setHint("Signal locked · choose a format below.", "ok");
      if (window.innerWidth < 900) {
        stage.scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth", block: "nearest" });
      }
    } catch (error) {
      if (token !== analyzeToken) return;
      current = null;
      showStage("idle");
      urlShell.classList.add("is-invalid");
      setHint(error.message || "Could not resolve that link.", "error");
      toast("Resolve failed", error.message || "The source could not be processed.", "warn");
    } finally {
      if (token === analyzeToken) setLoading(false);
    }
  }

  function buildResult(parsed, media) {
    const isYT = parsed.platform === "youtube";
    const pool = isYT ? DEMO.youtube : DEMO.instagram;
    const seed = hashString(parsed.id);
    const pick = pool[seed % pool.length];

    const isLive = Boolean(media && media.isLive);
    const seconds = Number(media && media.duration) || (isYT ? pick.seconds : Math.max(12, Math.min(pick.seconds, 60)));
    const duration = isLive ? "LIVE" : formatDuration(seconds);
    const kindMap = { video: "Video", short: "Short", live: "Live", reel: "Reel", reels: "Reel", p: "Post", tv: "IGTV", post: "Post", igtv: "IGTV" };
    const kind = kindMap[String(media && media.kind ? media.kind : parsed.kind || "video").toLowerCase()] || (isYT ? "Video" : "Reel");
    const title = media && media.title ? media.title : pick.title;
    const artist = media && media.author ? media.author : pick.artist;

    current = {
      ...parsed,
      title,
      artist,
      seconds,
      duration,
      kind,
      format: "mp3",
      quality: DEFAULT_QUALITY.mp3,
      link: urlInput.value.trim(),
      availableHeights: media && Array.isArray(media.heights) ? media.heights : null,
      maxHeight: media && media.maxHeight ? Number(media.maxHeight) : 0,
      backendClient: media && media.client ? String(media.client) : null,
      isLive
    };

    coverPlatform.textContent = isYT ? "YouTube" : "Instagram";
    coverDuration.textContent = duration;
    resultEyebrow.textContent = `SIGNAL LOCKED · ${kind.toUpperCase()} SOURCE`;
    resultTitle.textContent = title;
    resultAuthor.textContent = artist;
    resultKind.textContent = kind;
    resultMeta.textContent = engineLive ? "Ready to download" : "Ready to convert";

    coverImg.hidden = true;
    coverFallback.hidden = false;
    coverImg.onload = () => {
      coverImg.hidden = false;
      coverFallback.hidden = true;
    };
    coverImg.onerror = () => {
      coverImg.hidden = true;
      coverFallback.hidden = false;
    };

    const thumbnail =
      (media && media.thumbnail) ||
      (isYT ? `https://i.ytimg.com/vi/${encodeURIComponent(parsed.id)}/hqdefault.jpg` : null);

    if (thumbnail) {
      coverImg.referrerPolicy = "no-referrer";
      coverImg.alt = "Media cover preview";
      coverImg.src = thumbnail;
    } else {
      coverImg.removeAttribute("src");
      coverImg.alt = "";
    }

    formatSwitch.querySelectorAll(".seg").forEach((seg) => {
      seg.classList.toggle("is-active", seg.dataset.format === "mp3");
      seg.disabled = false;
    });

    renderQualities();
    updateDownloadSummary();
    resetDownloadUI();
  }

  function renderQualities() {
    let list = QUALITIES[current.format];
    current.bestOnly = false;
    if (current.format === "mp4" && Array.isArray(current.availableHeights) && current.availableHeights.length) {
      const max = current.maxHeight || Math.max(...current.availableHeights);
      const filtered = max >= 720 ? list.filter((q) => Number(q.id) <= max) : [];
      if (!filtered.length) current.bestOnly = true;
      list = filtered.length ? filtered : [{ id: "720", label: "Best available" }];
      if (!list.some((q) => q.id === current.quality)) {
        current.quality = list[list.length - 1].id;
      }
    }

    qualityChips.innerHTML = "";
    list.forEach((q) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "q-chip" + (q.id === current.quality ? " is-active" : "");
      btn.dataset.quality = q.id;
      btn.textContent = q.label;
      btn.addEventListener("click", () => {
        if (downloadRunning) return;
        dismissSuccess();
        current.quality = q.id;
        qualityChips.querySelectorAll(".q-chip").forEach((c) => {
          c.classList.toggle("is-active", c === btn);
        });
        updateDownloadSummary();
      });
      qualityChips.appendChild(btn);
    });
  }

  formatSwitch.addEventListener("click", (e) => {
    const seg = e.target.closest(".seg");
    if (!seg || downloadRunning || !current) return;
    const format = seg.dataset.format;
    if (format === current.format) return;

    dismissSuccess();
    current.format = format;
    current.quality = defaultQualityFor(format);
    formatSwitch.querySelectorAll(".seg").forEach((s) => {
      s.classList.toggle("is-active", s === seg);
    });
    renderQualities();
    updateDownloadSummary();
    toast(
      `${format.toUpperCase()} selected`,
      format === "mp3" ? "Audio extraction mode engaged." : "Video muxing mode engaged.",
      "info"
    );
  });

  function updateDownloadSummary() {
    if (!current) return;
    const sizeLabel = current.seconds > 0 ? `~${estimateSize(current.seconds, current.format, current.quality)}` : "size varies";
    dlFormat.textContent = current.format.toUpperCase();
    dlDetail.textContent = `${qualityLabelText()} · ${sizeLabel}`;
  }

  /* ---------------------------------------------------------
     Download pipeline (live + preview)
  --------------------------------------------------------- */
  const STAGES = [
    [0, "Resolving source…"],
    [16, "Verifying stream…"],
    [34, "Extracting media…"],
    [58, "Transcoding payload…"],
    [78, "Optimizing bitrate…"],
    [93, "Finalizing file…"],
    [100, "Complete"]
  ];

  function stageFor(pct) {
    let label = STAGES[0][1];
    for (const [threshold, text] of STAGES) {
      if (pct >= threshold) label = text;
      else break;
    }
    return label;
  }

  function qualityLabelText() {
    if (!current) return "";
    if (current.format === "mp3") return `${current.quality} kbps`;
    return current.bestOnly ? "Best available" : `${current.quality}p`;
  }

  function formatLabel() {
    if (!current) return "";
    return `${current.format.toUpperCase()} · ${qualityLabelText()}`;
  }

  function stopTimers() {
    window.clearInterval(progressTimer);
    progressTimer = null;
    window.clearTimeout(jobPollTimer);
    jobPollTimer = null;
  }

  function enableDownloadControls() {
    formatSwitch.querySelectorAll(".seg").forEach((s) => (s.disabled = false));
    qualityChips.querySelectorAll(".q-chip").forEach((c) => (c.disabled = false));
  }

  function resetDownloadUI() {
    downloadSession += 1;
    stopTimers();
    downloadRunning = false;
    activeJobId = null;
    dlProgress.hidden = true;
    dlSuccess.hidden = true;
    downloadBtn.hidden = false;
    downloadBtn.disabled = false;
    saveFileBtn.hidden = true;
    saveFileBtn.removeAttribute("href");
    progressFill.style.width = "0%";
    progressPct.textContent = "0%";
    progressStage.textContent = STAGES[0][1];
    cancelBtn.disabled = false;
    if (current) enableDownloadControls();
  }

  function dismissSuccess() {
    if (dlSuccess.hidden) return;
    dlSuccess.hidden = true;
    saveFileBtn.hidden = true;
    downloadBtn.hidden = false;
    downloadBtn.disabled = false;
    progressFill.style.width = "0%";
    progressPct.textContent = "0%";
  }

  function cancelActiveJobSilently() {
    const id = activeJobId;
    downloadRunning = false;
    activeJobId = null;
    stopTimers();
    if (id) {
      fetch(apiUrl(`/api/jobs/${id}`), { method: "DELETE" }).catch(() => {});
    }
  }

  downloadBtn.addEventListener("click", () => {
    if (!current || downloadRunning) return;
    startDownload();
  });

  function startDownload() {
    if (!current || downloadRunning) return;
    downloadSession += 1;
    downloadRunning = true;
    stopTimers();

    downloadBtn.hidden = true;
    dlSuccess.hidden = true;
    saveFileBtn.hidden = true;
    dlProgress.hidden = false;
    progressNote.textContent = engineLive ? "LIVE EXTRACTION" : "SIMULATED PIPELINE";
    progressFill.style.width = "0%";
    progressPct.textContent = "0%";
    progressStage.textContent = engineLive ? "Starting engine…" : stageFor(0);
    formatSwitch.querySelectorAll(".seg").forEach((s) => (s.disabled = true));
    qualityChips.querySelectorAll(".q-chip").forEach((c) => (c.disabled = true));

    if (engineLive) startLiveDownload();
    else startSimulatedDownload();
  }

  /* ----- preview mode ----- */

  function startSimulatedDownload() {
    let progress = 0;
    const speed = current.format === "mp3" ? 2.4 : 1.9;

    progressTimer = window.setInterval(() => {
      if (!downloadRunning) return;
      const remaining = 100 - progress;
      progress = Math.min(100, progress + Math.random() * speed + remaining * 0.014);
      const rounded = Math.floor(progress);

      progressFill.style.width = `${progress}%`;
      progressPct.textContent = `${rounded}%`;
      progressStage.textContent = stageFor(rounded);

      if (progress >= 100) {
        window.clearInterval(progressTimer);
        progressTimer = null;
        finishDemoDownload();
      }
    }, 90);
  }

  function finishDemoDownload() {
    downloadRunning = false;
    progressStage.textContent = "Complete";
    progressPct.textContent = "100%";
    progressFill.style.width = "100%";
    window.setTimeout(() => {
      dlProgress.hidden = true;
      dlSuccess.hidden = false;
      successTitle.textContent = "Demo pipeline complete";
      successFormat.textContent = formatLabel();
      successSuffix.textContent = " would be ready. Connect a licensed extraction API to deliver live files.";
      saveFileBtn.hidden = true;
      addHistory(current);
      enableDownloadControls();
      toast("Demo pipeline complete", "Connect a licensed extraction API for live file delivery.", "ok");
    }, 420);
  }

  /* ----- live mode ----- */

  async function startLiveDownload() {
    try {
      const res = await fetch(apiUrl("/api/jobs"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: current.link,
          format: current.format,
          quality: current.quality,
          client: current.backendClient || undefined
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "Could not start the download.");
      if (!downloadRunning) {
        fetch(apiUrl(`/api/jobs/${data.job.id}`), { method: "DELETE" }).catch(() => {});
        return;
      }
      activeJobId = data.job.id;
      applyJobProgress(data.job);
      pollLiveJob(data.job.id);
    } catch (error) {
      failDownload(error.message || "Could not start the download.");
    }
  }

  async function pollLiveJob(id, failures = 0) {
    if (!downloadRunning || activeJobId !== id) return;
    try {
      const res = await fetch(apiUrl(`/api/jobs/${id}`), { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Lost contact with the download engine.");
      }
      if (!downloadRunning || activeJobId !== id) return;

      applyJobProgress(data.job);
      if (data.job.status === "complete") {
        completeLiveDownload(data.job);
        return;
      }
      if (data.job.status === "error") {
        failDownload(data.job.error || "The extraction engine failed.");
        return;
      }
      jobPollTimer = window.setTimeout(() => pollLiveJob(id, 0), 650);
    } catch (error) {
      if (failures >= 5) {
        failDownload(error.message || "Lost contact with the download engine.");
        return;
      }
      jobPollTimer = window.setTimeout(() => pollLiveJob(id, failures + 1), 1100);
    }
  }

  function applyJobProgress(job) {
    const pct = Math.max(0, Math.min(100, Number(job.progress) || 0));
    progressFill.style.width = `${pct}%`;
    progressPct.textContent = `${Math.round(pct)}%`;
    progressStage.textContent = job.stage || "Working…";
  }

  function completeLiveDownload(job) {
    downloadRunning = false;
    stopTimers();
    activeJobId = null;

    const session = downloadSession;
    const formatText = formatLabel();
    const historyItem = current ? { ...current } : null;

    progressStage.textContent = "Saving file…";
    progressPct.textContent = "100%";
    progressFill.style.width = "100%";

    const fileUrl = apiUrl(`/api/jobs/${job.id}/file`);
    saveFileBtn.href = fileUrl;
    saveFileBtn.download = job.filename || "";
    saveFileBtn.hidden = false;

    // Fetch into a blob so the browser saves it without needing an extra click.
    // The Save file link stays as a fallback if the blob transfer fails.
    triggerBlobDownload(fileUrl, job.filename).finally(() => {
      if (session !== downloadSession) return;
      dlProgress.hidden = true;
      dlSuccess.hidden = false;
      successTitle.textContent = "File ready";
      successFormat.textContent = formatText;
      successSuffix.textContent = " is ready. Check your browser's downloads.";
      enableDownloadControls();
      if (historyItem) addHistory(historyItem);
      toast("Download complete", job.filename ? `Saved ${job.filename}` : "Check your browser downloads.", "ok");
    });
  }

  async function triggerBlobDownload(fileUrl, filename) {
    try {
      const res = await fetch(fileUrl, { cache: "no-store" });
      if (!res.ok) throw new Error("File unavailable");
      const blob = await res.blob();
      if (!blob.size) throw new Error("Empty file");
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename || "download";
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 120000);
    } catch {
      // Fall back to the direct same-origin link.
      const link = document.createElement("a");
      link.href = fileUrl;
      link.download = filename || "";
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      window.setTimeout(() => link.remove(), 2000);
    }
  }

  function failDownload(message) {
    const id = activeJobId;
    stopTimers();
    downloadRunning = false;
    activeJobId = null;
    if (id) fetch(apiUrl(`/api/jobs/${id}`), { method: "DELETE" }).catch(() => {});
    dlProgress.hidden = true;
    downloadBtn.hidden = false;
    downloadBtn.disabled = false;
    enableDownloadControls();
    setHint(message, "error");
    toast("Download failed", message, "warn");
  }

  cancelBtn.addEventListener("click", () => {
    if (!downloadRunning) return;
    const id = activeJobId;
    downloadRunning = false;
    activeJobId = null;
    stopTimers();
    if (id) fetch(apiUrl(`/api/jobs/${id}`), { method: "DELETE" }).catch(() => {});
    dlProgress.hidden = true;
    downloadBtn.hidden = false;
    downloadBtn.disabled = false;
    enableDownloadControls();
    setHint("Transfer cancelled.", "");
    toast("Transfer cancelled", "No file was generated.", "warn");
  });

  resetBtn.addEventListener("click", () => {
    cancelActiveJobSilently();
    resetDownloadUI();
    current = null;
    urlInput.value = "";
    updateDetection();
    setActiveTab("auto");
    urlInput.placeholder = "Paste a YouTube or Instagram link…";
    showStage("idle");
    urlInput.focus();
    stage.scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth", block: "nearest" });
  });

  /* ---------------------------------------------------------
     History
  --------------------------------------------------------- */
  const HISTORY_KEY = "skammers_tube_history";

  function readHistory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
      return Array.isArray(parsed) ? parsed.slice(0, 6) : [];
    } catch {
      return [];
    }
  }

  function writeHistory(items) {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, 6)));
    } catch {
      /* storage unavailable — ignore */
    }
  }

  function timeAgo(ts) {
    const diff = Math.max(0, Date.now() - ts);
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
  }

  function addHistory(item) {
    const items = readHistory().filter(
      (h) => !(h.id === item.id && h.platform === item.platform && h.format === item.format && h.quality === item.quality)
    );
    items.unshift({
      platform: item.platform,
      id: item.id,
      title: item.title,
      artist: item.artist,
      format: item.format,
      quality: item.quality,
      link: item.link,
      time: Date.now()
    });
    writeHistory(items);
    renderHistory();
  }

  function renderHistory() {
    const items = readHistory();
    recentPanel.hidden = items.length === 0;
    recentList.innerHTML = "";

    items.forEach((item) => {
      const row = document.createElement("div");
      row.className = "recent-item";
      row.dataset.platform = item.platform;
      row.innerHTML = `
        ${item.platform === "youtube" ? ICONS.youtube : ICONS.instagram}
        <span class="ri-title"></span>
        <span class="ri-tag"></span>
        <span class="ri-time"></span>
      `;
      row.querySelector(".ri-title").textContent = item.title;
      row.querySelector(".ri-tag").textContent =
        `${item.format.toUpperCase()} · ${item.format === "mp3" ? `${item.quality}kbps` : `${item.quality}p`}`;
      row.querySelector(".ri-time").textContent = timeAgo(item.time);
      row.title = "Reload this link";
      row.addEventListener("click", () => {
        if (item.link) {
          urlInput.value = item.link;
          updateDetection();
          setActiveTab(item.platform);
          analyzeLink();
        }
      });
      recentList.appendChild(row);
    });
  }

  clearHistoryBtn.addEventListener("click", () => {
    writeHistory([]);
    renderHistory();
    toast("Log cleared", "Your recent signals are gone.", "ok");
  });

  renderHistory();

  detectEngine();

  /* ---------------------------------------------------------
     Prefill affordance: focus URL when arriving with #downloader
  --------------------------------------------------------- */
  if (window.location.hash === "#downloader") {
    window.setTimeout(() => {
      if (window.innerWidth > 900) urlInput.focus({ preventScroll: true });
    }, 500);
  }
})();
