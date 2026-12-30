package main

import (
	"fmt"
	"slices"
	"strings"

	"passmesh/internal/vault"
)

// flag describes one option of a command.
type flag struct {
	long, short string
	value       string // placeholder of its value, or empty for a switch
	repeat      bool
	// alias is the name that the value is stored under, if not long.
	alias string
	// complete offers values for the flag.
	complete completer
}

func (f flag) key() string {
	if f.alias != "" {
		return f.alias
	}
	return f.long
}

// command describes one command for the parser, the help and completion.
type command struct {
	name     string
	usage    string
	help     string
	min, max int // number of arguments; max < 0 means any number
	role     vault.Role
	flags    []flag
	// args offers values for each argument. The last one repeats.
	args []completer
	run  func(*app, *call) error
}

// call holds the parsed arguments of one command.
type call struct {
	args  []string
	flags map[string][]string
}

func (c *call) has(name string) bool { return len(c.flags[name]) > 0 }

func (c *call) value(name string) string {
	if v := c.flags[name]; len(v) > 0 {
		return v[len(v)-1]
	}
	return ""
}

var (
	noPromptFlag = flag{long: "no-prompt"}
	jsonFlag     = flag{long: "json"}
	treeFlag     = flag{long: "tree"}
	flatFlag     = flag{long: "flat"}
	forceFlag    = flag{long: "force", short: "f"}
	clipFlag     = flag{long: "clip", short: "c"}
)

func groupFlag(complete completer) flag {
	return flag{long: "group", value: "name", repeat: true, complete: complete}
}

// commands is filled in by init because the completers refer back to it.
var commands []command

