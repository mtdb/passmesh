// Package vault implements the vault format, its access rules, and reading and
// publishing a vault. See docs/core.md.
package vault

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/v2"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
	"uuid"

	"passmesh/internal/crypto"

	"golang.org/x/text/unicode/norm"
)

const (
	schema = 1

	maxEntrySize   = 1 << 20
	maxIndexSize   = 10 << 20 // catalogs, policies and names files
	maxVaultSize   = 64 << 10
	maxRequestSize = 64 << 10
	// cipherOverhead bounds what encryption adds: about 100 bytes for each
	// recipient, the signature and the packet headers.
	cipherOverhead = 256 << 10

	maxEntries   = 10_000
	maxFields    = 256
	maxPathBytes = 1024
	maxNameBytes = 128
	// maxGeneration is the largest integer that every JSON reader keeps exact.
	maxGeneration = 1<<53 - 1

	vaultFile  = "vault.json"
	policyFile = "policy.pgp"

	statusActive  = "active"
	statusRevoked = "revoked"
)

// ErrFormat reports content that does not follow the vault format.
var ErrFormat = errors.New("invalid vault data")

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrFormat, fmt.Sprintf(format, args...))
}

// VaultInfo is vault.json, the only public file.
type VaultInfo struct {
	Schema          int    `json:"schema"`
	MasterPublicKey string `json:"master_public_key"`
}

// Field is one named value of an entry.
type Field struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// Entry is the content of one entry file.
type Entry struct {
	Schema int     `json:"schema"`
	Kind   string  `json:"kind"`
	ID     string  `json:"id"`
	Path   string  `json:"path"`
	Fields []Field `json:"fields"`
}

// CatalogEntry describes an entry without its values.
type CatalogEntry struct {
	ID     string   `json:"id"`
	Path   string   `json:"path"`
	SHA256 string   `json:"sha256"`
	Fields []string `json:"fields"`
}

// Catalog lists the entries one device can read.
type Catalog struct {
	Schema     int            `json:"schema"`
	Kind       string         `json:"kind"`
	DeviceID   string         `json:"device_id"`
	Generation int64          `json:"generation"`
	IssuedAt   time.Time      `json:"issued_at"`
	Entries    []CatalogEntry `json:"entries"`
}

// Group connects devices to entries.
type Group struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Device is one enrolled device, including the master.
type Device struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	Status string   `json:"status"`
	CK     string   `json:"ck"`
	SK     string   `json:"sk"`
	Groups []string `json:"groups"`
}

// PolicyEntry is a catalog entry with the groups that can read it.
type PolicyEntry struct {
	ID     string   `json:"id"`
	Path   string   `json:"path"`
	SHA256 string   `json:"sha256"`
	Fields []string `json:"fields"`
	Groups []string `json:"groups"`
}

// Policy is the source of truth for access.
type Policy struct {
	Schema     int           `json:"schema"`
	Kind       string        `json:"kind"`
	Generation int64         `json:"generation"`
	MasterID   string        `json:"master_id"`
	Groups     []Group       `json:"groups"`
	Devices    []Device      `json:"devices"`
	Entries    []PolicyEntry `json:"entries"`
}

// Request asks the master to approve a new device.
type Request struct {
	Schema   int    `json:"schema"`
	Kind     string `json:"kind"`
	DeviceID string `json:"device_id"`
	Name     string `json:"name"`
	CK       string `json:"ck"`
	SK       string `json:"sk"`
}

// NamedEntry is an entry path with the names of its groups.
type NamedEntry struct {
	Path   string   `json:"path"`
	Groups []string `json:"groups"`
}

// Names is the master's local file for shell completion.
type Names struct {
	Schema     int          `json:"schema"`
	Kind       string       `json:"kind"`
	Generation int64        `json:"generation"`
	Groups     []string     `json:"groups"`
	Devices    []string     `json:"devices"`
	Entries    []NamedEntry `json:"entries"`
}

// decode parses JSON strictly: the v2 decoder rejects invalid UTF-8, duplicate
// keys and trailing data, and matches keys exactly.
func decode(data []byte, limit int, out any) error {
	if len(data) > limit {
		return invalid("the file is too large")
	}
	if err := json.Unmarshal(data, out); err != nil {
		// The error text may quote the content, so it is not passed on.
		return invalid("malformed JSON")
	}
	return nil
}

