package inbox

import (
	"github.com/go-git/go-git/v5"
	"github.com/go-git/go-git/v5/config"
)

func openWriterRepo(url string) (*git.Repository, *git.Remote, func(), error) {
	dir, err := osMkdirTemp()
	if err != nil {
		return nil, nil, func() {}, err
	}
	cleanup := func() { _ = osRemoveAll(dir) }
	repo, err := git.PlainInit(dir, false)
	if err != nil {
		cleanup()
		return nil, nil, func() {}, err
	}
	if _, err = repo.CreateRemote(&config.RemoteConfig{Name: "origin", URLs: []string{url}}); err != nil {
		cleanup()
		return nil, nil, func() {}, err
	}
	remote, err := repo.Remote("origin")
	if err != nil {
		cleanup()
		return nil, nil, func() {}, err
	}
	return repo, remote, cleanup, nil
}
