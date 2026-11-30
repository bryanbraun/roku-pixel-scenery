# Pixel Scenery build & deploy helpers.
# Configure your device in .env (see .env.example).

-include .env

APP_DIR  := app
OUT_DIR  := out
ZIP      := $(OUT_DIR)/roku-dusk.zip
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

.PHONY: FORCE help scene scenes preview pieces test test-update build try images deploy remove screenshot console clean check-env check-scene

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

check-env:
	@test -n "$(ROKU_IP)" || (echo "ROKU_IP is not set. Copy .env.example to .env and fill it in."; exit 1)
	@test -n "$(ROKU_PASSWORD)" || (echo "ROKU_PASSWORD is not set. Copy .env.example to .env and fill it in."; exit 1)
