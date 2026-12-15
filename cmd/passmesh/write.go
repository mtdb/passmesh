package main

import (
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"math/big"
	"slices"
	"strconv"
	"strings"

	"passmesh/internal/format"
	"passmesh/internal/vault"
)

const (
	defaultLength = 25
	maxLength     = 4096
	letters       = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
	symbols       = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"
	maxInput      = 1 << 20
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
		return err
	}
	if edit.Local() {
		a.note("Saved generation %d on this device only.", edit.Policy().Generation)
		return nil
	}
	a.note("Published generation %d.", edit.Policy().Generation)
	return nil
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

// readFields parses the format of "edit" and "--stdin": the password on the
// first line, then one "name: value" per line. An empty first line means that
// there is no password.
func readFields(text string) ([]format.Field, error) {
	var fields []format.Field
	for i, line := range strings.Split(text, "\n") {
		line = strings.TrimSuffix(line, "\r")
		switch {
		case line == "":
			continue
		case i == 0:
			fields = append(fields, format.Field{Name: passwordField, Value: line})
			continue
		}
		name, value, found := strings.Cut(line, ": ")
		if !found {
			name, found = strings.CutSuffix(line, ":")
		}
		name = format.NormalizePath(strings.TrimSpace(name))
		if !found || format.CheckName(name) != nil {
			return nil, fmt.Errorf("line %d is not in the form \"name: value\"", i+1)
		}
		if slices.ContainsFunc(fields, func(f format.Field) bool { return f.Name == name }) {
			return nil, fmt.Errorf("line %d repeats a field name", i+1)
		}
		fields = append(fields, format.Field{Name: name, Value: value})
	}
	if len(fields) == 0 {
		return nil, errors.New("the entry would be empty")
	}
	return fields, nil
}

// writeFields is the reverse of readFields.
func writeFields(fields []format.Field) (string, error) {
	var password string
	var rest strings.Builder
	for _, f := range fields {
		if f.Name == passwordField && f.Value != "" {
			password = f.Value
			continue
		}
		fmt.Fprintf(&rest, "%s: %s\n", f.Name, f.Value)
	}
	text := password + "\n" + rest.String()
	// The format cannot hold every entry, such as a value with line breaks.
	if again, err := readFields(text); err != nil || !sameFields(fields, again) {
		return "", errors.New("the entry cannot be shown as \"name: value\" lines; replace it with \"insert --stdin --force\"")
	}
	return text, nil
}

// readStdin reads standard input up to its limit.
func (a *app) readStdin() (string, error) {
	data, err := io.ReadAll(io.LimitReader(a.in, maxInput+1))
	if err != nil {
		return "", err
	}
	if len(data) > maxInput {
		return "", errors.New("the input is too large")
	}
	return string(data), nil
}

func (a *app) readInput() ([]format.Field, error) {
	text, err := a.readStdin()
	if err != nil {
		return nil, err
	}
	return readFields(text)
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
		second, err := a.prompt.secret("Repeat the password: ")
		if err != nil {
			return nil, err
		}
		if string(first) != string(second) {
			return nil, errors.New("the passwords do not match")
		}
		password = string(first)
	}
	if password == "" {
		return nil, errors.New("the password must not be empty")
	}
	return []format.Field{{Name: passwordField, Value: password}}, nil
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
	field := format.Field{Name: passwordField, Value: password}
	if i := fieldIndex(format.FieldNames(fields), passwordField); i >= 0 {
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
	return a.change(showAccess, func(edit *vault.Edit) error {
		old, err := edit.Fields(path)
		if err != nil {
			return err
		}
		var fields []format.Field
		if c.has("stdin") {
			fields, err = a.readInput()
		} else {
			var text string
			if text, err = writeFields(old); err != nil {
				return err
			}
			if text, err = a.editText(text); err != nil {
				return err
			}
			fields, err = readFields(text)
		}
		if err != nil || sameFields(old, fields) {
			return err
		}
		return edit.SetFields(path, fields)
	})
}

// metadataField returns the name of a field that "append" may write. It must
// also fit the format of "edit".
func metadataField(name string) (string, error) {
	name = format.NormalizePath(strings.TrimSpace(name))
	switch {
	case format.CheckName(name) != nil || strings.Contains(name, ": "):
		return "", fmt.Errorf("%w: the field name is not valid", errUsage)
	case name == passwordField:
		return "", fmt.Errorf("%w: change the password with \"edit\" or \"generate\"", errUsage)
	}
	return name, nil
}

// readValue reads the value of one field, which is never an argument.
func (a *app) readValue(stdin bool) (string, error) {
	var value string
	if stdin {
		text, err := a.readStdin()
		if err != nil {
			return "", err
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
		position := fieldIndex(format.FieldNames(fields), name)
		if position >= 0 {
			if err := a.require("The field already exists. Replace its value?", c.has("force")); err != nil {
				return err
			}
		}
		value, err := a.readValue(c.has("stdin"))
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

// sameFields ignores the position of the password, which the edit format
// always puts first.
func sameFields(a, b []format.Field) bool {
	if len(a) != len(b) {
		return false
	}
	rest := func(fields []format.Field) []format.Field {
		i := fieldIndex(format.FieldNames(fields), passwordField)
		if i < 0 {
			return fields
		}
		return slices.Concat(fields[i:i+1], fields[:i], fields[i+1:])
	}
	return slices.Equal(rest(a), rest(b))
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
		return edit.Share(format.NormalizePath(c.args[0]), normalized(c.flags["group"]))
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
