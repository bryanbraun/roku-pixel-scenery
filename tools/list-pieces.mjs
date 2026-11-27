#!/usr/bin/env node
// Lists the ascii.rest pieces the pipeline can port as-is: coloured (palette and
// ground), square cells (cell = 1), and only dot glyphs (" ·•●"). Marks the ones
// that already have a scenes/<id>.json.
//
//   node tools/list-pieces.mjs        (or: make pieces)
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./scene-data.mjs";

const DOTS = new Set([..." ·•●"]);
const dir = join(ROOT, "node_modules", "ascii.rest", "dist", "pieces");
const ok = [];
let total = 0;
for (const file of readdirSync(dir).filter((f) => f.endsWith(".js")).sort()) {
  const id = file.slice(0, -3);
  total++;
  const piece = await import(join(dir, file));
  const m = piece.meta ?? {};
  if (!m.palette || !m.ground) continue;
  if (m.cell !== 1) continue;
  // Sample a few times for the glyphs actually drawn.
  const frame = piece.default();
  const color = new Uint8Array(m.cols * m.rows);
  const glyphs = new Set();
  for (const t of [5, 60, 300]) for (const ch of frame(t, { color })) if (ch !== "\n") glyphs.add(ch);
  if (![...glyphs].every((ch) => DOTS.has(ch))) continue;
  const ported = existsSync(join(ROOT, "scenes", `${id}.json`));
  ok.push(`${ported ? "ported " : "       "} ${id.padEnd(16)} ${m.name}, ${m.cols}x${m.rows}, ${m.fps} fps, ${m.palette.length} colours`);
}
console.log(ok.join("\n"));
console.log(`\n${ok.length} of ${total} pieces are portable. The others have no ground colour, use cell=2, or draw\nletters and lines (which would need a font atlas).`);
