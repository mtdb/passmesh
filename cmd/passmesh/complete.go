package main

import (
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/vault"
)

// exitFiles tells the completion script to complete file names instead.
const exitFiles = 64

// completion is one request to complete a word. It reads only local files.
type completion struct {
	app  *app
	call *call  // what was typed before the word
	word string // the word so far
	// files is set when the shell should offer files.
	files bool
	// anywhere is set when the only candidate contains the word instead of
	// starting with it.
	anywhere bool

	loaded bool
	client *vault.Client
	ck     *crypto.PrivateKey
}

// completer returns the candidates for c.word. They need not be filtered.
type completer func(c *completion) []string

// load opens the local state. On any problem there is nothing to offer.
func (c *completion) load() bool {
	if c.loaded {
		return c.ck != nil
	}
	c.loaded = true
	client, err := vault.Load(c.app.dirs.vault())
	if err != nil || client.Ready() != nil {
		return false
	}
	ck, err := c.app.ckQuietly(client)
	if err != nil {
		return false
	}
	c.client, c.ck = client, ck
	return true
}

func (c *completion) catalog() []format.CatalogEntry {
	if !c.load() {
		return nil
	}
	v, err := c.client.Open(c.ck)
	if err != nil {
		return nil
	}
	return v.Catalog.Entries
}

func (c *completion) names() *format.Names {
	if !c.load() {
		return &format.Names{}
	}
	names, err := c.client.ReadNames(c.ck)
	if err != nil {
		return &format.Names{}
	}
	return names
}

func completeNothing(*completion) []string { return nil }

func completeFiles(c *completion) []string {
	c.files = true
	return nil
}

func completeShells(*completion) []string { return shells }

func completeEntries(c *completion) []string           { return c.paths(true, false) }
func completeFolders(c *completion) []string           { return c.paths(false, true) }
func completeFoldersAndEntries(c *completion) []string { return c.paths(true, true) }

// paths completes one folder at a time. Entries are always reached through
// their folders, so folders are offered for an entry argument too. If nothing
// starts with the word, a single match anywhere in the offered paths is used.
func (c *completion) paths(entries, folders bool) []string {
	listed := c.catalog()
	if found := c.steps(listed, entries); len(found) > 0 {
		return found
	}
	return c.onlyMatch(allPaths(listed, entries, folders))
}

// steps returns the folders, and the entries if wanted, that follow the word.
func (c *completion) steps(listed []format.CatalogEntry, entries bool) []string {
	var found []string
	for _, e := range listed {
		if step, isEntry, ok := nextStep(e.Path, c.word); ok && (entries || !isEntry) {
			found = append(found, step)
		}
	}
	return found
}

// allPaths returns the paths of the entries, of their folders, or both.
func allPaths(listed []format.CatalogEntry, entries, folders bool) []string {
	var paths []string
	for _, e := range listed {
		if entries {
			paths = append(paths, e.Path)
		}
		if folders {
			paths = append(paths, parents(e.Path)...)
		}
	}
	return paths
}

// foldCase applies Unicode simple case folding while preserving rune boundaries.
func foldCase(text string) string {
	return strings.Map(func(r rune) rune {
		smallest := r
		for next := unicode.SimpleFold(r); next != r; next = unicode.SimpleFold(next) {
			if next < smallest {
				smallest = next
			}
		}
		return smallest
	}, text)
}

// onlyMatch returns the path that contains the word, if there is exactly one.
func (c *completion) onlyMatch(paths []string) []string {
	paths = slices.DeleteFunc(paths, func(path string) bool { return !strings.Contains(foldCase(path), foldCase(c.word)) })
	slices.Sort(paths)
	if paths = slices.Compact(paths); len(paths) != 1 {
		return nil
	}
	c.anywhere = true
	return paths
}

// nextStep returns path up to the end of the first folder after prefix, or
// the whole path of the entry if no folder follows.
func nextStep(path, prefix string) (step string, isEntry, ok bool) {
	if !strings.HasPrefix(foldCase(path), foldCase(prefix)) {
		return "", false, false
	}
	// Locate the prefix boundary in the original string, preserving its case.
	boundary := 0
	for range prefix {
		_, size := utf8.DecodeRuneInString(path[boundary:])
		boundary += size
	}
	if folder, _, found := strings.Cut(path[boundary:], "/"); found {
		return path[:boundary] + folder + "/", false, true
	}
	return path, true, true
}

