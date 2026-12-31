// FocusGate Gate Page Controller (Full Block & Mindful Delay + Cooldown)

const CIRCUMFERENCE = 2 * Math.PI * 58;

const params = new URLSearchParams(location.search);
const targetUrl = params.get("target") || "";
const initialMode = params.get("mode") || "delay";

const workPill = document.getElementById("workPill");
const domainChip = document.getElementById("domainChip");
const headline = document.getElementById("headline");
const subtitle = document.getElementById("subtitle");
const ringWrap = document.getElementById("ringWrap");
const ringProgress = document.getElementById("ringProgress");
const ringTime = document.getElementById("ringTime");
const ringLabel = document.getElementById("ringLabel");
const statusNote = document.getElementById("statusNote");
const closeTabBtn = document.getElementById("closeTabBtn");
const proceedBtn = document.getElementById("proceedBtn");
const targetUrlText = document.getElementById("targetUrlText");

let currentTabId = null;
let gateInfo = null;
let initialDelayTotal = 15;
let initialDelayRemaining = 15;
let delayInitialized = false;
let cooldownTotal = 300;
let tickInterval = null;

function setRingFraction(fraction, variant = "default") {
  const clamped = Math.max(0, Math.min(1, fraction));
  const offset = CIRCUMFERENCE * (1 - clamped);
  ringProgress.style.strokeDashoffset = String(offset);
  ringProgress.classList.remove("cooldown", "blocked");
  if (variant === "cooldown") ringProgress.classList.add("cooldown");
  if (variant === "blocked") ringProgress.classList.add("blocked");
}

async function init() {
  if (!targetUrl) {
    headline.textContent = "No Target URL";
    subtitle.textContent = "This FocusGate tab has no destination URL.";
    ringWrap.hidden = true;
    return;
  }

  const domain = fgGetRootDomainKey(targetUrl) || targetUrl;
  domainChip.textContent = domain;
  targetUrlText.textContent = targetUrl;
  document.title = `FocusGate · ${domain}`;

  try {
    const tab = await browser.tabs.getCurrent();
    currentTabId = tab?.id ?? null;
  } catch (_) {}

  await refreshGateInfo();
  renderTick(false);

  tickInterval = setInterval(() => {
    renderTick(true);
  }, 1000);
}

async function refreshGateInfo() {
  try {
    const res = await browser.runtime.sendMessage({
      type: "GET_GATE_INFO",
      targetUrl
    });
    if (res && res.ok) {
      gateInfo = res;
      const dSec = Number.isFinite(res.evalResult?.delaySec) ? res.evalResult.delaySec : 15;
      const cSec = Number.isFinite(res.evalResult?.cooldownSec) ? res.evalResult.cooldownSec : 300;
      cooldownTotal = Math.max(1, cSec);
      if (!delayInitialized) {
        initialDelayTotal = Math.max(0, dSec);
        initialDelayRemaining = initialDelayTotal;
        delayInitialized = true;
      }
    }
  } catch (_) {}
}

function updateWorkPill(now) {
  const wm = gateInfo?.workMode;
  if (!wm || !fgIsWorkModeActive(wm, now)) {
    workPill.textContent = "Work Mode Off";
    workPill.style.opacity = "0.75";
    return;
  }
  workPill.style.opacity = "1";
  if (wm.timerEnd && wm.timerEnd > now) {
    const secLeft = Math.ceil((wm.timerEnd - now) / 1000);
    workPill.textContent = `Work Mode · ${fgFormatClock(secLeft)}`;
  } else {
    workPill.textContent = "Work Mode · Active";
  }
}

