# Development

Everything you need to build, run and verify CactusStreamBot V3 from source.
Back to the [README](../README.md).

## Repository layout

```
packages/contracts   types + constants (frozen contracts between UI, core and Rust)
packages/core        pure logic with Vitest tests (commands, moderation, escalation, templates, TTS policy)
src/                 desktop UI (React 19, Vite 8, Tailwind 4, Radix, Zustand)
src-tauri/           Rust: IPC commands, security vault, backup, TTS, overlay gateway (axum),
                     device proxy, OAuth, sound import, SQLite migrations 001-007, overlay assets
integrations/        Stream Deck / OpenDeck plugin (Node)
scripts/             checks: i18n parity, package boundary, version coherence, WCAG contrast,
                     unused i18n keys
tools/readme-media/  screenshot tooling for the README (not part of the app)
docs/                guides, conventions, architecture, security
```

Details: [Architecture](ARCHITECTURE.md) · binding rules: [Conventions](CONVENTIONS.md) · [Security](SECURITY.md) · [Platform parity](PARITY.md).

## Prerequisites

- **Node.js >= 22.22** and npm (workspaces: `packages/*`, `integrations/*`)
- **Rust >= 1.95** with `rustfmt` and `clippy`
- **Linux:** WebKitGTK 4.1 and the usual Tauri system libraries

  ```sh
  sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev libxdo-dev libssl-dev librsvg2-dev
  sudo apt install espeak-ng        # only for the local text-to-speech voice
  ```

- **Windows:** WebView2 (part of Windows 11) and, for local TTS, `espeak-ng` in `PATH`

## Run and build

```sh
npm ci
npm run tauri dev                                   # desktop app with live reload
npm run tauri -- build --bundles deb --no-sign -- --locked   # Linux package (use nsis on Windows)
```

The Vite dev server (`npm run dev`) listens on port 1420; the overlay gateway binds `127.0.0.1:18455` and up.
Logs: set `RUST_LOG=info` before `npm run tauri dev`; log files live in the app's log folder.

## Commands

| Command | Purpose |
|---|---|
| `npm run typecheck` | `tsc --noEmit` (strict, `noUncheckedIndexedAccess`) |
| `npm test` | Vitest: core, contracts and the whole UI (services, hooks, stores, components) |
| `npm run check` | i18n parity DE/EN, package boundary, version coherence |
| `npm run verify:js` | typecheck + tests + checks + production build + Stream Deck plugin |
| `npm run verify:rust` | `cargo fmt --check` + `clippy -D warnings` + `cargo test` |
| `npm run verify:all` | the full chain |
| `npm run audit:dead` | unused files, exports, dependencies (knip) and unused i18n keys |
| `npm run audit:contrast` | WCAG contrast audit of the design tokens |

## Screenshots for the README

The images in `docs/media/` come from the real UI running in a browser with invented sample data
(`tools/readme-media/`). They never touch your own profile.

```sh
npm run dev                                         # terminal 1
cd tools/readme-media && npm install                # once
node capture.mjs --out /tmp/shots                   # terminal 2: all pages, DE/EN, dark/light
node capture-overlays.mjs --out /tmp/overlays && ./compose-overlays.sh /tmp/overlays /tmp/overlays/final
./finalize.sh /tmp/shots /tmp/overlays ../../docs/media
```

`CHROMIUM_PATH` points the tool at a specific Chromium if the Playwright cache does not match.

## Releases and updates (Linux)

Releases are built locally, not by GitHub Actions. `npm run release:linux` checks that the working tree is clean and
that `package.json`, `Cargo.toml` and `tauri.conf.json` carry the same version, runs `verify:all`, builds a `.deb` and a
`.AppImage`, signs the AppImage for the updater and writes `release/<version>/` with `SHA256SUMS` and `latest.json`. It prints
the `gh release create` command but never runs it.

