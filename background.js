// FocusGate Background Script (Firefox Manifest V3)

const ALARM_TIMER_END = "fg-work-timer-end";
const ALARM_BADGE_TICK = "fg-badge-tick";

let cachedSettings = null;
let cachedRuntime = null;
let initPromise = null;

async function ensureReady() {
  if (cachedSettings && cachedRuntime) {
    await checkTimerExpiration();
    ensureDoomscrollDate(Date.now());
    return;
  }
  if (!initPromise) {
    initPromise = (async () => {
      const data = await browser.storage.local.get(["settings", "runtimeState"]);
      cachedSettings = fgMergeSettings(data.settings);
      const rawDs = data.runtimeState?.doomscrollStats || {};
      cachedRuntime = {
        ...FG_DEFAULT_RUNTIME,
        ...(data.runtimeState || {}),
        domainCooldownUntil: { ...(data.runtimeState?.domainCooldownUntil || {}) },
        tabSitePasses: { ...(data.runtimeState?.tabSitePasses || {}) },
        tabVideoPasses: { ...(data.runtimeState?.tabVideoPasses || {}) },
        doomscrollStats: {
          dateKey: rawDs.dateKey || fgGetLocalDateKey(),
          domains: { ...(rawDs.domains || {}) }
        }
      };
      ensureDoomscrollDate(Date.now());
      if (!data.settings) {
        await browser.storage.local.set({ settings: cachedSettings });
      }
      if (!data.runtimeState) {
        await browser.storage.local.set({ runtimeState: cachedRuntime });
      }
      await checkTimerExpiration();
      await syncAlarmsAndBadge();
    })();
  }
  await initPromise;
}

function ensureDoomscrollDate(now = Date.now()) {
  if (!cachedRuntime) return false;
  if (!cachedRuntime.doomscrollStats) {
    cachedRuntime.doomscrollStats = { dateKey: fgGetLocalDateKey(now), domains: {} };
    return true;
  }
  const todayKey = fgGetLocalDateKey(now);
  if (cachedRuntime.doomscrollStats.dateKey !== todayKey) {
    cachedRuntime.doomscrollStats.dateKey = todayKey;
    for (const stat of Object.values(cachedRuntime.doomscrollStats.domains)) {
      stat.dailySec = 0;
    }
    return true;
  }
  return false;
}

function getOrNormalizeDomainDoomStat(domain, now = Date.now()) {
  ensureDoomscrollDate(now);
  const domains = cachedRuntime.doomscrollStats.domains;
  if (!domains[domain]) {
    domains[domain] = {
      sessionSec: 0,
      dailySec: 0,
      lastSeenAt: 0,
      lastNagSessionSec: 0,
      nagCountInSession: 0,
      lockoutUntil: 0
    };
  }
  const stat = domains[domain];
  if (typeof stat.nagCountInSession !== "number") stat.nagCountInSession = 0;
  if (typeof stat.lockoutUntil !== "number") stat.lockoutUntil = 0;

  const awayResetMs =
    Math.max(1, Number(cachedSettings.doomscroll?.sessionResetAwayMinutes) || 10) * 60 * 1000;
  if (stat.lastSeenAt > 0 && now - stat.lastSeenAt >= awayResetMs) {
    stat.sessionSec = 0;
    stat.lastNagSessionSec = 0;
    stat.nagCountInSession = 0;
  }
  return stat;
}

function getActiveDoomLockout(urlStr, now = Date.now()) {
  const ds = cachedSettings.doomscroll || FG_DEFAULTS.doomscroll;
  if (!ds.enabled || ds.lockoutEnabled === false) {
    return { locked: false };
  }
  const matchedDomain = fgMatchDoomscrollDomain(urlStr, ds);
  if (!matchedDomain) {
    return { locked: false };
  }
  const stat = cachedRuntime.doomscrollStats?.domains?.[matchedDomain];
  if (stat && stat.lockoutUntil && stat.lockoutUntil > now) {
    return {
      locked: true,
      domain: matchedDomain,
      lockoutUntil: stat.lockoutUntil,
      totalLockoutSec: Math.max(60, Math.round((Number(ds.lockoutDurationMinutes) || 30) * 60))
    };
  }
  return { locked: false };
}

