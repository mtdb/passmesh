// Package fetch reads a vault repository over SSH with go-git, for the
// Android reader. It downloads the main branch without file content, then each
// file the first time it is read, and keeps everything in a local cache. It
// fetches and never pushes.
package fetch

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"time"

	"github.com/go-git/go-billy/v5/osfs"
	"github.com/go-git/go-git/v5/plumbing"
	"github.com/go-git/go-git/v5/plumbing/cache"
	"github.com/go-git/go-git/v5/plumbing/filemode"
	"github.com/go-git/go-git/v5/plumbing/format/packfile"
	"github.com/go-git/go-git/v5/plumbing/object"
	"github.com/go-git/go-git/v5/plumbing/protocol/packp"
	"github.com/go-git/go-git/v5/plumbing/protocol/packp/capability"
	"github.com/go-git/go-git/v5/plumbing/protocol/packp/sideband"
	"github.com/go-git/go-git/v5/plumbing/transport"
	gitssh "github.com/go-git/go-git/v5/plumbing/transport/ssh"
	"github.com/go-git/go-git/v5/storage/filesystem"
	"golang.org/x/crypto/ssh"

	"passmesh/internal/format"
)

const (
	branch = "refs/heads/main"
	// maxListing bounds the commits and trees of one fetch; 10,000 entries
	// need about 1 MB.
	maxListing     = 32 << 20
	connectTimeout = 20 * time.Second
)

var (
	// ErrMissing reports a file that the commit does not contain.
	ErrMissing = errors.New("file not found in the repository")
	// ErrNotCached reports a file that is not downloaded yet, read offline.
	ErrNotCached = errors.New("the file is not downloaded yet")
	// ErrTooLarge reports a file or download above its limit.
	ErrTooLarge = errors.New("the repository file is too large")
	// ErrNotRegular reports content that is not a regular file.
	ErrNotRegular = errors.New("the repository contains something other than regular files")
	// ErrHostKey reports a server whose key is not one of the trusted ones.
	ErrHostKey = errors.New("the server's host key is not the trusted one")
	// ErrRefused reports a server that refused this device's key, or that has
	// no such repository for it.
	ErrRefused = errors.New("the server refused this device's key, or the repository does not exist")
	// ErrConnect reports a server that cannot be reached.
	ErrConnect = errors.New("cannot connect to the server")
	// ErrNoBranch reports a repository without a main branch.
	ErrNoBranch = errors.New("the repository has no main branch")
	// ErrUnsupported reports a server that cannot send single files.
	ErrUnsupported = errors.New("the server cannot send single files of the repository")
)

func init() {
	// Never read the user's ~/.ssh/config.
	gitssh.DefaultSSHConfig = nil
}

// Remote is how to reach the repository.
type Remote struct {
	URL string
	// Key is the device's SSH key.
	Key ssh.Signer
	// HostKeys are the only keys the server may present.
	HostKeys []ssh.PublicKey
}

// Cache is the local copy of what has been downloaded.
type Cache struct {
	storage *filesystem.Storage
}

// Open opens or creates the cache in dir.
func Open(dir string) (*Cache, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return &Cache{storage: filesystem.NewStorage(osfs.New(dir), cache.NewObjectLRUDefault())}, nil
}

// Fetch downloads the commit at the tip of the main branch with its trees,
// but no file content, and returns it.
func (c *Cache) Fetch(ctx context.Context, remote Remote) (string, error) {
	session, err := connect(remote)
	if err != nil {
		return "", err
	}
	defer session.Close()
	advertised, tip, err := findTip(session)
	if err != nil {
		return "", err
	}
	request := newRequest(advertised.Capabilities, tip.Hash())
	request.Depth = packp.DepthCommits(1)
	request.Filter = packp.FilterBlobNone()
	if err := errors.Join(request.Capabilities.Set(capability.Filter), request.Capabilities.Set(capability.Shallow)); err != nil {
		return "", err
	}
	if err := c.download(ctx, session, request, maxListing); err != nil {
		return "", err
	}
	if _, err := object.GetCommit(c.storage, tip.Hash()); err != nil {
		return "", fmt.Errorf("%w: the server did not send the commit", ErrConnect)
	}
	return tip.Hash().String(), nil
}

