package keys

import (
	"errors"
	"fmt"
	"time"

	"github.com/godbus/dbus/v5"
)

const (
	serviceName    = "org.freedesktop.secrets"
	servicePath    = dbus.ObjectPath("/org/freedesktop/secrets")
	defaultPath    = dbus.ObjectPath("/org/freedesktop/secrets/aliases/default")
	serviceIface   = "org.freedesktop.Secret.Service"
	promptIface    = "org.freedesktop.Secret.Prompt"
	callTimeout    = 5 * time.Second
	promptTimeout  = 2 * time.Minute
	noPrompt       = dbus.ObjectPath("/")
	attributeName  = "passmesh-key"
	secretMimeType = "application/octet-stream"
)

// SecretService keeps values in the desktop's Secret Service, such as GNOME
// Keyring, KWallet or KeePassXC, which opens when the user logs in.
type SecretService struct{}

type secret struct {
	Session     dbus.ObjectPath
	Parameters  []byte
	Value       []byte
	ContentType string
}

type service struct {
	conn    *dbus.Conn
	session dbus.ObjectPath
}

// connect opens a session with the service. With start false, it does not
// start a service that is not running.
func connect(start bool) (*service, error) {
	conn, err := dbus.ConnectSessionBus()
	if err != nil {
		return nil, fmt.Errorf("%w: no session bus", ErrUnavailable)
	}
	s := &service{conn: conn}
	var running bool
	if err := s.call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus.NameHasOwner",
		[]any{&running}, serviceName); err != nil {
		conn.Close()
		return nil, err
	}
	if !running && !start {
		conn.Close()
		return nil, fmt.Errorf("%w: the Secret Service is not running", ErrLocked)
	}
	// The value crosses only the user's own session bus, which the "plain"
	// algorithm relies on.
	var output dbus.Variant
	if err := s.service("OpenSession", []any{&output, &s.session}, "plain", dbus.MakeVariant("")); err != nil {
		conn.Close()
		return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	return s, nil
}

func (s *service) close() { s.conn.Close() }

func (s *service) call(name string, path dbus.ObjectPath, method string, results []any, args ...any) error {
	done := s.conn.Object(name, path).Go(method, 0, make(chan *dbus.Call, 1), args...)
	select {
	case call := <-done.Done:
		if call.Err != nil {
			return fmt.Errorf("secret service: %w", call.Err)
		}
		return call.Store(results...)
	case <-time.After(callTimeout):
		return errors.New("secret service: no answer")
	}
}

func (s *service) service(method string, results []any, args ...any) error {
	return s.call(serviceName, servicePath, serviceIface+"."+method, results, args...)
}

// prompt shows the service's own dialog and waits for the user.
func (s *service) prompt(path dbus.ObjectPath) (dbus.Variant, error) {
	if path == noPrompt {
		return dbus.Variant{}, nil
	}
	if err := s.conn.AddMatchSignal(dbus.WithMatchObjectPath(path), dbus.WithMatchInterface(promptIface)); err != nil {
		return dbus.Variant{}, err
	}
	signals := make(chan *dbus.Signal, 4)
	s.conn.Signal(signals)
	defer s.conn.RemoveSignal(signals)
	if err := s.call(serviceName, path, promptIface+".Prompt", nil, ""); err != nil {
		return dbus.Variant{}, err
	}
	return waitForPrompt(signals, path, time.After(promptTimeout))
}

// waitForPrompt returns the result of the dialog at path. It ignores signals
// about anything else.
func waitForPrompt(signals <-chan *dbus.Signal, path dbus.ObjectPath, timeout <-chan time.Time) (dbus.Variant, error) {
	for {
		select {
		case signal, ok := <-signals:
			if !ok {
				return dbus.Variant{}, ErrLocked
			}
			if signal.Path == path && signal.Name == promptIface+".Completed" {
				return promptResult(signal)
			}
		case <-timeout:
			return dbus.Variant{}, ErrLocked
		}
	}
}

// promptResult reads a Completed signal. A dismissed dialog leaves the keyring
// locked.
func promptResult(completed *dbus.Signal) (dbus.Variant, error) {
	var dismissed bool
	var result dbus.Variant
	if err := dbus.Store(completed.Body, &dismissed, &result); err != nil {
		return dbus.Variant{}, err
	}
	if dismissed {
		return dbus.Variant{}, ErrLocked
	}
	return result, nil
}

// unlock asks the user to unlock a collection or an item.
func (s *service) unlock(path dbus.ObjectPath) error {
	var unlocked []dbus.ObjectPath
	var prompt dbus.ObjectPath
	if err := s.service("Unlock", []any{&unlocked, &prompt}, []dbus.ObjectPath{path}); err != nil {
		return err
	}
	_, err := s.prompt(prompt)
	return err
}

func attributes(name string) map[string]string { return map[string]string{attributeName: name} }

// Available reports whether a Secret Service with a default collection can be
// used, starting it if needed.
func (SecretService) Available() bool {
	s, err := connect(true)
	if err != nil {
		return false
	}
	defer s.close()
	var collection dbus.ObjectPath
	err = s.service("ReadAlias", []any{&collection}, "default")
	return err == nil && collection != noPrompt
}

// Put stores value under name, replacing an earlier value.
func (SecretService) Put(name string, value []byte) error {
	s, err := connect(true)
	if err != nil {
		return err
	}
	defer s.close()
	if err := s.unlock(defaultPath); err != nil {
		return err
	}
	properties := map[string]dbus.Variant{
		"org.freedesktop.Secret.Item.Label":      dbus.MakeVariant("passmesh catalog key"),
		"org.freedesktop.Secret.Item.Attributes": dbus.MakeVariant(attributes(name)),
	}
	var item, prompt dbus.ObjectPath
	err = s.call(serviceName, defaultPath, "org.freedesktop.Secret.Collection.CreateItem", []any{&item, &prompt},
		properties, secret{s.session, []byte{}, value, secretMimeType}, true)
	if err != nil {
		return err
	}
	_, err = s.prompt(prompt)
	return err
}

// Get returns the value stored under name. If the keyring is locked, it asks
// the user to unlock it when prompt is true and returns ErrLocked otherwise.
func (SecretService) Get(name string, prompt bool) ([]byte, error) {
	s, err := connect(prompt)
	if err != nil {
		return nil, err
	}
	defer s.close()
	item, err := s.findItem(name, prompt)
	if err != nil {
		return nil, err
	}
	var value secret
	if err := s.call(serviceName, item, "org.freedesktop.Secret.Item.GetSecret", []any{&value}, s.session); err != nil {
		return nil, err
	}
	return value.Value, nil
}

// findItem returns the unlocked item stored under name. It unlocks a locked
// one only when prompt is true.
func (s *service) findItem(name string, prompt bool) (dbus.ObjectPath, error) {
	var unlocked, locked []dbus.ObjectPath
	if err := s.service("SearchItems", []any{&unlocked, &locked}, attributes(name)); err != nil {
		return "", err
	}
	if len(unlocked) > 0 {
		return unlocked[0], nil
	}
	if len(locked) == 0 {
		return "", ErrNotStored
	}
	if !prompt {
		return "", ErrLocked
	}
	return locked[0], s.unlock(locked[0])
}
