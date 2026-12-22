package inbox

import (
	"bytes"
	"context"
	"fmt"
	"io"

	"github.com/go-git/go-git/v5/plumbing"
	"github.com/go-git/go-git/v5/plumbing/format/packfile"
	"github.com/go-git/go-git/v5/plumbing/protocol/packp"
	"github.com/go-git/go-git/v5/plumbing/protocol/packp/capability"
	"github.com/go-git/go-git/v5/plumbing/revlist"
	"github.com/go-git/go-git/v5/plumbing/storer"
	"github.com/go-git/go-git/v5/plumbing/transport"
	gogitssh "github.com/go-git/go-git/v5/plumbing/transport/ssh"
)

// packWindow is Git's default delta window.
const packWindow = 10

// update moves the inbox branch from parent, or from nothing, to commit.
type update struct {
	branch         string
	parent, commit plumbing.Hash
}

// publish sends the branch update. It talks to receive-pack itself, because
// go-git's Push does not tell a refusal from a lost connection: everything
// before the update is sent is ErrPush, and so is an explicit refusal in the
// server's report. Any other failure is ErrUncertain.
func publish(ctx context.Context, objects storer.EncodedObjectStorer, url string, auth *gogitssh.PublicKeys, u update) error {
	session, request, err := prepareUpdate(ctx, objects, url, auth, u)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrPush, err)
	}
	defer session.Close()
	report, err := session.ReceivePack(ctx, request)
	if report == nil {
		return fmt.Errorf("%w: %v", ErrUncertain, err)
	}
	if refusal := report.Error(); refusal != nil {
		return fmt.Errorf("%w: %v", ErrPush, refusal)
	}
	if !accepted(report, u.branch) {
		return fmt.Errorf("%w: the report does not name the branch", ErrUncertain)
	}
	return nil
}

// accepted reports whether the server confirmed the update of branch.
func accepted(report *packp.ReportStatus, branch string) bool {
	for _, status := range report.CommandStatuses {
		if status.ReferenceName == plumbing.ReferenceName(branch) {
			return status.Error() == nil
		}
	}
	return false
}

// prepareUpdate connects and builds the request, without sending it. The
// caller closes the session.
func prepareUpdate(ctx context.Context, objects storer.EncodedObjectStorer, url string, auth *gogitssh.PublicKeys, u update) (
	transport.ReceivePackSession, *packp.ReferenceUpdateRequest, error,
) {
	pack, err := encodePack(objects, u)
	if err != nil {
		return nil, nil, err
	}
	endpoint, err := transport.NewEndpoint(url)
	if err != nil {
		return nil, nil, err
	}
	session, err := gogitssh.DefaultClient.NewReceivePackSession(endpoint, auth)
	if err != nil {
		return nil, nil, err
	}
	advertised, err := session.AdvertisedReferencesContext(ctx)
	if err != nil {
		session.Close()
		return nil, nil, err
	}
	request, err := newUpdateRequest(advertised, u)
	if err != nil {
		session.Close()
		return nil, nil, err
	}
	request.Packfile = io.NopCloser(bytes.NewReader(pack))
	return session, request, nil
}

func newUpdateRequest(advertised *packp.AdvRefs, u update) (*packp.ReferenceUpdateRequest, error) {
	if advertised.References[u.branch] != u.parent {
		return nil, fmt.Errorf("the inbox branch has changed")
	}
	if !advertised.Capabilities.Supports(capability.ReportStatus) {
		return nil, fmt.Errorf("the server does not report the result of a push")
	}
	request := packp.NewReferenceUpdateRequestFromCapabilities(advertised.Capabilities)
	request.Commands = []*packp.Command{{Name: plumbing.ReferenceName(u.branch), Old: u.parent, New: u.commit}}
	return request, nil
}

// encodePack packs the objects that the new commit adds to its parent.
func encodePack(objects storer.EncodedObjectStorer, u update) ([]byte, error) {
	var known []plumbing.Hash
	if !u.parent.IsZero() {
		known = []plumbing.Hash{u.parent}
	}
	hashes, err := revlist.Objects(objects, []plumbing.Hash{u.commit}, known)
	if err != nil {
		return nil, err
	}
	var pack bytes.Buffer
	_, err = packfile.NewEncoder(&pack, objects, false).Encode(hashes, packWindow)
	return pack.Bytes(), err
}
