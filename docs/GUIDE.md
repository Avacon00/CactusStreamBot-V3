# Guide

Set up CactusStreamBot step by step. Every step has a short **one-step fix** if something does not work.
Back to the [README](../README.md) · Deutsch: [Anleitung](GUIDE.de.md) · Offline and interactive: [guide/index.html](guide/index.html)

**Your setup checklist**

- [ ] [1. Start the app](#1-start-the-app)
- [ ] [2. Connect Twitch](#2-connect-twitch)
- [ ] [3. Connect OBS](#3-connect-obs)
- [ ] [4. Add overlays to OBS](#4-add-overlays-to-obs)
- [ ] [5. Commands and timers](#5-commands-and-timers)
- [ ] [6. Protect your chat](#6-protect-your-chat)
- [ ] [7. Sound: soundboard, voice, songs](#7-sound-soundboard-voice-songs)
- [ ] [8. Stream Deck](#8-stream-deck-and-opendeck)
- [ ] [9. Backup and security](#9-backup-and-security)
- [ ] [Keyboard shortcuts](#keyboard-shortcuts)
- [ ] [Statistics](#statistics)

---

## 1. Start the app

The easy way: download the `.deb`, the `.AppImage` or the Windows ZIP from the [Releases page](https://github.com/Avacon00/CactusStreamBot-V3/releases) and start it (see the [README](../README.md#quick-start)). To build it yourself instead:

```sh
git clone https://github.com/Avacon00/CactusStreamBot-V3.git
cd CactusStreamBot-V3
npm ci
npm run tauri dev
```

The setup wizard opens on the first start. **Continue setup later** saves where you stopped; the dashboard brings you back.

<details>
<summary><b>It does not build or start</b></summary>

| What you see | One-step fix |
|---|---|
| `cargo` or `tauri dev` fails on Linux with a missing library | `sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev libxdo-dev libssl-dev librsvg2-dev` |
| `npm ci` complains about the Node version | Install Node.js 22.22 or newer |
| Rust is too old | `rustup update` (needs 1.95 or newer) |
| Window opens but is white | Look at the terminal output; start with `RUST_LOG=info npm run tauri dev` and open the log folder with **Open** next to *Logs* under *Settings, Support & about* |

</details>

---

## 2. Connect Twitch

You have two ways. Pick one.

**A. Device code (simplest).** In the wizard choose *Twitch*, press **Request device code**, open the shown page, enter the code and approve.

**B. Token import.** Create a token at [twitchtokengenerator.com](https://twitchtokengenerator.com), then open *Settings, Accounts & platforms, Manual token import* and paste access token, refresh token and (optional) client ID. Under **Where did you create the token?** choose *twitchtokengenerator.com* (the refresh token is sent to their service for renewal) or *Own Twitch app* (renewed directly with Twitch). Press **Verify token & connect**. The app finds your channel by itself.

Tokens from the generator last about four hours. The app renews them in the background; the token pill on the dashboard shows the time left.

<details>
<summary><b>Scopes you need</b></summary>

For chat, commands and moderation the default scopes are enough. Add these when you want the matching feature:

| Feature | Scope |
|---|---|
| `!followage` | `moderator:read:followers` |
| Official Twitch polls | `channel:manage:polls` |
| Official Twitch predictions | `channel:manage:predictions` |
| Slash commands for roles, ads, warnings, monitoring, colour, whispers, blocking, pinning | `channel:manage:moderators`, `channel:manage:vips`, `channel:edit:commercial`, `moderator:manage:warnings`, `moderator:manage:suspicious_users`, `user:manage:chat_color`, `user:manage:whispers`, `user:manage:blocked_users`, `user:write:chat` |

When a scope is missing, the matching event shows as *degraded* instead of failing silently.
</details>

<details>
<summary><b>Twitch does not connect</b></summary>

| What you see | One-step fix |
|---|---|
| "Twitch chat login failed" | The token is wrong or expired. Create a new one and import it again |
| Chat works but alerts never arrive | A scope is missing. Create a new token with all scopes from the table above |
| Two bots answer in chat | Close the old CactusStreamBot (V2) before using V3 |
| "No refresh token stored" in the token pill tooltip | Import the token again and paste the **refresh token** as well |

</details>

---

## 3. Connect OBS

1. In OBS open *Tools, WebSocket Server Settings* and enable the server (default port `4455`, a password is optional).
2. In CactusStreamBot open *Settings, OBS*, use host `127.0.0.1`, port `4455`, enter the password if you set one, then press **Connect to OBS now**.
3. Turn on **Connect to OBS at startup** if you like. The app retries every 45 seconds when OBS is not open yet.

<details>
<summary><b>OBS does not connect</b></summary>

| What you see | One-step fix |
|---|---|
| Connection refused | Is OBS running and is the WebSocket server enabled? Version 28 or newer is required |
| It works with `127.0.0.1` but not with `localhost` or an IP in your network | Use exactly `127.0.0.1`. OBS on another PC is not supported yet |
| Wrong password | Copy the password from OBS and save it again under *Settings, OBS* |
| "create a scene in OBS first" | Create at least one scene in OBS |

</details>

---

## 4. Add overlays to OBS

**Paused alerts:** the overlay keeps at most 50 waiting alerts, dropping the oldest first. An alert that has waited more than 15 minutes is no longer shown.

**One click:** with OBS connected, open **Overlay**, choose a source and press **Set up in OBS**. The app creates or updates the browser source and leaves your scenes alone. A new source is only added to the active scene; copy it in OBS and use **Paste Reference** for other scenes.

**By hand:** open **Overlay**, choose a source, press **Copy OBS setup**, then in OBS add a *Browser Source* and paste name, size and URL.

Pick a look with **Change** next to *Theme* (seven themes, live previews), set accent color, scale, position and duration, and the URL updates by itself. Press **Design preview** to see it on a transparent background.

| For these sources | Also do this in OBS |
|---|---|
| Alerts, Music | Tick **Control audio via OBS** in the browser source properties |
| Music | Turn **Shutdown source when not visible** off, and keep the source off your VOD audio track (Advanced Audio Properties) |

<details>
<summary><b>An overlay stays empty</b></summary>

| What you see | One-step fix |
|---|---|
| Nothing appears in OBS | Is the gateway running? The Overlay page shows **Local gateway active** in the top right |
| OBS was already open when you started the app | Connect the app to OBS (or turn on **Connect to OBS at startup**). After about 20 seconds it reloads the empty sources itself |
| It worked, now it does not after a restart | Press **Set up in OBS** again. The app replaces outdated URLs and marks old links |
| You generated a new URL | Paste the new URL into the browser source. The old one stops working on purpose |
| No sound from alerts | Tick **Control audio via OBS** and check the OBS mixer |
| The preview is empty, but OBS works | The preview is off while *Streamer mode* is on. Turn it off in the sidebar |

</details>

---

## 5. Commands and timers

Open **Chat commands**, press **Create chat command**, give it a name (for example `discord`) and an answer. Use variables in the answer:

| Variable | Result |
|---|---|
| `{user}` | The viewer who wrote the command |
| `{touser}` | The first word after the command, otherwise the viewer |
| `{random}` | A number from 1 to 100 |
| `{followage}` | How long the viewer follows you |
| `{uptime}`, `{game}`, `{title}`, `{viewers}` | Live information about your stream |
| `{points}`, `{count}`, `{text}` | Points, usage counter, text after the command |

Ready to use: `!uptime`, `!followage`, `!lurk`, `!points`, `!top`, `!coinflip` and `!quote` (moderators add quotes with `!quote add <text>`). Timers post a command automatically; set the interval and a minimum number of chat messages so they never talk to an empty chat.

**Duels:** `!duel @name <stake>` challenges a person, who accepts with `!accept` within two minutes. Each person can have at most one open challenge and be challenged only once at a time; a second one never replaces the first. Points move only if both still hold the stake when it is accepted. The same goes for `!roulette`: you only win with points that are still there.

**Protection against chat spam:** all automatic replies share one send limit: at most 15 messages per 30 seconds, 75 with your channel account or a moderator account. Once it is reached the bot stays quiet for a moment and says so in the app's chat; what you type in the app yourself is always sent. The same refusal or usage hint is sent at most every 10 seconds.

Try a command safely first with the **Chat command simulator** on the same page. Nothing is sent.

**When a command fails:** for `!clip`, `!marker`, `!replay`, `!raid` and `!unraid` the chat only gets a short sentence. The app shows you the exact reason as a notification. After `!clip`, chat and overlay only show the public clip link, never the edit link.

### Actions: your own flows

Open **Actions** and press **New action**. Pick a **trigger** (a chat command such as `!death`, a Twitch event such as bits, a timer, or manual only), set conditions if you like, and add **steps**: chat message, sound, alert, OBS scene, voice, counter, wait, Discord message. Discord messages from the app notify nobody, even if viewer text contains `@everyone`.

If many viewers trigger at once, at most 10 runs wait per action and 40 in total. A run that has not started after two minutes expires. Both show up in the action log.

Example: trigger *chat command* `death`; steps *Change counter* `deaths` +1, then *Chat message* `Deaths today: {counter:deaths}`.

Press **Test** to run it for real (chat messages are sent). The **Log** shows each step and any error since app start. In the Stream Deck plugin, the **Action** key runs any action.

---

## 6. Protect your chat

Open **Moderation**. Switch on the filters you want: words, links, caps, repeated messages, emote spam, symbols and message length. Add your own rules under **Custom rules**.

**Escalation ladder:** open the *Escalation* card and switch it on. Each violation within the reset time moves a viewer one step up: delete the message, then a 1 minute, 10 minute and 1 hour timeout. A rule that bans is never weakened.

**Link filter:** it detects addresses with and without `http://`, for example `www.example.org` or `example.com/page`. Without `www.` or `/` only common endings count, so typos such as "ok.so" pass. A rare ending without either therefore slips through. Entries in the allow and block list cover subdomains too.

**`!permit <name>`:** a moderator types it to let one viewer post links for a short time (default 60 seconds).

**Blocked means invisible:** a Twitch message that breaks a rule shows up neither in the app's chat feed nor in the overlay and triggers nothing, even if Twitch rejects the deletion. If Twitch or a moderator deletes a message later, it disappears too. YouTube messages are not filtered.

**GIFs in the chat widget:** GIFs that subscribers (Tier 2 and 3) send through Twitch's GIF keyboard show as images in the chat widget; the app loads them from GIPHY. If an image does not load, you see its title in brackets. Your caps, symbol, length and link filters and the bot protection ignore that title, your word list does not. The chat overlays in OBS still show the title only.

**Deleting in the chat widget:** the trash button only appears on messages Twitch lets you delete. Twitch does not let an app delete messages from the broadcaster or from moderators, nor the lines you or the bot just sent from the app (the app holds no Twitch message ID for them). Twitch also rejects messages older than 6 hours.

**Slash commands in the chat widget:** type `/` and a list with explanations appears. Pick with the arrow keys, accept with Tab or Enter and send with Enter. The app asks before `/clear`, `/ban`, `/raid`, `/mod` and `/commercial`.

| Area | Commands |
|---|---|
| Moderation | `/clear`, `/ban <name> [reason]`, `/timeout <name> [duration] [reason]`, `/unban`, `/untimeout`, `/warn <name> <reason>`, `/block`, `/unblock` |
| Monitoring | `/monitor`, `/restrict`, lift with `/unmonitor` or `/unrestrict` |
| Announcing and pinning | `/announce <text>` with its colour variants, `/pin <text>` (20 minutes), `/unpin` |
| Chat modes | `/slow [seconds]`, `/followers [minimum time]`, `/subscribers`, `/emoteonly`, `/uniquechat`, each with `…off` to switch it off |
| Channel | `/shield`, `/shieldoff`, `/shoutout <channel>`, `/raid <channel>`, `/unraid`, `/commercial [seconds]`, `/marker [description]` |
| Roles | `/mod`, `/unmod`, `/mods`, `/vip`, `/unvip`, `/vips` |
| Your account | `/w <name> <text>`, `/color <colour>`, `/me <text>` |

Twitch no longer accepts such commands from chat, so the app runs them itself with your connected account.

- **Channel account only:** roles and ads. Raids and markers usually need it too.
- **Ads** only run while you are live, and only for Affiliates and Partners.
- **Whispers** require a verified phone number. Twitch does not report whether the message arrives.
- **Missing permissions:** the app names the permission the token lacks. Generate a new token under *Settings, Accounts*.

The app does not offer `/delete`, `/poll`, `/prediction`, `/usercard`, `/gift` or any 7TV command. An unknown or incomplete command is never written to chat.

**Local replays:** `!clip` only saves to your computer as well if you switch that on under *Settings, OBS*; by default only moderators may trigger it. All chat triggers together get at most one save per minute, and nothing is saved below 5 GB of free space.

Test a rule without risk: open **Test** on the Moderation page, type a message such as `https://twitch.tv/test` and see which rule would react. Nothing is sent to Twitch.

<details>
<summary><b>Moderation does not act</b></summary>

| What you see | One-step fix |
|---|---|
| A rule never reacts | Mods and the broadcaster are exempt. Test with a normal viewer account or use the Test tab |
| The log under **Log** shows failed actions | The token lacks moderation scopes. Create a new token with the moderation scopes |
| Too many deletions | Raise the limits, or switch the escalation ladder on so single slips stay mild |

</details>

---

## 7. Sound: soundboard, voice, songs

**Soundboard.** Add MP3, WAV or FLAC files, set the volume, and link a sound to a channel point reward. Files are copied into the app folder.

**Voice (text-to-speech).** Open *Settings, TTS*. Choose a provider: system voice (needs `espeak-ng`), ElevenLabs, Piper, or the web voices of your system. To send the voice to OBS, open the **Overlay** page and set up the **Cactus** audio source, then switch on OBS routing under *Settings, Audio*. Viewers use `!tts <text>`. Before speaking, the app checks the finished announcement against the current word rules. If a blocked word is part of the display name, or was added after the request was queued, nothing is read. A word that was already blocked is cut out of the message text as before. The character limit applies to the announcement including the name.

**Song requests.** Open *Settings, Song requests* and set playback to OBS. On the Overlay page set up the **Music** source. Viewers use `!sr <YouTube link>`. If OBS is closed, songs wait in the queue. The app checks one request per viewer at a time, and no more than five at once.

<details>
<summary><b>No sound</b></summary>

| What you see | One-step fix |
|---|---|
| The voice is silent on Linux | `sudo apt install espeak-ng` |
| "audio overlay pairing failed" | Start the gateway on the Overlay page and set up the audio source again |
| Web voices fail on the OBS route | Web voices cannot be sent to OBS. Choose another provider |
| Text is rejected | It is too long. The limit rejects text, it never cuts it |
| Music is on the VOD track | Move the Music source to its own audio track in Advanced Audio Properties |

</details>

---

## 8. Stream Deck and OpenDeck

```sh
npm run build --workspace=@cactus/streamdeck
```

1. Install the whole folder `integrations/streamdeck/com.cactusstreambot.deck.sdPlugin`. For OpenDeck on Linux link it: `ln -s "$PWD/integrations/streamdeck/com.cactusstreambot.deck.sdPlugin" ~/.config/opendeck/plugins/` and restart OpenDeck (it needs Node 20 or newer in its path).
2. In the app open *Settings, Local control & devices*, choose your deck and press **Pair now**.
3. Enter the shown code, including the port (for example `ABCD-EFGH:18455`), in the key's property inspector within five minutes.

Actions: clip, marker, shoutout, sound, scene and your own **Action** chains. The app and the deck software must run on the same PC.

### Phone remote

*Settings, Local control & devices, Phone remote* lets you trigger a sound, a clip or a marker from your phone on your home network.

1. Under **What the phone may do** switch on sounds and/or clips and markers (everything is off by default).
2. Check the address (the app suggests the one it found) and press **Turn on**.
3. Press **Pair a phone** and scan the QR code with the phone camera, or open the shown address and type the code.
4. Use **End** or **End all** to sign devices out, and **Turn off** when you are done.

The connection is **not encrypted**: use it only on your own Wi-Fi. It is off after every app start. Scenes and Actions cannot be started from the phone.

---

## 9. Backup and security

- *Settings, Backup* creates a backup. A backup with logins needs a password of at least 12 characters.
- *Settings, App security* sets an app password that encrypts your logins on disk. Without it they are stored in plain form (the files are private to your user).
- Only backups signed by this installation are restored in full. Backups without a signature or with an older one (including every backup made before the update of 27 November 2026) bring back content and appearance only: logins, channel, addresses, permissions and moderation rules stay as they are, and imported actions are switched off. Make a new backup after updating.

### Updates

After setup, the bot checks GitHub at startup. In Settings → Support & About you can disable startup checks and alpha releases independently or check manually. From alpha.11, both checks wait for you to unlock a password-protected vault. Choosing Later postpones the check until you unlock it.

When upgrading from alpha.8 through alpha.10, unlock the vault first. If the update dialog covers the password prompt, close it with the X, unlock and check again.

AppImage and Windows Portable install signed updates after confirmation and restart. Update Debian packages manually.

---

## Keyboard shortcuts

Press **Ctrl+K** (Cmd+K on Mac) anywhere to open the command palette. Type a page, a settings section or an Action name and press Enter. "Run action: ..." really runs that Action, and a message shows the result.

| Keys | What it does |
|---|---|
| **Ctrl/Cmd+K** | Command palette (also works while typing in a field) |
| **?** | Shortcut list (not while typing in a field) |
| **Ctrl/Cmd+1 to 9** | Open the pages in sidebar order |
| **Ctrl/Cmd+,** | Settings |
| **Ctrl/Cmd+Shift+T** | Switch light and dark |
| **Ctrl/Cmd+Shift+L** | Streamer mode on or off |

The shortcuts are off in the setup wizard and while another dialog is open.

---

## Statistics

Open **Statistics** (Ctrl/Cmd+6 with the default sidebar) to look back at your streams: duration, peak and average viewers, new followers, subs, bits and raids, with a viewer curve per stream and your most used commands and rewards. Pick 7 days, 30 days or everything stored.

- Viewer counts are measured once per minute while a stream runs. Streams from before this feature have no curve and say so.
- The history reaches back as far as *Settings, Security* allows (30, 90 or 180 days).
- "Viewers with the most points" ranks by loyalty points earned. Chat messages are not counted.

---

## Fix it in one step

| Problem | Fix |
|---|---|
| Nothing works after an update | Restart the app; press **Set up in OBS** again |
| Chat answers twice | Close the second bot or the second copy of the app |
| Overlay URL leaked | Press **Generate new URL** on that source and paste it into OBS |
| Need logs | *Settings, Support & about*, then **Open** next to *Logs* |

Still stuck? Open an issue on GitHub with the log excerpt (remove tokens first).
