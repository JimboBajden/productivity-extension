// FocusGate Settings Dashboard Controller

const workBanner = document.getElementById("workBanner");
const saveToast = document.getElementById("saveToast");

// Doomscroll Monitor fields
const doomEnabledCheck = document.getElementById("doomEnabledCheck");
const doomCornerBadgeCheck = document.getElementById("doomCornerBadgeCheck");
const doomLockoutEnabledCheck = document.getElementById("doomLockoutEnabledCheck");
const doomLimitInput = document.getElementById("doomLimitInput");
const doomLimitPresets = document.getElementById("doomLimitPresets");
const doomRenagInput = document.getElementById("doomRenagInput");
const doomAwayResetInput = document.getElementById("doomAwayResetInput");
const doomMaxNagsInput = document.getElementById("doomMaxNagsInput");
const doomLockoutDurationInput = document.getElementById("doomLockoutDurationInput");
const doomCornerPosSelect = document.getElementById("doomCornerPosSelect");
const doomMessagesTextarea = document.getElementById("doomMessagesTextarea");
const newDoomDomainInput = document.getElementById("newDoomDomainInput");
const addDoomDomainBtn = document.getElementById("addDoomDomainBtn");
const doomDomainTags = document.getElementById("doomDomainTags");
const doomTodaySummary = document.getElementById("doomTodaySummary");
const previewDoomBtn = document.getElementById("previewDoomBtn");
const saveDoomBtn = document.getElementById("saveDoomBtn");

// Timing & Work Mode fields
const initialDelayInput = document.getElementById("initialDelayInput");
const cooldownInput = document.getElementById("cooldownInput");
const cooldownPresets = document.getElementById("cooldownPresets");
const frictionWaitInput = document.getElementById("frictionWaitInput");
const allowVideoUnlockCheck = document.getElementById("allowVideoUnlockCheck");
const blockVideosEverywhereCheck = document.getElementById("blockVideosEverywhereCheck");
const alwaysEnforceDelaysCheck = document.getElementById("alwaysEnforceDelaysCheck");
const saveTimingBtn = document.getElementById("saveTimingBtn");

const addRuleForm = document.getElementById("addRuleForm");
const newDomainInput = document.getElementById("newDomainInput");
const newModeSelect = document.getElementById("newModeSelect");
const rulesTbody = document.getElementById("rulesTbody");

const frictionModal = document.getElementById("frictionModal");
const modalSecsLeft = document.getElementById("modalSecsLeft");
const modalPhraseTarget = document.getElementById("modalPhraseTarget");
const modalPhraseInput = document.getElementById("modalPhraseInput");
const modalCancelBtn = document.getElementById("modalCancelBtn");
const modalConfirmBtn = document.getElementById("modalConfirmBtn");

let settings = fgMergeSettings(null);
let runtimeState = { ...FG_DEFAULT_RUNTIME };
let toastTimer = null;

// Modal friction state
let modalPhrase = "";
let modalWaitLeft = 15;
let modalTimer = null;
let modalCallback = null;

async function initOptions() {
  const res = await browser.runtime.sendMessage({ type: "GET_STATE" });
  if (res && res.ok) {
    settings = fgMergeSettings(res.settings);
    runtimeState = res.runtime || runtimeState;
  }
  populateDoomscrollFields();
  populateTimingFields();
  renderRulesTable();
  renderWorkBanner();

  setInterval(renderWorkBanner, 1000);
}

function showToast(msg = "Settings saved") {
  saveToast.textContent = msg;
  saveToast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    saveToast.hidden = true;
  }, 2400);
}

function renderWorkBanner() {
  const now = Date.now();
  const active = fgIsWorkModeActive(settings.workMode, now);
  if (!active) {
    workBanner.textContent = "Work Mode: OFF";
    workBanner.classList.remove("active");
    return;
  }
  workBanner.classList.add("active");
  if (settings.workMode.timerEnd && settings.workMode.timerEnd > now) {
    const left = Math.ceil((settings.workMode.timerEnd - now) / 1000);
    workBanner.textContent = `Work Mode: ${fgFormatClock(left)} left`;
  } else {
    workBanner.textContent = "Work Mode: ACTIVE";
  }
}

