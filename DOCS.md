# How FocusGate Works — Complete Technical & Maintenance Guide

FocusGate is a zero-dependency **Firefox Manifest V3 WebExtension** (v1.1.0+). It runs 100% locally inside Firefox using `storage`, `alarms`, `tabs`, `notifications`, and `document_start` content scripts to enforce **Work Mode** rules and track **Doomscrolling** with escalating wake-up alerts and hard lockouts.

---

## 1. System Architecture

Firefox isolates WebExtensions across separate execution contexts that communicate via asynchronous message passing (`browser.runtime.sendMessage` and `browser.tabs.sendMessage`):

```mermaid
flowchart TD
    subgraph UI["Extension UI Pages"]
        Popup["popup.html / popup.js (Toolbar Timer & Quick Toggles)"]
        Options["options.html / options.js (Settings & Rules Dashboard)"]
        Gate["gate.html / gate.js (Block, Delay & Doomscroll Lockout Screen)"]
    end

    subgraph Core["Background Event Page"]
        BG["background.js (Central State, Timers & Lockout Engine)"]
        Defaults["shared/defaults.js (Rule Matcher & URL Normalizer)"]
        Storage[("browser.storage.local (Settings, Passes & Daily Stats)")]
        Alarms["browser.alarms (Focus Countdown & Badge Tick)"]
    end

    subgraph Web["Website Tabs (content.js at document_start)"]
        CS["content.js (SPA Watcher, Video Blocker & Heartbeat)"]
        ShadowVid["Closed Shadow DOM (Video Shield Card)"]
        ShadowDoom["Closed Shadow DOM (Corner Timer Pill & Wake-Up Modal)"]
    end

    Popup <-->|"START_WORK_MODE / TOGGLE_DOOMSCROLL_DOMAIN"| BG
    Options <-->|"SAVE_SETTINGS / SET_SITE_RULE"| BG
    Gate <-->|"GET_GATE_INFO / GRANT_SITE_PASS"| BG
    CS <-->|"CHECK_PAGE / DOOMSCROLL_HEARTBEAT / GRANT_VIDEO_PASS"| BG
    CS --> ShadowVid
    CS --> ShadowDoom
    BG --- Defaults
    BG <--> Storage
    BG <--> Alarms
```

