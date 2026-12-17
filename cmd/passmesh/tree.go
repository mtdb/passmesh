package main

import (
	"fmt"
	"sort"
	"strings"

	"passmesh/internal/format"
)

type treeNode struct {
	entry    bool
	children map[string]*treeNode
}

func newTreeNode() *treeNode { return &treeNode{children: map[string]*treeNode{}} }

func (n *treeNode) child(name string) *treeNode {
	child := n.children[name]
	if child == nil {
		child = newTreeNode()
		n.children[name] = child
	}
	return child
}

func buildTree(entries []listedEntry, prefix string) *treeNode {
	root := newTreeNode()
	for _, e := range entries {
		path := e.Path
		if prefix != "" {
			if path == prefix {
				root.entry = true
				continue
			}
			path = strings.TrimPrefix(path, prefix+"/")
		}
		node := root
		for _, part := range strings.Split(path, "/") {
			node = node.child(part)
		}
		node.entry = true
	}
	return root
}

func treeLabel(name string, node *treeNode) string {
	if node.entry && len(node.children) > 0 {
		return name + " [entry]"
	}
	return name
}

func writeTreeChildren(b *strings.Builder, node *treeNode, indent string) {
	names := make([]string, 0, len(node.children))
	for name := range node.children {
		names = append(names, name)
	}
	sort.Strings(names)
	for i, name := range names {
		child := node.children[name]
		branch, nextIndent := "├── ", indent+"│   "
		if i == len(names)-1 {
			branch, nextIndent = "└── ", indent+"    "
		}
		b.WriteString(indent)
		b.WriteString(branch)
		b.WriteString(treeLabel(name, child))
		b.WriteByte('\n')
		writeTreeChildren(b, child, nextIndent)
	}
}

func renderTree(entries []listedEntry, root, prefix string) string {
	node := buildTree(entries, prefix)
	var b strings.Builder
	b.WriteString(treeLabel(root, node))
	b.WriteByte('\n')
	writeTreeChildren(&b, node, "")
	return b.String()
}

func checkListFlags(c *call) error {
	switch {
	case c.has("tree") && c.has("flat"):
		return fmt.Errorf("%w: --tree cannot be combined with --flat", errUsage)
	case c.has("json") && (c.has("tree") || c.has("flat")):
		return fmt.Errorf("%w: --json cannot be combined with --tree or --flat", errUsage)
	}
	return nil
}

func listFilter(c *call) (prefix string, mayBeEmpty bool, keep func(format.CatalogEntry) bool) {
	if len(c.args) == 0 || c.args[0] == "" {
		return "", true, func(format.CatalogEntry) bool { return true }
	}
	prefix = strings.TrimSuffix(format.NormalizePath(c.args[0]), "/")
	return prefix, false, func(e format.CatalogEntry) bool {
		return e.Path == prefix || strings.HasPrefix(e.Path, prefix+"/")
	}
}

func listAsTree(c *call, terminal bool) bool {
	if c.has("tree") {
		return true
	}
	return !c.has("flat") && terminal
}

func (a *app) printListTree(entries []listedEntry, prefix string) error {
	root := "Vault"
	if prefix != "" {
		root = prefix
	}
	_, err := fmt.Fprint(a.out, renderTree(entries, root, prefix))
	return err
}

func (a *app) list(c *call) error {
	if err := checkListFlags(c); err != nil {
		return err
	}
	prefix, mayBeEmpty, keep := listFilter(c)
	found, err := a.matchingEntries(mayBeEmpty, keep)
	if err != nil {
		return err
	}
	if c.has("json") {
		return a.printEntries(found, true)
	}
	if listAsTree(c, a.terminal) {
		return a.printListTree(found, prefix)
	}
	return a.printEntries(found, false)
}
