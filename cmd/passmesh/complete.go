package main

import (
	"fmt"
	"slices"
	"strings"
	"unicode"

	"passmesh/internal/crypto"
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

func (c *completion) catalog() []vault.CatalogEntry {
	if !c.load() {
		return nil
	}
	v, err := c.client.Open(c.ck)
	if err != nil {
		return nil
	}
	return v.Catalog.Entries
}

func (c *completion) names() *vault.Names {
	if !c.load() {
		return &vault.Names{}
	}
	names, err := c.client.ReadNames(c.ck)
	if err != nil {
		return &vault.Names{}
	}
	return names
}

func completeNothing(*completion) []string { return nil }

func completeFiles(c *completion) []string {
	c.files = true
	return nil
}

func completeShells(*completion) []string { return []string{"bash", "zsh", "fish"} }

func completeEntries(c *completion) []string           { return c.paths(true, false) }
func completeFolders(c *completion) []string           { return c.paths(false, true) }
func completeFoldersAndEntries(c *completion) []string { return c.paths(true, true) }

// paths completes one folder at a time. Entries are always reached through
// their folders, so folders are offered for an entry argument too. If nothing
// starts with the word, a single match anywhere in the offered paths is used.
func (c *completion) paths(entries, folders bool) []string {
	var found, anywhere []string
	for _, e := range c.catalog() {
		if rest, ok := strings.CutPrefix(e.Path, c.word); ok {
			if slash := strings.Index(rest, "/"); slash >= 0 {
				found = append(found, e.Path[:len(c.word)+slash+1])
			} else if entries {
				found = append(found, e.Path)
			}
		}
		if entries && strings.Contains(e.Path, c.word) {
			anywhere = append(anywhere, e.Path)
		}
		if folders {
			for i, r := range e.Path {
				if r == '/' && strings.Contains(e.Path[:i+1], c.word) {
					anywhere = append(anywhere, e.Path[:i+1])
				}
			}
		}
	}
	if len(found) > 0 {
		return found
	}
	slices.Sort(anywhere)
	if anywhere = slices.Compact(anywhere); len(anywhere) == 1 {
		c.anywhere = true
		return anywhere
	}
	return nil
}

func completeFields(c *completion) []string {
	path := vault.NormalizePath(c.call.args[0])
	for _, e := range c.catalog() {
		if e.Path == path {
			return e.Fields
		}
	}
	return nil
}

func completeDevices(c *completion) []string { return c.names().Devices }

// completeAllGroups offers the groups that were not typed yet.
func completeAllGroups(c *completion) []string { return c.without(c.names().Groups) }

func (c *completion) without(groups []string) []string {
	return slices.DeleteFunc(slices.Clone(groups), func(name string) bool {
		return slices.Contains(c.call.args[min(1, len(c.call.args)):], name) || slices.Contains(c.call.flags["group"], name)
	})
}

func (c *completion) entryGroups() (groups []string, known bool) {
	if len(c.call.args) == 0 {
		return nil, false
	}
	path := vault.NormalizePath(c.call.args[0])
	for _, e := range c.names().Entries {
		if e.Path == path {
			return e.Groups, true
		}
	}
	return nil, false
}

func completeGroupsOfEntry(c *completion) []string {
	groups, _ := c.entryGroups()
	return c.without(groups)
}

func completeGroupsNotOfEntry(c *completion) []string {
	groups, known := c.entryGroups()
	if !known {
		return nil
	}
	return slices.DeleteFunc(completeAllGroups(c), func(name string) bool { return slices.Contains(groups, name) })
}

// complete returns the candidates for word, which follows the words typed
// after "passmesh". files asks the shell to complete file names.
func (a *app) complete(typed []string, word string) (candidates []string, files bool) {
	for len(typed) > 0 && typed[0] == "--no-prompt" {
		typed = typed[1:]
	}
	role := vault.Role("")
	if client, err := vault.Load(a.dirs.vault()); err == nil {
		role = client.Identity.Role
	}
	c := &completion{app: a, word: word}
	if command, rest := findCommand(typed); command == nil {
		candidates = c.commandNames(role, typed)
	} else if command.offeredTo(role) {
		candidates = c.argument(command, rest)
	}
	candidates = slices.DeleteFunc(slices.Clone(candidates), func(s string) bool {
		return s == "" || strings.ContainsFunc(s, unicode.IsControl) || !c.anywhere && !strings.HasPrefix(s, c.word)
	})
	slices.Sort(candidates)
	candidates = slices.Compact(candidates)
	// Put back the "--flag=" that argument removed from the word.
	for i := range candidates {
		candidates[i] = strings.TrimSuffix(word, c.word) + candidates[i]
	}
	return candidates, c.files
}

func (c *command) offeredTo(role vault.Role) bool { return c.role == "" || c.role == role }

// commandNames offers the next word of a command name.
func (c *completion) commandNames(role vault.Role, typed []string) []string {
	if len(typed) == 0 && strings.HasPrefix(c.word, "-") {
		return []string{"--no-prompt", "--help"}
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
		name, value, hasValue := strings.Cut(c.word, "=")
		f := command.findFlag(name)
		if !hasValue || f == nil || f.value == "" {
			return c.flagNames(command)
		}
		waiting, c.word = f, value
	}
	if waiting != nil {
		if waiting.complete == nil {
			return nil
		}
		return waiting.complete(c)
	}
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
		if len(text) < 2 || text[0] != '-' {
			c.call.args = append(c.call.args, text)
			continue
		}
		used, err := command.parseFlag(c.call, typed[i:])
		if f := command.findFlag(text); err != nil && f != nil && f.value != "" && i == len(typed)-1 {
			return f, false
		}
		i += max(used, 1) - 1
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

// shellLine is a bash command line up to the cursor, split like bash does.
type shellLine struct {
	words []string // complete words after the command name
	last  string   // the unfinished word
	quote rune     // the quote that is open at the cursor, or 0
	// kept is the length of the part of last that readline leaves in place,
	// because it ends in a character such as ":".
	kept int
}

func splitLine(line, wordBreaks string) shellLine {
	s := lineSplitter{breaks: wordBreaks}
	for _, r := range line {
		s.next(r)
	}
	s.last = s.word.String()
	if len(s.words) > 0 {
		s.words = s.words[1:]
	}
	return s.shellLine
}

type lineSplitter struct {
	shellLine
	breaks  string
	word    strings.Builder
	started bool // whether a word has begun, which may still be empty
	escaped bool // whether the last character was a backslash
}

func (s *lineSplitter) next(r rune) {
	switch {
	case s.escaped:
		// Inside double quotes, a backslash is special only before these.
		if s.quote == '"' && !strings.ContainsRune("$`\"\\", r) {
			s.word.WriteRune('\\')
		}
		s.word.WriteRune(r)
		s.escaped = false
	case r == '\\' && s.quote != '\'':
		s.escaped, s.started = true, true
	case s.quote != 0:
		s.quoted(r)
	default:
		s.unquoted(r)
	}
}

func (s *lineSplitter) quoted(r rune) {
	if r == s.quote {
		s.quote = 0
		return
	}
	s.word.WriteRune(r)
}

func (s *lineSplitter) unquoted(r rune) {
	switch r {
	case '\'', '"':
		s.quote, s.started = r, true
	case ' ', '\t', '\n':
		if s.started {
			s.words = append(s.words, s.word.String())
		}
		s.word.Reset()
		s.started, s.kept = false, 0
	default:
		s.word.WriteRune(r)
		s.started = true
		if strings.ContainsRune(s.breaks, r) {
			s.kept = s.word.Len()
		}
	}
}

// quoteCandidate returns the text that readline must insert for a candidate,
// or "" if the candidate cannot replace the word.
func (l shellLine) quoteCandidate(candidate string) string {
	rest, ok := strings.CutPrefix(candidate, l.last[:l.kept])
	if !ok {
		return ""
	}
	var out strings.Builder
	for _, r := range rest {
		special := r < 0x80 && !unicode.IsLetter(r) && !unicode.IsDigit(r) && !strings.ContainsRune("/._-+,@:=%", r)
		if l.quote == '"' {
			special = strings.ContainsRune("$`\"\\", r)
		}
		if l.quote == '\'' {
			if r == '\'' {
				return "" // cannot be written inside single quotes
			}
			special = false
		}
		if special {
			out.WriteRune('\\')
		}
		out.WriteRune(r)
	}
	return out.String()
}

func (a *app) completion(c *call) error {
	script, ok := completionScripts[c.args[0]]
	if !ok {
		return fmt.Errorf("%w: the shell must be bash, zsh or fish", errUsage)
	}
	_, err := fmt.Fprint(a.out, script)
	return err
}

var completionScripts = map[string]string{
	"bash": `# bash completion for passmesh
_passmesh() {
    local output code
    COMPREPLY=()
    output=$(passmesh __complete bash "$COMP_WORDBREAKS" "${COMP_LINE:0:COMP_POINT}" 2>/dev/null)
    code=$?
    if [[ $code -eq 64 ]]; then
        compopt -o default
        return
    fi
    [[ $code -eq 0 && -n $output ]] || return
    mapfile -t COMPREPLY <<<"$output"
    if [[ ${#COMPREPLY[@]} -eq 1 && ${COMPREPLY[0]} == */ ]]; then
        compopt -o nospace
    fi
}
complete -F _passmesh passmesh
`,
	"zsh": `#compdef passmesh
# zsh completion for passmesh
_passmesh() {
    local output code
    local -a lines folders others
    output=$(passmesh __complete zsh "${(@Q)words[2,CURRENT-1]}" "${(Q)PREFIX}" 2>/dev/null)
    code=$?
    if (( code == 64 )); then
        _files
        return
    fi
    (( code == 0 )) && [[ -n $output ]] || return 1
    lines=("${(@f)output}")
    folders=("${(@M)lines:#*/}")
    others=("${(@)lines:#*/}")
    # -U: passmesh has already matched the candidates.
    (( $#folders )) && compadd -U -S '' -a folders
    (( $#others )) && compadd -U -a others
    return 0
}
if [[ $funcstack[1] == _passmesh ]]; then
    _passmesh "$@"
else
    compdef _passmesh passmesh
fi
`,
	"fish": `# fish completion for passmesh
function __passmesh_complete
    set -l typed (commandline -opc)
    set -l word (commandline -ct)
    # Remove the quoting that is still in the unfinished word.
    if string match -qr '^["\']' -- $word
        set word (string sub -s 2 -- $word)
    else
        set word (string unescape -- $word)
    end
    set -l output (passmesh __complete fish $typed[2..] "$word" 2>/dev/null)
    set -l code $status
    if test $code -eq 64
        __fish_complete_path "$word"
    else if test $code -eq 0; and set -q output[1]
        printf '%s\n' $output
    end
end
complete -c passmesh -f -a '(__passmesh_complete)'
`,
}