func init() {
	commands = []command{
		{name: "ls", usage: "[prefix]", help: "List entries", max: 1, flags: []flag{treeFlag, flatFlag, jsonFlag},
			args: []completer{completeFolders}, run: (*app).list},
		{name: "find", usage: "<text>", help: "Search entry and field names", min: 1, max: 1,
			flags: []flag{jsonFlag}, run: (*app).find},
		{name: "fields", usage: "<path>", help: "List an entry's field names", min: 1, max: 1,
			flags: []flag{jsonFlag}, args: []completer{completeEntries}, run: (*app).fields},
		{name: "show", usage: "<path> [field]", help: "Print one field, the password by default", min: 1, max: 2,
			flags: []flag{{long: "all"}, clipFlag, jsonFlag},
			args:  []completer{completeEntries, completeFields}, run: (*app).show},
		{name: "meta", usage: "<path> <field>", help: "Print one field other than the password", min: 2, max: 2,
			flags: []flag{clipFlag, jsonFlag},
			args:  []completer{completeEntries, completeMetadata}, run: (*app).show},
		{name: "sync", help: "Fetch and verify the latest version", flags: []flag{{long: "apply-inbox"}}, run: (*app).sync},
		{name: "status", help: "Show the generation, last sync, lock state and cache size",
			flags: []flag{jsonFlag}, run: (*app).status},
		{name: "completion", usage: "bash|zsh|fish", help: "Print the completion script for a shell", min: 1, max: 1,
			args: []completer{completeShells}, run: (*app).completion},
		{name: "fingerprint enable", help: "Unlock the secret key with a fingerprint",
			flags: []flag{forceFlag}, run: (*app).fingerprintEnable},
		{name: "fingerprint disable", help: "Unlock the secret key only with its passphrase",
			run: (*app).fingerprintDisable},
		{name: "cache clear", help: "Delete the local Git cache", run: (*app).cacheClear},

		{name: "init", usage: "[url]", help: "Create a vault, or a reader with --reader", max: 1,
			flags: []flag{{long: "reader"}, {long: "name", value: "device"},
				{long: "backup", value: "directory", complete: completeFiles},
				{long: "restore", value: "backup", complete: completeFiles},
				{long: "generation", value: "number"}},
			run: (*app).initialize},
		{name: "join", usage: "<master-fingerprint>", help: "Pin the master and open the first catalog",
			min: 1, max: 1, role: vault.RoleReader, run: (*app).join},

		{name: "remote add", usage: "<url>", help: "Publish a vault that was created without a URL",
			min: 1, max: 1, role: vault.RoleMaster, run: (*app).remoteAdd},

		{name: "insert", usage: "<path>", help: "Add an entry", min: 1, max: 1, role: vault.RoleMaster,
			flags: []flag{groupFlag(completeAllGroups), {long: "stdin"}, {long: "multiline", short: "m", alias: "stdin"},
				{long: "echo", short: "e"}, forceFlag},
			args: []completer{completeFolders}, run: (*app).insert},
		{name: "import pass", usage: "[directory]", help: "Add the entries of a password store of pass", max: 1,
			role: vault.RoleMaster, flags: []flag{forceFlag}, args: []completer{completeFiles}, run: (*app).importPass},
		{name: "generate", usage: "<path> [length]", help: "Add an entry with a random password, or replace the password",
			min: 1, max: 2, role: vault.RoleMaster,
			flags: []flag{{long: "no-symbols", short: "n"}, clipFlag, {long: "in-place", short: "i", alias: "force"}, forceFlag},
			args:  []completer{completeFoldersAndEntries, completeNothing}, run: (*app).generate},
		{name: "append", usage: "<path> <field>", help: "Add a field to an entry, or replace its value", min: 2, max: 2,
			role: vault.RoleMaster, flags: []flag{{long: "stdin"}, forceFlag},
			args: []completer{completeEntries, completeMetadata}, run: (*app).appendField},
		{name: "edit", usage: "<path>", help: "Change an entry in an editor", min: 1, max: 1, role: vault.RoleMaster,
			flags: []flag{{long: "stdin"}}, args: []completer{completeEntries}, run: (*app).edit},
		{name: "mv", usage: "<path> <new-path>", help: "Rename an entry", min: 2, max: 2, role: vault.RoleMaster,
			args: []completer{completeEntries, completeFolders}, run: (*app).move},
		{name: "rm", usage: "<path>", help: "Delete an entry", min: 1, max: 1, role: vault.RoleMaster,
			flags: []flag{forceFlag}, args: []completer{completeEntries}, run: (*app).remove},
		{name: "share", usage: "<path>", help: "Add an entry to a group", min: 1, max: 1, role: vault.RoleMaster,
			flags: []flag{groupFlag(completeShareGroups), forceFlag},
			args:  []completer{completeFoldersAndEntries}, run: (*app).share},
		{name: "unshare", usage: "<path>", help: "Remove an entry from a group", min: 1, max: 1, role: vault.RoleMaster,
			flags: []flag{groupFlag(completeGroupsOfEntry), forceFlag},
			args:  []completer{completeEntries}, run: (*app).unshare},

		{name: "group add", usage: "<name>", help: "Create a group", min: 1, max: 1, role: vault.RoleMaster,
			run: (*app).groupAdd},
		{name: "group rm", usage: "<name>", help: "Delete a group", min: 1, max: 1, role: vault.RoleMaster,
			flags: []flag{forceFlag}, args: []completer{completeAllGroups}, run: (*app).groupRemove},
		{name: "group ls", help: "List groups", role: vault.RoleMaster, flags: []flag{jsonFlag}, run: (*app).groupList},

		{name: "device add", usage: "<request>", help: "Approve a device", min: 1, max: 1, role: vault.RoleMaster,
			flags: []flag{groupFlag(completeAllGroups), {long: "access", value: "read|write"}, forceFlag},
			args:  []completer{completeFiles}, run: (*app).deviceAdd},
		{name: "device code", help: "Show the join code for the Android app", role: vault.RoleMaster,
			run: (*app).deviceCode},
		{name: "device set-groups", usage: "<device> [name]...", help: "Replace a device's groups", min: 1, max: -1,
			role: vault.RoleMaster, flags: []flag{forceFlag},
			args: []completer{completeDevices, completeAllGroups}, run: (*app).deviceSetGroups},
		{name: "device set-access", usage: "<device> read|write", help: "Change a device's access level", min: 2, max: 2,
			role: vault.RoleMaster, flags: []flag{forceFlag}, args: []completer{completeDevices, completeNothing}, run: (*app).deviceSetAccess},
		{name: "device revoke", usage: "<device>", help: "Revoke a device", min: 1, max: 1, role: vault.RoleMaster,
			flags: []flag{forceFlag}, args: []completer{completeDevices}, run: (*app).deviceRevoke},
		{name: "device ls", help: "List devices", role: vault.RoleMaster, flags: []flag{jsonFlag}, run: (*app).deviceList},
	}
	for i := range commands {
		commands[i].flags = append(commands[i].flags, noPromptFlag)
	}
}

