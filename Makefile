# Pixel Scenery build & deploy helpers.
# Configure your device in .env (see .env.example).

-include .env

APP_DIR  := app
OUT_DIR  := out
ZIP      := $(OUT_DIR)/pixel-scenery.zip
ROKU_USER ?= rokudev
# Every scenes/<id>.json is a scene. The screensaver plays a random packaged scene.
# SCENE=<id> picks one: `scene`, `preview` and `try` need it, and with `build` or
# `deploy` it packages only that scene, to preview it on the Roku.
SCENES   := $(basename $(notdir $(wildcard scenes/*.json)))
SCENE    ?=
PACKAGED := $(if $(SCENE),$(SCENE),$(SCENES))
PACKAGED_META := $(PACKAGED:%=$(APP_DIR)/scenes/%/meta.json)
# The installer answers 400 when an install fails, with the reason (such as a compile
# error and its line number) in the body, so deploy uses CURL_RAW (no --fail).
CURL_RAW := curl --silent --show-error --user $(ROKU_USER):$(ROKU_PASSWORD) --digest
CURL     := $(CURL_RAW) --fail

# THRESHOLD=<n> and DOT_THRESHOLD=<n> override the packaged scenes' change threshold
# and dot threshold for `build`, `deploy` and `try`, without saving them (see the
# porting skill).
THRESHOLD ?=
DOT_THRESHOLD ?=
OVERRIDES := $(THRESHOLD)/$(DOT_THRESHOLD)
# The version in app/manifest (major.minor.build), used to name signed packages.
VERSION  := $(shell awk -F= '/^major_version=/{a=$$2} /^minor_version=/{b=$$2} /^build_version=/{c=$$2} END{print a"."b"."c}' $(APP_DIR)/manifest)
PKG_OUT  := $(OUT_DIR)/pixel-scenery-$(VERSION).pkg
# A copy of each signed package is kept here (git-ignored, and `make clean` leaves it):
# a package and its password are how the signing key is restored (`make rekey`).
BACKUP_DIR := backups

.PHONY: FORCE help scene scenes preview pieces test test-update build try images deploy package genkey rekey remove screenshot console clean check-env check-signing check-scene

help:
	@echo "make pieces       List the ascii.rest pieces that can be ported, and which are done"
	@echo "make scene        Render SCENE=<id> offline (always), using scenes/<id>.json"
	@echo "make preview      Check SCENE=<id>'s loop and write 720p PNGs to $(OUT_DIR)/preview"
	@echo "make test         Build every scene, then run the tests in tests/"
	@echo "make test-update  Build, then accept the current rendered output as the new snapshot"
	@echo "make images       Regenerate the app icons from art/icon.png (needs ImageMagick)"
	@echo "make build        Render any stale scenes and zip app/ into $(ZIP) (SCENE=<id>: only that scene)"
	@echo "make deploy       Build and sideload to the Roku at ROKU_IP (SCENE=<id>: only that scene)"
	@echo "make try          Render SCENE=<id> with THRESHOLD=<n> and/or DOT_THRESHOLD=<n> (not saved), sideload only it"
	@echo "make package      Test, sideload every scene, and have the Roku sign it: $(PKG_OUT)"
	@echo "make genkey       Generate a new signing key on the Roku (one time; replaces its key)"
	@echo "make rekey        Load the signing key from an earlier package: PKG=<file.pkg>"
	@echo "make remove       Uninstall the sideloaded dev app"
	@echo "make screenshot   Save a screenshot of the dev app to $(OUT_DIR)/"
	@echo "make console      Open the screensaver debug console (port 8087)"
	@echo "make clean        Delete $(OUT_DIR)/"

pieces:
	node tools/list-pieces.mjs

# Icons: crop the source art to 4:3 and size it for each resolution. Quality 85 looks
# the same as 90 and saves about 60 KB of the 4 MB package.
images:
	magick art/icon.png -gravity center -crop 4:3 +repage -filter Lanczos -resize '540x405!' -strip -quality 85 $(APP_DIR)/images/icon_fhd.jpg
	magick art/icon.png -gravity center -crop 4:3 +repage -filter Lanczos -resize '290x218!' -strip -quality 85 $(APP_DIR)/images/icon_hd.jpg

# Scene data is generated (git-ignored); re-render a scene when its config, its
# patch, the tools or the package change.
.SECONDEXPANSION:
$(APP_DIR)/scenes/%/meta.json: scenes/%.json $$(wildcard scenes/patches/$$*.js) tools/render-scene.mjs tools/png.mjs package-lock.json
	node tools/render-scene.mjs $*
	@echo '$(OVERRIDES)' > $(@D)/.threshold

# Each scene folder records the THRESHOLD and DOT_THRESHOLD it was rendered with in
# .threshold (empty for the config's values; dotfiles aren't zipped). A packaged scene
# rendered with different overrides than this run's is re-rendered, so an override
# always takes effect, and leaving it off goes back to the config's values.
threshold_of = $(shell cat $(APP_DIR)/scenes/$(1)/.threshold 2>/dev/null)
THRESHOLD_STALE := $(foreach s,$(PACKAGED),$(if $(filter-out x$(OVERRIDES),x$(call threshold_of,$(s))),$(s)))
$(THRESHOLD_STALE:%=$(APP_DIR)/scenes/%/meta.json): FORCE
FORCE:

scenes: $(SCENES:%=$(APP_DIR)/scenes/%/meta.json)

check-scene:
	@test -n "$(SCENE)" || (echo "Set SCENE=<id>. Scenes: $(SCENES)"; exit 1)
	@test -f scenes/$(SCENE).json || (echo "No scenes/$(SCENE).json. Scenes: $(SCENES)"; exit 1)

scene: check-scene
	node tools/render-scene.mjs $(SCENE)
	@echo '$(OVERRIDES)' > $(APP_DIR)/scenes/$(SCENE)/.threshold

preview: check-scene $(PACKAGED_META)
	node tools/preview-scene.mjs $(SCENE)

# The app without any scenes, then only the packaged scenes' folders.
build: $(if $(SCENE),check-scene) $(PACKAGED_META)
	@mkdir -p $(OUT_DIR)
	@rm -f $(ZIP)
	cd $(APP_DIR) && zip -q -r -9 ../$(ZIP) . -x '.*' -x '*/.*' -x 'scenes/*' && zip -q -r -9 ../$(ZIP) $(PACKAGED:%=scenes/%) -x '*/.*'
	@for s in $(PACKAGED); do zipinfo -l $(ZIP) "scenes/$$s/frames.bin" | awk -v s=$$s '$$NF ~ /frames.bin$$/ {printf "  %s: %.0f KB zipped (goal: 250 KB or less; limit: 500 KB)\n", s, $$6/1024}'; done
	@echo "Built $(ZIP) with $(words $(PACKAGED)) scene(s) ($$(wc -c < $(ZIP) | awk '{printf "%.2f", $$1/1048576}') MB of the 4 MB limit)"

# Tests always build the full package (every scene).
test:
	@$(MAKE) --no-print-directory build SCENE=
	node --test tests/*.test.mjs

test-update:
	@$(MAKE) --no-print-directory build SCENE=
	node --test --test-update-snapshots tests/*.test.mjs

# Deploys only SCENE, rendered with thresholds that aren't in scenes/<id>.json. The
# next build without them re-renders it with the config's values.
try: check-env check-scene
	@test -n "$(THRESHOLD)$(DOT_THRESHOLD)" || (echo "usage: make try SCENE=<id> THRESHOLD=<n> and/or DOT_THRESHOLD=<n>"; exit 1)
	@$(MAKE) --no-print-directory deploy

deploy: check-env build
	@echo "Sideloading to $(ROKU_IP)..."
	@resp=$$($(CURL_RAW) --form-string "mysubmit=Replace" -F "archive=@$(ZIP)" \
		"http://$(ROKU_IP)/plugin_install") || exit 1; \
	status=$$(echo "$$resp" | grep -oE "Install Success|Identical to previous version|Install Failure[^<\"]*|Application Received[^<\"]*" | sed -E 's/(\\)+n/ /g; s/ +$$//' | sort -u); \
	if [ -z "$$status" ]; then echo "Uploaded, but no install status found in the response."; exit 1; else echo "$$status"; fi; \
	echo "$$status" | grep -q "Install Failure" && exit 1 || true

# Signed package for the Streaming Store (see "Publishing" in the README). Runs the
# tests, sideloads the full app with the configs' settings, then has the Roku sign it
# with the key stored on it, and downloads the .pkg.
package: check-env check-signing
	@test -z "$(SCENE)$(THRESHOLD)$(DOT_THRESHOLD)" || (echo "make package always packages every scene with the configs' settings: leave out SCENE, THRESHOLD and DOT_THRESHOLD."; exit 1)
	@$(MAKE) --no-print-directory test
	@$(MAKE) --no-print-directory deploy
	@page=$$($(CURL) "http://$(ROKU_IP)/plugin_package") || exit 1; \
	if ! echo "$$page" | grep -q "$(ROKU_DEV_ID)"; then \
		echo "The Packager page doesn't show Dev ID $(ROKU_DEV_ID), so the Roku may hold a different signing key."; \
		echo "Check http://$(ROKU_IP)/plugin_package, or load the key with: make rekey PKG=<an earlier .pkg>"; exit 1; fi
	@echo "Signing Pixel Scenery $(VERSION)..."
	@resp=$$($(CURL) --form-string "mysubmit=Package" --form-string "app_name=Pixel Scenery/$(VERSION)" \
		--form-string "passwd=$(ROKU_SIGN_PASSWORD)" --form-string "pkg_time=$$(date +%s)000" \
		"http://$(ROKU_IP)/plugin_package") || exit 1; \
	path=$$(echo "$$resp" | grep -oE 'pkgs/+[A-Za-z0-9_.-]+\.pkg' | head -1); \
	if [ -z "$$path" ]; then \
		echo "The Roku didn't return a package. Check ROKU_SIGN_PASSWORD, and that the Roku is linked to your developer account and online."; exit 1; fi; \
	$(CURL) -o "$(PKG_OUT)" "http://$(ROKU_IP)/$$path" || exit 1; \
	mkdir -p $(BACKUP_DIR) && cp "$(PKG_OUT)" $(BACKUP_DIR)/ || exit 1; \
	echo "Saved $(PKG_OUT), with a copy in $(BACKUP_DIR)/. Upload it in the Developer Dashboard."

# One time per app: generates a new signing key on the Roku and prints its Dev ID and
# password. Every update of a published app must be signed with the same key, so this
# asks first: it replaces the key on the device (an earlier package can restore it with
# `make rekey`).
genkey: check-env
	@echo "This generates a new signing key on the Roku at $(ROKU_IP), replacing the one it holds."
	@echo "Don't run it for an app that's already published: use make rekey with its package instead."
	@read -p "Type genkey to continue: " answer; test "$$answer" = genkey || (echo "Cancelled."; exit 1)
	@echo "Running genkey (about 30 s). Save the Dev ID and password it prints, in .env and a password manager."
	@(printf 'genkey\r\n'; sleep 30) | nc $(ROKU_IP) 8080

# Loads the signing key from an earlier signed package (with its password) onto the Roku.
rekey: check-env
	@test -n "$(PKG)" || (echo "usage: make rekey PKG=<a .pkg signed with the key>"; exit 1)
	@test -n "$(ROKU_SIGN_PASSWORD)" || (echo "ROKU_SIGN_PASSWORD is not set (see .env.example)."; exit 1)
	@resp=$$($(CURL_RAW) --form-string "mysubmit=Rekey" -F "archive=@$(PKG)" \
		--form-string "passwd=$(ROKU_SIGN_PASSWORD)" "http://$(ROKU_IP)/plugin_inspect") || exit 1; \
	if echo "$$resp" | grep -qi "success"; then echo "Rekeyed the Roku with the key from $(PKG)."; \
	else echo "Rekey failed: check that ROKU_SIGN_PASSWORD is the password for $(PKG)."; exit 1; fi

remove: check-env
	@$(CURL) --form-string "mysubmit=Delete" --form-string "archive=" \
		"http://$(ROKU_IP)/plugin_install" > /dev/null && echo "Removed dev app"

screenshot: check-env
	@mkdir -p $(OUT_DIR)
	@img=$$($(CURL) --form-string "mysubmit=Screenshot" "http://$(ROKU_IP)/plugin_inspect" \
		| grep -oE 'pkgs/dev\.(jpg|png)' | head -1); \
	if [ -z "$$img" ]; then echo "No screenshot returned (is the dev app running?)"; exit 1; fi; \
	file="$(OUT_DIR)/screenshot-$$(date +%Y%m%d-%H%M%S).$${img##*.}"; \
	$(CURL) -o "$$file" "http://$(ROKU_IP)/$$img" && echo "Saved $$file"

console: check-env
	@echo "Connecting to screensaver debugger on $(ROKU_IP):8087 (Ctrl-C to quit)"
	nc $(ROKU_IP) 8087

clean:
	rm -rf $(OUT_DIR)

check-signing:
	@test -n "$(ROKU_DEV_ID)" || (echo "ROKU_DEV_ID is not set. See Publishing in the README (make genkey prints it)."; exit 1)
	@test -n "$(ROKU_SIGN_PASSWORD)" || (echo "ROKU_SIGN_PASSWORD is not set. See Publishing in the README (make genkey prints it)."; exit 1)

check-env:
	@test -n "$(ROKU_IP)" || (echo "ROKU_IP is not set. Copy .env.example to .env and fill it in."; exit 1)
	@test -n "$(ROKU_PASSWORD)" || (echo "ROKU_PASSWORD is not set. Copy .env.example to .env and fill it in."; exit 1)
