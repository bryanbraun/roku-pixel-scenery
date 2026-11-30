#!/usr/bin/env node
// Offline renderer: runs an ascii.rest piece in Node and writes the data the
// Roku player replays. Settings come from scenes/<id>.json (see
// .claude/skills/port-ascii-scene/SKILL.md for what each one means).
//
//   node tools/render-scene.mjs alpine-dawn
//
// Output (app/scenes/<id>/):
//   meta.json        grid, fps, frame count, ground color, tile count, and one
//                    layout per roScreen size (cell pitch, crop offset, per-column
//                    and per-row pixel edges)
//   atlas_<h>.png    tiles for screen height <h>: one opaque slot per (dot glyph,
//                    palette color), tile 0 = blank
//   frames.bin       one or more tracks (meta.tracks). Each track owns a set of
//                    cells and loops on its own: the main track over the whole clip,
//                    and one per `shortLoopSeconds` entry (see "Short loops" below).
//                    A track of P frames has P+1 records: record 0 = its non-blank
//                    cells in frame 0; records 1..P-1 = its changes per frame; record
//                    P = "wrap" changes from frame P-1 back to frame 0, so it loops
//                    without a cut. Records are stored as three streams per track,
//                    grouped by kind (all counts, then all skips, then all tiles) so
//                    that zip compresses each kind well; meta.tracks has the offsets:
//                      counts  u16 LE per record: how many cells it changes
//                      skips   per changed cell, the gap since the previous changed cell
//                              in that record (cell index - previous - 1, starting at
//                              -1). 255 means "255 more, then read another skip byte".
//                      tiles   u8 per changed cell: its new tile
//
// Short loops (`shortLoopSeconds`, optional): after rendering the whole clip, each
// cell goes into the shortest listed loop that it repeats on exactly, and is only
// stored for that long. Cells that don't repeat stay in the main track. The output
// on screen is identical; only the storage shrinks. A busy layer only repeats if
// the piece makes it repeat, which usually needs a patch (see the porting skill).
//
// Change threshold (lossy, `threshold` in the config, default 0 = lossless): a cell
// is only updated when its new look differs from what's on screen by more than
// `threshold` (RGB distance of the dot's color blended with the ground by its
// area). Small changes accumulate until they cross it. Over the last
// `settleSeconds` (default: the dissolve) it falls to 0, so the backlog drains
// inside the dissolve and the wrap lands exactly on frame 0. THRESHOLD=<n> in the
// environment overrides the config, for trying values (`make try`, or
// THRESHOLD=<n> with `make build` or `make deploy`).
// Catch-up (always on, CATCH_UP_SECONDS): a cell whose piece color has stayed the
// same for 3 s is updated even if it is within the threshold. Without it, a cell
// can stay up to `threshold` away from a still background for good, which shows as
// streaks behind moving things on a dark sky. Moving areas keep changing, so they
// still save nearly as much. Shorter catch-ups cost more data for little gain.
// Vanishing dots (always on): a cell whose dot should disappear is always cleared.
// The look blends a dot with the ground by its area, and the smallest dot covers
// only 5% of its cell, so even a bright one can be within the threshold of blank.
// On the TV a lit dot on a dark ground is plainly visible, so trailing edges left
// streaks of dots behind them until catch-up (cloud-sea, aurora-fjord at 16). Only
// vanishing matters: a dot that appears a little late isn't noticeable, and
// clearing costs only 1-3% (always drawing appearing dots cost 5-30%).
// Dot threshold (`dotThreshold` in the config, default 0 = off; DOT_THRESHOLD=<n> in
// the environment overrides it): a lit dot is redrawn when its own color (not
// blended with the ground) is off by more than this RGB distance. For the same
// reason as vanishing dots, a small dot whose color is far off can measure under
// the threshold, and inside moving color catch-up never fires, so it stays wrong
// until the loop's settle. On the TV that showed as faint streaks of stale dots
// (cloud-sea, aurora-fjord) that vanished at the seam.
//
// Seamless loop: frame i shows the piece at t = start + dissolve + i/fps. Over the
// last `dissolveSeconds`, cells switch one by one (random per-cell order) to the
// piece at t = start + (time into the dissolve), which is exactly the stretch of
// time just before frame 0. By the last frame every cell has switched, so the
// wrap back to frame 0 continues smoothly.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateRawSync } from "node:zlib";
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
if (!palette || !ground) throw new Error(`${cfg.piece} has no palette/ground; only colored pieces are supported`);
if ((meta.cell ?? 2) !== 1) throw new Error(`${cfg.piece} has non-square cells (cell=${meta.cell}); not supported yet`);

