# Installs for the current user by default. For the whole system:
#   make build && sudo make install PREFIX=/usr/local
PREFIX ?= $(HOME)/.local
DESTDIR ?=
# One version for every client.
VERSION := $(shell cat VERSION)

# Android: the SDK, and the emulator for manual tests.
ANDROID_HOME ?= $(HOME)/Android/Sdk
AVD ?= passmesh-api33
AVD_IMAGE ?= system-images;android-33;default;x86_64
export ANDROID_HOME

.PHONY: build test install setup-zsh android-avd android-emulator android-run browser-pack release

# A static, reproducible binary and its completion files.
build:
	mkdir -p dist/completions
	CGO_ENABLED=0 GOOS=linux go build -trimpath -buildvcs=false -ldflags='-s -w -buildid= -X main.version=$(VERSION)' -o dist/passmesh ./cmd/passmesh
	dist/passmesh completion bash >dist/completions/passmesh
	dist/passmesh completion zsh >dist/completions/_passmesh
	dist/passmesh completion fish >dist/completions/passmesh.fish
	cd dist && sha256sum passmesh

test:
	./scripts/quality.sh --fast

# Build the unpacked browser extension and a ZIP for manual installation.
browser-pack:
	cd browser && pnpm run build && pnpm run audit:bundle
	python3 browser/scripts/package.py
	@echo 'Unpacked extension: browser/dist/extension'
	@echo 'ZIP archive: browser/dist/passmesh-extension.zip'

# The release files for VERSION, from a clean checkout tagged v$(VERSION).
# See docs/release.md.
release:
	./scripts/release.sh

# Does not build, so that "sudo make install" never runs the compiler as root.
install:
	@test -x dist/passmesh || { echo 'Run "make build" first.' >&2; exit 1; }
	install -Dm755 dist/passmesh '$(DESTDIR)$(PREFIX)/bin/passmesh'
	install -Dm644 dist/completions/passmesh '$(DESTDIR)$(PREFIX)/share/bash-completion/completions/passmesh'
	install -Dm644 dist/completions/_passmesh '$(DESTDIR)$(PREFIX)/share/zsh/site-functions/_passmesh'
	install -Dm644 dist/completions/passmesh.fish '$(DESTDIR)$(PREFIX)/share/fish/vendor_completions.d/passmesh.fish'
	@echo 'For completion in zsh, run "make setup-zsh" once, without sudo.'

# Separate from install, which must not change files in the home directory.
setup-zsh:
	./scripts/setup-zsh.sh '$(PREFIX)/share/zsh/site-functions'

# An Android 13 emulator without Google Play Services, with a hardware
# keyboard. Downloads the system image if needed.
android-avd:
	@if '$(ANDROID_HOME)/emulator/emulator' -list-avds | grep -qx '$(AVD)'; then \
		echo 'The emulator $(AVD) exists.'; \
	else \
		'$(ANDROID_HOME)/cmdline-tools/latest/bin/sdkmanager' --install emulator platform-tools '$(AVD_IMAGE)' && \
		echo no | '$(ANDROID_HOME)/cmdline-tools/latest/bin/avdmanager' create avd --name '$(AVD)' \
			--package '$(AVD_IMAGE)' --device pixel_6 && \
		echo hw.keyboard=yes >>'$(HOME)/.android/avd/$(AVD).avd/config.ini'; \
	fi

# Starts the emulator in its own window and returns once it has booted.
android-emulator: android-avd
	'$(ANDROID_HOME)/emulator/emulator' -avd '$(AVD)' -no-snapshot-save >/dev/null 2>&1 &
	'$(ANDROID_HOME)/platform-tools/adb' wait-for-device shell \
		'while [ "$$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done'
	@echo 'The emulator $(AVD) is ready. Run "make android-run".'

# Builds the debug app, installs it on the running emulator or device, and
# opens it.
android-run:
	android/gradlew --project-dir android installDebug
	'$(ANDROID_HOME)/platform-tools/adb' shell am start -n io.github.mtdb.passmesh/.ui.MainActivity
