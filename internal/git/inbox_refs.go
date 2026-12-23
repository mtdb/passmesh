package git

import (
	"errors"
	"strings"
)

// FetchInboxes fetches inbox branches into a separate private ref namespace.
// It prunes local refs whose branch is gone, so processed branches disappear.
func (r *Repo) FetchInboxes() error {
	_, _, err := r.runRemote("fetch", "--quiet", "--prune", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance", remote,
		"+refs/heads/inbox/*:refs/passmesh/inbox/*")
	return err
}

// InboxTips lists the fetched inbox branches by name, normally a device ID,
// with their commit hash.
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

// DeleteInbox deletes the inbox branch name, as InboxTips returned it, only if
// it still has the processed tip. The name need not be a device ID, so that a
// stray branch is deleted too.
func (r *Repo) DeleteInbox(name, tip string) error {
	if len(tip) != 40 || strings.Trim(tip, "0123456789abcdef") != "" {
		return errors.New("invalid inbox reference")
	}
	if _, _, err := r.runRemote("push", "--quiet", "--no-follow-tags", "--force-with-lease=refs/heads/inbox/"+name+":"+tip,
		remote, ":refs/heads/inbox/"+name); err != nil {
		return err
	}
	_, err := r.run(nil, "update-ref", "-d", "refs/passmesh/inbox/"+name, tip)
	return err
}
