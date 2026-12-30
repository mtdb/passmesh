package main

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"testing"
	"time"

	"passmesh/internal/keys"
	"passmesh/internal/vault"

	"golang.org/x/sys/unix"
)

// session is a program running on a pseudo-terminal.
type session struct {
	t      *testing.T
	tty    *os.File
	output chan []byte
	seen   []byte
}

// openTerminal returns both ends of a new pseudo-terminal.
func openTerminal(t *testing.T) (master, slave *os.File) {
	t.Helper()
	master, err := os.OpenFile("/dev/ptmx", os.O_RDWR|unix.O_NOCTTY, 0)
	if err != nil {
		t.Skipf("no pseudo-terminal: %v", err)
	}
	t.Cleanup(func() { master.Close() })
	fd := int(master.Fd())
	if err := unix.IoctlSetPointerInt(fd, unix.TIOCSPTLCK, 0); err != nil {
		t.Fatal(err)
	}
	number, err := unix.IoctlGetInt(fd, unix.TIOCGPTN)
	if err != nil {
		t.Fatal(err)
	}
	if err := unix.IoctlSetWinsize(fd, unix.TIOCSWINSZ, &unix.Winsize{Row: 40, Col: 200}); err != nil {
		t.Fatal(err)
	}
	slave, err = os.OpenFile(fmt.Sprintf("/dev/pts/%d", number), os.O_RDWR|unix.O_NOCTTY, 0)
	if err != nil {
		t.Fatal(err)
	}
	return master, slave
}

func startSession(t *testing.T, cmd *exec.Cmd) *session {
	t.Helper()
	master, slave := openTerminal(t)
	defer slave.Close()
	cmd.Stdin, cmd.Stdout, cmd.Stderr = slave, slave, slave
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	s := &session{t: t, tty: master, output: make(chan []byte, 1000)}
	go s.read()
	return s
}

// read passes on the output of the program until it ends.
func (s *session) read() {
	defer close(s.output)
	for {
		buffer := make([]byte, 4096)
		n, err := s.tty.Read(buffer)
		if err != nil {
			return
		}
		s.output <- buffer[:n]
	}
}

func (s *session) send(text string) {
	s.t.Helper()
	if _, err := s.tty.WriteString(text); err != nil {
		s.t.Fatal(err)
	}
}

// expect waits for pattern and returns its first group. It forgets the output
// up to the match.
func (s *session) expect(pattern string) string {
	s.t.Helper()
	re := regexp.MustCompile(pattern)
	timeout := time.After(15 * time.Second)
	for {
		if m := re.FindSubmatchIndex(s.seen); m != nil {
			group := ""
			if len(m) > 2 {
				group = string(s.seen[m[2]:m[3]])
			}
			s.seen = bytes.Clone(s.seen[m[1]:])
			return group
		}
		select {
		case data, ok := <-s.output:
			if !ok {
				s.t.Fatalf("the program ended before printing %q; output: %q", pattern, s.seen)
			}
			s.seen = append(s.seen, data...)
		case <-timeout:
			s.t.Fatalf("no %q in the output: %q", pattern, s.seen)
		}
	}
}