function buildDoomscrollInfo(urlStr, now = Date.now()) {
  const ds = cachedSettings.doomscroll || FG_DEFAULTS.doomscroll;
  const matchedDomain = fgMatchDoomscrollDomain(urlStr, ds);
  if (!matchedDomain) {
    return {
      tracked: false,
      enabled: Boolean(ds.enabled),
      domain: "",
      sessionSec: 0,
      dailySec: 0,
      limitSec: Math.round((Number(ds.sessionLimitMinutes) || 30) * 60),
      renagSec: Math.round((Number(ds.renagIntervalMinutes) || 5) * 60),
      showCornerBadge: Boolean(ds.showCornerBadge),
      cornerPosition: ds.cornerPosition || "top-right"
    };
  }

  const stat = getOrNormalizeDomainDoomStat(matchedDomain, now);
  return {
    tracked: true,
    enabled: Boolean(ds.enabled),
    domain: matchedDomain,
    sessionSec: stat.sessionSec,
    dailySec: stat.dailySec,
    limitSec: Math.max(10, Math.round((Number(ds.sessionLimitMinutes) || 30) * 60)),
    renagSec: Math.max(15, Math.round((Number(ds.renagIntervalMinutes) || 5) * 60)),
    showCornerBadge: Boolean(ds.showCornerBadge),
    cornerPosition: ds.cornerPosition || "top-right"
  };
}

async function saveSettings() {
  await browser.storage.local.set({ settings: cachedSettings });
}

async function saveRuntime() {
  await browser.storage.local.set({ runtimeState: cachedRuntime });
}

async function checkTimerExpiration() {
  if (!cachedSettings) return false;
  const wm = cachedSettings.workMode;
  if (wm.active && wm.timerEnd && wm.timerEnd <= Date.now()) {
    cachedSettings.workMode = {
      ...wm,
      active: false,
      timerEnd: null
    };
    await saveSettings();
    await syncAlarmsAndBadge();
    try {
      await browser.notifications.create("fg-complete-" + Date.now(), {
        type: "basic",
        iconUrl: browser.runtime.getURL("icons/icon-96.png"),
        title: "Focus Session Complete",
        message: "Great job staying focused! Work Mode has ended."
      });
    } catch (_) {}
    await broadcastStateToTabs();
    return true;
  }
  return false;
}

async function syncAlarmsAndBadge() {
  if (!cachedSettings) return;
  const wm = cachedSettings.workMode;
  const now = Date.now();
  const active = fgIsWorkModeActive(wm, now);

  await browser.alarms.clear(ALARM_TIMER_END);
  if (active && wm.timerEnd && wm.timerEnd > now) {
    browser.alarms.create(ALARM_TIMER_END, { when: wm.timerEnd });
    browser.alarms.create(ALARM_BADGE_TICK, { periodInMinutes: 0.25 });
  } else {
    await browser.alarms.clear(ALARM_BADGE_TICK);
  }

  if (!active) {
    await browser.action.setBadgeText({ text: "" });
  } else if (wm.timerEnd && wm.timerEnd > now) {
    const minsLeft = Math.ceil((wm.timerEnd - now) / 60000);
    const label = minsLeft > 99 ? "99+" : `${minsLeft}m`;
    await browser.action.setBadgeBackgroundColor({ color: "#059669" });
    await browser.action.setBadgeText({ text: label });
    try {
      await browser.action.setBadgeTextColor({ color: "#ffffff" });
    } catch (_) {}
  } else {
    await browser.action.setBadgeBackgroundColor({ color: "#059669" });
    await browser.action.setBadgeText({ text: "ON" });
    try {
      await browser.action.setBadgeTextColor({ color: "#ffffff" });
    } catch (_) {}
  }
}

function buildGateUrl(targetUrl, mode) {
  const base = browser.runtime.getURL("gate.html");
  const params = new URLSearchParams({
    target: targetUrl,
    mode
  });
  return `${base}?${params.toString()}`;
}

