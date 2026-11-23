# roku-dusk screensaver

## Project goal

Build a Roku screensaver that displays a collection of animated-art scenes, from the MIT-licensed [ascii.rest scenes](https://ascii.rest/#scenes) collection, such as [Alpine Dawn](https://ascii.rest/alpine-dawn).

A simpler animated-image screensaver is acceptable as a first "Hello world" proof of concept to learn the Roku development, packaging,
deployment, and screensaver workflow. Ultimately though, I want to produce a functional screensaver collection that is available in [the Roku Channel store](https://channelstore.roku.com/en-ot/browse/screensavers), and works on any Roku device.

## Research and technical findings discussed

### Roku screensaver constraints

- Roku screensavers are standalone applications, not simply a mode added to an ordinary streaming app.
- Screensavers cannot play video using the SceneGraph `Video` node or `roVideoPlayer`.
  - This restriction does not imply that frame-by-frame drawing of still images is prohibited; the proposed native-rendering direction is to draw through Roku's 2D graphics APIs.
- Confirm current platform requirements and API behavior against current Roku documentation before implementation.

### Two distinct graphics approaches

1.  **SceneGraph**

- Provides nodes and animation primitives such as `Animation`, `SequentialAnimation`, `ParallelAnimation`, and field interpolators.
- Useful for animating properties of UI/renderable objects.
- Likely too constrained for faithfully porting arbitrary ASCII-art scene rendering.

2.  **Direct 2D drawing**

- `roScreen`, `roBitmap`, and drawing interfaces such as `ifDraw2D` offer lower-level drawing and bitmap composition.
- Relevant operations discussed include `DrawRect`, `DrawLine`, `DrawPoint`, `DrawText`, `DrawObject`, and screen buffer swapping.

Documentation starting points:

- [Roku screensavers](https://developer.roku.com/dev/docs/screensavers)

* [roScreen](https://developer.roku.com/dev/docs/roscreen)
* [roBitmap](https://developer.roku.com/dev/docs/robitmap)
* [ifDraw2D](https://developer.roku.com/dev/docs/ifdraw2d)
* [SceneGraph animation node](https://developer.roku.com/dev/docs/animation-nodes)

### AnimatedImage: a possible first prototype?

Roku's SceneGraph [`AnimatedImage` component](https://developer.roku.com/dev/docs/animatedimage) was identified as supporting
animated GIF, animated WebP, Lottie JSON/dotLottie, and certain VP9-in-MP4 content. It supports looping via its `control` field.

Important qualification: Roku describes AnimatedImage as intended for relatively simple, low-frame-rate animations in small areas and recommends limiting simultaneous animated images to reduce CPU/memory use. Therefore, support for a format does not establish that full-screen, 15-FPS ASCII-art scenes will perform well.

## ascii.rest / Alpine Dawn observations

The existing scene code in the ascii.rest project will be serve as our source content for all of the screensavers. Our ideal architecture, would allow us to systematically port many of the ascii.rest scenes to our Roku screensaver set, with AI assistance. You should expect to analyze the source code to help inform the approach and architecture.

An initial exploration of Alpine Dawn noted these approximate characteristics:

- 200 × 100 character/cell grid (20,000 cells).
- Approximately 15 frames per second.
- 46 colors.
- Roughly 22.7 KB of canvas/scene data (verify what this measurement represents before relying on it).

Relevant links:

- [ascii.rest scene gallery](https://ascii.rest/#scenes)
- [Alpine Dawn](https://ascii.rest/alpine-dawn)
- [ascii.rest source repository](https://github.com/bas3line/ascii) (confirm repository and
  current structure)

## Proposed technical path

1. Roku workflow "Hello world"
2. Inspect and characterize the source artwork
3. Native Roku rendering proof of concept
4. Decide on reusable architecture
