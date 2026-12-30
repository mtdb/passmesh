package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// runInInput runs a program for a user, with the given standard input.
func runInInput(home, input, name string, args ...string) (string, error) {
	cmd := exec.Command(name, args...)
	cmd.Env = []string{"HOME=" + home, "PATH=" + os.Getenv("PATH"), "TERM=xterm"}
	cmd.Stdin = strings.NewReader(input)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

// "make setup-zsh" asks before adding the optional pass alias.
func TestSetupZshPassAlias(t *testing.T) {
	t.Parallel()
	zsh, err := exec.LookPath("zsh")
	if err != nil {
		t.Skip("zsh is not installed")
	}
	const old = "autoload -Uz compinit\ncompinit -u\n"
	home := t.TempDir()
	functions := filepath.Join(home, "site-functions")
	installZshCompletion(t, functions)
	zshrc := filepath.Join(home, ".zshrc")
	if err := os.WriteFile(zshrc, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	completion := "# Completion for passmesh. Must come before compinit.\n" +
		"fpath=(\"$HOME/site-functions\" $fpath)\n\n" + old
	alias := "# Run passmesh when you type pass.\nalias pass=passmesh\n\n"

	// Only yes adds the alias; "s" is not accepted.
	if out, err := runInInput(home, "s\n", setupZshScript(t), functions); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	data, err := os.ReadFile(zshrc)
	if err != nil {
		t.Fatal(err)
	}
	equal(t, ".zshrc without alias", string(data), completion)

	// Yes later adds the alias at the top without duplicating the completion.
	if out, err := runInInput(home, "y\n", setupZshScript(t), functions); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	data, err = os.ReadFile(zshrc)
	if err != nil {
		t.Fatal(err)
	}
	equal(t, ".zshrc with alias", string(data), alias+completion)

	// Running again keeps both lines and asks nothing else.
	out, err := runInInput(home, "y\n", setupZshScript(t), functions)
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	data, err = os.ReadFile(zshrc)
	if err != nil {
		t.Fatal(err)
	}
	equal(t, ".zshrc after second yes", string(data), alias+completion)
	contains(t, "alias already configured", out, "already has the completion and pass alias lines")

	// The alias works in zsh and uses the same completion.
	out, err = runIn(home, zsh, "-ic",
		`source "$HOME/site-functions/_passmesh"; alias pass; print -r -- "<${_comps[passmesh]}>"`)
	if err != nil {
		t.Fatal(err)
	}
	contains(t, "pass alias in zsh", out, "pass=passmesh")
	contains(t, "completion in zsh", out, "<_passmesh>")
}
