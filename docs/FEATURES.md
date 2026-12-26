# Features

What CactusStreamBot V3 can do today, area by area, and what it cannot do yet.
Back to the [README](../README.md) · Deutsch: [Funktionen](FEATURES.de.md)

Status: **alpha** (`3.0.0-alpha.8`). Developed and tested on Linux.

## Chat and commands

- Twitch chat with emotes (7TV and BTTV) and Twitch GIFs, inline moderation, a composer and a pop-out window. YouTube comes later (see "Not yet").
- Twitch permissions are granted per function: the first sign-in only requests chat, channel points and events. Moderation, polls and predictions, clips, title changes, raids and the extra chat commands are unlocked one by one under Settings, Accounts, and an earlier grant is kept when you sign in again.
- The channel name in the chat header opens Twitch Stream Manager for the connected chat channel. Twitch uses the session already in the selected browser.
- Custom commands with roles, cooldowns per viewer, aliases, import and export, and a simulator that sends nothing.
- Timers with interval, start delay, random delay, minimum chat messages and "only when live".
- Variables: `{user}`, `{touser}`, `{random}`, `{followage}`, `{uptime}`, `{game}`, `{title}`, `{viewers}`, `{points}`, `{count}`, `{text}`, `{channel}`.
- Built-in commands you can switch off or restrict: `!clip`, `!marker`, `!replay`, `!so`, `!raid`, `!unraid`, `!roulette`, `!duell`, `!accept`, `!redeem`, `!vote`, `!watchtime`, `!quote`, `!permit`; editable ones: `!uptime`, `!followage`, `!lurk`, `!points`, `!top`, `!game`, `!coinflip`.
- The bot drops a leading `/` or `.` from replies that contain viewer text, so a viewer can not make it run chat commands.

## Actions (your own flows)

- Build a chain without code: one **trigger**, simple **conditions**, up to 12 **steps**. Example: on 500 bits play a sound, thank the viewer in chat and raise a counter.
- Triggers: a chat command, a Twitch event (follow, sub, resub, gifted subs, bits, incoming raid, channel point reward, stream live or offline), a timer, or manual only.
- Conditions: minimum role, only while live, chance in percent, cooldown per viewer and for everyone.
- Steps: chat message, sound, alert, OBS scene, text-to-speech, counter, wait (up to 30 seconds), Discord message.
- Named counters (`{counter:deaths}`) that survive restarts and are included in backups.
- A test button runs the chain for real; a log shows every step and failure since app start. A Stream Deck key can run any action.
- Safety: no code and no web requests; a failing step never stops the chain; all actions together send at most 6 chat messages per 30 seconds; a command name that already exists is rejected.

## Moderation

- Rule kinds: caps, links (allow and block lists), word block list, word allow list, repeated messages, emote spam, symbols, message length.
- Actions: delete, timeout, ban. Optional escalation ladder with a reset time. `!permit <name>` allows one viewer links for a while.
- Bot-wave protection (many accounts, same text) with account-age and similarity options.
- Twitch side: AutoMod queue and levels, unban requests, shield mode, chat modes, announcements.
- Mod log and a test tab that never contacts Twitch.

## Community

- Points and a shop, leaderboard, watch time.
- Giveaways with keyword entry, subscriber-only option and winner response window.
- Polls: local ones in chat and official Twitch ones. Predictions: official Twitch ones (Affiliate and Partner).
- Goals, subathon timer, session recap, hype train display.

## Overlays (OBS browser sources)

- 20 sources on a local gateway: alerts, Hype Train, chat, song queue, community, channel points, session recap, shoutout, outgoing raid, ad break, stream info, clip replay, subathon, goals, polls and predictions, emote gigantify, Ko-fi, audio visualizer, music and TTS audio.
- 7 themes (neon, soft, retro, glass, minimal, broadcast, seasonal) plus extra looks for single overlays, accent color, scale, position, season and duration. A live gallery shows every theme with sample data.
- Every overlay with a picture has a **Send test alert** button that shows sample data in OBS. Overlays fed by live values (goals, subathon, poll, recap, stream info, chat, song queue and more) show your real values again after 12 seconds. Music and audio player have no picture, test them with the soundboard and text-to-speech.
- Alerts for follow, sub, resub, gift, bits, raid, channel points, hype train, ad break and shield mode, each with text, sound, image, a WebM video (optionally without the card), duration and its own accent color. You can pause, skip the current alert or clear the queue while streaming.
- One click creates and updates the OBS sources.

