package git

import (
	"errors"
	"regexp"
	"strings"
)

// FetchInboxes fetches inbox branches into a separate private ref namespace.
// It prunes local refs whose branch is gone, so processed branches disappear.
func (r *Repo) FetchInboxes() error {
	_, _, err := r.runRemote("fetch", "--quiet", "--prune", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance", remote,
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
	if _, _, err := r.runRemote("push", "--quiet", "--no-follow-tags", "--force-with-lease=refs/heads/inbox/"+deviceID+":"+tip,
		remote, ":refs/heads/inbox/"+deviceID); err != nil {
		return err
	}
	_, err := r.run(nil, "update-ref", "-d", "refs/passmesh/inbox/"+deviceID, tip)
	return err
}

var inboxIDPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func validInboxID(id string) bool { return inboxIDPattern.MatchString(id) }
