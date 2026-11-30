# Streaming Store listing (draft)

What goes into the Developer Dashboard when Pixel Scenery is published. The limits are
from Roku's App Publishing guide (Nov 2026). Update the scene list whenever a scene is
added.

## App name (max 30 characters)

Pixel Scenery

## Category

Theme (Roku uses this for screensavers, wallpapers and system sounds).

## Description, on-device (max 300 characters)

> Living landscapes made of thousands of glowing dots. Pixel Scenery isn't a slideshow: every scene is a full-screen animation, with mist drifting, water rippling, stars twinkling and light warming across the sky, looping without a visible seam.

(244 characters)

## Description, online (max 1,500 characters)

> Turn your TV into a window onto a living landscape.
>
> Most screensavers are slideshows. In Pixel Scenery, every scene is an intricate animation made of thousands of glowing dots. Each dot shifts in size and color on its own, so the whole picture is always gently moving: mist drifts through the valleys, the lake ripples and reflects the peaks, stars twinkle out as the sky warms, and the sun's glow slowly breathes.
>
> Each scene plays as a long loop that blends back into its beginning without a visible seam, so it can run for hours without a jump or a cut. It fills your screen, and it's drawn crisply at both HD and Full HD resolutions.
>
> 15 scenes: Alpine Dawn, Aurora Fjord, Cloud Sea, Deep Reef, Desert Night, Kyoto Dusk, Lantern Lake, Marine Drive, Misty Forest, Night Coast, Ocean Sunset, Snow Train, Storm Plains, Tokyo Rain and Varanasi Ghats. Each time the screensaver starts, it picks one at random.
>
> The scenes are adapted from ascii.rest, a collection of generative dot-art animations by bas3line, used under the MIT License.

## Artwork

| Asset       | Spec                           | Source                                                                                      |
| ----------- | ------------------------------ | ------------------------------------------------------------------------------------------- |
| App poster  | 540×405 JPEG or PNG            | `app/images/icon_fhd.jpg` (from `art/icon.png`)                                             |
| Screenshots | Up to 6, 1920×1080 JPEG or PNG | `node tools/preview-scene.mjs <id> --screen 1080 <frame> ...` writes them to `out/preview/` |

The preview tool draws frames exactly as the player does, so its 1080p output works as
store screenshots. The store takes up to 6. `store/` holds the chosen screenshot for each
of the 15 scenes (`<id>-1080p-<frame>.png`, Nov 2026), to pick the 6 from. Re-render a
scene's screenshot when its look changes. Most are a frame picked by eye, framed as on
the TV. These needed more:

| Scene        | Frame | Options                               | Why                                                                     |
| ------------ | ----- | ------------------------------------- | ----------------------------------------------------------------------- |
| alpine-dawn  | 1500  | `--fit contain --crop 50 --focus-y 0` | Shows the trees the TV crops at the sides, with one 70 px bar at the bottom |
| deep-reef    | 1428  | `--fit contain --crop 120`            | Shows more of the kelp the TV crops at the sides, with no bars          |
| desert-night | 1361  |                                       | Catches a meteor over dark sky (they last under 1 s)                    |

## Still needed before publishing

- Checking the 10 newest scenes on the TV, and choosing the screenshots.
- Testing on a low-end Roku device, not just a Roku TV.
- Publishing the repo at `bryanbraun/roku-pixel-scenery`, so the privacy policy
  ([PRIVACY.md](../PRIVACY.md)) and terms ([TERMS.md](../TERMS.md)) have live URLs:
  `https://github.com/bryanbraun/roku-pixel-scenery/blob/main/PRIVACY.md` and
  `.../blob/main/TERMS.md`. Keep PRIVACY.md accurate if the app ever starts using the
  network or saving data.
- A final version number in `app/manifest`.
