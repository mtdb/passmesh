package pass

import (
	"strings"
	"testing"

	"passmesh/internal/format"
)

const seed = "JBSWY3DPEHPK3PXP"

// show prints fields as "name=value|...", with "/" for line breaks.
func show(fields []format.Field) string {
	parts := make([]string, len(fields))
	for i, field := range fields {
		parts[i] = field.Name + "=" + strings.ReplaceAll(field.Value, "\n", "/")
	}
	return strings.Join(parts, "|")
}

func TestParseText(t *testing.T) {
	t.Parallel()
	uri := "otpauth://totp/x?secret=" + seed
	for name, test := range map[string]struct{ text, fields, missing, changed string }{
		"password":           {text: "pw\n", fields: "password=pw"},
		"no password":        {text: "\nurl: x\n", fields: "url=x"},
		"empty":              {text: "\n"},
		"Windows lines":      {text: "pw\r\nurl: x\r\n", fields: "password=pw|url=x"},
		"leading fields":     {text: "pw\nurl: https://a.b:1/c\n\nemail: e\n", fields: "password=pw|url=https://a.b:1/c|email=e"},
		"prose":              {text: "pw\nurl: x\nhttps://a.b\nuser: y\n", fields: "password=pw|url=x|note=https://a.b/user: y"},
		"heading":            {text: "pw\nCodes:\none\n\ntwo\n", fields: "password=pw|note=Codes:/one//two"},
		"note field":         {text: "pw\nnote: x\ny\n", fields: "password=pw|note=note: x/y"},
		"metadata":           {text: "pw\nfree text\n⊥\nurl:https://a.b\nsite:  x y\n⊤\nmore\n", fields: "password=pw|url=https://a.b|site=x y|note=free text/more"},
		"text outside block": {text: "pw\nurl: a\n⊥\nurl: b\n⊤\n", fields: "password=pw|url=b|note=url: a"},
		"block first":        {text: "⊥\nurl: x\n⊤\n", fields: "url=x"},
		"block not ended":    {text: "pw\n⊥\nurl: x\n", fields: "password=pw|note=⊥/url: x"},
		"second block":       {text: "pw\n⊥\na: b\n⊤\n⊥\nc: d\n⊤\n", fields: "password=pw|a=b|note=⊥/c: d/⊤"},
		"comments":           {text: "pw\n⊥\n# work: yes\n\nloose\nnote: n\na: b\n⊤\n", fields: "password=pw|a=b|note=# work: yes/loose/n"},
		"attachment":         {text: "pw\n⊥\nscan: //sFDuY8jez8H2rful.gpg\nshare: //host/x.gpg\n⊤\n", fields: "password=pw|share=//host/x.gpg", missing: `the attached file "scan"`},
		"old JSON": {text: "pw\n⊥\n{ \"user\": \"a\" }\n⊤\n", fields: "password=pw|note={ \"user\": \"a\" }",
			changed: "its metadata is in the old JSON format of pass-meta and was added to the note"},

		"login":            {text: "pw\nLogin: a\n", fields: "password=pw|username=a"},
		"user":             {text: "pw\n⊥\nuser: a\n⊤\n", fields: "password=pw|username=a"},
		"username case":    {text: "pw\nUsername: a\n", fields: "password=pw|username=a"},
		"same login":       {text: "pw\nlogin: a\nusername: a\n", fields: "password=pw|username=a"},
		"login and user":   {text: "pw\nuser: b\nlogin: a\n", fields: "password=pw|user=b|username=a", changed: `field "user" was not renamed, because "username" has another value`},
		"login collision":  {text: "pw\nlogin: a\nusername: b\n", fields: "password=pw|login=a|username=b", changed: `field "login" was not renamed, because "username" has another value`},
		"repeated value":   {text: "pw\nurl: a\nurl: a\n", fields: "password=pw|url=a"},
		"repeated name":    {text: "pw\n⊥\nurl: a\nurl: b\nurl: c\nurl: b\n⊤\n", fields: "password=pw|url=a|url-2=b|url-3=c", changed: `field "url" is repeated and was stored as "url-2";field "url" is repeated and was stored as "url-3"`},
		"password in meta": {text: "pw\n⊥\npassword: b\n⊤\n", fields: "password=pw|password-2=b", changed: `field "password" is repeated and was stored as "password-2"`},

		"otp key":       {text: "pw\n⊥\notp: " + seed + "\n⊤\n", fields: "password=pw|otp=" + seed},
		"invalid otp":   {text: "pw\n⊥\notp: 1\n⊤\n", fields: "password=pw|otp=1", changed: "its otp field is not a TOTP seed, so it shows no code"},
		"otp line":      {text: "pw\ntext\n" + uri + "\n", fields: "password=pw|otp=" + uri + "|note=text"},
		"otp only":      {text: uri + "\n", fields: "otp=" + uri},
		"hotp":          {text: "pw\notpauth://hotp/x?secret=" + seed + "\n", fields: "password=pw|note=otpauth://hotp/x?secret=" + seed},
		"two otp lines": {text: "pw\n" + uri + "\n" + uri + "&digits=8\n", fields: "password=pw|otp=" + uri + "|otp-2=" + uri + "&digits=8", changed: `field "otp" is repeated and was stored as "otp-2"`},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			entry := parseText(test.text)
			if got := show(entry.Fields); got != test.fields {
				t.Errorf("fields  = %s\nwant      %s", got, test.fields)
			}
			if got := strings.Join(entry.Missing, ";"); got != test.missing {
				t.Errorf("missing = %s\nwant      %s", got, test.missing)
			}
			if got := strings.Join(entry.Changed, ";"); got != test.changed {
				t.Errorf("changed = %s\nwant      %s", got, test.changed)
			}
		})
	}
}

// Every imported entry can be opened by "edit", which needs it as text.
func FuzzParseText(f *testing.F) {
	for _, text := range []string{"pw\nurl: x\ntext", "pw\n⊥\na:b: c\na: d\nuser: x\n⊤\n---\nnote", "\n⊥\npassword:\n⊤", "a\rb\n\r: x\n: ", "\r\r"} {
		f.Add(text)
	}
	f.Fuzz(func(t *testing.T, text string) {
		fields := parseText(text).Fields
		if len(fields) == 0 || format.CheckFieldNames(format.FieldNames(fields)) != nil {
			return
		}
		if _, err := format.StoredText(fields); err != nil {
			t.Errorf("%q becomes %q: %v", text, fields, err)
		}
	})
}
