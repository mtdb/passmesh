package pass

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"passmesh/internal/format"
	"passmesh/internal/importer"
	"passmesh/internal/otp"
)

// The lines that enclose the metadata of the pass-meta extension.
const (
	metaStart = "⊥"
	metaEnd   = "⊤"
)

const usernameField = "username"

// attachment matches the value that pass-meta stores for an attached file.
var attachment = regexp.MustCompile(`^//[a-zA-Z0-9]+\.gpg$`)

// parser collects the fields of one entry. Nothing in the text is dropped
// without a message: what is not a field becomes part of the note.
type parser struct {
	entry importer.Entry
	pairs []format.Field
	note  []string
}

// parseText maps the text of a pass entry to fields. The first line is the
// password. Metadata is the block of pass-meta or, without one, the
// "name: value" lines that directly follow the password.
func parseText(text string) importer.Entry {
	lines := strings.Split(text, "\n")
	for i := range lines {
		lines[i] = strings.TrimRight(lines[i], "\r")
	}
	p := &parser{}
	head, block, tail, found := splitBlock(lines)
	if len(head) > 0 {
		p.password(head[0])
		head = head[1:]
	}
	head, tail = p.takeSeeds(head), p.takeSeeds(tail)
	if found {
		p.note = head
		p.metadata(block)
	} else {
		p.note = p.leadingFields(head)
	}
	p.note = append(p.note, tail...)
	p.nameLogin()
	for _, pair := range p.pairs {
		p.add(pair)
	}
	p.finish()
	return p.entry
}

// splitBlock separates the first complete metadata block from the lines before
// and after it. As in pass-meta, a block that does not end is ordinary text.
func splitBlock(lines []string) (head, block, tail []string, found bool) {
	start := slices.Index(lines, metaStart)
	if start < 0 {
		return lines, nil, nil, false
	}
	length := slices.Index(lines[start+1:], metaEnd)
	if length < 0 {
		return lines, nil, nil, false
	}
	end := start + 1 + length
	return lines[:start], lines[start+1 : end], lines[end+1:], true
}

// password reads the first line, which pass-otp also uses for a seed alone.
func (p *parser) password(line string) {
	switch {
	case line == "":
	case isSeedURI(line):
		p.pair(otp.Field, line)
	default:
		p.pair(format.PasswordField, line)
	}
}

func (p *parser) pair(name, value string) {
	p.pairs = append(p.pairs, format.Field{Name: name, Value: value})
}

// isSeedURI reports whether line is a TOTP URI, as pass-otp stores it.
func isSeedURI(line string) bool {
	if !strings.HasPrefix(strings.ToLower(line), "otpauth://") {
		return false
	}
	_, err := otp.Period(line)
	return err == nil
}

// takeSeeds moves TOTP URIs from free text to the otp field and returns the
// other lines.
func (p *parser) takeSeeds(lines []string) []string {
	var rest []string
	for _, line := range lines {
		if seed := strings.TrimSpace(line); isSeedURI(seed) {
			p.pair(otp.Field, seed)
		} else {
			rest = append(rest, line)
		}
	}
	return rest
}

// metadata reads a pass-meta block. Its comments become part of the note.
func (p *parser) metadata(lines []string) {
	lines = slices.DeleteFunc(slices.Clone(lines), func(line string) bool { return strings.TrimSpace(line) == "" })
	if len(lines) > 0 && strings.HasPrefix(strings.TrimSpace(lines[0]), "{") {
		p.note = append(p.note, lines...)
		p.changed("its metadata is in the old JSON format of pass-meta and was added to the note")
		return
	}
	for _, line := range lines {
		name, value, found := strings.Cut(line, ":")
		name = fieldName(name)
		value = strings.TrimLeft(value, " \t")
		switch {
		case !found || strings.HasPrefix(line, "#") || format.CheckName(name) != nil:
			p.note = append(p.note, line)
		case attachment.MatchString(value):
			p.entry.Missing = append(p.entry.Missing, fmt.Sprintf("the attached file %q", name))
		case name == format.NoteField:
			p.note = append(p.note, value)
		default:
			p.pair(name, value)
		}
	}
}

// leadingFields reads "name: value" lines up to the first other line, and
// returns the lines from there on. Later lines may be prose or a key file, in
// which a colon means nothing.
func (p *parser) leadingFields(lines []string) []string {
	for i, line := range lines {
		if strings.TrimSpace(line) == "" {
			continue
		}
		name, value, found := strings.Cut(line, ": ")
		name = fieldName(name)
		if !found || strings.TrimSpace(value) == "" || name == format.NoteField || format.CheckName(name) != nil {
			return lines[i:]
		}
		p.pair(name, value)
	}
	return nil
}

func fieldName(text string) string { return format.NormalizePath(strings.TrimSpace(text)) }

// nameLogin gives the login the name that clients fill forms from. An existing
// username always wins; the other names are kept if their values differ.
func (p *parser) nameLogin() {
	for _, name := range []string{usernameField, "login", "user"} {
		i := slices.IndexFunc(p.pairs, func(f format.Field) bool { return strings.EqualFold(f.Name, name) })
		if i < 0 {
			continue
		}
		p.pairs[i].Name = usernameField
		login := p.pairs[i].Value
		p.pairs = slices.DeleteFunc(p.pairs, func(f format.Field) bool { return isLoginAlias(f.Name) && f.Value == login })
		return
	}
}

func isLoginAlias(name string) bool {
	return strings.EqualFold(name, "login") || strings.EqualFold(name, "user")
}

// add stores one field. An alias left by nameLogin has a different value than
// the username. If a name repeats with another value, the first one keeps it,
// which is the one that pass-meta reads.
func (p *parser) add(field format.Field) {
	if isLoginAlias(field.Name) {
		p.changed(fmt.Sprintf("field %q was not renamed, because %q has another value", field.Name, usernameField))
	}
	name := field.Name
	for n := 2; ; n++ {
		i := slices.IndexFunc(p.entry.Fields, func(f format.Field) bool { return f.Name == field.Name })
		if i < 0 {
			break
		}
		if p.entry.Fields[i].Value == field.Value {
			return
		}
		field.Name = fmt.Sprintf("%s-%d", name, n)
	}
	if field.Name != name {
		p.changed(fmt.Sprintf("field %q is repeated and was stored as %q", name, field.Name))
	}
	p.entry.Fields = append(p.entry.Fields, field)
}

func (p *parser) changed(text string) { p.entry.Changed = append(p.entry.Changed, text) }

// finish adds the note and checks the seed.
func (p *parser) finish() {
	if note := strings.Trim(format.NoteValue(strings.Join(p.note, "\n")), "\n"); note != "" {
		p.entry.Fields = append(p.entry.Fields, format.Field{Name: format.NoteField, Value: note})
	}
	for _, field := range p.entry.Fields {
		if field.Name != otp.Field {
			continue
		}
		if _, err := otp.Period(field.Value); err != nil {
			p.changed("its otp field is not a TOTP seed, so it shows no code")
		}
	}
}