// findCommand returns the command that args start with, and the rest of args.
func findCommand(args []string) (*command, []string) {
	for words := min(2, len(args)); words > 0; words-- {
		if c := commandByName(strings.Join(args[:words], " ")); c != nil {
			return c, args[words:]
		}
	}
	return nil, args
}

// commandByName returns the command with exactly this name, or nil.
func commandByName(name string) *command {
	for i := range commands {
		if commands[i].name == name {
			return &commands[i]
		}
	}
	return nil
}

// implicitCommand returns the command for args that do not name one: "show",
// so that "passmesh <path>" works. It returns nil if the first word belongs to
// a command, such as "group" alone.
func implicitCommand(args []string) *command {
	if args[0] == "help" || slices.ContainsFunc(commands, func(c command) bool {
		return strings.Fields(c.name)[0] == args[0]
	}) {
		return nil
	}
	show := commandByName("show")
	if show == nil {
		return nil
	}
	implicit := *show
	implicit.args = []completer{completeEntries, completeMetadata}
	return &implicit
}

func (c *command) findFlag(name string) *flag {
	for i := range c.flags {
		f := &c.flags[i]
		if name == "--"+f.long || f.short != "" && name == "-"+f.short {
			return f
		}
	}
	return nil
}

// findValueFlag is findFlag for flags that take a value.
func (c *command) findValueFlag(name string) *flag {
	if f := c.findFlag(name); f != nil && f.value != "" {
		return f
	}
	return nil
}

// isFlag reports whether arg is written like a flag. "-" alone is not one.
func isFlag(arg string) bool { return len(arg) > 1 && arg[0] == '-' }

// parse reads the arguments of a command. Flags may appear anywhere before
// "--". Messages never repeat an argument, which may be an entry name.
func (c *command) parse(args []string) (*call, error) {
	parsed := &call{flags: map[string][]string{}}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			parsed.args = append(parsed.args, args[i+1:]...)
			break
		}
		if !isFlag(arg) {
			parsed.args = append(parsed.args, arg)
			continue
		}
		used, err := c.parseFlag(parsed, args[i:])
		if err != nil {
			return nil, err
		}
		i += used - 1
	}
	if len(parsed.args) < c.min || c.max >= 0 && len(parsed.args) > c.max {
		return nil, c.misuse("wrong number of arguments")
	}
	return parsed, nil
}

// parseFlag adds the flag at the start of args and returns how many arguments
// it takes up.
func (c *command) parseFlag(parsed *call, args []string) (int, error) {
	f, value, used, err := c.matchFlag(args)
	if err != nil {
		return 0, err
	}
	key := f.key()
	if f.value != "" && len(parsed.flags[key]) > 0 && !f.repeat {
		return 0, c.misuse("--" + f.long + " was given twice")
	}
	parsed.flags[key] = append(parsed.flags[key], value)
	return used, nil
}

// matchFlag returns the flag at the start of args, its value if it takes one,
// and how many arguments the flag and its value use.
func (c *command) matchFlag(args []string) (f *flag, value string, used int, err error) {
	name, inline, hasInline := strings.Cut(args[0], "=")
	f = c.findFlag(name)
	switch {
	case f == nil:
		return nil, "", 0, c.misuse("unknown option")
	case f.value == "" && hasInline:
		return nil, "", 0, c.misuse("--" + f.long + " takes no value")
	case f.value == "" || hasInline:
		return f, inline, 1, nil
	case len(args) > 1:
		return f, args[1], 2, nil
	}
	return nil, "", 0, c.misuse("--" + f.long + " needs a value")
}

