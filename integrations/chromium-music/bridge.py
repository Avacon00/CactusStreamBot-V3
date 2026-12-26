"""Private, local V3 music output for Ungoogled Chromium on COSMIC."""

import json
import re
import secrets
import signal
import subprocess
import sys
import time
import unicodedata
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from mpris import GLib, call, iface, info, path, players

ROOT = Path(__file__).resolve().parent
BASE = "http://127.0.0.1:18455/api/"
SOURCE = "chromium-" + secrets.token_hex(12)


class LocalOnly(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


http = build_opener(ProxyHandler({}), LocalOnly())


def api(route, data=None):
    req = Request(
        BASE + route,
        data=json.dumps(data).encode() if data else None,
        headers={
            "Content-Type": "application/json",
            "X-Cactus-Token": (ROOT / "token").read_text().strip(),
        },
    )
    with http.open(req, timeout=1.5) as response:
        return json.load(response)


def report(state, **fields):
    api("control/music", dict(sourceId=SOURCE, report=state, **fields))


def run(*args):
    return subprocess.check_output(
        args, text=True, timeout=2, stderr=subprocess.DEVNULL
    )


def windows():
    return set(run(str(ROOT / "nativewin")).splitlines())


def clean(s):
    return "".join(
        x for x in unicodedata.normalize("NFKC", s).casefold() if x.isalnum()
    )


def media():
    for name in players():
        try:
            m = info(name)
            meta = m["Metadata"]
            yield name, meta, m
        except (KeyError, GLib.Error):
            continue


def audio():
    return {
        str(a["index"]): a
        for a in json.loads(run("pactl", "-f", "json", "list", "sink-inputs"))
        if a["properties"].get("application.name") == "Chromium"
        and a["properties"].get("application.process.binary") == "chrome"
        and len(a["volume"]) == 2
    }


def accessibility(*args):
    # A short-lived client sees fresh browser state and cannot stall the gateway.
    try:
        return run(sys.executable, str(ROOT / "youtube_start.py"), *args).strip()
    except (OSError, subprocess.SubprocessError):
        return ""


class Output:
    def __init__(self):
        self.req = None
        self.win = None
        self.terminal = None
        self.launched = False
        self.old = set()
        self.intent = None
        self.track = None
        self.audioid = None
        self.volume = None
        self.position = 0
        self.duration = 0
        self.started = False
        self.ad_grace_until = 0
        self.changed = None

    def discover(self):
        if not self.launched:
            return False
        now = windows()
        if self.win is None:
            fresh = now - self.old
            if len(fresh) == 1:
                self.win = fresh.pop()
        return self.win in now

    def close(self):
        if self.launched:
            for _ in range(12):
                if self.discover():
                    run(str(ROOT / "nativewin"), "close", self.win)
                    break
                if self.win:
                    break
                time.sleep(0.1)
            self.launched = False

    def finish(self, state):
        self.close()
        self.terminal = state
        return state

    def launch(self, d):
        video = d.get("videoId", "")
        if not re.fullmatch("[a-zA-Z0-9_-]{11}", video) or not clean(
            d.get("title", "")
        ):
            return self.finish("blocked")
        self.title = clean(d["title"])
        self.video = video
        self.old_frames = accessibility()
        self.start_attempts = 0
        self.next_check = time.monotonic() + 2
        self.old = windows()
        self.oldtracks = {(a, m.get("mpris:trackid")) for a, m, _ in media()}
        self.oldaudio = set(audio())
        self.start = time.monotonic()
        # Separate transient unit, so closing the bot can't kill unrelated tabs.
        run(
            "systemd-run",
            "--user",
            "--quiet",
            "--collect",
            "--unit=cactus-song-" + secrets.token_hex(6),
            "/usr/bin/flatpak",
            "run",
            "io.github.ungoogled_software.ungoogled_chromium",
            "--force-renderer-accessibility",
            "--app=https://www.youtube.com/watch?v=" + video,
            "--window-size=960,720",
        )
        self.launched = True
        self.intent = True
        return "buffering"

    def adjust(self, v):
        if self.volume == v and self.audioid is not None:
            return
        found = audio()
        choices = set(found) - self.oldaudio
        if self.audioid not in choices:
            if len(choices) != 1:
                return
            self.audioid = choices.pop()
        if found[self.audioid]["corked"]:
            return
        run("pactl", "set-sink-input-volume", self.audioid, str(v) + "%")
        self.volume = v

    def tick(self, d):
        want = d["playing"]
        if self.terminal:
            if self.terminal == "blocked" and want and self.intent is False:
                self.__init__()
                self.req = d["requestId"]
            else:
                self.intent = want
                return self.terminal
        if not self.launched:
            return self.launch(d) if want else "paused"
        now = time.monotonic()
        if not self.win or now - self.checked >= 1.2:
            self.checked = now
            if not self.discover() and (self.win or now - self.start > 7):
                return self.finish("blocked")
        if self.win:
            for name, meta, m in media():
                key = (name, meta.get("mpris:trackid"))
                if self.track is None:
                    if (
                        key in self.oldtracks
                        or clean(meta.get("xesam:title", "")) != self.title
                    ):
                        continue
                    self.track = key
                if key != self.track:
                    continue
                self.changed = None
                self.duration = meta.get("mpris:length", 0) / 1e6
                self.position = m.get("Position", 0) / 1e6
                active = m["PlaybackStatus"] == "Playing"
                if (
                    self.started
                    and self.duration > 0
                    and (
                        self.position >= self.duration
                        or (
                            not active and self.position >= self.duration - 0.8 and want
                        )
                    )
                ):
                    return self.finish("ended")
                if want != self.intent or (
                    not self.started
                    and want
                    and not active
                    and now - self.start > 3
                    and not getattr(self, "retried", False)
                ):
                    if active != want:
                        call(name, path, iface, "Play" if want else "Pause")
                    self.retried = True
                    self.intent = want
                    return "buffering"
                if active:
                    self.started = True
                    self.adjust(int(d["volume"]))
                    return "playing"
                if self.started or not want:
                    return "paused"
        if self.started:
            # Chromium can temporarily hand MPRIS to a different tab.
            # A paused request must keep its window until explicitly stopped.
            if not want:
                self.changed = None
                return "paused"
            if self.duration and self.position >= self.duration - 2:
                return self.finish("ended")
            if self.changed is None:
                self.changed = now
            if now - self.changed > 2:
                return self.finish("blocked")
        # Before the first play Chromium may not expose an MPRIS session.
        # Never toggle playback or undo a deliberate pause.
        if (
            self.win
            and self.old_frames
            and not self.started
            and want
            and self.track is None
            and self.start_attempts < 2
            and self.next_check <= now < self.start + 120
        ):
            result = accessibility(self.video, self.old_frames)
            self.next_check = time.monotonic() + 1
            # Older gateways have a 15s watchdog that would discard the song.
            if result in ("advert", "pressed") and d.get("supportsAdWait"):
                self.ad_grace_until = min(self.start + 120, time.monotonic() + 8)
            if result == "pressed":
                self.start_attempts += 1
                self.next_check += 3
                print("Chromium: YouTube-Wiedergabe gestartet (Play)", flush=True)
        if not self.started and not want:
            return "paused"
        if not self.started and now - self.start > 12 and now >= self.ad_grace_until:
            return "blocked"
        return "buffering"

    def update(self, d):
        req = d.get("requestId")
        if req != self.req:
            self.close()
            self.__init__()
            self.req = req
        if not req:
            return "ready", {}
        state = self.tick(d)
        fields = {"requestId": req}
        if self.duration:
            fields.update(durationSec=self.duration, positionSec=self.position)
        if self.volume is not None:
            fields["volume"] = self.volume
        if state == "buffering" and time.monotonic() < self.ad_grace_until:
            fields["reason"] = "chromium-ad-wait"
        if state == "blocked":
            fields["reason"] = "autoplay-blocked"
        return state, fields


def stop(*args):
    raise SystemExit


def main():
    signal.signal(signal.SIGTERM, stop)
    out = Output()
    previous = None
    failures = 0
    try:
        while True:
            try:
                d = api("state/music")["data"]
                if d.get("ownerSourceId") != SOURCE:
                    out.close()
                    out = Output()
                    report("ready")
                    continue
                state, fields = out.update(d)
                report(state, **fields)
                failures = 0
                if state != previous:
                    print("Chromium", state, flush=True)
                previous = state
                time.sleep(0.35 if out.req else 1.25)
            except (
                OSError,
                ValueError,
                KeyError,
                GLib.Error,
                subprocess.SubprocessError,
            ) as e:
                failures += 1
                if failures == 1:
                    print(
                        "Warte auf Musikverbindung",
                        type(e).__name__,
                        getattr(e, "code", ""),
                        flush=True,
                    )
                if (
                    failures >= 3
                    or isinstance(e, HTTPError)
                    and e.code in (401, 403, 409)
                ):
                    out.close()
                    out = Output()
                time.sleep(1.25 if failures < 5 else 4)
    finally:
        out.close()


if __name__ == "__main__":
    main()
