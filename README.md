# Roku Pixel Scenery

A Roku screensaver with animated night-time scenery rendered in a pixelated art style. The artwork is sourced from
[ascii.rest](https://ascii.rest/#scenes) (MIT) and adapted to display in the Roku environment.

**[Click here to install it on your TV](https://channelstore.roku.com/details/92aa889a6d6e54a7c602730582b727e0:48bac6ed3a52b55ddf7f2a1afc2bbfa4/pixel-scenery)**

![desert night screensaver example](./art/desert-night.gif)

Includes the following scenes (15 total):

- alpine-dawn
- aurora-fjord
- cloud-sea
- deep-reef
- desert-night
- kyoto-dusk
- lantern-lake
- marine-drive
- misty-forest
- night-coast
- ocean-sunset
- snow-train
- storm-plains
- tokyo-rain
- varanasi-ghats

A scene is randomly selected each time the screensaver begins.

*Note: I used AI to help migrate the artwork and format it to be used as a Roku screensavers.*

## Key Documents

- [ARCHITECTURE.md](ARCHITECTURE.md) explains why it's built this way: scenes are
  rendered offline and replayed with `roScreen`. It also covers the data format and the
  constraints, including the 4 MB package limit.
- [The porting skill](.claude/skills/port-ascii-scene/SKILL.md) is how to add a scene. In
  Claude Code, run `/port-ascii-scene <id>`.

## Dev Setup

You need Node 20 or later, and ImageMagick only for `make images`.

```bash
npm install
```

```bash
cp .env.example .env
```

Then edit `.env` and set `ROKU_IP` and `ROKU_PASSWORD` (see developer mode below).

| Command                             | What it does                                                                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make build`                        | Renders any scene whose config, patch, tools, `THRESHOLD` or `DOT_THRESHOLD` changed, then zips `app/` into `out/pixel-scenery.zip`. It prints the size against the 4 MB limit. |
| `make test`                         | Builds, then runs tests on every scene and the package.                                                                                                                         |
| `make preview SCENE=<id>`           | Checks that the loop wraps exactly, and writes 720p PNGs to `out/preview/`.                                                                                                     |
| `make pieces`                       | Lists the ascii.rest pieces the pipeline can port, and which are done.                                                                                                          |
| `make try SCENE=<id> THRESHOLD=<n>` | Renders a scene with a different change threshold (and/or `DOT_THRESHOLD=<n>`), without saving it, and sideloads it, to judge on the TV.                                        |
| `make package`                      | Tests, sideloads every scene, and has the Roku sign it into a `.pkg` for the Streaming Store (see Package for the Streaming Store).                                             |


### 1. Put your Roku in developer mode (one time)

1. On the Roku remote, press **Home ×3, Up ×2, Right, Left, Right, Left, Right**.
2. Note the IP address shown and choose **Enable installer and restart**.
3. Accept the license and set a dev password. The device reboots.
4. Check it: open `http://<ROKU_IP>` in a browser and log in as `rokudev` with that password.

### 2. Build and sideload

```bash
make deploy
```

This builds `out/pixel-scenery.zip` with every scene and uploads it to the device's
Development Application Installer. The screensaver picks a scene at random each time it
starts. To preview one scene, package only that one:

```bash
make deploy SCENE=kyoto-dusk
```

Only one dev app can be sideloaded at a time, and a new one replaces the old.
To do it by hand, run `make build` and upload the zip at `http://<ROKU_IP>`.

### 3. Run it

Screensavers don't show up on the Home screen. To run it:

1. Go to **Settings → Theme → Screensavers**.
2. Select **Pixel Scenery** and choose **Preview**, or set it as the screensaver.
3. To see it start by itself, set **Wait time** to the shortest value and leave the remote alone.

### 4. Debug

```bash
make console
```

This connects to the screensaver debugger on port 8087. Leave it running while you start
the screensaver, and `print` output and crashes will show up there. If you see nothing on
8087, try `nc <ROKU_IP> 8085`.

While the screensaver runs, the player prints a line like this every 5 seconds:

```
pixel-scenery stats: 75 updates for 75 frames (75 expected), avg changes 268, avg apply 1 ms, avg present 0 ms, max 4 ms (budget 66 ms), loops 0
```

- **updates vs frames:** fewer updates than frames means the device fell behind and
  merged frames. The screen is only redrawn when a frame changes. Frames below "expected"
  means playback itself is lagging.
- **apply / present:** time to draw the changed cells, and to copy the canvas to the
  screen and swap. Their sum should stay under the budget (66 ms at 15 fps).
- **loops:** how many times the clip has wrapped.
- **Measuring headroom:** set `stressTiles` in `playerConfig()` (`AsciiPlayer.brs`). This
  adds that many random tile draws per update. It scrambles the picture, so it's for
  testing only.

```bash
make screenshot
```

This saves a screenshot to `out/`. Take it while the screensaver preview is running.

## Package for the Streaming Store

The Developer Dashboard takes a signed `.pkg`, not the zip you sideload. The Roku signs
it, with a signing key stored on the device, so packaging needs your development Roku
linked to your developer account and online.

**Once: generate the signing key.**

```bash
make genkey
```

This runs Roku's `genkey` utility on the device (port 8080) and prints a **Dev ID** and a
**password**. Put them in `.env` as `ROKU_DEV_ID` and `ROKU_SIGN_PASSWORD`, and keep the
password in a password manager too. Every update of the published app has to be signed
with this same key, so don't run `genkey` again for this app: it replaces the key on the
device. If the output says "Command not recognized", run it again.

**Each release:**

1. Raise the version in `app/manifest` (`major_version`, `minor_version`): the dashboard
   expects each update to have a higher version.
2. Package it:

   ```bash
   make package
   ```

   This runs the tests, sideloads every scene with the configs' settings, checks the
   Roku holds the key for `ROKU_DEV_ID`, has it sign the app, and downloads
   `out/pixel-scenery-<version>.pkg`. It also copies the package to `backups/`
   (git-ignored, and `make clean` leaves it), because a package and its password are
   how you get the signing key back.
3. Upload the `.pkg` in the Developer Dashboard.

**On another Roku, or after a different key was generated on this one,** load the key from
an earlier package:

```bash
make rekey PKG=path/to/pixel-scenery-0.4.1.pkg
```

## Misc Requirements (from Roku's docs, Nov 2026)

- The package must be **4 MB or less** (certification criterion 3.7).
- The entry point is `RunScreenSaver()`. **`Main()` and `RunUserInterface()` are prohibited.**
- The manifest uses `screensaver_title` and **must not** include `title`. With `title`, Static Analysis treats the package as a channel and blocks publishing (error 4.5).
- Screensavers can't use:
  - Video (the `Video` node or `roVideoPlayer`), or `roAudioPlayer`.
  - `roChannelStore`, ads or in-app purchases.
  - Deep links or user input. Any button press ends the screensaver.
- The screensaver runs in its own BrightScript context. Its debug console is on **port 8087**, not the usual 8085.
- The manifest must set `rsg_version=1.3` (required as of Oct 1, 2026). Static Analysis requires it even though the player uses `roScreen`, not SceneGraph.
- Static Analysis warns when an app doesn't monitor memory (`roAppMemoryMonitor`), so the player enables memory warnings and logs them to the console.
- Optional: `RunScreenSaverSettings()` adds a "Change screensaver settings" menu item.

## License

MIT, see [LICENSE](LICENSE). The scenes come from [ascii.rest](https://ascii.rest), also MIT
(see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
