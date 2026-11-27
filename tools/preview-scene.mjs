#!/usr/bin/env node
// Decodes a rendered scene the same way the Roku player does and writes PNGs of
// what the TV shows (including the cover crop), to check the data before
// sideloading. It also verifies the loop: after the last frame, the wrap record
// must restore frame 0 exactly.
//
//   node tools/preview-scene.mjs alpine-dawn [--screen 720|1080] [frame ...]
//
// Default frames: 0, the middle, the first dissolve frame region, and the last.
import { readFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { inflateSync } from "node:zlib";
import { writePng } from "./png.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { screen: { type: "string", default: "720" } },
});
const [id, ...frameArgs] = positionals;
if (!id) {
  console.error("usage: node tools/preview-scene.mjs <scene-id> [--screen 720|1080] [frame ...]");
  process.exit(1);
}
const dir = join(ROOT, "app", "scenes", id);
const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
const layout = meta.layouts.find((l) => l.height === Number(values.screen));
if (!layout) throw new Error(`no layout for screen height ${values.screen}`);
const bin = readFileSync(join(dir, "frames.bin"));
const atlas = readPngRgba(readFileSync(join(dir, layout.atlas)));

const { cols, rows, atlasCols, frameCount } = meta;
const N = cols * rows;
const wanted = new Set(
  frameArgs.length ? frameArgs.map(Number) : [0, Math.floor(frameCount / 2), frameCount - 1],
);
const outDir = join(ROOT, "out", "preview");
mkdirSync(outDir, { recursive: true });

const groundRgb = [1, 3, 5].map((i) => parseInt(meta.ground.slice(i, i + 2), 16));
const tiles = new Uint8Array(N);
let off = 0;
const applyRecord = () => {
  const count = bin.readUInt16LE(off);
  off += 2;
  for (let j = 0; j < count; j++, off += 3) tiles[bin.readUInt16LE(off)] = bin[off + 2];
  return count;
};

let frame0 = null;
for (let f = 0; f < frameCount; f++) {
  applyRecord();
  if (f === 0) frame0 = tiles.slice();
  if (wanted.has(f)) save(`${id}-${values.screen}p-${String(f).padStart(4, "0")}.png`);
}
const seam = applyRecord();
if (off !== bin.length) throw new Error(`decoded ${off} of ${bin.length} bytes`);
const mismatched = tiles.reduce((n, t, k) => n + (t !== frame0[k] ? 1 : 0), 0);
if (mismatched) throw new Error(`wrap record leaves ${mismatched} cells different from frame 0`);
console.log(`decoded ${frameCount} frames + wrap (${bin.length} bytes); wrap changes ${seam} cells and restores frame 0 exactly`);

// Draws the current tiles the way AsciiPlayer.brs does, clipped to the screen.
function save(name) {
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

// Reads the unfiltered 8-bit RGBA PNGs that png.mjs writes.
function readPngRgba(buf) {
  let p = 8, width = 0, height = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString("ascii", p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") (width = data.readUInt32BE(0)), (height = data.readUInt32BE(4));
    if (type === "IDAT") idat.push(data);
    p += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) rgba.set(raw.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)), y * width * 4);
  return { width, height, rgba };
}
