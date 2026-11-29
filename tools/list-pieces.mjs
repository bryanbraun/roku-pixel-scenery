#!/usr/bin/env node
// Lists the ascii.rest pieces the pipeline can port as-is: colored (palette and
// ground), square cells (cell = 1), and only dot glyphs (" ·•●"). Marks the ones
// that already have a scenes/<id>.json, and the ones the user decided to skip.
//
// Pieces come from the npm package, plus any piece only on the website (newer than
// the npm release) that has been saved to scenes/patches/<id>.js.
//
//   node tools/list-pieces.mjs        (or: make pieces)
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./scene-data.mjs";

// Portable pieces the user decided not to port, and why.
const SKIPPED = {
  earthrise: "insufficiently scenic",
  "taj-dawn": "insufficiently scenic",
};

const DOTS = new Set([..." ·•●"]);
const npmDir = join(ROOT, "node_modules", "ascii.rest", "dist", "pieces");
const patchDir = join(ROOT, "scenes", "patches");
const sources = new Map(); // id -> [file, where]
for (const f of readdirSync(npmDir).filter((f) => f.endsWith(".js")).sort()) sources.set(f.slice(0, -3), [join(npmDir, f), "npm"]);
for (const f of readdirSync(patchDir).filter((f) => f.endsWith(".js")).sort()) {
  const id = f.slice(0, -3);
  if (!sources.has(id)) sources.set(id, [join(patchDir, f), "website"]);
}

const rows = [];
let portable = 0;
for (const [id, [file, where]] of [...sources].sort((a, b) => a[0].localeCompare(b[0]))) {
  const piece = await import(pathToFileURL(file).href);
  const m = piece.meta ?? {};
  if (!m.palette || !m.ground) continue;
  if (m.cell !== 1) continue;
  // Sample a few times for the glyphs actually drawn.
  const frame = piece.default();
  const color = new Uint8Array(m.cols * m.rows);
  const glyphs = new Set();
  for (const t of [5, 60, 300]) for (const ch of frame(t, { color })) if (ch !== "\n") glyphs.add(ch);
  if (![...glyphs].every((ch) => DOTS.has(ch))) continue;
  portable++;
  const status = existsSync(join(ROOT, "scenes", `${id}.json`)) ? "ported " : SKIPPED[id] ? "skipped" : "       ";
  const note = SKIPPED[id] ? ` (${SKIPPED[id]})` : "";
  rows.push(`${status} ${id.padEnd(16)} ${m.name}, ${m.cols}x${m.rows}, ${m.fps} fps, ${m.palette.length} colors, ${where}${note}`);
}
console.log(rows.join("\n"));
console.log(`\n${portable} of ${sources.size} pieces are portable. The others have no ground color, use cell=2, or draw
letters and lines (which would need a font atlas). Pieces that are only on the website
(ascii.rest/pieces/<id>.js) appear once saved to scenes/patches/ (see the porting skill).`);
