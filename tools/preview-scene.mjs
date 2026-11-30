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
//
// For store screenshots, two options change the framing from what the TV shows:
//   --fit contain   the whole scene, scaled down to fit, with ground-colored bars
//                   (shows detail the TV's crop cuts off at the sides).
//                   --crop <px> scales it up so that many px go off each side,
//                   making the bars smaller; --focus-y 0 puts the bars at the bottom
//   --focus-x <0-1> where the crop sits, like focusX in the config (0 keeps the
//                   left edge, 1 the right); --focus-y likewise
import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { writePng } from "./png.mjs";
import { ROOT, loadScene, decodeFrames, readPngRgba } from "./scene-data.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    screen: { type: "string", default: "720" },
    fit: { type: "string", default: "cover" },
    "focus-x": { type: "string" },
    "focus-y": { type: "string" },
    crop: { type: "string", default: "0" },
  },
});
const [id, ...frameArgs] = positionals;
if (!id || !["cover", "contain"].includes(values.fit)) {
  console.error("usage: node tools/preview-scene.mjs <scene-id> [--screen 720|1080] [--fit contain [--crop px]] [--focus-x 0-1] [--focus-y 0-1] [frame ...]");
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

function save(tiles, name) {
  const { width: W, height: H, xs, ys } = layout;
  const gw = xs[cols], gh = ys[rows];
  let rgba;
  if (values.fit === "contain") {
    // Draw the whole grid, then scale it down to fit (less --crop px per side), and
    // place it by --focus-y (0: at the top, so the bars are all at the bottom).
    const s = Math.min(Math.min(W / gw, H / gh) * (1 + (2 * Number(values.crop)) / W), 1);
    const dw = Math.round(gw * s), dh = Math.round(gh * s);
    const small = resize(draw(tiles, gw, gh, 0, 0), gw, gh, dw, dh);
    rgba = draw(null, W, H, 0, 0);
    const x0 = Math.floor((W - dw) / 2), y0 = Math.round((H - dh) * Number(values["focus-y"] ?? 0.5));
    for (let y = Math.max(0, -y0); y < Math.min(dh, H - y0); y++)
      for (let x = Math.max(0, -x0); x < Math.min(dw, W - x0); x++)
        rgba.set(small.subarray((y * dw + x) * 4, (y * dw + x) * 4 + 4), ((y0 + y) * W + x0 + x) * 4);
  } else {
    const fx = values["focus-x"], fy = values["focus-y"];
    const ox = fx === undefined ? layout.ox : Math.round((W - gw) * Number(fx));
    const oy = fy === undefined ? layout.oy : Math.round((H - gh) * Number(fy));
    rgba = draw(tiles, W, H, ox, oy);
  }
  writePng(join(outDir, name), W, H, rgba);
  console.log(`wrote out/preview/${name}`);
}

// Draws the tiles the way AsciiPlayer.brs does onto a W x H ground, with the grid at
// (ox, oy), clipped. With tiles = null, just the ground.
function draw(tiles, W, H, ox, oy) {
  const { xs, ys, xo, yo, slot } = layout;
  const rgba = new Uint8Array(W * H * 4);
  for (let p = 0; p < W * H; p++) rgba.set([...groundRgb, 255], p * 4);
  for (let k = 0; tiles && k < N; k++) {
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
  return rgba;
}

// Area-averaging downscale (each output pixel averages the source pixels it covers).
function resize(src, sw, sh, dw, dh) {
  const axis = (sn, dn) => {
    // For each output index, the source indexes it covers and their weights.
    const scale = sn / dn, out = [];
    for (let d = 0; d < dn; d++) {
      const a = d * scale, b = a + scale, taps = [];
      for (let i = Math.floor(a); i < Math.min(sn, Math.ceil(b)); i++) taps.push([i, (Math.min(b, i + 1) - Math.max(a, i)) / scale]);
      out.push(taps);
    }
    return out;
  };
  const tx = axis(sw, dw), ty = axis(sh, dh);
  const rows = new Float32Array(dw * sh * 4);
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < dw; x++)
      for (const [i, w] of tx[x]) for (let c = 0; c < 4; c++) rows[(y * dw + x) * 4 + c] += src[(y * sw + i) * 4 + c] * w;
  const out = new Uint8Array(dw * dh * 4);
  for (let y = 0; y < dh; y++)
    for (let x = 0; x < dw; x++)
      for (let c = 0; c < 4; c++) {
        let v = 0;
        for (const [j, w] of ty[y]) v += rows[(j * dw + x) * 4 + c] * w;
        out[(y * dw + x) * 4 + c] = Math.min(255, Math.round(v));
      }
  return out;
}
