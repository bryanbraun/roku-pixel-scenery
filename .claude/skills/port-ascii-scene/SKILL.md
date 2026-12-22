---
name: port-ascii-scene
description: Port an ascii.rest piece (e.g. alpine-dawn, aurora-fjord) to the Pixel Scenery Roku screensaver - analyze its time inputs, write scenes/<id>.json, render it offline, check the loop seam and preview, and record lessons. Use when asked to add, port, convert or tune an ascii.rest scene for the Roku.
---

# Port an ascii.rest scene to Pixel Scenery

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

## 0. Size budget

Roku packages must be **4 MB or less**. Each scene's `frames.bin` (zipped) has:

- **A limit of 500 KB**, enforced by `make test`. A new scene isn't done until it's under.
- **A goal of 250 KB**, not enforced. Scenes need to average about 250 KB to fit, so
  most should reach it. A busy scene (aurora-fjord, snow-train) may stay between 250
  and 500 KB when getting lower would visibly hurt it.

`make build` prints each scene's size and the package total, and `make test` fails if the
package is over 4 MB. The 15 scenes in `README.md` nearly fill it, so check the total
before porting: if the new scene won't fit, tell the user, with the sizes of the
scenes that could make room.

**Compress on your own, then let the user judge.** Work through "Compression options"
in order, re-rendering after each, until the scene reaches 250 KB or the next option
would visibly change it. You don't need to ask before each step:

- Threshold 12 is the starting point. For a busy scene, threshold 16-32 with
  `dotThreshold` 100 (see "Change threshold").
- A patch that makes a layer repeat exactly is fine, as long as rates change by under
  about 10% and the previews look the same.

Stop and ask before anything the viewer would notice:

- A whole loop shorter than about 60 s.
- Stilling or removing something that moves.
- A threshold above 16 without `dotThreshold`, or above 32 with it.
- A lower fps.

When you report, give the size after each step. Every change still needs the user to
check it on the TV. Don't shrink a scene that's already been checked on the TV without
asking.

## 1. Check the piece is supported

The scenes are listed in `README.md`. Port another only when the user asks.

`make pieces` lists the pieces that pass the checks below. It marks the ones already
ported and the ones the user decided to skip (`SKIPPED` in `tools/list-pieces.mjs`).

**Where a piece's code comes from:**
- **npm:** most pieces are in the npm package, at
  `node_modules/ascii.rest/dist/pieces/<id>.js` (compiled and self-contained).
- **Website only:** pieces added to the website after the npm release (ascii.rest 0.4.0)
  aren't in the package. Each one's compiled code is at `https://ascii.rest/pieces/<id>.js`.
  Only with the user's OK, save it to `scenes/patches/<id>.js` with a header giving its URL
  and the date. Set `"module"` to that path, the same as for a patch. If you patch it
  later, list the changes in that header. `make pieces` includes pieces saved there.

The TypeScript source is on each piece's page at ascii.rest/<id>. To check a piece by
hand, read its code and check `meta`:

- `palette` and `ground` must be set (colored pieces only).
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
  "threshold": 12,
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
  cost package space in proportion (step 0). Scenes so far take 0.5 to 9 KB/s zipped at
  threshold 12, depending on how much moves.
- `dissolveSeconds`: how long the end of the clip blends into its start (cells
  switch one at a time in a fixed random order). 6 to 10 s works for slow scenes.
- `fit`: `cover` (fill a 16:9 screen, cropping) or `contain` (letterbox). Cover
  on a 2:1 piece crops about 5.5% per side.
- `snap`: round the cell pitch to whole pixels (default `true`). Leave it on:
  a fractional pitch fills the screen exactly but alternates cell sizes, which
  shows as a faint grid where big dots are dense. With snap, 720p uses 7 px cells
  (10 px ground-colored bars top and bottom) and 1080p uses 11 px (a slight crop).
- `focusX` / `focusY`: where the crop is centred (0 = keep the left/top edge,
  1 = keep the right/bottom). Move it if the important part is near an edge.
