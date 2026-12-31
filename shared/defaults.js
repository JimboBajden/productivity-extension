// Shared defaults and URL/rule utilities for FocusGate

const FG_DEFAULT_DOOM_MESSAGES = [
  "Get your life together. You've been scrolling {domain} for {session}.",
  "Still here? {session} just vanished into {domain} ({today} total today).",
  "Close the tab, stand up, and drink some water. ({session} straight on {domain})",
  "The feed never ends—{domain} will still be there tomorrow. Get back to your life!",
  "What were you actually planning to do today? You've spent {today} on {domain}."
];

const FG_DEFAULTS = {
  workMode: {
    active: false,
    timerEnd: null,            // Epoch ms when countdown ends, or null if manual/untimed
    lastDurationMinutes: 25    // Last chosen timer preset/custom minutes
  },
  timing: {
    initialDelaySec: 15,       // Active-tab wait before loading a delayed site or unlocking 1 video
    cooldownSec: 300,          // Cooldown time (seconds) between consecutive loads/videos (default 5m)
    frictionWaitSec: 15,       // Wait time + phrase required to stop a running Work Mode session early
    allowVideoUnlock: true,    // Allow unlocking 1 video at a time on video-blocked pages
    blockVideosEverywhere: false, // Block videos on ALL sites during Work Mode
    alwaysEnforceDelays: false // Optional: keep Delayed Load + Cooldown active even when Work Mode is off
  },
  siteRules: [
    { id: "yt", domain: "youtube.com", mode: "videos", customDelaySec: null, customCooldownSec: null },
    { id: "rd", domain: "reddit.com", mode: "delay", customDelaySec: null, customCooldownSec: null },
    { id: "x", domain: "x.com", mode: "delay", customDelaySec: null, customCooldownSec: null },
    { id: "tw", domain: "twitter.com", mode: "delay", customDelaySec: null, customCooldownSec: null },
    { id: "tt", domain: "tiktok.com", mode: "block", customDelaySec: null, customCooldownSec: null },
    { id: "tc", domain: "twitch.tv", mode: "videos", customDelaySec: null, customCooldownSec: null },
    { id: "nf", domain: "netflix.com", mode: "block", customDelaySec: null, customCooldownSec: null }
  ],
  doomscroll: {
    enabled: true,
    showCornerBadge: true,
    cornerPosition: "top-right",  // "top-right" | "top-left"
    sessionLimitMinutes: 30,      // Show wake-up popup after X minutes of continuous session
    renagIntervalMinutes: 5,      // Re-nag every Y minutes if user stays on the site
    sessionResetAwayMinutes: 10,  // Reset session counter after Z minutes away from the site
    lockoutEnabled: true,         // Lock out the site after hitting X alerts in one session
    maxNagsBeforeLockout: 3,      // Number of alerts before hard lockout (1 = immediate lockout on 1st hit)
    lockoutDurationMinutes: 30,   // How many minutes the site stays locked out
    trackedDomains: [
      "x.com",
      "twitter.com",
      "reddit.com",
      "youtube.com",
      "tiktok.com",
      "instagram.com",
      "facebook.com",
      "threads.net",
      "twitch.tv"
    ],
    customMessages: [...FG_DEFAULT_DOOM_MESSAGES]
  }
};

const FG_DEFAULT_RUNTIME = {
  domainCooldownUntil: {}, // domainKey -> epoch ms
  tabSitePasses: {},       // tabId -> { url: normalizedUrl, domainKey, grantedAt, landed }
  tabVideoPasses: {},      // tabId -> { keys: { [videoKey]: grantedAt } }
  doomscrollStats: {
    dateKey: "",           // Local YYYY-MM-DD
    domains: {}            // domainKey -> { sessionSec, dailySec, lastSeenAt, lastNagSessionSec }
  }
};

const FG_PHRASES = [
  "i am pausing my focus intentionally",
  "stepping out of work mode with purpose",
  "this break matters more than my task",
  "i choose to end my focus timer early",
  "mindful pause before changing course"
];

const FG_MODE_RANK = {
  allow: 0,
  videos: 1,
  delay: 2,
  block: 3
};

function fgPickPhrase() {
  return FG_PHRASES[Math.floor(Math.random() * FG_PHRASES.length)];
}

function fgGetLocalDateKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function fgCleanDomain(raw) {
  if (!raw || typeof raw !== "string") return "";
  let s = raw.trim().toLowerCase();
  if (!s) return "";
  try {
    if (!s.includes("://")) {
      s = "https://" + s;
    }
    const u = new URL(s);
    return u.hostname.replace(/^www\./i, "").replace(/\.+$/, "");
  } catch (_) {
    return s
      .replace(/^[a-z]+:\/\//i, "")
      .split("/")[0]
      .split(":")[0]
      .replace(/^www\./i, "")
      .replace(/\.+$/, "");
  }
}

function fgGetHostname(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return u.hostname.toLowerCase();
  } catch (_) {
    return "";
  }
}

function fgGetRootDomainKey(urlStr) {
  const h = fgGetHostname(urlStr);
  return h ? h.replace(/^www\./i, "") : "";
}

function fgNormalizePageUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== "http:" && u.protocol !== "https:") return urlStr;
    const host = u.hostname.toLowerCase().replace(/^www\./i, "");
    const path = u.pathname === "" ? "/" : u.pathname;
    return `${u.protocol}//${host}${u.port ? ":" + u.port : ""}${path}${u.search}`;
  } catch (_) {
    return urlStr || "";
  }
}

function fgIsWorkModeActive(workMode, now = Date.now()) {
  if (!workMode || !workMode.active) return false;
  if (workMode.timerEnd && workMode.timerEnd <= now) return false;
  return true;
}

