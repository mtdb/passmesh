// Command passmesh-fingerprint is the helper of fingerprint unlock. passmesh
// runs it as root through pkexec; see "Fingerprint unlock" in
// docs/linux-cli.md.
package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/user"
	"strconv"
	"syscall"

	"passmesh/internal/fingerprint"
)

func main() {
	syscall.Umask(0o077)
	err := run(os.Args[1:])
	if err != nil {
		fmt.Fprintln(os.Stderr, "passmesh-fingerprint:", err)
	}
	os.Exit(fingerprint.ExitCode(err))
}

func run(args []string) error {
	if len(args) != 1 {
		return errors.New("one command is needed")
	}
	caller, err := callingUser(os.Geteuid(), os.Getenv("PKEXEC_UID"))
	if err != nil {
		return err
	}
	// Nothing else may depend on the environment.
	os.Clearenv()
	account, err := user.LookupId(strconv.FormatUint(uint64(caller), 10))
	if err != nil {
		return errors.New("the calling user is not in the user database")
	}
	helper := fingerprint.Helper{
		UID: caller, User: account.Username, Dir: fingerprint.DataDir,
		Reader: fingerprint.Fprintd{}, Sealer: fingerprint.Credentials{},
	}
	return helper.Run(context.Background(), args[0], os.Stdin, os.Stdout)
}

// callingUser returns the user who ran pkexec, which sets PKEXEC_UID itself
// and passes on nothing that the user set.
func callingUser(euid int, pkexecUID string) (uint32, error) {
	if euid != 0 || pkexecUID == "" {
		return 0, errors.New("passmesh runs this helper through pkexec")
	}
	uid, err := strconv.ParseUint(pkexecUID, 10, 32)
	if err != nil {
		return 0, errors.New("PKEXEC_UID is not valid")
	}
	return uint32(uid), nil
}
