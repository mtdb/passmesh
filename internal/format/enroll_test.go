package format

import (
	"os"
	"strings"
	"testing"
)

func TestTextForms(t *testing.T) {
	data := must[[]byte](t)(os.ReadFile("../../testdata/format/valid/request-ssh-key.json"))
	text := ToText(RequestPrefix, data)
	if strings.ContainsAny(text, "=+/ \n") {
		t.Errorf("the text form is not unpadded base64url: %q", text)
	}
	back, err := FromText(RequestPrefix, "  "+text+"\n")
	if err != nil || string(back) != string(data) {
		t.Fatalf("FromText: %v", err)
	}
	for name, input := range map[string]string{
		"other prefix": ToText(JoinPrefix, data),
		"no prefix":    strings.TrimPrefix(text, RequestPrefix),
		"padding":      text + "==",
		"damaged":      text[:len(text)-1] + "*",
		"too long":     RequestPrefix + strings.Repeat("A", 200<<10),
	} {
		if _, err := FromText(RequestPrefix, input); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestEncodeJoin(t *testing.T) {
	valid := must[*Join](t)(ParseJoin(must[[]byte](t)(os.ReadFile("../../testdata/format/valid/join.json"))))
	data, err := EncodeJoin(Join{URL: valid.URL, Master: valid.Master, HostKeys: valid.HostKeys})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParseJoin(data); err != nil {
		t.Fatal(err)
	}
	if _, err := EncodeJoin(Join{URL: valid.URL, Master: valid.Master}); err == nil {
		t.Error("a join code without host keys was encoded")
	}
}

func TestNormalizeFingerprint(t *testing.T) {
	want := "e4d964f919c3a3ff9460a0792dc238c424032f4d"
	for _, input := range []string{want, "E4D9 64F9 19C3 A3FF 9460 A079 2DC2 38C4 2403 2F4D", " e4d964f919c3a3ff\t9460a0792dc238c424032f4d "} {
		if got, err := NormalizeFingerprint(input); got != want || err != nil {
			t.Errorf("NormalizeFingerprint(%q) = %q, %v", input, got, err)
		}
	}
	for _, input := range []string{"", want[:39], want + "0", "g" + want[1:]} {
		if _, err := NormalizeFingerprint(input); err == nil {
			t.Errorf("NormalizeFingerprint(%q) accepted", input)
		}
	}
}

func TestCheckSSHURL(t *testing.T) {
	for _, url := range []string{"git@github.com:OWNER/vault.git", "ssh://git@host:22/vault.git", "host:vault.git"} {
		if err := CheckSSHURL(url); err != nil {
			t.Errorf("%q: %v", url, err)
		}
	}
	for _, url := range []string{"", "/srv/vault.git", "https://github.com/o/v.git", "-oProxyCommand=x:v", "ssh://-oProxyCommand=x/v",
		"git@host:v\n", "file:///srv/v.git", "host::v"} {
		if err := CheckSSHURL(url); err == nil {
			t.Errorf("%q accepted", url)
		}
	}
}
