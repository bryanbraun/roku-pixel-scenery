#!/usr/bin/env node
// Offline renderer: runs an ascii.rest piece in Node and writes the data the
// Roku player replays. Settings come from scenes/<id>.json (see
// .claude/skills/port-ascii-scene/SKILL.md for what each one means).
//
//   node tools/render-scene.mjs alpine-dawn
//
// Output (app/scenes/<id>/):
//   meta.json        grid, fps, frame count, ground colour, tile count, and one
//                    layout per roScreen size (cell pitch, crop offset, per-column
//                    and per-row pixel edges)
//   atlas_<h>.png    tiles for screen height <h>: one opaque slot per (dot glyph,
//                    palette colour), tile 0 = blank
//   frames.bin       records of: u16 count, then count x (u16 cell, u8 tile), LE.
//                    Record 0 = every non-blank cell of frame 0; records 1..N-1 =
//                    changes per frame; record N = "wrap" changes from frame N-1
//                    back to frame 0, so the clip loops without a cut.
//
// Seamless loop: frame i shows the piece at t = start + dissolve + i/fps. Over the
// last `dissolveSeconds`, cells switch one by one (random per-cell order) to the
// piece at t = start + (time into the dissolve), which is exactly the stretch of
// time just before frame 0. By the last frame every cell has switched, so the
// wrap back to frame 0 continues smoothly.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writePng } from "./png.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// roScreen surface sizes the player can be given (FHD UI and HD UI).
const SCREENS = [
  [1920, 1080],
  [1280, 720],
];

// Dot glyphs and their diameter as a fraction of the cell, measured from the
// web renderer's output (ui-monospace at cell / 0.6 px).
const GLYPHS = { "·": 0.25, "•": 0.5, "●": 0.95 };
const GLYPH_ORDER = Object.keys(GLYPHS);
const ATLAS_COLS = 16;

const id = process.argv[2];
if (!id) {
  console.error("usage: node tools/render-scene.mjs <scene-id>   (reads scenes/<scene-id>.json)");
  process.exit(1);
}
const configPath = join(ROOT, "scenes", `${id}.json`);
if (!existsSync(configPath)) throw new Error(`no scene config at scenes/${id}.json`);
const cfg = JSON.parse(readFileSync(configPath, "utf8"));

// A scene may point `module` at a locally patched copy of the piece (path
// relative to the repo root); otherwise the unmodified npm piece is used.
const piece = cfg.module
  ? await import(pathToFileURL(resolve(ROOT, cfg.module)).href)
  : await import(`ascii.rest/pieces/${cfg.piece}`);
const { meta } = piece;
const { cols, rows, palette, ground } = meta;
if (!palette || !ground) throw new Error(`${cfg.piece} has no palette/ground; only coloured pieces are supported`);
if ((meta.cell ?? 2) !== 1) throw new Error(`${cfg.piece} has non-square cells (cell=${meta.cell}); not supported yet`);

const fps = cfg.fps ?? meta.fps;
const start = cfg.start ?? 0;
const frameCount = Math.round(cfg.loopSeconds * fps);
const dissolveFrames = Math.round((cfg.dissolveSeconds ?? 0) * fps);
if (dissolveFrames >= frameCount) throw new Error("dissolveSeconds must be shorter than loopSeconds");
const N = cols * rows;
const P = palette.length;
const tileCount = 1 + GLYPH_ORDER.length * P;
if (tileCount > 255) throw new Error(`too many tiles (${tileCount}) for a u8 tile id`);
const tileOf = (ch, colorIndex) => {
  if (ch === " ") return 0;
  const g = GLYPH_ORDER.indexOf(ch);
  if (g < 0) throw new Error(`glyph ${JSON.stringify(ch)} has no tile yet (only dot glyphs are supported)`);
  return 1 + g * P + colorIndex;
};

const outDir = join(ROOT, "app", "scenes", id);
mkdirSync(outDir, { recursive: true });

// --- render ----------------------------------------------------------------
console.log(`${id}: ${cols}x${rows}, ${P} colours, ${frameCount} frames at ${fps} fps from t=${start}s, dissolve ${dissolveFrames} frames`);
let t0 = performance.now();
const frame = piece.default();
const setupMs = performance.now() - t0;

function tilesAt(frame, t) {
  const color = new Uint8Array(N);
  const text = frame(t, { color }).replace(/\n/g, "");
  if (text.length !== N) throw new Error(`t=${t}: expected ${N} cells, got ${text.length}`);
  const tiles = new Uint8Array(N);
  for (let k = 0; k < N; k++) tiles[k] = tileOf(text[k], color[k]);
  return tiles;
}