The AppImage bundles the GStreamer plugins (`bundleMediaFramework`), otherwise its web view cannot play any sound or video. Building it
needs `patchelf` (`sudo apt install patchelf`). After a build, check that `new Audio().canPlayType("audio/mpeg")` is not empty in the AppImage.

One-time setup (yours, not the repository's):

```sh
npx tauri signer generate -w ~/.tauri/cactusstreambot-updater.key   # choose your own password
```

- Keep the **private key and its password** outside the repository (password manager or backup). If it is lost, installed
  apps can never be updated again.
- Paste the **public key** (the content of the `.key.pub` file) into `src-tauri/tauri.conf.json` as
  `plugins.updater.pubkey`, together with the endpoint and the anti-downgrade switch:

  ```json
  "plugins": {
    "updater": {
      "pubkey": "<content of the .key.pub file>",
      "endpoints": ["https://github.com/Avacon00/CactusStreamBot-V3/releases/latest/download/latest.json"],
      "requireSignedVersion": true
    }
  }
  ```

  Without this section the app starts normally and the update card says that update checking is not set up.

To release:

1. Raise the version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, commit.
2. `export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/cactusstreambot-updater.key)"` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
3. `npm run release:linux -- --windows-portable` (requires cargo-xwin and zip), check the files in `release/<version>/`, then run the printed `gh release create ...` command.

`npm run release:linux -- --test-key` does a dry run with a throwaway key into `release-test/`; nothing from it can be
published. Use the Windows flag for every release offering portable updates. It builds the ZIP, signs it with the version and adds the windows-x86_64-portable entry alongside linux-x86_64 in latest.json. The updater selects the highest eligible semantic version from the latest 100 public GitHub releases, checks the tag-specific manifest, the signed version and the asset SHA-256 digest. The signature covers the ZIP, not the Windows executable via Authenticode.

Updates require confirmation and a successful standard backup (without credentials). Detected streams and unsaved edits block installation. On Linux Tauri restores the old AppImage on write failure. Windows PowerShell stages the archive, waits for exit, replaces only application files and keeps the previous files in .update-*/previous. A failed swap or early nonzero exit triggers a rollback. This does not roll back database migrations.

## Portable version (Windows)

There is no Windows installer, only a folder to extract and run. `npm run portable:build` builds it into
`dist-portable/CactusStreamBot`; `npm run portable:smoke` starts a copy twice, moves it in between and checks that
all data stays in its `data` folder. Both also run on Linux, which is enough to try changes to this mode.
A Windows version can be built on Linux with [cargo-xwin](https://github.com/rust-cross/cargo-xwin) (it downloads
Microsoft's build files, whose license you accept by using it):
`npm run portable:build -- --target x86_64-pc-windows-msvc --runner cargo-xwin`.

`src-tauri/tauri.portable.conf.json` sets `app.appDirectoriesOverride` to `./data`, so database, media, backups, logs
and WebView storage live next to the program. What differs beyond that is in `src-tauri/src/portable.rs`: an
autostart entry that is rewritten with the current path on every start (so it follows a moved folder), no self-update,
refusal to run from inside the ZIP, and stored file paths follow a moved folder.
The build uses its own target directory (`src-tauri/target/portable`): a portable binary in `target/release` would
make an installation that points there start like new.

## Continuous integration

`.github/workflows/verify.yml` runs the checks on Linux and builds a DEB for every pull request that changes more
than documentation. Nothing runs after a merge. Windows (checks, portable build and its start test) only runs when
started by hand under Actions -> Verify desktop app -> Run workflow, and then without the Linux job, to save minutes;
there is no macOS job. After a successful Windows run, download `CactusStreamBot-windows-portable` from the workflow
run's **Artifacts** section. The program is unsigned and intended for manual Windows acceptance testing.

## Origin

V3 is a ground-up rebuild after the original CactusStreamBot 1.1.4.
Fonts: Geist and Fredoka, bundled locally under their OFL licenses (`public/licenses/`).