- `threshold`: the change threshold, the biggest size lever. Start at **12**. See
  "Change threshold" below for how it works.
- `dotThreshold` (optional): redraw a lit dot whose own color is off by more than this.
  100 removes the streaks that higher thresholds leave (see "Change threshold").
- `shortLoopSeconds` (optional): shorter loops, for cells that repeat sooner than
  `loopSeconds`, for example `[40]` (see "Compression options").
- `settleSeconds` (optional): how long the threshold takes to fall to 0 before the wrap.
  It defaults to `dissolveSeconds`, so the cells that are behind get corrected during
  the dissolve.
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
- **`frames.bin`**, the "zipped" figure: the goal is 250 KB and the limit is 500 KB
  (step 0). If it's bigger, see "Compression options".
- **`threshold N: ... lag behind ... mean look error`**: how many cells show a slightly
  out-of-date color, and how far off they are on average (0-255 RGB). Scenes that looked
  right on the TV were under about 1.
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
- A seam no bigger than a busy frame near the end (p95, plus 10%).
- Whole-pixel layouts that fill the screen.
- The atlas sizes.
- The 500 KB limit per scene and the 4 MB package limit.

### 4b. Patching the piece (only if the dissolve isn't enough)

Copy `node_modules/ascii.rest/dist/pieces/<id>.js` to `scenes/patches/<id>.js` (a
website-only piece is already there), edit the time terms, set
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

- `make build` renders and packages every `scenes/*.json`. There's nothing to wire up:
  `app/source/main.brs` plays a random scene from the package each time the screensaver
  starts.
- `make deploy SCENE=<id>` (needs `.env`) packages only that scene, so the user sees it
  every time. Have `make console` open in another terminal: it prints
  `pixel-scenery: playing <id>`. Start it from Settings > Theme > Screensavers > Pixel Scenery > Preview.
- To try another threshold on the TV, run `make try SCENE=<id> THRESHOLD=<n>` (or
  `DOT_THRESHOLD=<n>`, or both). It renders with that value without saving it, and
  sideloads. Ask the user to watch the busiest moving parts (water, mist, twinkle) and
  anything bright moving over a dark sky. Save the chosen value in the config, then run
  `make scene SCENE=<id>` and `make test-update`. Both overrides also work with
  `make build` and `make deploy`: a scene is re-rendered whenever they differ from its
  last render, and building without them goes back to the config's values.
- Ask the user for the console `pixel-scenery stats:` lines. Check that "updates"
  equals "frames", "frames" matches "expected", and apply + present stays well under the
  budget. Watch at least one loop (`loops` counts them) to judge the seam by eye.

## 6. Update the store screenshots

1. Pick two or three candidate frames that show the scene at its best (for example the
   aurora at its brightest). Avoid frames inside the last `dissolveSeconds`, which
   could show a blend.
   - Look at the whole scene too, not just the TV's crop. If the sides hold something
     worth seeing (trees or kelp framing the scene, a moon near the edge), use the
     options in step 2.
   - For brief events, such as a meteor that lasts under 1 s, work out when they
     happen. Clip frame `i` shows the piece at `t = start + dissolveSeconds + i/fps`,
     not `start + i/fps`. Random frames will almost always miss them.
2. Render them at the store size, 1920×1080:
   `node tools/preview-scene.mjs <id> --screen 1080 <frame> <frame> ...`. They're written
   to `out/preview/<id>-1080p-<frame>.png`.
   - `--fit contain` shows the whole scene, scaled down, with bars at the top and bottom.
     `--crop <px>` scales it back up so that many px go off each side (smaller bars), and
     `--focus-y 0` puts the bars all at the bottom. The user preferred bars only at the
     bottom (alpine-dawn) or none at all (deep-reef).
   - `--focus-x <0-1>` (or `--focus-y`) moves the crop.
3. Copy them to `store/` with the same name.
4. Remind the user to review them and delete any that don't need to be kept.

