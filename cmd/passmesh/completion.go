package main

import (
	"embed"
	"fmt"
	"slices"
)

//go:embed completions
var completionScripts embed.FS

// shells are the shells with a script in the completions directory.
var shells = []string{"bash", "zsh", "fish"}

func (a *app) completion(c *call) error {
	shell := c.args[0]
	if !slices.Contains(shells, shell) {
		return fmt.Errorf("%w: the shell must be bash, zsh or fish", errUsage)
	}
	script, err := completionScripts.ReadFile("completions/passmesh." + shell)
	if err != nil {
		return err
	}
	_, err = a.out.Write(script)
	return err
}
