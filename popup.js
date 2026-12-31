// FocusGate Toolbar Popup Controller

const statusBadge = document.getElementById("statusBadge");
const openOptionsBtn = document.getElementById("openOptionsBtn");
const footerSettingsBtn = document.getElementById("footerSettingsBtn");

const startPanel = document.getElementById("startPanel");
const presetGrid = document.getElementById("presetGrid");
const customMinsInput = document.getElementById("customMinsInput");
const startWorkBtn = document.getElementById("startWorkBtn");

const activePanel = document.getElementById("activePanel");
const activeClock = document.getElementById("activeClock");
const activeSub = document.getElementById("activeSub");
const extend10Btn = document.getElementById("extend10Btn");
const requestStopBtn = document.getElementById("requestStopBtn");

const frictionPanel = document.getElementById("frictionPanel");
const frictionTitle = document.getElementById("frictionTitle");
const frictionSecsLeft = document.getElementById("frictionSecsLeft");
const phraseTarget = document.getElementById("phraseTarget");
const phraseInput = document.getElementById("phraseInput");
const cancelFrictionBtn = document.getElementById("cancelFrictionBtn");
const confirmFrictionBtn = document.getElementById("confirmFrictionBtn");

const currentDomainLabel = document.getElementById("currentDomainLabel");
const siteModeTabs = document.getElementById("siteModeTabs");

const toggleDoomTrackBtn = document.getElementById("toggleDoomTrackBtn");
const doomSessionText = document.getElementById("doomSessionText");
const doomTodayText = document.getElementById("doomTodayText");
const doomLimitText = document.getElementById("doomLimitText");

const summaryDelay = document.getElementById("summaryDelay");
const summaryCooldown = document.getElementById("summaryCooldown");

let currentSettings = fgMergeSettings(null);
let currentRuntime = { ...FG_DEFAULT_RUNTIME };
let selectedUntimed = false;
let currentTabUrl = "";
let currentTabDomain = "";
let uiClockInterval = null;

// Friction unlock state
let frictionActive = false;
let frictionRemainingSec = 15;
let frictionPhrase = "";
let frictionPendingAction = null;
let frictionInterval = null;

async function refreshBackendState() {
  const res = await browser.runtime.sendMessage({ type: "GET_STATE" });
  if (res && res.ok) {
    currentSettings = fgMergeSettings(res.settings);
    currentRuntime = res.runtime || currentRuntime;
  }
}

async function initPopup() {
  await refreshBackendState();

  const lastMins = currentSettings.workMode.lastDurationMinutes || 25;
  customMinsInput.value = String(lastMins);
  highlightMatchingPreset(lastMins);

  await detectActiveTabDomain();
  renderAll();

  uiClockInterval = setInterval(async () => {
    await refreshBackendState();
    renderWorkStatus();
    renderDoomscrollCard();
  }, 1000);
}

async function detectActiveTabDomain() {
  try {
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab || !tab.url) {
      currentTabUrl = "";
      currentTabDomain = "";
      return;
    }
    let inspectUrl = tab.url;
    const gatePrefix = browser.runtime.getURL("gate.html");
    if (inspectUrl.startsWith(gatePrefix)) {
      const p = new URLSearchParams(new URL(inspectUrl).search);
      inspectUrl = p.get("target") || "";
    }
    currentTabUrl = inspectUrl;
    currentTabDomain = fgGetRootDomainKey(inspectUrl);
  } catch (_) {
    currentTabUrl = "";
    currentTabDomain = "";
  }
}

function highlightMatchingPreset(mins) {
  const btns = presetGrid.querySelectorAll(".preset-btn");
  btns.forEach((btn) => {
    const bMins = Number(btn.dataset.mins);
    const active = selectedUntimed ? bMins === 0 : bMins === mins;
    btn.classList.toggle("active", active);
  });
}

function renderAll() {
  renderWorkStatus();
  renderSiteRuleSection();
  renderDoomscrollCard();
  renderTimingFooter();
}

function renderWorkStatus() {
  if (frictionActive) {
    startPanel.hidden = true;
    activePanel.hidden = true;
    frictionPanel.hidden = false;
    return;
  }

  frictionPanel.hidden = true;
  const now = Date.now();
  const active = fgIsWorkModeActive(currentSettings.workMode, now);

  if (active) {
    statusBadge.textContent = "ACTIVE";
    statusBadge.classList.add("active");
    startPanel.hidden = true;
    activePanel.hidden = false;

    const end = currentSettings.workMode.timerEnd;
    if (end && end > now) {
      const remSec = Math.ceil((end - now) / 1000);
      activeClock.textContent = fgFormatClock(remSec);
      activeSub.textContent = "Focus countdown remaining";
      extend10Btn.hidden = false;
    } else {
      activeClock.textContent = "ON";
      activeSub.textContent = "Manual Work Mode (untimed)";
      extend10Btn.hidden = true;
    }
  } else {
    statusBadge.textContent = "OFF";
    statusBadge.classList.remove("active");
    startPanel.hidden = false;
    activePanel.hidden = true;
  }
}

