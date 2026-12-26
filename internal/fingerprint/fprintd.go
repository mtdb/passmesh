package fingerprint

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/godbus/dbus/v5"
)

const (
	fprintName   = "net.reactivated.Fprint"
	fprintError  = fprintName + ".Error."
	managerPath  = dbus.ObjectPath("/net/reactivated/Fprint/Manager")
	managerIface = fprintName + ".Manager"
	deviceIface  = fprintName + ".Device"
	statusSignal = deviceIface + ".VerifyStatus"

	// attempts is how many wrong fingers are accepted before giving up.
	attempts = 3
	// cleanupTimeout limits the calls that give the reader back.
	cleanupTimeout = 2 * time.Second
)

// Fprintd is the fingerprint service of the system.
type Fprintd struct {
	// address replaces the system bus in tests.
	address string
}

// device is the default reader, over one connection.
type device struct {
	conn   *dbus.Conn
	object dbus.BusObject
	// owner is the unique bus name of fprintd. Only root can own its
	// well-known name.
	owner string
	path  dbus.ObjectPath
}

func (f Fprintd) connect() (*dbus.Conn, error) {
	// The default handler may reorder signals.
	ordered := dbus.WithSignalHandler(dbus.NewSequentialSignalHandler())
	if f.address != "" {
		return dbus.Connect(f.address, ordered)
	}
	return dbus.ConnectSystemBus(ordered)
}

func (f Fprintd) open(ctx context.Context) (*device, error) {
	conn, err := f.connect()
	if err != nil {
		return nil, err
	}
	d := &device{conn: conn}
	if err := d.find(ctx); err != nil {
		conn.Close()
		return nil, readerError(err)
	}
	return d, nil
}

// find sets the default reader and the owner of the service.
func (d *device) find(ctx context.Context) error {
	manager := d.conn.Object(fprintName, managerPath)
	if err := manager.CallWithContext(ctx, managerIface+".GetDefaultDevice", 0).Store(&d.path); err != nil {
		return err
	}
	if err := d.conn.BusObject().CallWithContext(ctx, "org.freedesktop.DBus.GetNameOwner", 0, fprintName).Store(&d.owner); err != nil {
		return err
	}
	d.object = d.conn.Object(d.owner, d.path)
	return nil
}

func (d *device) call(ctx context.Context, method string, args ...any) error {
	return readerError(d.object.CallWithContext(ctx, deviceIface+"."+method, 0, args...).Err)
}

// cleanUp calls method even if the request was cancelled. Closing the
// connection also gives the reader back, so an error does not matter.
func (d *device) cleanUp(method string) {
	ctx, cancel := context.WithTimeout(context.Background(), cleanupTimeout)
	defer cancel()
	_ = d.call(ctx, method)
}

// Fingers implements Reader.
func (f Fprintd) Fingers(ctx context.Context, user string) ([]string, error) {
	d, err := f.open(ctx)
	if err != nil {
		return nil, err
	}
	defer d.conn.Close()
	var fingers []string
	if err := d.object.CallWithContext(ctx, deviceIface+".ListEnrolledFingers", 0, user).Store(&fingers); err != nil {
		return nil, readerError(err)
	}
	slices.Sort(fingers)
	return fingers, nil
}

// Verify implements Reader.
func (f Fprintd) Verify(ctx context.Context, user string) error {
	d, err := f.open(ctx)
	if err != nil {
		return err
	}
	defer d.conn.Close()
	if err := d.call(ctx, "Claim", user); err != nil {
		return err
	}
	defer d.cleanUp("Release")
	// Subscribed after the claim, so that no result of an earlier user of the
	// reader is seen.
	if err := d.conn.AddMatchSignalContext(ctx, dbus.WithMatchSender(d.owner),
		dbus.WithMatchObjectPath(d.path), dbus.WithMatchInterface(deviceIface)); err != nil {
		return err
	}
	signals := make(chan *dbus.Signal, 16)
	d.conn.Signal(signals)
	for range attempts {
		matched, err := d.scan(ctx, signals)
		if matched || err != nil {
			return err
		}
	}
	return ErrNoMatch
}

// scan waits for the result of one finger.
func (d *device) scan(ctx context.Context, signals <-chan *dbus.Signal) (matched bool, err error) {
	if err := d.call(ctx, "VerifyStart", "any"); err != nil {
		return false, err
	}
	defer d.cleanUp("VerifyStop")
	for {
		select {
		case signal, ok := <-signals:
			if !ok {
				return false, errors.New("the system bus closed the connection")
			}
			if !d.sent(signal) {
				continue
			}
			if matched, finished, err := result(signal); finished {
				return matched, err
			}
		case <-ctx.Done():
			return false, readerError(ctx.Err())
		}
	}
}

// sent reports whether fprintd itself sent signal about this reader. Any user
// can send a signal straight to this connection, whatever it subscribed to, so
// the sender must be checked here. The bus sets it and it cannot be forged.
func (d *device) sent(signal *dbus.Signal) bool {
	return signal.Sender == d.owner && signal.Path == d.path && signal.Name == statusSignal
}

// result reads a VerifyStatus signal. Only "verify-match" is a match.
func result(signal *dbus.Signal) (matched, finished bool, err error) {
	var status string
	var done bool
	if err := dbus.Store(signal.Body, &status, &done); err != nil {
		return false, true, errors.New("fprintd sent a malformed result")
	}
	switch {
	case status == "verify-match":
		return true, true, nil
	case !done: // for example, the finger must be placed again
		return false, false, nil
	case status == "verify-no-match":
		return false, true, nil
	}
	return false, true, errors.New("the fingerprint reader failed")
}

// readerError translates the errors of fprintd that the user can act on.
func readerError(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return ErrTimeout
	}
	var failure dbus.Error
	if !errors.As(err, &failure) {
		return err
	}
	switch failure.Name {
	case "org.freedesktop.DBus.Error.ServiceUnknown":
		return ErrNoService
	case fprintError + "NoSuchDevice":
		return ErrNoReader
	case fprintError + "PermissionDenied":
		return ErrNotAuthorized
	case fprintError + "NoEnrolledPrints":
		return ErrNoFingers
	case fprintError + "AlreadyInUse":
		return ErrBusy
	}
	return err
}
