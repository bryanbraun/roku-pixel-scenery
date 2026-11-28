---
name: port-ascii-scene
description: Port an ascii.rest piece (e.g. alpine-dawn, aurora-fjord) to the roku-dusk Roku screensaver - analyze its time inputs, write scenes/<id>.json, render it offline, check the loop seam and preview, and record lessons. Use when asked to add, port, convert or tune an ascii.rest scene for the Roku.
---

# Port an ascii.rest scene to roku-dusk

The Roku can't run ascii.rest pieces live. We run the piece **offline in Node**,
record which cells change each frame, and the Roku **replays** those changes by
copying small dot images from an atlas. For background and constraints, see
`ARCHITECTURE.md`. The pipeline code:

- `tools/render-scene.mjs`: the renderer.
- `tools/preview-scene.mjs`: the decoder and preview.
- `app/source/AsciiPlayer.brs`: the Roku player.
- `tests/`: the checks, run with `make test`.

Arguments: the piece id (the file name in `node_modules/ascii.rest/dist/pieces/`,
for example `aurora-fjord`).

## 0. Check the package has room

Roku packages must be **4 MB or less**. The goal is up to 15 scenes, so each scene's
`frames.bin` should be about **250 KB zipped or less**. `make build` prints each scene's
zipped size and the package total, and `make test` fails over 4 MB. If the new scene won't
fit, stop and agree a size strategy with the user before porting (see "Compression
options" below). Don't quietly shrink an existing scene: every option changes how it
looks.

## 1. Check the piece is supported

`make pieces` lists the pieces that pass the checks below, and marks the ones already
ported. To check a piece by hand, read `node_modules/ascii.rest/dist/pieces/<id>.js` (compiled, self-contained; the
TypeScript source is also on the piece's page at ascii.rest/<id>). Check `meta`:

- `palette` and `ground` must be set (coloured pieces only).
- `cell` must be `1` (square cells). `cell: 2` pieces need a different layout; stop and tell the user.
- Output glyphs must be dots `" ·•●"`. Search for the glyph string (alpine-dawn has
  `const DOTS = " ·•●"`). Other glyphs (letters, box drawing) need a font-rendered
  atlas, which isn't built yet. Stop and tell the user.
- Note `cols`, `rows`, `fps`, and the palette size (at most 84 colors fit the u8 tile ids).

## 2. Analyze the time inputs

The frame function is `frame(t, { color })`. Find **every** use of `t` and
classify it. Record the findings in the config's `notes`.

| Kind | Example (alpine-dawn) | What to do |
|---|---|---|
| Transient (settles) | `exp(-t/60)` warm-up | Set `start` past it (5x the time constant is under 1%). |
| Periodic | `sin(t/8 * 2pi)` pulse, period 8 s | Make `loopSeconds` a multiple of the period(s), within reason. |
| Wrapping scroll | `(x + t*0.8) % 640`, period 640/0.8 = 800 s | Usually too long to match: the dissolve covers it. |
| Non-periodic | value noise in `t`, random twinkle rates | Dissolve covers it. |

Also look for **discrete moving objects** (balls, sprites, typed text). A
dissolve of two positions of a solid object shows ghosting, which needs a patch
(step 4b).

## 3. Write `scenes/<id>.json`

```json
{
  "piece": "<id>",
  "fps": 15,
  "start": 300,
  "loopSeconds": 120,
  "dissolveSeconds": 8,
  "threshold": 8,
  "fit": "cover",
  "snap": true,
  "focusX": 0.5,
  "focusY": 0.5,
  "notes": ["one line per time input and decision"]
}
```

- `fps`: use the piece's `meta.fps` unless there's a reason not to.
- `start`: seconds of piece time to skip (transients). 0 if none.
- `loopSeconds`: the clip length. Longer loops make the repeat less noticeable, but they
  cost package space in proportion (step 0). Alpine-dawn is about 5.8 KB/s zipped when
  lossless, and 1.8 KB/s at threshold 8.
- `dissolveSeconds`: how long the end of the clip blends into its start (cells
  switch one at a time in a fixed random order). 6 to 10 s works for slow scenes.
- `fit`: `cover` (fill a 16:9 screen, cropping) or `contain` (letterbox). Cover
  on a 2:1 piece crops about 5.5% per side.
- `snap`: round the cell pitch to whole pixels (default `true`). Leave it on:
  a fractional pitch fills the screen exactly but alternates cell sizes, which
  shows as a faint grid where big dots are dense. With snap, 720p uses 7 px cells
  (10 px ground-coloured bars top and bottom) and 1080p uses 11 px (a slight crop).
- `focusX` / `focusY`: where the crop is centred (0 = keep the left/top edge,
  1 = keep the right/bottom). Move it if the important part is near an edge.
- `threshold`: the change threshold, the main size lever (see "Compression options").
  0 is lossless. Start at 4, then judge on the TV.
- `shortLoopSeconds` (optional): shorter loops, for cells that repeat sooner than
  `loopSeconds`, for example `[40]` (see "Compression options").
- `settleSeconds` (optional): how long the threshold takes to fall to 0 before the wrap.
  Defaults to `dissolveSeconds`, so the catch-up happens inside the dissolve.
- `module` (optional): path to a patched copy of the piece (step 4b).

## 4. Render and check

```bash
make scene SCENE=<id>
```

Read the stats it prints:

- **`dissolve: blends N differing cells`** is how many cells differ between the two
  stretches the dissolve mixes. That's what the viewer sees morph. Mist and
  ripples are fine; a large, bright, structured layer (clouds, objects) is not.
  Find the culprit by region (diff frames at `start` and `start + loopSeconds`
  by row band) and fix it with a patch (step 4b).
- **`loop seam`** should be close to or below the **mean** changed cells. Much
  higher means the loop jumps. Fix by checking `start` (an unsettled transient),
  `loopSeconds` (an unmatched periodic term), or a longer `dissolveSeconds`.
- **`WARNING: frame 0 re-rendered differs`** means the piece isn't a pure
  function of `t`. See Lessons.
- **`frames.bin`**, the "zipped" figure: aim for about 250 KB (step 0). If it's
  bigger, see "Compression options".
- **`threshold N: ... lag behind ... mean look error`**: how many cells show a slightly
  stale colour, and by how much on average (0-255 RGB). Under about 1 has been hard to
  see in stills. Motion is what to judge on the TV.
- **Changed cells/frame p95/max**: the Roku draws these per frame. Alpine-dawn
  (about 270 mean, 470 max) used about 1 ms of a 66 ms budget on a Roku TV.

Then preview:

```bash
make preview SCENE=<id>
```

This decodes the data the way the player does, checks that the wrap record
restores frame 0 exactly, and writes 720p PNGs to `out/preview/`. Look at them
(frame 0, the middle, the last). Compare against the piece on ascii.rest/<id>.
Use `node tools/preview-scene.mjs <id> --screen 1080 <frame...>` for other frames
or 1080p. Frames inside the last `dissolveSeconds` show the blend.

Then run the tests:

```bash
make test-update
```

```bash
make test
```

A new scene has no snapshot yet, so `make test-update` records one. After that, `make test`
must pass. That run checks:

- The decode and the exact wrap.
- A seam no bigger than the p95 frame.
- Whole-pixel layouts that fill the screen.
- The atlas sizes.
- The 4 MB package limit.

### 4b. Patching the piece (only if the dissolve isn't enough)

Copy `node_modules/ascii.rest/dist/pieces/<id>.js` to `scenes/patches/<id>.js`,
edit the time terms, set
`"module": "scenes/patches/<id>.js"` in the config, and keep a comment at the top
of the patch listing every change. Keep patches minimal. Common fixes:

- **Scrolling texture** (`(x + t*speed) % W`): make the scroll wrap exactly once per
  loop, `speed = W / loopSeconds`. If that's much faster than the original,
  shrink the texture width W instead, keeping W at least as wide as the screen so
  the same shape never shows twice. When the texture is built with noise that wraps
  (`fbm(..., period)`), scale the periods with W and keep them **exact integers**
  (write `3`, not `240 * 0.0125`, which isn't exactly 3 in floating point).
- **Moving object:** move it on a path that returns to its start every `loopSeconds`.
- Re-render and check that the `blends` count for that region dropped.

## 5. Wire it up and test on the Roku

- `make build` renders and packages every `scenes/*.json`.
- `app/source/main.brs` plays one scene: `PlayScene("<id>")`. Choosing between several
  scenes isn't built yet. The options are random per start, rotating, or a setting in
  `RunScreenSaverSettings()`. Ask the user which they want the first time a second scene
  is added, then record the answer here.
- `make deploy SCENE=<id>` (needs `.env`), with `make console` open in another
  terminal. Start it from Settings > Theme > Screensavers > roku-dusk > Preview.
- To compare thresholds, run `make try SCENE=<id> THRESHOLD=<n>`. It renders with that
  value without saving it, and sideloads. Ask the user to watch the busiest moving parts
  (water, mist, twinkle) at a few values. Save the chosen one in the config, then
  `make scene SCENE=<id>` and `make test-update` (`make test` fails while an override is
  rendered).
- Ask the user for the console `roku-dusk stats:` lines. Check that "updates"
  equals "frames", "frames" matches "expected", and apply + present stays well under the
  budget. Watch at least one loop (`loops` counts them) to judge the seam by eye.

## 6. Update the store listing

In `store/listing.md`, add the scene to the scene list in the online description. Note
one or two good frames for store screenshots, and render them with
`node tools/preview-scene.mjs <id> --screen 1080 <frame>`.

## Compression options

These are listed in the order to try them. Whether a scene still looks right is a
judgement call made on the TV, so propose the option with its size and let the user
judge. Record what was chosen, and why, in the config's `notes`.

| Option | How | Cost | What to watch for |
|---|---|---|---|
| **Change threshold** | `threshold` in the config | Built in. alpine-dawn (no short loop): 1,170 KB lossless, 570 KB at 4, 360 KB at 8, 240 KB at 12 (zipped) | Moving bright things over a dark, still background leave **streaks**: a cell can stay up to `threshold` away from the background forever. In alpine-dawn the clouds streaked above 4. Subtle motion can also get calmer or steppier. |
| **Short loops** | `shortLoopSeconds` in the config, plus a patch (step 4b) that makes a busy layer repeat on that period | alpine-dawn's lake on a 40 s loop: 577 KB down to 225 KB at threshold 4 | A short loop must look natural when it repeats, so it suits texture (water, rain, twinkle), not distinct events. The patch changes the art slightly: show it on the TV. |
| **Shorter loop** | Lower `loopSeconds` (keep it a multiple of any periodic term, and re-check patches tied to it) | Size scales with the loop: 120 s instead of 200 s saves 40% | The repeat comes round more often, and the dissolve happens more often. Fine for scenes without a memorable event. |
| **Lower fps** | `fps` | 7.5 fps saves only about 20% after the change threshold | Visibly jerkier motion. A last resort. |

### Short loops

The renderer renders the whole clip, then puts each cell into the shortest of
`shortLoopSeconds` that it repeats on **exactly**, and stores it only for that long.
The rest stay in the main loop. What's on screen doesn't change, so a short loop can
never add a seam. It only saves space when a layer really repeats, and a piece's
layers usually don't, so this needs a patch. The render prints a `track` line per loop
with its cells, changes per frame and size: that shows whether the patch worked.

1. **Find the busy layer.** Count changed cells per 10-row band over a few hundred
   frames, then find the code that draws that band. To check how much of a band's
   motion comes from one time term, render a copy with that term frozen and count again
   (that's how alpine-dawn's ripples turned out to be 96% of the lake's changes).
2. **Make it repeat every S seconds.** S must divide `loopSeconds`, be a whole number
   of frames, and be a multiple of any periodic term the layer uses. For noise that
   drifts with `t`, crossfade it: sample at `tau = t mod S` and `tau - S`, blend by
   `tau / S`, and rescale so it keeps its contrast. alpine-dawn's patch has a
   `loopNoise` helper; copy it. Round `tau` (to a microsecond) so `t` and `t + S` give
   exactly the same value.
3. **Cut what ties it to the long loop.** Anything else in the layer that changes with
   `t` keeps its cells in the main loop: a reflection of a moving sky, a slow transient,
   a scrolling texture. Freeze those parts at one time (alpine-dawn's lake reflects a
   still picture of the sky from t=300), or accept that those cells stay in the main
   loop.
4. **Add S to `shortLoopSeconds`, render, and read the `track` lines.** If the short
   track is missing cells you expected, find them by row (a cell is in the short track
   only if every frame matches the frame S seconds later).
5. **Show the user on the TV.** Ask them to watch a full short loop and to compare the
   layer with the original's motion.

## 7. Record what you learned

Append to **Lessons** below: anything piece-specific that would have saved time
(a new kind of time input, a statefulness trap, a glyph set, a config value that
worked). Keep entries short and general. Update steps 0-6 if the procedure itself
changed.

## Lessons

- **alpine-dawn (Nov 2026):** the piece's nearest-palette LUT caches the first
  answer per color bucket, so a frame's colors depended on render history (the
  seam was 4x the mean). The renderer now does a warm-up pass over every needed
  time before the real pass; keep that. Settings: start 300, loop 120 (a multiple
  of the 8 s pulse), dissolve 8. Seam 231 against a mean of 269. 1.43 MB.
- **alpine-dawn, round 2:** the high cloud is big and bright, so blending two cloud
  positions in the dissolve looked awkward on the TV even though the seam stats were
  fine. Patched the cloud layer to repeat every 200 s (240-cell texture at 1.2
  cells/s); cloud cells differing across the dissolve went from 1,424 to 33. Loop is
  now 200 s, 2.31 MB. Also switched to whole-pixel cells (`snap`) after a visible
  grid at 7.2 px.
- **Package size (Nov 2026):** a new `frames.bin` format (1-byte skips instead of 2-byte
  cell indexes, with counts, skips and tiles in separate streams) cut alpine-dawn from
  1.95 MB to 1.17 MB zipped, losslessly. The change threshold does the rest. Settling
  the threshold to 0 over the last 2 s caused a burst of catch-up changes just before
  the wrap. Settling over the whole dissolve spreads it out, for about 5% more data.
  On the TV, thresholds above 4 left streaks behind the moving clouds, because a cell
  can stay up to `threshold` away from the night sky for good. Kept 4.
- **alpine-dawn, short loops (Nov 2026):** at threshold 4, the lake was about 80% of
  the data. A ripple patch alone saved only 16%: the lake reflects the moving clouds
  and mist, so most lake cells still never repeated. Having the lake reflect a still
  picture of the sky made the whole lake repeat every 40 s, giving 225 KB in all.
  Floating-point `t mod S` and a slow transient in the sun's road also kept stray
  cells out of the short loop until they were fixed (rounded `tau`, frozen warmth).
- **BrightScript compile errors (Nov 2026):** nothing checks BrightScript off the
  device, so a player change can fail only on install. `make deploy` then prints
  `Install Failure: Compilation Failed ... (line)`, and the old dev app is gone, so the
  screensaver disappears from the list. Keep player changes small. Watch for reserved
  words used as variable names (`pos`, `tab`, `to`, `step`, `next`, `stop`, `run`,
  `type`) and very long `print` lines: one `print` with 22 items failed with "Syntax
  Error" and compiled once it was split in two.
