// Reads a rendered scene (app/scenes/<id>/) the same way the Roku player does.
// Shared by tools/preview-scene.mjs and the tests.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export function sceneDir(id) {
  return join(ROOT, "app", "scenes", id);
}

export function loadScene(id) {
  const dir = sceneDir(id);
  return {
    dir,
    meta: JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")),
    bin: readFileSync(join(dir, "frames.bin")),
  };
}

// Replays frames.bin (format: see tools/render-scene.mjs) the way the player does:
// every track advances once per frame and wraps at its own end. Calls
// onFrame(index, tiles) after each frame is applied (tiles is reused: copy it to
// keep it). Returns per-frame change counts, the wrap's size, and whether the wrap
// restores frame 0 exactly. Throws if a record points outside the grid or the tile
// set, if two tracks write the same cell, or if any stream isn't used up exactly.
export function decodeFrames(meta, bin, onFrame = () => {}) {
  const n = meta.cols * meta.rows;
  const tiles = new Uint8Array(n);
  const owner = new Int8Array(n).fill(-1);
  const tracks = meta.tracks.map((tr, j) => ({
    ...tr,
    index: j,
    co: tr.countsOffset,
    so: tr.skipsOffset,
    to: tr.tilesOffset,
    cur: 0,
  }));
  // A track's streams end where the next track's (or the next kind's) begin.
  const starts = tracks.flatMap((tr) => [tr.countsOffset, tr.skipsOffset, tr.tilesOffset]).concat(bin.length).sort((a, b) => a - b);
  const endOf = (start) => starts.find((s) => s > start) ?? bin.length;
  for (const tr of tracks) {
    tr.coEnd = endOf(tr.countsOffset);
    tr.soEnd = endOf(tr.skipsOffset);
    tr.toEnd = endOf(tr.tilesOffset);
  }

  const apply = (tr) => {
    if (tr.co + 2 > tr.coEnd) throw new Error(`track ${tr.index}: counts stream ends early`);
    const count = bin.readUInt16LE(tr.co);
    tr.co += 2;
    let k = -1;
    for (let j = 0; j < count; j++) {
      let skip;
      do {
        if (tr.so >= tr.soEnd) throw new Error(`track ${tr.index}: skips stream runs past its end`);
        skip = bin[tr.so++];
        k += skip === 255 ? 255 : skip + 1;
      } while (skip === 255);
      if (k >= n) throw new Error(`cell ${k} is outside the ${n}-cell grid`);
      if (owner[k] === -1) owner[k] = tr.index;
      else if (owner[k] !== tr.index) throw new Error(`cell ${k} is written by tracks ${owner[k]} and ${tr.index}`);
      if (tr.to >= tr.toEnd) throw new Error(`track ${tr.index}: tiles stream runs past its end`);
      const t = bin[tr.to++];
      if (t >= meta.tileCount) throw new Error(`tile ${t} is outside the ${meta.tileCount}-tile atlas`);
      tiles[k] = t;
    }
    return count;
  };
  // Applies a track's next record; after its wrap record it starts again at record 1.
  const advance = (tr) => {
    const count = apply(tr);
    if (tr.cur === tr.frameCount - 1) {
      if (tr.co !== tr.coEnd || tr.so !== tr.soEnd || tr.to !== tr.toEnd) {
        throw new Error(`track ${tr.index}: streams not used up exactly after its wrap`);
      }
      Object.assign(tr, tr.resume, { cur: 0 });
    } else tr.cur++;
    return count;
  };

  for (const tr of tracks) {
    apply(tr);
    tr.resume = { co: tr.co, so: tr.so, to: tr.to };
  }
  const frame0 = tiles.slice();
  onFrame(0, tiles);
  const changes = []; // per frame 1..N-1
  for (let f = 1; f < meta.frameCount; f++) {
    changes.push(tracks.reduce((sum, tr) => sum + advance(tr), 0));
    onFrame(f, tiles);
  }
  const wrap = tracks.reduce((sum, tr) => sum + advance(tr), 0);
  for (const tr of tracks) if (tr.cur !== 0) throw new Error(`track ${tr.index} (${tr.frameCount} frames) doesn't divide the clip`);
  let mismatched = 0;
  for (let k = 0; k < n; k++) if (tiles[k] !== frame0[k]) mismatched++;
  return { changes, wrap, mismatched };
}

// Width and height of a PNG or JPEG file.
export function imageSize(buf) {
  if (buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let p = 2;
    while (p < buf.length) {
      const marker = buf[p + 1];
      const len = buf.readUInt16BE(p + 2);
      // SOF0..SOF15, except DHT (c4), JPG (c8) and DAC (cc)
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: buf.readUInt16BE(p + 7), height: buf.readUInt16BE(p + 5) };
      }
      p += 2 + len;
    }
  }
  throw new Error("not a PNG or JPEG, or no size found");
}

// Reads the unfiltered 8-bit RGBA PNGs that png.mjs writes.
export function readPngRgba(buf) {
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