function checkGateRequirement(tabId, urlStr) {
  if (!urlStr || (!urlStr.startsWith("http://") && !urlStr.startsWith("https://"))) {
    return { redirect: false, evalResult: { active: false, mode: "allow" } };
  }

  const now = Date.now();
  const doomLock = getActiveDoomLockout(urlStr, now);
  if (doomLock.locked) {
    return {
      redirect: true,
      mode: "doomlock",
      gateUrl: buildGateUrl(urlStr, "doomlock"),
      evalResult: {
        active: true,
        mode: "doomlock",
        domainKey: doomLock.domain
      },
      doomLock
    };
  }

  const evalResult = fgEvaluateUrl(urlStr, cachedSettings, now);
  if (!evalResult.active) {
    return { redirect: false, evalResult };
  }

  if (evalResult.mode === "block") {
    return {
      redirect: true,
      mode: "block",
      gateUrl: buildGateUrl(urlStr, "block"),
      evalResult
    };
  }

  if (evalResult.mode === "delay") {
    const key = String(tabId);
    const pass = cachedRuntime.tabSitePasses[key];
    const normTarget = fgNormalizePageUrl(urlStr);

    if (pass) {
      if (pass.url === normTarget) {
        return { redirect: false, evalResult };
      }
      // Allow immediate HTTP 301/302 redirect before the first page load lands
      if (
        !pass.landed &&
        pass.domainKey === evalResult.domainKey &&
        Date.now() - pass.grantedAt < 4000
      ) {
        pass.url = normTarget;
        saveRuntime();
        return { redirect: false, evalResult };
      }
    }

    return {
      redirect: true,
      mode: "delay",
      gateUrl: buildGateUrl(urlStr, "delay"),
      evalResult
    };
  }

  return { redirect: false, evalResult };
}

async function enforceAcrossOpenTabs() {
  await ensureReady();
  const tabs = await browser.tabs.query({});
  for (const tab of tabs) {
    if (!tab.id || !tab.url) continue;
    if (tab.url.startsWith("http://") || tab.url.startsWith("https://")) {
      const gateCheck = checkGateRequirement(tab.id, tab.url);
      if (gateCheck.redirect) {
        try {
          await browser.tabs.update(tab.id, { url: gateCheck.gateUrl });
        } catch (_) {}
      } else {
        sendStateToTab(tab.id, tab.url);
      }
    } else if (tab.url.startsWith(browser.runtime.getURL("gate.html"))) {
      try {
        await browser.tabs.sendMessage(tab.id, {
          type: "STATE_UPDATED",
          settings: cachedSettings,
          runtime: cachedRuntime
        });
      } catch (_) {}
    }
  }
}

async function broadcastStateToTabs() {
  const tabs = await browser.tabs.query({});
  for (const tab of tabs) {
    if (!tab.id || !tab.url) continue;
    if (tab.url.startsWith("http://") || tab.url.startsWith("https://")) {
      sendStateToTab(tab.id, tab.url);
    } else if (tab.url.startsWith(browser.runtime.getURL("gate.html"))) {
      try {
        await browser.tabs.sendMessage(tab.id, {
          type: "STATE_UPDATED",
          settings: cachedSettings,
          runtime: cachedRuntime
        });
      } catch (_) {}
    }
  }
}

async function sendStateToTab(tabId, urlStr) {
  const now = Date.now();
  const evalResult = fgEvaluateUrl(urlStr, cachedSettings, now);
  const cooldownUntil = evalResult.domainKey
    ? cachedRuntime.domainCooldownUntil[evalResult.domainKey] || 0
    : 0;
  const unlockedVideos = cachedRuntime.tabVideoPasses[String(tabId)]?.keys || {};
  const doomscrollInfo = buildDoomscrollInfo(urlStr, now);

  try {
    await browser.tabs.sendMessage(tabId, {
      type: "STATE_UPDATED",
      evalResult,
      workMode: cachedSettings.workMode,
      timing: cachedSettings.timing,
      cooldownUntil,
      unlockedVideos,
      doomscrollInfo
    });
  } catch (_) {}
}

// Intercept top-level tab navigations immediately
browser.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const targetUrl = changeInfo.url || (changeInfo.status === "loading" ? tab.url : null);
  if (!targetUrl) return;
  if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) return;

  await ensureReady();
  const gateCheck = checkGateRequirement(tabId, targetUrl);
  if (gateCheck.redirect) {
    try {
      await browser.tabs.update(tabId, { url: gateCheck.gateUrl });
    } catch (_) {}
  }
});

