// FocusGate Content Script — Document Gate, Video Shield & Doomscroll Monitor

(() => {
  if (window.__focusGateInjected) return;
  window.__focusGateInjected = true;

  let pageState = {
    evalResult: { active: false, mode: "allow", domainKey: "", delaySec: 15, cooldownSec: 300, allowVideoUnlock: true },
    workMode: { active: false, timerEnd: null },
    timing: { initialDelaySec: 15, cooldownSec: 300, allowVideoUnlock: true },
    cooldownUntil: 0,
    unlockedVideos: {},
    doomscrollInfo: {
      tracked: false,
      enabled: true,
      domain: "",
      sessionSec: 0,
      dailySec: 0,
      limitSec: 1800,
      renagSec: 300,
      showCornerBadge: true,
      cornerPosition: "top-right"
    }
  };

  let lastNormalizedUrl = fgNormalizePageUrl(location.href);
  let styleEl = null;
  let overlayMap = new Map();
  let elementCounter = 0;
  let rafSyncPending = false;

  // Doomscroll HUD & Tracking State
  let doomHud = null;
  let doomModal = null;
  let unflushedSec = 0;
  let flushInFlight = false;
  let lastActivityAt = Date.now();
  let localCornerOverride = null; // Allows 1-click corner flip on current page

  const IDLE_PAUSE_MS = 3 * 60 * 1000; // Pause counting if 3m of zero input & no playing media

  const EMBED_PATTERNS = [
    /youtube\.com\/embed\//i,
    /youtube-nocookie\.com\/embed\//i,
    /player\.vimeo\.com\/video\//i,
    /player\.twitch\.tv\//i,
    /clips\.twitch\.tv\/embed/i,
    /tiktok\.com\/embed/i,
    /dailymotion\.com\/embed\//i
  ];

  function isVideoModeActive() {
    return Boolean(pageState.evalResult?.active && pageState.evalResult?.mode === "videos");
  }

  function mountStaticShadow(shadow, staticHtml) {
    const parsed = new DOMParser().parseFromString(staticHtml, "text/html");
    for (const node of [...parsed.head.childNodes, ...parsed.body.childNodes]) {
      shadow.appendChild(document.importNode(node, true));
    }
  }

  function ensureHelperStyles() {
    if (styleEl && styleEl.isConnected) return;
    const root = document.head || document.documentElement;
    if (!root) return;
    styleEl = document.createElement("style");
    styleEl.id = "focusgate-helper-style";
    styleEl.textContent = `
      video[data-fg-video-blocked="1"],
      iframe[data-fg-video-blocked="1"] {
        visibility: hidden !important;
        pointer-events: none !important;
      }
    `;
    root.appendChild(styleEl);
  }

  function getElementId(el) {
    if (!el.dataset.fgElemId) {
      elementCounter += 1;
      el.dataset.fgElemId = "fg_" + elementCounter;
    }
    return el.dataset.fgElemId;
  }

  function getVideoKey(el) {
    const normUrl = fgNormalizePageUrl(location.href);
    const host = location.hostname.toLowerCase();
    if (
      (host.endsWith("youtube.com") || host === "youtu.be") &&
      (location.pathname.startsWith("/watch") || location.pathname.startsWith("/shorts/"))
    ) {
      const inMainPlayer = Boolean(el.closest("#movie_player, #shorts-player, ytd-player"));
      if (inMainPlayer) {
        return `watch::${normUrl}`;
      }
    }
    if (el.tagName === "IFRAME") {
      const orig = el.dataset.fgOriginalSrc || el.getAttribute("src") || getElementId(el);
      return `embed::${normUrl}::${orig}`;
    }
    return `elem::${normUrl}::${getElementId(el)}`;
  }

  function isElementUnlocked(el) {
    const key = getVideoKey(el);
    return Boolean(pageState.unlockedVideos && pageState.unlockedVideos[key]);
  }

  function getAnchorContainer(el) {
    if (el.tagName === "VIDEO") {
      const ytPlayer = el.closest("#movie_player, #shorts-player, .html5-video-player");
      if (ytPlayer) return ytPlayer;
    }
    return el;
  }

  function isEmbedIframe(el) {
    if (!el || el.tagName !== "IFRAME") return false;
    const src = el.dataset.fgOriginalSrc || el.getAttribute("src") || "";
    if (!src || src === "about:blank") {
      return Boolean(el.dataset.fgOriginalSrc);
    }
    return EMBED_PATTERNS.some((re) => re.test(src));
  }

  function lockMediaElement(el) {
    ensureHelperStyles();
    if (document.fullscreenElement && (document.fullscreenElement === el || document.fullscreenElement.contains(el))) {
      try {
        document.exitFullscreen();
      } catch (_) {}
    }

    if (el.tagName === "VIDEO") {
      if (el.dataset.fgWasMuted === undefined) {
        el.dataset.fgWasMuted = el.muted ? "1" : "0";
      }
      try {
        el.pause();
      } catch (_) {}
      el.muted = true;
      el.autoplay = false;
      el.preload = "none";
      el.dataset.fgVideoBlocked = "1";
    } else if (el.tagName === "IFRAME") {
      const curSrc = el.getAttribute("src") || "";
      if (curSrc && curSrc !== "about:blank") {
        el.dataset.fgOriginalSrc = curSrc;
        el.setAttribute("src", "about:blank");
      }
      el.dataset.fgVideoBlocked = "1";
    }

    if (!overlayMap.has(el)) {
      overlayMap.set(el, createOverlayController(el));
    } else {
      overlayMap.get(el).refreshState();
    }
  }

  function unlockMediaElement(el, autoPlay = false) {
    const ctrl = overlayMap.get(el);
    if (ctrl) {
      ctrl.destroy();
      overlayMap.delete(el);
    }

    delete el.dataset.fgVideoBlocked;

    if (el.tagName === "VIDEO") {
      if (el.dataset.fgWasMuted === "0") {
        el.muted = false;
      }
      delete el.dataset.fgWasMuted;
      if (autoPlay) {
        try {
          el.muted = false;
          el.play().catch(() => {});
        } catch (_) {}
      }
    } else if (el.tagName === "IFRAME") {
      const orig = el.dataset.fgOriginalSrc;
      if (orig && (el.getAttribute("src") === "about:blank" || !el.getAttribute("src"))) {
        el.setAttribute("src", orig);
      }
    }
  }

  function clearAllVideoLocks() {
    for (const [el, ctrl] of overlayMap.entries()) {
      ctrl.destroy();
      delete el.dataset.fgVideoBlocked;
      if (el.tagName === "VIDEO") {
        if (el.dataset.fgWasMuted === "0") el.muted = false;
        delete el.dataset.fgWasMuted;
      } else if (el.tagName === "IFRAME" && el.dataset.fgOriginalSrc) {
        if (el.getAttribute("src") === "about:blank") {
          el.setAttribute("src", el.dataset.fgOriginalSrc);
        }
      }
    }
    overlayMap.clear();
  }

  function scanAndEnforceVideos() {
    if (!document.body) return;
    if (!isVideoModeActive()) {
      if (overlayMap.size > 0) {
        clearAllVideoLocks();
      }
      return;
    }

    for (const [el, ctrl] of overlayMap.entries()) {
      if (!el.isConnected) {
        ctrl.destroy();
        overlayMap.delete(el);
      }
    }

    const videos = document.querySelectorAll("video");
    for (const v of videos) {
      if (isElementUnlocked(v)) {
        if (v.dataset.fgVideoBlocked === "1" || overlayMap.has(v)) {
          unlockMediaElement(v, false);
        }
      } else {
        lockMediaElement(v);
      }
    }

    const iframes = document.querySelectorAll("iframe");
    for (const f of iframes) {
      if (!isEmbedIframe(f)) continue;
      if (isElementUnlocked(f)) {
        if (f.dataset.fgVideoBlocked === "1" || overlayMap.has(f)) {
          unlockMediaElement(f, false);
        }
      } else {
        lockMediaElement(f);
      }
    }

    schedulePositionSync();
  }

  function createOverlayController(targetEl) {
    const host = document.createElement("div");
    host.className = "focusgate-shield-host";
    host.style.cssText = [
      "position: absolute",
      "top: 0px",
      "left: 0px",
      "width: 0px",
      "height: 0px",
      "z-index: 600",
      "display: none",
      "pointer-events: auto"
    ].join(";");

    const shadow = host.attachShadow({ mode: "closed" });
    mountStaticShadow(shadow, `
      <style>
        :host {
          all: initial;
          box-sizing: border-box;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .card {
          width: 100%;
          height: 100%;
          box-sizing: border-box;
          background: radial-gradient(circle at top, #132220 0%, #0b1117 100%);
          border: 1px solid rgba(16, 185, 129, 0.28);
          border-radius: 10px;
          color: #f1f5f9;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          text-align: center;
          padding: 16px;
          gap: 10px;
          overflow: hidden;
          user-select: none;
        }
        .badge {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          color: #34d399;
          background: rgba(16, 185, 129, 0.14);
          border: 1px solid rgba(16, 185, 129, 0.3);
          padding: 4px 10px;
          border-radius: 999px;
        }
        .dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #10b981;
        }
        .title {
          font-size: 16px;
          font-weight: 650;
          color: #f8fafc;
          margin: 0;
        }
        .sub {
          font-size: 12.5px;
          color: #94a3b8;
          max-width: 360px;
          line-height: 1.45;
          margin: 0;
        }
        .cooldown-box {
          background: rgba(245, 158, 11, 0.12);
          border: 1px solid rgba(245, 158, 11, 0.35);
          color: #fcd34d;
          padding: 8px 14px;
          border-radius: 8px;
          font-size: 13px;
          font-weight: 600;
          font-variant-numeric: tabular-nums;
        }
        .wait-box {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 8px;
        }
        .wait-count {
          font-size: 22px;
          font-weight: 700;
          color: #34d399;
          font-variant-numeric: tabular-nums;
        }
        .wait-hint {
          font-size: 11.5px;
          color: #94a3b8;
        }
        .btn-row {
          display: flex;
          align-items: center;
          gap: 8px;
          margin-top: 2px;
        }
        button {
          appearance: none;
          border: none;
          border-radius: 8px;
          padding: 8px 14px;
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
          transition: background 0.15s ease, transform 0.1s ease;
          font-family: inherit;
        }
        button:active {
          transform: scale(0.98);
        }
        .btn-unlock {
          background: rgba(16, 185, 129, 0.18);
          color: #ecfdf5;
          border: 1px solid rgba(16, 185, 129, 0.45);
        }
        .btn-unlock:hover {
          background: rgba(16, 185, 129, 0.3);
        }
        .btn-cancel {
          background: rgba(148, 163, 184, 0.14);
          color: #cbd5e1;
          border: 1px solid rgba(148, 163, 184, 0.25);
        }
        .btn-cancel:hover {
          background: rgba(148, 163, 184, 0.24);
        }
        @media (max-height: 170px) {
          .sub { display: none; }
          .card { padding: 8px; gap: 6px; }
          .title { font-size: 13px; }
        }
      </style>
      <div class="card" id="card">
        <div class="badge"><span class="dot"></span><span id="badgeText">Work Mode · Video Paused</span></div>
        <p class="title" id="titleText">Video blocked during Work Mode</p>
        <p class="sub" id="subText">Page content remains available while distracting video streams are paused.</p>
        <div id="actionArea"></div>
      </div>
    `);

    (document.body || document.documentElement).appendChild(host);

    const badgeText = shadow.getElementById("badgeText");
    const subText = shadow.getElementById("subText");
    const actionArea = shadow.getElementById("actionArea");

    let waitingUnlock = false;
    let remainingDelay = 0;
    let tickTimer = null;
    let destroyed = false;

    function stopTick() {
      if (tickTimer) {
        clearInterval(tickTimer);
        tickTimer = null;
      }
    }

    function startTickIfNeeded() {
      if (tickTimer || destroyed) return;
      tickTimer = setInterval(() => {
        if (destroyed) {
          stopTick();
          return;
        }
        if (!targetEl.isConnected || isElementUnlocked(targetEl)) {
          if (isElementUnlocked(targetEl)) {
            unlockMediaElement(targetEl, false);
          }
          return;
        }
        if (waitingUnlock) {
          if (!document.hidden) {
            remainingDelay = Math.max(0, remainingDelay - 1);
            if (remainingDelay <= 0) {
              waitingUnlock = false;
              finalizeVideoUnlock();
              return;
            }
          }
          render();
        } else if (pageState.cooldownUntil > Date.now() || pageState.workMode?.timerEnd) {
          render();
        } else {
          stopTick();
          render();
        }
      }, 1000);
    }

    async function finalizeVideoUnlock() {
      const videoKey = getVideoKey(targetEl);
      try {
        const res = await browser.runtime.sendMessage({
          type: "GRANT_VIDEO_PASS",
          videoKey,
          pageUrl: location.href
        });
        if (res && res.ok) {
          pageState.cooldownUntil = res.cooldownUntil || 0;
          pageState.unlockedVideos = res.unlockedVideos || {
            ...pageState.unlockedVideos,
            [videoKey]: Date.now()
          };
          unlockMediaElement(targetEl, true);
        } else if (res && res.cooldownUntil) {
          pageState.cooldownUntil = res.cooldownUntil;
          render();
          startTickIfNeeded();
        }
      } catch (_) {}
    }

    function render() {
      if (destroyed) return;
      const now = Date.now();
      if (pageState.workMode?.active && pageState.workMode?.timerEnd && pageState.workMode.timerEnd > now) {
        const leftSec = Math.ceil((pageState.workMode.timerEnd - now) / 1000);
        badgeText.textContent = `Work Mode · ${fgFormatClock(leftSec)} left`;
      } else {
        badgeText.textContent = "Work Mode · Video Paused";
      }

      const allowUnlock = pageState.evalResult?.allowVideoUnlock !== false;
      const delaySec = Number.isFinite(pageState.evalResult?.delaySec)
        ? pageState.evalResult.delaySec
        : 15;
      const cooldownSec = Number.isFinite(pageState.evalResult?.cooldownSec)
        ? pageState.evalResult.cooldownSec
        : 300;

      actionArea.textContent = "";

      if (!allowUnlock) {
        subText.textContent = "Video unlocking is disabled while Work Mode is active.";
        return;
      }

      const cooldownLeftSec = Math.ceil((pageState.cooldownUntil - now) / 1000);
      if (cooldownLeftSec > 0) {
        waitingUnlock = false;
        subText.textContent = "Cooldown active between consecutive videos.";
        const box = document.createElement("div");
        box.className = "cooldown-box";
        box.textContent = `Next video available in ${fgFormatClock(cooldownLeftSec)}`;
        actionArea.appendChild(box);
        startTickIfNeeded();
        return;
      }

      if (waitingUnlock) {
        const box = document.createElement("div");
        box.className = "wait-box";

        const countEl = document.createElement("div");
        countEl.className = "wait-count";
        countEl.textContent = `${remainingDelay}s`;

        const hintEl = document.createElement("div");
        hintEl.className = "wait-hint";
        hintEl.textContent = document.hidden
          ? "Paused — stay on this tab to continue countdown"
          : "Stay on this tab while your video unlocks…";

        const row = document.createElement("div");
        row.className = "btn-row";
        const cancelBtn = document.createElement("button");
        cancelBtn.className = "btn-cancel";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          waitingUnlock = false;
          render();
        });
        row.appendChild(cancelBtn);

        box.appendChild(countEl);
        box.appendChild(hintEl);
        box.appendChild(row);
        actionArea.appendChild(box);
        return;
      }

      const cdNote =
        cooldownSec > 0 ? ` (${Math.round(cooldownSec / 60) || 1}m cooldown after)` : "";
      subText.textContent = `Need this specific video for work? Unlock single playback${cdNote}.`;

      const unlockBtn = document.createElement("button");
      unlockBtn.className = "btn-unlock";
      unlockBtn.textContent =
        delaySec > 0 ? `Unlock 1 Video (${delaySec}s wait)` : "Unlock 1 Video";
      unlockBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (delaySec <= 0) {
          finalizeVideoUnlock();
        } else {
          waitingUnlock = true;
          remainingDelay = delaySec;
          render();
          startTickIfNeeded();
        }
      });
      actionArea.appendChild(unlockBtn);

      if (pageState.workMode?.timerEnd) {
        startTickIfNeeded();
      }
    }

    function syncPosition() {
      if (destroyed) return;
      if (!targetEl.isConnected) {
        host.style.display = "none";
        return;
      }
      const anchor = getAnchorContainer(targetEl);
      const rect = anchor.getBoundingClientRect();
      if (rect.width < 130 || rect.height < 85) {
        host.style.display = "none";
        return;
      }
      const docTop = rect.top + window.scrollY;
      const docLeft = rect.left + window.scrollX;
      host.style.display = "block";
      host.style.top = `${Math.round(docTop)}px`;
      host.style.left = `${Math.round(docLeft)}px`;
      host.style.width = `${Math.round(rect.width)}px`;
      host.style.height = `${Math.round(rect.height)}px`;
    }

    const resizeObs = new ResizeObserver(() => schedulePositionSync());
    resizeObs.observe(getAnchorContainer(targetEl));

    render();
    syncPosition();

    return {
      syncPosition,
      refreshState() {
        render();
        syncPosition();
      },
      destroy() {
        destroyed = true;
        stopTick();
        resizeObs.disconnect();
        host.remove();
      }
    };
  }

  function schedulePositionSync() {
    if (rafSyncPending) return;
    rafSyncPending = true;
    requestAnimationFrame(() => {
      rafSyncPending = false;
      for (const ctrl of overlayMap.values()) {
        ctrl.syncPosition();
      }
    });
  }

  // =========================================================================
  // Doomscroll Top-Corner Timer Pill & Reality-Check Modal (Closed Shadow DOM)
  // =========================================================================

  function ensureDoomHud() {
    if (doomHud && doomHud.host.isConnected) return doomHud;
    if (!document.body) return null;

    const host = document.createElement("div");
    host.className = "focusgate-doom-hud";
    host.style.cssText = [
      "position: fixed",
      "top: 14px",
      "right: 14px",
      "z-index: 2147483645",
      "pointer-events: auto"
    ].join(";");

    const shadow = host.attachShadow({ mode: "closed" });
    mountStaticShadow(shadow, `
      <style>
        :host {
          all: initial;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .pill {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          background: rgba(11, 17, 25, 0.86);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          border: 1px solid rgba(148, 163, 184, 0.26);
          border-radius: 999px;
          padding: 6px 12px;
          color: #f1f5f9;
          font-size: 12px;
          font-weight: 600;
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
          user-select: none;
          transition: border-color 0.25s ease, background 0.25s ease;
        }
        .pill.warn {
          border-color: rgba(245, 158, 11, 0.6);
          background: rgba(28, 20, 10, 0.9);
        }
        .pill.over {
          border-color: rgba(244, 63, 94, 0.75);
          background: rgba(36, 11, 19, 0.92);
        }
        .dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: #10b981;
          flex-shrink: 0;
        }
        .pill.warn .dot {
          background: #f59e0b;
        }
        .pill.over .dot {
          background: #f43f5e;
          box-shadow: 0 0 8px #f43f5e;
        }
        .session {
          font-variant-numeric: tabular-nums;
          font-weight: 700;
          color: #f8fafc;
        }
        .pill.warn .session { color: #fde68a; }
        .pill.over .session { color: #fda4af; }
        .sep {
          color: #64748b;
          font-weight: 400;
        }
        .today {
          color: #94a3b8;
          font-size: 11px;
          font-weight: 500;
          font-variant-numeric: tabular-nums;
        }
        .flip-btn {
          appearance: none;
          background: none;
          border: none;
          color: #64748b;
          font-size: 11px;
          padding: 0 2px;
          cursor: pointer;
          line-height: 1;
        }
        .flip-btn:hover {
          color: #e2e8f0;
        }
      </style>
      <div class="pill" id="pill" title="FocusGate Doomscroll Timer (Session · Today)">
        <span class="dot"></span>
        <span class="session" id="sessionEl">00:00</span>
        <span class="sep">·</span>
        <span class="today" id="todayEl">Today 0m</span>
        <button class="flip-btn" id="flipBtn" title="Move timer to opposite corner" type="button">⇄</button>
      </div>
    `);

    document.body.appendChild(host);
    const pill = shadow.getElementById("pill");
    const sessionEl = shadow.getElementById("sessionEl");
    const todayEl = shadow.getElementById("todayEl");
    const flipBtn = shadow.getElementById("flipBtn");

    flipBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const cur = localCornerOverride || pageState.doomscrollInfo?.cornerPosition || "top-right";
      localCornerOverride = cur === "top-right" ? "top-left" : "top-right";
      renderDoomHud();
    });

    doomHud = { host, pill, sessionEl, todayEl };
    return doomHud;
  }

  function removeDoomHud() {
    if (doomHud) {
      doomHud.host.remove();
      doomHud = null;
    }
  }

  function renderDoomHud() {
    const info = pageState.doomscrollInfo;
    if (!info || !info.tracked || !info.enabled || !info.showCornerBadge) {
      removeDoomHud();
      return;
    }
    // Hide corner pill while fullscreen video is playing so it doesn't cover movies
    if (document.fullscreenElement) {
      if (doomHud) doomHud.host.style.display = "none";
      return;
    }

    const hud = ensureDoomHud();
    if (!hud) return;
    hud.host.style.display = "block";

    const pos = localCornerOverride || info.cornerPosition || "top-right";
    if (pos === "top-left") {
      hud.host.style.left = "14px";
      hud.host.style.right = "auto";
    } else {
      hud.host.style.right = "14px";
      hud.host.style.left = "auto";
    }

    const sSec = info.sessionSec || 0;
    const dSec = info.dailySec || 0;
    const limitSec = info.limitSec || 1800;
    const ratio = limitSec > 0 ? sSec / limitSec : 0;

    hud.pill.classList.remove("warn", "over");
    if (ratio >= 1) {
      hud.pill.classList.add("over");
    } else if (ratio >= 0.75) {
      hud.pill.classList.add("warn");
    }

    hud.sessionEl.textContent = fgFormatClock(sSec);
    hud.todayEl.textContent = `Today ${fgFormatHumanDuration(dSec)}`;
  }

  function showDoomWakeupModal(payload) {
    if (!document.body) return;
    if (doomModal) {
      doomModal.remove();
      doomModal = null;
    }

    // Pause any playing videos on the page so the alert gets real attention
    for (const v of document.querySelectorAll("video")) {
      try {
        v.pause();
      } catch (_) {}
    }

    const host = document.createElement("div");
    host.className = "focusgate-doom-modal";
    host.style.cssText = [
      "position: fixed",
      "inset: 0",
      "z-index: 2147483647",
      "pointer-events: auto"
    ].join(";");

    const shadow = host.attachShadow({ mode: "closed" });
    const renagMins = Math.max(1, Math.round((payload.renagSec || 300) / 60));
    const maxNags = payload.maxNagsBeforeLockout || 0;
    const lockMins = payload.lockoutDurationMinutes || 30;
    const curNag = payload.nagCount || 1;
    const nagsRemaining = maxNags > 0 ? Math.max(0, maxNags - curNag) : null;

    let badgeLabel = "DOOMSCROLL WAKE-UP CALL";
    if (maxNags > 1) {
      badgeLabel = `WARNING ${curNag} OF ${maxNags - 1} BEFORE ${lockMins}m LOCKOUT`;
    } else if (curNag > 1) {
      badgeLabel = `STILL SCROLLING · REMINDER #${curNag}`;
    }

    mountStaticShadow(shadow, `
      <style>
        :host {
          all: initial;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .backdrop {
          position: fixed;
          inset: 0;
          background: rgba(6, 10, 16, 0.84);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 24px;
        }
        .modal {
          width: 100%;
          max-width: 470px;
          background: radial-gradient(circle at top, #281119 0%, #101722 72%);
          border: 1px solid rgba(244, 63, 94, 0.45);
          border-radius: 20px;
          padding: 30px 28px 26px;
          box-shadow: 0 28px 70px rgba(0, 0, 0, 0.65);
          color: #f8fafc;
          text-align: center;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 16px;
        }
        .alert-pill {
          font-size: 11px;
          font-weight: 750;
          letter-spacing: 0.07em;
          text-transform: uppercase;
          color: #fda4af;
          background: rgba(244, 63, 94, 0.16);
          border: 1px solid rgba(244, 63, 94, 0.4);
          padding: 5px 12px;
          border-radius: 999px;
        }
        .roast {
          margin: 0;
          font-size: 22px;
          font-weight: 750;
          line-height: 1.32;
          letter-spacing: -0.02em;
          color: #ffffff;
        }
        .stats {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 10px;
          width: 100%;
          margin: 2px 0;
        }
        .stat-box {
          background: rgba(15, 23, 42, 0.7);
          border: 1px solid rgba(148, 163, 184, 0.18);
          border-radius: 12px;
          padding: 11px 10px;
        }
        .stat-val {
          font-size: 20px;
          font-weight: 750;
          color: #fda4af;
          font-variant-numeric: tabular-nums;
        }
        .stat-box:last-child .stat-val {
          color: #fcd34d;
        }
        .stat-lbl {
          font-size: 11px;
          color: #94a3b8;
          margin-top: 3px;
          text-transform: uppercase;
          letter-spacing: 0.04em;
        }
        .actions {
          display: flex;
          flex-direction: column;
          gap: 9px;
          width: 100%;
          margin-top: 4px;
        }
        button {
          appearance: none;
          border: none;
          border-radius: 11px;
          padding: 12px 16px;
          font-size: 14px;
          font-weight: 700;
          cursor: pointer;
          font-family: inherit;
          transition: transform 0.08s ease, background 0.15s ease;
        }
        button:active {
          transform: scale(0.99);
        }
        .btn-close-tab {
          background: #10b981;
          color: #042f2e;
        }
        .btn-close-tab:hover {
          background: #34d399;
        }
        .btn-work {
          background: rgba(16, 185, 129, 0.14);
          color: #6ee7b7;
          border: 1px solid rgba(16, 185, 129, 0.35);
        }
        .btn-work:hover {
          background: rgba(16, 185, 129, 0.24);
        }
        .btn-snooze {
          background: transparent;
          color: #94a3b8;
          font-size: 12.5px;
          font-weight: 600;
          padding: 8px 12px;
        }
        .btn-snooze:hover {
          color: #e2e8f0;
        }
      </style>
      <div class="backdrop">
        <div class="modal" role="dialog" aria-modal="true">
          <div class="alert-pill" id="alertPill"></div>
          <h2 class="roast" id="roastText"></h2>
          <div class="stats">
            <div class="stat-box">
              <div class="stat-val" id="modalSessionVal"></div>
              <div class="stat-lbl">Current Session</div>
            </div>
            <div class="stat-box">
              <div class="stat-val" id="modalTodayVal"></div>
              <div class="stat-lbl" id="modalTodayLbl"></div>
            </div>
          </div>
          <div class="actions">
            <button type="button" class="btn-close-tab" id="closeTabBtn">Close Tab &amp; Get Back to Life</button>
            <button type="button" class="btn-work" id="startWorkBtn">Start 25m Work Mode Now</button>
            <button type="button" class="btn-snooze" id="snoozeBtn"></button>
          </div>
        </div>
      </div>
    `);

    shadow.getElementById("alertPill").textContent = badgeLabel;
    shadow.getElementById("roastText").textContent =
      payload.nagMessage ||
      `Get your life together. You've been scrolling ${payload.domain} for ${fgFormatHumanDuration(payload.sessionSec)}.`;
    shadow.getElementById("modalSessionVal").textContent = fgFormatClock(payload.sessionSec || 0);
    shadow.getElementById("modalTodayVal").textContent = fgFormatHumanDuration(payload.dailySec || 0);
    shadow.getElementById("modalTodayLbl").textContent = `Today on ${payload.domain || "this site"}`;
    let snoozeLabel = `Keep scrolling (remind me again in ${renagMins}m)`;
    if (nagsRemaining === 1) {
      snoozeLabel = `Keep scrolling (FINAL WARNING — locks for ${lockMins}m in ${renagMins}m!)`;
    } else if (nagsRemaining && nagsRemaining > 1) {
      snoozeLabel = `Keep scrolling (${nagsRemaining} warnings left before ${lockMins}m lockout)`;
    }
    shadow.getElementById("snoozeBtn").textContent = snoozeLabel;

    shadow.getElementById("closeTabBtn").addEventListener("click", () => {
      browser.runtime.sendMessage({ type: "CLOSE_SENDER_TAB" }).catch(() => {});
    });

    shadow.getElementById("startWorkBtn").addEventListener("click", async () => {
      host.remove();
      doomModal = null;
      await browser.runtime.sendMessage({ type: "START_WORK_MODE", durationMinutes: 25 }).catch(() => {});
    });

    shadow.getElementById("snoozeBtn").addEventListener("click", () => {
      host.remove();
      doomModal = null;
    });

    document.body.appendChild(host);
    doomModal = host;
  }

  function isUserActiveOrMediaPlaying() {
    if (Date.now() - lastActivityAt < IDLE_PAUSE_MS) return true;
    for (const v of document.querySelectorAll("video")) {
      if (!v.paused && !v.ended && v.readyState > 2) return true;
    }
    return false;
  }

  async function flushDoomscrollHeartbeat() {
    if (flushInFlight || unflushedSec <= 0) return;
    const info = pageState.doomscrollInfo;
    if (!info || !info.tracked || !info.enabled) {
      unflushedSec = 0;
      return;
    }
    const delta = unflushedSec;
    unflushedSec = 0;
    flushInFlight = true;
    try {
      const res = await browser.runtime.sendMessage({
        type: "DOOMSCROLL_HEARTBEAT",
        url: location.href,
        elapsedSec: delta
      });
      if (res && res.ok) {
        if (res.lockedOut && res.gateUrl) {
          location.replace(res.gateUrl);
          return;
        }
        if (res.doomscrollInfo) {
          pageState.doomscrollInfo = {
            ...res.doomscrollInfo,
            sessionSec: res.doomscrollInfo.sessionSec + unflushedSec,
            dailySec: res.doomscrollInfo.dailySec + unflushedSec
          };
          renderDoomHud();
          if (res.triggerNag) {
            showDoomWakeupModal({
              domain: res.doomscrollInfo.domain,
              sessionSec: res.doomscrollInfo.sessionSec,
              dailySec: res.doomscrollInfo.dailySec,
              limitSec: res.doomscrollInfo.limitSec,
              renagSec: res.doomscrollInfo.renagSec,
              nagCount: res.nagCount,
              maxNagsBeforeLockout: res.maxNagsBeforeLockout,
              lockoutDurationMinutes: res.lockoutDurationMinutes,
              nagMessage: res.nagMessage
            });
          }
        }
      }
    } catch (_) {
    } finally {
      flushInFlight = false;
    }
  }

  // 1-second smooth local Doomscroll tick + threshold-exact heartbeat flush
  setInterval(() => {
    const info = pageState.doomscrollInfo;
    if (!info || !info.tracked || !info.enabled) return;
    if (document.hidden || !isUserActiveOrMediaPlaying()) return;

    info.sessionSec = (info.sessionSec || 0) + 1;
    info.dailySec = (info.dailySec || 0) + 1;
    unflushedSec += 1;
    renderDoomHud();

    const limitSec = info.limitSec || 1800;
    const renagSec = info.renagSec || 300;
    const hitExactThreshold =
      info.sessionSec === limitSec ||
      (info.sessionSec > limitSec && (info.sessionSec - limitSec) % renagSec === 0);

    if (unflushedSec >= 5 || hitExactThreshold) {
      flushDoomscrollHeartbeat();
    }
  }, 1000);

  for (const evt of ["scroll", "keydown", "pointerdown", "mousemove", "wheel", "touchstart"]) {
    window.addEventListener(
      evt,
      () => {
        lastActivityAt = Date.now();
      },
      { passive: true, capture: true }
    );
  }

  // Capture-phase playback blocker so <video> cannot play audio or buffer frames while locked
  function handleMediaCaptureEvent(e) {
    if (!isVideoModeActive()) return;
    const target = e.target;
    if (!target || target.tagName !== "VIDEO") return;
    if (isElementUnlocked(target)) return;

    try {
      target.pause();
      target.muted = true;
    } catch (_) {}
    lockMediaElement(target);
  }

  document.addEventListener("play", handleMediaCaptureEvent, true);
  document.addEventListener("playing", handleMediaCaptureEvent, true);
  document.addEventListener("loadedmetadata", handleMediaCaptureEvent, true);
  document.addEventListener("fullscreenchange", () => {
    renderDoomHud();
    schedulePositionSync();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      flushDoomscrollHeartbeat();
    } else {
      lastActivityAt = Date.now();
      verifyCurrentPage();
    }
    for (const ctrl of overlayMap.values()) {
      ctrl.refreshState();
    }
  });
  window.addEventListener("pagehide", () => {
    flushDoomscrollHeartbeat();
  });
  window.addEventListener("resize", schedulePositionSync, { passive: true });
  window.addEventListener("scroll", schedulePositionSync, { capture: true, passive: true });

  // SPA Navigation & DOM Mutation handling
  async function verifyCurrentPage() {
    try {
      const res = await browser.runtime.sendMessage({
        type: "CHECK_PAGE",
        url: location.href
      });
      if (!res || !res.ok) return;
      if (res.action === "redirect" && res.gateUrl) {
        if (document.documentElement) {
          document.documentElement.style.visibility = "hidden";
        }
        try {
          window.stop();
        } catch (_) {}
        location.replace(res.gateUrl);
        return;
      }

      pageState = {
        evalResult: res.evalResult || pageState.evalResult,
        workMode: res.workMode || pageState.workMode,
        timing: res.timing || pageState.timing,
        cooldownUntil: res.cooldownUntil || 0,
        unlockedVideos: res.unlockedVideos || {},
        doomscrollInfo: res.doomscrollInfo || pageState.doomscrollInfo
      };
      scanAndEnforceVideos();
      renderDoomHud();
    } catch (_) {}
  }

  function checkUrlChanged() {
    const currentNorm = fgNormalizePageUrl(location.href);
    if (currentNorm !== lastNormalizedUrl) {
      lastNormalizedUrl = currentNorm;
      verifyCurrentPage();
    }
  }

  window.addEventListener("popstate", checkUrlChanged);
  window.addEventListener("yt-navigate-start", checkUrlChanged);
  window.addEventListener("yt-navigate-finish", () => {
    lastNormalizedUrl = fgNormalizePageUrl(location.href);
    verifyCurrentPage();
  });

  const domObserver = new MutationObserver(() => {
    checkUrlChanged();
    if (isVideoModeActive()) {
      scanAndEnforceVideos();
    }
  });

  function startObserver() {
    if (document.documentElement) {
      domObserver.observe(document.documentElement, {
        childList: true,
        subtree: true
      });
    }
  }

  if (document.documentElement) {
    startObserver();
  } else {
    document.addEventListener("DOMContentLoaded", startObserver, { once: true });
  }

  document.addEventListener("DOMContentLoaded", () => {
    scanAndEnforceVideos();
    renderDoomHud();
  });

  browser.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === "TRIGGER_DOOM_MODAL") {
      showDoomWakeupModal(msg);
      return;
    }
    if (msg.type !== "STATE_UPDATED") return;
    if (msg.evalResult) pageState.evalResult = msg.evalResult;
    if (msg.workMode) pageState.workMode = msg.workMode;
    if (msg.timing) pageState.timing = msg.timing;
    if (typeof msg.cooldownUntil === "number") pageState.cooldownUntil = msg.cooldownUntil;
    if (msg.unlockedVideos) pageState.unlockedVideos = msg.unlockedVideos;
    if (msg.doomscrollInfo) pageState.doomscrollInfo = msg.doomscrollInfo;
    scanAndEnforceVideos();
    renderDoomHud();
  });

  verifyCurrentPage();
})();
