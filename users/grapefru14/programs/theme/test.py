import argparse
import os
import random
import re
import select
import shutil
import sys
import termios
import time
import tty
from dataclasses import dataclass

from lib import (
    DEFAULT_PALETTES, FALLBACK_HUE, HUES, PERSONAL_PALETTES,
    build,
    parse_palettes
)

BLACK, WHITE = "#000000", "#ffffff"
RESET = "\x1b[0m"
POLL = 0.2  # seconds between checks of the palettes file / terminal size
ACCENTS = list(HUES)
DEFAULT_VIVID = 0.10
MAX_VIVID = 0.30

# ANSI slot -> role. "white" is shown as muted1 and bright white as br_fg; adjust to match your alacritty template.
ANSI_NORMAL = ["black", "red", "green", "yellow", "blue", "purple", "cyan", "muted1"]
ANSI_BRIGHT = ["br_black", "br_red", "br_green", "br_yellow", "br_blue", "br_purple", "br_cyan", "br_fg"]

# ------------------------------------------------------------------ colour helpers


def rgb(hexcol):
    h = hexcol.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def luminance(hexcol):
    def lin(c):
        c /= 255.0
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = (lin(c) for c in rgb(hexcol))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a, b):
    """WCAG contrast ratio between two hex colours."""
    la, lb = sorted((luminance(a), luminance(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


# ------------------------------------------------------------------ drawing primitives
# A "line" is a list of segments (text, fg, bg, bold). Every line is padded to the full terminal width
# with white-on-black, so no cell on screen ever shows the terminal's own colours.


def T(text, fg=WHITE, bg=BLACK, bold=False):
    return (text, fg, bg, bold)


def sgr(fg, bg, bold=False):
    r, g, b = rgb(fg)
    R, G, B = rgb(bg)
    return f"\x1b[0{';1' if bold else ''};38;2;{r};{g};{b};48;2;{R};{G};{B}m"


def render_row(segs, width):
    out, used = [], 0
    for text, fg, bg, bold in segs:
        if used >= width:
            break
        text = text[:width - used]
        if text:
            out.append(sgr(fg, bg, bold) + text)
            used += len(text)
    out.append(sgr(WHITE, BLACK) + " " * (width - used) + RESET)
    return "".join(out)


def pad_line(line, width):
    used = sum(len(seg[0]) for seg in line)
    return line + [T(" " * (width - used))] if used < width else line


# ------------------------------------------------------------------ the mock terminal

MOCK_W = 56

MOCK_ROWS = {
    "prompt": ([("~/src/theme", "blue"), (" on ", "muted2"), ("main", "purple"), (" ✔", "green")], "bg"),
    "ls": ([("src/", "blue"), ("  theme.py", "fg"), ("  run.sh", "green"), ("  bg.jpg", "purple"),
            ("  link", "cyan"), ("  a.tar.gz", "red")], "bg"),
    "ls_s": ([("src/", "blue"), ("  theme.py", "fg"), ("  run.sh", "green"), ("  bg.jpg", "purple"),
              ("  link", "cyan"), ("  a.gz", "red")], "bg"),
    "return_s": ([("    return ", "purple"), ("lch_to_hex", "blue"), ("(", "fg"), ("0.76", "orange"),
                  (", ", "fg"), ("'grey'", "green"), (")  ", "fg"), ("# sel", "muted1")], "bg3"),
    "comment": ([("# derive the colours", "muted2")], "bg"),
    "def": ([("def ", "purple"), ("build", "blue"), ("(", "fg"), ("pal", "orange"), (", hue):", "fg")], "bg"),
    "return": ([("    return ", "purple"), ("lch_to_hex", "blue"), ("(", "fg"), ("0.76", "orange"),
                (", ", "fg"), ("'grey'", "green"), (")  ", "fg"), ("# selected", "muted1")], "bg3"),
    "diff-": ([("- ", "red"), ("old_value = 1", "red")], "bg"),
    "diff+": ([("+ ", "green"), ("new_value = 2", "green")], "bg"),
    "error": ([("error: ", "red"), ("something went wrong", "fg")], "bg"),
    "warn": ([("warning: ", "yellow"), ("check this value", "fg")], "bg"),
    "info": ([("info: ", "cyan"), ("using ", "fg"), ("tertiary", "tertiary"), (" and ", "fg"),
              ("secondary", "secondary")], "bg"),
    "diag": ([("error: ", "red"), ("failed", "fg"), ("  warning: ", "yellow"), ("check", "fg"),
              ("  info: ", "cyan"), ("ok", "fg")], "bg"),
}
# (rows, width) from largest to smallest. The grid picks the biggest one that lets every palette fit on screen;
# the narrow ones also fit more columns side by side.
TIERS = [
    (["prompt", "ls", "comment", "def", "return", "diff-", "diff+", "error", "warn", "info"], MOCK_W),
    (["prompt", "ls", "def", "return", "error", "warn", "info"], MOCK_W),
    (["prompt", "ls_s", "def", "return_s", "error", "warn", "info"], 46),
    (["prompt", "ls_s", "return_s", "diag"], 46),
    (["return_s", "diag"], 46),
]


def mock_terminal(p, tier=0):
    """A fake shell + code session painted with the palette: TIERS[tier] rows plus a status bar."""
    row_keys, width = TIERS[tier]
    lines = []
    for key in row_keys:
        segs, base = MOCK_ROWS[key]
        used = sum(len(t) for t, _ in segs) + 1
        line = [T(" ", p["fg"], p[base])] + [T(t, p[c], p[base]) for t, c in segs]
        line.append(T(" " * max(0, width - used), p["fg"], p[base]))
        lines.append(line)
    badge, rest = " NORMAL ", " theme.py  utf-8  ln 42, col 7"
    lines.append([T(badge, p["bg"], p["primary"]), T(rest.ljust(width - len(badge)), p["fg"], p["bg2"])])
    return lines


# ------------------------------------------------------------------ views: f(state, width, avail_height) -> lines


def load_validated(path, hue, vivid):
    """Parse `path` and make sure every palette in it can actually be built. Raises on any problem."""
    palettes = parse_palettes(path)
    for meta in palettes.values():
        build(meta, hue, vivid)
    return palettes


def selected_palette(st):
    return build(st.palettes[st.current], st.hue, st.vivid)


def grid_lines(st, width, avail):
    """Every palette at once, as full mock terminals. Picks the biggest mock terminal size for which every
    palette fits (using as many columns as the width allows); if even the smallest doesn't fit, it scrolls
    with the selection."""
    gap = 2
    items = sorted(st.palettes.items())
    n = len(items)

    def layout(t):
        row_keys, w = TIERS[t]
        cols = min(n, max(1, (width - 2 + gap) // (w + gap)))
        return cols, -(-n // cols), len(row_keys) + 2, w  # columns, rows of cells, cell height (label + rows + bar), width

    tier = next((t for t in range(len(TIERS)) if layout(t)[1] * layout(t)[2] <= avail), None)
    notice, first = [], 0
    if tier is None:
        tier = len(TIERS) - 1
        cols, rows, cell_h, w = layout(tier)
        shown = max(1, (avail - 1) // cell_h)
        sel_row = sorted(st.palettes).index(st.current) // cols
        first = 0 if sel_row < shown else sel_row - shown + 1
        notice = [[T(f"  window too small for all {n} palettes (need {rows * cell_h} rows, have {avail}): "
                     f"showing palette rows {first + 1}-{first + shown} of {rows}", WHITE, BLACK, True)]]
    cols, rows, cell_h, w = layout(tier)
    if notice:
        rows = min(rows, first + shown)

    def cell(num, meta):
        label = f" {num} {meta.name} "
        head = [T(label, BLACK, WHITE, True) if num == st.current else T(label, WHITE, BLACK, True)]
        try:
            body = mock_terminal(build(meta, st.hue, st.vivid), tier)
        except Exception as e:
            body = [[T(f"! {type(e).__name__}: {e}", WHITE, BLACK, True)]]
        return [head] + body

    out = list(notice)
    for r in range(first, rows):
        group = [cell(num, meta) for num, meta in items[r * cols:(r + 1) * cols]]
        for li in range(max(len(c) for c in group)):
            line = [T("  ")]
            for c in group:
                line += pad_line(c[li] if li < len(c) else [], w) + [T(" " * gap)]
            out.append(line)
    return out


def swatch_block(p, roles, w=9):
    top, bot = [T("  ")], [T("  ")]
    for r in roles:
        c = p[r]
        ink = BLACK if contrast(c, BLACK) > contrast(c, WHITE) else WHITE
        top += [T(c.center(w), ink, c), T(" ")]
        bot += [T(r.ljust(w)), T(" ")]
    return [top, bot, []]


def ansi_lines(p):
    out = []
    for names in (ANSI_NORMAL, ANSI_BRIGHT):
        line = [T("  ")]
        for n in names:
            line += [T("    ", WHITE, p[n]), T(" ")]
        line.append(T("  "))
        line += [T(" Ab ", p[n], p["bg"]) for n in names]
        out.append(line)
    return out + [[]]


def detail_lines(st, width, avail):
    """The selected palette: swatches of every role, the ANSI 16 and one mock terminal."""
    p = selected_palette(st)
    return ([[]] + swatch_block(p, ["bg", "bg2", "bg3", "black", "muted2", "muted1", "fg"])
            + swatch_block(p, ACCENTS)
            + swatch_block(p, [f"br_{a}" for a in ACCENTS])
            + swatch_block(p, ["primary", "secondary", "tertiary", "grey"])
            + ansi_lines(p)
            + [[T("  ")] + line for line in mock_terminal(p, 0)])


def grade(c):
    return "AAA" if c >= 7 else "AA " if c >= 4.5 else "lg " if c >= 3 else "---"


def contrast_lines(st, width, avail):
    """Contrast of text and accent roles against bg and bg3; each name is drawn in its own colour."""
    p = selected_palette(st)
    lines = [[], [T(f"  {'on bg':<26}on bg3", WHITE, BLACK, True)]]
    for r in ["fg", "br_fg", "muted1", "muted2", *ACCENTS, "primary", "secondary", "tertiary"]:
        line = [T("  ")]
        for i, surf in enumerate(("bg", "bg3")):
            c = contrast(p[r], p[surf])
            line += [T(f" {r:<11} ", p[r], p[surf]), T(f" {c:5.1f} {grade(c)}")]
            if i == 0:
                line.append(T("   "))
        lines.append(line)
    lines += [[], [T("  AAA >= 7   AA >= 4.5   lg (large text only) >= 3   --- below 3")]]
    return lines


VIEWS = (("grid", grid_lines), ("detail", detail_lines), ("contrast", contrast_lines))

# ------------------------------------------------------------------ state


@dataclass
class State:
    palettes: dict
    current: int = 1
    hue: float = FALLBACK_HUE
    vivid: float = DEFAULT_VIVID
    view: int = 0
    status: str = ""
    status_is_error: bool = False
    prompt: "str | None" = None       # text being typed after pressing g, None when not typing

    def say(self, msg, error=False):
        self.status, self.status_is_error = " ".join(str(msg).split()), error

    # -- palettes
    def step_palette(self, d):
        keys = sorted(self.palettes)
        self.current = keys[(keys.index(self.current) + d) % len(keys)]

    def jump_palette(self, n):
        if n in self.palettes:
            self.current = n

    def reload_palettes(self, path):
        """Swap in the palettes from `path`, or change nothing at all (apart from the status line) if that fails."""
        name = os.path.basename(path)
        try:
            new = load_validated(path, self.hue, self.vivid)
        except Exception as e:
            self.say(f"ignored {name}, previous palettes kept: {type(e).__name__}: {e}", True)
            return False
        old_name = self.palettes[self.current].name
        self.palettes = new
        self.current = next((n for n, m in new.items() if m.name == old_name), min(self.current, len(new)))
        self.say(f"reloaded {name} ({len(new)} palettes) at {time.strftime('%H:%M:%S')}")
        return True

    # -- hue / vividness
    def nudge(self, dh=0.0, dv=0.0):
        self.hue = (self.hue + dh) % 360.0
        self.vivid = round(min(max(self.vivid + dv, 0.0), MAX_VIVID), 4)

    def randomize(self):
        self.hue = float(random.randrange(360))
        self.vivid = round(random.uniform(0.04, 0.16), 3)
        self.say(f"random: hue {self.hue:g}, vividness {self.vivid:g}")

    def apply_input(self, text):
        """'250' sets the hue, '250 0.12' (or '250, 0.12') sets hue and vividness."""
        toks = text.replace(",", " ").split()
        try:
            if not 1 <= len(toks) <= 2:
                raise ValueError("expected: hue [vividness]")
            hue = float(toks[0])
            vivid = float(toks[1]) if len(toks) == 2 else self.vivid
            if not 0.0 <= vivid <= MAX_VIVID:
                raise ValueError(f"vividness must be between 0 and {MAX_VIVID}")
        except ValueError as e:
            self.say(f"can't use {text!r}: {e}", True)
            return
        self.hue, self.vivid = hue % 360.0, vivid
        self.say(f"hue {self.hue:g}, vividness {self.vivid:g}")


def handle_prompt_key(st, key):
    if key == "enter":
        text, st.prompt = st.prompt, None
        st.apply_input(text)
    elif key == "esc":
        st.prompt = None
        st.say("cancelled")
    elif key == "backspace":
        st.prompt = st.prompt[:-1]
    elif len(key) == 1 and key in "0123456789.,- " and len(st.prompt) < 24:
        st.prompt += key
    else:
        return False
    return True


def handle_key(st, key):
    """Apply one key press to the state. Returns True if anything may have changed."""
    if st.prompt is not None:
        return handle_prompt_key(st, key)
    if key in ("left", "h"):
        st.step_palette(-1)
    elif key in ("right", "l"):
        st.step_palette(1)
    elif len(key) == 1 and key in "123456789":
        st.jump_palette(int(key))
    elif key in ("up", "."):
        st.nudge(dh=10)
    elif key in ("down", ","):
        st.nudge(dh=-10)
    elif key in ("pgup", ">"):
        st.nudge(dh=45)
    elif key in ("pgdn", "<"):
        st.nudge(dh=-45)
    elif key == "=":
        st.nudge(dv=0.01)
    elif key == "-":
        st.nudge(dv=-0.01)
    elif key == "+":
        st.nudge(dv=0.05)
    elif key == "_":
        st.nudge(dv=-0.05)
    elif key == "g":
        st.prompt = ""
    elif key == "r":
        st.randomize()
    elif key == "tab":
        st.view = (st.view + 1) % len(VIEWS)
    else:
        return False
    return True


# ------------------------------------------------------------------ frame


def slider(value, hi, width):
    pos = min(width - 1, max(0, int(value / hi * width)))
    return "[" + "-" * pos + "o" + "-" * (width - 1 - pos) + "]"


def wrap_items(items, width, sep="   "):
    """Join help items with `sep`, starting a new line whenever the next one wouldn't fit."""
    lines, cur = [], ""
    for it in items:
        if cur and len(cur) + len(sep) + len(it) > width - 2:
            lines.append(cur)
            cur = it
        else:
            cur = cur + sep + it if cur else it
    return lines + [cur]


def chrome_lines(st, width):
    """Header: palette tabs (not in the grid, where every palette is labelled anyway), the hue/vividness
    sliders, the key help and the status line."""
    lines = []
    if VIEWS[st.view][0] != "grid":
        tabs = [T("  ")]
        for n, meta in sorted(st.palettes.items()):
            label = f" {n} {meta.name} "
            tabs += [T(label, BLACK, WHITE, True) if n == st.current else T(label), T(" ")]
        lines.append(tabs)
    lines.append([T(f"  hue {st.hue:g}°".ljust(12) + " " + slider(st.hue, 360.0, 24)
                    + f"   vividness {st.vivid:.3f} " + slider(st.vivid, MAX_VIVID, 16))])
    help_items = ["←→ palette", "↑↓ hue ±10", "PgUp/PgDn hue ±45", "- = vividness", "g type values",
                  "r random", f"tab view ({VIEWS[st.view][0]})", "q quit"]
    lines += [[T("  " + h)] for h in wrap_items(help_items, width)]
    if st.prompt is not None:
        lines.append([T(f"  hue [vividness] > {st.prompt}_", WHITE, BLACK, True),
                      T("      (enter = apply, esc = cancel)")])
    elif st.status_is_error:
        lines.append([T("  ! " + st.status, WHITE, BLACK, True)])
    else:
        lines.append([T("  " + st.status)])
    return lines


def build_frame(st, width, height):
    lines = chrome_lines(st, width)
    try:
        lines += VIEWS[st.view][1](st, width, height - len(lines))
    except Exception as e:
        lines.append([T(f"  ! can't build this palette: {type(e).__name__}: {e}", WHITE, BLACK, True)])
    lines = lines[:height]
    lines += [[]] * (height - len(lines))
    return [render_row(line, width) for line in lines]


def draw(st, size):
    rows = build_frame(st, size.columns, size.lines)
    sys.stdout.write("".join(f"\x1b[{i};1H{row}" for i, row in enumerate(rows, 1)))
    sys.stdout.flush()


# ------------------------------------------------------------------ input / files

_KEY_RE = re.compile(rb"\x1b\[[0-9;]*[A-Za-z~]|\x1bO.|.", re.S)
_NAMED = {b"\x1b[A": "up", b"\x1b[B": "down", b"\x1b[C": "right", b"\x1b[D": "left",
          b"\x1bOA": "up", b"\x1bOB": "down", b"\x1bOC": "right", b"\x1bOD": "left",
          b"\x1b[5~": "pgup", b"\x1b[6~": "pgdn", b"\x1b": "esc", b"\t": "tab",
          b"\r": "enter", b"\n": "enter", b"\x7f": "backspace", b"\x08": "backspace"}


def parse_keys(data):
    return [_NAMED.get(t) or t.decode("utf-8", "ignore") for t in _KEY_RE.findall(data)]


def palettes_source():
    return PERSONAL_PALETTES if os.path.isfile(PERSONAL_PALETTES) else DEFAULT_PALETTES


def file_sig(path):
    try:
        s = os.stat(path)
        return (path, s.st_mtime_ns, s.st_size)
    except OSError:
        return None


# ------------------------------------------------------------------ main


def main():
    ap = argparse.ArgumentParser(description="Interactive palette previewer.")
    ap.add_argument("--hue", type=float, default=FALLBACK_HUE, help=f"starting hue in degrees (default {FALLBACK_HUE:g})")
    ap.add_argument("--vivid", type=float, default=DEFAULT_VIVID, help=f"starting vividness (default {DEFAULT_VIVID})")
    args = ap.parse_args()

    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        sys.exit("theme-test: needs an interactive terminal")

    hue, vivid = args.hue % 360.0, min(max(args.vivid, 0.0), MAX_VIVID)
    source = palettes_source()
    try:
        palettes = load_validated(source, hue, vivid)
    except Exception as e:
        sys.exit(f"theme-test: {source}: {type(e).__name__}: {e}")

    st = State(palettes=palettes, hue=hue, vivid=vivid)
    st.say(f"watching {os.path.basename(source)}")

    applied = seen = file_sig(source)
    fd = sys.stdin.fileno()
    old_attrs = termios.tcgetattr(fd)
    size = shutil.get_terminal_size()
    try:
        tty.setcbreak(fd)
        # alternate screen, hidden cursor, no autowrap; paint everything black first
        sys.stdout.write("\x1b[?1049h\x1b[?25l\x1b[?7l" + sgr(WHITE, BLACK) + "\x1b[2J")
        draw(st, size)
        running = True
        while running:
            dirty = False
            ready, _, _ = select.select([fd], [], [], POLL)
            if ready:
                data = os.read(fd, 64)
                if not data:
                    break
                for key in parse_keys(data):
                    if key == "\x04" or (key == "q" and st.prompt is None):
                        running = False
                        break
                    dirty |= handle_key(st, key)

            # Reload once the file has been stable for one tick (editors often write in several steps)
            sig = file_sig(palettes_source())
            if sig is not None and sig == seen and sig != applied:
                applied = sig
                st.reload_palettes(sig[0])
                dirty = True
            seen = sig

            new_size = shutil.get_terminal_size()
            if new_size != size:
                size, dirty = new_size, True
                sys.stdout.write(sgr(WHITE, BLACK) + "\x1b[2J")
            if dirty and running:
                draw(st, size)
    except KeyboardInterrupt:
        pass
    finally:
        sys.stdout.write(RESET + "\x1b[?7h\x1b[?25h\x1b[?1049l")
        sys.stdout.flush()
        termios.tcsetattr(fd, termios.TCSADRAIN, old_attrs)


if __name__ == "__main__":
    main()