// findTip returns what the server offers and the tip of the main branch. The
// server must support lazy fetches.
func findTip(session transport.UploadPackSession) (*packp.AdvRefs, *plumbing.Reference, error) {
	advertised, err := session.AdvertisedReferences()
	if err != nil {
		return nil, nil, classify(err)
	}
	for _, need := range []capability.Capability{capability.Filter, capability.AllowReachableSHA1InWant, capability.Shallow} {
		if !advertised.Capabilities.Supports(need) {
			return nil, nil, ErrUnsupported
		}
	}
	refs, err := advertised.AllReferences()
	if err != nil {
		return nil, nil, classify(err)
	}
	tip, ok := refs[branch]
	if !ok || tip.Type() != plumbing.HashReference {
		return nil, nil, ErrNoBranch
	}
	return advertised, tip, nil
}

// newRequest asks for want, with side-band progress when the server has it.
func newRequest(advertised *capability.List, want plumbing.Hash) *packp.UploadPackRequest {
	request := packp.NewUploadPackRequestFromCapabilities(advertised)
	request.Wants = []plumbing.Hash{want}
	return request
}

// download sends request and stores the objects of the answer, which may
// not exceed limit bytes.
func (c *Cache) download(ctx context.Context, session transport.UploadPackSession, request *packp.UploadPackRequest, limit int64) error {
	response, err := session.UploadPack(ctx, request)
	if err != nil {
		return classify(err)
	}
	defer response.Close()
	var pack io.Reader = &limitedReader{r: response, left: limit}
	switch {
	case request.Capabilities.Supports(capability.Sideband64k):
		pack = sideband.NewDemuxer(sideband.Sideband64k, pack)
	case request.Capabilities.Supports(capability.Sideband):
		pack = sideband.NewDemuxer(sideband.Sideband, pack)
	}
	if err := packfile.UpdateObjectStorage(c.storage, pack); err != nil {
		if errors.Is(err, ErrTooLarge) {
			return ErrTooLarge
		}
		return fmt.Errorf("%w: the download failed", ErrConnect)
	}
	if len(response.Shallows) > 0 {
		return c.storage.SetShallow(response.Shallows)
	}
	return nil
}

// limitedReader fails, instead of ending, after left bytes.
type limitedReader struct {
	r    io.Reader
	left int64
}

func (l *limitedReader) Read(p []byte) (int, error) {
	if l.left <= 0 {
		return 0, ErrTooLarge
	}
	if int64(len(p)) > l.left {
		p = p[:l.left]
	}
	n, err := l.r.Read(p)
	l.left -= int64(n)
	return n, err
}

// List returns the path of every file in commit. Anything but a regular
// file is an error.
func (c *Cache) List(commit string) ([]string, error) {
	tree, err := c.tree(commit)
	if err != nil {
		return nil, err
	}
	walker := object.NewTreeWalker(tree, true, nil)
	defer walker.Close()
	var paths []string
	for {
		path, entry, err := walker.Next()
		if errors.Is(err, io.EOF) {
			return paths, nil
		}
		if err != nil {
			return nil, ErrNotCached
		}
		switch entry.Mode {
		case filemode.Dir:
		case filemode.Regular:
			paths = append(paths, path)
		default:
			return nil, ErrNotRegular
		}
	}
}

func (c *Cache) tree(commit string) (*object.Tree, error) {
	if !plumbing.IsHash(commit) {
		return nil, ErrMissing
	}
	found, err := object.GetCommit(c.storage, plumbing.NewHash(commit))
	if err != nil {
		return nil, ErrNotCached
	}
	tree, err := found.Tree()
	if err != nil {
		return nil, ErrNotCached
	}
	return tree, nil
}

// blob returns the object ID of path in commit.
func (c *Cache) blob(commit, path string) (plumbing.Hash, error) {
	tree, err := c.tree(commit)
	if err != nil {
		return plumbing.ZeroHash, err
	}
	entry, err := tree.FindEntry(path)
	if err != nil {
		return plumbing.ZeroHash, ErrMissing
	}
	if entry.Mode != filemode.Regular {
		return plumbing.ZeroHash, ErrNotRegular
	}
	return entry.Hash, nil
}

// Has reports whether the content of path in commit is downloaded.
func (c *Cache) Has(commit, path string) bool {
	hash, err := c.blob(commit, path)
	return err == nil && c.storage.HasEncodedObject(hash) == nil
}

// Read returns the content of path in commit, which may not exceed limit
// bytes. If it is not downloaded yet, it is fetched from remote, or the error
// is ErrNotCached when remote is nil.
func (c *Cache) Read(ctx context.Context, commit, path string, limit int, remote *Remote) ([]byte, error) {
	hash, err := c.blob(commit, path)
	if err != nil {
		return nil, err
	}
	if c.storage.HasEncodedObject(hash) != nil {
		if remote == nil {
			return nil, ErrNotCached
		}
		if err := c.fetchBlob(ctx, *remote, hash, int64(limit)); err != nil {
			return nil, err
		}
	}
	return c.readBlob(hash, limit)
}

