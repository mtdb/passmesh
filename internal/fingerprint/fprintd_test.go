package fingerprint

import (
	"bufio"
	"context"
	"errors"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
)

const testDevice = dbus.ObjectPath("/net/reactivated/Fprint/Device/0")

// privateBus starts a bus for this test only and returns its address.
func privateBus(t *testing.T) string {
	t.Helper()
	cmd := exec.Command("dbus-daemon", "--session", "--nofork", "--print-address")
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Skipf("no dbus-daemon: %v", err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	address, err := bufio.NewReader(out).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(address)
}

func connectTo(t *testing.T, address string) *dbus.Conn {
	t.Helper()
	conn, err := dbus.Connect(address)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return conn
}

// fakeFprintd sends the results in scans, one list for each VerifyStart.
type fakeFprintd struct {
	t    *testing.T
	conn *dbus.Conn

	mu      sync.Mutex // guards the fields below
	fingers []string
	scans   [][]status
	// intruder sends a match from another connection at each VerifyStart.
	intruder *dbus.Conn
	claimed  string
	client   string
	released bool
}

type status struct {
	text string
	done bool
}

func startFprintd(t *testing.T, address string) *fakeFprintd {
	t.Helper()
	f := &fakeFprintd{t: t, conn: connectTo(t, address), fingers: []string{"right-thumb", "left-index-finger"}}
	for path, iface := range map[dbus.ObjectPath]string{managerPath: managerIface, testDevice: deviceIface} {
		if err := f.conn.Export(f, path, iface); err != nil {
			t.Fatal(err)
		}
	}
	if reply, err := f.conn.RequestName(fprintName, dbus.NameFlagDoNotQueue); err != nil || reply != dbus.RequestNameReplyPrimaryOwner {
		t.Fatalf("RequestName = %v, %v", reply, err)
	}
	return f
}

func (f *fakeFprintd) GetDefaultDevice() (dbus.ObjectPath, *dbus.Error) { return testDevice, nil }

func (f *fakeFprintd) ListEnrolledFingers(string) ([]string, *dbus.Error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.fingers) == 0 {
		return nil, dbus.NewError(fprintError+"NoEnrolledPrints", nil)
	}
	return f.fingers, nil
}

func (f *fakeFprintd) Claim(user string, sender dbus.Sender) *dbus.Error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.claimed != "" {
		return dbus.NewError(fprintError+"AlreadyInUse", nil)
	}
	f.claimed, f.client = user, string(sender)
	return nil
}

func (f *fakeFprintd) Release() *dbus.Error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.released = true
	return nil
}

func (f *fakeFprintd) VerifyStart(string) *dbus.Error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.intruder != nil {
		send(f.t, f.intruder, f.client, status{"verify-match", true})
	}
	if len(f.scans) == 0 {
		return nil
	}
	for _, s := range f.scans[0] {
		send(f.t, f.conn, "", s)
	}
	f.scans = f.scans[1:]
	return nil
}

func (f *fakeFprintd) VerifyStop() *dbus.Error { return nil }

// set changes the service while it is running.
func (f *fakeFprintd) set(change func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	change()
}

// send emits a VerifyStatus signal, to everyone or straight to one connection.
func send(t *testing.T, conn *dbus.Conn, to string, s status) {
	message := &dbus.Message{Type: dbus.TypeSignal, Body: []any{s.text, s.done}, Headers: map[dbus.HeaderField]dbus.Variant{
		dbus.FieldPath: dbus.MakeVariant(testDevice), dbus.FieldInterface: dbus.MakeVariant(deviceIface),
		dbus.FieldMember:    dbus.MakeVariant("VerifyStatus"),
		dbus.FieldSignature: dbus.MakeVariant(dbus.SignatureOf(s.text, s.done)),
	}}
	if to != "" {
		message.Headers[dbus.FieldDestination] = dbus.MakeVariant(to)
	}
	if call := conn.Send(message, nil); call != nil && call.Err != nil {
		t.Errorf("send: %v", call.Err)
	}
}

func TestFprintdVerify(t *testing.T) {
	match, noMatch, again := status{"verify-match", true}, status{"verify-no-match", true}, status{"verify-retry-scan", false}
	for name, c := range map[string]struct {
		scans [][]status
		ok    bool
		want  error
	}{
		"match":                {[][]status{{match}}, true, nil},
		"placed again":         {[][]status{{again, again, match}}, true, nil},
		"second finger":        {[][]status{{noMatch}, {match}}, true, nil},
		"three wrong fingers":  {[][]status{{noMatch}, {noMatch}, {noMatch}, {match}}, false, ErrNoMatch},
		"reader failed":        {[][]status{{{"verify-unknown-error", true}}, {match}}, false, nil},
		"reader disconnected":  {[][]status{{{"verify-disconnected", true}}}, false, nil},
		"unknown final result": {[][]status{{{"verify-match-maybe", true}}}, false, nil},
	} {
		t.Run(name, func(t *testing.T) {
			address := privateBus(t)
			service := startFprintd(t, address)
			service.set(func() { service.scans = c.scans })
			err := Fprintd{address: address}.Verify(t.Context(), "alice")
			if (err == nil) != c.ok || c.want != nil && !errors.Is(err, c.want) {
				t.Errorf("Verify = %v", err)
			}
			service.mu.Lock()
			defer service.mu.Unlock()
			if service.claimed != "alice" || !service.released {
				t.Errorf("claimed for %q, released %v", service.claimed, service.released)
			}
		})
	}
}

// Another user's program sends a match straight to the helper. The bus passes
// it on, because a direct signal needs no subscription.
func TestFprintdIgnoresForgedMatch(t *testing.T) {
	address := privateBus(t)
	service := startFprintd(t, address)
	intruder := connectTo(t, address)
	service.set(func() { service.intruder = intruder })
	ctx, cancel := context.WithTimeout(t.Context(), 500*time.Millisecond)
	defer cancel()
	if err := (Fprintd{address: address}).Verify(ctx, "alice"); !errors.Is(err, ErrTimeout) {
		t.Errorf("Verify = %v, want %v", err, ErrTimeout)
	}
}

func TestFprintdErrors(t *testing.T) {
	address := privateBus(t)
	reader := Fprintd{address: address}
	if err := reader.Verify(t.Context(), "alice"); !errors.Is(err, ErrNoService) {
		t.Errorf("no service: %v", err)
	}
	service := startFprintd(t, address)
	if got, err := reader.Fingers(t.Context(), "alice"); err != nil || strings.Join(got, " ") != "left-index-finger right-thumb" {
		t.Errorf("Fingers = %q, %v", got, err)
	}
	service.set(func() { service.fingers = nil })
	if _, err := reader.Fingers(t.Context(), "alice"); !errors.Is(err, ErrNoFingers) {
		t.Errorf("no fingers: %v", err)
	}
	service.set(func() { service.claimed = "bob" })
	if err := reader.Verify(t.Context(), "alice"); !errors.Is(err, ErrBusy) {
		t.Errorf("claimed reader: %v", err)
	}
}
