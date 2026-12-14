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

func startSession(t *testing.T, cmd *exec.Cmd) *session {
	t.Helper()
	master, err := os.OpenFile("/dev/ptmx", os.O_RDWR|unix.O_NOCTTY, 0)
	if err != nil {
		t.Skipf("no pseudo-terminal: %v", err)
	}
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
	slave, err := os.OpenFile(fmt.Sprintf("/dev/pts/%d", number), os.O_RDWR|unix.O_NOCTTY, 0)
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = slave, slave, slave
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	slave.Close()
	s := &session{t: t, tty: master, output: make(chan []byte, 1000)}
	go func() {
		for {
			buffer := make([]byte, 4096)
			n, err := master.Read(buffer)
			if err != nil {
				close(s.output)
				return
			}
			s.output <- buffer[:n]
		}
	}()
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait(); master.Close() })
	return s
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

// Test 14: in each shell, completion inserts what the user expects, including
// names with spaces.
func TestShellCompletion(t *testing.T) {
	remote, m := newRemote(t), newMachine(t)
	m.secrets.unavailable = true
	m.okWith("", []string{masterPass, masterPass, "ck", "ck"}, "init", "--backup", "backup", remote)
	m.passphrase = masterPass
	m.ok("group", "add", "my group")
	for _, path := range []string{"dev/github", "dev/gitlab", "dev/aws/root", "my bank/main account", "odd:name/x", "cash $5"} {
		m.insert(path, "x")
	}
	m.okWith("", []string{"ck"}, "ls") // caches CK
	env := installed(t, m)
	var kernel keys.Kernel
	for name, value := range m.kernel.values {
		if err := kernel.Put(name, value, 2*time.Minute); err != nil {
			t.Skipf("no usable kernel keyring: %v", err)
		}
		t.Cleanup(func() { _ = kernel.Delete(name) })
	}
	if err := os.WriteFile(filepath.Join(m.home, "my request.json"), nil, 0o600); err != nil {
		t.Fatal(err)
	}

	setup := map[string][]string{
		"bash": {"--norc", "--noprofile", "-i"},
		"zsh":  {"-f", "-i"},
		"fish": {"--no-config", "-i"},
	}
	load := map[string]string{
		"bash": "PS1='READY> '; source <(passmesh completion bash)\n",
		"zsh":  "PS1='READY> '; bindkey -e; autoload -U compinit; compinit -u -D; source <(passmesh completion zsh)\n",
		"fish": "function fish_prompt; echo -n 'READY> '; end; passmesh completion fish | source\n",
	}
	for shell, args := range setup {
		path, err := exec.LookPath(shell)
		if err != nil {
			t.Logf("%s is not installed", shell)
			continue
		}
		t.Run(shell, func(t *testing.T) {
			cmd := exec.Command(path, args...)
			cmd.Env, cmd.Dir = env, m.home
			s := startSession(t, cmd)
			s.send(load[shell])
			s.send("echo LOAD''ED\n")
			s.expect(`LOADED\r?\n`)
			for _, c := range []struct{ typed, want string }{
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
			} {
				// Run the completed line as arguments of printf.
				s.send("passmesh " + c.typed)
				time.Sleep(300 * time.Millisecond)
				s.send("\x01printf '<%s>' BEGIN \x05 END\n")
				got := s.expect(`<BEGIN><passmesh>(?:<([^\r\n]*)>)<END>`)
				if got = strings.ReplaceAll(got, "><", "|"); got != c.want {
					t.Errorf("%q completes to %q, want %q", c.typed, got, c.want)
				}
			}
		})
	}
}

