package inbox

import (
	"github.com/go-git/go-billy/v5/memfs"
	"github.com/go-git/go-git/v5"
	"github.com/go-git/go-git/v5/config"
	"github.com/go-git/go-git/v5/storage/memory"
)

// openWriterRepo creates an in-memory repository. It needs no writable
// directory, which Android does not provide at the default temporary path, and
// it leaves no proposal on disk.
func openWriterRepo(url string) (*git.Repository, *git.Remote, error) {
	repo, err := git.Init(memory.NewStorage(), memfs.New())
	if err != nil {
		return nil, nil, err
	}
	if _, err = repo.CreateRemote(&config.RemoteConfig{Name: "origin", URLs: []string{url}}); err != nil {
		return nil, nil, err
	}
	remote, err := repo.Remote("origin")
	if err != nil {
		return nil, nil, err
	}
	return repo, remote, nil
}
