// Checks the package against Roku's screensaver rules and store limits.
// Run with `make test` (which builds out/roku-dusk.zip first).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ROOT, imageSize } from "../tools/scene-data.mjs";

const manifest = Object.fromEntries(
  readFileSync(join(ROOT, "app", "manifest"), "utf8")
    .split("\n")
    .filter((line) => line.trim() && !line.startsWith("#"))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
);
const sourceDir = join(ROOT, "app", "source");
const source = readdirSync(sourceDir)
  .filter((f) => f.endsWith(".brs"))
  .map((f) => readFileSync(join(sourceDir, f), "utf8"))
  .join("\n")
  .replace(/'.*$/gm, ""); // drop comments

test("manifest is a screensaver manifest", () => {
  assert.ok(manifest.screensaver_title, "screensaver_title is missing");
  assert.ok(manifest.screensaver_title.length <= 30, "store app names are at most 30 characters");
  assert.equal(manifest.title, undefined, "`title` makes Static Analysis treat this as a channel (error 4.5)");
  for (const key of ["major_version", "minor_version", "build_version"]) {
    assert.match(manifest[key] ?? "", /^\d+$/, `${key} must be an integer`);
  }
});

test("app icons exist at the required sizes", () => {
  for (const [key, width, height] of [
    ["mm_icon_focus_fhd", 540, 405],
    ["mm_icon_focus_hd", 290, 218],
  ]) {
    const path = join(ROOT, "app", (manifest[key] ?? "").replace("pkg:/", ""));
    assert.ok(existsSync(path), `${key} points to a missing file`);
    assert.deepEqual(imageSize(readFileSync(path)), { width, height }, key);
  }
});

test("entry point is RunScreenSaver, with no Main or RunUserInterface", () => {
  assert.match(source, /^\s*sub\s+RunScreenSaver\s*\(/im);
  assert.doesNotMatch(source, /^\s*(sub|function)\s+(Main|RunUserInterface)\s*\(/im);
});

test("no components screensavers can't use", () => {
  for (const name of ["roVideoPlayer", "roAudioPlayer", "roChannelStore", '"Video"']) {
    assert.ok(!source.includes(name), `uses ${name}`);
  }
});

test("every scene the code plays has a config", () => {
  const played = [...source.matchAll(/PlayScene\("([^"]+)"\)/g)].map((m) => m[1]);
  assert.ok(played.length > 0, "no PlayScene(\"<id>\") call found");
  for (const id of played) assert.ok(existsSync(join(ROOT, "scenes", `${id}.json`)), `scenes/${id}.json is missing`);
});

test("package fits the 4 MB store limit", () => {
  const zip = join(ROOT, "out", "roku-dusk.zip");
  assert.ok(existsSync(zip), "out/roku-dusk.zip is missing: run make test (it builds first)");
  const mb = statSync(zip).size / 1024 / 1024;
  assert.ok(mb <= 4, `package is ${mb.toFixed(2)} MB (certification criterion 3.7: 4 MB or less)`);
});
