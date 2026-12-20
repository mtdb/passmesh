// Package git stores vault files in a Git repository. It is the only package
// that runs git and ssh.
package git

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"

	"passmesh/internal/format"
)

const (
	branch = "refs/heads/main"
	// next holds a commit while it is built, before the vault accepts it.
	next   = "refs/passmesh/next"
	remote = "origin"
)

var (
	// ErrRemote reports a problem reaching or using the remote repository.
	ErrRemote = errors.New("git remote error")
	// ErrNoBranch reports a remote repository without a main branch.
	ErrNoBranch = fmt.Errorf("%w: the repository has no main branch", ErrRemote)
	// ErrMissing reports a file that a commit does not contain, or that is
	// not available locally when the network is not allowed.
	ErrMissing = errors.New("file not found in the repository")
	// ErrTooLarge reports a file above the caller's limit.
	ErrTooLarge = errors.New("the repository file is too large")
	// errNotRegular reports content that is not a regular file.
	errNotRegular = errors.New("the repository contains something other than regular files")
)

// Repo is a bare local repository with at most one remote.
type Repo struct {
	Dir string
	// SSH is used to reach SSH remotes.
	SSH SSH
	// Offline forbids every network access, including lazy fetches.
	Offline bool
}

// File is one regular file in a commit.
type File struct {
	Path string
	// OID is the Git object ID of the content.
	OID string
}

// CheckURL accepts SSH URLs, scp-style addresses and absolute local paths.
func CheckURL(url string) error {
	if IsLocal(url) && !strings.ContainsFunc(url, unicode.IsControl) {
		return nil
	}
	return format.CheckSSHURL(url)
}

// IsLocal reports whether url is an absolute path, which needs no SSH key.
func IsLocal(url string) bool { return filepath.IsAbs(url) }

// Init creates the local repository. A partial repository downloads file
// content only when it is read. Without a url it has no remote yet.
func (r *Repo) Init(url string, partial bool) error {
	if url != "" {
		if err := CheckURL(url); err != nil {
			return err
		}
	}
	if err := r.create(); err != nil {
		return err
	}
	return r.configure(url, partial)
}

// create makes an empty bare repository at r.Dir.
func (r *Repo) create() error {
	if err := os.MkdirAll(r.Dir, 0o700); err != nil {
		return err
	}
	_, err := r.run(nil, "init", "--quiet", "--bare", "--template=", "--initial-branch=main")
	return err
}

// configure writes the local settings of a new repository.
func (r *Repo) configure(url string, partial bool) error {
	for _, s := range newRepoSettings(url, partial) {
		if _, err := r.run(nil, "config", "--local", s[0], s[1]); err != nil {
			return err
		}
	}
	return nil
}

// newRepoSettings returns the local settings of a new repository.
func newRepoSettings(url string, partial bool) [][2]string {
	settings := [][2]string{{"gc.auto", "0"}, {"maintenance.auto", "false"}}
	if url != "" {
		settings = append(settings, [2]string{"remote.origin.url", url})
	}
	if !partial {
		return settings
	}
	return append(settings, [][2]string{
		{"core.repositoryformatversion", "1"},
		{"extensions.partialClone", remote},
		{"remote.origin.promisor", "true"},
		{"remote.origin.partialclonefilter", "blob:none"},
	}...)
}

// SetURL changes the address of the remote.
func (r *Repo) SetURL(url string) error {
	if err := CheckURL(url); err != nil {
		return err
	}
	_, err := r.run(nil, "config", "--local", "remote.origin.url", url)
	return err
}