const fps = cfg.fps ?? meta.fps;
const start = cfg.start ?? 0;
const frameCount = Math.round(cfg.loopSeconds * fps);
const dissolveFrames = Math.round((cfg.dissolveSeconds ?? 0) * fps);
if (dissolveFrames >= frameCount) throw new Error("dissolveSeconds must be shorter than loopSeconds");
const N = cols * rows;
const P = palette.length;
const envOr = (name, value) => (process.env[name] !== undefined && process.env[name] !== "" ? Number(process.env[name]) : value);
const threshold = envOr("THRESHOLD", cfg.threshold ?? 0);
if (!(threshold >= 0)) throw new Error(`threshold must be a number >= 0, got ${process.env.THRESHOLD ?? cfg.threshold}`);
const dotThreshold = envOr("DOT_THRESHOLD", cfg.dotThreshold ?? 0);
if (!(dotThreshold >= 0)) throw new Error(`dotThreshold must be a number >= 0, got ${process.env.DOT_THRESHOLD ?? cfg.dotThreshold}`);
const settleFrames = Math.round((cfg.settleSeconds ?? cfg.dissolveSeconds ?? 2) * fps);
const CATCH_UP_SECONDS = 3;
const catchUp = Math.round(CATCH_UP_SECONDS * fps);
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
console.log(`${id}: ${cols}x${rows}, ${P} colors, ${frameCount} frames at ${fps} fps from t=${start}s, dissolve ${dissolveFrames} frames, threshold ${threshold}${dotThreshold ? `, dot threshold ${dotThreshold}` : ""}`);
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
// before it (alpine-dawn's nearest-palette LUT keeps the first answer per color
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

// How each tile looks from a distance: its ink color blended with the ground by
// the dot's share of the cell. Used by the change threshold.
const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
const groundRgb = hex(ground);
const looks = [groundRgb];
for (let tile = 1; tile < tileCount; tile++) {
  const ink = hex(palette[(tile - 1) % P]);
  const d = GLYPHS[GLYPH_ORDER[Math.floor((tile - 1) / P)]];
  const area = (Math.PI / 4) * d * d;
  looks.push(ink.map((v, ch) => groundRgb[ch] + (v - groundRgb[ch]) * area));
}
const lookDist = (a, b) => Math.hypot(looks[a][0] - looks[b][0], looks[a][1] - looks[b][1], looks[a][2] - looks[b][2]);
// Each tile's own dot color (the ground for blank), for the dot threshold.
const inks = [groundRgb];
for (let tile = 1; tile < tileCount; tile++) inks.push(hex(palette[(tile - 1) % P]));
const inkDist = (a, b) => Math.hypot(inks[a][0] - inks[b][0], inks[a][1] - inks[b][1], inks[a][2] - inks[b][2]);

// Encodes records (lists of [cell, tile, cell, tile, ...] in cell order) as the
// three streams described at the top.
function encode(records) {
  const counts = Buffer.alloc(records.length * 2);
  const skips = [], tiles = [];
  records.forEach((list, r) => {
    const count = list.length / 2;
    if (count > 0xffff) throw new Error(`${count} changes overflow u16`);
    counts.writeUInt16LE(count, r * 2);
    let last = -1;
    for (let j = 0; j < list.length; j += 2) {
      let gap = list[j] - last - 1;
      while (gap >= 255) skips.push(255), (gap -= 255);
      skips.push(gap);
      tiles.push(list[j + 1]);
      last = list[j];
    }
  });
  return { counts, skips: Buffer.from(skips), tiles: Buffer.from(tiles) };
}
function diff(a, b) {
  const list = [];
  for (let k = 0; k < N; k++) if (a[k] !== b[k]) list.push(k, b[k]);
  return list;
}

// --- render the clip ---------------------------------------------------------
const clip = []; // tiles per frame, after the dissolve
let blendCells = 0; // cells that differ between the two stretches the dissolve blends
const used = new Set();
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
  clip.push(cur);
}
const drift = diff(clip[0], tilesAt(frame, mainT(0))).length / 2;
if (drift) console.warn(`WARNING: frame 0 re-rendered differs in ${drift} cells; the piece is not a pure function of t even after warm-up`);
const renderMs = performance.now() - t0;

// --- tracks: each cell goes into the shortest loop it repeats on ---------------
const tracks = [{ loopSeconds: cfg.loopSeconds, frames: frameCount, cells: [] }];
for (const sec of [...(cfg.shortLoopSeconds ?? [])].sort((a, b) => a - b)) {
  const frames = Math.round(sec * fps);
  if (Math.abs(frames - sec * fps) > 1e-9 || frameCount % frames !== 0) {
    throw new Error(`shortLoopSeconds ${sec} must be a whole number of frames that divides loopSeconds`);
  }
  tracks.push({ loopSeconds: sec, frames, cells: [] });
}
for (let k = 0; k < N; k++) {
  let home = tracks[0];
  for (const tr of tracks.slice(1)) {
    let repeats = true;
    for (let i = 0; i + tr.frames < frameCount && repeats; i++) repeats = clip[i][k] === clip[i + tr.frames][k];
    if (repeats) {
      home = tr;
      break;
    }
  }
  home.cells.push(k);
}