function fgFindMatchingRule(hostname, siteRules) {
  if (!hostname || !Array.isArray(siteRules)) return null;
  const rawHost = hostname.toLowerCase();
  const bareHost = rawHost.replace(/^www\./i, "");

  let best = null;
  for (const rule of siteRules) {
    if (!rule || !rule.domain) continue;
    const rd = rule.domain.toLowerCase().replace(/^www\./i, "");
    const matches =
      rawHost === rd ||
      bareHost === rd ||
      rawHost.endsWith("." + rd) ||
      bareHost.endsWith("." + rd);
    if (matches) {
      if (!best || rd.length > best.domain.length) {
        best = rule;
      }
    }
  }
  return best;
}

function fgMatchDoomscrollDomain(urlStr, doomscrollSettings) {
  if (!doomscrollSettings || !doomscrollSettings.enabled) return "";
  const hostname = fgGetHostname(urlStr);
  if (!hostname) return "";
  const rawHost = hostname.toLowerCase();
  const bareHost = rawHost.replace(/^www\./i, "");
  const list = Array.isArray(doomscrollSettings.trackedDomains)
    ? doomscrollSettings.trackedDomains
    : [];

  let best = "";
  for (const item of list) {
    const d = fgCleanDomain(item);
    if (!d) continue;
    if (
      rawHost === d ||
      bareHost === d ||
      rawHost.endsWith("." + d) ||
      bareHost.endsWith("." + d)
    ) {
      if (d.length > best.length) {
        best = d;
      }
    }
  }

  // Unify twitter.com under x.com when both are tracked so redirects share one timer
  if (best === "twitter.com" && list.some((x) => fgCleanDomain(x) === "x.com")) {
    return "x.com";
  }
  return best;
}

function fgEvaluateUrl(urlStr, settings, now = Date.now()) {
  const safeSettings = fgMergeSettings(settings);
  const hostname = fgGetHostname(urlStr);
  if (!hostname) {
    return { active: false, mode: "allow", domainKey: "", rule: null };
  }

  const workActive = fgIsWorkModeActive(safeSettings.workMode, now);
  const rule = fgFindMatchingRule(hostname, safeSettings.siteRules);
  const domainKey = rule ? rule.domain.toLowerCase().replace(/^www\./i, "") : hostname.replace(/^www\./i, "");

  const delaySec =
    rule && Number.isFinite(rule.customDelaySec) && rule.customDelaySec >= 0
      ? rule.customDelaySec
      : safeSettings.timing.initialDelaySec;
  const cooldownSec =
    rule && Number.isFinite(rule.customCooldownSec) && rule.customCooldownSec >= 0
      ? rule.customCooldownSec
      : safeSettings.timing.cooldownSec;

  if (!workActive) {
    if (safeSettings.timing.alwaysEnforceDelays && rule && rule.mode === "delay") {
      return {
        active: true,
        workActive: false,
        mode: "delay",
        domainKey,
        rule,
        delaySec,
        cooldownSec,
        allowVideoUnlock: safeSettings.timing.allowVideoUnlock
      };
    }
    return { active: false, workActive: false, mode: "allow", domainKey, rule };
  }

  // Work Mode is active
  if (rule) {
    if (rule.mode === "allow") {
      return { active: false, workActive: true, mode: "allow", domainKey, rule };
    }
    return {
      active: true,
      workActive: true,
      mode: rule.mode, // "block" | "delay" | "videos"
      domainKey,
      rule,
      delaySec,
      cooldownSec,
      allowVideoUnlock: safeSettings.timing.allowVideoUnlock
    };
  }

  if (safeSettings.timing.blockVideosEverywhere) {
    return {
      active: true,
      workActive: true,
      mode: "videos",
      domainKey,
      rule: null,
      delaySec: safeSettings.timing.initialDelaySec,
      cooldownSec: safeSettings.timing.cooldownSec,
      allowVideoUnlock: safeSettings.timing.allowVideoUnlock
    };
  }

  return { active: false, workActive: true, mode: "allow", domainKey, rule: null };
}

function fgMergeSettings(stored) {
  const s = stored || {};
  const ds = s.doomscroll || {};
  return {
    workMode: {
      ...FG_DEFAULTS.workMode,
      ...(s.workMode || {})
    },
    timing: {
      ...FG_DEFAULTS.timing,
      ...(s.timing || {})
    },
    siteRules: Array.isArray(s.siteRules) ? s.siteRules : FG_DEFAULTS.siteRules,
    doomscroll: {
      ...FG_DEFAULTS.doomscroll,
      ...ds,
      trackedDomains: Array.isArray(ds.trackedDomains)
        ? ds.trackedDomains
        : FG_DEFAULTS.doomscroll.trackedDomains,
      customMessages:
        Array.isArray(ds.customMessages) && ds.customMessages.length > 0
          ? ds.customMessages
          : FG_DEFAULTS.doomscroll.customMessages
    }
  };
}

function fgFormatClock(totalSeconds) {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  if (h > 0) {
    return `${h}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

function fgFormatHumanDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  if (m > 0) {
    return s > 0 && m < 5 ? `${m}m ${s}s` : `${m}m`;
  }
  return `${s}s`;
}

function fgPickDoomMessage(doomscrollSettings, domain, sessionSec, dailySec) {
  const pool =
    Array.isArray(doomscrollSettings?.customMessages) && doomscrollSettings.customMessages.length > 0
      ? doomscrollSettings.customMessages
      : FG_DEFAULT_DOOM_MESSAGES;
  const raw = pool[Math.floor(Math.random() * pool.length)];
  return raw
    .replace(/\{domain\}/gi, domain)
    .replace(/\{session\}/gi, fgFormatHumanDuration(sessionSec))
    .replace(/\{today\}/gi, fgFormatHumanDuration(dailySec));
}
