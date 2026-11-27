# Architecture

Pixel Scenery is a Roku screensaver that plays a collection of animated dot-art scenes
from [ascii.rest](https://ascii.rest/#scenes) (MIT). The goal is a screensaver in the
Roku Streaming Store that works on any Roku device. This doc covers why it's built the way it is and
the constraints that shape future work. For the workflow, see [README.md](README.md). For
adding a scene, see [the porting skill](.claude/skills/port-ascii-scene/SKILL.md).

## Render offline, replay on the Roku

Each ascii.rest piece is a JavaScript function, `frame(t)`. It returns a 200×100 grid of
dot glyphs (`" ·•●"`), each with a palette colour. A frame costs about 3 million operations
(noise, blending, dithering, palette lookup). BrightScript is interpreted, so running pieces
live on a Roku isn't realistic.

Instead:

1. **`tools/render-scene.mjs`** runs the piece in Node and records one loop of frames.
2. **`app/source/AsciiPlayer.brs`** replays them. It keeps a persistent offscreen
   `roBitmap` canvas and, each frame, copies a small dot image from an atlas for every cell
   that changed (about 1.3% of the grid). Then it draws the canvas to the double-buffered
   `roScreen` and swaps.

A bitmap must not be modified after it's drawn from until the next `SwapBuffers()`. So
the order is: apply the changes to the canvas, draw the canvas to the screen, then swap.

Approaches ruled out:

| Approach | Why it was ruled out |
|---|---|
| SceneGraph nodes | About 20,000 nodes, one per cell. |
| Pre-rendered frame images | Far too large. |
| `AnimatedImage` (GIF or WebP) | Roku describes it as meant for small, low-frame-rate animations. |
| Video | Screensavers aren't allowed to play video. |

## Scene data (`app/scenes/<id>/`, generated)

- **`frames.bin`:**
  - Format: records of `u16 count`, then `count × (u16 cell, u8 tile)`, little-endian.
  - Record 0 is all of frame 0. Records 1..N-1 are the cells that changed in each frame.
  - Record N is the **wrap**: the changes from the last frame back to frame 0.
- **`atlas_<h>.png`:** one anti-aliased dot per (glyph, palette colour), drawn on the
  ground colour, for each screen height. Tile 0 is blank. Tile ids fit in a byte, so a
  piece can have at most 84 colours.
- **`meta.json`:** the grid size, fps and ground colour. It also has one **layout** per
  `roScreen` size (1920×1080 and 1280×720), giving:
  - the cell pitch
  - the cell edges in pixels
  - the crop offset

## Design decisions

- **Seamless loop with a dissolve:**
  - The clip starts at `start`, after the piece's warm-up transients.
  - Over the last `dissolveSeconds`, cells switch one at a time, in a fixed random order,
    to the piece's frames from just before frame 0. So the wrap is no bigger than an
    ordinary frame.
  - Large, bright moving layers would visibly morph in a dissolve. Those are patched to
    repeat exactly once per loop (`scenes/patches/`).
- **A warm-up pass before rendering:** some pieces cache results in ways that make a frame
  depend on what was rendered before it. For example, alpine-dawn caches its palette
  lookups. The renderer renders every needed time once, then renders for real, so the
  output is a pure function of `t`. It warns if frame 0 re-renders differently.
- **Cover fit with whole-pixel cells (`snap`):**
  - Scenes are 2:1, and filling a 16:9 screen crops the sides.
  - A fractional cell pitch (7.2 px) fills the screen exactly but alternates 7 and 8 px
    cells, which shows as a visible grid on a TV. So the pitch is rounded: 7 px at 720p,
    which leaves 10 px ground-coloured bars top and bottom, and 11 px at 1080p.
- **The player redraws only when a frame changed.** Its clock is time-based: if it falls
  behind, it applies several frames of changes before a single screen update.

## Measured performance

These are alpine-dawn's numbers: 15 fps, 3,000 frames, a 200 s loop.

- **Data:**
  - About 264 changed cells per frame on average (p95 355, max 438).
  - `frames.bin` is 2.31 MB, and about 2.0 MB once zipped.
- **On a Philips Roku TV (720p UI):**
  - Applying a frame takes about 1–3 ms, and presenting it under 1 ms.
  - The budget at 15 fps is 66 ms, so the player is roughly 95% idle.
  - Low-end Roku devices haven't been measured yet.

## Constraints and open questions

- **Package size (the main constraint):** Roku certification 3.7 requires the package to
  be **4 MB or less**. alpine-dawn alone makes the package 2.1 MB, so a second scene at
  the same settings won't fit. `make test` enforces the limit. Options, roughly from
  cheapest to largest:
  - Shorter loops or a lower fps per scene.
  - A more compact encoding. For example, store each changed cell as a 1-byte skip
    instead of a 2-byte cell index. `xz` shrinks `frames.bin` to 1.37 MB, which shows
    there's slack.
  - Download scene data at runtime instead of shipping it in the package. This needs
    hosting and network access.
- **Choosing a scene:** `main.brs` plays one hard-coded scene. A collection needs a rule:
  random per start, rotating, or a choice in `RunScreenSaverSettings()`.
- **Pieces the pipeline can't port yet:**
  - Pieces that draw letters or lines need a font-rendered atlas.
  - `cell: 2` pieces need a different layout.
  - `make pieces` lists the 15 pieces that work today.
- **Low-end devices:** memory and draw speed haven't been tested beyond one Roku TV.

If draw speed ever becomes a problem, there are levers:

- 10 fps.
- Updating busy regions on alternate frames.
- Loading `frames.bin` in chunks.
