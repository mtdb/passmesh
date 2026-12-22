package main

import "testing"

func newListMachine(t *testing.T) *machine {
	t.Helper()
	remote, m, fingerprint := newVault(t)
	if remote == "" || len(fingerprint) != 40 {
		t.Fatal("vault fixture was not initialized")
	}
	return m
}

func TestListTree(t *testing.T) {
	t.Parallel()
	m := newListMachine(t)
	equal(t, "empty tree", m.ok("ls", "--tree"), "Vault\n")
	for _, path := range []string{
		"dev/aws/deploy", "dev/aws/root", "dev/forgejo", "dev/github", "dev/gitlab",
		"dev/registry/docker-hub", "dev/registry/ghcr", "email/gmail",
		"my bank/account", "café/entrée",
	} {
		m.insert(path, "x")
	}
	m.insert("dev", "x")
	m.insert("dev/registry", "x")
	want := "Vault\n" +
		"├── café\n" +
		"│   └── entrée\n" +
		"├── dev [entry]\n" +
		"│   ├── aws\n" +
		"│   │   ├── deploy\n" +
		"│   │   └── root\n" +
		"│   ├── forgejo\n" +
		"│   ├── github\n" +
		"│   ├── gitlab\n" +
		"│   └── registry [entry]\n" +
		"│       ├── docker-hub\n" +
		"│       └── ghcr\n" +
		"├── email\n" +
		"│   └── gmail\n" +
		"└── my bank\n" +
		"    └── account\n"
	equal(t, "tree", m.ok("ls", "--tree"), want)
	equal(t, "tree prefix", m.ok("ls", "--tree", "dev/registry/"),
		"dev/registry [entry]\n├── docker-hub\n└── ghcr\n")
	equal(t, "tree leaf prefix", m.ok("ls", "--tree", "dev/github"), "dev/github\n")
	contains(t, "tree json", m.ok("ls", "--json"), `"path": "dev/registry"`)
	m.fails(exitNotFound, "ls", "--tree", "de")
}

func TestListTreeVisibility(t *testing.T) {
	t.Parallel()
	master, reader := newTestReader(t)
	master.insert("dev/private", "x")
	equal(t, "master tree", master.ok("ls", "--tree"),
		"Vault\n└── dev\n    ├── github\n    └── private\n")
	equal(t, "reader tree", reader.ok("ls", "--tree"),
		"Vault\n└── dev\n    └── github\n")
}

func TestListTerminalDefault(t *testing.T) {
	t.Parallel()
	m := newListMachine(t)
	m.insert("dev/github", "x")
	m.insert("dev/aws/root", "x")
	a, out, stderr := newReadApp(m)
	a.terminal = true
	if err := a.list(newCall(nil)); err != nil {
		t.Fatalf("ls in a terminal: %v: %s", err, stderr.String())
	}
	equal(t, "terminal default", out.String(),
		"Vault\n└── dev\n    ├── aws\n    │   └── root\n    └── github\n")
	out.Reset()
	if err := a.list(newCall(nil, "flat")); err != nil {
		t.Fatalf("ls --flat: %v: %s", err, stderr.String())
	}
	equal(t, "flat in a terminal", out.String(), "dev/aws/root\ndev/github\n")
	out.Reset()
	if err := a.list(newCall(nil, "json")); err != nil {
		t.Fatalf("ls --json: %v: %s", err, stderr.String())
	}
	contains(t, "json in a terminal", out.String(), `"path": "dev/github"`)
}

func TestListFlagConflicts(t *testing.T) {
	t.Parallel()
	m := newListMachine(t)
	for _, flags := range [][]string{{"--tree", "--flat"}, {"--json", "--tree"}, {"--json", "--flat"}} {
		m.fails(exitUsage, append([]string{"ls"}, flags...)...)
	}
}