func encode(v any, limit int) ([]byte, error) {
	data, err := json.Marshal(v, json.Deterministic(true))
	if err != nil {
		return nil, errors.New("cannot encode vault data")
	}
	if len(data) > limit {
		return nil, errors.New("the data exceeds the size limit of the vault format")
	}
	return data, nil
}

func checkHeader(gotSchema int, kind, want string) error {
	if gotSchema != schema {
		return invalid("unsupported schema")
	}
	if kind != want {
		return invalid("wrong kind of file")
	}
	return nil
}

func checkGeneration(generation int64) error {
	if generation < 1 || generation > maxGeneration {
		return invalid("generation out of range")
	}
	return nil
}

func hasControl(s string) bool { return strings.ContainsFunc(s, unicode.IsControl) }

// NormalizePath returns the form of a typed path that the vault stores.
func NormalizePath(path string) string { return norm.NFC.String(path) }

// CheckPath reports whether path is a valid entry path.
func CheckPath(path string) error {
	switch {
	case !utf8.ValidString(path) || !norm.NFC.IsNormalString(path):
		return invalid("a path is not normalized UTF-8")
	case len(path) > maxPathBytes:
		return invalid("a path is longer than %d bytes", maxPathBytes)
	case hasControl(path):
		return invalid("a path contains control characters")
	}
	for segment := range strings.SplitSeq(path, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return invalid("a path has an empty, \".\" or \"..\" segment")
		}
	}
	return nil
}

// CheckName reports whether name is valid for a field, group or device.
func CheckName(name string) error {
	if !validName(name) {
		return invalid("a name is empty, too long or contains invalid characters")
	}
	return nil
}

func validName(name string) bool {
	return name != "" && len(name) <= maxNameBytes && utf8.ValidString(name) &&
		norm.NFC.IsNormalString(name) && !hasControl(name)
}

func checkID(id string) error {
	parsed, err := uuid.Parse(id)
	if err != nil || parsed.String() != id || id[14] != '4' || !strings.ContainsRune("89ab", rune(id[19])) {
		return invalid("an ID is not a lowercase UUIDv4")
	}
	return nil
}

func newID() string { return uuid.NewV4().String() }

var hashPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

