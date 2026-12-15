package format

import "testing"

func TestStoredText(t *testing.T) {
	for _, text := range []string{"pw\n", "pw\na: b\n", "\na: b\n", "\na: \n", "pw\na: x: y\nb: \n"} {
		fields, err := ParseStoredText(text)
		if err != nil {
			t.Errorf("ParseStoredText(%q): %v", text, err)
			continue
		}
		again, err := StoredText(fields)
		if err != nil || again != text {
			t.Errorf("round trip of %q gave %q, %v", text, again, err)
		}
	}
	for _, text := range []string{"", "\n\n", "pw\nno colon", "pw\n: value", "pw\na: 1\na: 2", "pw\npassword: x"} {
		if _, err := ParseStoredText(text); err == nil {
			t.Errorf("ParseStoredText(%q) succeeded", text)
		}
	}
	// "x:y" must not silently lose its form.
	if _, err := ParseStoredText("pw\notpauth://totp/x"); err == nil {
		t.Error("a line without \": \" was accepted")
	}
	if _, err := StoredText([]Field{{Name: "note", Value: "two\nlines"}}); err != ErrNotText {
		t.Errorf("a value with a line break: %v", err)
	}
}