function getCurrentSiteEffectiveMode() {
  if (!currentTabDomain) return "allow";
  const matched = fgFindMatchingRule(currentTabDomain, currentSettings.siteRules);
  if (matched) return matched.mode;
  if (currentSettings.timing.blockVideosEverywhere) return "videos";
  return "allow";
}

function renderSiteRuleSection() {
  const buttons = siteModeTabs.querySelectorAll(".mode-tab");
  if (!currentTabDomain) {
    currentDomainLabel.textContent = "Browser page";
    buttons.forEach((b) => {
      b.disabled = true;
      b.classList.remove("active");
    });
    return;
  }

  currentDomainLabel.textContent = currentTabDomain;
  const effectiveMode = getCurrentSiteEffectiveMode();
  buttons.forEach((b) => {
    b.disabled = false;
    b.classList.toggle("active", b.dataset.mode === effectiveMode);
  });
}

function renderDoomscrollCard() {
  const ds = currentSettings.doomscroll || FG_DEFAULTS.doomscroll;
  const limitMins = ds.sessionLimitMinutes ?? 30;
  doomLimitText.textContent = `${limitMins}m`;

  if (!currentTabDomain || !currentTabUrl) {
    toggleDoomTrackBtn.disabled = true;
    toggleDoomTrackBtn.classList.remove("tracked");
    toggleDoomTrackBtn.textContent = "N/A";
    doomSessionText.textContent = "—";
    doomTodayText.textContent = "—";
    return;
  }

  toggleDoomTrackBtn.disabled = false;
  const matchedKey = fgMatchDoomscrollDomain(currentTabUrl, { ...ds, enabled: true });
  const isTracked = Boolean(matchedKey);

  toggleDoomTrackBtn.classList.toggle("tracked", isTracked);
  toggleDoomTrackBtn.textContent = isTracked ? "Tracking ON" : "+ Track Site";

  if (!isTracked) {
    doomSessionText.textContent = "Off";
    doomTodayText.textContent = "Off";
    return;
  }

  const stat = currentRuntime.doomscrollStats?.domains?.[matchedKey];
  const now = Date.now();
  if (stat?.lockoutUntil && stat.lockoutUntil > now && ds.lockoutEnabled !== false) {
    const leftSec = Math.ceil((stat.lockoutUntil - now) / 1000);
    doomSessionText.textContent = "LOCKED";
    doomTodayText.textContent = fgFormatHumanDuration(stat?.dailySec || 0);
    doomLimitText.textContent = fgFormatClock(leftSec);
    return;
  }
  doomSessionText.textContent = fgFormatClock(stat?.sessionSec || 0);
  doomTodayText.textContent = fgFormatHumanDuration(stat?.dailySec || 0);
}

function renderTimingFooter() {
  const d = currentSettings.timing.initialDelaySec ?? 15;
  const c = currentSettings.timing.cooldownSec ?? 300;
  summaryDelay.textContent = `Wait: ${d}s`;
  summaryCooldown.textContent =
    c >= 60 && c % 60 === 0 ? `Cooldown: ${c / 60}m` : `Cooldown: ${fgFormatClock(c)}`;
}

// Friction Unlock Helpers
function beginFrictionUnlock(titleText, onConfirm) {
  frictionActive = true;
  frictionTitle.textContent = titleText;
  frictionRemainingSec = Math.max(0, currentSettings.timing.frictionWaitSec ?? 15);
  frictionPhrase = fgPickPhrase();
  frictionPendingAction = onConfirm;

  phraseTarget.textContent = frictionPhrase;
  phraseInput.value = "";
  updateFrictionButton();
  renderWorkStatus();
  phraseInput.focus();

  if (frictionInterval) clearInterval(frictionInterval);
  frictionInterval = setInterval(() => {
    if (!document.hidden && frictionRemainingSec > 0) {
      frictionRemainingSec = Math.max(0, frictionRemainingSec - 1);
      updateFrictionButton();
    }
  }, 1000);
}

function closeFrictionUnlock() {
  frictionActive = false;
  frictionPendingAction = null;
  if (frictionInterval) {
    clearInterval(frictionInterval);
    frictionInterval = null;
  }
  renderWorkStatus();
}

function updateFrictionButton() {
  frictionSecsLeft.textContent = `${frictionRemainingSec}s`;
  const typed = phraseInput.value.trim().toLowerCase().replace(/\s+/g, " ");
  const matches = typed === frictionPhrase;
  const ready = frictionRemainingSec <= 0 && matches;
  confirmFrictionBtn.disabled = !ready;
  confirmFrictionBtn.textContent =
    frictionRemainingSec > 0 ? `Wait ${frictionRemainingSec}s…` : "Confirm Unlock";
}