browser.tabs.onRemoved.addListener(async (tabId) => {
  await ensureReady();
  const key = String(tabId);
  let dirty = false;
  if (cachedRuntime.tabSitePasses[key]) {
    delete cachedRuntime.tabSitePasses[key];
    dirty = true;
  }
  if (cachedRuntime.tabVideoPasses[key]) {
    delete cachedRuntime.tabVideoPasses[key];
    dirty = true;
  }
  if (dirty) {
    await saveRuntime();
  }
});

browser.alarms.onAlarm.addListener(async (alarm) => {
  await ensureReady();
  if (alarm.name === ALARM_TIMER_END || alarm.name === ALARM_BADGE_TICK) {
    const expired = await checkTimerExpiration();
    if (!expired) {
      await syncAlarmsAndBadge();
    }
  }
});

browser.runtime.onInstalled.addListener(async () => {
  await ensureReady();
});

browser.runtime.onStartup.addListener(async () => {
  await ensureReady();
});

browser.runtime.onMessage.addListener((msg, sender) => {
  return handleMessage(msg, sender);
});

async function handleMessage(msg, sender) {
  await ensureReady();
  if (!msg || !msg.type) return { ok: false };

  const tabId = msg.tabId ?? sender?.tab?.id ?? null;

  switch (msg.type) {
    case "GET_STATE": {
      const now = Date.now();
      // Refresh away-resets across tracked domains before returning snapshot
      for (const dom of Object.keys(cachedRuntime.doomscrollStats?.domains || {})) {
        getOrNormalizeDomainDoomStat(dom, now);
      }
      return {
        ok: true,
        settings: cachedSettings,
        runtime: cachedRuntime,
        tabId,
        now
      };
    }

    case "CHECK_PAGE": {
      const url = msg.url || sender?.tab?.url || "";
      if (tabId == null) {
        return { ok: true, action: "allow" };
      }
      const gateCheck = checkGateRequirement(tabId, url);
      if (gateCheck.redirect) {
        try {
          await browser.tabs.update(tabId, { url: gateCheck.gateUrl });
        } catch (_) {}
        return {
          ok: true,
          action: "redirect",
          gateUrl: gateCheck.gateUrl
        };
      }
      const activePass = cachedRuntime.tabSitePasses[String(tabId)];
      if (activePass && !activePass.landed && gateCheck.evalResult.mode === "delay") {
        activePass.landed = true;
        activePass.url = fgNormalizePageUrl(url);
        await saveRuntime();
      }
      const now = Date.now();
      const domainKey = gateCheck.evalResult.domainKey || "";
      const cooldownUntil = domainKey ? cachedRuntime.domainCooldownUntil[domainKey] || 0 : 0;
      const unlockedVideos = cachedRuntime.tabVideoPasses[String(tabId)]?.keys || {};
      const doomscrollInfo = buildDoomscrollInfo(url, now);
      return {
        ok: true,
        action: "allow",
        evalResult: gateCheck.evalResult,
        workMode: cachedSettings.workMode,
        timing: cachedSettings.timing,
        cooldownUntil,
        unlockedVideos,
        doomscrollInfo
      };
    }

    case "DOOMSCROLL_HEARTBEAT": {
      const url = msg.url || sender?.tab?.url || "";
      const now = Date.now();
      const ds = cachedSettings.doomscroll || FG_DEFAULTS.doomscroll;
      const matchedDomain = fgMatchDoomscrollDomain(url, ds);
      if (!matchedDomain) {
        return { ok: true, doomscrollInfo: buildDoomscrollInfo(url, now), triggerNag: false };
      }

      const stat = getOrNormalizeDomainDoomStat(matchedDomain, now);
      const addSec = Math.max(0, Math.min(15, Math.round(Number(msg.elapsedSec) || 0)));
      if (addSec > 0) {
        stat.sessionSec += addSec;
        stat.dailySec += addSec;
        stat.lastSeenAt = now;
      }

      const limitSec = Math.max(10, Math.round((Number(ds.sessionLimitMinutes) || 30) * 60));
      const renagSec = Math.max(15, Math.round((Number(ds.renagIntervalMinutes) || 5) * 60));

      let triggerNag = false;
      let nagCount = 0;
      let nagMessage = "";

      if (stat.sessionSec >= limitSec) {
        if (stat.lastNagSessionSec < limitSec) {
          triggerNag = true;
          stat.lastNagSessionSec = stat.sessionSec;
          stat.nagCountInSession = (stat.nagCountInSession || 0) + 1;
          nagCount = stat.nagCountInSession;
        } else if (stat.sessionSec - stat.lastNagSessionSec >= renagSec) {
          triggerNag = true;
          stat.lastNagSessionSec = stat.sessionSec;
          stat.nagCountInSession = (stat.nagCountInSession || 0) + 1;
          nagCount = stat.nagCountInSession;
        }
      }

      const lockoutEnabled = ds.lockoutEnabled !== false;
      const maxNags = Math.max(1, Math.round(Number(ds.maxNagsBeforeLockout) || 3));
      const lockMins = Math.max(1, Number(ds.lockoutDurationMinutes) || 30);

      if (triggerNag && lockoutEnabled && nagCount >= maxNags) {
        stat.lockoutUntil = now + Math.round(lockMins * 60 * 1000);
        stat.sessionSec = 0;
        stat.lastNagSessionSec = 0;
        stat.nagCountInSession = 0;
        await saveRuntime();
        await enforceAcrossOpenTabs();
        return {
          ok: true,
          lockedOut: true,
          gateUrl: buildGateUrl(url, "doomlock"),
          doomscrollInfo: buildDoomscrollInfo(url, now),
          triggerNag: false
        };
      }

      if (triggerNag) {
        nagMessage = fgPickDoomMessage(ds, matchedDomain, stat.sessionSec, stat.dailySec);
      }

      await saveRuntime();
      return {
        ok: true,
        doomscrollInfo: buildDoomscrollInfo(url, now),
        triggerNag,
        nagCount,
        maxNagsBeforeLockout: lockoutEnabled ? maxNags : 0,
        lockoutDurationMinutes: lockMins,
        nagMessage
      };
    }

    case "TOGGLE_DOOMSCROLL_DOMAIN": {
      const domain = fgCleanDomain(msg.domain);
      if (!domain) return { ok: false };
      const ds = cachedSettings.doomscroll;
      const list = ds.trackedDomains.map((d) => fgCleanDomain(d)).filter(Boolean);
      const exists = list.includes(domain);
      const shouldTrack = msg.tracked !== undefined ? Boolean(msg.tracked) : !exists;

      let nextList = list;
      if (shouldTrack && !exists) {
        nextList = [domain, ...list];
      } else if (!shouldTrack) {
        nextList = list.filter((d) => d !== domain && !(domain === "x.com" && d === "twitter.com"));
      }
      cachedSettings.doomscroll = {
        ...ds,
        trackedDomains: nextList
      };
      await saveSettings();
      await broadcastStateToTabs();
      return { ok: true, settings: cachedSettings };
    }

    case "RESET_DOOMSCROLL_SESSION": {
      const domain = msg.domain ? fgCleanDomain(msg.domain) : null;
      if (domain && cachedRuntime.doomscrollStats.domains[domain]) {
        cachedRuntime.doomscrollStats.domains[domain].sessionSec = 0;
        cachedRuntime.doomscrollStats.domains[domain].lastNagSessionSec = 0;
      } else if (!domain) {
        for (const st of Object.values(cachedRuntime.doomscrollStats.domains)) {
          st.sessionSec = 0;
          st.lastNagSessionSec = 0;
        }
      }
      await saveRuntime();
      await broadcastStateToTabs();
      return { ok: true, runtime: cachedRuntime };
    }

    case "CLOSE_SENDER_TAB": {
      if (tabId != null) {
        try {
          await browser.tabs.remove(tabId);
          return { ok: true };
        } catch (_) {}
      }
      return { ok: false };
    }

    case "PREVIEW_DOOMSCROLL_NAG": {
      const ds = cachedSettings.doomscroll || FG_DEFAULTS.doomscroll;
      const tabs = await browser.tabs.query({});
      let sent = false;
      for (const t of tabs) {
        if (t.id && t.url && (t.url.startsWith("http://") || t.url.startsWith("https://"))) {
          const dom = fgGetRootDomainKey(t.url) || "x.com";
          const info = buildDoomscrollInfo(t.url, Date.now());
          const fakeSession = Math.max(info.sessionSec, info.limitSec || 1800);
          const fakeDaily = Math.max(info.dailySec, fakeSession + 900);
          const message = fgPickDoomMessage(ds, dom, fakeSession, fakeDaily);
          try {
            await browser.tabs.sendMessage(t.id, {
              type: "TRIGGER_DOOM_MODAL",
              domain: dom,
              sessionSec: fakeSession,
              dailySec: fakeDaily,
              limitSec: info.limitSec || 1800,
              renagSec: info.renagSec || 300,
              nagCount: 1,
              maxNagsBeforeLockout: ds.lockoutEnabled !== false ? Math.max(1, Math.round(Number(ds.maxNagsBeforeLockout) || 3)) : 0,
              lockoutDurationMinutes: Math.max(1, Number(ds.lockoutDurationMinutes) || 30),
              nagMessage: message
            });
            sent = true;
            break;
          } catch (_) {}
        }
      }
      return { ok: true, sent };
    }

    case "START_WORK_MODE": {
      const mins = Number(msg.durationMinutes);
      const isTimed = Number.isFinite(mins) && mins > 0;
      const now = Date.now();
      cachedSettings.workMode = {
        active: true,
        timerEnd: isTimed ? now + Math.round(mins * 60 * 1000) : null,
        lastDurationMinutes: isTimed ? mins : cachedSettings.workMode.lastDurationMinutes
      };
      cachedRuntime.tabSitePasses = {};
      cachedRuntime.tabVideoPasses = {};
      await saveSettings();
      await saveRuntime();
      await syncAlarmsAndBadge();
      await enforceAcrossOpenTabs();
      return { ok: true, settings: cachedSettings };
    }

    case "EXTEND_WORK_MODE": {
      const extraMins = Math.max(1, Number(msg.extraMinutes) || 10);
      const now = Date.now();
      const baseEnd =
        cachedSettings.workMode.timerEnd && cachedSettings.workMode.timerEnd > now
          ? cachedSettings.workMode.timerEnd
          : now;
      cachedSettings.workMode = {
        ...cachedSettings.workMode,
        active: true,
        timerEnd: baseEnd + Math.round(extraMins * 60 * 1000)
      };
      await saveSettings();
      await syncAlarmsAndBadge();
      await broadcastStateToTabs();
      return { ok: true, settings: cachedSettings };
    }

    case "STOP_WORK_MODE": {
      cachedSettings.workMode = {
        ...cachedSettings.workMode,
        active: false,
        timerEnd: null
      };
      await saveSettings();
      await syncAlarmsAndBadge();
      await broadcastStateToTabs();
      return { ok: true, settings: cachedSettings };
    }

    case "SAVE_SETTINGS": {
      if (msg.timing) {
        cachedSettings.timing = {
          ...cachedSettings.timing,
          ...msg.timing
        };
      }
      if (Array.isArray(msg.siteRules)) {
        cachedSettings.siteRules = msg.siteRules;
      }
      if (msg.doomscroll) {
        cachedSettings.doomscroll = {
          ...cachedSettings.doomscroll,
          ...msg.doomscroll
        };
      }
      await saveSettings();
      await enforceAcrossOpenTabs();
      return { ok: true, settings: cachedSettings };
    }

    case "SET_SITE_RULE": {
      const domain = fgCleanDomain(msg.domain);
      if (!domain) return { ok: false, error: "Invalid domain" };
      const mode = msg.mode;
      const rules = [...cachedSettings.siteRules];
      const idx = rules.findIndex((r) => r.domain.toLowerCase() === domain);

      if (mode === "remove") {
        if (idx !== -1) rules.splice(idx, 1);
      } else {
        const existing = idx !== -1 ? rules[idx] : null;
        const updated = {
          id: existing?.id || "r_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
          domain,
          mode,
          customDelaySec:
            msg.customDelaySec !== undefined ? msg.customDelaySec : existing?.customDelaySec ?? null,
          customCooldownSec:
            msg.customCooldownSec !== undefined
              ? msg.customCooldownSec
              : existing?.customCooldownSec ?? null
        };
        if (idx !== -1) {
          rules[idx] = updated;
        } else {
          rules.unshift(updated);
        }
      }

      cachedSettings.siteRules = rules;
      for (const [tKey, pass] of Object.entries(cachedRuntime.tabSitePasses)) {
        if (pass.domainKey === domain) {
          delete cachedRuntime.tabSitePasses[tKey];
        }
      }
      await saveSettings();
      await saveRuntime();
      await enforceAcrossOpenTabs();
      return { ok: true, settings: cachedSettings };
    }

    case "GET_GATE_INFO": {
      const targetUrl = msg.targetUrl || "";
      const now = Date.now();
      const doomLock = getActiveDoomLockout(targetUrl, now);
      const evalResult = doomLock.locked
        ? { active: true, mode: "doomlock", domainKey: doomLock.domain }
        : fgEvaluateUrl(targetUrl, cachedSettings, now);
      const domainKey = evalResult.domainKey || fgGetRootDomainKey(targetUrl);
      const cooldownUntil = domainKey ? cachedRuntime.domainCooldownUntil[domainKey] || 0 : 0;
      return {
        ok: true,
        evalResult,
        doomLock,
        domainKey,
        cooldownUntil,
        workMode: cachedSettings.workMode,
        timing: cachedSettings.timing,
        now
      };
    }

    case "GRANT_SITE_PASS": {
      const targetUrl = msg.targetUrl || "";
      if (!targetUrl || tabId == null) return { ok: false };
      const evalResult = fgEvaluateUrl(targetUrl, cachedSettings, Date.now());
      const domainKey = evalResult.domainKey || fgGetRootDomainKey(targetUrl);
      const now = Date.now();
      const cooldownUntil = cachedRuntime.domainCooldownUntil[domainKey] || 0;

      if (cooldownUntil > now) {
        return { ok: false, error: "Cooldown still active", cooldownUntil };
      }

      const cooldownSec = Number.isFinite(evalResult.cooldownSec)
        ? evalResult.cooldownSec
        : cachedSettings.timing.cooldownSec;

      cachedRuntime.tabSitePasses[String(tabId)] = {
        url: fgNormalizePageUrl(targetUrl),
        domainKey,
        grantedAt: now,
        landed: false
      };
      if (cooldownSec > 0 && domainKey) {
        cachedRuntime.domainCooldownUntil[domainKey] = now + cooldownSec * 1000;
      }
      await saveRuntime();
      await broadcastStateToTabs();
      return { ok: true };
    }

    case "GRANT_VIDEO_PASS": {
      const videoKey = msg.videoKey;
      const pageUrl = msg.pageUrl || sender?.tab?.url || "";
      if (!videoKey || tabId == null) return { ok: false };

      const evalResult = fgEvaluateUrl(pageUrl, cachedSettings, Date.now());
      const domainKey = evalResult.domainKey || fgGetRootDomainKey(pageUrl);
      const now = Date.now();
      const cooldownUntil = cachedRuntime.domainCooldownUntil[domainKey] || 0;

      if (cooldownUntil > now) {
        return { ok: false, error: "Cooldown still active", cooldownUntil };
      }

      const cooldownSec = Number.isFinite(evalResult.cooldownSec)
        ? evalResult.cooldownSec
        : cachedSettings.timing.cooldownSec;

      const tKey = String(tabId);
      if (!cachedRuntime.tabVideoPasses[tKey]) {
        cachedRuntime.tabVideoPasses[tKey] = { keys: {} };
      }
      cachedRuntime.tabVideoPasses[tKey].keys[videoKey] = now;

      let nextCooldown = 0;
      if (cooldownSec > 0 && domainKey) {
        nextCooldown = now + cooldownSec * 1000;
        cachedRuntime.domainCooldownUntil[domainKey] = nextCooldown;
      }
      await saveRuntime();
      await broadcastStateToTabs();
      return {
        ok: true,
        cooldownUntil: nextCooldown,
        unlockedVideos: cachedRuntime.tabVideoPasses[tKey].keys
      };
    }

    default:
      return { ok: false };
  }
}

ensureReady();
