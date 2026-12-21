package vault

import (
	"passmesh/internal/format"
	"slices"
)

func appendOutcome(existing []format.ProposalOutcome, seq int64, status string) []format.ProposalOutcome {
	if len(existing) > 0 && existing[len(existing)-1].Seq >= seq {
		return existing
	}
	existing = append(existing, format.ProposalOutcome{Seq: seq, Status: status})
	if len(existing) > 100 {
		existing = slices.Clone(existing[len(existing)-100:])
	}
	return existing
}

func sharesAny(a, b []string) bool {
	for _, id := range a {
		if slices.Contains(b, id) {
			return true
		}
	}
	return false
}
