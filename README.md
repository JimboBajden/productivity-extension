# FocusGate — Firefox Productivity & Doomscroll Extension

A lightweight, zero-dependency **Firefox WebExtension (Manifest V3)** that blocks impulse distractions during **Work Mode** and monitors **Doomscrolling** all day with escalating wake-up alerts and automatic hard lockouts.

> **100% Private & Local:** FocusGate collects zero data or analytics. All rules, timers, and scrolling stats stay locally in Firefox (`browser.storage.local`).

---

## Install in Firefox (Ready-to-Use Signed Extension)

[`focusgate.xpi`](./focusgate.xpi) is **signed by Mozilla**, so it installs permanently in standard Firefox Release with no special settings required:

1. Download **[`focusgate.xpi`](./focusgate.xpi)** *(click `focusgate.xpi` in GitHub → click the **Download raw file** button, or download it from **Releases**)*.
2. In Firefox, open **`about:addons`**, click the gear icon **`⚙`** (top right) → **Install Add-on From File…**, and select `focusgate.xpi` *(or simply drag and drop `focusgate.xpi` onto any Firefox window)*.
3. Click **Add** — FocusGate is now installed permanently across restarts. Pin the green clock icon to your toolbar from the puzzle-piece Extensions menu.

---

## Features

1. **Per-Website Work Mode Rules**
   - **Full Site Block (`block`)**: Prevents the entire website from loading while Work Mode is active.
   - **Video-Only Block (`videos`)**: Lets webpages load normally for reading/search while pausing `<video>` players and embedded video `<iframe>`s under a clean **Shadow DOM Video Shield** (with an optional delayed **"Unlock 1 Video"** pass).
   - **Delayed Load + Cooldown (`delay`)**: Intercepts page loads *before* the target website loads—requiring an active-tab wait (pauses if you switch tabs) to open 1 page, then enforcing a cooldown before the next page load.
   - **Always Allow (`allow`)**: Whitelists specific domains or subdomains (longest matching domain wins—e.g., allow `music.youtube.com` while blocking `youtube.com`).
2. **Focus Countdown Timers**
   - Quick presets (`15m`, `25m`, `45m`, `60m`), custom durations, `+10 min` extension button, or manual untimed mode, with a live countdown badge on the toolbar icon.
3. **Doomscroll Monitor & Escalating Hard Lockout (Always-On)**
   - Runs even when Work Mode is off. Displays a live **Session + Today** timer pill in the top corner of tracked social/feed sites (`x.com` / `twitter.com`, `reddit.com`, `youtube.com`, `tiktok.com`, `instagram.com`, etc.).
   - Pops up a **Wake-Up Modal** with custom roast messages (`{domain}`, `{session}`, `{today}`) once you cross your session limit (default `30m`), re-nagging every `5m`.
   - **Hard Lockout After X Alerts**: Ignoring wake-up warnings `X` times (default `3`) automatically locks you out of that site on `gate.html` for a configurable lockout period (default `30m`).
4. **Friction Unlock**
   - Stopping a running timer early, relaxing rules mid-session, or disabling an active Doomscroll Lockout requires waiting out a `15s` active countdown and typing a randomized phrase (paste disabled).

---

## Documentation

* **PDF Guide (with visual diagrams):** [FocusGate_Documentation.pdf](./FocusGate_Documentation.pdf)
* **Word / LibreOffice Guide (with visual diagrams):** [FocusGate_Documentation.docx](./FocusGate_Documentation.docx)
* **Markdown Technical Architecture:** [DOCS.md](./DOCS.md)

---

## Development & Building a New Signed Version

### Live Testing (Temporary Load)
1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on…** and select `manifest.json`. *(Click **Reload** after making edits.)*

### Packaging & Signing an Update
1. Bump `"version"` in `manifest.json` (e.g., `"1.1.0"` → `"1.2.0"`).
2. Run `./package.sh` to build `focusgate.zip` *(this does not overwrite your signed `focusgate.xpi`)*.
3. Upload `focusgate.zip` to [Mozilla Add-on Developer Hub](https://addons.mozilla.org/developers/addons) (**Upload New Version** → **On your own** → choose **No** for source code).
4. Right-click the approved `.xpi` under **Manage Status & Versions** → **Save Link As…** and replace `focusgate.xpi`.