Re-render the screenshot whenever the scene's look changes (a patch, a new `start` or
loop length, a threshold), since the same frame number then shows something different.

## Compression options

These are listed in the order to try them. Whether a scene still looks right is a
judgement call made on the TV, so propose the option with its size and let the user
judge. Record what was chosen, and why, in the config's `notes`.

**First, find where the data goes.** Render the scene once per time term with that term
frozen (a patch copy where, say, the stars use a fixed `t`), and compare the zipped
sizes. The biggest term is often not the most visible one: in kyoto-dusk the drifting
clouds were 4% of the data and the lantern's flicker half of it. In desert-night the
meteors were about 1% and the star twinkle and sand glints the rest.

| Option | How | Cost | What to watch for |
|---|---|---|---|
| **Change threshold** | `threshold` in the config: 12 to start; for a busy scene over the limit, 16-32 with `dotThreshold` 100 | 4 to 12 saved 12-35% per scene: alpine-dawn 225 to 150 KB, kyoto-dusk 263 to 191 KB. With `dotThreshold` 100, raising the threshold by 8-16 saved another 5-15% in most scenes (aurora-fjord: 546 KB at 16, 486 KB at 32) | Subtle motion can look calmer or steppier, and without `dotThreshold`, small dots leave faint streaks. On the TV, 24 (cloud-sea, storm-plains) and 32 (aurora-fjord) with `dotThreshold` 100 looked the same as 16. |
| **Short loops** | `shortLoopSeconds` in the config, plus a patch (step 4b) that makes a busy layer repeat on that period | alpine-dawn's lake on a 40 s loop: 577 KB down to 225 KB at threshold 4 | A short loop must look natural when it repeats, so it suits texture (water, rain, twinkle), not distinct events. The patch changes the art slightly: show it on the TV. |
| **Shorter loop** | Lower `loopSeconds` (keep it a multiple of any periodic term, and re-check patches tied to it) | Size scales with the loop: 120 s instead of 200 s saves 40% | The repeat comes round more often, and the dissolve happens more often. Fine for scenes without a memorable event. A patch that makes the whole scene repeat exactly (no dissolve) makes short loops look seamless: kyoto-dusk went from 120 s to 60 s that way. |
| **Faster motion** | Speed up the thing that sets the loop (a turning planet, say) | Little: a spinning globe was 213 KB at 150 s and 179 KB at 84 s, because each turn costs about the same | Only worth it for scenes with nothing else to cut. |
| **Lower fps** | `fps` | 7.5 fps saves only about 20% after the change threshold | Visibly jerkier motion. A last resort. |

### Change threshold

Most changes in a frame are tiny color shifts. With a threshold, the renderer
redraws a cell only when what's on screen differs from the piece by more than
`threshold`. The difference is measured on the cell's look: the dot's color blended
with the ground by the dot's size, as an RGB distance on a 0-255 scale. A cell that
changes slowly gets redrawn whenever its accumulated change crosses the threshold,
so it moves in small steps instead of every frame. 0 is lossless.

Four things stop cells from staying wrong:

