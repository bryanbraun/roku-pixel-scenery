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

// Replays frames.bin. Calls onFrame(index, tiles) after each frame is applied
// (tiles is reused: copy it to keep it). Returns per-frame change counts, the
// wrap record's size, and whether the wrap restores frame 0 exactly.
// Throws if a record points outside the grid or the tile set, or if the data
// doesn't end exactly after the wrap record.
export function decodeFrames(meta, bin, onFrame = () => {}) {
  const n = meta.cols * meta.rows;
  const tiles = new Uint8Array(n);
  let off = 0;
  const apply = () => {
    if (off + 2 > bin.length) throw new Error(`frames.bin ends early at byte ${off}`);
    const count = bin.readUInt16LE(off);
    off += 2;
    if (off + count * 3 > bin.length) throw new Error(`record at byte ${off - 2} runs past the end`);
    for (let j = 0; j < count; j++, off += 3) {
      const k = bin.readUInt16LE(off), t = bin[off + 2];
      if (k >= n) throw new Error(`cell ${k} is outside the ${n}-cell grid`);
      if (t >= meta.tileCount) throw new Error(`tile ${t} is outside the ${meta.tileCount}-tile atlas`);
      tiles[k] = t;
    }
    return count;
  };

  const changes = []; // per frame 1..N-1
  let frame0 = null;
  for (let f = 0; f < meta.frameCount; f++) {
    const count = apply();
    if (f === 0) frame0 = tiles.slice();
    else changes.push(count);
    onFrame(f, tiles);
  }
  const wrap = apply();
  if (off !== bin.length) throw new Error(`decoded ${off} of ${bin.length} bytes`);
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
