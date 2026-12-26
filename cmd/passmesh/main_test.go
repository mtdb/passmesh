package main

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"passmesh/internal/git"
	"passmesh/internal/keys"
)

func TestMain(m *testing.M) {
	git.RunSSH() // the test binary is also the SSH program of git
	if os.Getenv("PASSMESH_TEST_MAIN") != "" {
		main()
	}
	os.Exit(m.Run())
}

// fakeKeyring replaces the kernel keyring and the Secret Service.
type fakeKeyring struct {
	values      map[string][]byte
	locked      bool
	unavailable bool
	prompted    bool
	lastTimeout time.Duration
}

type fakeKernel struct{ *fakeKeyring }
type fakeSecrets struct{ *fakeKeyring }

func newKeyring() *fakeKeyring { return &fakeKeyring{values: map[string][]byte{}} }

func (k fakeKernel) Put(name string, value []byte, timeout time.Duration) error {
	k.values[name], k.lastTimeout = bytes.Clone(value), timeout
	return nil
}

func (k fakeKernel) Get(name string) ([]byte, error) {
	if v, ok := k.values[name]; ok {
		return bytes.Clone(v), nil
	}
	return nil, keys.ErrLocked
}

func (k fakeKernel) Delete(name string) error {
	delete(k.values, name)
	return nil
}

func (s fakeSecrets) Available() bool { return !s.unavailable }

func (s fakeSecrets) Put(name string, value []byte) error {
	s.values[name] = bytes.Clone(value)
	return nil
}

func (s fakeSecrets) Get(name string, prompt bool) ([]byte, error) {
	if s.locked {
		s.prompted = s.prompted || prompt
		return nil, keys.ErrLocked
	}
	if v, ok := s.values[name]; ok {
		return bytes.Clone(v), nil
	}
	return nil, keys.ErrNotStored
}

// script answers prompts in order and fails on an unexpected one.
type script struct {
	answers []string
	asked   int
	// passphrase answers requests to unlock SK when there are no answers left.
	passphrase string
	// typesFirst answers before the finger is read.
	typesFirst bool
}

var errNoAnswer = errors.New("unexpected prompt")

func (s *script) line(string) (string, error) {
	s.asked++
	if len(s.answers) == 0 {
		return "", errNoAnswer
	}
	answer := s.answers[0]
	s.answers = s.answers[1:]
	return answer, nil
}

// secretUntil waits for the finger, unless the test types a passphrase first.
func (s *script) secretUntil(label string, stop <-chan bool) ([]byte, error) {
	if s.typesFirst {
		return s.secret("Secret key passphrase: ")
	}
	<-stop
	return nil, errStopped
}

func (s *script) secret(label string) ([]byte, error) {
	if len(s.answers) == 0 && s.passphrase != "" && label == "Secret key passphrase: " {
		s.asked++
		return []byte(s.passphrase), nil
	}
	answer, err := s.line(label)
	return []byte(answer), err
}

// machine is one simulated device with its own directories and keyrings.
type machine struct {
	t       *testing.T
	home    string
	dirs    dirs
	kernel  *fakeKeyring
	secrets *fakeKeyring
	prompt  *script
	finger  *fakeFinger
	now     func() time.Time
	// passphrase unlocks SK without a scripted answer, if set.
	passphrase string
	// typesFirst types the passphrase instead of using the fingerprint reader.
	typesFirst bool
	// stderr holds the messages of the last command.
	stderr string
}

// testLocks replaces flock in tests that run in parallel: a forked git process
// briefly inherits the open lock file of another test before exec closes it.
var testLocks struct {
	sync.Mutex
	held map[string]bool
}

func lockTestFile(path string) (func(), error) {
	testLocks.Lock()
	defer testLocks.Unlock()
	if testLocks.held == nil {
		testLocks.held = map[string]bool{}
	}
	if testLocks.held[path] {
		return nil, errors.New("another passmesh command is running")
	}
	testLocks.held[path] = true
	return func() {
		testLocks.Lock()
		defer testLocks.Unlock()
		delete(testLocks.held, path)
	}, nil
}

