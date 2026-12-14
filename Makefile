# Installs for the current user by default. For the whole system:
#   make build && sudo make install PREFIX=/usr/local
PREFIX ?= $(HOME)/.local
DESTDIR ?=

.PHONY: build test install setup-zsh

# A static, reproducible binary and its completion files.
build:
	mkdir -p dist/completions
	CGO_ENABLED=0 GOOS=linux go build -trimpath -buildvcs=false -ldflags='-s -w -buildid=' -o dist/passmesh ./cmd/passmesh
	dist/passmesh completion bash >dist/completions/passmesh
	dist/passmesh completion zsh >dist/completions/_passmesh
	dist/passmesh completion fish >dist/completions/passmesh.fish
	cd dist && sha256sum passmesh

test:
	./scripts/quality.sh --fast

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