## Statistics

- A Statistics page lists your streams with duration, peak and average viewers, new followers, subs, bits and raids, with a viewer curve and top commands and rewards per stream. Totals for 7 days, 30 days or everything stored.
- Only real stored data: viewer counts are measured once per minute while a stream runs (older streams have none and say so). History follows your retention setting.

## Sound

- Soundboard with categories, per-sound volume and channel point links.
- Text-to-speech: system voice (`espeak-ng`), ElevenLabs, Piper and web voices; chat, bits, re-subs and channel points can trigger it. On Windows the web voices are the default (the voices of Windows); they play through the PC sound, not through the OBS source.
- Song requests from YouTube with an approval queue, played through an OBS source on its own audio track.
- On Linux with COSMIC, you can separately install the [Chromium integration](../integrations/chromium-music/README.md) to play requests through desktop audio. The updated helper waits up to two minutes when it detects an ad. After a blocked start, pressing Play starts a fresh attempt.

## Devices and integrations

- OBS via obs-websocket 5: connect, scenes, replay buffer, stats, create sources.
- Stream Deck and OpenDeck plugin: clip, marker, shoutout, sound, scene.
- Elgato Key Light and Ulanzi TC001/TC53 over the local network.
- Discord webhook for go-live and giveaway events.
- Phone remote on your home network: pair with a QR code, then trigger sounds, clips and markers from the phone. Off by default and after every app start; private addresses only, one-time pairing code, signed-out devices at any time, a log of every command. The connection is not encrypted: use it only on your own, trusted home network, not in public or shared networks (hotel, event, office).

## Creator shortcuts

- Optional dashboard widget under **Manage widgets**. Add and reorder targets under **Settings → Local Control & Devices → Creator shortcuts**.
- Presets for Discord, Instagram, X/Twitter, Twitch Stream Manager and YouTube Studio. Add your own HTTPS links and locally selected apps. Post or upload on the site that opens.
- The app offers detected Discord and browser installations. Use the file picker to select another program. Web targets can inherit your preferred browser or use a different one. If the selected browser is unavailable, the target stays closed.
- Entries and approved programs stay on this installation. Verify app detection, launch, browser choice and missing-file handling separately on each platform. The [rehearsal checklist](GENERALPROBE_CHECKLISTE.md) tracks these checks separately from the live stream.

## Privacy and safety

- Local-first: no cloud account, no telemetry.
- Logins can be protected with an app password (Argon2id and AES-256-GCM). Data folders and the database use private file permissions on Linux.
- Overlay URLs carry a per-source token; the gateway only listens on `127.0.0.1`, checks the host header and rate-limits wrong tokens.
- Backups, with logins only when you set a password of 12 or more characters.
- DE and EN interface, light and dark mode, keyboard and screen reader friendly.
- Keyboard shortcuts and a command palette (**Ctrl/Cmd+K**): jump to any page or settings section, switch theme or streamer mode, and run an enabled Action. Press **?** for the list.

## Not yet

- From alpha.8, the bot checks GitHub at startup after setup. In Settings → Support & About you can disable startup checks or alpha releases independently and check manually. AppImage and Windows Portable install signed updates after confirmation and restart. Debian packages require a manual update.
- For Windows there is a portable folder without installer (all data in its `data` subfolder), tested on Windows 11 in a virtual machine (including a real OBS 33), not yet with Twitch or a Stream Deck there. Autostart is optional (Settings, Appearance) and follows the folder when you move it; the portable version does not update itself. macOS is not supported yet.
- No scripting or web-request variables. Actions have no branches or loops and no graphical flow editor.
- YouTube is locked in this alpha ("Coming later"): you can not connect it in the setup wizard or under Accounts & platforms, and YouTube live chat does not start. The focus is on Twitch first. Song requests via YouTube links remain available. YouTube may require sign-in for playback.
- Custom cloud addresses are blocked by the app's security policy; the optional server edition does not exist yet, so Cloud sync has nothing to talk to.
- Ko-fi events can not arrive yet (the app has no webhook receiver); the Ko-fi overlay only shows your widget.
- Stream Deck keys are confirmed through OpenDeck on Linux, not with Elgato's own software. The Elgato Key Light was tested with the real device on Linux.
- OBS on another PC is not supported (localhost only).
