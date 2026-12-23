# NoScroll Launch Video — Grounded Facts

Every string, visual asset, and product claim shown in the launch video is verified against the repository below. The video introduces **the app itself** (no code, no terminal commands, no internal implementation details).

## Brand & Hook

- App name: `NoScroll` — `README.md:1`, `ios/Config/App.xcconfig:5`
- App welcome tagline: `Same apps. No algorithm.` — `ios/NoScroll/Onboarding/OnboardingScreens.swift:56`
- Product one-liner: `Use Instagram and YouTube without short-form video.` — `README.md:3`
- Posture: `Free`, `Open source`, `No paywall`, `No ads`, `No analytics` — `README.md:3-4`
- Platforms: `iOS & Android` — `README.md:13-16`
- Repository URL: `github.com/Abdullahon2006/noScroll` — `git remote -v`
- Default branch: `main` — `git symbolic-ref refs/remotes/origin/HEAD` (`refs/remotes/origin/main`)
- AI agent setup prompt (backed by `llms.txt`): `Read https://raw.githubusercontent.com/Abdullahon2006/noScroll/main/llms.txt and set up NoScroll.` — `README.md:116-123`, `llms.txt`

## Real Visual Assets

- App icon: `ios/NoScroll/Assets.xcassets/AppIcon.appiconset/icon-1024.png`
- Real iOS screenshot triptych: `docs/img/hero.jpg` (Home screen, block switches, and real Instagram running inside NoScroll with no Reels tab)
- Brand palette: `ios/NoScroll/Design/Theme.swift:10-25`
  - Paper `#F7EFE0`, Raised `#FDF8EF`, Ink `#141414`, Soft ink `#6B665B`
  - Scrolling red `#D4402F`, Free green `#3FA968`, Sleep navy `#1E3A5C`

## What the App Does (User-Facing)

- Removed surfaces: `Reels`, `Shorts`, `Explore`, `Suggested posts` — `README.md:20`, `rules/instagram.json`, `rules/youtube.json`
- Kept surfaces: `Messages`, `People you follow`, `Posting` — `README.md:20-21`
- Single-video isolation: `One video at a time` — `rules/instagram.json:176`; `Watch the reel a friend sends — just can't scroll to the next one.` — `README.md:21-22`
- User control: `Every block is a switch you own.` / `Nothing is forced on.` — `README.md:145-149`
- Real screenshot caption: `Real Instagram. No Reels tab.` — `docs/img/hero.jpg`
- Privacy & trust (plain language):
  - `Your logins stay on your device.` — `README.md:169`, `docs/PRIVACY.md:8`
  - `No backend. No proxy. No tracking.` — `README.md:169-179`, `docs/PRIVACY.md:14`
  - `Paused on every sign-in page.` — `README.md:155-163`, `ios/NoScroll/Home/TabScreens.swift:145`
- Services covered: `Instagram & YouTube` (plus beta support for TikTok, Facebook, LinkedIn, X, Reddit, Snapchat) — `README.md:40-46`
