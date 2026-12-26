"""One bounded AT-SPI snapshot of newly opened Chromium app windows."""

import json
import sys
from itertools import islice
from urllib.parse import parse_qs, urlsplit

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib


def frames():
    for app in Atspi.get_desktop(0):
        if app.get_name() == "Ungoogled Chromium":
            for frame in app:
                if frame and frame.get_role_name() == "frame":
                    yield f"{frame.get_process_id()}:{frame.path}", frame


def walk(root, depth=0):
    yield root
    if depth < 36 and root.get_role_name() != "document web":
        for child in root:
            if child:
                yield from walk(child, depth + 1)


def matches(uri, video):
    url = urlsplit(uri)
    return (
        url.scheme == "https"
        and url.netloc == "www.youtube.com"
        and url.path == "/watch"
        and parse_qs(url.query).get("v") == [video]
    )


def classes(node):
    return node.get_attributes().get("class", "").split()


def can_start(css, label):
    # Chromium can report playing-mode AND unstarted-mode when autoplay
    # requires a gesture. Only the explicit Play action is safe here.
    return (
        "unstarted-mode" in css
        and not {"ad-showing", "ad-interrupting"}.intersection(css)
        and label in ("Wiedergeben (k)", "Wiedergeben", "Play (k)", "Play")
    )


def try_play(frame, video):
    doc = next(
        (
            node
            for node in islice(walk(frame), 350)
            if node.get_role_name() == "document web"
        ),
        None,
    )
    if not doc or not matches(
        Atspi.Document.get_document_attributes(doc).get("URI", ""), video
    ):
        return "waiting"
    for child in doc:
        if not child:
            continue
        for player in islice(walk(child), 400):
            if "html5-video-player" not in classes(player):
                continue
            if {"ad-showing", "ad-interrupting"}.intersection(classes(player)):
                return "advert"
            for button in islice(walk(player), 220):
                if "ytp-play-button" not in classes(button):
                    continue
                states = button.get_state_set()
                if (
                    button.get_role_name() == "button"
                    and can_start(classes(player), button.get_name())
                    and states.contains(Atspi.StateType.SHOWING)
                    and states.contains(Atspi.StateType.ENABLED)
                    and button.get_action_name(0) == "press"
                    and button.do_action(0)
                ):
                    return "pressed"
                return "waiting"
            return "waiting"
    return "waiting"


def main(args):
    current = dict(frames())
    if not args:
        return json.dumps(list(current))
    video, old = args
    fresh = current.keys() - set(json.loads(old))
    if len(fresh) != 1:
        return "waiting"
    return try_play(current[fresh.pop()], video)


if __name__ == "__main__":
    try:
        print(main(sys.argv[1:]))
    except (GLib.Error, AttributeError, IndexError, ValueError):
        sys.exit(1)
