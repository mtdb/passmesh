package vault

import "strings"

// PendingProposalCount counts proposal files on fetched inbox branches. It
// needs no secret key because it reads only branch and path metadata.
func (c *Client) PendingProposalCount() (int, error) {
	if c.Identity.Role != RoleMaster {
		return 0, ErrNotMaster
	}
	if c.State.Local {
		return 0, nil
	}
	if err := c.repo.FetchInboxes(); err != nil {
		return 0, err
	}
	tips, err := c.repo.InboxTips()
	if err != nil {
		return 0, err
	}
	count := 0
	for _, tip := range tips {
		added, err := c.countTipProposals(tip)
		if err != nil {
			return 0, err
		}
		count += added
	}
	return count, nil
}

func (c *Client) countTipProposals(tip string) (int, error) {
	files, err := c.repo.List(tip)
	if err != nil {
		return 0, err
	}
	count := 0
	for _, file := range files {
		if isProposalFile(file.Path) {
			count++
		}
	}
	return count, nil
}

func isProposalFile(path string) bool {
	return strings.HasPrefix(path, "proposals/") && strings.HasSuffix(path, ".pgp")
}
