<p align="center">
  <img src="app-icon.png" width="96" alt="CactusStreamBot logo">
</p>

<h1 align="center">CactusStreamBot V3</h1>

<p align="center">
  <b>Your streaming control center, running on your own PC.</b><br>
  Twitch chat, commands, moderation, 20 OBS overlays, text-to-speech, soundboard and song requests in one fast desktop app.<br>
  No server. No subscription. Your data stays with you.
</p>

<p align="center">
  <img alt="status: alpha" src="https://img.shields.io/badge/status-alpha-e0a030">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24c8db">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-1.95%2B-b7410e">
  <img alt="Linux and Windows" src="https://img.shields.io/badge/Linux%20%C2%B7%20Windows-desktop-4c8c4a">
  <img alt="German and English" src="https://img.shields.io/badge/UI-DE%20%C2%B7%20EN-6f568a">
</p>

<p align="center"><b>English</b> · <a href="README.de.md">Deutsch</a></p>

<p align="center">
  <img src="docs/media/en/hero.webp" alt="The CactusStreamBot dashboard in dark and light mode" width="900">
  <br><sub>Dark and light mode. All screenshots show invented sample data.</sub>
</p>

## Why you'll like it

- **Local first.** Chat, rules, points and settings live in a database on your PC, with private file permissions. Online services such as ElevenLabs voices are only used when you choose them. Protect your logins with an app password (Argon2id + AES-256-GCM).
- **20 OBS browser sources, 7 themes.** Alerts, Hype Train, chat, polls, goals, subathon, song queue and more. Pick a look from a live gallery, copy one URL, done. The app can even create the OBS sources for you.
- **Chat guard that grows with your chat.** Caps, links, word lists, repeated messages, emote spam, symbol walls, an escalation ladder (delete, then 1 min, 10 min, 1 hour) and `!permit <name>` to let one viewer post links for a minute.
- **Commands and actions without code.** Custom commands and timers with variables (`{user}`, `{followage}`, `{random}` ...), plus `!quote`, `!uptime`, `!followage`, `!lurk`, giveaways, polls and a points shop. Build your own chains of trigger, conditions and steps (sound, alert, chat, OBS scene, counters) on the **Actions** page.
- **Sound for your stream.** Soundboard with channel-point links, text-to-speech (system voice, ElevenLabs, Piper) and YouTube song requests that play through an OBS source.
- **Hands-on control.** Stream Deck and OpenDeck buttons for clip, marker, shoutout, sound and scene.

## See it

| Dark | Light |
|---|---|
| <img src="docs/media/en/dark/dashboard.webp" alt="Dashboard, dark"> | <img src="docs/media/en/light/dashboard.webp" alt="Dashboard, light"> |
| <img src="docs/media/en/dark/overlays-gallery.webp" alt="Overlay theme gallery, dark"> | <img src="docs/media/en/light/overlays-gallery.webp" alt="Overlay theme gallery, light"> |
| <img src="docs/media/en/dark/moderation.webp" alt="Moderation with escalation ladder, dark"> | <img src="docs/media/en/light/moderation.webp" alt="Moderation with escalation ladder, light"> |

<p align="center">
  <img src="docs/media/overlay-themes.webp" alt="One alert in all seven overlay themes" width="760"><br>
  <sub>The same alert in seven themes. Overlays are always dark and transparent, made for your stream.</sub>
</p>

<details>
<summary><b>More screenshots</b></summary>
<br>

| Dark | Light |
|---|---|
| <img src="docs/media/en/dark/actions.webp" alt="Actions: your own flows, dark"> | <img src="docs/media/en/light/actions.webp" alt="Actions: your own flows, light"> |
| <img src="docs/media/en/dark/commands.webp" alt="Chat commands, dark"> | <img src="docs/media/en/light/commands.webp" alt="Chat commands, light"> |
| <img src="docs/media/en/dark/community.webp" alt="Community: giveaway and poll, dark"> | <img src="docs/media/en/light/community.webp" alt="Community: giveaway and poll, light"> |
| <img src="docs/media/en/dark/soundboard.webp" alt="Soundboard, dark"> | <img src="docs/media/en/light/soundboard.webp" alt="Soundboard, light"> |
| <img src="docs/media/en/dark/overlays.webp" alt="Overlay sources, dark"> | <img src="docs/media/en/light/overlays.webp" alt="Overlay sources, light"> |

<img src="docs/media/overlay-set.webp" alt="Six different overlays" width="760">

</details>

## Quick start