function hasAnyActiveDoomLockout() {
  const now = Date.now();
  for (const st of Object.values(runtimeState.doomscrollStats?.domains || {})) {
    if (st && st.lockoutUntil && st.lockoutUntil > now) return true;
  }
  return false;
}

function populateDoomscrollFields() {
  const ds = settings.doomscroll || FG_DEFAULTS.doomscroll;
  doomEnabledCheck.checked = Boolean(ds.enabled);
  doomCornerBadgeCheck.checked = Boolean(ds.showCornerBadge);
  doomLockoutEnabledCheck.checked = ds.lockoutEnabled !== false;
  doomLimitInput.value = String(ds.sessionLimitMinutes ?? 30);
  doomRenagInput.value = String(ds.renagIntervalMinutes ?? 5);
  doomAwayResetInput.value = String(ds.sessionResetAwayMinutes ?? 10);
  doomMaxNagsInput.value = String(ds.maxNagsBeforeLockout ?? 3);
  doomLockoutDurationInput.value = String(ds.lockoutDurationMinutes ?? 30);
  doomCornerPosSelect.value = ds.cornerPosition || "top-right";
  doomMessagesTextarea.value = (ds.customMessages || FG_DEFAULT_DOOM_MESSAGES).join("\n");

  renderDoomDomainTags();
  renderDoomTodaySummary();
}

function renderDoomDomainTags() {
  doomDomainTags.textContent = "";
  const list = settings.doomscroll?.trackedDomains || [];
  for (const dom of list) {
    const tag = document.createElement("span");
    tag.className = "domain-tag";
    const label = document.createElement("span");
    label.textContent = dom;
    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.title = `Stop tracking ${dom}`;
    rmBtn.textContent = "×";
    rmBtn.addEventListener("click", async () => {
      const res = await browser.runtime.sendMessage({
        type: "TOGGLE_DOOMSCROLL_DOMAIN",
        domain: dom,
        tracked: false
      });
      if (res && res.ok) {
        settings = fgMergeSettings(res.settings);
        renderDoomDomainTags();
        showToast(`Removed ${dom} from Doomscroll tracking`);
      }
    });
    tag.appendChild(label);
    tag.appendChild(rmBtn);
    doomDomainTags.appendChild(tag);
  }
}

function renderDoomTodaySummary() {
  doomTodaySummary.textContent = "";
  const entries = Object.entries(runtimeState.doomscrollStats?.domains || {})
    .filter(([, st]) => st.dailySec > 0)
    .sort((a, b) => b[1].dailySec - a[1].dailySec);

  const title = document.createElement("span");
  if (entries.length === 0) {
    title.textContent = "Today's tracked scrolling: 0m so far.";
    doomTodaySummary.appendChild(title);
    return;
  }

  title.textContent = "Today's scrolling:";
  doomTodaySummary.appendChild(title);

  const chipsWrap = document.createElement("div");
  chipsWrap.className = "doom-today-chips";
  for (const [dom, st] of entries) {
    const chip = document.createElement("span");
    chip.className = "doom-today-chip";
    chip.textContent = `${dom}: ${fgFormatHumanDuration(st.dailySec)} (session ${fgFormatClock(st.sessionSec || 0)})`;
    chipsWrap.appendChild(chip);
  }
  doomTodaySummary.appendChild(chipsWrap);
}

function populateTimingFields() {
  const t = settings.timing;
  initialDelayInput.value = String(t.initialDelaySec ?? 15);
  cooldownInput.value = String(t.cooldownSec ?? 300);
  frictionWaitInput.value = String(t.frictionWaitSec ?? 15);
  allowVideoUnlockCheck.checked = t.allowVideoUnlock !== false;
  blockVideosEverywhereCheck.checked = Boolean(t.blockVideosEverywhere);
  alwaysEnforceDelaysCheck.checked = Boolean(t.alwaysEnforceDelays);
}