func (c *command) misuse(problem string) error {
	return fmt.Errorf("%w: %s\nUsage: passmesh %s", errUsage, problem, c.synopsis())
}

func (c *command) synopsis() string {
	parts := []string{c.name}
	if c.usage != "" {
		parts = append(parts, c.usage)
	}
	for _, f := range c.flags {
		name := "--" + f.long
		if f.short != "" {
			name = "-" + f.short + "|" + name
		}
		if f.value != "" {
			name += " <" + f.value + ">"
		}
		suffix := ""
		if f.repeat {
			suffix = "..."
		}
		parts = append(parts, "["+name+"]"+suffix)
	}
	return strings.Join(parts, " ")
}

// dispatch finds the command for args and runs it.
func (a *app) dispatch(args []string) error {
	global, args := splitGlobal(args)
	if len(args) == 0 {
		a.printHelp()
		return fmt.Errorf("%w: no command", errUsage)
	}
	if args[0] == "help" || wantsHelp(args[:1]) {
		a.printHelp()
		return nil
	}
	if args[0] == "--version" {
		fmt.Fprintln(a.out, "passmesh", version)
		return nil
	}
	c, rest, err := resolveCommand(args)
	if err != nil {
		return err
	}
	if wantsHelp(rest) {
		fmt.Fprintf(a.out, "%s\n\nUsage: passmesh %s\n", c.help, c.synopsis())
		return nil
	}
	return a.execute(c, append(global, rest...))
}

// splitGlobal separates the global flags that may come before the command.
func splitGlobal(args []string) (global, rest []string) {
	for len(args) > 0 && args[0] == "--no-prompt" {
		global, args = append(global, args[0]), args[1:]
	}
	return global, args
}

// resolveCommand returns the command that args name, and its arguments.
func resolveCommand(args []string) (*command, []string, error) {
	if c, rest := findCommand(args); c != nil {
		return c, rest, nil
	}
	if c := implicitCommand(args); c != nil {
		return c, args, nil
	}
	return nil, nil, fmt.Errorf("%w: unknown command; see \"passmesh help\"", errUsage)
}

// execute parses the arguments of a command and runs it.
func (a *app) execute(c *command, args []string) error {
	parsed, err := c.parse(args)
	if err != nil {
		return err
	}
	if parsed.has("no-prompt") {
		a.noPrompt = true
		a.prompt = silent{}
	}
	if c.role == vault.RoleMaster {
		// Checked first, so that a reader never gets as far as a prompt.
		if err := a.requireMaster(); err != nil {
			return err
		}
	}
	return c.run(a, parsed)
}

// wantsHelp reports whether the options before "--" ask for help.
func wantsHelp(args []string) bool {
	if end := slices.Index(args, "--"); end >= 0 {
		args = args[:end]
	}
	return slices.Contains(args, "--help") || slices.Contains(args, "-h")
}

func (a *app) requireMaster() error {
	client, err := vault.Load(a.dirs.vault())
	if err != nil {
		return err
	}
	if client.Identity.Role != vault.RoleMaster {
		return vault.ErrNotMaster
	}
	return nil
}

func (a *app) printHelp() {
	fmt.Fprintln(a.out, "Usage: passmesh <command> [arguments]")
	fmt.Fprintln(a.out, "       passmesh <path> [field]        Same as \"passmesh show\"")
	for _, section := range []struct {
		title string
		in    func(c *command) bool
	}{
		{"Every device", func(c *command) bool { return c.role == "" && c.name != "init" }},
		{"Setup", func(c *command) bool { return c.role == vault.RoleReader || c.name == "init" }},
		{"Master only", func(c *command) bool { return c.role == vault.RoleMaster }},
	} {
		fmt.Fprintf(a.out, "\n%s:\n", section.title)
		for i := range commands {
			if c := &commands[i]; section.in(c) {
				fmt.Fprintf(a.out, "  %-32s %s\n", strings.TrimSpace(c.name+" "+c.usage), c.help)
			}
		}
	}
	fmt.Fprintln(a.out, "\nRun \"passmesh <command> --help\" for the options of a command,")
	fmt.Fprintln(a.out, "and \"passmesh --version\" for the version.")
}
