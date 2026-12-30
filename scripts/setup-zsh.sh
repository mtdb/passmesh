#!/usr/bin/env bash
# Makes zsh load the installed completion, by adding its directory to fpath at
# the top of .zshrc, before anything can run compinit. It can also add an
# optional "pass" alias for passmesh. Safe to run again.
set -euo pipefail

dir=${1:?usage: setup-zsh.sh <completion directory>}
zshrc=${ZDOTDIR:-$HOME}/.zshrc
alias_line='alias pass=passmesh'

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

need_completion=0
if [[ ! -f $zshrc ]] || ! grep -qxF -- "$line" "$zshrc"; then
  need_completion=1
fi
has_pass_alias=0
if [[ -f $zshrc ]] && grep -Eq '^[[:space:]]*alias[[:space:]]+([^#]*[[:space:]])?pass=' -- "$zshrc"; then
  has_pass_alias=1
fi
add_alias=0
if ((has_pass_alias == 0)); then
  answer=
  # Not read -p, which hides the prompt when the input is not a terminal.
  printf 'Configure "pass" as an alias of passmesh? [y/N] ' >&2
  if ! read -r answer; then
    answer=
  fi
  case ${answer,,} in
    y | yes) add_alias=1 ;;
  esac
fi

if ((need_completion == 0 && add_alias == 0)); then
  if ((has_pass_alias)); then
    echo "$zshrc already has the completion and pass alias lines, so nothing was changed."
  else
    echo "$zshrc already has the line, so nothing was changed."
  fi
  exit 0
fi

prepend=()
if ((need_completion)); then
  prepend+=(
    '# Completion for passmesh. Must come before compinit.'
    "$line"
    ''
  )
fi
if ((add_alias)); then
  prepend+=(
    '# Run passmesh when you type pass.'
    "$alias_line"
    ''
  )
fi

new=$(mktemp)
trap 'rm -f "$new"' EXIT
printf '%s\n' "${prepend[@]}" >"$new"
if [[ -f $zshrc ]]; then
  cat -- "$zshrc" >>"$new"
fi
# Not mv, which would replace a symbolic link and the file mode.
cat -- "$new" >"$zshrc"

echo "Added to the top of $zshrc:"
if ((need_completion)); then
  echo "  $line"
fi
if ((add_alias)); then
  echo "  $alias_line"
fi
echo 'Open a new shell to use it.'
if ! grep -Ev '^[[:space:]]*#' -- "$zshrc" | grep -Eq 'compinit|oh-my-zsh|antigen'; then
  echo 'If Tab still does nothing, also add: autoload -Uz compinit && compinit'
fi
