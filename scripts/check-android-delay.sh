#!/usr/bin/env bash
# Runs the delayed SSH read, pending change, editor, autofill and move
# instrumentation tests (DelayedSshReadTest, PendingChangeTest,
# EditorBackgroundTest, AutofillTest and RepositoryMoveTest) against a throwaway
# local sshd that serves the sample vault and delays every SSH command. Gradle
# uninstalls the app afterwards, with any device enrolled in it, so use an
# emulator without one. EditorBackgroundTest and AutofillTest need a screen lock.
#
# Usage: scripts/check-android-delay.sh [DELAY_MILLIS]
# Needs: a booted emulator or device, ANDROID_HOME, sshd, git, ssh-keygen and
# python3. The sample vault and the host key stay in a temporary directory.
set -euo pipefail

delay=${1:-2000}
root=$(cd "$(dirname "$0")/.." && pwd)
ANDROID_HOME=${ANDROID_HOME:-$HOME/Android/Sdk}
adb="$ANDROID_HOME/platform-tools/adb"
sshd=
for candidate in /usr/bin/sshd /usr/sbin/sshd; do
  if [[ -x $candidate ]]; then
    sshd=$candidate
    break
  fi
done
[[ -n $sshd ]] || {
  echo "sshd is not installed" >&2
  exit 1
}
"$adb" get-state >/dev/null || {
  echo "No device or emulator is attached" >&2
  exit 1
}

tmp=$(mktemp -d)
chmod 700 "$tmp"
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')

cleanup() {
  "$adb" reverse --remove "tcp:$port" >/dev/null 2>&1 || true
  if [[ -n ${sshd_pid:-} ]]; then
    kill "$sshd_pid" 2>/dev/null || true
    wait "$sshd_pid" 2>/dev/null || true
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT

# The sample vault and its bare repository.
(cd "$root" && go test ./internal/vault -run '^TestSampleVault$' -count=1 -args -sample "$tmp/sample" -writer) >/dev/null
work=$tmp/work
mkdir -p "$work"
cp -a "$tmp/sample/repository/." "$work/"
git -C "$work" init -q -b main
git -C "$work" -c user.name=t -c user.email=t@t add -A
git -C "$work" -c user.name=t -c user.email=t@t commit -q -m vault
git clone -q --bare "$work" "$tmp/vault.git"
git -C "$tmp/vault.git" config uploadpack.allowFilter true
git -C "$tmp/vault.git" config uploadpack.allowReachableSHA1InWant true

ssh-keygen -q -t ed25519 -N "" -C "" -f "$tmp/host"
seconds=$(python3 -c "print($delay / 1000)")
cat >"$tmp/force" <<EOF
#!/bin/sh
sleep $seconds
exec /bin/sh -c "\$SSH_ORIGINAL_COMMAND"
EOF
chmod 700 "$tmp/force"
cat >"$tmp/sshd_config" <<EOF
ListenAddress 127.0.0.1
Port $port
HostKey $tmp/host
PidFile none
AuthorizedKeysFile $tmp/sample/keys/reader-ssh.pub
StrictModes no
UsePAM no
PasswordAuthentication no
KbdInteractiveAuthentication no
ForceCommand /bin/sh $tmp/force
EOF
chmod 600 "$tmp/sshd_config"
"$sshd" -D -e -f "$tmp/sshd_config" >"$tmp/sshd.log" 2>&1 &
sshd_pid=$!
for _ in $(seq 50); do
  if python3 - "$port" <<'EOF'
import socket, sys
try:
    socket.create_connection(("127.0.0.1", int(sys.argv[1])), 0.2).close()
except OSError:
    sys.exit(1)
EOF
  then
    break
  fi
  sleep 0.1
done

# Forward the device's loopback port to the host's sshd.
"$adb" reverse "tcp:$port" "tcp:$port"
url="ssh://$(id -un)@127.0.0.1:$port$tmp/vault.git"

"$root/android/gradlew" --project-dir "$root/android" connectedDebugAndroidTest \
  -Ppassmesh.sample="$tmp/sample" \
  -Pandroid.testInstrumentationRunnerArguments.class=io.github.mtdb.passmesh.ui.DelayedSshReadTest,io.github.mtdb.passmesh.ui.PendingChangeTest,io.github.mtdb.passmesh.ui.EditorBackgroundTest,io.github.mtdb.passmesh.ui.RepositoryMoveTest,io.github.mtdb.passmesh.autofill.AutofillTest \
  -Pandroid.testInstrumentationRunnerArguments.passmesh.ssh.url="$url" \
  -Pandroid.testInstrumentationRunnerArguments.passmesh.ssh.delay="$delay"
