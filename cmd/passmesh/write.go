package main

import (
	"bytes"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"slices"
	"strconv"
	"strings"

	"passmesh/internal/format"
	"passmesh/internal/git"
	"passmesh/internal/vault"
)

const (
	defaultLength = 25
	maxLength     = 4096
	letters       = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
	symbols       = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"
)

// master runs use with the unlocked master while holding the lock.
func (a *app) master(use func(*vault.Master) error) error {
	release, err := a.lock()
	if err != nil {
		return err
	}
	defer release()
	client, err := vault.Load(a.dirs.vault())
	if err != nil {
		return err
	}
	if err := client.Ready(); err != nil {
		return err
	}
	cfg, _, err := a.readConfig()
	if err != nil {
		return err
	}
	sk, err := a.sk(client)
	if err != nil {
		return err
	}
	defer sk.Wipe()
	m, err := client.AsMaster(cfg.URL, sk)
	if err != nil {
		return err
	}
	client.SetNetwork(true, a.noPrompt)
	return use(m)
}

// approval says when a change to who can read what must be confirmed.
type approval int

const (
	// showAccess only prints the change.
	showAccess approval = iota
	// askAccess asks before publishing it.
	askAccess
	// askAlways asks even if no device is affected.
	askAlways
)

// change prepares one change, shows which devices gain or lose which entries,
// and publishes it as one commit.
func (a *app) change(when approval, prepare func(*vault.Edit) error) error {
	return a.master(func(m *vault.Master) error {
		edit, err := m.Begin()
		if err != nil {
			return err
		}
		if err := prepare(edit); err != nil {
			return err
		}
		return a.publish(edit, when)
	})
}

func (a *app) publish(edit *vault.Edit, when approval) error {
	if !edit.Changed() {
		a.note("Nothing to change.")
		return nil
	}
	changes := edit.AccessChanges()
	a.showAccessChanges(changes)
	if when == askAlways || len(changes) > 0 && when == askAccess {
		if err := a.require("Publish this change?", false); err != nil {
			return err
		}
	}
	if err := edit.Publish(); err != nil {
		return a.reportPublishFailure(err, changes)
	}
	if edit.Local() {
		a.note("Saved generation %d on this device only.", edit.Policy().Generation)
		return nil
	}
	a.note("Published generation %d.", edit.Policy().Generation)
	return nil
}

func (a *app) reportPublishFailure(err error, changes []format.AccessChange) error {
	if losesAccess(changes) {
		a.note("A local revocation is not effective until its change is published; change the affected passwords.")
	}
	if errors.Is(err, vault.ErrPending) {
		a.note("Saved locally; the remote is unavailable. Run \"passmesh sync\" to retry.")
		return nil
	}
	if errors.Is(err, vault.ErrConflict) {
		a.note("The local change is saved and preserved. Resolve the remote conflict before retrying with \"passmesh sync\".")
	} else if errors.Is(err, vault.ErrUnconfirmed) {
		a.note("The local change is saved; its publication is unconfirmed. Run \"passmesh sync\" to check.")
	} else if errors.Is(err, git.ErrRemote) {
		a.note("The local change is saved. Resolve the remote error, then run \"passmesh sync\" to retry.")
	}
	return err
}

func losesAccess(changes []format.AccessChange) bool {
	for _, change := range changes {
		if len(change.Loses) > 0 {
			return true
		}
	}
	return false
}

func (a *app) showAccessChanges(changes []format.AccessChange) {
	for _, change := range changes {
		for _, path := range change.Gains {
			a.note("%s gains %s", change.Device, path)
		}
		for _, path := range change.Loses {
			a.note("%s loses %s", change.Device, path)
		}
	}
}

func unless(force bool, ask approval) approval {
	if force {
		return showAccess
	}
	return ask
}

// Read one extra byte so oversized input is rejected, never silently truncated.
func readLimited(r io.Reader, limit int) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(r, int64(limit)+1))
	if err != nil {
		return nil, err
	}
	if len(data) > limit {
		return nil, errInputTooLarge
	}
	return data, nil
}

var errInputTooLarge = errors.New("the input is too large")

func readLimitedFile(path string, limit int) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return readLimited(f, limit)
}