func (c *Cache) fetchBlob(ctx context.Context, remote Remote, hash plumbing.Hash, limit int64) error {
	session, err := connect(remote)
	if err != nil {
		return err
	}
	defer session.Close()
	advertised, err := session.AdvertisedReferences()
	if err != nil {
		return classify(err)
	}
	// A pack of one blob adds a few dozen bytes to its content.
	return c.download(ctx, session, newRequest(advertised.Capabilities, hash), limit+4096)
}

func (c *Cache) readBlob(hash plumbing.Hash, limit int) ([]byte, error) {
	encoded, err := c.storage.EncodedObject(plumbing.BlobObject, hash)
	if err != nil {
		return nil, ErrNotCached
	}
	if encoded.Size() > int64(limit) {
		return nil, ErrTooLarge
	}
	reader, err := encoded.Reader()
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	return io.ReadAll(io.LimitReader(reader, int64(limit)))
}

// connect opens an upload-pack session with the device's key, accepting only
// the trusted host keys.
func connect(remote Remote) (transport.UploadPackSession, error) {
	if err := format.CheckSSHURL(remote.URL); err != nil {
		return nil, err
	}
	endpoint, err := transport.NewEndpoint(remote.URL)
	if err != nil || endpoint.Protocol != "ssh" {
		return nil, errors.New("the repository URL is not valid")
	}
	if len(remote.HostKeys) == 0 {
		return nil, ErrHostKey
	}
	user := endpoint.User
	if user == "" {
		user = "git"
	}
	auth := &deviceAuth{user: user, key: remote.Key, hostKeys: remote.HostKeys}
	session, err := gitssh.DefaultClient.NewUploadPackSession(endpoint, auth)
	if err != nil {
		return nil, classify(err)
	}
	return session, nil
}

// deviceAuth authenticates with the device's key and checks the host key.
type deviceAuth struct {
	user     string
	key      ssh.Signer
	hostKeys []ssh.PublicKey
}

func (a *deviceAuth) Name() string   { return "passmesh-device-key" }
func (a *deviceAuth) String() string { return "the device's SSH key" }

func (a *deviceAuth) ClientConfig() (*ssh.ClientConfig, error) {
	return &ssh.ClientConfig{
		User:              a.user,
		Auth:              []ssh.AuthMethod{ssh.PublicKeys(a.key)},
		HostKeyCallback:   a.checkHostKey,
		HostKeyAlgorithms: algorithms(a.hostKeys),
		Timeout:           connectTimeout,
	}, nil
}

func (a *deviceAuth) checkHostKey(_ string, _ net.Addr, key ssh.PublicKey) error {
	if trusted(a.hostKeys, key) {
		return nil
	}
	return ErrHostKey
}

func trusted(keys []ssh.PublicKey, key ssh.PublicKey) bool {
	for _, k := range keys {
		if k.Type() == key.Type() && string(k.Marshal()) == string(key.Marshal()) {
			return true
		}
	}
	return false
}

// algorithms lists the host key algorithms of keys, so that the server
// presents one of them.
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
		port = 22
	}
	var presented ssh.PublicKey
	stop := errors.New("host key received")
	config := &ssh.ClientConfig{
		User: "git",
		HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
			presented = key
			return stop
		},
		Timeout: connectTimeout,
	}
	client, _ := ssh.Dial("tcp", net.JoinHostPort(endpoint.Host, fmt.Sprint(port)), config)
	if client != nil {
		client.Close()
	}
	if presented == nil {
		return nil, ErrConnect
	}
	return presented, nil
}

// classify turns transport errors into the errors of this package. Server
// messages are not passed on, because they may name the repository.
func classify(err error) error {
	message := err.Error()
	switch {
	case errors.Is(err, ErrHostKey) || strings.Contains(message, ErrHostKey.Error()):
		return ErrHostKey
	case errors.Is(err, transport.ErrRepositoryNotFound) || errors.Is(err, transport.ErrAuthenticationRequired) ||
		errors.Is(err, transport.ErrAuthorizationFailed) || strings.Contains(message, "unable to authenticate"):
		return ErrRefused
	case errors.Is(err, transport.ErrEmptyRemoteRepository):
		return ErrNoBranch
	}
	return ErrConnect
}
