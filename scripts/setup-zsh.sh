#!/usr/bin/env bash
# Makes zsh load the installed completion, by adding its directory to fpath at
# the top of .zshrc, before anything can run compinit. Safe to run again.
set -euo pipefail

dir=${1:?usage: setup-zsh.sh <completion directory>}
zshrc=${ZDOTDIR:-$HOME}/.zshrc

if [[ ! -f $dir/_passmesh ]]; then
  echo 'The completion is not installed there. Run "make install" first.' >&2
  exit 1
fi
if [[ $dir != /* || $dir == *[\"\$\`\\]* || $dir == *$'\n'* ]]; then
  echo 'The completion directory must be an absolute path without quotes, "$" or backslashes.' >&2
  exit 1
fi

# Written with $HOME, like the line in docs/linux-cli.md.
if [[ $dir == "$HOME"/* ]]; then
  dir="\$HOME${dir#"$HOME"}"
fi
line="fpath=(\"$dir\" \$fpath)"

if [[ -f $zshrc ]] && grep -qxF -- "$line" "$zshrc"; then
  echo "$zshrc already has the line, so nothing was changed."
  exit 0
fi

new=$(mktemp)
trap 'rm -f "$new"' EXIT
printf '# Completion for passmesh. Must come before compinit.\n%s\n\n' "$line" >"$new"
if [[ -f $zshrc ]]; then
  cat -- "$zshrc" >>"$new"
fi
# Not mv, which would replace a symbolic link and the file mode.
cat -- "$new" >"$zshrc"
echo "Added to the top of $zshrc:"
echo "  $line"
echo 'Open a new shell to use it.'
if ! tail -n +3 -- "$zshrc" | grep -E 'compinit|oh-my-zsh|antigen' >/dev/null; then
  echo 'If Tab still does nothing, also add: autoload -Uz compinit && compinit'
fi
