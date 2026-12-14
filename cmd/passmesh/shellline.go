package main

import (
	"strings"
	"unicode"
)

// specialInQuotes holds the characters that a backslash escapes inside double
// quotes.
const specialInQuotes = "$`\"\\"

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
		if s.quote == '"' && !strings.ContainsRune(specialInQuotes, r) {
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
	if l.quote == '\'' {
		if strings.Contains(rest, "'") {
			return "" // cannot be written inside single quotes
		}
		return rest
	}
	var out strings.Builder
	for _, r := range rest {
		if l.needsBackslash(r) {
			out.WriteRune('\\')
		}
		out.WriteRune(r)
	}
	return out.String()
}

// needsBackslash reports whether r is special outside quotes or, if one is
// open, inside double quotes.
func (l shellLine) needsBackslash(r rune) bool {
	if l.quote == '"' {
		return strings.ContainsRune(specialInQuotes, r)
	}
	plain := r >= 0x80 || unicode.IsLetter(r) || unicode.IsDigit(r) || strings.ContainsRune("/._-+,@:=%", r)
	return !plain
}
