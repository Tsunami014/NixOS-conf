"""theme-gen: derive a colour scheme from ~/Pictures/currentBg.jpg and write config for each palette.

All the colour logic lives in themelib.py; this script just reads the wallpaper, builds every
palette and writes the results.

Palettes come from palettes.toml next to this script if it exists, otherwise palettes.default.toml.
"""
import json
import os

from lib import (
    PALETTE_KEYS, STATE_DIR, TEMPLATES, TEMPLATES_DIR,
    analyse_wallpaper,
    build,
    load_palettes,
    render
)


def main():
    palettes = load_palettes()
    hue, vivid = analyse_wallpaper()
    index = []
    for n, meta in palettes.items():
        pal = build(meta, hue, vivid)
        index.append({"name": meta.name, "button": pal[meta.button]})
        out = os.path.join(STATE_DIR, f"v{n}")
        os.makedirs(out, exist_ok=True)
        with open(os.path.join(out, "palette.json"), "w") as f:
            json.dump({"variant": n, "count": len(palettes), "name": meta.name,
                       "button": pal[meta.button], "lighten": meta.lighten,
                       **{k: pal[k] for k in PALETTE_KEYS}}, f, indent=2)
        for name in TEMPLATES:
            with open(os.path.join(TEMPLATES_DIR, name)) as f:
                text = f.read()
            with open(os.path.join(out, name), "w") as f:
                f.write(render(text, pal))
    with open(os.path.join(STATE_DIR, "palettes.json"), "w") as f:
        json.dump({"palettes": index}, f, indent=2)
    print(f"wallpaper hue {hue:.0f} deg, vividness {vivid:.3f}")


if __name__ == "__main__":
    main()