function renderRulesTable() {
  rulesTbody.textContent = "";
  for (const rule of settings.siteRules) {
    const tr = document.createElement("tr");

    const tdDomain = document.createElement("td");
    tdDomain.className = "domain-cell";
    tdDomain.textContent = rule.domain;
    tr.appendChild(tdDomain);

    const tdMode = document.createElement("td");
    const modeSelect = document.createElement("select");
    const options = [
      { value: "videos", label: "Video-Only Block" },
      { value: "delay", label: "Delayed Load + Cooldown" },
      { value: "block", label: "Full Site Block" },
      { value: "allow", label: "Always Allow" }
    ];
    for (const opt of options) {
      const o = document.createElement("option");
      o.value = opt.value;
      o.textContent = opt.label;
      if (rule.mode === opt.value) o.selected = true;
      modeSelect.appendChild(o);
    }
    modeSelect.addEventListener("change", () => {
      const nextMode = modeSelect.value;
      const prevMode = rule.mode;
      const isWeakening = (FG_MODE_RANK[nextMode] ?? 0) < (FG_MODE_RANK[prevMode] ?? 0);
      maybeRequireFriction(
        isWeakening,
        async () => {
          await updateSingleRule(rule.domain, { mode: nextMode });
        },
        () => {
          modeSelect.value = prevMode;
        }
      );
    });
    tdMode.appendChild(modeSelect);
    tr.appendChild(tdMode);

    const tdDelay = document.createElement("td");
    const delayIn = document.createElement("input");
    delayIn.type = "number";
    delayIn.min = "0";
    delayIn.max = "600";
    delayIn.placeholder = `${settings.timing.initialDelaySec}s`;
    delayIn.value = Number.isFinite(rule.customDelaySec) ? String(rule.customDelaySec) : "";
    delayIn.addEventListener("change", () => {
      const val = delayIn.value.trim() === "" ? null : Math.max(0, Number(delayIn.value));
      const prevEff = Number.isFinite(rule.customDelaySec)
        ? rule.customDelaySec
        : settings.timing.initialDelaySec;
      const nextEff = val === null ? settings.timing.initialDelaySec : val;
      maybeRequireFriction(
        nextEff < prevEff,
        async () => {
          await updateSingleRule(rule.domain, { mode: rule.mode, customDelaySec: val });
        },
        () => {
          delayIn.value = Number.isFinite(rule.customDelaySec) ? String(rule.customDelaySec) : "";
        }
      );
    });
    tdDelay.appendChild(delayIn);
    tr.appendChild(tdDelay);

    const tdCooldown = document.createElement("td");
    const cdIn = document.createElement("input");
    cdIn.type = "number";
    cdIn.min = "0";
    cdIn.max = "7200";
    cdIn.placeholder = `${settings.timing.cooldownSec}s`;
    cdIn.value = Number.isFinite(rule.customCooldownSec) ? String(rule.customCooldownSec) : "";
    cdIn.addEventListener("change", () => {
      const val = cdIn.value.trim() === "" ? null : Math.max(0, Number(cdIn.value));
      const prevEff = Number.isFinite(rule.customCooldownSec)
        ? rule.customCooldownSec
        : settings.timing.cooldownSec;
      const nextEff = val === null ? settings.timing.cooldownSec : val;
      maybeRequireFriction(
        nextEff < prevEff,
        async () => {
          await updateSingleRule(rule.domain, { mode: rule.mode, customCooldownSec: val });
        },
        () => {
          cdIn.value = Number.isFinite(rule.customCooldownSec)
            ? String(rule.customCooldownSec)
            : "";
        }
      );
    });
    tdCooldown.appendChild(cdIn);
    tr.appendChild(tdCooldown);

    const tdRemove = document.createElement("td");
    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "remove-btn";
    rmBtn.textContent = "Remove";
    rmBtn.addEventListener("click", () => {
      const isWeakening = (FG_MODE_RANK[rule.mode] ?? 0) > 0;
      maybeRequireFriction(isWeakening, async () => {
        const res = await browser.runtime.sendMessage({
          type: "SET_SITE_RULE",
          domain: rule.domain,
          mode: "remove"
        });
        if (res && res.ok) {
          settings = fgMergeSettings(res.settings);
          renderRulesTable();
          showToast(`Removed ${rule.domain}`);
        }
      });
    });
    tdRemove.appendChild(rmBtn);
    tr.appendChild(tdRemove);

    rulesTbody.appendChild(tr);
  }
}

