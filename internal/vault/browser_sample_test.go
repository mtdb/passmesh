package vault

import (
	"encoding/json/v2"
	"os"
	"path/filepath"
	"testing"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git"
)

func TestApplyBrowserProposalSample(t *testing.T) {
	sampleDir := os.Getenv("PASSMESH_BROWSER_SAMPLE_DIR")
	proposalPath := os.Getenv("PASSMESH_BROWSER_PROPOSAL_FILE")
	writerPath := os.Getenv("PASSMESH_BROWSER_WRITER_PUBLIC_FILE")
	proposalID := os.Getenv("PASSMESH_BROWSER_PROPOSAL_ID")
	forceConflict := os.Getenv("PASSMESH_BROWSER_FORCE_CONFLICT") == "1"
	if sampleDir == "" || proposalPath == "" || writerPath == "" || proposalID == "" {
		t.Skip("set by browser writer E2E harness")
	}
	m, info, masterSK := openBrowserSample(t, sampleDir)
	defer masterSK.Wipe()
	writerPub := string(must[[]byte](t)(os.ReadFile(writerPath)))
	configureBrowserWriter(t, m, info.ReaderID, writerPub)
	proposalCipher := must[[]byte](t)(os.ReadFile(proposalPath))
	if forceConflict {
		forceBrowserConflict(t, m, proposalCipher, masterSK, writerPub)
	}
	pushTestInbox(t, m.url, info.ReaderID, map[string][]byte{"proposals/" + proposalID + ".pgp": proposalCipher})
	results := must[[]ProposalSummary](t)(m.ApplyInbox(nil))
	assertBrowserSampleOutcome(t, m, info.ReaderID, results, forceConflict)
	writeBrowserSampleRepository(t, m, sampleDir)
}

func openBrowserSample(t *testing.T, sampleDir string) (*Master, sampleInfo, *crypto.PrivateKey) {
	t.Helper()
	var info sampleInfo
	check(t, json.Unmarshal(must[[]byte](t)(os.ReadFile(filepath.Join(sampleDir, "sample.json"))), &info))
	masterSK := must[*crypto.PrivateKey](t)(crypto.Unlock(must[[]byte](t)(os.ReadFile(filepath.Join(sampleDir, "keys/master-sk.asc"))), []byte(samplePassphrase)))
	masterCK := must[*crypto.PrivateKey](t)(crypto.Unlock(must[[]byte](t)(os.ReadFile(filepath.Join(sampleDir, "keys/master-ck.asc"))), []byte(samplePassphrase)))
	t.Cleanup(masterCK.Wipe)
	remote := filepath.Join(t.TempDir(), "remote.git")
	runGit(t, "init", "--quiet", "--bare", "--initial-branch=main", remote)
	m := must[*Master](t)(RestoreVault(testDirs(t), remote, filepath.Join(sampleDir, "vault.git"), CKRef{}, masterCK, masterSK, 0, true))
	check(t, m.Finish())
	return m, info, masterSK
}

func configureBrowserWriter(t *testing.T, m *Master, deviceID, writerPub string) {
	t.Helper()
	writerKey := must[*crypto.PublicKey](t)(crypto.ParsePublic(writerPub))
	for _, device := range must[*format.Policy](t)(m.Policy()).Devices {
		if device.ID != deviceID {
			continue
		}
		currentKey := must[*crypto.PublicKey](t)(crypto.ParsePublic(device.SK))
		if device.Access == "write" && currentKey.Fingerprint() == writerKey.Fingerprint() {
			return
		}
		edit := must[*Edit](t)(m.Begin())
		if device.SK != writerPub {
			check(t, edit.SetDeviceSigningKey(deviceID, writerPub))
		}
		if device.Access != "write" {
			check(t, edit.SetAccess(deviceID, "write"))
		}
		check(t, edit.Publish())
		return
	}
	t.Fatal("sample writer device missing")
}

func forceBrowserConflict(t *testing.T, m *Master, cipher []byte, masterSK *crypto.PrivateKey, writerPub string) {
	t.Helper()
	writer := must[*crypto.PublicKey](t)(crypto.ParsePublic(writerPub))
	plain := must[[]byte](t)(crypto.OpenProposal(cipher, masterSK, writer, format.MaxEntrySize))
	var proposal format.Proposal
	check(t, format.Decode(plain, format.MaxEntrySize, &proposal))
	if proposal.Op != "update" && proposal.Op != "delete" {
		t.Fatalf("forced conflict needs update/delete, got %s", proposal.Op)
	}
	edit := must[*Edit](t)(m.Begin())
	fields := must[[]format.Field](t)(edit.Fields(proposal.Entry.Path))
	if len(fields) == 0 {
		t.Fatal("conflict target has no fields")
	}
	fields[0].Value = "synthetic master-side concurrent edit"
	check(t, edit.SetFields(proposal.Entry.Path, fields))
	check(t, edit.Publish())
}

func assertBrowserSampleOutcome(t *testing.T, m *Master, deviceID string, results []ProposalSummary, conflict bool) {
	t.Helper()
	wantReason, wantStatus := "", "applied"
	if conflict {
		wantReason, wantStatus = "conflict", "conflict"
	}
	if len(results) != 1 || results[0].Reason != wantReason {
		t.Fatalf("browser proposal result: %#v", results)
	}
	device := must[*format.Policy](t)(m.Policy()).DeviceByID(deviceID)
	if len(device.ProposalOutcomes) == 0 || device.ProposalOutcomes[len(device.ProposalOutcomes)-1] != (format.ProposalOutcome{Seq: results[0].Seq, Status: wantStatus}) {
		t.Fatalf("proposal outcomes: %#v", device.ProposalOutcomes)
	}
}

func writeBrowserSampleRepository(t *testing.T, m *Master, sampleDir string) {
	t.Helper()
	outDir := filepath.Join(sampleDir, "updated-repository")
	check(t, os.MkdirAll(outDir, 0o700))
	for _, file := range must[[]git.File](t)(m.repo.List(m.State.Accepted.Commit)) {
		data := must[[]byte](t)(m.repo.Read(m.State.Accepted.Commit, file.Path, format.MaxIndexSize+format.CipherOverhead))
		full := filepath.Join(outDir, filepath.FromSlash(file.Path))
		check(t, os.MkdirAll(filepath.Dir(full), 0o700))
		check(t, os.WriteFile(full, data, 0o600))
	}
}
