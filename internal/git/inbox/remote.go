package inbox

import (
	"context"
	"crypto/subtle"
	"errors"
	"net"
	"strings"

	"github.com/go-git/go-git/v5"
	"github.com/go-git/go-git/v5/config"
	"github.com/go-git/go-git/v5/plumbing"
	"github.com/go-git/go-git/v5/plumbing/transport"
	gogitssh "github.com/go-git/go-git/v5/plumbing/transport/ssh"
	"golang.org/x/crypto/ssh"
)

func inboxBranch(deviceID string) string { return "refs/heads/inbox/" + deviceID }

func remoteAuth(remote Remote) (*gogitssh.PublicKeys, error) {
	endpoint, err := transport.NewEndpoint(remote.URL)
	if err != nil || endpoint.Protocol != "ssh" || len(remote.HostKeys) == 0 || remote.Key == nil {
		return nil, errors.New("invalid repository connection")
	}
	user := endpoint.User
	if user == "" {
		user = "git"
	}
	return &gogitssh.PublicKeys{User: user, Signer: remote.Key, HostKeyCallbackHelper: gogitssh.HostKeyCallbackHelper{HostKeyCallback: hostKeyCallback(remote.HostKeys)}}, nil
}

func fetchInboxTip(ctx context.Context, repo *git.Repository, remote *git.Remote, auth *gogitssh.PublicKeys, branch string) (plumbing.Hash, error) {
	refs, err := remote.ListContext(ctx, &git.ListOptions{Auth: auth})
	if err != nil {
		return plumbing.ZeroHash, err
	}
	for _, ref := range refs {
		if ref.Name().String() == branch {
			if err := fetchBranch(ctx, remote, auth, branch); err != nil {
				return plumbing.ZeroHash, err
			}
			break
		}
	}
	tracking := plumbing.ReferenceName("refs/remotes/origin/" + strings.TrimPrefix(branch, "refs/heads/"))
	ref, err := repo.Reference(tracking, true)
	if err != nil {
		return plumbing.ZeroHash, nil
	}
	return ref.Hash(), nil
}

func fetchBranch(ctx context.Context, remote *git.Remote, auth *gogitssh.PublicKeys, branch string) error {
	tracking := "refs/remotes/origin/" + strings.TrimPrefix(branch, "refs/heads/")
	err := remote.FetchContext(ctx, &git.FetchOptions{Auth: auth, RefSpecs: []config.RefSpec{config.RefSpec("+" + branch + ":" + tracking)}, Tags: git.NoTags})
	if errors.Is(err, git.NoErrAlreadyUpToDate) {
		return nil
	}
	return err
}

func hostKeyCallback(keys []ssh.PublicKey) ssh.HostKeyCallback {
	return func(_ string, _ net.Addr, key ssh.PublicKey) error {
		for _, trusted := range keys {
			if key.Type() == trusted.Type() && subtle.ConstantTimeCompare(key.Marshal(), trusted.Marshal()) == 1 {
				return nil
			}
		}
		return ErrHostKey
	}
}
