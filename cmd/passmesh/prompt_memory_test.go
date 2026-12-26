package main

import (
	"errors"
	"io"
	"testing"
)

type trackedSecrets struct {
	values [][]byte
	index  int
	errAt  int
}

func (p *trackedSecrets) secret(string) ([]byte, error) {
	if p.index == p.errAt {
		p.index++
		return nil, errors.New("prompt failed")
	}
	value := p.values[p.index]
	p.index++
	return value, nil
}

func (p *trackedSecrets) secretUntil(label string, _ <-chan bool) ([]byte, error) {
	return p.secret(label)
}

func (*trackedSecrets) line(string) (string, error) { return "", nil }

func TestNewPassphraseClearsRejectedAttempt(t *testing.T) {
	first, second := []byte("first"), []byte("different")
	accepted, repeated := []byte("accepted"), []byte("accepted")
	prompt := &trackedSecrets{values: [][]byte{first, second, accepted, repeated}, errAt: -1}
	a := &app{prompt: prompt, out: io.Discard, err: io.Discard}

	got, err := a.newPassphrase("secret key")
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "accepted" {
		t.Fatalf("got %q", got)
	}
	for _, value := range [][]byte{first, second, repeated} {
		for _, b := range value {
			if b != 0 {
				t.Fatal("rejected or confirmation buffer was not cleared")
			}
		}
	}
	clear(got)
}

func TestNewPassphraseClearsFirstOnPromptError(t *testing.T) {
	first := []byte("first")
	prompt := &trackedSecrets{values: [][]byte{first}, errAt: 1}
	a := &app{prompt: prompt, out: io.Discard, err: io.Discard}

	if _, err := a.newPassphrase("secret key"); err == nil {
		t.Fatal("expected prompt error")
	}
	for _, b := range first {
		if b != 0 {
			t.Fatal("first passphrase buffer was not cleared")
		}
	}
}

func TestAskPasswordClearsBothBuffersOnMismatch(t *testing.T) {
	first, second := []byte("first"), []byte("different")
	prompt := &trackedSecrets{values: [][]byte{first, second}, errAt: -1}
	a := &app{prompt: prompt, out: io.Discard, err: io.Discard}

	if _, err := a.askPassword(false); err == nil {
		t.Fatal("expected mismatch error")
	}
	for _, value := range [][]byte{first, second} {
		for _, b := range value {
			if b != 0 {
				t.Fatal("password buffer was not cleared")
			}
		}
	}
}
