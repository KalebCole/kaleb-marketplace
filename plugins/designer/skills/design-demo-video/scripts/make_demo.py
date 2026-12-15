#!/usr/bin/env python3
"""Stills-to-mp4 walkthrough: eased crossfades, a caption bar under the still, and a contact sheet.

Beats file is TSV (path, duration, caption, optional device) or a JSON list of
the same fields. Caption and duration may be omitted; default duration is
--hold. Device falls back to --device (none, round, or phone).

--sheet-extra takes a directory, a glob, or a TSV/JSON list of extra stills
(path, optional caption). A list file keeps the given order; TSV lines
starting with # are group headers. Run --help for flags.
"""
from __future__ import annotations

import argparse
import glob
import json
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

# House ease-out. Solve x(t) for t, then return y(t).
EASE_X1, EASE_Y1, EASE_X2, EASE_Y2 = 0.23, 1.0, 0.32, 1.0
BAR = 80  # even; reserved under the still so captions never cover the UI
PHONE_HEIGHT = 0.85  # portrait phone on a landscape stage, fraction of frame height
DEVICES = ("none", "round", "phone")
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp"}

INTER_HINTS = [
    Path("/usr/share/fonts/truetype/inter/InterVariable.ttf"),
    Path("/usr/share/fonts/truetype/inter/Inter-Variable.ttf"),
    Path("/usr/share/fonts/truetype/inter/Inter-Regular.ttf"),
    Path.home() / ".local/share/fonts/InterVariable.ttf",
    Path.home() / ".local/share/fonts/Inter-VariableFont_opsz,wght.ttf",
    Path.home() / ".local/share/fonts/Inter-Regular.ttf",
]
FALLBACK_FONT = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")


def even(n: int) -> int:
    return n if n % 2 == 0 else n + 1


def ease(x: float) -> float:
    """cubic-bezier(0.23, 1, 0.32, 1): y for a given x in [0, 1]."""
    if x <= 0:
        return 0.0
    if x >= 1:
        return 1.0
    x1, y1, x2, y2 = EASE_X1, EASE_Y1, EASE_X2, EASE_Y2
    lo, hi, t = 0.0, 1.0, x
    for _ in range(40):
        mt = 1.0 - t
        xt = 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t
        if xt < x:
            lo = t
        else:
            hi = t
        t = (lo + hi) / 2.0
    mt = 1.0 - t
    return 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t


def parse_device(value: str | None, default: str) -> str:
    raw = (value or "").strip().lower()
    if not raw:
        return default
    if raw not in DEVICES:
        sys.exit(f"unknown device {value!r}; use none, round, or phone")
    return raw


def parse_beats(path: Path, default_hold: float, default_device: str):
    text = path.read_text().lstrip("\ufeff")
    beats = []
    if text.lstrip().startswith("["):
        raw = json.loads(text)
        for row in raw:
            beats.append(
                {
                    "path": Path(row["path"]),
                    "duration": float(row.get("duration", default_hold)),
                    "caption": (row.get("caption") or "").strip(),
                    "device": parse_device(row.get("device"), default_device),
                }
            )
    else:
        for line in text.splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.split("\t")
            p = Path(parts[0].strip())
            dur = default_hold
            cap = ""
            if len(parts) > 1 and parts[1].strip():
                dur = float(parts[1].strip())
            if len(parts) > 2:
                cap = parts[2].strip()
            device = default_device
            if len(parts) > 3:
                device = parse_device(parts[3], default_device)
            beats.append({"path": p, "duration": dur, "caption": cap, "device": device})
    if not beats:
        sys.exit(f"no beats in {path}")
    return beats