// TestTerminal runs the real program with its real prompts and keyring.
func TestTerminal(t *testing.T) {
	remote, m := newRemote(t), newMachine(t)
	env := installed(t, m)
	start := func(args ...string) *session {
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
	s := start("init", remote)
	for _, step := range [][2]string{
		{"New secret key passphrase: ", "one"}, {"Repeat the passphrase: ", "two"},
		{"New secret key passphrase: ", "sk pass"}, {"Repeat the passphrase: ", "sk pass"},
		{"New catalog key passphrase: ", "ck pass"}, {"Repeat the passphrase: ", "ck pass"},
		{"New directory for the backup: ", "~/backup"},
	} {
		s.expect(regexp.QuoteMeta(step[0]))
		s.send(step[1] + "\n")
		if strings.Contains(step[1], "pass") && strings.Contains(string(s.seen), step[1]) {
			t.Error("a passphrase was shown")
		}
	}
	s.expect(`[0-9a-f]{40}\r\n`)
	s = start("insert", "a")
	s.expect("Secret key passphrase: ")
	s.send("sk pass\n")
	s.expect("Password: ")
	s.send("pw\n")
	s.expect("Repeat the password: ")
	s.send("pw\n")
	s.expect("Published generation 2")
	s = start("show", "a")
	s.expect("Catalog key passphrase: ")
	s.send("ck pass\n")
	if strings.Contains(s.expect(`(?s)(.*)pw\r\n`), "passphrase") {
		t.Error("the cached secret key was not used")
	}
	for _, prefix := range []string{"passmesh:sk:", "passmesh:ck:"} {
		client := readIdentity(t, m)
		name := prefix + client[prefix]
		if err := (keys.Kernel{}).Delete(name); err != nil {
			t.Error(err)
		}
	}
	if _, err := os.Stat(filepath.Join(m.home, "backup", "master-key.asc")); err != nil {
		t.Error(err)
	}
}

func readIdentity(t *testing.T, m *machine) map[string]string {
	t.Helper()
	client, err := vault.Load(m.dirs.vault())
	if err != nil {
		t.Fatal(err)
	}
	return map[string]string{"passmesh:sk:": client.Identity.DeviceID, "passmesh:ck:": client.Identity.CK.Name}
}

// "make setup-zsh" makes a new zsh load the completion, and keeps .zshrc.
func TestSetupZsh(t *testing.T) {
	zsh, err := exec.LookPath("zsh")
	if err != nil {
		t.Skip("zsh is not installed")
	}
	script, err := filepath.Abs("../../scripts/setup-zsh.sh")
	if err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	functions := filepath.Join(home, "my files", "site-functions")
	run := func(name string, args ...string) (string, error) {
		cmd := exec.Command(name, args...)
		cmd.Env = []string{"HOME=" + home, "PATH=" + os.Getenv("PATH"), "TERM=xterm"}
		out, err := cmd.CombinedOutput()
		return string(out), err
	}
	if out, err := run(script, functions); err == nil {
		t.Errorf("succeeded without an installed completion: %s", out)
	}
	if err := os.MkdirAll(functions, 0o700); err != nil {
		t.Fatal(err)
	}
	completion, err := completionScripts.ReadFile("completions/passmesh.zsh")
	if err != nil {
		t.Fatal(err)
	}
	const old = "autoload -Uz compinit\ncompinit -u\n"
	dotfile, zshrc := filepath.Join(home, "dotfile"), filepath.Join(home, ".zshrc")
	for path, data := range map[string][]byte{filepath.Join(functions, "_passmesh"): completion, dotfile: []byte(old)} {
		if err := os.WriteFile(path, data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(dotfile, zshrc); err != nil {
		t.Fatal(err)
	}
	for range 2 { // the second run changes nothing
		if out, err := run(script, functions); err != nil {
			t.Fatalf("%v\n%s", err, out)
		}
	}
	data, err := os.ReadFile(dotfile) // the link was followed, not replaced
	if err != nil {
		t.Fatal(err)
	}
	equal(t, ".zshrc", string(data), "# Completion for passmesh. Must come before compinit.\n"+
		"fpath=(\"$HOME/my files/site-functions\" $fpath)\n\n"+old)
	out, err := run(zsh, "-ic", "print -r -- \"<${_comps[passmesh]}>\"")
	if err != nil {
		t.Error(err)
	}
	contains(t, "completion in a new shell", out, "<_passmesh>")
}
