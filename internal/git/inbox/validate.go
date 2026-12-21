package inbox

import (
	"strings"
	"uuid"
)

func validID(s string) bool {
	parsed, err := uuid.Parse(s)
	return err == nil && parsed.String() == s && s[14] == '4' && strings.ContainsRune("89ab", rune(s[19]))
}