func (a *app) readStdin() (string, error) {
	data, err := readLimited(a.in, format.MaxEntrySize)
	return string(data), err
}

func (a *app) readInput() ([]format.Field, error) {
	text, err := a.readStdin()
	if err != nil {
		return nil, err
	}
	return format.ParseStoredText(text)
}

// askPassword asks for a new password, twice unless echo is set.
func (a *app) askPassword(echo bool) ([]format.Field, error) {
	var password string
	if echo {
		text, err := a.prompt.line("Password: ")
		if err != nil {
			return nil, err
		}
		password = text
	} else {
		first, err := a.prompt.secret("Password: ")
		if err != nil {
			return nil, err
		}
		defer clear(first)
		second, err := a.prompt.secret("Repeat the password: ")
		if err != nil {
			return nil, err
		}
		defer clear(second)
		if !bytes.Equal(first, second) {
			return nil, errors.New("the passwords do not match")
		}
		password = string(first)
	}
	if password == "" {
		return nil, errors.New("the password must not be empty")
	}
	return []format.Field{{Name: format.PasswordField, Value: password}}, nil
}

// newPath normalizes and checks a path given for a new entry.
func newPath(path string) (string, error) {
	path = format.NormalizePath(path)
	if err := format.CheckPath(path); err != nil {
		return "", fmt.Errorf("%w: %v", errUsage, err)
	}
	return path, nil
}

func (a *app) insert(c *call) error {
	path, err := newPath(c.args[0])
	if err != nil {
		return err
	}
	return a.change(showAccess, func(edit *vault.Edit) error {
		if edit.Policy().FindEntry(path) != nil {
			if err := a.require("The entry already exists. Replace all its fields?", c.has("force")); err != nil {
				return err
			}
		}
		read := func() ([]format.Field, error) { return a.askPassword(c.has("echo")) }
		if c.has("stdin") {
			read = a.readInput
		}
		fields, err := read()
		if err != nil {
			return err
		}
		if err := edit.SetFields(path, fields); err != nil {
			return err
		}
		return edit.Share(path, normalized(c.flags["group"]))
	})
}

func normalized(names []string) []string {
	out := make([]string, len(names))
	for i, name := range names {
		out[i] = format.NormalizePath(name)
	}
	return out
}

func randomPassword(length int, alphabet string) (string, error) {
	password := make([]byte, length)
	for i := range password {
		n, err := rand.Int(rand.Reader, big.NewInt(int64(len(alphabet))))
		if err != nil {
			return "", err
		}
		password[i] = alphabet[n.Int64()]
	}
	return string(password), nil
}

// passwordLength returns the length given to "generate", or the default.
func passwordLength(c *call) (int, error) {
	if len(c.args) < 2 {
		return defaultLength, nil
	}
	length, err := strconv.Atoi(c.args[1])
	if err != nil || length < 1 || length > maxLength {
		return 0, fmt.Errorf("%w: the length must be a number from 1 to %d", errUsage, maxLength)
	}
	return length, nil
}

// withPassword sets the password in fields. A new one goes first.
func withPassword(fields []format.Field, password string) []format.Field {
	field := format.Field{Name: format.PasswordField, Value: password}
	if i := slices.Index(format.FieldNames(fields), format.PasswordField); i >= 0 {
		fields[i] = field
		return fields
	}
	return append([]format.Field{field}, fields...)
}

// setPassword creates an entry, or asks before it replaces the password of an
// existing one and keeps its other fields.
func (a *app) setPassword(edit *vault.Edit, path, password string, force bool) error {
	var fields []format.Field
	if edit.Policy().FindEntry(path) != nil {
		if err := a.require("The entry already exists. Replace its password?", force); err != nil {
			return err
		}
		var err error
		if fields, err = edit.Fields(path); err != nil {
			return err
		}
	}
	return edit.SetFields(path, withPassword(fields, password))
}

func (a *app) generate(c *call) error {
	path, err := newPath(c.args[0])
	if err != nil {
		return err
	}
	length, err := passwordLength(c)
	if err != nil {
		return err
	}
	alphabet := letters + symbols
	if c.has("no-symbols") {
		alphabet = letters
	}
	password, err := randomPassword(length, alphabet)
	if err != nil {
		return err
	}
	err = a.change(showAccess, func(edit *vault.Edit) error {
		return a.setPassword(edit, path, password, c.has("force"))
	})
	if err != nil {
		return err
	}
	if c.has("clip") {
		return a.copyToClipboard(password)
	}
	_, err = fmt.Fprintln(a.out, password)
	return err
}