// parents returns every folder that path is in, each ending in "/".
func parents(path string) []string {
	var folders []string
	for i, r := range path {
		if r == '/' {
			folders = append(folders, path[:i+1])
		}
	}
	return folders
}

func completeFields(c *completion) []string {
	path := format.NormalizePath(c.call.args[0])
	for _, e := range c.catalog() {
		if e.Path == path {
			return e.Fields
		}
	}
	return nil
}

// completeMetadata offers the fields of the typed entry except its password.
func completeMetadata(c *completion) []string {
	return slices.DeleteFunc(slices.Clone(completeFields(c)), func(name string) bool { return name == format.PasswordField })
}

func completeDevices(c *completion) []string { return c.names().Devices }

// completeAllGroups offers the groups that were not typed yet.
func completeAllGroups(c *completion) []string { return c.without(c.names().Groups) }

func (c *completion) without(groups []string) []string {
	return slices.DeleteFunc(slices.Clone(groups), func(name string) bool {
		return slices.Contains(c.call.args[min(1, len(c.call.args)):], name) || slices.Contains(c.call.flags["group"], name)
	})
}

// typedEntry returns the entry that was typed as the first argument, or nil.
func (c *completion) typedEntry() *format.NamedEntry {
	if len(c.call.args) == 0 {
		return nil
	}
	path := format.NormalizePath(c.call.args[0])
	entries := c.names().Entries
	for i := range entries {
		if entries[i].Path == path {
			return &entries[i]
		}
	}
	return nil
}

func completeGroupsOfEntry(c *completion) []string {
	entry := c.typedEntry()
	if entry == nil {
		return nil
	}
	return c.without(entry.Groups)
}

func completeShareGroups(c *completion) []string {
	if entry := c.typedEntry(); entry != nil {
		return slices.DeleteFunc(completeAllGroups(c), func(name string) bool { return slices.Contains(entry.Groups, name) })
	}
	if len(c.call.args) > 0 && strings.HasSuffix(c.call.args[0], "/") {
		return completeAllGroups(c)
	}
	return nil
}

// complete returns the candidates for word, which follows the words typed
// after "passmesh". files asks the shell to complete file names.
func (a *app) complete(typed []string, word string) (candidates []string, files bool) {
	for len(typed) > 0 && typed[0] == "--no-prompt" {
		typed = typed[1:]
	}
	role := a.role()
	c := &completion{app: a, word: word}
	command, rest := findCommand(typed)
	if command == nil && len(typed) > 0 {
		command = implicitCommand(typed)
	}
	if command == nil {
		candidates = c.firstWords(role, typed)
	} else if command.offeredTo(role) {
		candidates = c.argument(command, rest)
	}
	candidates = c.usable(candidates)
	// Put back the "--flag=" that argument removed from the word.
	for i := range candidates {
		candidates[i] = strings.TrimSuffix(word, c.word) + candidates[i]
	}
	return candidates, c.files
}

// role returns the role of this device, or "" if it has no vault.
func (a *app) role() vault.Role {
	client, err := vault.Load(a.dirs.vault())
	if err != nil {
		return ""
	}
	return client.Identity.Role
}

// usable returns the candidates that match the word and are safe to print,
// sorted and without duplicates.
func (c *completion) usable(candidates []string) []string {
	candidates = slices.DeleteFunc(slices.Clone(candidates), func(s string) bool {
		matches := c.anywhere || strings.HasPrefix(foldCase(s), foldCase(c.word))
		return s == "" || !matches || strings.ContainsFunc(s, unicode.IsControl)
	})
	slices.Sort(candidates)
	return slices.Compact(candidates)
}

func (c *command) offeredTo(role vault.Role) bool { return c.role == "" || c.role == role }