// Fetch gets the remote branch and returns its commit.
func (r *Repo) Fetch(partial bool) (string, error) {
	args := []string{"fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance"}
	if partial {
		args = append(args, "--depth=1", "--filter=blob:none")
	}
	const tracking = "refs/remotes/origin/main"
	_, stderr, err := r.runRemote(append(args, remote, "+"+branch+":"+tracking)...)
	if err != nil {
		if strings.Contains(stderr, "couldn't find remote ref") {
			return "", ErrNoBranch
		}
		return "", err
	}
	if partial && strings.Contains(stderr, "filtering not recognized") {
		return "", fmt.Errorf("%w: the server does not support partial clones and sent every file", ErrRemote)
	}
	return r.resolve(tracking)
}

// FetchFrom gets the main branch of another local repository.
func (r *Repo) FetchFrom(path string) (string, error) {
	_, _, err := r.runRemote("fetch", "--quiet", "--no-tags", "--no-write-fetch-head",
		"--no-auto-maintenance", "--", path, "+"+branch+":"+next)
	if err != nil {
		return "", err
	}
	return r.resolve(next)
}

// RemoteIsEmpty reports whether the remote has no branches or tags at all.
func (r *Repo) RemoteIsEmpty() (bool, error) {
	out, _, err := r.runRemote("ls-remote", "--quiet", remote)
	return len(bytes.TrimSpace(out)) == 0, err
}

// Push publishes commit without force. A rejected push returns ErrRemote; the
// caller must fetch to learn whether the commit arrived.
func (r *Repo) Push(commit string) error {
	_, _, err := r.runRemote("push", "--quiet", "--no-follow-tags", remote, commit+":"+branch)
	return err
}

// FetchInboxes fetches inbox branches into a separate private ref namespace.
func (r *Repo) FetchInboxes() error {
	_, _, err := r.runRemote("fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance", remote,
		"+refs/heads/inbox/*:refs/passmesh/inbox/*")
	return err
}

// InboxTips lists fetched inbox tips as device ID to commit hash.
func (r *Repo) InboxTips() (map[string]string, error) {
	out, err := r.run(nil, "for-each-ref", "--format=%(refname) %(objectname)", "refs/passmesh/inbox")
	if err != nil {
		return nil, err
	}
	tips := make(map[string]string)
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 {
			continue
		}
		id := strings.TrimPrefix(fields[0], "refs/passmesh/inbox/")
		if id != fields[0] {
			tips[id] = fields[1]
		}
	}
	return tips, nil
}

// DeleteInbox deletes a processed branch only if it still has the processed tip.
func (r *Repo) DeleteInbox(deviceID, tip string) error {
	if !validInboxID(deviceID) || len(tip) != 40 || strings.Trim(tip, "0123456789abcdef") != "" {
		return errors.New("invalid inbox reference")
	}
	_, _, err := r.runRemote("push", "--quiet", "--no-follow-tags", "--force-with-lease=refs/heads/inbox/"+deviceID+":"+tip,
		remote, ":refs/heads/inbox/"+deviceID)
	return err
}

