CactusStreamBot - portable version (no installation)

HOW TO
1. Extract the whole ZIP (right click -> "Extract All"), for example into "Documents".
2. Start CactusStreamBot.exe. On the first start the setup wizard opens.
   If Windows warns ("Windows protected your PC"): "More info" -> "Run anyway". The program is not signed.

REQUIREMENT
Microsoft Edge WebView2. Already present on Windows 11 and most Windows 10 PCs.
If missing: https://developer.microsoft.com/microsoft-edge/webview2/

YOUR DATA
Everything lives in the "data" folder next to the program: settings, logins, commands, sounds, backups
and logs. Move the folder and everything moves with it.

IMPORTANT: never hand the folder on together with "data", it contains your logins.
Protect them with an app password inside the app.

NEW VERSION
From alpha.8, the bot checks GitHub at startup after setup. In Settings → Support & About you can disable startup checks or alpha releases independently and check manually. AppImage and Windows Portable install signed updates after confirmation and restart. Debian packages require a manual update.
Manual update: Quit the app and extract the new ZIP over the old folder. "data" is kept.

REMOVE
Turn off autostart in the app first (if you used it), then delete the folder.

GOOD TO KNOW
- Run only one CactusStreamBot at a time. A second start only brings the running window to the front.
- Autostart is optional (Settings, Appearance). The entry points to this folder and is updated on every
  start. Turn it off before you delete the folder.
- Text to speech uses the Windows voices by default. They play through the PC sound, not through
  the OBS source "Cactus".
- The Stream Deck plugin is in the "streamdeck" folder; the app explains the steps under Settings.
