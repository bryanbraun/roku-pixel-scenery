// Checks the package against Roku's screensaver rules and store limits.
// Run with `make test` (which builds out/pixel-scenery.zip first).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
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
  assert.equal(manifest.rsg_version, "1.3", "Static Analysis requires rsg_version=1.3 (an error otherwise)");
});

test("monitors memory, as Static Analysis asks", () => {
  for (const name of ["EnableMemoryWarningEvent", "GetMemoryLimitPercent", "GetChannelAvailableMemory", "GetChannelMemoryLimit", "EnableLowGeneralMemoryEvent"]) {
    assert.ok(source.includes(name), `${name} isn't used (a Static Analysis warning)`);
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

// main.brs plays a random scene from pkg:/scenes, so the package must hold every
// scene (`make test` builds it with all of them) and nothing else there.
test("the package holds every scene, each with its data", () => {
  const zip = join(ROOT, "out", "pixel-scenery.zip");
  assert.ok(existsSync(zip), "out/pixel-scenery.zip is missing: run make test (it builds first)");
  const files = execFileSync("zipinfo", ["-1", zip], { encoding: "utf8" }).split("\n");
  const packaged = new Set(files.filter((f) => f.startsWith("scenes/")).map((f) => f.split("/")[1]).filter(Boolean));
  const configs = readdirSync(join(ROOT, "scenes")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
  assert.deepEqual([...packaged].sort(), configs.sort());
  for (const id of configs) {
    for (const f of ["meta.json", "frames.bin", "atlas_720.png", "atlas_1080.png"]) {
      assert.ok(files.includes(`scenes/${id}/${f}`), `scenes/${id}/${f} is not in the package`);
    }
  }
});

// Each scene's frames.bin, zipped. The goal is 250 KB or less (15 scenes in 4 MB);
// busy scenes may use up to the limit. See "Size budget" in the porting skill.
const SCENE_LIMIT_KB = 500;
test(`each scene's frames.bin is ${SCENE_LIMIT_KB} KB or less, zipped`, () => {
  const zip = join(ROOT, "out", "pixel-scenery.zip");
  assert.ok(existsSync(zip), "out/pixel-scenery.zip is missing: run make test (it builds first)");
  const over = execFileSync("zipinfo", ["-l", zip], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((cols) => /^scenes\/[^/]+\/frames\.bin$/.test(cols.at(-1) ?? ""))
    .map((cols) => ({ id: cols.at(-1).split("/")[1], kb: Number(cols[5]) / 1024 }))
    .filter(({ kb }) => kb > SCENE_LIMIT_KB)
    .map(({ id, kb }) => `${id}: ${kb.toFixed(0)} KB`);
  assert.deepEqual(over, [], `over the ${SCENE_LIMIT_KB} KB per-scene limit (see "Size budget" in the porting skill)`);
});

test("package fits the 4 MB store limit", () => {
  const zip = join(ROOT, "out", "pixel-scenery.zip");
  assert.ok(existsSync(zip), "out/pixel-scenery.zip is missing: run make test (it builds first)");
  const mb = statSync(zip).size / 1024 / 1024;
  assert.ok(mb <= 4, `package is ${mb.toFixed(2)} MB (certification criterion 3.7: 4 MB or less)`);
});
