package vault

import (
	"errors"
	"maps"
	"os"
	"path/filepath"
	"testing"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
)

// sealedPolicy returns the accepted policy with its generation raised by raise.
func (v *testVault) sealedPolicy(raise int64, signer *crypto.PrivateKey) []byte {
	v.t.Helper()
	policy := *must[*format.Policy](v.t)(v.master.Policy())
	policy.Generation += raise
	return sealFor(v.t, policy, signer, v.sk)
}

// Test 3 for the master: it accepts a newer version of its own, and nothing
// else that the server offers.
func TestAcceptRemote(t *testing.T) {
	v := newTestVault(t)
	v.insert("a", "work")
	policy := must[*format.Policy](t)(v.master.Policy())
	entry := format.EntryFile(policy.Entries[0].ID)
	path := format.CatalogFile(v.master.Identity.DeviceID)
	newer := v.sealedPolicy(1, v.sk)
	catalog := *must[*Vault](t)(v.master.Open(v.ck)).Catalog
	older := catalog
	older.Generation--
	altered := v.files()[entry]
	altered[len(altered)-30] ^= 1

	for name, files := range map[string]map[string][]byte{
		"policy not newer":           {format.PolicyFile: v.sealedPolicy(0, v.sk)},
		"policy signed by CK":        {format.PolicyFile: v.sealedPolicy(1, v.ck)},
		"unexpected file":            {format.PolicyFile: newer, "README.md": []byte("hello")},
		"altered entry":              {format.PolicyFile: newer, entry: altered},
		"catalog signed by CK":       {format.PolicyFile: newer, path: sealFor(t, catalog, v.ck, v.ck)},
		"older catalog":              {format.PolicyFile: newer, path: sealFor(t, older, v.sk, v.ck)},
		"catalog of same generation": {format.PolicyFile: newer, path: sealFor(t, catalog, v.sk, v.ck)},
	} {
		v.forge(files)
		v.rejectsRemote(name)
	}
	v.offer(must[string](t)(v.master.repo.Commit("", v.files(), nil)))
	v.rejectsRemote("unrelated history")
	runGit(t, "-C", v.remote, "update-ref", "-d", "refs/heads/main")
	v.rejectsRemote("no branch")

	v.forge(map[string][]byte{format.PolicyFile: newer})
	check(t, v.master.AcceptRemote(v.ck))
	if got := must[*format.Policy](t)(v.master.Policy()).Generation; got != policy.Generation+1 {
		t.Errorf("accepted generation %d, want %d", got, policy.Generation+1)
	}
}

func (v *testVault) rejectsRemote(name string) {
	v.t.Helper()
	before := v.master.State
	err := v.master.AcceptRemote(v.ck)
	if !errors.Is(err, crypto.ErrVerify) && !errors.Is(err, format.ErrFormat) {
		v.t.Errorf("%s: AcceptRemote = %v, want a rejection", name, err)
	}
	if v.master.State != before {
		v.t.Errorf("%s: the accepted version changed", name)
	}
}

// A backup is restored only together with a remote that continues it.
func TestRestoreRejectsRemote(t *testing.T) {
	v := newTestVault(t)
	beforeBackup := v.master.State.Accepted.Commit
	v.insert("a", "work")
	backup := filepath.Join(t.TempDir(), "backup")
	check(t, v.master.Backup(backup))
	accepted, files := v.master.State.Accepted.Commit, v.files()
	commit := func(parent string, replace map[string][]byte) string {
		next := maps.Clone(files)
		maps.Copy(next, replace)
		return must[string](t)(v.master.repo.Commit(parent, next, nil))
	}

	for name, c := range map[string]struct {
		commit string
		want   error
	}{
		"diverged":         {commit(beforeBackup, map[string][]byte{format.PolicyFile: v.sealedPolicy(1, v.sk)}), ErrConflict},
		"policy not newer": {commit(accepted, map[string][]byte{format.PolicyFile: v.sealedPolicy(0, v.sk)}), crypto.ErrVerify},
		"signed by CK":     {commit(accepted, map[string][]byte{format.PolicyFile: v.sealedPolicy(1, v.ck)}), crypto.ErrVerify},
	} {
		v.offer(c.commit)
		dirs := testDirs(t)
		_, err := RestoreVault(dirs, v.remote, filepath.Join(backup, BackupRepo), CKRef{}, v.ck, v.sk, 0, true)
		if !errors.Is(err, c.want) {
			t.Errorf("%s: RestoreVault = %v, want %v", name, err, c.want)
		}
		if _, err := os.Stat(dirs.masterRepo()); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s: the failed restore left a repository behind: %v", name, err)
		}
	}
}
