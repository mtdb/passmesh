#!/usr/bin/env bash
# Installs passmesh. It is the only installer: release archives contain it, and
# the Makefile runs it from dist.
#
# The CLI goes to ~/.local and needs no root. Only the helper of fingerprint
# unlock must belong to root, so it is a separate step, needed once.
#
# DESTDIR stages the helper in another directory, without root.
set -euo pipefail
umask 022

usage() {
  cat <<'USAGE'
Usage: ./install.sh                     Install passmesh for you, in ~/.local
       sudo ./install.sh --fingerprint  Add fingerprint unlock to this computer
       Add --uninstall to either to remove it. Vaults and keys are kept.
USAGE
}

part=cli
action=install
for option in "$@"; do
  case $option in
    --fingerprint) part=fingerprint ;;
    --uninstall) action=uninstall ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      exit 2
      ;;
  esac
done

root=${DESTDIR:-}
if [[ $part == cli && $(id -u) == 0 && -n ${SUDO_USER:-} ]]; then
  echo 'Run this without sudo: passmesh is installed in your own home directory.' >&2
  exit 1
fi
if [[ $part == fingerprint && $(id -u) != 0 && -z $root ]]; then
  echo 'Fingerprint unlock needs administrator rights. Run this with sudo.' >&2
  exit 1
fi
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

# Mode, source and destination of every file.
if [[ $part == cli ]]; then
  local=${HOME:?}/.local
  files=(
    755 passmesh "$local/bin/passmesh"
    644 completions/passmesh "$local/share/bash-completion/completions/passmesh"
    644 completions/_passmesh "$local/share/zsh/site-functions/_passmesh"
    644 completions/passmesh.fish "$local/share/fish/vendor_completions.d/passmesh.fish"
  )
else
  # These paths are fixed: polkit starts only the program its policy names.
  files=(
    755 passmesh-fingerprint "$root/usr/lib/passmesh/passmesh-fingerprint"
    644 io.github.mtdb.passmesh.policy "$root/usr/share/polkit-1/actions/io.github.mtdb.passmesh.policy"
  )
fi

if [[ $action == uninstall ]]; then
  for ((i = 0; i < ${#files[@]}; i += 3)); do rm -f -- "${files[i + 2]}"; done
  if [[ $part == fingerprint ]]; then
    # The unlock tokens of every user. Passphrases still work.
    rm -f -- "$root"/var/lib/passmesh/passmesh-*.cred
    for dir in "$root/usr/lib/passmesh" "$root/var/lib/passmesh"; do
      if [[ -d $dir ]]; then rmdir --ignore-fail-on-non-empty -- "$dir"; fi
    done
    echo 'Fingerprint unlock was removed. Passphrases still work.'
  else
    echo 'passmesh was removed. Vaults and keys were kept.'
  fi
  exit 0
fi

# Checked first, so that an incomplete folder installs nothing.
for ((i = 0; i < ${#files[@]}; i += 3)); do
  if [[ ! -f ${files[i + 1]} ]]; then
    echo "${files[i + 1]} is missing next to this script, so nothing was installed." >&2
    exit 1
  fi
done
for ((i = 0; i < ${#files[@]}; i += 3)); do
  install -Dm"${files[i]}" -- "${files[i + 1]}" "${files[i + 2]}"
done

if [[ $part == fingerprint ]]; then
  echo 'Fingerprint unlock was added. Each user can now run "passmesh fingerprint enable".'
  exit 0
fi
echo "passmesh was installed in $local/bin."
if [[ :$PATH: != *":$local/bin:"* ]]; then
  echo "Add $local/bin to your PATH to use it."
fi
zshrc=${ZDOTDIR:-$HOME}/.zshrc
if [[ ${SHELL:-} == */zsh ]] && ! grep -qsF '.local/share/zsh/site-functions' -- "$zshrc"; then
  echo 'For completion in zsh, add this line at the top of ~/.zshrc:'
  # shellcheck disable=SC2016 # printed as it must be written
  echo '  fpath=("$HOME/.local/share/zsh/site-functions" $fpath)'
fi
