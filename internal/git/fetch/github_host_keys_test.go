package fetch

import (
	"os"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

func githubHostKeys(t *testing.T, hostKeys []byte) []ssh.PublicKey {
	t.Helper()
	var trustedKeys []ssh.PublicKey
	for _, line := range strings.Split(string(hostKeys), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 3 && !strings.HasPrefix(fields[0], "#") && !strings.HasPrefix(fields[0], "@") {
			parsed, _, _, _, parseErr := ssh.ParseAuthorizedKey([]byte(strings.Join(fields[1:3], " ")))
			if parseErr == nil {
				trustedKeys = append(trustedKeys, parsed)
			}
		}
	}
	if len(trustedKeys) == 0 {
		t.Fatal("no pinned GitHub host keys found")
	}
	return trustedKeys
}

func githubRemote(t *testing.T) Remote {
	t.Helper()
	url := os.Getenv("PASSMESH_GITHUB_REPOSITORY")
	keyPath := os.Getenv("PASSMESH_GITHUB_KEY_FILE")
	hostKeyPath := os.Getenv("PASSMESH_GITHUB_HOST_KEY_FILE")
	if url == "" || keyPath == "" || hostKeyPath == "" {
		t.Fatal("set PASSMESH_GITHUB_REPOSITORY, PASSMESH_GITHUB_KEY_FILE, and PASSMESH_GITHUB_HOST_KEY_FILE")
	}
	keyData, err := os.ReadFile(keyPath)
	if err != nil {
		t.Fatal("throwaway integration key is unavailable")
	}
	key, err := ssh.ParsePrivateKey(keyData)
	if err != nil {
		t.Fatal("throwaway integration key is invalid")
	}
	hostKeys, err := os.ReadFile(hostKeyPath)
	if err != nil {
		t.Fatal("pinned host key file is unavailable")
	}
	trustedKeys := githubHostKeys(t, hostKeys)
	remote := Remote{URL: url, Key: key, HostKeys: trustedKeys}
	return remote
}
