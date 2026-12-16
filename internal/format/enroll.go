package format

import (
	"encoding/base64"
	"errors"
	"regexp"
	"strings"

	"golang.org/x/crypto/ssh"
)

// Enrollment: the request a new device gives the master, and the join code
// the master gives back (docs/core.md, sections 5 and 8).

// Text forms of a request and a join code, for copying and QR codes.
const (
	RequestPrefix = "passmesh-request:"
	JoinPrefix    = "passmesh-join:"
)

const (
	maxJoinSize  = 16 << 10
	maxURLBytes  = 2048
	maxHostKeys  = 16
	sshURLPrefix = "ssh://"
)

// Join tells a new device where the vault is and which master to pin.
type Join struct {
	Schema   int      `json:"schema"`
	Kind     string   `json:"kind"`
	URL      string   `json:"url"`
	Master   string   `json:"master"`
	HostKeys []string `json:"host_keys"`
}

// scpAddress matches addresses such as git@github.com:OWNER/vault.git. The
// host cannot start with "-", and "::" and "://" name other transports.
var scpAddress = regexp.MustCompile(`^[^-/: ][^/: ]*:(?:[^:/]|/[^/])`)

// CheckSSHURL accepts ssh:// URLs and scp-style addresses.
func CheckSSHURL(url string) error {
	if hasControl(url) {
		return errors.New("the repository URL contains control characters")
	}
	if len(url) > maxURLBytes {
		return errors.New("the repository URL is too long")
	}
	if isSSHURL(url) || scpAddress.MatchString(url) {
		return nil
	}
	return errors.New("the repository must be an SSH URL, such as git@github.com:OWNER/vault.git")
}

// isSSHURL reports whether url is an ssh:// URL whose host cannot be taken
// for an option.
func isSSHURL(url string) bool {
	rest, ok := strings.CutPrefix(url, sshURLPrefix)
	return ok && rest != "" && rest[0] != '-'
}

var fingerprintPattern = regexp.MustCompile(`^[0-9a-f]{40}$`)

// NormalizeFingerprint accepts a master fingerprint as typed by hand, in any
// case and with spaces, and returns it in the form that is pinned.
func NormalizeFingerprint(text string) (string, error) {
	fingerprint := strings.ToLower(strings.Join(strings.Fields(text), ""))
	if !fingerprintPattern.MatchString(fingerprint) {
		return "", Invalid("a master fingerprint has 40 hexadecimal characters")
	}
	return fingerprint, nil
}

// ParseSSHKey reads a public key line, "type base64", without a comment.
func ParseSSHKey(line string) (ssh.PublicKey, error) {
	key, comment, _, rest, err := ssh.ParseAuthorizedKey([]byte(line))
	if err != nil || comment != "" || len(rest) != 0 || len(strings.Fields(line)) != 2 {
		return nil, Invalid("an SSH public key is a type and a key, without a comment")
	}
	return key, nil
}

// SSHKeyLine returns the public key line of key, without a comment.
func SSHKeyLine(key ssh.PublicKey) string {
	return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key)))
}

// ParseJoin reads and checks a join code file.
func ParseJoin(data []byte) (*Join, error) {
	var j Join
	if err := Decode(data, maxJoinSize, &j); err != nil {
		return nil, err
	}
	if err := checkHeader(j.Schema, j.Kind, "join"); err != nil {
		return nil, err
	}
	if err := CheckSSHURL(j.URL); err != nil {
		return nil, Invalid("%v", err)
	}
	if !fingerprintPattern.MatchString(j.Master) {
		return nil, Invalid("the master fingerprint is not valid")
	}
	if err := checkHostKeys(j.HostKeys); err != nil {
		return nil, err
	}
	return &j, nil
}

func checkHostKeys(lines []string) error {
	if len(lines) == 0 || len(lines) > maxHostKeys {
		return Invalid("a join code has between 1 and %d host keys", maxHostKeys)
	}
	seen := unique{}
	for _, line := range lines {
		if _, err := ParseSSHKey(line); err != nil {
			return err
		}
		if err := seen.add(line, "host key"); err != nil {
			return err
		}
	}
	return nil
}

// EncodeJoin checks a join code and returns its file.
func EncodeJoin(j Join) ([]byte, error) {
	j.Schema, j.Kind = Schema, "join"
	data, err := Encode(j, maxJoinSize)
	if err != nil {
		return nil, err
	}
	if _, err := ParseJoin(data); err != nil {
		return nil, err
	}
	return data, nil
}

// ToText returns the text form of a request or join code file.
func ToText(prefix string, data []byte) string {
	return prefix + base64.RawURLEncoding.EncodeToString(data)
}

// FromText returns the file in the text form of a request or join code.
func FromText(prefix, text string) ([]byte, error) {
	encoded, ok := strings.CutPrefix(strings.TrimSpace(text), prefix)
	if !ok {
		return nil, Invalid("the text does not start with %s", prefix)
	}
	if base64.RawURLEncoding.DecodedLen(len(encoded)) > maxJoinSize+MaxRequestSize {
		return nil, Invalid("the text is too long")
	}
	data, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return nil, Invalid("the text is damaged")
	}
	return data, nil
}