**1. Install.** Get the latest alpha from the [Releases page](https://github.com/Avacon00/CactusStreamBot-V3/releases). **It starts at zero:** no accounts, no data, no settings. The setup wizard opens on the first start and you can go straight on.

| System | Download | How |
|---|---|---|
| Linux (Debian, Ubuntu) | the `.deb` | `sudo apt install ./CactusStreamBot_*_amd64.deb` |
| Linux (any) | the `.AppImage` | `chmod +x CactusStreamBot_*.AppImage`, then run it |
| Windows 10 / 11 | the portable `.zip` | Extract the whole ZIP, start `CactusStreamBot.exe`. No installer: settings, logins, sounds and backups stay in the `data` folder next to it, so it also runs from a USB stick. The app is not signed, so Windows may warn ("Windows protected your PC"): *More info*, then *Run anyway*. Needs WebView2 (included in Windows 11). Autostart is optional under *Settings, Appearance*. |

Compare the download with `SHA256SUMS` from the same page. To update, download the new version and install it over the old one (Windows: extract the new ZIP over the old folder, `data` is kept).

**Alpha.11** waits for you to unlock the password-protected vault before checking for updates, including manual checks.

**Alpha.10** tightens validation of Twitch reconnect destinations and commands from the phone remote and Stream Deck. It also improves handling of long chat messages and placeholders.

**Alpha.9** fixes weekly backups after unlocking, concurrent first exports and credential conflicts during restore. Verify older backups before relying on them. If verification fails, create a new backup from the original profile.

From alpha.8, the bot checks GitHub at startup after setup. In Settings → Support & About you can disable startup checks or alpha releases independently and check manually. AppImage and Windows Portable install signed updates after confirmation and restart. Debian packages require a manual update.

Install alpha.8 manually if you are on alpha.7. Update the optional [Chromium helper](integrations/chromium-music/README.md) separately.

<details>
<summary>Build it yourself instead</summary>

```sh
git clone https://github.com/Avacon00/CactusStreamBot-V3.git
cd CactusStreamBot-V3
npm ci
npm run tauri dev
```

Optional: copy `.env.example` to `.env` to set build variables, for example a default Twitch client ID.

You need Node.js 22.22 or newer and Rust 1.95 or newer. On Debian/Ubuntu:

```sh
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev libxdo-dev libssl-dev librsvg2-dev
sudo apt install espeak-ng   # optional: local text-to-speech voice
```

On Windows you need WebView2 (included in Windows 11) and the Rust toolchain. More in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
</details>

**2. Connect Twitch.** The setup wizard opens on the first start. Choose *Twitch* and press **Request device code**, or paste a token from [twitchtokengenerator.com](https://twitchtokengenerator.com) under *Settings, Accounts & platforms*. Then press **Test**. The app first asks Twitch only for chat, channel points and events. Further permissions (moderation, raids, clips, title changes) are unlocked one by one later under *Settings, Accounts & platforms*.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/en/dark/wizard.webp">
    <img src="docs/media/en/light/wizard.webp" alt="The setup wizard on the first start: choose the platforms you use" width="760">
  </picture>
  <br><sub>The setup wizard on the first start. YouTube is not available in this alpha yet.</sub>
</p>

**3. Put overlays into OBS.** Open **Overlay**, pick a source, press **Copy OBS setup** and paste it into a new *Browser Source* in OBS. Or connect OBS under *Settings, OBS* and press **Set up in OBS**: the app creates the source for you in the active scene. For other scenes, copy it in OBS and use **Paste Reference**.

Stuck somewhere? The [step-by-step guide](docs/GUIDE.md) has one-step fixes for every common problem.

## Guides and docs

| | |
|---|---|
| **[Guide](docs/GUIDE.md)** | Setup step by step, with expandable fixes and copy-ready commands |
| **[Interactive guide](docs/guide/index.html)** | One offline HTML page: checklist with saved progress, copy buttons, "what is stuck?" search. Open it in your browser after cloning |
| [Features](docs/FEATURES.md) | What the app can do, area by area, and what it cannot do yet |
| [Security](docs/SECURITY.md) | Where secrets live, app password, backups |
| [Development](docs/DEVELOPMENT.md) | Build, test, project layout |
| [Architecture](docs/ARCHITECTURE.md) | How the pieces fit together |

## Status

CactusStreamBot V3 is in **alpha** (`3.0.0-alpha.11`). It is developed and tested on Linux. Chat replies, the Twitch event subscriptions, test alerts in OBS and Stream Deck keys (through OpenDeck) are confirmed on a real setup. The portable Windows version has been tested on Windows 11 in a virtual machine (setup, sounds, overlays, backups, moving the folder, a real OBS 33), not yet with Twitch or a Stream Deck there; macOS is not supported yet. The Elgato Key Light was tested with the real device on Linux. See [Features](docs/FEATURES.md) for the honest list.

## License

Copyright (c) 2026 Avacon00. **All rights reserved.** You may download and use the released programs free of charge for your own streams and channels. The source is visible for reference; beyond that use, no license is granted to copy, modify, redistribute or sell the software or its source. Provided "as is", without warranty. Full text: [LICENSE](LICENSE).
