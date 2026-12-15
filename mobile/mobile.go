// Package mobile is the reader core of the Android app, bound for Kotlin with
// gomobile. It reuses the CLI's format and verification code and has no way to
// publish. Its API uses only types that gomobile can bind: strings, byte
// slices, integers, errors and pointers to structs of these.
package mobile

import (
	"time"

	"passmesh/internal/otp"
)

// OneTimeCode is the current code of an otp field.
type OneTimeCode struct {
	Code string
	// SecondsLeft is how long the code stays valid.
	SecondsLeft int64
}

// CurrentCode returns the code of an otp field's value at Unix time now. An
// error never repeats the value.
func CurrentCode(value []byte, now int64) (*OneTimeCode, error) {
	text := string(value)
	code, err := otp.Code(text, time.Unix(now, 0))
	if err != nil {
		return nil, err
	}
	period, err := otp.Period(text)
	if err != nil {
		return nil, err
	}
	return &OneTimeCode{Code: code, SecondsLeft: period - now%period}, nil
}
