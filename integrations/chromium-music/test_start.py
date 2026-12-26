import unittest
from unittest.mock import patch

import bridge
import youtube_start as yt


class StartupTests(unittest.TestCase):
    def test_exact_url(self):
        video = "K4DyBUG242c"
        url = "https://www.youtube.com/watch?v=" + video
        self.assertTrue(yt.matches(url, video))
        for other in (
            url + "x",
            url + "&v=another",
            url.replace(".com", ".com.example"),
        ):
            self.assertFalse(yt.matches(other, video))

    def test_button(self):
        for mode in ("paused-mode", "playing-mode"):
            css = {mode, "unstarted-mode"}
            self.assertTrue(yt.can_start(css, "Wiedergeben (k)"))
            self.assertTrue(yt.can_start(css, "Play (k)"))
            self.assertFalse(yt.can_start(css, "Pause (k)"))
            self.assertFalse(yt.can_start(css | {"ad-showing"}, "Play"))
            self.assertFalse(yt.can_start(css | {"ad-interrupting"}, "Play"))
            self.assertFalse(yt.can_start({mode}, "Play"))

    @patch.object(yt, "try_play")
    @patch.object(yt, "frames")
    def test_only_one_new_window(self, frames, play):
        for names in (["old"], ["old", "a", "b"]):
            frames.return_value = [(name, name) for name in names]
            yt.main(["vid", '["old"]'])
        play.assert_not_called()
        frames.return_value = [("old", "old"), ("new", "player")]
        yt.main(["vid", '["old"]'])
        play.assert_called_once_with("player", "vid")

    @patch.object(bridge, "windows", return_value={"new"})
    @patch.object(bridge, "media", return_value=[])
    @patch.object(bridge, "accessibility", return_value="pressed")
    def test_no_session_after_ad(self, press, media, windows):
        out = bridge.Output()
        out.win = "new"
        out.video = "vid"
        out.old_frames = "[]"
        out.launched = True
        out.checked = out.start = out.next_check = bridge.time.monotonic() - 25
        out.start_attempts = 0
        out.tick({"playing": False})
        press.assert_not_called()
        out.tick({"playing": True})
        out.tick({"playing": True})
        press.assert_called_once_with("vid", "[]")
        out.next_check = 0
        out.started = True
        self.assertEqual(out.tick({"playing": False}), "paused")
        self.assertTrue(out.launched)
        press.assert_called_once()

    @patch.object(bridge, "windows", return_value={"new"})
    @patch.object(bridge, "media", return_value=[])
    @patch.object(bridge, "accessibility", return_value="advert")
    def test_ad_wait_is_bounded_and_negotiated(self, probe, media, windows):
        out = bridge.Output()
        out.req = "test"
        out.win = "new"
        out.video = "vid"
        out.old_frames = "[]"
        out.launched = True
        out.checked = out.start = out.next_check = bridge.time.monotonic() - 25
        out.start_attempts = 0
        data = {"requestId": "test", "playing": True}
        self.assertEqual(out.update(data)[0], "blocked")
        out.next_check = 0
        data["supportsAdWait"] = True
        self.assertEqual(out.update(data), ("buffering", {
            "requestId": "test", "reason": "chromium-ad-wait"
        }))
        self.assertEqual(out.update(dict(data, playing=False))[0], "paused")
        with patch.object(bridge.time, "monotonic", return_value=out.start + 121):
            self.assertEqual(out.update(data)[0], "blocked")
