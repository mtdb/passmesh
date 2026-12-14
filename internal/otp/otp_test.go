package otp

import (
	"encoding/base32"
	"errors"
	"strings"
	"testing"
	"time"
)

// The seeds and codes of RFC 6238, Appendix B.
var (
	seed1   = base32.StdEncoding.EncodeToString([]byte("12345678901234567890"))
	seed256 = base32.StdEncoding.EncodeToString([]byte("12345678901234567890123456789012"))
	seed512 = base32.StdEncoding.EncodeToString([]byte(strings.Repeat("1234567890", 6) + "1234"))
	times   = []int64{59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000}
)

func TestRFCVectors(t *testing.T) {
	for _, test := range []struct {
		value string
		codes []string
	}{
		{"otpauth://totp/x?digits=8&secret=" + seed1,
			[]string{"94287082", "07081804", "14050471", "89005924", "69279037", "65353130"}},
		{"otpauth://totp/x?digits=8&algorithm=SHA256&secret=" + seed256,
			[]string{"46119246", "68084774", "67062674", "91819424", "90698825", "77737706"}},
		{"otpauth://totp/x?digits=8&algorithm=sha512&secret=" + seed512,
			[]string{"90693936", "25091201", "99943326", "93441116", "38618901", "47863826"}},
		{seed1, []string{"287082", "081804", "050471", "005924", "279037", "353130"}},
	} {
		for i, at := range times {
			code, err := Code(test.value, time.Unix(at, 0))
			if err != nil || code != test.codes[i] {
				t.Errorf("Code(%q, %d) = %q, %v, want %q", test.value, at, code, err, test.codes[i])
			}
		}
	}
}

func TestSeedForms(t *testing.T) {
	at := time.Unix(59, 0)
	spaced := strings.ToLower(seed1[:4] + " " + seed1[4:])
	for _, value := range []string{
		spaced,
		seed1 + "====",
		"OTPAUTH://TOTP/Example:someone?issuer=Example&secret=" + seed1,
		"otpauth://totp/x?secret=" + seed1 + "&digits=6&period=30&algorithm=SHA1",
	} {
		if code, err := Code(value, at); err != nil || code != "287082" {
			t.Errorf("Code(%q) = %q, %v, want 287082", value, code, err)
		}
	}
	code, err := Code("otpauth://totp/x?period=60&secret="+seed1, time.Unix(118, 0))
	if err != nil || code != "287082" {
		t.Errorf("period 60 = %q, %v, want the code of counter 1", code, err)
	}
}

func TestRejected(t *testing.T) {
	for _, value := range []string{
		"",
		" ",
		"not base32!",
		"A",
		"otpauth://hotp/x?secret=" + seed1 + "&counter=1",
		"otpauth://totp/x",
		"otpauth://totp/x?secret=",
		"otpauth://totp/x?secret=" + seed1 + "&algorithm=MD5",
		"otpauth://totp/x?secret=" + seed1 + "&digits=5",
		"otpauth://totp/x?secret=" + seed1 + "&digits=9",
		"otpauth://totp/x?secret=" + seed1 + "&digits=six",
		"otpauth://totp/x?secret=" + seed1 + "&period=0",
		"otpauth://totp/x?secret=" + seed1 + "&period=-30",
		"otpauth://%zz/" + seed1,
	} {
		code, err := Code(value, time.Unix(59, 0))
		if !errors.Is(err, ErrInvalid) || code != "" {
			t.Errorf("Code(%q) = %q, %v, want ErrInvalid", value, code, err)
		}
		if err != nil && strings.Contains(err.Error(), seed1) {
			t.Errorf("the error repeats the seed: %v", err)
		}
	}
}
