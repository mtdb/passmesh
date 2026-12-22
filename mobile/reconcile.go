package mobile

import (
	"context"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git/fetch"
	"passmesh/internal/git/inbox"
)

// inboxView is what this device's inbox branch held before a sync.
type inboxView struct {
	// read is false if the branch was not read; then a missing proposal means
	// nothing.
	read bool
	held map[string]bool
}

// readInbox lists the device's own inbox branch if a change may be on it, and
// marks the changes found there as delivered. A failure to read the branch is
// not an error of the sync: it only leaves the states as they are.
func (d *Device) readInbox(ctx context.Context, remote fetch.Remote, ck *crypto.PrivateKey) (inboxView, error) {
	records, err := d.readPending(ck)
	if err != nil {
		return inboxView{}, err
	}
	if !containsUnresolved(records) {
		return inboxView{}, nil
	}
	held, err := inbox.List(ctx, inboxRemote(remote), d.state.DeviceID)
	if err != nil {
		return inboxView{}, nil
	}
	for _, record := range records {
		if record.State == StateSending && held[record.Item.ID] {
			if err := d.setState(record, StateWaiting, ck); err != nil {
				return inboxView{}, err
			}
		}
	}
	return inboxView{read: true, held: held}, nil
}

func inboxRemote(remote fetch.Remote) inbox.Remote {
	return inbox.Remote{URL: remote.URL, Key: remote.Key, HostKeys: remote.HostKeys}
}

func containsUnresolved(records []pendingRecord) bool {
	for i := range records {
		if records[i].unresolved() {
			return true
		}
	}
	return false
}

// settlePending gives every change the state that the accepted catalog and the
// inbox prove, and removes those that were applied.
func (d *Device) settlePending(ck *crypto.PrivateKey, view inboxView) error {
	records, err := d.readPending(ck)
	if err != nil {
		return err
	}
	for _, record := range records {
		switch state := settledState(&record, d.vault.catalog, view); state {
		case record.State:
		case outcomeApplied:
			err = d.removeRecord(record.Item.ID)
		default:
			err = d.setState(record, state, ck)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func settledState(record *pendingRecord, catalog *format.Catalog, view inboxView) string {
	switch {
	case record.State == StateConflict || record.State == StateRejected:
		return record.State
	case record.Item.Seq <= catalog.ProposalsThrough:
		return exactOutcome(record.Item.Seq, catalog.ProposalOutcomes)
	case view.held[record.Item.ID]:
		return StateWaiting
	case view.read && record.State == StateWaiting:
		// Neither on the branch nor processed: the master deletes unreadable
		// proposals and refused branches without an outcome.
		return StateUnknown
	}
	return record.State
}

// exactOutcome never infers a result: a missing outcome is unknown.
func exactOutcome(seq int64, outcomes []format.ProposalOutcome) string {
	for _, outcome := range outcomes {
		if outcome.Seq == seq {
			return outcome.Status
		}
	}
	return StateUnknown
}