function renderTick(advanceCountdown) {
  if (!gateInfo) return;
  const now = Date.now();
  updateWorkPill(now);

  // Mode 0: Doomscroll Hard Lockout (active even when Work Mode is off!)
  const dLock = gateInfo.doomLock;
  if (dLock && dLock.locked && dLock.lockoutUntil > now) {
    const remSec = Math.ceil((dLock.lockoutUntil - now) / 1000);
    const totalSec = Math.max(remSec, dLock.totalLockoutSec || 1800);
    workPill.textContent = "Doomscroll Lockout";
    workPill.style.opacity = "1";
    headline.textContent = "Doomscroll Lockout Active";
    subtitle.textContent = `You blew past your wake-up alerts on ${domainChip.textContent}. Step away—this site unlocks when the lockout ends.`;
    ringTime.textContent = fgFormatClock(remSec);
    ringLabel.textContent = "locked out";
    setRingFraction(remSec / totalSec, "blocked");
    statusNote.hidden = true;
    proceedBtn.hidden = true;
    return;
  } else if (dLock && dLock.locked && dLock.lockoutUntil <= now) {
    // Lockout just expired—refresh gateInfo to see if site is now clear
    gateInfo.doomLock = { locked: false };
    refreshGateInfo().then(() => renderTick(false));
    return;
  }

  const evalRes = gateInfo.evalResult;
  const workStillActive = fgIsWorkModeActive(gateInfo.workMode, now);

  // Check if restriction is no longer active (e.g., Work Mode timer finished!)
  const stillRestricted =
    evalRes?.active && (workStillActive || gateInfo.timing?.alwaysEnforceDelays);

  if (!stillRestricted || (evalRes.mode !== "block" && evalRes.mode !== "delay")) {
    headline.textContent = "Restriction Lifted";
    subtitle.textContent = "Your focus session has ended. You can continue to this page anytime.";
    ringTime.textContent = "00:00";
    ringLabel.textContent = "unlocked";
    setRingFraction(1, "default");
    statusNote.hidden = true;
    proceedBtn.hidden = false;
    proceedBtn.disabled = false;
    proceedBtn.textContent = `Continue to ${domainChip.textContent}`;
    return;
  }

  // Mode 1: Full Site Block
  if (evalRes.mode === "block") {
    headline.textContent = "Blocked During Work Mode";
    subtitle.textContent = `${domainChip.textContent} is completely prevented from loading while Work Mode is active.`;
    proceedBtn.hidden = true;
    statusNote.hidden = true;

    const wm = gateInfo.workMode;
    if (wm?.timerEnd && wm.timerEnd > now) {
      const remSec = Math.ceil((wm.timerEnd - now) / 1000);
      const totalSec = Math.max(remSec, (wm.lastDurationMinutes || 25) * 60);
      ringTime.textContent = fgFormatClock(remSec);
      ringLabel.textContent = "focus left";
      setRingFraction(remSec / totalSec, "blocked");
    } else {
      ringTime.textContent = "LOCKED";
      ringLabel.textContent = "work mode";
      setRingFraction(1, "blocked");
    }
    return;
  }

  // Mode 2: Delayed Load + Cooldown Between Loads
  const cooldownLeftSec = Math.ceil(((gateInfo.cooldownUntil || 0) - now) / 1000);

  if (cooldownLeftSec > 0) {
    // Stage 1: Cooldown between consecutive page loads
    headline.textContent = "Cooldown Between Loads";
    subtitle.textContent = `You recently loaded a page on ${domainChip.textContent}. Give yourself space before loading the next one.`;
    ringTime.textContent = fgFormatClock(cooldownLeftSec);
    ringLabel.textContent = "cooldown";
    setRingFraction(cooldownLeftSec / cooldownTotal, "cooldown");
    statusNote.hidden = true;
    proceedBtn.hidden = false;
    proceedBtn.disabled = true;
    proceedBtn.textContent = `Cooldown (${fgFormatClock(cooldownLeftSec)})`;
    // Keep initial delay fresh for once cooldown finishes
    initialDelayRemaining = initialDelayTotal;
    return;
  }

  // Stage 2: Active-Tab Initial Delay
  if (advanceCountdown && initialDelayRemaining > 0 && !document.hidden) {
    initialDelayRemaining = Math.max(0, initialDelayRemaining - 1);
  }

  if (initialDelayRemaining > 0) {
    headline.textContent = "Pause Before Loading";
    subtitle.textContent = `Wait ${initialDelayTotal}s on this tab if you intentionally want to load ${domainChip.textContent}.`;
    ringTime.textContent = `${initialDelayRemaining}s`;
    ringLabel.textContent = document.hidden ? "paused" : "hold";
    setRingFraction(
      initialDelayTotal > 0 ? initialDelayRemaining / initialDelayTotal : 0,
      "default"
    );

    if (document.hidden) {
      statusNote.hidden = false;
      statusNote.textContent = "Countdown paused — keep this tab active to continue waiting.";
    } else {
      statusNote.hidden = true;
    }

    proceedBtn.hidden = false;
    proceedBtn.disabled = true;
    proceedBtn.textContent = `Wait ${initialDelayRemaining}s to Load…`;
    return;
  }

  // Stage 3: Ready to grant single-page pass
  headline.textContent = "Ready to Load Page";
  const cdSec = evalRes.cooldownSec ?? 300;
  const cdText =
    cdSec > 0
      ? `Loading this page will start a ${fgFormatClock(cdSec)} cooldown before the next page load on ${domainChip.textContent}.`
      : `You can now proceed to ${domainChip.textContent}.`;
  subtitle.textContent = cdText;
  ringTime.textContent = "GO";
  ringLabel.textContent = "ready";
  setRingFraction(0, "default");
  statusNote.hidden = true;
  proceedBtn.hidden = false;
  proceedBtn.disabled = false;
  proceedBtn.textContent = "Load This Page Once";
}

closeTabBtn.addEventListener("click", async () => {
  if (history.length > 1) {
    history.back();
    return;
  }
  try {
    if (currentTabId != null) {
      await browser.tabs.remove(currentTabId);
      return;
    }
  } catch (_) {}
  window.close();
});

proceedBtn.addEventListener("click", async () => {
  if (!targetUrl) return;
  proceedBtn.disabled = true;
  proceedBtn.textContent = "Opening…";

  const now = Date.now();
  const evalRes = gateInfo?.evalResult;
  const stillDelayed =
    evalRes?.active &&
    evalRes?.mode === "delay" &&
    (fgIsWorkModeActive(gateInfo?.workMode, now) || gateInfo?.timing?.alwaysEnforceDelays);

  if (stillDelayed) {
    const res = await browser.runtime.sendMessage({
      type: "GRANT_SITE_PASS",
      tabId: currentTabId,
      targetUrl
    });
    if (!res || !res.ok) {
      await refreshGateInfo();
      renderTick(false);
      return;
    }
  }

  location.replace(targetUrl);
});

document.addEventListener("visibilitychange", () => {
  renderTick(false);
});

browser.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "STATE_UPDATED") {
    refreshGateInfo().then(() => renderTick(false));
  }
});

init();
