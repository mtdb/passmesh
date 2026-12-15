package format

import (
	"maps"
	"slices"
	"strings"

	"passmesh/internal/crypto"
)

// IsActive reports whether the device has not been revoked.
func (d *Device) IsActive() bool { return d.Status == StatusActive }

func (p *Policy) DeviceByID(id string) *Device {
	i := slices.IndexFunc(p.Devices, func(d Device) bool { return d.ID == id })
	if i < 0 {
		return nil
	}
	return &p.Devices[i]
}

// FindDevice finds a device by ID or by name. An active device wins over a
// revoked one with the same name.
func (p *Policy) FindDevice(name string) *Device {
	if d := p.DeviceByID(name); d != nil {
		return d
	}
	var found *Device
	for i := range p.Devices {
		if d := &p.Devices[i]; d.Name == name && (found == nil || d.IsActive()) {
			found = d
		}
	}
	return found
}

// FindEntry finds an entry by path.
func (p *Policy) FindEntry(path string) *PolicyEntry {
	i := slices.IndexFunc(p.Entries, func(e PolicyEntry) bool { return e.Path == path })
	if i < 0 {
		return nil
	}
	return &p.Entries[i]
}

func (p *Policy) FindGroup(name string) (id string, found bool) {
	for _, g := range p.Groups {
		if g.Name == name {
			return g.ID, true
		}
	}
	return "", false
}

// GroupNames returns the sorted names of the groups with the given IDs.
func (p *Policy) GroupNames(ids []string) []string {
	names := []string{}
	for _, g := range p.Groups {
		if slices.Contains(ids, g.ID) {
			names = append(names, g.Name)
		}
	}
	slices.Sort(names)
	return names
}

// CanRead is the access rule: the master reads everything, and an active
// device reads the entries it has a group in common with.
func (p *Policy) CanRead(d *Device, e *PolicyEntry) bool {
	if !d.IsActive() {
		return false
	}
	return d.ID == p.MasterID ||
		slices.ContainsFunc(d.Groups, func(id string) bool { return slices.Contains(e.Groups, id) })
}

// Recipients returns the SK of every device that can read e.
func (p *Policy) Recipients(e *PolicyEntry) []string {
	var keys []string
	for i := range p.Devices {
		if d := &p.Devices[i]; p.CanRead(d, e) {
			keys = append(keys, d.SK)
		}
	}
	slices.Sort(keys)
	return keys
}

// Readable returns the catalog entries of a device, sorted by path.
func (p *Policy) Readable(d *Device) []CatalogEntry {
	entries := []PolicyEntry{}
	for i := range p.Entries {
		if p.CanRead(d, &p.Entries[i]) {
			entries = append(entries, p.Entries[i])
		}
	}
	slices.SortFunc(entries, func(a, b PolicyEntry) int { return strings.Compare(a.Path, b.Path) })
	return CatalogEntries(entries)
}

func (p *Policy) Clone() *Policy {
	c := *p
	c.Groups = slices.Clone(p.Groups)
	c.Devices = slices.Clone(p.Devices)
	for i := range c.Devices {
		c.Devices[i].Groups = slices.Clone(c.Devices[i].Groups)
	}
	c.Entries = slices.Clone(p.Entries)
	for i := range c.Entries {
		c.Entries[i].Fields = slices.Clone(c.Entries[i].Fields)
		c.Entries[i].Groups = slices.Clone(c.Entries[i].Groups)
	}
	return &c
}

// AccessChange lists the entries one device gains and loses.
type AccessChange struct {
	Device string
	Gains  []string
	Loses  []string
}

// AccessChanges compares two policies for every device except the master.
func AccessChanges(old, next *Policy) []AccessChange {
	paths := func(p *Policy, id string) map[string]string {
		out := map[string]string{}
		if d := p.DeviceByID(id); d != nil {
			for _, e := range p.Readable(d) {
				out[e.ID] = e.Path
			}
		}
		return out
	}
	var changes []AccessChange
	for _, d := range next.Devices {
		if d.ID == next.MasterID {
			continue
		}
		before, after := paths(old, d.ID), paths(next, d.ID)
		missing := func(from, in map[string]string) []string {
			var out []string
			for id, path := range from {
				if _, ok := in[id]; !ok {
					out = append(out, path)
				}
			}
			slices.Sort(out)
			return out
		}
		change := AccessChange{Device: d.Name, Gains: missing(after, before), Loses: missing(before, after)}
		if len(change.Gains)+len(change.Loses) > 0 {
			changes = append(changes, change)
		}
	}
	return changes
}

// Names builds the content of the local Names file.
func (p *Policy) Names() *Names {
	n := &Names{Schema: Schema, Kind: "names", Generation: p.Generation}
	groups := map[string]string{}
	for _, g := range p.Groups {
		groups[g.ID] = g.Name
	}
	n.Groups = slices.Sorted(maps.Values(groups))
	for _, d := range p.Devices {
		if d.IsActive() && d.ID != p.MasterID {
			n.Devices = append(n.Devices, d.Name)
		}
	}
	slices.Sort(n.Devices)
	for _, e := range p.Entries {
		n.Entries = append(n.Entries, NamedEntry{Path: e.Path, Groups: p.GroupNames(e.Groups)})
	}
	return n
}

func ParseKeys(armored []string) ([]*crypto.PublicKey, error) {
	keys := make([]*crypto.PublicKey, len(armored))
	for i, text := range armored {
		key, err := crypto.ParsePublic(text)
		if err != nil {
			return nil, err
		}
		keys[i] = key
	}
	return keys, nil
}

// Files returns the path of every file that a repository with this policy has.
func (p *Policy) Files() map[string]bool {
	files := map[string]bool{VaultFile: true, PolicyFile: true}
	for _, d := range p.Devices {
		if d.IsActive() {
			files[CatalogFile(d.ID)] = true
		}
	}
	for _, e := range p.Entries {
		files[EntryFile(e.ID)] = true
	}
	return files
}
