// Checks every rendered scene the way the Roku player will read it.
// Run with `make test` (which renders stale scenes first).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { ROOT, sceneDir, loadScene, decodeFrames, imageSize } from "../tools/scene-data.mjs";

const ids = readdirSync(join(ROOT, "scenes"))
  .filter((f) => f.endsWith(".json"))
  .map((f) => f.slice(0, -5));

test("there is at least one scene", () => assert.ok(ids.length > 0));

for (const id of ids) {
  describe(id, () => {
    const cfg = JSON.parse(readFileSync(join(ROOT, "scenes", `${id}.json`), "utf8"));
    if (!existsSync(join(sceneDir(id), "meta.json"))) {
      test("is rendered", () => assert.fail(`app/scenes/${id} is missing: run make test (it renders first)`));
      return;
    }
    const { meta, bin } = loadScene(id);

    test("frames.bin decodes, and the wrap record restores frame 0 exactly", () => {
      assert.equal(meta.frameCount, Math.round(cfg.loopSeconds * meta.fps));
      const { mismatched } = decodeFrames(meta, bin);
      assert.equal(mismatched, 0, `${mismatched} cells differ from frame 0 after the wrap`);
    });

    test("the rendered thresholds match the config (no THRESHOLD or DOT_THRESHOLD override left over)", () => {
      assert.equal(meta.threshold, cfg.threshold ?? 0, "rendered with a THRESHOLD override: run make scene SCENE=" + id);
      assert.equal(meta.dotThreshold ?? 0, cfg.dotThreshold ?? 0, "rendered with a DOT_THRESHOLD override: run make scene SCENE=" + id);
    });

    // Compared with the end of the loop, where the change threshold settles to 0
    // (with no threshold, that's an ordinary stretch of frames). With a high threshold
    // those frames still skip a little, so an exact loop's wrap (an ordinary lossless
    // frame) can come out slightly bigger: aurora-fjord at 32, 919 cells against a
    // p95 of 907, and a lossless mean of 932. Real seam bugs were several times that.
    test("the loop seam is no bigger than a busy frame near the end (p95, +10%)", () => {
      const { changes, wrap } = decodeFrames(meta, bin);
      const settle = Math.round((cfg.settleSeconds ?? cfg.dissolveSeconds ?? 2) * meta.fps);
      const tail = changes.slice(-Math.max(settle, 1)).sort((a, b) => a - b);
      const p95 = tail[Math.floor(tail.length * 0.95)];
      assert.ok(wrap <= p95 * 1.1, `wrap changes ${wrap} cells; p95 of the last ${settle} frames is ${p95}`);
    });

    for (const layout of meta.layouts) {
      const { width: W, height: H } = layout;
      test(`${W}x${H} layout: whole-pixel cells that fill the screen`, () => {
        if (cfg.snap ?? true) assert.ok(Number.isInteger(layout.pitch), `pitch ${layout.pitch} is not whole pixels`);
        assert.equal(layout.xs.length, meta.cols + 1);
        assert.equal(layout.ys.length, meta.rows + 1);
        assert.equal(layout.xs.at(-1), layout.gridW);
        assert.equal(layout.ys.at(-1), layout.gridH);
        if ((cfg.fit ?? "cover") === "cover") {
          // Snapping may leave thin ground-colored bars (10 px at 720p); never more than 3%.
          const left = Math.max(0, layout.ox), right = Math.max(0, W - layout.ox - layout.gridW);
          const top = Math.max(0, layout.oy), bottom = Math.max(0, H - layout.oy - layout.gridH);
          assert.ok(left + right <= W * 0.03 && top + bottom <= H * 0.03, `bars: ${left}/${right} px sides, ${top}/${bottom} px top/bottom`);
        }
      });

      test(`${W}x${H} layout: atlas has a slot for every tile`, () => {
        const size = imageSize(readFileSync(join(sceneDir(id), layout.atlas)));
        assert.equal(size.width, meta.atlasCols * layout.slot);
        assert.equal(size.height, Math.ceil(meta.tileCount / meta.atlasCols) * layout.slot);
      });
    }

    // Catches unintended changes to the rendered output (for example from a
    // refactor of the renderer). After an intended change, run `make test-update`.
    test("rendered output matches the snapshot", (t) => {
      const files = readdirSync(sceneDir(id)).filter((f) => !f.startsWith(".")).sort(); // dotfiles aren't packaged
      const hashes = Object.fromEntries(
        files.map((f) => [f, createHash("sha256").update(readFileSync(join(sceneDir(id), f))).digest("hex").slice(0, 16)]),
      );
      t.assert.snapshot({ frameCount: meta.frameCount, bytes: bin.length, hashes });
    });
  });
}