func validInboxID(id string) bool {
	if len(id) != 36 {
		return false
	}
	for i, c := range id {
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if c != '-' {
				return false
			}
			continue
		}
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

// SetBranch makes commit the tip of the local main branch.
func (r *Repo) SetBranch(commit string) error {
	_, err := r.run(nil, "update-ref", branch, commit)
	return err
}

// IsAncestor reports whether old is an ancestor of commit, or the same.
func (r *Repo) IsAncestor(old, commit string) (bool, error) {
	_, err := r.run(nil, "merge-base", "--is-ancestor", old, commit)
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 1 {
		return false, nil
	}
	return err == nil, err
}

// History lists the commits reachable from commit, newest first.
func (r *Repo) History(commit string) ([]string, error) {
	out, err := r.run(nil, "rev-list", commit)
	return strings.Fields(string(out)), err
}

// PathEverExisted reports whether path appears in any commit reachable from commit.
func (r *Repo) PathEverExisted(commit, path string) (bool, error) {
	if strings.ContainsAny(path, "\x00\n") {
		return false, errors.New("invalid repository path")
	}
	out, err := r.run(nil, "log", "--format=%H", commit, "--", path)
	return len(bytes.TrimSpace(out)) > 0, err
}

// List returns every file in commit. Anything but a regular file is an error.
func (r *Repo) List(commit string) ([]File, error) {
	out, err := r.run(nil, "ls-tree", "-r", "-z", "--full-tree", commit)
	if err != nil {
		return nil, err
	}
	var files []File
	for line := range strings.SplitSeq(strings.TrimSuffix(string(out), "\x00"), "\x00") {
		if line == "" {
			continue
		}
		file, err := parseFile(line)
		if err != nil {
			return nil, err
		}
		files = append(files, file)
	}
	return files, nil
}

// parseFile reads one line of "ls-tree -r -z". A path never holds a tab.
func parseFile(line string) (File, error) {
	meta, path, ok := strings.Cut(line, "\t")
	fields := strings.Fields(meta)
	if !ok || len(fields) != 3 {
		return File{}, errNotRegular
	}
	if fields[0] != "100644" || fields[1] != "blob" {
		return File{}, errNotRegular
	}
	return File{Path: path, OID: fields[2]}, nil
}

// Read returns one file of commit. In a partial repository it downloads the
// file if needed.
func (r *Repo) Read(commit, path string, limit int) ([]byte, error) {
	if _, err := r.run(nil, "rev-parse", "--quiet", "--verify", "--end-of-options", commit+":"+path); err != nil {
		return nil, ErrMissing
	}
	cmd := r.command("cat-file", "blob", commit+":"+path)
	var stderr strings.Builder
	cmd.Stderr = &stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("run git: %w", err)
	}
	data, readErr := io.ReadAll(io.LimitReader(stdout, int64(limit)+1))
	if len(data) > limit {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return nil, ErrTooLarge
	}
	if err := cmd.Wait(); err != nil {
		if r.Offline {
			return nil, ErrMissing
		}
		return nil, remoteError(stderr.String())
	}
	return data, readErr
}

// ReadAll calls use for each path of commit, in order, with its content.
func (r *Repo) ReadAll(commit string, paths []string, limit int, use func(path string, data []byte) error) error {
	names := make([]string, len(paths))
	for i, path := range paths {
		names[i] = commit + ":" + path
	}
	return r.readObjects(names, limit, func(i int, data []byte) error { return use(paths[i], data) })
}

// ReadFromCommits calls use with the content of path in each commit, in order.
func (r *Repo) ReadFromCommits(commits []string, path string, limit int, use func(data []byte) error) error {
	names := make([]string, len(commits))
	for i, commit := range commits {
		names[i] = commit + ":" + path
	}
	return r.readObjects(names, limit, func(_ int, data []byte) error { return use(data) })
}

func (r *Repo) readObjects(names []string, limit int, use func(i int, data []byte) error) (err error) {
	if len(names) == 0 {
		return nil
	}
	cmd := r.command("cat-file", "--batch")
	cmd.Stdin = strings.NewReader(strings.Join(names, "\n") + "\n")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("run git: %w", err)
	}
	defer func() {
		if err != nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			return
		}
		err = cmd.Wait()
	}()
	in := bufio.NewReader(stdout)
	for i := range names {
		data, err := readObject(in, limit)
		if err != nil {
			return err
		}
		if err := use(i, data); err != nil {
			return err
		}
	}
	return nil
}

// readObject reads one blob from the output of "cat-file --batch".
func readObject(in *bufio.Reader, limit int) ([]byte, error) {
	header, err := in.ReadString('\n')
	if err != nil {
		return nil, fmt.Errorf("read git objects: %w", err)
	}
	fields := strings.Fields(header)
	if len(fields) != 3 || fields[1] != "blob" {
		return nil, ErrMissing
	}
	size, err := strconv.Atoi(fields[2])
	if err != nil {
		return nil, err
	}
	if size > limit {
		return nil, ErrTooLarge
	}
	data := make([]byte, size+1)
	if _, err := io.ReadFull(in, data); err != nil {
		return nil, err
	}
	return data[:size], nil
}