func (a *app) edit(c *call) error {
	path := format.NormalizePath(c.args[0])
	var original, edited []format.Field
	publish := func() error {
		return a.change(showAccess, func(edit *vault.Edit) error {
			current, err := edit.Fields(path)
			if err != nil {
				return err
			}
			if edited == nil {
				original = current
				if edited, err = a.editedFields(current, c.has("stdin")); err != nil {
					return err
				}
			}
			return replaceFields(edit, path, original, current, edited)
		})
	}
	err := publish()
	// The typed text exists only here, so it is kept until it is published or
	// given up.
	for err != nil && edited != nil && !c.has("stdin") {
		if !a.tryAgain(fmt.Sprintf("%v\nTry again to publish your changes?", err)) {
			return err
		}
		err = publish()
	}
	return err
}

// tryAgain asks whether to repeat a failed step. Without an answer it is no, so
// that the caller reports the failure itself.
func (a *app) tryAgain(question string) bool {
	yes, err := a.confirm(question)
	return err == nil && yes
}

// replaceFields stores edited, unless the entry is no longer the original one.
func replaceFields(edit *vault.Edit, path string, original, current, edited []format.Field) error {
	switch {
	case format.SameFields(current, edited):
		return nil
	case !format.SameFields(current, original):
		return errors.New("the entry has changed since it was opened; nothing was replaced")
	}
	return edit.SetFields(path, edited)
}

// editedFields reads the new fields from stdin or from the user's editor.
func (a *app) editedFields(old []format.Field, stdin bool) ([]format.Field, error) {
	if stdin {
		return a.readInput()
	}
	text, err := format.StoredText(old)
	if err != nil {
		return nil, fmt.Errorf("%w; replace it with \"insert --stdin --force\"", err)
	}
	for {
		if text, err = a.editText(text); err != nil {
			return nil, err
		}
		fields, err := format.ParseStoredText(text)
		if err == nil {
			return fields, nil
		}
		if !a.tryAgain(fmt.Sprintf("%v. Edit the text again?", err)) {
			return nil, err
		}
	}
}

// metadataField returns the name of a field that "append" may write. It must
// also fit the format of "edit".
func metadataField(name string) (string, error) {
	name = format.NormalizePath(strings.TrimSpace(name))
	switch {
	case format.CheckName(name) != nil || strings.Contains(name, ": "):
		return "", fmt.Errorf("%w: the field name is not valid", errUsage)
	case name == format.PasswordField:
		return "", fmt.Errorf("%w: change the password with \"edit\" or \"generate\"", errUsage)
	}
	return name, nil
}

// readValue reads the value of a field, which is never an argument. Only the
// note may have several lines, and only from standard input.
func (a *app) readValue(name string, stdin bool) (string, error) {
	var value string
	if stdin {
		text, err := a.readStdin()
		if err != nil {
			return "", err
		}
		if name == format.NoteField {
			if value = format.NoteValue(text); value == "" {
				return "", errors.New("the note must not be empty")
			}
			return value, nil
		}
		value = strings.TrimSuffix(strings.TrimSuffix(text, "\n"), "\r")
	} else {
		var err error
		if value, err = a.prompt.line("Value: "); err != nil {
			return "", err
		}
	}
	if value == "" || strings.ContainsAny(value, "\r\n") {
		return "", errors.New("the value must be one line and must not be empty")
	}
	return value, nil
}

func (a *app) appendField(c *call) error {
	path := format.NormalizePath(c.args[0])
	name, err := metadataField(c.args[1])
	if err != nil {
		return err
	}
	return a.change(showAccess, func(edit *vault.Edit) error {
		fields, err := edit.Fields(path)
		if err != nil {
			return err
		}
		position := slices.Index(format.FieldNames(fields), name)
		if position >= 0 {
			if err := a.require("The field already exists. Replace its value?", c.has("force")); err != nil {
				return err
			}
		}
		value, err := a.readValue(name, c.has("stdin"))
		if err != nil {
			return err
		}
		field := format.Field{Name: name, Value: value}
		switch {
		case position < 0:
			fields = append(fields, field)
		case fields[position] == field:
			return nil
		default:
			fields[position] = field
		}
		return edit.SetFields(path, fields)
	})
}