func hash(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func checkFieldNames(names []string) error {
	if len(names) == 0 || len(names) > maxFields {
		return invalid("an entry must have between 1 and %d fields", maxFields)
	}
	seen := map[string]bool{}
	for _, name := range names {
		if err := CheckName(name); err != nil {
			return err
		}
		if seen[name] {
			return invalid("an entry has two fields with the same name")
		}
		seen[name] = true
	}
	return nil
}

// FieldNames returns the names of fields in order.
func FieldNames(fields []Field) []string {
	names := make([]string, len(fields))
	for i, field := range fields {
		names[i] = field.Name
	}
	return names
}

func (e *Entry) check() error {
	return errors.Join(checkHeader(e.Schema, e.Kind, "entry"), checkID(e.ID), CheckPath(e.Path),
		checkFieldNames(FieldNames(e.Fields)))
}

// unique fails when the same value is added twice.
type unique map[string]bool

func (u unique) add(value, what string) error {
	if u[value] {
		return invalid("duplicate %s", what)
	}
	u[value] = true
	return nil
}

func checkEntries(entries []CatalogEntry) error {
	if len(entries) > maxEntries {
		return invalid("more than %d entries", maxEntries)
	}
	ids, paths := unique{}, unique{}
	for _, e := range entries {
		if err := errors.Join(checkID(e.ID), CheckPath(e.Path), checkFieldNames(e.Fields),
			ids.add(e.ID, "entry ID"), paths.add(e.Path, "entry path")); err != nil {
			return err
		}
		if !hashPattern.MatchString(e.SHA256) {
			return invalid("an entry has no valid SHA-256")
		}
	}
	return nil
}

func (c *Catalog) check() error {
	return errors.Join(checkHeader(c.Schema, c.Kind, "catalog"), checkID(c.DeviceID),
		checkGeneration(c.Generation), checkEntries(c.Entries))
}

func (p *Policy) check() error {
	if err := errors.Join(checkHeader(p.Schema, p.Kind, "policy"), checkGeneration(p.Generation)); err != nil {
		return err
	}
	groups, err := p.checkGroups()
	if err != nil {
		return err
	}
	if err := p.checkDevices(groups); err != nil {
		return err
	}
	if err := checkEntries(catalogEntries(p.Entries)); err != nil {
		return err
	}
	for _, e := range p.Entries {
		if err := checkMembership(groups, e.Groups); err != nil {
			return err
		}
	}
	return nil
}

// checkGroups returns the IDs of all groups.
func (p *Policy) checkGroups() (unique, error) {
	ids, names := unique{}, unique{}
	for _, g := range p.Groups {
		if err := errors.Join(checkID(g.ID), CheckName(g.Name),
			ids.add(g.ID, "group ID"), names.add(g.Name, "group name")); err != nil {
			return nil, err
		}
	}
	return ids, nil
}

// checkMembership checks the groups that one device or entry is in.
func checkMembership(groups unique, ids []string) error {
	seen := unique{}
	for _, id := range ids {
		if !groups[id] {
			return invalid("unknown group")
		}
		if err := seen.add(id, "group"); err != nil {
			return err
		}
	}
	return nil
}

func (p *Policy) checkDevices(groups unique) error {
	ids, names, keys := unique{}, unique{}, unique{}
	for _, d := range p.Devices {
		if err := checkDevice(d, groups, ids, names, keys); err != nil {
			return err
		}
	}
	if master := p.device(p.MasterID); master == nil || !master.IsActive() {
		return invalid("the master device is missing")
	}
	return nil
}

func checkDevice(d Device, groups, ids, names, keys unique) error {
	if err := errors.Join(checkID(d.ID), CheckName(d.Name), ids.add(d.ID, "device ID"),
		checkMembership(groups, d.Groups), keys.addKeys(d.CK, d.SK)); err != nil {
		return err
	}
	switch d.Status {
	case statusActive:
		return names.add(d.Name, "device name")
	case statusRevoked:
		return nil
	default:
		return invalid("unknown device status")
	}
}

// addKeys checks public keys and adds their fingerprints.
func (u unique) addKeys(armored ...string) error {
	for _, text := range armored {
		key, err := crypto.ParsePublic(text)
		if err != nil {
			return invalid("a device key: %v", err)
		}
		if err := u.add(key.Fingerprint(), "device key"); err != nil {
			return err
		}
	}
	return nil
}

func (n *Names) check() error {
	return errors.Join(checkHeader(n.Schema, n.Kind, "names"), checkGeneration(n.Generation))
}

func catalogEntries(entries []PolicyEntry) []CatalogEntry {
	out := make([]CatalogEntry, len(entries))
	for i, e := range entries {
		out[i] = CatalogEntry{ID: e.ID, Path: e.Path, SHA256: e.SHA256, Fields: e.Fields}
	}
	return out
}

// ParseRequest reads and checks a request file.
func ParseRequest(data []byte) (*Request, error) {
	var r Request
	if err := decode(data, maxRequestSize, &r); err != nil {
		return nil, err
	}
	if err := errors.Join(checkHeader(r.Schema, r.Kind, "request"), checkID(r.DeviceID), CheckName(r.Name)); err != nil {
		return nil, err
	}
	for _, key := range []string{r.CK, r.SK} {
		if _, err := crypto.ParsePublic(key); err != nil {
			return nil, invalid("the request: %v", err)
		}
	}
	return &r, nil
}

// RequestCode returns the first 128 bits of the file's SHA-256, in groups that
// are easy to compare.
func RequestCode(data []byte) string {
	var groups []string
	for group := range slices.Chunk([]byte(hash(data)[:32]), 4) {
		groups = append(groups, string(group))
	}
	return strings.Join(groups, " ")
}

func catalogFile(deviceID string) string { return "catalogs/" + deviceID + ".pgp" }
func entryFile(entryID string) string    { return "entries/" + entryID + ".pgp" }

// checkLayout rejects a file that does not belong in a vault repository.
func checkLayout(path string) error {
	if path == vaultFile || path == policyFile {
		return nil
	}
	dir, name, _ := strings.Cut(path, "/")
	id, isPGP := strings.CutSuffix(name, ".pgp")
	if (dir == "catalogs" || dir == "entries") && isPGP && checkID(id) == nil {
		return nil
	}
	return invalid("the repository contains an unexpected file")
}