### File Map
| File | Responsibility |
| :--- | :--- |
| [manifest.json](file:///home/jimbo/Desktop/productivity%20extension/manifest.json) | Declares Firefox Manifest V3 permissions, unique Gecko UUID, AMO `data_collection_permissions`, background scripts, `document_start` content scripts, and `gate.html`. |
| [defaults.js](file:///home/jimbo/Desktop/productivity%20extension/shared/defaults.js) | Shared configuration defaults, URL normalizer (`fgNormalizePageUrl`), Work Mode rule evaluator (`fgEvaluateUrl`), Doomscroll domain matcher (`fgMatchDoomscrollDomain`), and roast template formatter (`fgPickDoomMessage`). |
| [background.js](file:///home/jimbo/Desktop/productivity%20extension/background.js) | Central state engine: manages Work Mode countdown alarms, single-page/video passes, per-domain cooldowns, Doomscroll session/daily counters, escalating lockouts, and tab redirects. |
| [content.js](file:///home/jimbo/Desktop/productivity%20extension/content.js) | Runs on web pages at `document_start`. Watches SPA URL changes, pauses `<video>` playback in capture phase, unloads video `<iframe>` embeds, and mounts Closed Shadow DOM UIs (`DOMParser`-based, zero `innerHTML`) for the Video Shield, Corner Timer Pill, and Wake-Up Modal. |
| [gate.html](file:///home/jimbo/Desktop/productivity%20extension/gate.html) / [gate.js](file:///home/jimbo/Desktop/productivity%20extension/gate.js) | Local extension screen shown instead of blocked, delayed, or doomscroll-locked websites so zero bytes of the target site load while locked/waiting. |
| [popup.html](file:///home/jimbo/Desktop/productivity%20extension/popup.html) / [popup.js](file:///home/jimbo/Desktop/productivity%20extension/popup.js) | Toolbar popup for starting/extending timers, switching the current site's Work Mode rule, toggling Doomscroll tracking, and handling Friction Unlock. |
| [options.html](file:///home/jimbo/Desktop/productivity%20extension/options.html) / [options.js](file:///home/jimbo/Desktop/productivity%20extension/options.js) | Settings dashboard for Doomscroll limits/messages/lockouts, global delays/cooldowns, video toggles, and per-site rules. |
| [package.sh](file:///home/jimbo/Desktop/productivity%20extension/package.sh) | Helper script that bundles all extension files cleanly into unsigned `focusgate.zip` for Mozilla signing (leaving the signed `focusgate.xpi` untouched). |
| [focusgate.xpi](file:///home/jimbo/Desktop/productivity%20extension/focusgate.xpi) | Mozilla-signed, ready-to-install Firefox extension package (`META-INF/mozilla.rsa` verified). |

---

## 2. Manifest V3 State & Persistence

> [!IMPORTANT]
> In Manifest V3, Firefox's background script ([background.js](file:///home/jimbo/Desktop/productivity%20extension/background.js)) is an **event page**—Firefox suspends it after ~30 seconds of idle time and wakes it when an alarm, tab navigation, or message arrives.

To guarantee timers, passes, cooldowns, and Doomscroll stats survive background suspension:
1. **Persistent Storage (`browser.storage.local`)**: Both `settings` and `runtimeState` (`domainCooldownUntil`, `tabSitePasses`, `tabVideoPasses`, and `doomscrollStats`) are loaded and persisted via [`ensureReady()`](file:///home/jimbo/Desktop/productivity%20extension/background.js#L10-L44).
2. **Hardware-Backed Alarms (`browser.alarms`)**: Work Mode countdowns schedule `fg-work-timer-end` inside [`syncAlarmsAndBadge()`](file:///home/jimbo/Desktop/productivity%20extension/background.js#L175-L206). When the timer hits zero, Firefox wakes `background.js`, fires a desktop notification, clears the badge, and broadcasts `STATE_UPDATED` to open tabs.

---

## 3. Site Blocking & "Time Between Loading" (`gate.html`)

When a domain is under **Doomscroll Hard Lockout (`doomlock`)**, **Full Block (`block`)**, or **Delayed Load (`delay`)**, [`checkGateRequirement()`](file:///home/jimbo/Desktop/productivity%20extension/background.js#L217-L282) intercepts navigation *before* the target website loads:

```mermaid
sequenceDiagram
    participant User as User / Browser Tab
    participant BG as background.js
    participant Gate as gate.html / gate.js
    participant Site as Target Website (e.g. reddit.com)

    User->>BG: Navigates to https://www.reddit.com/
    BG->>BG: checkGateRequirement(tabId, url) -> Checks Doomscroll Lockout & Work Mode
    BG->>Gate: Redirects tab to moz-extension://.../gate.html?target=...
    Note over Gate: Site has NOT loaded (0 network requests to target)
    Gate->>BG: GET_GATE_INFO (checks doomLock, cooldownUntil & delaySec)
    alt Cooldown Active (e.g. 4m 30s left)
        Gate->>User: Stage 1: Real-time Cooldown Ring (ticks in background too)
    end
    Gate->>User: Stage 2: Active-Tab Initial Wait (pauses if document.hidden)
    User->>Gate: Clicks "Load This Page Once"
    Gate->>BG: GRANT_SITE_PASS (records single-URL pass + starts 5m cooldown)
    Gate->>Site: location.replace("https://www.reddit.com/")
    Site->>BG: content.js sends CHECK_PAGE -> Pass matches & locks landed=true
    User->>Site: Clicks a second thread (/r/firefox/comments/123)
    Site->>BG: URL changed! Pass does not match new path
    BG->>Gate: Redirects back to gate.html (5m Cooldown now active!)
```

* **Cooldown Between Loads** (`domainCooldownUntil[domain]`): Ticks in real wall-clock time while you do your work.
* **Initial Wait** (`initialDelayRemaining` in [`renderTick()`](file:///home/jimbo/Desktop/productivity%20extension/gate.js#L101-L231)): Ticks **only while `!document.hidden` is true**, preventing background tab-hoarding.
* **HTTP 301 Redirect Handling**: Passes start with `landed: false` so initial server redirects (`reddit.com` → `www.reddit.com`) update `pass.url` without consuming a second pass; once `content.js` calls [`CHECK_PAGE`](file:///home/jimbo/Desktop/productivity%20extension/background.js#L426-L463), `pass.landed` locks to `true`.

---

## 4. Non-Destructive Video Blocking (`content.js`)

Deleting `<video>` tags directly on SPAs like YouTube, Twitch, or React apps breaks virtual-DOM reconciliation or leaves hidden audio playing. FocusGate handles media non-destructively:

```mermaid
stateDiagram-v2
    [*] --> Locked: Page loads in "videos" mode
    Locked --> CooldownCheck: User clicks "Unlock 1 Video"
    CooldownCheck --> ActiveTabWait: Cooldown == 0 (Wait 15s on active tab)
    CooldownCheck --> Locked: Cooldown > 0 (Shows MM:SS remaining)
    ActiveTabWait --> Locked: User clicks Cancel
    ActiveTabWait --> Unlocked: Countdown hits 0 (GRANT_VIDEO_PASS)
    Unlocked --> Locked: SPA navigates to new video URL (e.g. YouTube autoplay)
```

1. **Capture-Phase Playback Blocker**: [`handleMediaCaptureEvent()`](file:///home/jimbo/Desktop/productivity%20extension/content.js#L1101-L1112) intercepts `play`, `playing`, and `loadedmetadata` on `document` in the capture phase (`true`), immediately calling `video.pause()`, muting audio, setting `preload = "none"`, and hiding the frame via `data-fg-video-blocked="1"`.
2. **Embedded `<iframe>` Unloading**: [`lockMediaElement()`](file:///home/jimbo/Desktop/productivity%20extension/content.js#L128-L161) stores embed URLs in `data-fg-original-src` and swaps `src` to `about:blank` until unlocked.
3. **Closed Shadow DOM Shield**: [`createOverlayController()`](file:///home/jimbo/Desktop/productivity%20extension/content.js#L249-L608) mounts a closed `ShadowRoot` (parsed safely via `DOMParser` in [`mountStaticShadow()`](file:///home/jimbo/Desktop/productivity%20extension/content.js#L56-L61)) over the player container at `z-index: 600` so host CSS cannot leak in and sticky site headers remain usable above it.
4. **YouTube Autoplay & SPA Protection**: [`getVideoKey()`](file:///home/jimbo/Desktop/productivity%20extension/content.js#L87-L104) keys YouTube's main player by normalized watch URL (`watch::https://youtube.com/watch?v=ABC`), re-locking automatically when YouTube transitions to `?v=XYZ`.

---

## 5. Doomscroll Monitor & Escalating Hard Lockout

Unlike Work Mode rules, the **Doomscroll Monitor** runs **all the time** (even when Work Mode is off) across tracked feed/social domains (`x.com` / `twitter.com` unified under one timer via [`fgMatchDoomscrollDomain()`](file:///home/jimbo/Desktop/productivity%20extension/shared/defaults.js#L172-L203)).

```mermaid
flowchart LR
    Active["Active Tab Scrolling (1s Local Tick)"] -->|"5s / Exact Threshold"| HB["DOOMSCROLL_HEARTBEAT (background.js)"]
    HB -->|"< Session Limit (30m)"| Pill["Update Top-Corner Pill (Green -> Amber)"]
    HB -->|"Alert 1..X-1"| Modal["Wake-Up Modal + Pause Videos (Re-nags every 5m)"]
    HB -->|"Hits Xth Alert (e.g. #3)"| Lock["Set lockoutUntil (+30m) & Kick All Domain Tabs to gate.html"]
```

1. **Accurate Active Time + Idle Pause**: [content.js](file:///home/jimbo/Desktop/productivity%20extension/content.js#L1011-L1089) increments the corner pill locally every `1s` only while `!document.hidden` and user activity (scroll, mouse, keyboard, touch, or playing video) occurred within the last `3 minutes`. Every `5s` (and immediately on exact threshold hits or tab switches), [`flushDoomscrollHeartbeat()`](file:///home/jimbo/Desktop/productivity%20extension/content.js#L1019-L1069) syncs with [`DOOMSCROLL_HEARTBEAT`](file:///home/jimbo/Desktop/productivity%20extension/background.js#L465-L537).
2. **Session vs. Daily Reset**:
   * Leaving a domain for `sessionResetAwayMinutes` (default `10m`) resets `sessionSec` and `nagCountInSession` to `0` inside [`getOrNormalizeDomainDoomStat()`](file:///home/jimbo/Desktop/productivity%20extension/background.js#L63-L88).
   * Rolling past local midnight (`YYYY-MM-DD` in [`ensureDoomscrollDate()`](file:///home/jimbo/Desktop/productivity%20extension/background.js#L46-L61)) resets `dailySec` to `0`.
3. **Escalating Warnings → Hard Lockout**:
   * Warnings `1` through `maxNagsBeforeLockout - 1` open [`showDoomWakeupModal()`](file:///home/jimbo/Desktop/productivity%20extension/content.js#L790-L1009), pausing page videos and interpolating `{domain}`, `{session}`, and `{today}` into your custom messages.
   * On alert `#X` (`nagCount >= maxNagsBeforeLockout`, default `3`), `background.js` sets `stat.lockoutUntil = now + lockoutDurationMinutes * 60000` and calls [`enforceAcrossOpenTabs()`](file:///home/jimbo/Desktop/productivity%20extension/background.js#L284-L308), immediately redirecting every open tab of that site to `gate.html?mode=doomlock`.

---

## 6. Asymmetric Friction Unlock

Rules follow a strictness rank (`FG_MODE_RANK` in [defaults.js](file:///home/jimbo/Desktop/productivity%20extension/shared/defaults.js#L77-L82)): `allow (0)` < `videos (1)` < `delay (2)` < `block (3)`.

* **Tightening focus** (starting Work Mode, `+10 min`, adding sites, enabling tracking) happens in one instant click.
* **Relaxing protections** while Work Mode or a Doomscroll Lockout is active ([`beginFrictionUnlock()`](file:///home/jimbo/Desktop/productivity%20extension/popup.js#L228-L248) and [`maybeRequireFriction()`](file:///home/jimbo/Desktop/productivity%20extension/options.js#L325-L350)) requires waiting `15s` on the active window and typing a randomized phrase with clipboard paste disabled.

---

## 7. Permanent Installation & Future Code Maintenance

### Installing the Included Signed `.xpi`
[focusgate.xpi](file:///home/jimbo/Desktop/productivity%20extension/focusgate.xpi) in this repository is **already signed by Mozilla** (`META-INF/mozilla.rsa`), so anyone using standard Release Firefox can install it permanently:
1. Open **`about:addons`** in Firefox → click **`⚙`** → **Install Add-on From File…** → select **[focusgate.xpi](file:///home/jimbo/Desktop/productivity%20extension/focusgate.xpi)** *(or drag and drop it onto any Firefox window)*.
2. Click **Add** — it persists across all restarts with zero warnings.

### How to Make Future Code Edits & Sign a New Version
1. **Test changes live first**: Edit any file (`shared/defaults.js`, `content.js`, `options.html`, etc.) and test via `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on**.
2. **Bump the version number**: Open [manifest.json](file:///home/jimbo/Desktop/productivity%20extension/manifest.json#L4) and increment `"version"` (e.g. `"1.1.0"` → `"1.2.0"`). Mozilla requires each new signed upload for the same UUID (`{ff2fd9ce-45de-4599-bb5b-7992a51d0171}`) to have a higher version number.
3. **Rebuild the upload zip**: Run `./package.sh` in `/home/jimbo/Desktop/productivity extension/` to regenerate unsigned `focusgate.zip` *(this leaves your existing signed `focusgate.xpi` untouched; keep all DOM templates using `DOMParser` / `document.createElement` rather than `.innerHTML` so Mozilla's linter passes with zero warnings)*.
4. **Sign the update**: Open **https://addons.mozilla.org/developers/addons**, click **FocusGate** → **Upload New Version** → upload `focusgate.zip` → right-click the approved `.xpi` link (**Save Link As…**) and replace `focusgate.xpi`. All saved settings in `browser.storage.local` are preserved automatically because the UUID stays identical.