func newMachine(t *testing.T) *machine {
	t.Helper()
	home := t.TempDir()
	return &machine{t: t, home: home, kernel: newKeyring(), secrets: newKeyring(), finger: &fakeFinger{}, now: time.Now, dirs: dirs{
		config: filepath.Join(home, "config"), data: filepath.Join(home, "data"), cache: filepath.Join(home, "cache"),
	}}
}

func (m *machine) runWith(stdin string, answers []string, args ...string) (string, int) {
	m.t.Helper()
	var out, stderr bytes.Buffer
	m.prompt = &script{answers: answers, passphrase: m.passphrase, typesFirst: m.typesFirst}
	a := &app{in: strings.NewReader(stdin), out: &out, err: &stderr, prompt: m.prompt,
		kernel: fakeKernel{m.kernel}, secrets: fakeSecrets{m.secrets}, fingerprint: m.finger, dirs: m.dirs, now: m.now, dir: m.home,
		lockFile: lockTestFile}
	code := a.run(args)
	m.stderr = stderr.String()
	return out.String(), code
}

// ok runs a command that must succeed and returns its output.
func (m *machine) ok(args ...string) string {
	m.t.Helper()
	return m.okWith("", nil, args...)
}

func (m *machine) okWith(stdin string, answers []string, args ...string) string {
	m.t.Helper()
	out, code := m.runWith(stdin, answers, args...)
	if code != exitOK {
		m.t.Fatalf("passmesh %s: exit %d\n%s", strings.Join(args, " "), code, m.stderr)
	}
	return out
}

func (m *machine) fails(want int, args ...string) {
	m.t.Helper()
	out, code := m.runWith("", nil, args...)
	if code != want {
		m.t.Errorf("passmesh %s: exit %d, want %d\n%s", strings.Join(args, " "), code, want, m.stderr)
	}
	if out != "" {
		m.t.Errorf("passmesh %s printed %q although it failed", strings.Join(args, " "), out)
	}
}

func gitRun(t *testing.T, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null",
		"GIT_AUTHOR_NAME=x", "GIT_AUTHOR_EMAIL=x", "GIT_COMMITTER_NAME=x", "GIT_COMMITTER_EMAIL=x")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func newRemote(t *testing.T) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "remote.git")
	gitRun(t, "init", "--quiet", "--bare", "--initial-branch=main", dir)
	gitRun(t, "-C", dir, "config", "uploadpack.allowFilter", "true")
	return dir
}

const masterPass = "master passphrase"

// newVault creates a vault and returns its remote, master and fingerprint.
func newVault(t *testing.T) (remote string, master *machine, fingerprint string) {
	t.Helper()
	remote, master = newRemote(t), newMachine(t)
	out := master.okWith("", []string{masterPass, masterPass}, "init", "--name", "desk", "--backup", "backup", remote)
	master.passphrase = masterPass
	return remote, master, strings.TrimSpace(out)
}

// enroll adds a reader with the given groups.
func enroll(t *testing.T, remote string, master *machine, fingerprint, name string, groups ...string) *machine {
	t.Helper()
	reader := newMachine(t)
	reader.okWith("", []string{"reader passphrase", "reader passphrase"}, "init", "--reader", "--name", name, remote)
	reader.passphrase = "reader passphrase"
	args := []string{"device", "add", filepath.Join(reader.home, "request.json"), "--force"}
	for _, group := range groups {
		args = append(args, "--group", group)
	}
	if got := strings.TrimSpace(master.ok(args...)); got != fingerprint {
		t.Fatalf("device add printed %q, want the fingerprint", got)
	}
	reader.ok("join", fingerprint)
	return reader
}

func (m *machine) insert(path, password string, groups ...string) {
	m.t.Helper()
	args := []string{"insert", path, "--stdin"}
	for _, group := range groups {
		args = append(args, "--group="+group)
	}
	m.okWith(password+"\nusername: someone\n", nil, args...)
}

func equal(t *testing.T, what, got, want string) {
	t.Helper()
	if got != want {
		t.Errorf("%s = %q, want %q", what, got, want)
	}
}

func contains(t *testing.T, what, text, want string) {
	t.Helper()
	if !strings.Contains(text, want) {
		t.Errorf("%s = %q, want it to contain %q", what, text, want)
	}
}
