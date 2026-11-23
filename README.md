# roku-dusk

A Roku screensaver collection of animated ASCII-art scenes ported from
[ascii.rest](https://ascii.rest/#scenes). See
[roku-dusk-screensaver.md](roku-dusk-screensaver.md) for goals and research.

**Current status:** hello-world screensaver (SceneGraph). It shows a dusk gradient, a
sun that sinks and rises behind the horizon, and a title that drifts every 20s.

## Project layout

```
app/                    # Everything in here is zipped into the sideload package
  manifest              # screensaver_title, versions, icons, ui_resolutions, rsg_version
  source/main.brs       # RunScreenSaver() entry point
  components/
    DuskScene.xml       # SceneGraph scene: nodes + animations
    DuskScene.brs       # Scene logic: builds the sky, drives the drift timer
  images/               # Icons + sun sprite (generated placeholders)
scripts/
  generate_images.py    # Regenerates the placeholder PNGs (stdlib only)
Makefile                # build / deploy / screenshot / console
.env.example            # Copy to .env with your Roku's IP and dev password
```

## Screensaver rules to know (from Roku's docs, Nov 2026)

- The entry point is `RunScreenSaver()`. **`Main()` and `RunUserInterface()` are prohibited.**
- The manifest uses `screensaver_title` and **must not** include `title`. With `title`,
  Static Analysis treats the package as a channel and blocks publishing (error 4.5).
- No video (`Video` node, `roVideoPlayer`), `roAudioPlayer`, `roChannelStore`, ads,
  in-app purchases, deep links, or user input. Any button press ends the screensaver.
- The screensaver runs in its own BrightScript context. Its debug console is on **port 8087**,
  not the usual 8085.
- `rsg_version=1.3` is required for certification as of Oct 1, 2026.
- Optional: `RunScreenSaverSettings()` adds a "Change screensaver settings" menu item.

## 1. Put your Roku in developer mode (one time)

1. On the Roku remote, press **Home ×3, Up ×2, Right, Left, Right, Left, Right**.
2. Note the IP address shown and choose **Enable installer and restart**.
3. Accept the license and set a dev password. The device reboots.
4. Check it: open `http://<ROKU_IP>` in a browser and log in as `rokudev` with that password.

## 2. Configure this repo

```bash
cp .env.example .env
```

Edit `.env` and set `ROKU_IP` and `ROKU_PASSWORD`.

## 3. Build and sideload

```bash
make deploy
```

This zips `app/` into `out/roku-dusk.zip` and uploads it to the device's Development
Application Installer. Only one dev app can be sideloaded at a time, and a new one
replaces the old.

If you'd rather not use the Makefile, run `make build` and upload `out/roku-dusk.zip`
by hand at `http://<ROKU_IP>`.

## 4. Run it

Screensavers don't show up on the Home screen. To run it:

1. Go to **Settings → Theme → Screensavers**.
2. Select **roku-dusk** and choose **Preview**, or set it as the screensaver.
3. To see it start by itself, set **Wait time** to the shortest value and leave the remote alone.

## 5. Debug

```bash
make console
```

This connects to the screensaver debugger on port 8087. Leave it running while you start
the screensaver, and `print` output and crashes will show up there. If you see nothing on
8087, try `nc <ROKU_IP> 8085`.

```bash
make screenshot
```

This saves a screenshot to `out/`. Roku's screenshot utility targets the sideloaded dev
app, so take it while the screensaver preview is running.

## Editing tips

- After a change, run `make deploy` again. If the installer says "Identical to previous
  version", nothing changed in the zip.
- Bump `build_version` in the manifest whenever you want an easy way to confirm which
  build is running.
- The [BrightScript Language](https://marketplace.visualstudio.com/items?itemName=RokuCommunity.brightscript)
  VS Code extension adds syntax checking and can deploy and debug from the editor.
- The images are placeholders. Run `make images` to regenerate them, or replace the PNGs.
  Icon sizes: FHD 540×405, HD 290×218.