def edge_bg(im: Image.Image) -> tuple[int, int, int]:
    rgb = im.convert("RGB")
    w, h = rgb.size
    samples = []
    for x in range(0, w, max(1, w // 40)):
        samples.append(rgb.getpixel((x, 0)))
        samples.append(rgb.getpixel((x, h - 1)))
    for y in range(0, h, max(1, h // 40)):
        samples.append(rgb.getpixel((0, y)))
        samples.append(rgb.getpixel((w - 1, y)))
    samples.sort()
    return samples[len(samples) // 2]


def parse_color(s: str | None, sample: Image.Image | None = None) -> tuple[int, int, int]:
    if not s or s == "auto":
        if sample is not None:
            return edge_bg(sample)
        return (17, 17, 17)
    s = s.lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    return tuple(int(s[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def luma(rgb: tuple[int, int, int]) -> float:
    r, g, b = rgb
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def ink_on(bg: tuple[int, int, int]) -> tuple[int, int, int]:
    return (244, 241, 234) if luma(bg) < 140 else (27, 34, 48)


def shade(rgb: tuple[int, int, int], delta: int) -> tuple[int, int, int]:
    return tuple(max(0, min(255, c + delta)) for c in rgb)  # type: ignore[return-value]


def _is_inter_file(path: Path) -> bool:
    n = path.name.lower()
    if "tight" in n or "italic" in n:
        return False
    return n.startswith("inter") and path.suffix.lower() in {".ttf", ".otf"}


def find_font(explicit: str | None) -> tuple[Path, bool]:
    """Return (path, is_inter). Warn and fall back if Inter is missing."""
    if explicit:
        p = Path(explicit).expanduser()
        if not p.is_file():
            sys.exit(f"--font not found: {p}")
        return p, _is_inter_file(p)

    seen: set[Path] = set()
    candidates: list[Path] = []
    for p in INTER_HINTS:
        if p.is_file() and p.resolve() not in seen:
            seen.add(p.resolve())
            candidates.append(p)
    for root in (Path.home() / ".local/share/fonts", Path("/usr/share/fonts")):
        if not root.is_dir():
            continue
        for p in root.rglob("Inter*.ttf"):
            if not _is_inter_file(p):
                continue
            if p.resolve() in seen:
                continue
            seen.add(p.resolve())
            candidates.append(p)

    if candidates:
        # Prefer a variable or Regular cut over a single named weight.
        def rank(p: Path) -> tuple[int, int, str]:
            n = p.name.lower()
            var = 0 if "variable" in n else 1
            regular = 0 if "regular" in n or "variable" in n else 1
            return (var, regular, str(p))

        pick = sorted(candidates, key=rank)[0]
        return pick, True

    fallback = FALLBACK_FONT if FALLBACK_FONT.is_file() else None
    if fallback is None:
        sys.exit("Inter not found and no DejaVu fallback is installed. Pass --font.")
    print(
        "warning: Inter not found; falling back to "
        f"{fallback}. Pass --font /path/to/Inter.ttf, or install Inter "
        "(fonts-inter, or the official rsms/inter release in ~/.local/share/fonts).",
        file=sys.stderr,
    )
    return fallback, False


def load_font(path: Path, size: int, weight: int = 500) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    try:
        font = ImageFont.truetype(str(path), size)
    except OSError:
        return ImageFont.load_default()
    try:
        axes = font.get_variation_axes()
        vals = []
        for a in axes:
            name = a["name"].decode() if isinstance(a["name"], bytes) else str(a["name"])
            low = name.lower()
            if "eight" in low or low in {"wght", "weight"}:
                vals.append(max(a["minimum"], min(a["maximum"], float(weight))))
            elif "ptical" in low or "opsz" in low:
                vals.append(max(a["minimum"], min(a["maximum"], float(size))))
            else:
                vals.append(a["default"])
        if vals:
            font.set_variation_by_axes(vals)
    except Exception:
        pass
    return font


def fit(im: Image.Image, w: int, h: int, bg: tuple[int, int, int]) -> Image.Image:
    src = im.convert("RGB")
    scale = min(w / src.width, h / src.height)
    nw, nh = max(1, round(src.width * scale)), max(1, round(src.height * scale))
    resized = src.resize((nw, nh), Image.Resampling.LANCZOS)
    canvas = Image.new("RGB", (w, h), bg)
    canvas.paste(resized, ((w - nw) // 2, (h - nh) // 2))
    return canvas


def _circle_mask(size: int) -> Image.Image:
    scale = 4
    big = size * scale
    m = Image.new("L", (big, big), 0)
    ImageDraw.Draw(m).ellipse((0, 0, big - 1, big - 1), fill=255)
    return m.resize((size, size), Image.Resampling.LANCZOS)


def _round_mask(w: int, h: int, radius: int) -> Image.Image:
    scale = 4
    big = Image.new("L", (w * scale, h * scale), 0)
    ImageDraw.Draw(big).rounded_rectangle(
        (0, 0, w * scale - 1, h * scale - 1),
        radius=max(1, radius * scale),
        fill=255,
    )
    return big.resize((w, h), Image.Resampling.LANCZOS)


def _drop_shadow(mask: Image.Image, blur: int = 24, opacity: int = 90, dy: int = 10) -> tuple[Image.Image, int]:
    pad = blur * 2 + abs(dy)
    sh = mask.point(lambda a, o=opacity: int(a * o / 255)).filter(ImageFilter.GaussianBlur(blur))
    canvas = Image.new("RGBA", (mask.width + pad * 2, mask.height + pad * 2), (0, 0, 0, 0))
    shadow = Image.new("RGBA", sh.size, (0, 0, 0, 0))
    shadow.putalpha(sh)
    canvas.alpha_composite(shadow, (pad, pad + dy))
    return canvas, pad


def _as_rgba(im: Image.Image) -> Image.Image:
    if im.mode == "RGBA":
        return im
    if im.mode == "LA" or (im.mode == "P" and "transparency" in im.info):
        return im.convert("RGBA")
    return im.convert("RGBA")


def stage_round(src: Image.Image, w: int, h: int, bg: tuple[int, int, int]) -> Image.Image:
    """Circular mask, alpha preserved, never upscaled past the source."""
    rgba = _as_rgba(src)
    side = min(rgba.width, rgba.height)
    left = (rgba.width - side) // 2
    top = (rgba.height - side) // 2
    cropped = rgba.crop((left, top, left + side, top + side))
    margin = 24
    dest = min(side, max(1, w - 2 * margin), max(1, h - 2 * margin))
    device = cropped.resize((dest, dest), Image.Resampling.LANCZOS)
    circle = _circle_mask(dest)
    alpha = device.getchannel("A")
    device.putalpha(ImageChops.darker(alpha, circle))
    return _place_device(device, w, h, bg, shadow_blur=32, shadow_dy=14)


def stage_phone(src: Image.Image, w: int, h: int, frame_h: int, bg: tuple[int, int, int]) -> Image.Image:
    """Simple rounded phone frame. Portrait phone on a landscape stage is ~85% of frame height.

    Never upscales past the source, same as stage_round.
    """
    rgba = _as_rgba(src)
    margin = 24
    target_h = min(h - margin, max(1, round(PHONE_HEIGHT * frame_h)))
    target_w = max(1, w - 2 * margin)
    scale = min(1.0, target_h / rgba.height, target_w / rgba.width)
    dw, dh = max(1, round(rgba.width * scale)), max(1, round(rgba.height * scale))
    device = rgba.resize((dw, dh), Image.Resampling.LANCZOS)
    radius = max(16, round(0.07 * min(dw, dh)))
    mask = _round_mask(dw, dh, radius)
    alpha = device.getchannel("A")
    device.putalpha(ImageChops.darker(alpha, mask))
    canvas = _place_device(device, w, h, bg, shadow_blur=24, shadow_dy=12)
    # 1 px edge so the rounded rect reads as a device, not a raw screenshot.
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    x = (w - dw) // 2
    y = (h - dh) // 2
    stroke = (255, 255, 255, 36) if luma(bg) < 140 else (0, 0, 0, 36)
    d.rounded_rectangle((x, y, x + dw - 1, y + dh - 1), radius=radius, outline=stroke, width=1)
    out = canvas.convert("RGBA")
    out.alpha_composite(overlay)
    return out.convert("RGB")


def _place_device(
    device: Image.Image,
    w: int,
    h: int,
    bg: tuple[int, int, int],
    shadow_blur: int,
    shadow_dy: int,
) -> Image.Image:
    dw, dh = device.size
    x, y = (w - dw) // 2, (h - dh) // 2
    shadow, pad = _drop_shadow(device.getchannel("A"), blur=shadow_blur, opacity=90, dy=shadow_dy)
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    layer.alpha_composite(shadow, (x - pad, y - pad))
    layer.alpha_composite(device, (x, y))
    out = Image.new("RGBA", (w, h), bg + (255,))
    out.alpha_composite(layer)
    return out.convert("RGB")


def compose_still(
    src: Image.Image,
    w: int,
    h: int,
    bg: tuple[int, int, int],
    device: str,
    captions: bool,
) -> Image.Image:
    stage_h = (h - BAR) if captions else h
    if device == "round":
        return stage_round(src, w, stage_h, bg)
    if device == "phone":
        return stage_phone(src, w, stage_h, h, bg)
    return fit(src, w, stage_h, bg)


def caption_frame(
    still: Image.Image,
    text: str,
    w: int,
    h: int,
    bg: tuple[int, int, int],
    font: ImageFont.ImageFont,
) -> Image.Image:
    canvas = Image.new("RGB", (w, h), bg)
    canvas.paste(still, (0, 0))
    if text:
        d = ImageDraw.Draw(canvas)
        bbox = d.textbbox((0, 0), text, font=font)
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
        x = (w - tw) // 2
        y = (h - BAR) + (BAR - th) // 2 - bbox[1]
        d.text((x, y), text, font=font, fill=ink_on(bg))
    return canvas


def _stem_caption(path: Path) -> str:
    return path.stem.replace("-", " ").replace("_", " ")


def _image_files(files: list[Path]) -> list[Path]:
    return [q for q in files if q.is_file() and q.suffix.lower() in IMAGE_SUFFIXES]


def parse_extra_spec(path: Path, default_device: str, beat_device: dict[Path, str]) -> list[dict]:
    """TSV/JSON extras: path, optional caption, optional device; # or {header} group headers."""
    text = path.read_text().lstrip("\ufeff")
    items: list[dict] = []
    if text.lstrip().startswith("["):
        for row in json.loads(text):
            header = (row.get("header") or row.get("group") or "").strip()
            if header and not row.get("path"):
                items.append({"header": header})
                continue
            if not row.get("path"):
                sys.exit(f"sheet-extra row in {path} needs a path or header")
            p = Path(row["path"])
            cap = (row.get("caption") or "").strip() or _stem_caption(p)
            fallback = beat_device.get(p.resolve(), default_device)
            items.append(
                {
                    "path": p,
                    "caption": cap,
                    "device": parse_device(row.get("device"), fallback),
                }
            )
    else:
        for raw in text.splitlines():
            line = raw.strip()
            if not line:
                continue
            if line.startswith("#"):
                title = line[1:].strip()
                if title:
                    items.append({"header": title})
                continue
            parts = line.split("\t")
            p = Path(parts[0].strip())
            cap = parts[1].strip() if len(parts) > 1 and parts[1].strip() else _stem_caption(p)
            fallback = beat_device.get(p.resolve(), default_device)
            device = parse_device(parts[2] if len(parts) > 2 else "", fallback)
            items.append({"path": p, "caption": cap, "device": device})
    if not items:
        sys.exit(f"no extras in {path}")
    return items


def collect_extra(patterns: list[str], beats, default_device: str) -> list[dict]:
    used = {b["path"].resolve() for b in beats}
    beat_device = {b["path"].resolve(): b["device"] for b in beats}
    out = []
    seen: set[Path] = set()
    for pat in patterns:
        p = Path(pat).expanduser()
        if p.is_dir():
            files = _image_files(sorted(q for q in p.iterdir()))
            for f in files:
                key = f.resolve()
                if key in used or key in seen:
                    continue
                seen.add(key)
                out.append({"path": f, "caption": _stem_caption(f), "device": default_device})
        elif p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES:
            key = p.resolve()
            if key in used or key in seen:
                continue
            seen.add(key)
            out.append({"path": p, "caption": _stem_caption(p), "device": default_device})
        elif p.is_file():
            for item in parse_extra_spec(p, default_device, beat_device):
                if "header" in item:
                    out.append(item)
                    continue
                key = item["path"].resolve()
                if key in seen:
                    continue
                seen.add(key)
                # Listed paths that were also beats stay in this list order
                # (they are omitted from the leading beats block in main).
                out.append(item)
        else:
            files = _image_files([Path(s) for s in sorted(glob.glob(pat))])
            for f in files:
                key = f.resolve()
                if key in used or key in seen:
                    continue
                seen.add(key)
                out.append({"path": f, "caption": _stem_caption(f), "device": default_device})
    return out


def _text_width(text: str, font: ImageFont.ImageFont) -> int:
    d = ImageDraw.Draw(Image.new("RGB", (8, 8)))
    b = d.textbbox((0, 0), text, font=font)
    return b[2] - b[0]


def _text_height(text: str, font: ImageFont.ImageFont) -> int:
    d = ImageDraw.Draw(Image.new("RGB", (8, 8)))
    b = d.textbbox((0, 0), text, font=font)
    return b[3] - b[1]


def wrap_label(text: str, font: ImageFont.ImageFont, max_width: int) -> list[str]:
    text = (text or "").strip()
    if not text:
        return []

    def fits(s: str) -> bool:
        return _text_width(s, font) <= max_width

    def break_token(token: str) -> list[str]:
        if fits(token):
            return [token]
        lines = []
        buf = ""
        for ch in token:
            trial = buf + ch
            if buf and not fits(trial):
                lines.append(buf)
                buf = ch
            else:
                buf = trial
        if buf:
            lines.append(buf)
        return lines

    words = text.split()
    lines: list[str] = []
    cur = ""
    for word in words:
        pieces = break_token(word)
        for i, piece in enumerate(pieces):
            if i > 0:
                if cur:
                    lines.append(cur)
                cur = piece
                continue
            trial = piece if not cur else f"{cur} {piece}"
            if not cur or fits(trial):
                cur = trial
            else:
                lines.append(cur)
                cur = piece
    if cur:
        lines.append(cur)
    return lines


def _label_block_h(lines: list[str], font: ImageFont.ImageFont, spacing: int = 4) -> int:
    if not lines:
        return 16
    h = sum(_text_height(line, font) for line in lines) + spacing * (len(lines) - 1)
    return 8 + h + 8


def _entry_label(entry: dict) -> str:
    if entry.get("caption"):
        return entry["caption"]
    if "path" in entry:
        return _stem_caption(entry["path"])
    return ""


def contact_sheet(
    entries: list[dict],
    stills: dict[int, Path],
    out: Path,
    font_path: Path,
    title: str,
    bg: tuple[int, int, int],
    cell_w: int = 360,
    cell_h: int = 240,
):
    images = [(i, e) for i, e in enumerate(entries) if "path" in e]
    n = len(images)
    cols = min(4, max(1, n))
    pad, head = 24, 64
    ink = ink_on(bg)
    well = shade(bg, 14 if luma(bg) < 140 else -14)
    title_font = load_font(font_path, 22, 600)
    header_font = load_font(font_path, 18, 600)
    label_font = load_font(font_path, 15, 500)

    # Build rows: ("header", title) or ("cells", list[(entry, still, lines)]).
    rows: list[tuple] = []
    current: list[tuple] = []

    def flush():
        nonlocal current
        if current:
            rows.append(("cells", current))
            current = []

    for i, entry in enumerate(entries):
        if "header" in entry:
            flush()
            rows.append(("header", entry["header"]))
            continue
        still = stills[i]
        lines = wrap_label(_entry_label(entry), label_font, cell_w)
        current.append((entry, still, lines))
        if len(current) == cols:
            flush()
    flush()

    header_h = 36
    row_heights = []
    for kind, data in rows:
        if kind == "header":
            row_heights.append(header_h)
        else:
            lab = max(_label_block_h(item[2], label_font) for item in data)
            row_heights.append(cell_h + lab + pad)

    W = pad + max(1, cols) * (cell_w + pad)
    H = head + sum(row_heights) + pad
    sheet = Image.new("RGB", (W, H), bg)
    d = ImageDraw.Draw(sheet)
    d.text((pad, 20), title, font=title_font, fill=ink)

    y = head
    for (kind, data), rh in zip(rows, row_heights):
        if kind == "header":
            d.text((pad, y + 8), data, font=header_font, fill=ink)
            y += rh
            continue
        for col, (_entry, still, lines) in enumerate(data):
            x = pad + col * (cell_w + pad)
            d.rectangle([x, y, x + cell_w, y + cell_h], fill=well)
            im = Image.open(still).convert("RGB")
            scale = min(cell_w / im.width, cell_h / im.height)
            thumb = im.resize(
                (max(1, round(im.width * scale)), max(1, round(im.height * scale))),
                Image.Resampling.LANCZOS,
            )
            sheet.paste(thumb, (x + (cell_w - thumb.width) // 2, y + (cell_h - thumb.height) // 2))
            ty = y + cell_h + 8
            for line in lines:
                d.text((x, ty), line, font=label_font, fill=ink)
                ty += _text_height(line, label_font) + 4
        y += rh

    out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out)
    return sheet.size


def hold_frame_counts(durations: list[float], fade: float, fps: int) -> tuple[list[int], int]:
    fade_n = max(1, int(round(fade * fps))) if len(durations) > 1 else 0
    holds = []
    for i, dur in enumerate(durations):
        total_n = int(round(dur * fps))
        if len(durations) == 1:
            holds.append(max(1, total_n))
        elif i == 0 or i == len(durations) - 1:
            holds.append(max(1, total_n - fade_n))
        else:
            holds.append(max(1, total_n - 2 * fade_n))
    return holds, fade_n


def write_eased_frames(prepared: list[tuple[Path, float]], dest: Path, fps: int, fade: float) -> int:
    images = [Image.open(p).convert("RGB") for p, _ in prepared]
    durs = [d for _, d in prepared]
    holds, fade_n = hold_frame_counts(durs, fade, fps)
    idx = 0
    for i, im in enumerate(images):
        for _ in range(holds[i]):
            im.save(dest / f"f{idx:05d}.png")
            idx += 1
        if i < len(images) - 1:
            nxt = images[i + 1]
            for k in range(fade_n):
                # Mid-bin sample so the first fade frame is not a duplicate hold.
                p = (k + 0.5) / fade_n
                Image.blend(im, nxt, ease(p)).save(dest / f"f{idx:05d}.png")
                idx += 1
    return idx


def encode_frames(frame_dir: Path, count: int, out: Path, fps: int, crf: int) -> float:
    cmd = [
        "ffmpeg", "-y", "-loglevel", "error",
        "-framerate", str(fps),
        "-i", str(frame_dir / "f%05d.png"),
        "-frames:v", str(count),
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", str(fps),
        "-crf", str(crf), "-movflags", "+faststart", "-an", str(out),
    ]
    subprocess.run(cmd, check=True)
    return count / fps


def ffprobe(path: Path) -> str:
    r = subprocess.run(
        [
            "ffprobe", "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=codec_name,width,height,r_frame_rate,pix_fmt",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1",
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    return r.stdout.strip()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--beats", required=True, type=Path, help="TSV or JSON beats file")
    p.add_argument("--out", required=True, type=Path, help="Output mp4 path")
    p.add_argument("--sheet", type=Path, help="Contact sheet PNG path (default: alongside the mp4)")
    p.add_argument("--sheet-extra", action="append", default=[], metavar="DIR_OR_GLOB_OR_LIST",
                   help="Extra stills (directory, glob, or TSV/JSON list of path, caption; # group headers). Repeatable. List order is kept.")
    p.add_argument("--width", type=int, default=1280)
    p.add_argument("--height", type=int, default=800)
    p.add_argument("--fps", type=int, default=30)
    p.add_argument("--hold", type=float, default=3.0, help="Default still duration in seconds")
    p.add_argument("--fade", type=float, default=0.4, help="Crossfade duration in seconds")
    p.add_argument("--crf", type=int, default=18)
    p.add_argument("--bg", default="auto", help="Stage, caption-bar, and contact-sheet color as #rrggbb, or auto")
    p.add_argument("--font", help="Path to Inter (or another) TTF/OTF")
    p.add_argument("--no-captions", action="store_true", help="Do not reserve a caption bar")
    p.add_argument("--device", choices=DEVICES, default="none",
                   help="Default staging for beats that omit a device column: round = circular watch mask, phone = simple phone frame")
    args = p.parse_args()

    w, h = even(args.width), even(args.height)
    if w != args.width or h != args.height:
        print(f"rounded size to {w}x{h} (yuv420p needs even sides)", file=sys.stderr)

    font_path, is_inter = find_font(args.font)
    cap_font = load_font(font_path, 22, 500)
    print(f"font={'Inter' if is_inter else 'fallback'} path={font_path}", file=sys.stderr)
    if args.font and not is_inter:
        print(f"warning: --font is not an Inter file: {font_path}", file=sys.stderr)

    beats = parse_beats(args.beats, args.hold, args.device)
    captions = (not args.no_captions) and any(b["caption"] for b in beats)
    for i, b in enumerate(beats):
        if not b["path"].is_file():
            sys.exit(f"missing still: {b['path']}")
        min_hold = args.fade * (2 if 0 < i < len(beats) - 1 else 1) if len(beats) > 1 else 0
        if b["duration"] <= min_hold:
            need = "2x fade" if 0 < i < len(beats) - 1 else "fade"
            sys.exit(f"hold {b['duration']}s must be longer than {need} ({args.fade}s) for {b['path']}")

    first = Image.open(beats[0]["path"])
    bg = parse_color(args.bg, first)
    sheet_path = args.sheet or args.out.with_name("contact-sheet.png")
    args.out.parent.mkdir(parents=True, exist_ok=True)

    extras = collect_extra(args.sheet_extra, beats, args.device)
    listed = {e["path"].resolve() for e in extras if "path" in e}
    leading = [b for b in beats if b["path"].resolve() not in listed]
    sheet_entries = leading + extras
    # Drop group headers that would sit over an empty group.
    trimmed = []
    pending_header = None
    for entry in sheet_entries:
        if "header" in entry:
            pending_header = entry
            continue
        if pending_header is not None:
            trimmed.append(pending_header)
            pending_header = None
        trimmed.append(entry)
    sheet_entries = trimmed
    has_extras = any("header" in e or e["path"].resolve() not in {b["path"].resolve() for b in beats} for e in sheet_entries)
    sheet_title = "Contact sheet" if has_extras or extras else "Demo beats only"

    missing = [e["path"] for e in sheet_entries if "path" in e and not e["path"].is_file()]
    if missing:
        sys.exit("missing still: " + ", ".join(str(p) for p in missing))

    with tempfile.TemporaryDirectory(prefix="design-demo-") as td:
        tmp = Path(td)
        frames_dir = tmp / "frames"
        frames_dir.mkdir()
        prepared = []
        sheet_stills: dict[int, Path] = {}
        for i, entry in enumerate(sheet_entries):
            if "header" in entry:
                continue
            src = Image.open(entry["path"])
            stage = compose_still(src, w, h, bg, entry.get("device") or args.device, captions)
            # Contact sheet uses the staged still without the caption bar.
            sheet_dest = tmp / f"sheet-{i:03d}.png"
            stage.save(sheet_dest)
            sheet_stills[i] = sheet_dest

        for b in beats:
            src = Image.open(b["path"])
            stage = compose_still(src, w, h, bg, b["device"], captions)
            frame = caption_frame(stage, b["caption"], w, h, bg, cap_font) if captions else stage
            dest = tmp / f"still-{len(prepared):03d}.png"
            frame.save(dest)
            prepared.append((dest, b["duration"]))

        count = write_eased_frames(prepared, frames_dir, args.fps, args.fade)
        expected = encode_frames(frames_dir, count, args.out, args.fps, args.crf)
        sw, sh = contact_sheet(sheet_entries, sheet_stills, sheet_path, font_path, sheet_title, bg)

    probe = ffprobe(args.out)
    print(probe)
    print(f"expected_duration={expected:.3f}")
    print(f"easing=cubic-bezier({EASE_X1},{EASE_Y1},{EASE_X2},{EASE_Y2})")
    print(f"wrote {args.out} and {sheet_path} ({sw}x{sh}) title={sheet_title!r}")


if __name__ == "__main__":
    main()
