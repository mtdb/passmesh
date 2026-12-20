package format

import "testing"

func TestCheckProposalOutcomes(t *testing.T) {
	valid := []ProposalOutcome{{Seq: 2, Status: "applied"}, {Seq: 5, Status: "conflict"}, {Seq: 9, Status: "rejected"}}
	if err := checkProposalOutcomes(valid, 9); err != nil {
		t.Fatal(err)
	}
	for name, outcomes := range map[string][]ProposalOutcome{
		"duplicate sequence": {{Seq: 2, Status: "applied"}, {Seq: 2, Status: "rejected"}},
		"not ordered":        {{Seq: 3, Status: "applied"}, {Seq: 2, Status: "conflict"}},
		"ahead of through":   {{Seq: 4, Status: "applied"}},
		"unknown status":     {{Seq: 1, Status: "unknown"}},
		"too many":           make([]ProposalOutcome, 101),
	} {
		if err := checkProposalOutcomes(outcomes, 3); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}