// installed makes the test binary available as "passmesh" and returns the
// environment to run it as the given machine, without a Secret Service.
func installed(t *testing.T, m *machine) []string {
	t.Helper()
	bin := t.TempDir()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(self, filepath.Join(bin, "passmesh")); err != nil {
		t.Fatal(err)
	}
	// The real directories are named by the XDG variables plus "passmesh".
	env := []string{
		"PATH=" + bin + ":" + os.Getenv("PATH"), "HOME=" + m.home, "TERM=xterm", "LC_ALL=C.UTF-8",
		"DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent", "PASSMESH_TEST_MAIN=1",
	}
	for name, dir := range map[string]*string{"CONFIG": &m.dirs.config, "DATA": &m.dirs.data, "CACHE": &m.dirs.cache} {
		base := filepath.Join(m.home, "xdg-"+strings.ToLower(name))
		env = append(env, "XDG_"+name+"_HOME="+base)
		moved := filepath.Join(base, "passmesh")
		if err := os.MkdirAll(base, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(*dir, moved); err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
		*dir = moved
	}
	return env
}

// interactiveShell is a shell and how it loads the completion.
type interactiveShell struct {
	name string
	args []string
	load string
}

var interactiveShells = []interactiveShell{
	{"bash", []string{"--norc", "--noprofile", "-i"},
		"PS1='READY> '; source <(passmesh completion bash)\n"},
	{"zsh", []string{"-f", "-i"},
		"PS1='READY> '; bindkey -e; autoload -U compinit; compinit -u -D; source <(passmesh completion zsh)\n"},
	{"fish", []string{"--no-config", "-i"},
		"function fish_prompt; echo -n 'READY> '; end; passmesh completion fish | source\n"},
}

// shellCompletions are typed after "passmesh ". The wanted arguments are joined
// with "|".
var shellCompletions = []struct{ typed, want string }{
	{"show dev/gitl\tX", "show|dev/gitlab|X"}, // an entry is followed by a space
	{"show dev/a\tX", "show|dev/aws/X"},       // a folder is not
	{"show dev/a\t\t", "show|dev/aws/root"},   // and completion continues inside
	{"show github\tX", "show|dev/github|X"},   // a match anywhere
	{"show my\t\tX", "show|my bank/main account|X"},
	{"show my\\ bank/m\tX", "show|my bank/main account|X"},
	{"show \"my bank/m\tX", "show|my bank/main account|X"},
	{"show odd\t\tX", "show|odd:name/x|X"},
	{"show cash\tX", "show|cash $5|X"},
	{"show dev/github u\tX", "show|dev/github|username|X"},
	{"share dev/github --group m\tX", "share|dev/github|--group|my group|X"},
	{"dev/gitl\tX", "dev/gitlab|X"},
	{"github\tX", "dev/github|X"},
	{"dev/github \tX", "dev/github|username|X"},
	{"meta dev/github \tX", "meta|dev/github|username|X"},
	{"meta my\\ bank/main\\ account \tX", "meta|my bank/main account|username|X"},
	{"gener\tX", "generate|X"},
	{"sync --no\tX", "sync|--no-prompt|X"},
	{"device add my\tX", "device|add|my request.json|X"},
}

// In each shell, completion inserts what the user expects, including
// names with spaces.
func TestShellCompletion(t *testing.T) {
	t.Parallel()
	m := newShellMachine(t)
	env := installed(t, m)
	cacheInKernel(t, m)
	for _, shell := range interactiveShells {
		t.Run(shell.name, func(t *testing.T) {
			t.Parallel()
			path, err := exec.LookPath(shell.name)
			if err != nil {
				t.Skipf("%s is not installed", shell.name)
			}
			cmd := exec.Command(path, shell.args...)
			cmd.Env, cmd.Dir = env, m.home
			s := startSession(t, cmd)
			s.send(shell.load)
			s.send("echo LOAD''ED\n")
			s.expect(`LOADED\r?\n`)
			for _, c := range shellCompletions {
				if got := s.complete(c.typed); got != c.want {
					t.Errorf("%q completes to %q, want %q", c.typed, got, c.want)
				}
			}
		})
	}
}

// newShellMachine returns a master without a Secret Service, whose CK is cached
// and whose names need quoting in a shell.
func newShellMachine(t *testing.T) *machine {
	t.Helper()
	remote, m := newRemote(t), newMachine(t)
	m.secrets.unavailable = true
	m.okWith("", []string{masterPass, masterPass, "ck", "ck"}, "init", "--backup", "backup", remote)
	m.passphrase = masterPass
	m.ok("group", "add", "my group")
	for _, path := range []string{"dev/github", "dev/gitlab", "dev/aws/root", "my bank/main account", "odd:name/x", "cash $5"} {
		m.insert(path, "x")
	}
	m.okWith("", []string{"ck"}, "ls") // caches CK
	if err := os.WriteFile(filepath.Join(m.home, "my request.json"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	return m
}

// cacheInKernel moves the cached keys of a machine to the real kernel keyring,
// where the installed program looks for them.
func cacheInKernel(t *testing.T, m *machine) {
	t.Helper()
	var kernel keys.Kernel
	for name, value := range m.kernel.values {
		if err := kernel.Put(name, value, 2*time.Minute); err != nil {
			t.Skipf("no usable kernel keyring: %v", err)
		}
		t.Cleanup(func() { _ = kernel.Delete(name) })
	}
}

// complete types arguments of passmesh, with their tabs, and returns the
// resulting ones, joined with "|".
func (s *session) complete(typed string) string {
	s.t.Helper()
	s.send("passmesh " + typed)
	// Run the completed line as arguments of printf.
	s.send("\x01printf '<%s>' BEGIN \x05 END\n")
	return strings.ReplaceAll(s.expect(`<BEGIN><passmesh>(?:<([^\r\n]*)>)<END>`), "><", "|")
}

// startInstalled runs the installed program on a pseudo-terminal.
func startInstalled(t *testing.T, m *machine, env []string, args ...string) *session {
	t.Helper()
	cmd := exec.Command("passmesh", args...)
	for _, v := range env {
		if path, ok := strings.CutPrefix(v, "PATH="); ok {
			cmd.Path = filepath.Join(strings.Split(path, ":")[0], "passmesh")
		}
	}
	cmd.Err = nil
	cmd.Env, cmd.Dir = env, m.home
	return startSession(t, cmd)
}

// answer waits for each prompt and types its answer, which must not be shown
// if it is a passphrase.
func (s *session) answer(steps [][2]string) {
	s.t.Helper()
	for _, step := range steps {
		s.expect(regexp.QuoteMeta(step[0]))
		s.send(step[1] + "\n")
		if strings.Contains(step[1], "pass") && strings.Contains(string(s.seen), step[1]) {
			s.t.Error("a passphrase was shown")
		}
	}
}

// TestTerminal runs the real program with its real prompts and keyring.
func TestTerminal(t *testing.T) {
	t.Parallel()
	kernel := keys.Kernel{}
	probe := "passmesh:test:" + t.TempDir()
	if err := kernel.Put(probe, []byte("test"), time.Minute); err != nil {
		t.Skipf("no usable kernel keyring: %v", err)
	}
	if err := kernel.Delete(probe); err != nil {
		t.Fatal(err)
	}
	remote, m := newRemote(t), newMachine(t)
	env := installed(t, m)
	s := startInstalled(t, m, env, "init", remote)
	s.answer([][2]string{
		{"New secret key passphrase: ", "one"}, {"Repeat the passphrase: ", "two"},
		{"New secret key passphrase: ", "sk pass"}, {"Repeat the passphrase: ", "sk pass"},
		{"New catalog key passphrase: ", "ck pass"}, {"Repeat the passphrase: ", "ck pass"},
		{"New directory for the backup: ", "~/backup"},
	})
	s.expect(`[0-9a-f]{40}\r\n`)
	if _, err := os.Stat(filepath.Join(m.home, "backup", "master-key.asc")); err != nil {
		t.Error(err)
	}

	s = startInstalled(t, m, env, "insert", "a")
	s.answer([][2]string{{"Secret key passphrase: ", "sk pass"}, {"Password: ", "pw"}, {"Repeat the password: ", "pw"}})
	s.expect("Published generation 2")

	s = startInstalled(t, m, env, "show", "a")
	s.answer([][2]string{{"Catalog key passphrase: ", "ck pass"}})
	if strings.Contains(s.expect(`(?s)(.*)pw\r\n`), "passphrase") {
		t.Error("the cached secret key was not used")
	}
	for prefix, name := range readIdentity(t, m) {
		if err := (keys.Kernel{}).Delete(prefix + name); err != nil {
			t.Error(err)
		}
	}
}

// readIdentity returns the names of the cached keys by their prefix.
func readIdentity(t *testing.T, m *machine) map[string]string {
	t.Helper()
	client, err := vault.Load(m.dirs.vault())
	if err != nil {
		t.Fatal(err)
	}
	return map[string]string{"passmesh:sk:": client.Identity.DeviceID, "passmesh:ck:": client.Identity.CK.Name}
}

// runIn runs a program for a user with the given home directory.
func runIn(home, name string, args ...string) (string, error) {
	cmd := exec.Command(name, args...)
	cmd.Env = []string{"HOME=" + home, "PATH=" + os.Getenv("PATH"), "TERM=xterm"}
	out, err := cmd.CombinedOutput()
	return string(out), err
}

// "make setup-zsh" makes a new zsh load the completion, and keeps .zshrc.
func TestSetupZsh(t *testing.T) {
	t.Parallel()
	zsh, err := exec.LookPath("zsh")
	if err != nil {
		t.Skip("zsh is not installed")
	}
	const old = "autoload -Uz compinit\ncompinit -u\n"
	home := t.TempDir()
	functions := filepath.Join(home, "my files", "site-functions")
	dotfile := filepath.Join(home, "dotfile")
	installZshCompletion(t, functions)
	if err := os.WriteFile(dotfile, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(dotfile, filepath.Join(home, ".zshrc")); err != nil {
		t.Fatal(err)
	}
	for range 2 { // the second run changes nothing
		if out, err := runIn(home, setupZshScript(t), functions); err != nil {
			t.Fatalf("%v\n%s", err, out)
		}
	}
	data, err := os.ReadFile(dotfile) // the link was followed, not replaced
	if err != nil {
		t.Fatal(err)
	}
	equal(t, ".zshrc", string(data), "# Completion for passmesh. Must come before compinit.\n"+
		"fpath=(\"$HOME/my files/site-functions\" $fpath)\n\n"+old)
	out, err := runIn(home, zsh, "-ic", "source \"$HOME/my files/site-functions/_passmesh\"; print -r -- \"<${_comps[passmesh]}>\"; zstyle -L ':completion:*:default' list-colors")
	if err != nil {
		t.Error(err)
	}
	contains(t, "completion in a new shell", out, "<_passmesh>")
	contains(t, "folder completion color", out, "'(passmesh-folders)=*/=34'")
}

func TestSetupZshNeedsInstalledCompletion(t *testing.T) {
	t.Parallel()
	if _, err := exec.LookPath("zsh"); err != nil {
		t.Skip("zsh is not installed")
	}
	home := t.TempDir()
	if out, err := runIn(home, setupZshScript(t), filepath.Join(home, "site-functions")); err == nil {
		t.Errorf("succeeded without an installed completion: %s", out)
	}
}

func setupZshScript(t *testing.T) string {
	t.Helper()
	script, err := filepath.Abs("../../scripts/setup-zsh.sh")
	if err != nil {
		t.Fatal(err)
	}
	return script
}

// installZshCompletion does what "make install" does for zsh.
func installZshCompletion(t *testing.T, functions string) {
	t.Helper()
	completion, err := completionScripts.ReadFile("completions/passmesh.zsh")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(functions, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(functions, "_passmesh"), completion, 0o600); err != nil {
		t.Fatal(err)
	}
}
