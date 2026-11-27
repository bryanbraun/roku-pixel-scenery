#!/usr/bin/env node
// Decodes a rendered scene the same way the Roku player does and writes PNGs of
// what the TV shows (including the cover crop), to check the data before
// sideloading. It also verifies the loop: after the last frame, the wrap record
// must restore frame 0 exactly.
//
//   node tools/preview-scene.mjs alpine-dawn [--screen 720|1080] [frame ...]
//
// Default frames: 0, the middle, and the last. 1080p frames are 1920x1080, the
// Streaming Store screenshot size.
import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { writePng } from "./png.mjs";
import { ROOT, loadScene, decodeFrames, readPngRgba } from "./scene-data.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { screen: { type: "string", default: "720" } },
});
const [id, ...frameArgs] = positionals;
if (!id) {
  console.error("usage: node tools/preview-scene.mjs <scene-id> [--screen 720|1080] [frame ...]");
  process.exit(1);
}
const { dir, meta, bin } = loadScene(id);
const layout = meta.layouts.find((l) => l.height === Number(values.screen));
if (!layout) throw new Error(`no layout for screen height ${values.screen}`);
const atlas = readPngRgba(readFileSync(join(dir, layout.atlas)));

const { cols, rows, atlasCols, frameCount } = meta;
const N = cols * rows;
const wanted = new Set(
  frameArgs.length ? frameArgs.map(Number) : [0, Math.floor(frameCount / 2), frameCount - 1],
);
const outDir = join(ROOT, "out", "preview");
mkdirSync(outDir, { recursive: true });
const groundRgb = [1, 3, 5].map((i) => parseInt(meta.ground.slice(i, i + 2), 16));

const { wrap, mismatched } = decodeFrames(meta, bin, (f, tiles) => {
  if (wanted.has(f)) save(tiles, `${id}-${values.screen}p-${String(f).padStart(4, "0")}.png`);
});
if (mismatched) throw new Error(`wrap record leaves ${mismatched} cells different from frame 0`);
console.log(`decoded ${frameCount} frames + wrap (${bin.length} bytes); wrap changes ${wrap} cells and restores frame 0 exactly`);

// Draws the tiles the way AsciiPlayer.brs does, clipped to the screen.
function save(tiles, name) {
  const { width: W, height: H, xs, ys, xo, yo, ox, oy, slot } = layout;
  const rgba = new Uint8Array(W * H * 4);
  for (let p = 0; p < W * H; p++) rgba.set([...groundRgb, 255], p * 4);
  for (let k = 0; k < N; k++) {
    const c = k % cols, r = Math.floor(k / cols), t = tiles[k];
    const sx = (t % atlasCols) * slot + 1 + xo[c], sy = Math.floor(t / atlasCols) * slot + 1 + yo[r];
    const cw = xs[c + 1] - xs[c], ch = ys[r + 1] - ys[r];
    for (let y = 0; y < ch; y++) {
      const dy = oy + ys[r] + y;
      if (dy < 0 || dy >= H) continue;
      for (let x = 0; x < cw; x++) {
        const dx = ox + xs[c] + x;
        if (dx < 0 || dx >= W) continue;
        const src = ((sy + y) * atlas.width + sx + x) * 4;
        rgba.set(atlas.rgba.subarray(src, src + 4), (dy * W + dx) * 4);
      }
    }
  }
  writePng(join(outDir, name), W, H, rgba);
  console.log(`wrote out/preview/${name}`);
}