// Every time the clip needs: the main stretch, plus the earlier stretch the
// dissolve blends into.
const dissolveStart = frameCount - dissolveFrames;
const mainT = (i) => start + dissolveFrames / fps + i / fps;
const earlyT = (j) => start + j / fps;

// Pieces may cache work in ways that make a frame depend on what was rendered
// before it (alpine-dawn's nearest-palette LUT keeps the first answer per colour
// bucket). One warm-up pass over every needed time fills those caches, so the
// real pass is a pure function of t and the loop seam matches exactly.
t0 = performance.now();
for (let i = 0; i < frameCount; i++) tilesAt(frame, mainT(i));
for (let j = 0; j < dissolveFrames; j++) tilesAt(frame, earlyT(j));
const warmMs = performance.now() - t0;

// Deterministic per-cell order for the dissolve.
const order = new Float64Array(N);
for (let k = 0; k < N; k++) {
  let h = Math.imul(k ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  order[k] = ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function record(list) {
  const count = list.length / 2;
  if (count > 0xffff) throw new Error(`${count} changes overflow u16`);
  const buf = Buffer.alloc(2 + count * 3);
  buf.writeUInt16LE(count, 0);
  for (let j = 0; j < count; j++) {
    buf.writeUInt16LE(list[2 * j], 2 + j * 3);
    buf.writeUInt8(list[2 * j + 1], 4 + j * 3);
  }
  return buf;
}
function diff(a, b) {
  const list = [];
  for (let k = 0; k < N; k++) if (a[k] !== b[k]) list.push(k, b[k]);
  return list;
}

const chunks = [];
const changes = [];
let blendCells = 0; // cells that differ between the two stretches the dissolve blends
const used = new Set();
let first = null;
let prev = new Uint8Array(N); // all blank
t0 = performance.now();
for (let i = 0; i < frameCount; i++) {
  const cur = tilesAt(frame, mainT(i));
  if (i >= dissolveStart) {
    const j = i - dissolveStart; // 0 .. dissolveFrames-1
    const target = tilesAt(frame, earlyT(j));
    if (j === 0) blendCells = diff(cur, target).length / 2;
    const p = (j + 1) / dissolveFrames; // 1 on the last frame: fully switched
    for (let k = 0; k < N; k++) if (order[k] < p) cur[k] = target[k];
  }
  for (const v of cur) used.add(v);
  const list = diff(prev, cur);
  chunks.push(record(list));
  if (i > 0) changes.push(list.length / 2);
  if (i === 0) first = cur;
  prev = cur;
}
const seamList = diff(prev, first);
const drift = diff(first, tilesAt(frame, mainT(0))).length / 2;
if (drift) console.warn(`WARNING: frame 0 re-rendered differs in ${drift} cells; the piece is not a pure function of t even after warm-up`);
chunks.push(record(seamList));
const renderMs = performance.now() - t0;
const bin = Buffer.concat(chunks);
writeFileSync(join(outDir, "frames.bin"), bin);

// --- layouts and atlases, one per screen size ---------------------------------
const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
const groundRgb = hex(ground);
const SS = 4; // supersampling per axis for anti-aliased dots
const fit = cfg.fit ?? "cover";
const focusX = cfg.focusX ?? 0.5, focusY = cfg.focusY ?? 0.5;

// `snap` (default on) rounds the cell pitch to whole pixels, so every cell and dot
// is identical. A fractional pitch fills the screen exactly but alternates cell
// sizes (7,7,7,7,8 px at 7.2), which shows as a faint grid in dense areas.
const snap = cfg.snap ?? true;
const layouts = SCREENS.map(([W, H]) => {
  const exact = fit === "cover" ? Math.max(W / cols, H / rows) : Math.min(W / cols, H / rows);
  const pitch = snap ? Math.max(1, Math.round(exact)) : exact;
  const S = Math.ceil(pitch); // dot box; each atlas slot is S+2 with a 1px ground margin
  // Whole-pixel cell edges, and where each cell's rectangle sits inside its
  // dot box (the dot is centred on the cell's exact, fractional centre).
  const edges = (n) => {
    const e = Array.from({ length: n + 1 }, (_, i) => Math.round(i * pitch));
    const off = Array.from({ length: n }, (_, i) => e[i] - Math.round((i + 0.5) * pitch - S / 2));
    for (let i = 0; i < n; i++) {
      const size = e[i + 1] - e[i];
      if (off[i] < -1 || off[i] + size > S + 1) throw new Error(`cell ${i} does not fit its slot at pitch ${pitch}`);
    }
    return { e, off };
  };
  const x = edges(cols), y = edges(rows);
  const gridW = x.e[cols], gridH = y.e[rows];
  const atlas = `atlas_${H}.png`;
  writeAtlas(join(outDir, atlas), pitch, S);
  return {
    width: W,
    height: H,
    pitch,
    slot: S + 2,
    atlas,
    gridW,
    gridH,
    ox: Math.round((W - gridW) * focusX),
    oy: Math.round((H - gridH) * focusY),
    xs: x.e,
    ys: y.e,
    xo: x.off,
    yo: y.off,
  };
});

function writeAtlas(path, pitch, S) {
  const slot = S + 2;
  const aw = ATLAS_COLS * slot, ah = Math.ceil(tileCount / ATLAS_COLS) * slot;
  const rgba = new Uint8Array(aw * ah * 4);
  for (let tile = 0; tile < tileCount; tile++) {
    const sx0 = (tile % ATLAS_COLS) * slot, sy0 = Math.floor(tile / ATLAS_COLS) * slot;
    let ink = groundRgb, radius = 0;
    if (tile > 0) {
      ink = hex(palette[(tile - 1) % P]);
      radius = (GLYPHS[GLYPH_ORDER[Math.floor((tile - 1) / P)]] * pitch) / 2;
    }
    const c = 1 + S / 2; // dot centre within the slot
    for (let y = 0; y < slot; y++) {
      for (let x = 0; x < slot; x++) {
        let hit = 0;
        for (let sy = 0; sy < SS; sy++) {
          for (let sx = 0; sx < SS; sx++) {
            const dx = x + (sx + 0.5) / SS - c, dy = y + (sy + 0.5) / SS - c;
            if (dx * dx + dy * dy <= radius * radius) hit++;
          }
        }
        const a = hit / (SS * SS);
        const p = ((sy0 + y) * aw + sx0 + x) * 4;
        for (let ch = 0; ch < 3; ch++) rgba[p + ch] = Math.round(groundRgb[ch] + (ink[ch] - groundRgb[ch]) * a);
        rgba[p + 3] = 255;
      }
    }
  }
  writePng(path, aw, ah, rgba);
}

// --- meta -------------------------------------------------------------------
const version = JSON.parse(readFileSync(join(ROOT, "node_modules/ascii.rest/package.json"), "utf8")).version;
const sceneMeta = {
  id,
  name: meta.name,
  cols,
  rows,
  fps,
  frameCount,
  ground,
  tileCount,
  atlasCols: ATLAS_COLS,
  source: `ascii.rest v${version} (MIT, bas3line)${cfg.module ? `, patched: ${cfg.module}` : ""}`,
  layouts,
};
writeFileSync(join(outDir, "meta.json"), JSON.stringify(sceneMeta) + "\n");
// The scene is derived from MIT-licensed code; ship its notice alongside it.
writeFileSync(join(outDir, "LICENSE-ascii.rest.txt"), readFileSync(join(ROOT, "node_modules/ascii.rest/LICENSE")));

// --- stats ------------------------------------------------------------------
const sorted = [...changes].sort((a, b) => a - b);
const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
const mean = changes.reduce((a, b) => a + b, 0) / Math.max(1, changes.length);
const dissolvePeak = dissolveFrames ? Math.max(...changes.slice(dissolveStart - 1)) : 0;
console.log(`setup ${setupMs.toFixed(0)} ms, warm-up ${(warmMs / 1000).toFixed(1)} s, render ${(renderMs / frameCount).toFixed(1)} ms/frame`);
console.log(`frame 0: ${chunks[0].readUInt16LE(0)} non-blank cells`);
console.log(`changed cells/frame: mean ${mean.toFixed(0)}, p50 ${pct(0.5)}, p95 ${pct(0.95)}, max ${pct(1)}`);
console.log(`dissolve: blends ${blendCells} differing cells (lower = less visible), peak ${dissolvePeak} cells/frame`);
console.log(`loop seam: ${seamList.length / 2} cells (aim: close to the mean)`);
console.log(`tiles used: ${used.size} of ${tileCount}`);
for (const l of layouts) {
  console.log(`layout ${l.width}x${l.height}: pitch ${l.pitch.toFixed(2)} px, grid ${l.gridW}x${l.gridH} at (${l.ox}, ${l.oy})`);
}
console.log(`frames.bin: ${(bin.length / 1024 / 1024).toFixed(2)} MB (${(bin.length / cfg.loopSeconds / 1024).toFixed(0)} KB/s)`);
console.log(`wrote app/scenes/${id}/{meta.json,frames.bin,atlas_*.png}`);