async function updateSingleRule(domain, patch) {
  const res = await browser.runtime.sendMessage({
    type: "SET_SITE_RULE",
    domain,
    ...patch
  });
  if (res && res.ok) {
    settings = fgMergeSettings(res.settings);
    renderRulesTable();
    showToast(`Updated ${domain}`);
  }
}

function maybeRequireFriction(isRelaxingChange, onConfirm, onCancel) {
  const workActive = fgIsWorkModeActive(settings.workMode, Date.now());
  const lockedActive = hasAnyActiveDoomLockout();
  const waitReq = settings.timing.frictionWaitSec ?? 15;
  if ((!workActive && !lockedActive) || !isRelaxingChange || waitReq <= 0) {
    onConfirm();
    return;
  }

  modalPhrase = fgPickPhrase();
  modalWaitLeft = waitReq;
  modalCallback = { onConfirm, onCancel };
  modalPhraseTarget.textContent = modalPhrase;
  modalPhraseInput.value = "";
  frictionModal.hidden = false;
  syncModalButton();
  modalPhraseInput.focus();

  if (modalTimer) clearInterval(modalTimer);
  modalTimer = setInterval(() => {
    if (!document.hidden && modalWaitLeft > 0) {
      modalWaitLeft = Math.max(0, modalWaitLeft - 1);
      syncModalButton();
    }
  }, 1000);
}

function closeFrictionModal(cancelled) {
  frictionModal.hidden = true;
  if (modalTimer) {
    clearInterval(modalTimer);
    modalTimer = null;
  }
  const cb = modalCallback;
  modalCallback = null;
  if (cancelled && cb?.onCancel) {
    cb.onCancel();
  }
}

function syncModalButton() {
  modalSecsLeft.textContent = `${modalWaitLeft}s`;
  const typed = modalPhraseInput.value.trim().toLowerCase().replace(/\s+/g, " ");
  const ok = modalWaitLeft <= 0 && typed === modalPhrase;
  modalConfirmBtn.disabled = !ok;
  modalConfirmBtn.textContent = modalWaitLeft > 0 ? `Wait ${modalWaitLeft}s…` : "Confirm Change";
}

modalPhraseInput.addEventListener("paste", (e) => e.preventDefault());
modalPhraseInput.addEventListener("input", syncModalButton);

modalCancelBtn.addEventListener("click", () => {
  closeFrictionModal(true);
});

modalConfirmBtn.addEventListener("click", async () => {
  if (modalConfirmBtn.disabled) return;
  const cb = modalCallback;
  closeFrictionModal(false);
  if (cb?.onConfirm) {
    await cb.onConfirm();
  }
});

// Doomscroll Event Listeners
doomLimitPresets.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-mins]");
  if (!btn) return;
  doomLimitInput.value = btn.dataset.mins;
});

async function handleAddDoomDomain() {
  const domain = fgCleanDomain(newDoomDomainInput.value);
  if (!domain) return;
  const res = await browser.runtime.sendMessage({
    type: "TOGGLE_DOOMSCROLL_DOMAIN",
    domain,
    tracked: true
  });
  if (res && res.ok) {
    settings = fgMergeSettings(res.settings);
    newDoomDomainInput.value = "";
    renderDoomDomainTags();
    showToast(`Now tracking ${domain}`);
  }
}

addDoomDomainBtn.addEventListener("click", handleAddDoomDomain);
newDoomDomainInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    handleAddDoomDomain();
  }
});