// Event Listeners
presetGrid.addEventListener("click", (e) => {
  const btn = e.target.closest(".preset-btn");
  if (!btn) return;
  const mins = Number(btn.dataset.mins);
  if (mins === 0) {
    selectedUntimed = true;
    customMinsInput.disabled = true;
    highlightMatchingPreset(0);
  } else {
    selectedUntimed = false;
    customMinsInput.disabled = false;
    customMinsInput.value = String(mins);
    highlightMatchingPreset(mins);
  }
});

customMinsInput.addEventListener("input", () => {
  selectedUntimed = false;
  const v = Number(customMinsInput.value);
  highlightMatchingPreset(v);
});

startWorkBtn.addEventListener("click", async () => {
  const mins = selectedUntimed ? 0 : Math.max(1, Number(customMinsInput.value) || 25);
  const res = await browser.runtime.sendMessage({
    type: "START_WORK_MODE",
    durationMinutes: mins
  });
  if (res && res.ok) {
    currentSettings = fgMergeSettings(res.settings);
    renderAll();
  }
});

extend10Btn.addEventListener("click", async () => {
  const res = await browser.runtime.sendMessage({
    type: "EXTEND_WORK_MODE",
    extraMinutes: 10
  });
  if (res && res.ok) {
    currentSettings = fgMergeSettings(res.settings);
    renderAll();
  }
});

requestStopBtn.addEventListener("click", () => {
  const waitSec = currentSettings.timing.frictionWaitSec ?? 15;
  if (waitSec <= 0) {
    stopWorkModeNow();
    return;
  }
  beginFrictionUnlock("Stop Work Mode Early?", stopWorkModeNow);
});

async function stopWorkModeNow() {
  const res = await browser.runtime.sendMessage({ type: "STOP_WORK_MODE" });
  if (res && res.ok) {
    currentSettings = fgMergeSettings(res.settings);
    renderAll();
  }
}

phraseInput.addEventListener("paste", (e) => {
  e.preventDefault();
});

phraseInput.addEventListener("input", () => {
  updateFrictionButton();
});

cancelFrictionBtn.addEventListener("click", () => {
  closeFrictionUnlock();
});

confirmFrictionBtn.addEventListener("click", async () => {
  if (confirmFrictionBtn.disabled) return;
  const fn = frictionPendingAction;
  closeFrictionUnlock();
  if (typeof fn === "function") {
    await fn();
  }
});

siteModeTabs.addEventListener("click", async (e) => {
  const btn = e.target.closest(".mode-tab");
  if (!btn || btn.disabled || !currentTabDomain) return;
  const nextMode = btn.dataset.mode;
  const curMode = getCurrentSiteEffectiveMode();
  if (nextMode === curMode) return;

  const applyChange = async () => {
    const res = await browser.runtime.sendMessage({
      type: "SET_SITE_RULE",
      domain: currentTabDomain,
      mode: nextMode
    });
    if (res && res.ok) {
      currentSettings = fgMergeSettings(res.settings);
      renderAll();
    }
  };

  const workActive = fgIsWorkModeActive(currentSettings.workMode, Date.now());
  const isWeakening = (FG_MODE_RANK[nextMode] ?? 0) < (FG_MODE_RANK[curMode] ?? 0);

  if (workActive && isWeakening && (currentSettings.timing.frictionWaitSec ?? 15) > 0) {
    beginFrictionUnlock(`Relax rule for ${currentTabDomain}?`, applyChange);
  } else {
    await applyChange();
  }
});

toggleDoomTrackBtn.addEventListener("click", async () => {
  if (!currentTabDomain) return;
  const ds = currentSettings.doomscroll || FG_DEFAULTS.doomscroll;
  const matchedKey = fgMatchDoomscrollDomain(currentTabUrl, { ...ds, enabled: true });
  const currentlyTracked = Boolean(matchedKey);
  const targetDomain = matchedKey || currentTabDomain;

  const doToggle = async () => {
    const res = await browser.runtime.sendMessage({
      type: "TOGGLE_DOOMSCROLL_DOMAIN",
      domain: targetDomain,
      tracked: !currentlyTracked
    });
    if (res && res.ok) {
      currentSettings = fgMergeSettings(res.settings);
      renderDoomscrollCard();
    }
  };

  const stat = matchedKey ? currentRuntime.doomscrollStats?.domains?.[matchedKey] : null;
  const isLockedOut = Boolean(stat?.lockoutUntil && stat.lockoutUntil > Date.now());
  if (currentlyTracked && isLockedOut && (currentSettings.timing.frictionWaitSec ?? 15) > 0) {
    beginFrictionUnlock(`Unlock ${targetDomain} early?`, doToggle);
  } else {
    await doToggle();
  }
});

function openOptions() {
  browser.runtime.openOptionsPage();
  window.close();
}

openOptionsBtn.addEventListener("click", openOptions);
footerSettingsBtn.addEventListener("click", openOptions);

initPopup();