func (a *app) move(c *call) error {
	from, to := format.NormalizePath(c.args[0]), c.args[1]
	if strings.HasSuffix(to, "/") {
		// A folder: keep the entry's own name.
		to += from[strings.LastIndex(from, "/")+1:]
	}
	to, err := newPath(to)
	if err != nil {
		return err
	}
	return a.change(showAccess, func(edit *vault.Edit) error { return edit.Rename(from, to) })
}

func (a *app) remove(c *call) error {
	path := format.NormalizePath(c.args[0])
	return a.change(unless(c.has("force"), askAlways), func(edit *vault.Edit) error {
		if err := edit.Remove(path); err != nil {
			return err
		}
		a.note("The entry will be deleted. Old versions stay in the Git history.")
		return nil
	})
}

func needGroup(c *call) error {
	if !c.has("group") {
		return fmt.Errorf("%w: --group is missing", errUsage)
	}
	return nil
}

func (a *app) share(c *call) error {
	if err := needGroup(c); err != nil {
		return err
	}
	return a.change(unless(c.has("force"), askAccess), func(edit *vault.Edit) error {
		path := format.NormalizePath(c.args[0])
		groups := normalized(c.flags["group"])
		if !strings.HasSuffix(path, "/") {
			return edit.Share(path, groups)
		}
		prefix := path
		matched := false
		for _, entry := range edit.Policy().Entries {
			if strings.HasPrefix(entry.Path, prefix) {
				if err := edit.Share(entry.Path, groups); err != nil {
					return err
				}
				matched = true
			}
		}
		if !matched {
			return fmt.Errorf("directory %w", vault.ErrNotFound)
		}
		return nil
	})
}

// reduceAccess is change for commands that can take access away. It reminds
// the user of what a device that lost access can still open.
func (a *app) reduceAccess(c *call, prepare func(*vault.Edit) error) error {
	lost := false
	err := a.change(unless(c.has("force"), askAccess), func(edit *vault.Edit) error {
		if err := prepare(edit); err != nil {
			return err
		}
		lost = slices.ContainsFunc(edit.AccessChanges(), func(change format.AccessChange) bool { return len(change.Loses) > 0 })
		return nil
	})
	if err != nil {
		return err
	}
	if lost {
		a.note("A device that lost access can still open the old versions. Change those passwords at each service.")
	}
	return nil
}

func (a *app) unshare(c *call) error {
	if err := needGroup(c); err != nil {
		return err
	}
	return a.reduceAccess(c, func(edit *vault.Edit) error {
		return edit.Unshare(format.NormalizePath(c.args[0]), normalized(c.flags["group"]))
	})
}

func (a *app) groupAdd(c *call) error {
	return a.change(showAccess, func(edit *vault.Edit) error { return edit.AddGroup(format.NormalizePath(c.args[0])) })
}

func (a *app) groupRemove(c *call) error {
	return a.reduceAccess(c, func(edit *vault.Edit) error { return edit.RemoveGroup(format.NormalizePath(c.args[0])) })
}

// withPolicy reads the local policy, without using the network.
func (a *app) withPolicy(use func(*format.Policy) error) error {
	client, err := vault.Load(a.dirs.vault())
	if err != nil {
		return err
	}
	sk, err := a.sk(client)
	if err != nil {
		return err
	}
	defer sk.Wipe()
	m, err := client.AsMaster("", sk)
	if err != nil {
		return err
	}
	policy, err := m.Policy()
	if err != nil {
		return err
	}
	a.refreshNames(client, sk)
	return use(policy)
}

func (a *app) groupList(c *call) error {
	return a.withPolicy(func(policy *format.Policy) error {
		names := []string{}
		for _, g := range policy.Groups {
			names = append(names, g.Name)
		}
		slices.Sort(names)
		if c.has("json") {
			return a.printJSON(names)
		}
		for _, name := range names {
			fmt.Fprintln(a.out, name)
		}
		return nil
	})
}