saveDoomBtn.addEventListener("click", () => {
  const lines = doomMessagesTextarea.value
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const nextDoom = {
    enabled: doomEnabledCheck.checked,
    showCornerBadge: doomCornerBadgeCheck.checked,
    lockoutEnabled: doomLockoutEnabledCheck.checked,
    sessionLimitMinutes: Math.max(0.2, Number(doomLimitInput.value) || 30),
    renagIntervalMinutes: Math.max(1, Number(doomRenagInput.value) || 5),
    sessionResetAwayMinutes: Math.max(1, Number(doomAwayResetInput.value) || 10),
    maxNagsBeforeLockout: Math.max(1, Math.round(Number(doomMaxNagsInput.value) || 3)),
    lockoutDurationMinutes: Math.max(1, Number(doomLockoutDurationInput.value) || 30),
    cornerPosition: doomCornerPosSelect.value,
    customMessages: lines.length > 0 ? lines : [...FG_DEFAULT_DOOM_MESSAGES]
  };

  const prev = settings.doomscroll || FG_DEFAULTS.doomscroll;
  const isRelaxing =
    (!nextDoom.enabled && prev.enabled) ||
    (!nextDoom.lockoutEnabled && prev.lockoutEnabled !== false);

  maybeRequireFriction(
    isRelaxing,
    async () => {
      const res = await browser.runtime.sendMessage({
        type: "SAVE_SETTINGS",
        doomscroll: nextDoom
      });
      if (res && res.ok) {
        settings = fgMergeSettings(res.settings);
        populateDoomscrollFields();
        showToast("Doomscroll settings saved");
      }
    },
    () => {
      populateDoomscrollFields();
    }
  );
});

previewDoomBtn.addEventListener("click", async () => {
  const res = await browser.runtime.sendMessage({ type: "PREVIEW_DOOMSCROLL_NAG" });
  if (res && res.sent) {
    showToast("Sent preview popup to your open website tab!");
  } else {
    showToast("Open any regular http/https website tab first to preview the popup.");
  }
});

cooldownPresets.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-sec]");
  if (!btn) return;
  cooldownInput.value = btn.dataset.sec;
});

saveTimingBtn.addEventListener("click", () => {
  const nextTiming = {
    initialDelaySec: Math.max(0, Number(initialDelayInput.value) || 0),
    cooldownSec: Math.max(0, Number(cooldownInput.value) || 0),
    frictionWaitSec: Math.max(0, Number(frictionWaitInput.value) || 0),
    allowVideoUnlock: allowVideoUnlockCheck.checked,
    blockVideosEverywhere: blockVideosEverywhereCheck.checked,
    alwaysEnforceDelays: alwaysEnforceDelaysCheck.checked
  };

  const prev = settings.timing;
  const isRelaxing =
    nextTiming.initialDelaySec < prev.initialDelaySec ||
    nextTiming.cooldownSec < prev.cooldownSec ||
    nextTiming.frictionWaitSec < prev.frictionWaitSec ||
    (nextTiming.allowVideoUnlock && !prev.allowVideoUnlock) ||
    (!nextTiming.blockVideosEverywhere && prev.blockVideosEverywhere);

  maybeRequireFriction(
    isRelaxing,
    async () => {
      const res = await browser.runtime.sendMessage({
        type: "SAVE_SETTINGS",
        timing: nextTiming
      });
      if (res && res.ok) {
        settings = fgMergeSettings(res.settings);
        populateTimingFields();
        renderRulesTable();
        showToast("Timing & behavior saved");
      }
    },
    () => {
      populateTimingFields();
    }
  );
});

addRuleForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const domain = fgCleanDomain(newDomainInput.value);
  if (!domain) return;
  const mode = newModeSelect.value;

  const existing = settings.siteRules.find((r) => r.domain.toLowerCase() === domain);
  const isWeakening =
    existing && (FG_MODE_RANK[mode] ?? 0) < (FG_MODE_RANK[existing.mode] ?? 0);

  maybeRequireFriction(isWeakening, async () => {
    const res = await browser.runtime.sendMessage({
      type: "SET_SITE_RULE",
      domain,
      mode
    });
    if (res && res.ok) {
      settings = fgMergeSettings(res.settings);
      newDomainInput.value = "";
      renderRulesTable();
      showToast(`Saved rule for ${domain}`);
    }
  });
});

initOptions();
