package git

import (
	"errors"
	"strings"
)

// FetchInboxes fetches inbox branches into a separate private ref namespace.
func (r *Repo) FetchInboxes() error {
	_, _, err := r.runRemote("fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance", remote,
		"+refs/heads/inbox/*:refs/passmesh/inbox/*")
	return err
}

// InboxTips lists fetched inbox tips as device ID to commit hash.
func (r *Repo) InboxTips() (map[string]string, error) {
	out, err := r.run(nil, "for-each-ref", "--format=%(refname) %(objectname)", "refs/passmesh/inbox")
	if err != nil {
		return nil, err
	}
	tips := make(map[string]string)
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 {
			continue
		}
		id := strings.TrimPrefix(fields[0], "refs/passmesh/inbox/")
		if id != fields[0] {
			tips[id] = fields[1]
		}
	}
	return tips, nil
}

// DeleteInbox deletes a processed branch only if it still has the processed tip.
func (r *Repo) DeleteInbox(deviceID, tip string) error {
	if !validInboxID(deviceID) || len(tip) != 40 || strings.Trim(tip, "0123456789abcdef") != "" {
		return errors.New("invalid inbox reference")
	}
	_, _, err := r.runRemote("push", "--quiet", "--no-follow-tags", "--force-with-lease=refs/heads/inbox/"+deviceID+":"+tip,
		remote, ":refs/heads/inbox/"+deviceID)
	return err
}

func validInboxID(id string) bool {
	if len(id) != 36 {
		return false
	}
	for i, c := range id {
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if c != '-' {
				return false
			}
			continue
		}
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}
