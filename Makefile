# Pixel Scenery build & deploy helpers.
# Configure your device in .env (see .env.example).

-include .env

APP_DIR  := app
OUT_DIR  := out
ZIP      := $(OUT_DIR)/roku-dusk.zip
ROKU_USER ?= rokudev
# Every scenes/<id>.json is rendered and packaged. SCENE picks one for `scene` and `preview`.
SCENES   := $(basename $(notdir $(wildcard scenes/*.json)))
SCENE    ?= alpine-dawn
SCENE_META := $(SCENES:%=$(APP_DIR)/scenes/%/meta.json)
# The installer answers 400 when an install fails, with the reason (such as a compile
# error and its line number) in the body, so deploy uses CURL_RAW (no --fail).
CURL_RAW := curl --silent --show-error --user $(ROKU_USER):$(ROKU_PASSWORD) --digest
CURL     := $(CURL_RAW) --fail

# THRESHOLD overrides a scene's change threshold for `make try` (see the porting skill).
THRESHOLD ?=

.PHONY: help scene scenes preview pieces test test-update build try images deploy remove screenshot console clean check-env

help:
	@echo "make pieces       List the ascii.rest pieces that can be ported, and which are done"
	@echo "make scene        Render SCENE=$(SCENE) offline (always), using scenes/$(SCENE).json"
	@echo "make preview      Check SCENE's loop and write 720p PNGs to $(OUT_DIR)/preview"
	@echo "make test         Build, then run the tests in tests/"
	@echo "make test-update  Build, then accept the current rendered output as the new snapshot"
	@echo "make images       Regenerate the app icons from art/icon.png (needs ImageMagick)"
	@echo "make build        Render any stale scenes ($(SCENES)) and zip app/ into $(ZIP)"
	@echo "make deploy       Build and sideload to the Roku at ROKU_IP"
	@echo "make try          Render SCENE with THRESHOLD=<n> (not saved) and sideload it, to judge on the TV"
	@echo "make remove       Uninstall the sideloaded dev app"
	@echo "make screenshot   Save a screenshot of the dev app to $(OUT_DIR)/"
	@echo "make console      Open the screensaver debug console (port 8087)"
	@echo "make clean        Delete $(OUT_DIR)/"

pieces:
	node tools/list-pieces.mjs

# Icons: crop the source art to 4:3 and size it for each resolution.
images:
	magick art/icon.png -gravity center -crop 4:3 +repage -filter Lanczos -resize '540x405!' -strip -quality 90 $(APP_DIR)/images/icon_fhd.jpg
	magick art/icon.png -gravity center -crop 4:3 +repage -filter Lanczos -resize '290x218!' -strip -quality 90 $(APP_DIR)/images/icon_hd.jpg

# Scene data is generated (git-ignored); re-render a scene when its config, its
# patch, the tools or the package change.
.SECONDEXPANSION:
$(APP_DIR)/scenes/%/meta.json: scenes/%.json $$(wildcard scenes/patches/$$*.js) tools/render-scene.mjs tools/png.mjs package-lock.json
	node tools/render-scene.mjs $*

scenes: $(SCENE_META)

scene:
	node tools/render-scene.mjs $(SCENE)

preview: $(APP_DIR)/scenes/$(SCENE)/meta.json
	node tools/preview-scene.mjs $(SCENE)

build: $(SCENE_META)
	@mkdir -p $(OUT_DIR)
	@rm -f $(ZIP)
	cd $(APP_DIR) && zip -q -r -9 ../$(ZIP) . -x '.*' -x '*/.*'
	@for s in $(SCENES); do zipinfo -l $(ZIP) "scenes/$$s/frames.bin" | awk -v s=$$s '$$NF ~ /frames.bin$$/ {printf "  %s: %.0f KB zipped (aim: 250 KB or less, for 15 scenes)\n", s, $$6/1024}'; done
	@echo "Built $(ZIP) ($$(wc -c < $(ZIP) | awk '{printf "%.2f", $$1/1048576}') MB of the 4 MB limit)"

test: build
	node --test tests/*.test.mjs

test-update: build
	node --test --test-update-snapshots tests/*.test.mjs

# Renders with a threshold that isn't in scenes/<id>.json, so `make test` fails
# until you run `make scene SCENE=<id>` (or save the value in the config).
try: check-env
	@test -n "$(THRESHOLD)" || (echo "usage: make try SCENE=<id> THRESHOLD=<n>"; exit 1)
	THRESHOLD=$(THRESHOLD) node tools/render-scene.mjs $(SCENE)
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