// Commit creates a commit on top of parent, which is empty for the first one.
// It writes and deletes the given files and leaves the branch untouched. The
// message and identity are the same for every commit.
func (r *Repo) Commit(parent string, write map[string][]byte, remove []string) (string, error) {
	if _, err := r.run(nil, "update-ref", "-d", next); err != nil {
		return "", err
	}
	const message = "Update vault"
	var in bytes.Buffer
	fmt.Fprintf(&in, "commit %s\nmark :1\ncommitter passmesh <passmesh@localhost> %d +0000\ndata %d\n%s\n",
		next, time.Now().Unix(), len(message), message)
	if parent != "" {
		fmt.Fprintf(&in, "from %s\n", parent)
	}
	for _, path := range remove {
		fmt.Fprintf(&in, "D %s\n", path)
	}
	for path, data := range write {
		fmt.Fprintf(&in, "M 100644 inline %s\ndata %d\n", path, len(data))
		in.Write(data)
		in.WriteByte('\n')
	}
	in.WriteString("\nget-mark :1\ndone\n")
	out, err := r.run(&in, "fast-import", "--quiet", "--done", "--date-format=raw")
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

func (r *Repo) resolve(ref string) (string, error) {
	out, err := r.run(nil, "rev-parse", "--verify", ref+"^{commit}")
	return strings.TrimSpace(string(out)), err
}

// command prepares git with explicit arguments, ignoring the user's and the
// system's configuration, hooks and credential helpers.
func (r *Repo) command(args ...string) *exec.Cmd {
	cmd := exec.Command("git", append([]string{
		"--git-dir=" + r.Dir,
		"-c", "core.hooksPath=/dev/null",
		"-c", "core.fsmonitor=false",
		"-c", "credential.helper=",
	}, args...)...)
	cmd.Env = []string{
		"PATH=" + os.Getenv("PATH"),
		"HOME=/nonexistent",
		"LC_ALL=C",
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_CONFIG_SYSTEM=/dev/null",
		"GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_ATTR_NOSYSTEM=1",
		"GIT_TERMINAL_PROMPT=0",
		"GIT_NO_REPLACE_OBJECTS=1",
		"GIT_ALLOW_PROTOCOL=ssh:file",
	}
	if r.Offline {
		cmd.Env = append(cmd.Env, "GIT_NO_LAZY_FETCH=1", "GIT_ALLOW_PROTOCOL=")
	} else {
		cmd.Env = append(cmd.Env, r.SSH.env()...)
	}
	return cmd
}

// run runs a local git operation.
func (r *Repo) run(stdin io.Reader, args ...string) ([]byte, error) {
	out, stderr, err := r.output(stdin, args)
	if err != nil {
		return nil, fmt.Errorf("git %s: %w: %s", args[0], err, strings.TrimSpace(stderr))
	}
	return out, nil
}

// runRemote runs a git operation that contacts the remote.
func (r *Repo) runRemote(args ...string) (stdout []byte, stderr string, err error) {
	if r.Offline {
		return nil, "", errors.New("the network is not allowed here")
	}
	stdout, stderr, err = r.output(nil, args)
	if err != nil {
		err = remoteError(stderr)
	}
	return stdout, stderr, err
}

func (r *Repo) output(stdin io.Reader, args []string) ([]byte, string, error) {
	cmd := r.command(args...)
	cmd.Stdin = stdin
	var stdout bytes.Buffer
	var stderr strings.Builder
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	return stdout.Bytes(), stderr.String(), err
}

func remoteError(stderr string) error {
	// Part of this text comes from the server, which must not control the
	// terminal.
	stderr = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' {
			return -1
		}
		return r
	}, stderr)
	return fmt.Errorf("%w: %s", ErrRemote, strings.TrimSpace(stderr))
}
