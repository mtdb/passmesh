package fetch

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net"
	"time"

	"github.com/go-git/go-git/v5/plumbing/transport"
	"github.com/go-git/go-git/v5/plumbing/transport/client"
	gitssh "github.com/go-git/go-git/v5/plumbing/transport/ssh"
	"golang.org/x/crypto/ssh"

	"passmesh/internal/format"
)

// connectTimeout limits the TCP connection, the SSH handshake and the login
// together. Tests shorten it.
var connectTimeout = 20 * time.Second

// Client is the SSH client of this package and of inbox.
var Client transport.Transport = timedClient{gitssh.DefaultClient}

func init() {
	// Never read the user's ~/.ssh/config.
	gitssh.DefaultSSHConfig = nil
	// go-git's own operations use Client too.
	client.InstallProtocol("ssh", Client)
}

// Remote is how to reach the repository.
type Remote struct {
	URL string
	// Key is the device's SSH key.
	Key ssh.Signer
	// HostKeys are the only keys the server may present.
	HostKeys []ssh.PublicKey
}

// Endpoint returns the server and how to log in to it, accepting only the
// trusted host keys.
func (r Remote) Endpoint() (*transport.Endpoint, transport.AuthMethod, error) {
	if err := format.CheckSSHURL(r.URL); err != nil {
		return nil, nil, err
	}
	endpoint, err := transport.NewEndpoint(r.URL)
	if err != nil || endpoint.Protocol != "ssh" {
		return nil, nil, errors.New("the repository URL is not valid")
	}
	if len(r.HostKeys) == 0 {
		return nil, nil, ErrHostKey
	}
	user := endpoint.User
	if user == "" {
		user = "git"
	}
	return endpoint, &deviceAuth{user: user, key: r.Key, hostKeys: r.HostKeys, timeout: connectTimeout}, nil
}

// timedClient applies connectTimeout, because go-git limits only the TCP
// connection: a server that then stays silent would block forever.
type timedClient struct{ transport.Transport }

func (c timedClient) NewUploadPackSession(endpoint *transport.Endpoint, auth transport.AuthMethod) (transport.UploadPackSession, error) {
	return timed(func() (transport.UploadPackSession, error) { return c.Transport.NewUploadPackSession(endpoint, auth) })
}

func (c timedClient) NewReceivePackSession(endpoint *transport.Endpoint, auth transport.AuthMethod) (transport.ReceivePackSession, error) {
	return timed(func() (transport.ReceivePackSession, error) { return c.Transport.NewReceivePackSession(endpoint, auth) })
}

// timed gives up on connect after connectTimeout. go-git does not expose the
// connection, so the goroutine waits until it ends and then closes the session.
func timed[S io.Closer](connect func() (S, error)) (S, error) {
	type result struct {
		session S
		err     error
	}
	done := make(chan result, 1)
	go func() {
		session, err := connect()
		done <- result{session, err}
	}()
	select {
	case r := <-done:
		return r.session, r.err
	case <-time.After(connectTimeout):
		go func() {
			if r := <-done; r.err == nil {
				r.session.Close()
			}
		}()
		var none S
		return none, ErrConnect
	}
}

// deviceAuth authenticates with the device's key and checks the host key.
type deviceAuth struct {
	user     string
	key      ssh.Signer
	hostKeys []ssh.PublicKey
	timeout  time.Duration
}

func (a *deviceAuth) Name() string   { return "passmesh-device-key" }
func (a *deviceAuth) String() string { return "the device's SSH key" }

func (a *deviceAuth) ClientConfig() (*ssh.ClientConfig, error) {
	return &ssh.ClientConfig{
		User:              a.user,
		Auth:              []ssh.AuthMethod{ssh.PublicKeys(a.key)},
		HostKeyCallback:   a.checkHostKey,
		HostKeyAlgorithms: algorithms(a.hostKeys),
		Timeout:           a.timeout,
	}, nil
}

func (a *deviceAuth) checkHostKey(_ string, _ net.Addr, key ssh.PublicKey) error {
	for _, trusted := range a.hostKeys {
		if bytes.Equal(trusted.Marshal(), key.Marshal()) {
			return nil
		}
	}
	return ErrHostKey
}

// algorithms lists the host key algorithms of keys, so that a server with
// several keys presents one of them.
func algorithms(keys []ssh.PublicKey) []string {
	var out []string
	for _, key := range keys {
		if key.Type() == ssh.KeyAlgoRSA {
			out = append(out, ssh.KeyAlgoRSASHA512, ssh.KeyAlgoRSASHA256)
			continue
		}
		out = append(out, key.Type())
	}
	return out
}

// HostKey connects to the server of url and returns the key it presents,
// without logging in, so that the user can confirm it.
func HostKey(url string) (ssh.PublicKey, error) {
	if err := format.CheckSSHURL(url); err != nil {
		return nil, err
	}
	endpoint, err := transport.NewEndpoint(url)
	if err != nil || endpoint.Protocol != "ssh" {
		return nil, errors.New("the repository URL is not valid")
	}
	port := endpoint.Port
	if port == 0 {
		port = gitssh.DefaultPort
	}
	address := net.JoinHostPort(endpoint.Host, fmt.Sprint(port))
	conn, err := net.DialTimeout("tcp", address, connectTimeout)
	if err != nil {
		return nil, ErrConnect
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(connectTimeout)); err != nil {
		return nil, ErrConnect
	}
	var presented ssh.PublicKey
	// The handshake always fails, because the callback refuses every key.
	_, _, _, _ = ssh.NewClientConn(conn, address, &ssh.ClientConfig{
		User: "git",
		HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
			presented = key
			return ErrHostKey
		},
	})
	if presented == nil {
		return nil, ErrConnect
	}
	return presented, nil
}
