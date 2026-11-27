# Spike: porting Alpine Dawn to Roku

Status: **done, approach confirmed** (Nov 2026). This is the plan we agreed on before writing the
port, kept for reference; the "Follow-up" section records what changed after device testing.

## Summary

Render the ascii.rest scene **offline** in Node and have the Roku **only replay** the frames.
The Roku draws each frame by copying small dot images ("tiles") from an atlas into a
persistent offscreen bitmap, touching only the cells that changed since the previous frame.

## Findings that drive the design

### Alpine Dawn (ascii.rest v0.4.0, MIT, `dist/pieces/alpine-dawn.js`)

- Grid: 200×100 square cells. Each cell is one of four dot glyphs (`" "`, `·`, `•`, `●`)
  plus a colour index into a 46-colour palette, on a fixed ground colour (`#090c18`).
- The piece is a function: `alpineDawn()` returns `frame(t, { color })`, which returns the
  glyph text and fills `color[k]` with palette indices.
- Setup ray-traces the mountain range once (up to 260 steps per cell, 7 peaks plus noise per
  step), then precomputes shadow, mist and cloud layers.
- Each frame recomputes about 20,000 cells (exponentials, noise, blending, dithering,
  nearest-palette lookup), roughly 3 million operations. BrightScript is interpreted, so
  running this live on a Roku isn't realistic.
- What moves:
  - Every frame: lake ripples (rows 62–99), drifting mist, the sun's glow (8 s pulse), star twinkle.
  - Slowly: high cloud.
  - First 2–3 minutes: light warms from rose to gold.
  - Mostly static: mountains and pines.
- No natural loop. Mist repeats every ~436 s, cloud every ~800 s, ripples never.
- Every scene in the npm package is a self-contained ES module with the same interface, so
  one offline pipeline can serve all of them.

### Roku

- Screensavers can use `roScreen` (Roku's docs name it as the usual way screensavers draw).
- `ifDraw2D` offers `DrawObject`, `DrawScaledObject`, `DrawRect` and `SwapBuffers`. The source
  can be an `roBitmap` or an `roRegion` (a sub-rectangle of a bitmap).
- A bitmap must not be modified after it has been drawn from until the next `SwapBuffers()`.
  So each frame: apply cell changes to the canvas, then draw the canvas to the screen, then swap.
- Rejected:
  - SceneGraph: it would need ~20,000 nodes.
  - Pre-rendered frame images: far too large.
  - `AnimatedImage` with a GIF or WebP: Roku says it's for small, low-frame-rate animations.

## Architecture

### 1. Offline renderer (`tools/render-scene.mjs`)

- Imports `ascii.rest/pieces/<id>` unchanged and calls `frame(t)` at `t = i / fps`.
- Writes `app/scenes/<id>/`:
  - `meta.json`: cols, rows, fps, frame count, cell size, ground colour, tile count, attribution.
  - `atlas.png`: one tile per (dot glyph, palette colour), plus a blank tile.
  - `frames.bin`: frame 0 in full, then per frame only the cells that changed.
- Prints stats: changed cells per frame (mean / p95 / max), total bytes, tiles used.

### 2. Roku player (`app/source/`)

- `RunScreenSaver()` opens a double-buffered `roScreen`.
- A persistent offscreen `roBitmap` canvas holds the grid (9 px cells → 1800×900), centred
  on 1920×1080 and scaled down on 720p devices.
- Per frame:
  1. Draw the atlas tile for each changed cell.
  2. Draw the canvas to the screen.
  3. `SwapBuffers()`.
- Time-based clock: if the device falls behind, apply several frames of changes before one
  screen update instead of slowing down.
- Looping: play a fixed clip (start with ~90 s), fade to ground, restart.

## Spike checks (go / no-go)

1. **Data size.** Run the renderer and read the stats. Budget: keep `frames.bin` to a few MB.
   At 3 bytes per change, 3,000 changes per frame over 90 s at 15 fps is ~12 MB, which is
   too much.
2. **Draw speed on the device.** A perf-test mode draws N random tiles per frame and logs
   ms per frame to the debug console (port 8087). Budget at 15 fps: under ~66 ms per frame.

## Results

1. **Data size: pass.** `make scene` with 90 s at 15 fps (1,350 frames), measured Nov 26, 2026:
   - Frame 0: 15,496 non-blank cells.
   - Changed cells per frame: mean 260, p50 256, p95 330, max 398 (about 1.3% of the grid).
   - Tiles used: 89 of 139.
   - `frames.bin`: 1.05 MB (12 KB/s). The whole sideload zip is about 0.9 MB.
   - Node renders a frame in about 2.5 ms, so re-rendering takes seconds.
   - `make preview` decodes the data the way the player does, and the result matches the web version.
2. **Draw speed: pass.** On a Philips Roku TV (720p UI, 6 px cells): about 1 ms to apply a
   frame's changes and under 1 ms to present, against a 66 ms budget at 15 fps, so it's
   roughly 95% idle. One 144 ms spike at startup (first frames loaded into graphics memory).

## Follow-up after device testing

- **Fill the screen (cover):** each screen size gets a layout with a fractional cell pitch
  (7.2 px at 720p, 10.8 px at 1080p), whole-pixel cell edges, and a crop offset from
  `focusX`/`focusY`. Atlas slots have a 1 px margin so each cell's rectangle can be cut
  from the slot at its exact offset (the web renderer's trick).
- **Seamless loop (dissolve):** replaces the 90 s fade. The clip starts after the warm-up
  and dissolves into the time just before frame 0; a wrap record restores frame 0. Seam:
  231 cells against a mean of 269. Per-scene settings live in `scenes/<id>.json`, with an
  optional patched piece for scenes where a dissolve would ghost.
- **History-dependent output:** alpine-dawn's palette LUT made colours depend on render
  history (seam 1,032 cells before the fix). The renderer now warms up over every needed
  time first.
- **Player:** only redraws when a frame changed (it used to wake up to twice per frame).
- **Porting procedure:** `.claude/skills/port-ascii-scene/SKILL.md`.

### Round 2

- Device stats: 3 ms apply, under 1 ms present, updates equal frames, and loops wrap.
- **Visible grid:** the 7.2 px pitch alternated 7 and 8 px cells, so every fifth column and
  row had an extra pixel of gap and big dots were clipped flat. Cells are now whole pixels
  (`snap`): 7 px at 720p with 10 px bars top and bottom, 11 px at 1080p.
- **Clouds in the dissolve:** prominent clouds blending between two positions looked awkward.
  `scenes/patches/alpine-dawn.js` makes the cloud layer repeat every 200 s, and the loop is
  now 200 s (2.31 MB). Cloud cells differing across the dissolve: 1,424 before, 33 after.

## Levers if a check fails

- 10 fps instead of 15.
- A shorter clip.
- Update the lake on alternate frames.
- Split `frames.bin` into chunks loaded as playback proceeds.
- A smarter encoding (runs of changed cells).

## Open questions for later

- Seamless looping (would need changes to the scene's time inputs).
- Glyph-based scenes (letters, box-drawing) need a font-rendered atlas rather than geometric dots.
- Store package size limits and low-end device memory.
