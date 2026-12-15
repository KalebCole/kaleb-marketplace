---
name: design-demo-video
description: Use when asked for a demo video, mp4 walkthrough, or preview mp4 of a mockup. Captures HTML artboards or a running build with Playwright, then builds a short crossfaded mp4 with ffmpeg, plus a contact sheet of every state.
---

# Design demo video

Walk through a design in a short mp4, then show the user the actual file and the contact sheet.

Needs: Node 22 or later with Playwright (`npm install --no-save playwright && npx playwright install chromium`), ffmpeg, and Python 3 with Pillow (`pip install pillow`). The scripts live next to this file in `scripts/`.

## 1. Pick the source

Use one source of truth, at the real pixel size:

- **HTML artboards** (the default). One self-contained HTML file per state, each declaring its size with `<meta name="artboard" content="1280x800">`. Capture them with Playwright:

  ```bash
  node scripts/capture.mjs stills <artboard-folder> <stills-folder>
  ```

  It screenshots each file at its declared size (and device scale factor, for example `390x844@2`), waits for fonts and the first paint, and names each PNG after its file. Pass `--reduced-motion` to capture the reduced motion version instead.
- **Real-build screenshots** when the ask is to show a build that already exists. Prefer these over older mockups. For a running app, serve it and capture a URL: `node scripts/capture.mjs stills http://localhost:3000/settings <stills-folder> --size 1280x800`.
- **A recorded interaction** when the point is in-product motion (a hold fill, a timer, a tap dot):

  ```bash
  node scripts/capture.mjs video <artboard.html or url> <out.mp4> --size 1280x800 --seconds 6
  ```

  Playwright records the page while its own CSS animations and scripted interactions run, then ffmpeg converts the recording to h264. Add a `?demo` query or a small script in the artboard to drive the interaction on a timer.

Keep shot-only banners such as "DEMO VIEW" out of product frames.

## 2. Order the beats

Follow the state machine, or one real path through it, not the filename order. Do not play every still.

The default, unless the brief says otherwise, is the happy path plus the interactions that are easy to miss (undo, confirm, empty, overtime, a burst of quick taps). If the brief names a shorter or different path, follow the brief. States that do not make the video still belong on the contact sheet.

## 3. Captions

Sentence case, no filler. Name the state or the action ("Tap Power", "60 s idle: back to Home"), not the file id.

Never paint a caption on the product UI. `make_demo.py` sets it in a bar under the still, in Inter (pass `--font` if Inter is not installed). The bar uses `--bg`; `auto` takes the first still's edge color, so set `--bg` when the chrome should stay one color. Do not open with a paragraph title card. Leave the caption off a beat that is already self-explanatory.

## 4. House spec

- Size: 1280x800 for landscape frames, otherwise the real device size (for example 800x1280 for a portrait frame). Width and height must be even (`yuv420p`).
- 30 fps, `libx264`, `yuv420p`, `-crf 18`, `-movflags +faststart`, no audio.
- Soft crossfades, not cuts and not fade-through-black, eased with cubic-bezier(0.23, 1, 0.32, 1). 0.4 s for still-to-still walkthroughs. Under 300 ms (0.24 s works) when the cut stands in for a product transition.
- Hold about 3 s per still, a little longer on the last beat. 2 to 2.5 s when the story is a dense interaction. 4 to 7 s only when the viewer needs to read a tall page; after a 0.7 s hold, ease a vertical pan rather than jumping.
- Reduced-motion-safe pacing: the demo is for glancing, not flashing. If the product has a reduced-motion path (often 120 ms fades), in-product motion in the demo should follow that path.

Stage a phone or a round watch onto the frame with `--device phone` or `--device round` rather than stretching it to fill the canvas. `--device round` applies a circular mask and keeps alpha. `--device phone` draws a simple rounded frame. A portrait phone on a landscape stage fills about 85% of the frame height, and neither mode upscales past the source. A beat can override the run's `--device` with a device column.

For a still-to-still walkthrough, run `scripts/make_demo.py` (see `--help`). Beats are a TSV of `path`, `duration`, `caption`, and an optional `device` (`none`, `round`, or `phone`), or a JSON list of the same fields. `--device` is the default when a beat omits it:

```bash
python3 scripts/make_demo.py --beats beats.tsv --out preview.mp4 --sheet contact-sheet.png
# optional: --width 800 --height 1280
#           --device phone | --device round
#           --sheet-extra stills/  or extras.tsv
#           --font /path/to/Inter.ttf  --bg '#1a1a1a'
```

For in-product motion rendered as numbered frames, blend any still-to-still cuts with the same ease curve, and encode the sequence:

```bash
ffmpeg -y -loglevel error -framerate 30 -i frames/f%04d.png \
  -c:v libx264 -pix_fmt yuv420p -r 30 -crf 18 -movflags +faststart -an preview.mp4
```

A tap dot belongs on a beat whose point is the gesture. It is not required on a still walkthrough.

## 5. Contact sheet

Build one sheet of every state, including stills that are not in the video. Pass those extras as `--sheet-extra DIR`, a glob, or a TSV/JSON list of `path` and optional `caption`. A list file keeps the given order; lines starting with `#` are group headers. Listed stills that were also beats stay in that list order. If only the demo beats are given, the helper titles the sheet "Demo beats only". The sheet background follows `--bg` (`auto` uses the first still's edge color). Label each cell in sentence case; long labels wrap. Fit the thumb in the cell; do not crop bezels or faces. Group by flow when the set is large.

## 6. Verify, then show

```bash
ffprobe -v error -select_streams v:0 \
  -show_entries stream=codec_name,width,height,r_frame_rate,pix_fmt \
  -show_entries format=duration -of default=noprint_wrappers=1 preview.mp4
```

Check codec `h264`, `yuv420p`, 30 fps, the intended size, and a duration close to `sum(holds) - (n-1) * fade`. Grab the first frame, a mid-crossfade frame, and the last frame, and look at them: no black flash, no stretched aspect, caption readable, edges not clipped. A mid-fade frame should already lean toward the incoming still (the ease is front-loaded: about 0.78 at 25% of the fade, about 0.97 at 50%).

```bash
ffmpeg -y -ss 0 -i preview.mp4 -frames:v 1 grab-start.png
ffmpeg -y -ss 2.7 -i preview.mp4 -frames:v 1 grab-fade-25.png
ffmpeg -y -ss 2.8 -i preview.mp4 -frames:v 1 grab-fade-50.png
```

(With a 3 s hold and a 0.4 s fade, the first crossfade starts at 2.6 s.)

Give the user the mp4 itself, not a description of it: attach it when the client supports attachments, otherwise print its full path and open it. Show the contact sheet too when this is a first look at the screens. One short sentence of what the video covers is enough beside the files.
