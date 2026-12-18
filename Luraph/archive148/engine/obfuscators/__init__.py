"""Minimal registry for the isolated Luraph v14.8 worker."""
from obfuscators.base import Obfuscator, Job  # noqa: F401
from obfuscators.luraph_v14_8 import LuraphV148
from obfuscators.generic import Generic

PLUGINS = [LuraphV148(), Generic()]
MIN_CONFIDENCE = 0.5


def by_name(name):
    for plugin in PLUGINS:
        if plugin.name == name:
            return plugin
    raise KeyError("unknown obfuscator %r" % name)


def scores(source):
    out = []
    for plugin in PLUGINS:
        try:
            confidence = plugin.detect(source)
        except Exception:  # keep detection fail-safe
            confidence = 0.0
        out.append((confidence, plugin))
    return sorted(out, key=lambda item: -item[0])


def detect(source):
    best = scores(source)[0]
    return (best[1], best[0]) if best[0] >= MIN_CONFIDENCE else (by_name(Generic.name), 0.0)
