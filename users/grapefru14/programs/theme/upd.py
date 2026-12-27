"""theme-gen: derive a colour scheme from ~/Pictures/currentBg.jpg and write config for each palette.

All the colour logic lives in lib.py; this script just reads the wallpaper, builds every
palette and writes the results.

Palettes come from extra/palettes.toml if it exists, otherwise extra/palettes.default.toml.
"""
import json
import sys
import os

from lib import (
    PALETTE_KEYS, STATE_DIR, TEMPLATES, TEMPLATES_DIR,
    analyse_wallpaper,
    background_stops,
    build,
    load_palettes,
    render
)
import themed


def write_atomic(path, text):
    """Write via a temp file so a reader (OBS) never sees a half-written file."""
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        f.write(text)
    os.replace(tmp, path)


def main():
    palettes = load_palettes()
    hue, vivid = analyse_wallpaper()
    index = []
    for n, meta in palettes.items():
        pal = build(meta, hue, vivid)
        bg = background_stops(meta, pal)
        colours = {**pal, "background": ", ".join(bg)}
        index.append({"name": meta.name, "button": pal[meta.button], "background": bg})
        out = os.path.join(STATE_DIR, f"v{n}")
        os.makedirs(out, exist_ok=True)
        write_atomic(os.path.join(out, "palette.json"), json.dumps(
            {"variant": n, "count": len(palettes), "name": meta.name, "shortName": meta.shortName,
             "layout": meta.layout, "button": pal[meta.button], "background": bg, "lighten": meta.lighten,
             **{k: pal[k] for k in PALETTE_KEYS}}, indent=2))

        # Templates
        for name in TEMPLATES:
            with open(os.path.join(TEMPLATES_DIR, name)) as f:
                write_atomic(os.path.join(out, name), render(f.read(), colours))
        # Niri animation template
        if not meta.animation:
            write_atomic(os.path.join(out, "nirianim.kdl"), "")
        else:
            with open(os.path.join(TEMPLATES_DIR, "nirianims", meta.animation+".kdl")) as f:
                write_atomic(os.path.join(out, "nirianim.kdl"), f.read())


    write_atomic(os.path.join(STATE_DIR, "palettes.json"), json.dumps({"palettes": index}, indent=2))
    print(f"wallpaper hue {hue:.0f} deg, vividness {vivid:.3f}")
    if '--no-daemon-pub' not in sys.argv:
        themed.publish("theme", "changed")


if __name__ == "__main__":
    main()