// firstWords offers the next word of a command name. The first word may also
// be an entry, which is then shown.
func (c *completion) firstWords(role vault.Role, typed []string) []string {
	names := slices.DeleteFunc(c.commandNames(role, typed), func(name string) bool { return !strings.HasPrefix(foldCase(name), foldCase(c.word)) })
	switch {
	case len(typed) > 0 || strings.HasPrefix(c.word, "-"):
		return names
	case len(names) > 0:
		return append(names, c.steps(c.catalog(), true)...)
	}
	return completeEntries(c)
}

// commandNames returns the possible next words of a command name.
func (c *completion) commandNames(role vault.Role, typed []string) []string {
	if len(typed) == 0 && strings.HasPrefix(c.word, "-") {
		return []string{"--no-prompt", "--help", "--version"}
	}
	var names []string
	if len(typed) == 0 {
		names = []string{"help"}
	}
	for i := range commands {
		words := strings.Fields(commands[i].name)
		if commands[i].offeredTo(role) && len(typed) < len(words) && slices.Equal(typed, words[:len(typed)]) {
			names = append(names, words[len(typed)])
		}
	}
	return names
}

// argument offers flags, flag values or arguments of a command.
func (c *completion) argument(command *command, typed []string) []string {
	waiting, onlyArgs := c.parseTyped(command, typed)
	if waiting == nil && !onlyArgs && strings.HasPrefix(c.word, "-") {
		if waiting = c.cutFlag(command); waiting == nil {
			return c.flagNames(command)
		}
	}
	if waiting == nil {
		return c.argumentValues(command)
	}
	if waiting.complete == nil {
		return nil
	}
	return waiting.complete(c)
}

// cutFlag removes "--flag=" from the start of the word and returns that flag.
// It returns nil if the word is not a flag with a value.
func (c *completion) cutFlag(command *command) *flag {
	name, value, hasValue := strings.Cut(c.word, "=")
	f := command.findValueFlag(name)
	if !hasValue || f == nil {
		return nil
	}
	c.word = value
	return f
}

// argumentValues offers values for the next argument of a command.
func (c *completion) argumentValues(command *command) []string {
	position := len(c.call.args)
	if len(command.args) == 0 || command.max >= 0 && position >= command.max {
		return nil
	}
	return command.args[min(position, len(command.args)-1)](c)
}

// parseTyped reads the words before the current one into c.call. It ignores
// mistakes. waiting is a flag whose value comes next, and onlyArgs is set
// after "--".
func (c *completion) parseTyped(command *command, typed []string) (waiting *flag, onlyArgs bool) {
	c.call = &call{flags: map[string][]string{}}
	for i := 0; i < len(typed); i++ {
		text := typed[i]
		if text == "--" {
			c.call.args = append(c.call.args, typed[i+1:]...)
			return nil, true
		}
		if !isFlag(text) {
			c.call.args = append(c.call.args, text)
			continue
		}
		if f := command.findValueFlag(text); f != nil && i == len(typed)-1 {
			return f, false
		}
		// A mistake takes up one word.
		if used, err := command.parseFlag(c.call, typed[i:]); err == nil {
			i += used - 1
		}
	}
	return nil, false
}

func (c *completion) flagNames(command *command) []string {
	names := []string{"--help"}
	for _, f := range command.flags {
		if f.repeat || !c.call.has(f.key()) {
			names = append(names, "--"+f.long)
		}
	}
	return names
}

// runComplete answers a completion script. It prints one candidate per line
// and no error, because the user is in the middle of typing a command.
func (a *app) runComplete(args []string) int {
	if len(args) < 2 {
		return exitUsage
	}
	a.noPrompt, a.prompt = true, silent{}
	quote := func(s string) string { return s }
	typed, word := args[1:len(args)-1], args[len(args)-1]
	if args[0] == "bash" {
		if len(args) != 3 {
			return exitUsage
		}
		line := splitLine(args[2], args[1])
		typed, word, quote = line.words, line.last, line.quoteCandidate
	}
	candidates, files := a.complete(typed, word)
	if files {
		return exitFiles
	}
	for _, candidate := range candidates {
		if text := quote(candidate); text != "" {
			fmt.Fprintln(a.out, text)
		}
	}
	return exitOK
}