- **Vanishing dots (always on):** a dot that should disappear is always cleared. The
  look blends a dot with the ground by its area, and `·` covers only 5% of its cell,
  so even a bright `·` measures within 16 of blank. On the TV a lit dot on a dark
  ground is plainly visible, so without this rule, trailing edges left streaks of dots
  (cloud-sea's cloud edges, aurora-fjord) that grew with the threshold. Clearing them
  costs 1-3%. Dots that appear late aren't noticeable, and always drawing them cost
  5-30%, so that isn't done.
- **Dot threshold (`dotThreshold`, off by default):** a lit dot is redrawn when its
  own color (not blended with the ground) is off by more than this RGB distance. For
  the same reason, a `·` far from its true color (bright yellow that should be faint
  grey) can measure under 4, and inside moving color catch-up never fires. On the TV
  this showed as faint streaks of stale dots (cloud-sea, aurora-fjord) at every
  threshold down to 4, which all cleared just before the wrap. 100 removed them on the
  TV, for 10-15% more data at the same threshold, and it lets the threshold go higher
  (see the table above). 80 cost about twice as much again. Try it with
  `make try SCENE=<id> DOT_THRESHOLD=<n>`.
- **Catch-up (always on):** once a cell's true color has stayed the same for 3 s,
  it's redrawn even if it's within the threshold. Without this, a cell could stay up
  to `threshold` away from a still background forever. Behind moving clouds on a
  dark sky that showed as streaks, which kept alpine-dawn at threshold 4 before
  catch-up existed. With it, any streak fades within 3 s. Cells that keep moving
  never trigger it, so it costs little: 2-5% at threshold 12 in most scenes, and
  about 50% in alpine-dawn, whose sky is mostly still. A shorter catch-up costs more
  (alpine-dawn at 12: 150 KB at 3 s, 196 KB at 1.5 s), and 3 s already looked right.
  The value is `CATCH_UP_SECONDS` in `tools/render-scene.mjs`.
- **Settling:** over the last `settleSeconds` the threshold falls to 0. Every cell
  then catches up, and the loop wraps exactly onto frame 0.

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

Sizes and settings for each scene are in its config's `notes`. These are the lessons
that apply beyond one scene.

**Rendering**

- **Pieces can keep state.** alpine-dawn's palette lookup cached its first answer, so
  a frame's colors depended on what was rendered before it. The seam came out at 4x
  the mean. The renderer now renders every needed time once before the real pass.
  Keep that warm-up, and treat `WARNING: frame 0 re-rendered differs` as a bug.
- **Use whole-pixel cells (`snap`).** A 7.2 px pitch showed a visible grid on the TV.
- **Faint `·` detail shows more on the TV than on the website.** The website draws `·`
  as a tiny font character, and ours is a quarter of the cell wide, on a brighter
  screen. In aurora-fjord, a glow tinting the sky's small dots under the moving
  curtain looked like a trail, even at threshold 0. The fix was to tighten the glow in
  the patch. When something trails on the TV, render with `THRESHOLD=0` first, to
  rule out the threshold.
- **Measuring with `node tools/render-scene.mjs` directly leaves its render in
  `app/scenes/`, and `make build` doesn't know.** Make re-renders only when a file or
  a `THRESHOLD`/`DOT_THRESHOLD` given to make changes, so an experiment's render
  (an env override, a frozen term) gets packaged as if it were the config's. After
  experiments, run `make scene SCENE=<id>` for each scene you touched, and check with
  `make test`, which fails on a leftover override.

**Loops and patches**

- **Blending two big layers looks bad, even when the numbers look fine.** Dissolving
  two positions of alpine-dawn's bright cloud looked awkward. Dissolving two different
  auroras looked speckled, like two images interleaved. The fix is to make that layer,
  or the whole scene, repeat exactly. The render then reports `blends 0`.
- **How to make something repeat exactly:**
  - Round every sine to whole cycles per loop (`Q()` in the deep-reef and
    aurora-fjord patches).
  - Crossfade noise that drifts with `t` (`loopNoise`). Clamp it to 0-1 when it
    goes into `pow()`.
  - Take `t` mod LOOP once at the top of the frame, rounded to a microsecond.
    Floating-point `t mod S` otherwise keeps stray cells from matching.
  - A rate change under about 8% wasn't visible in previews. Where a whole extra
    cycle would be too fast, tie the layer to something else instead (a planet's
    clouds can turn with its ground).
- **Things that keep a layer out of a short loop:**
  - A reflection of something on a longer loop. alpine-dawn's lake now reflects a
    still picture of the sky.
  - A slow transient.
  - Anything that crosses the whole screen, such as petals or specks. Either loop
    those too or the short loop saves little.
- **Ways to loop moving objects without changing the look much:**
  - Wrap each object after it travels `speed * LOOP`, and add more objects to make
    up for the time each spends off screen (kyoto-dusk's petals: 50 to 90).
  - Let drifting specks fade in and out over one short loop, then start again
    where they began (deep-reef).
  - Crossfaded patterns (deep-reef's caustics) soften slightly halfway through the
    loop. That passed on the TV.
- **The biggest data cost is rarely the most visible motion.** Measure with
  frozen-term renders before choosing what to cut (see "Compression options").
- **A `// comment` added in the middle of an expression** comments out the rest of
  the line. Put patch comments at the end of a statement, or in the header.

**Making whole scenes repeat**

- **Start from the loop helpers.** Most patches begin with the same
  three: `wrap` (t mod P, rounded), `Qp` (a rate rounded to whole cycles per P) and
  `xfade` (a drifting value crossfaded over P, keeping its contrast). Copy them from
  any patch, such as `scenes/patches/night-coast.js`, and wrap `t` once at the top of
  the frame.
- **Crossfade before any threshold.** Clouds are usually stored as `smooth(density)`.
  Crossfading that shows two faded copies, so store the raw density (and any lighting
  difference) and crossfade those, then apply `smooth`. Do the same with heights
  built from noise: cloud-sea's billows stayed heaped only once the noise was
  crossfaded before the `pow`/`smooth` that heaps it.
- **Wrapping objects (raindrops, flakes, cars, birds):** keep each one's speed and
  wrap it after a whole number of trips per loop (`span = v * S / floor(v * S / span)`).
  That only lengthens its time out of sight, so make more of them until as many are
  on screen as before.
- **Objects too slow to cross in time** (far snowflakes, floating diyas): let each one
  travel for one loop, fading in and out over 3 s, then start again where it began.
- **Anything chosen per trip must cycle with the loop too.** lantern-lake's close
  lanterns rose once per loop, but each trip still picked a new start (`hash(lap)`),
  and the first trip was special (`lap < 0` waited below the frame). A lantern in
  flight at the piece's wrap jumped sideways or vanished. The render can't see this:
  the clip still repeats exactly (`blends 0`), and the jump falls mid-clip, at
  `t = LOOP`, not at the seam. Look for one frame with far more changes than the rest
  (`max` in "changed cells/frame" at `THRESHOLD=0`), and use `lap % n` or a fixed
  value for anything indexed by the trip.
- **Layers that overlap must share the shortest loop.** snow-train's three snow layers
  on loops of 20, 40 and 120 s kept almost every cell on the 120 s loop. A cell only
  goes in a short loop if everything drawn in it repeats.
- **A sea that mirrors a moving sky** can mirror a still picture of it instead, taken
  by rendering one frame while the piece is set up (ocean-sunset).
- **Random stutters** (`hash(floor(t * 15))`) repeat only if they count time within
  their own cycle, not from the start.
- **Some pieces already repeat.** tokyo-rain's walker and traffic light cycle every
  24 s, and night-coast's beam every 8 s: a whole loop of that length changes nothing
  a viewer would notice.
- **What stays expensive:** lightning (each flash relights most of the screen),
  falling snow and rain, and a whole sea of drifting cloud. A higher threshold barely
  helps these (3-8% at 16), so the loop length is what sets their size. Threshold 16
  helped most where light changes gradually: lantern glow, rivers and reflections
  (11-15%).
- **Two quick checks while patching:**
  - Render with one term's `t` frozen to see what each term costs (see "Compression
    options").
  - Compare each frame with the frame S seconds later, counting the cells that differ
    by row band. That shows which layer keeps cells out of a short loop.

**The Roku player**

- **BrightScript only compiles on the device.** A broken player change shows as
  `Install Failure: Compilation Failed ... (line)` on `make deploy`, and the old dev
  app is removed. Keep player changes small.
  - Don't use reserved words as variable names (`pos`, `tab`, `to`, `step`, `next`,
    `stop`, `run`, `type`).
  - Split long `print` lines: one with 22 items failed with "Syntax Error".
