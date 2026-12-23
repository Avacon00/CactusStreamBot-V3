from gi.repository import Gio, GLib

bus = Gio.bus_get_sync(Gio.BusType.SESSION)


def call(name, path, iface, method, args=None):
    return bus.call_sync(
        name, path, iface, method, args, None, Gio.DBusCallFlags.NONE, 1200, None
    ).unpack()


def players():
    return [
        x
        for x in call(
            "org.freedesktop.DBus",
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus",
            "ListNames",
        )[0]
        if x.startswith("org.mpris.MediaPlayer2.chromium.")
    ]


path = "/org/mpris/MediaPlayer2"
iface = "org.mpris.MediaPlayer2.Player"


def info(a):
    return call(
        a,
        path,
        "org.freedesktop.DBus.Properties",
        "GetAll",
        GLib.Variant("(s)", (iface,)),
    )[0]