// Records for one track. Frame 0 is exact; later frames skip changes below the
// threshold, which falls to 0 over the track's last settle frames so the backlog
// drains before its wrap.
const shown = new Uint8Array(N); // what the player shows: all blank before frame 0
for (const tr of tracks) {
  const settle = Math.max(1, Math.min(settleFrames, Math.floor(tr.frames / 2)));
  tr.records = [];
  tr.lagging = 0;
  tr.error = 0;
  const still = new Uint16Array(N); // frames each cell has kept its current tile
  for (let i = 0; i < tr.frames; i++) {
    const cur = clip[i];
    const T = i === 0 ? 0 : threshold * Math.min(1, (tr.frames - 1 - i) / settle);
    const list = [];
    for (const k of tr.cells) {
      still[k] = i > 0 && clip[i - 1][k] === cur[k] ? Math.min(65535, still[k] + 1) : 0;
      if (shown[k] === cur[k]) continue;
      const d = lookDist(shown[k], cur[k]);
      // A dot that should vanish is always cleared, and a lit dot whose own color is off
      // by more than the dot threshold is redrawn (see "Vanishing dots" and "Dot
      // threshold" above).
      const offColor = dotThreshold > 0 && shown[k] !== 0 && inkDist(shown[k], cur[k]) > dotThreshold;
      if (d > T || still[k] >= catchUp || cur[k] === 0 || offColor) list.push(k, cur[k]), (shown[k] = cur[k]);
      else tr.lagging++, (tr.error += d);
    }
    tr.records.push(list);
  }
  const wrap = [];
  for (const k of tr.cells) if (shown[k] !== clip[0][k]) wrap.push(k, clip[0][k]), (shown[k] = clip[0][k]);
  tr.records.push(wrap);
  tr.streams = encode(tr.records);
}

// Changes per frame of the whole clip as the player applies them: every track
// advances once per frame, and wraps when it reaches its end.
const recordAt = (tr, f) => tr.records[f % tr.frames === 0 ? tr.frames : f % tr.frames];
const changes = [];
for (let f = 1; f < frameCount; f++) changes.push(tracks.reduce((sum, tr) => sum + recordAt(tr, f).length / 2, 0));
const seam = tracks.reduce((sum, tr) => sum + recordAt(tr, frameCount).length / 2, 0);

const groups = ["counts", "skips", "tiles"].map((kind) => tracks.map((tr) => tr.streams[kind]));
let offset = 0;
for (const [g, kind] of ["countsOffset", "skipsOffset", "tilesOffset"].entries()) {
  tracks.forEach((tr, j) => {
    tr[kind] = offset;
    offset += groups[g][j].length;
  });
}
const bin = Buffer.concat(groups.flat());
writeFileSync(join(outDir, "frames.bin"), bin);

// --- layouts and atlases, one per screen size ---------------------------------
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
  threshold,
  dotThreshold,
  tracks: tracks.map((tr) => ({
    loopSeconds: tr.loopSeconds,
    frameCount: tr.frames,
    cells: tr.cells.length,
    countsOffset: tr.countsOffset,
    skipsOffset: tr.skipsOffset,
    tilesOffset: tr.tilesOffset,
  })),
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
console.log(`frame 0: ${tracks.reduce((sum, tr) => sum + tr.records[0].length / 2, 0)} non-blank cells`);
console.log(`changed cells/frame: mean ${mean.toFixed(0)}, p50 ${pct(0.5)}, p95 ${pct(0.95)}, max ${pct(1)}`);
console.log(`dissolve: blends ${blendCells} differing cells (lower = less visible), peak ${dissolvePeak} cells/frame`);
console.log(`loop seam: ${seam} cells (aim: close to the mean)`);
console.log(`tiles used: ${used.size} of ${tileCount}`);
for (const l of layouts) {
  console.log(`layout ${l.width}x${l.height}: pitch ${l.pitch.toFixed(2)} px, grid ${l.gridW}x${l.gridH} at (${l.ox}, ${l.oy})`);
}
const zip = (bufs) => deflateRawSync(Buffer.concat(bufs), { level: 9 }).length;
for (const tr of tracks) {
  const kb = ["counts", "skips", "tiles"].reduce((a, kind) => a + zip([tr.streams[kind]]), 0) / 1024;
  const perFrame = tr.records.slice(1, -1).reduce((a, l) => a + l.length / 2, 0) / Math.max(1, tr.frames - 1);
  console.log(`track ${tr.loopSeconds} s: ${tr.cells.length} cells, ${perFrame.toFixed(0)} changes/frame, about ${kb.toFixed(0)} KB zipped`);
}
if (threshold > 0) {
  const lagging = tracks.reduce((a, tr) => a + tr.lagging / tr.frames, 0), error = tracks.reduce((a, tr) => a + tr.error / tr.frames, 0);
  console.log(`threshold ${threshold}: ${lagging.toFixed(0)} cells/frame lag behind by a small change, mean look error ${(error / N).toFixed(2)} per cell (0-255 RGB)`);
}
const zipped = groups.reduce((a, g) => a + zip(g), 0);
console.log(`frames.bin: ${(bin.length / 1024).toFixed(0)} KB, about ${(zipped / 1024).toFixed(0)} KB zipped (${(zipped / cfg.loopSeconds / 1024).toFixed(1)} KB/s)`);
console.log(`wrote app/scenes/${id}/{meta.json,frames.bin,atlas_*.png}`);
