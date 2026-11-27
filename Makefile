# roku-dusk build & deploy helpers.
# Configure your device in .env (see .env.example).

-include .env

APP_DIR  := app
OUT_DIR  := out
ZIP      := $(OUT_DIR)/roku-dusk.zip
ROKU_USER ?= rokudev
SCENE    ?= alpine-dawn
SCENE_DIR := $(APP_DIR)/scenes/$(SCENE)
CURL     := curl --silent --show-error --fail --user $(ROKU_USER):$(ROKU_PASSWORD) --digest

.PHONY: help scene preview build images deploy remove screenshot console clean check-env

help:
	@echo "make scene       Render $(SCENE) offline into $(SCENE_DIR), using scenes/$(SCENE).json"
	@echo "make preview     Check the loop and write 720p PNGs to $(OUT_DIR)/preview"
	@echo "make images      Regenerate placeholder icons in app/images"
	@echo "make build       Zip app/ into $(ZIP)"
	@echo "make deploy      Build and sideload to the Roku at ROKU_IP"
	@echo "make remove      Uninstall the sideloaded dev app"
	@echo "make screenshot  Save a screenshot of the dev app to $(OUT_DIR)/"
	@echo "make console     Open the screensaver debug console (port 8087)"
	@echo "make clean       Delete $(OUT_DIR)/"

images:
	python3 scripts/generate_images.py

# Scene data is generated (git-ignored); re-render when the tools or package change.
$(SCENE_DIR)/meta.json: scenes/$(SCENE).json $(wildcard scenes/patches/$(SCENE).js) tools/render-scene.mjs tools/png.mjs package-lock.json
	node tools/render-scene.mjs $(SCENE)

scene:
	node tools/render-scene.mjs $(SCENE)

preview: $(SCENE_DIR)/meta.json
	node tools/preview-scene.mjs $(SCENE)

build: $(SCENE_DIR)/meta.json
	@mkdir -p $(OUT_DIR)
	@rm -f $(ZIP)
	cd $(APP_DIR) && zip -q -r -9 ../$(ZIP) . -x '.*' -x '*/.*'
	@echo "Built $(ZIP)"

deploy: check-env build
	@echo "Sideloading to $(ROKU_IP)..."
	@resp=$$($(CURL) --form-string "mysubmit=Replace" -F "archive=@$(ZIP)" \
		"http://$(ROKU_IP)/plugin_install") || exit 1; \
	status=$$(echo "$$resp" | grep -oE "Install Success|Identical to previous version|Install Failure[^<\"]*|Application Received[^<\"]*" | sort -u); \
	if [ -z "$$status" ]; then echo "Uploaded, but no install status found in the response."; else echo "$$status"; fi; \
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
