package git

import (
	"errors"
	neturl "net/url"
	"os"
	"os/exec"
	"slices"
	"strings"

	"passmesh/internal/format"
)

// Address is the host and path of an SSH repository URL.
type Address struct {
	Host string
	// Port is empty for the default port.
	Port string
	Path string
}

// ParseURL splits an SSH URL or scp-style address.
func ParseURL(url string) (Address, error) {
	if err := format.CheckSSHURL(url); err != nil {
		return Address{}, err
	}
	if strings.HasPrefix(url, "ssh://") {
		parsed, err := neturl.Parse(url)
		if err != nil || parsed.Hostname() == "" {
			return Address{}, errors.New("the repository URL is not valid")
		}
		port := parsed.Port()
		if port == "22" {
			port = ""
		}
		return Address{Host: parsed.Hostname(), Port: port, Path: strings.TrimPrefix(parsed.Path, "/")}, nil
	}
	host, path, _ := strings.Cut(url, ":")
	if i := strings.LastIndex(host, "@"); i >= 0 {
		host = host[i+1:]
	}
	return Address{Host: host, Path: path}, nil
}

// knownHostsName is how known_hosts names the host.
func (a Address) knownHostsName() string {
	if a.Port == "" {
		return a.Host
	}
	return "[" + a.Host + "]:" + a.Port
}

// HostKeys returns the host keys that the known_hosts files trust for the
// host of url, as lines of a type and a key. Missing files are skipped.
func HostKeys(url string, files ...string) ([]string, error) {
	address, err := ParseURL(url)
	if err != nil {
		return nil, err
	}
	var keys []string
	for _, file := range files {
		if _, err := os.Stat(file); err != nil {
			continue
		}
		found, err := knownKeys(file, address.knownHostsName())
		if err != nil {
			return nil, err
		}
		for _, key := range found {
			if !slices.Contains(keys, key) {
				keys = append(keys, key)
			}
		}
	}
	return keys, nil
}

// knownKeys returns the keys for name in a known_hosts file. ssh-keygen also
// finds hashed names.
func knownKeys(file, name string) ([]string, error) {
	if strings.HasPrefix(name, "-") {
		return nil, errors.New("the host name is not valid")
	}
	out, err := exec.Command("ssh-keygen", "-F", name, "-f", file).Output()
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 1 {
		return nil, nil // not found
	}
	if err != nil {
		return nil, errors.New("cannot read the known SSH hosts")
	}
	return parseKnownHosts(out), nil
}

// parseKnownHosts returns the trusted keys in known_hosts lines.
func parseKnownHosts(out []byte) []string {
	var keys []string
	for line := range strings.Lines(string(out)) {
		fields := strings.Fields(line)
		// Comments, and markers such as @revoked or @cert-authority, are not
		// trusted host keys.
		if len(fields) < 3 || strings.HasPrefix(fields[0], "#") || strings.HasPrefix(fields[0], "@") {
			continue
		}
		key := fields[1] + " " + fields[2]
		if _, err := format.ParseSSHKey(key); err == nil {
			keys = append(keys, key)
		}
	}
	return keys
}
