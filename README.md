# NoScroll

**Use Instagram and YouTube without short-form video.** Free, open source ([AGPL-3.0-or-later](LICENSE)),
no paywall, no ads, no analytics.

[![CI](https://github.com/Abdullahon2006/noScroll/actions/workflows/ci.yml/badge.svg)](https://github.com/Abdullahon2006/noScroll/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_3.0--or--later-blue.svg)](LICENSE)

![NoScroll launch preview — same apps without Reels, Shorts, Explore, or suggested feeds](docs/media/noscroll-launch.gif)

*20-second overview ([1080p MP4](docs/media/noscroll-launch.mp4), source in [`video/`](video/)).*

> **Status: pre-release (actively maintained).** The blocking engine (`68` tests), signed rule bundles (`8`
> services), iOS app (`38` core logic tests), and Android app (`29` unit tests + debug APK) all build and
> pass tests today. Neither app is submitted to a store yet — iOS v1 currently runs browser-only while
> waiting on Apple's gated Screen Time entitlement, and Android ships the wrapper + OS shield without iOS's
> onboarding or tab shell yet. See [What's not done](#whats-not-done).

NoScroll removes Reels, Shorts, Explore and algorithmically suggested content — and keeps the parts you
actually opened the app for: messages, the people you follow, and posting. When a friend sends you a reel
you can watch *that* video. You just can't scroll to the next one.

```bash
# Run the full engine test suite (68 tests, no device needed) and verify all 8 signed rule bundles
cd engine && pnpm install && pnpm test && pnpm build
node ../tools/sign-bundle.mjs verify ../rules/*.json
```

---

## Why NoScroll

- **Blocking the whole app** cuts off DMs, friends' posts, and channels you actually meant to check — so you
  end up lifting the limit five minutes later.
- **A standalone web wrapper** enforces nothing on its own; without an OS-level shield, you just tap the
  real app icon instead.
- **Closed-source blockers** ask you to pay a subscription and trust a black box with your social logins.

NoScroll combines a `12.3 KB` auditable blocking engine, ed25519-signed JSON rules, an OS-level shield
layer, and a hard-coded login-page invariant — with no paywall, no backend, and no tracking.

Eight services have signed rule bundles: **Instagram** and **YouTube** are probe-verified against the live
sites; **X, TikTok, Facebook, LinkedIn, Snapchat** and **Reddit** ship as beta and are labelled so in
developer builds. The iOS App Store build (`APP_STORE_BUILD = YES` in
[`ios/Config/App.xcconfig`](ios/Config/App.xcconfig)) ships only Instagram, YouTube, TikTok, Facebook and
LinkedIn with no `BETA` label; for TikTok, Facebook and LinkedIn it exposes only route-based blocks. It
leaves out X, Reddit and Snapchat (on a phone, Snapchat's web site only says to use a computer).

---

## Screenshots

![NoScroll — the home screen, the block switches, and real Instagram with no Reels tab](docs/img/hero.jpg)

*Real iOS capture showing Instagram running inside NoScroll with the Reels and Explore tabs removed.
Note: the left and centre frames reflect an earlier two-app prototype UI before the current warm-paper
three-tab shell (`Blocks`, `Home`, `Settings`) and the removal of ad-blocking toggles on iOS.*

---

## How it works

Two layers. The second is the one that matters.

**1. The wrapper.** NoScroll loads the platforms' own mobile websites in an embedded browser and injects
a small engine (`engine/dist/noscroll.js`, `12.3 KB`) that hides or removes the endless surfaces before
first paint and intercepts SPA route changes. Your session cookies stay on your device.

**2. The shield.** A wrapper on its own enforces nothing — you'd just open Safari or the native app. So
NoScroll also shields the real Instagram and YouTube apps at the OS level (iOS Screen Time /
FamilyControls, Android AccessibilityService), making the stripped version the way in rather than a
suggestion.

```
engine/    TypeScript → one IIFE (12.3 KB). The entire blocking implementation.
rules/     ed25519-signed JSON rule bundles. Data, not code — updatable without an app release.
ios/       Swift. WKWebView shell + WidgetKit extension (noscroll://open/<service>)
           + FamilyControls & three Screen Time extension sources.
android/   Kotlin. WebView shell + AccessibilityService shield.
probe/     Playwright WebKit smoke tests, run every 6h against live Instagram and YouTube.
tools/     Bundle signing, cross-language canonicalisation check, engine sync.
```

The engine is byte-identical on both platforms. Everything platform-specific stays in the shells.

### The app

**iOS.** First run is a short narrative, not a settings wall: how much you scroll → how old you are →
**your life in weeks**, with every band and percentage derived from your two answers (at 18, scrolling
4.8h of a 5h daily surplus, that is 96% of your remaining free time) → home-screen widgets. Version 1
currently skips the Screen Time prompt while waiting on Apple's `FamilyControls` entitlement.

The main shell has **three tabs** — **Blocks** (every service's switches in one list), **Home** (one
service at a time in a carousel, showing how many blocks are on and a card to open that service's
switches), and **Settings** (per-service sign-out, Help, Privacy, About). A WidgetKit extension puts
services on your home screen, opening through NoScroll via `noscroll://open/<service>`.

**Android does not have this UI yet.** There is no onboarding narrative, no tab shell, and no widget.
What exists today: the wrapper (Instagram and YouTube, with a button to switch between them), the
AccessibilityService shield (shielding Instagram and YouTube by default on fresh install), and a
**Status** screen showing whether the accessibility permission is granted and which apps are shielded —
reachable from a button in the wrapper. Bringing Android to parity with the iOS shell is open work.

### Rules are data

Hardcoded CSS selectors break whenever a site changes its markup, and the feed leaks until the next app
update. NoScroll ships selectors as an **ed25519-signed JSON bundle** fetched at runtime with a
three-tier fallback — remote → cached → baked into the binary — so a cold first launch with no network
still blocks, and an upstream redesign can be fixed without waiting on an App Store review cycle.

Every rule declares `probe.expectMin`. The engine counts what it actually matched and reports anomalies,
so a rotted selector raises an alert before a user notices.

---

## Build & test

**Set up with an AI agent.** Paste this into Claude Code, Codex, Cursor, or another coding agent (backed by [`llms.txt`](llms.txt)):

```text
Read https://raw.githubusercontent.com/Abdullahon2006/noScroll/main/llms.txt and set up NoScroll.
```

**Manual setup.** Use **pnpm 9**, or **10.5 or newer** (tested with Node 22+ and pnpm 12). pnpm 10 and 11 block dependency
build scripts by default; [`engine/pnpm-workspace.yaml`](engine/pnpm-workspace.yaml) pre-approves the one
dependency that needs one (`esbuild`, whose postinstall links its native binary). pnpm 10.4 and older read
that approval from a different place and print `[ERR_PNPM_IGNORED_BUILDS]` — upgrade pnpm rather than
working around it.

```bash
# Engine — 68 tests across 5 files, no device needed
cd engine && pnpm install && pnpm typecheck && pnpm test && pnpm build

# Sync the built engine + rule bundles into both app targets
./tools/sync-engine.sh          # macOS / Linux / Git Bash
npm run sync-engine             # any OS, incl. Windows PowerShell / cmd.exe
# or directly:
node tools/sync-engine.mjs      # same script npm run sync-engine calls
tools/sync-engine.ps1           # native PowerShell equivalent (Windows)

# iOS — 38 unit tests on macOS (imports CoreGraphics), then the app in Xcode
cd ios/NoScrollCore && swift test
open ios/NoScroll.xcodeproj      # pick your Apple ID under Signing, then Run

# Android — 29 JVM unit tests + a real debug APK (Java 17 + Android SDK 34)
cd android && ./gradlew :app:testDebugUnitTest :app:assembleDebug

# Live probes against real Instagram and YouTube (WebKit / iPhone 14 profile)
cd probe && pnpm install && pnpm exec playwright install --with-deps webkit && pnpm probe
```

**Rule signing.** Rule bundles are signed with ed25519. The public key is committed (`keys/rules-signing.pub.pem`,
`keys/rules-signing.pub.raw`, and the same 32 bytes in `ios/NoScroll/Resources/rules-signing.pub.raw`).
The private key lives only in the repo secret `RULES_SIGNING_KEY`. Pushing rule or engine changes to
`signin-gate` (or triggering the `Sign rule bundles` workflow manually via `workflow_dispatch`) signs
every bundle, copies the engine and bundles into both apps, and commits the result. Remote bundles served
from `rules.noscroll.app` must be signed with the same key.

```bash
node tools/sign-bundle.mjs verify rules/*.json   # cross-platform; checks against committed public key
swift tools/verify-canonical.swift               # macOS only (imports CryptoKit); Node & Swift must match byte for byte
```

---

## Nothing is forced on

Every block is a switch you own. The core ones — Reels, Shorts, Explore, suggested posts — arrive
switched **on**, so a fresh install works with no setup, and you can turn any of them off, at any time,
in Blocks or service Settings. Ad-blocking rules (`sponsored`, `promoted`) default off and are not
exposed as switches on iOS.

The product has an opinion. It doesn't take the choice away.

## The one rule that is not negotiable

```
The engine MUST NOT hide, remove, restyle, or observe any node on an auth surface.
```

Hard-coded in [`engine/src/authguard.ts`](engine/src/authguard.ts), paired with password-field detection
in [`engine/src/engine.ts`](engine/src/engine.ts), not overridable by any rule bundle, and enforced by a
CI test that fails the build.

Two reasons. A hiding rule that swallows Instagram's own security interstitial bricks login with no
visible error. And Apple 5.1.1(vi) treats credential harvesting as *developer-program removal* — refusing
to look at a login page at all is what keeps NoScroll provably clear of it.

Verified against the real login page by the live probe, not just in a test DOM.

---

## Privacy

Stated precisely, because vagueness here is what makes people call a wrapper a phishing app:

1. **Platform session cookies never leave your device.** There is no backend, no proxy, and no
   server-side cache of anything you look at. The repo is public, so this is auditable rather than a
   promise.
2. **Rule-health telemetry is opt-in and anonymous.** Off by default; when enabled it reports only
   `{ruleId, expected, actual, bundleVersion}` — never a URL, never page content. Enforced in
   [`engine/src/bridge.ts`](engine/src/bridge.ts).
3. **Optional Sign in with publik.** Both platforms currently default to `PUBLIK_GATE_MODE = optional`
   (and the iOS root/settings views currently omit the publik gate entirely). When enabled and signed in
   on Android, the publik module sends only `app_opened` and `active_session` — never a URL or page
   content. See [docs/PRIVACY.md](docs/PRIVACY.md#tier-3--sign-in-with-publik-and-usage-counting).

No analytics SDK. No ad pixel. No crash reporter carrying identifiers. Full detail:
[docs/PRIVACY.md](docs/PRIVACY.md).

---

## Contributing rules

**Rules are open to pull requests.** If Instagram or YouTube changes its markup and a short-form surface
starts leaking, you can fix it in JSON without touching Swift, Kotlin, or the engine:

1. Read [docs/RULES.md](docs/RULES.md) for the selector policy (`href` / ARIA first; never match visible
   text; never use `:has(> ...)`; never target auth surfaces).
2. Edit the service bundle under [`rules/`](rules/) and run `cd engine && pnpm test` to verify golden-DOM
   fixtures, rule lint, and the auth-guard invariant.
3. Open a pull request. Maintainers run the `Sign rule bundles` workflow to sign and sync the bundle.

---

## What's not done

Honestly, because a feature list that overpromises is the thing this project is reacting to:

- **Not submitted to either store.** The iOS `com.apple.developer.family-controls` entitlement is gated
  by Apple, takes days-to-weeks, and can be denied — see [docs/ENTITLEMENT.md](docs/ENTITLEMENT.md). It
  has to be granted before the iOS shield layer can run on a device.
- **The three Screen Time extensions are not yet targets in the Xcode project.** The app target builds
  and runs today; the shield extensions are written and typecheck against the iOS SDK in CI, but adding
  them as targets is blocked on the entitlement above.
- **Android rule-bundle signature verification is not implemented.** iOS verifies ed25519 signatures
  before injecting a bundle; Android currently reads bundles from assets/cache without checking the
  signature. Do not ship to Play without it.
- **Android has no onboarding, tab shell, or widget.** See [The app](#the-app) above. It has the
  wrapper, an Instagram/YouTube switcher, shielding on by default, and a Status screen — not the iOS
  experience.
- **No notifications.** WKWebView cannot receive web push, and shielding an app suppresses that app's
  own notifications too. This is a scoped-out non-goal, not a bug.
- **Screen Time is off by default even on a device.** The Family Controls entitlement is opt-in
  (`NOSCROLL_ENTITLEMENTS`) because wiring it unconditionally breaks signing for any account without
  Apple's approval.
- **Screen Time does not work in the iOS Simulator at all.** Testing that flow requires a physical iPhone
  *and* the approved entitlement.
- **Six of the eight services are beta.** Instagram and YouTube are probe-verified against the live
  sites; X, TikTok, Facebook, LinkedIn, Snapchat and Reddit have researched rules that no live probe has
  confirmed yet.
- **Per-app usage and the app picker need the entitlement.** Usage stays unavailable until a
  `DeviceActivityReport` extension can run.
- **Posting Reels, stories, DM media, calls** — not available on the mobile web, so not available here.
  Post Mode temporarily lifts the shield so you can post in the real app.
- **The logged-in probe is skipped** unless you supply `PROBE_IG_STATE`. Use a dedicated probe account,
  never a personal one.

---

## Licence

AGPL-3.0-or-later. See [LICENSE](LICENSE).

Rule bundles are seeded from MIT-licensed filter lists — `gijsdev/ublock-hide-yt-shorts` and
`BevizLaszlo/UBlock-Filters-for-Social-Media` — with provenance recorded per rule.

NoScroll is not affiliated with, endorsed by, or connected to Meta, Instagram, Google or YouTube.
