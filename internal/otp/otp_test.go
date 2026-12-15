package otp

import (
	"encoding/json/v2"
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

// vectors is testdata/otp/vectors.json, which every client must pass. Its
// codes include those of RFC 6238, Appendix B.
type vectors struct {
	Codes []struct {
		Value string `json:"value"`
		Time  int64  `json:"time"`
		Code  string `json:"code"`
	} `json:"codes"`
	Rejected []string `json:"rejected"`
}

// seed is the RFC 6238 SHA-1 seed, which the rejected values contain.
const seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"

func readVectors(t *testing.T) vectors {
	t.Helper()
	data, err := os.ReadFile("../../testdata/otp/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v vectors
	if err := json.Unmarshal(data, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Codes) == 0 || len(v.Rejected) == 0 {
		t.Fatal("the vectors are empty")
	}
	return v
}

func TestVectors(t *testing.T) {
	for _, c := range readVectors(t).Codes {
		code, err := Code(c.Value, time.Unix(c.Time, 0))
		if err != nil || code != c.Code {
			t.Errorf("Code(%q, %d) = %q, %v, want %q", c.Value, c.Time, code, err, c.Code)
		}
	}
}

func TestPeriod(t *testing.T) {
	for value, want := range map[string]int64{
		"JBSWY3DPEHPK3PXP": 30,
		"otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&period=60": 60,
	} {
		if got, err := Period(value); got != want || err != nil {
			t.Errorf("Period(%q) = %d, %v, want %d", value, got, err, want)
		}
	}
	if _, err := Period("not base32!"); !errors.Is(err, ErrInvalid) {
		t.Errorf("Period of an invalid value: %v", err)
	}
}

func TestRejected(t *testing.T) {
	for _, value := range readVectors(t).Rejected {
		code, err := Code(value, time.Unix(59, 0))
		if !errors.Is(err, ErrInvalid) || code != "" {
			t.Errorf("Code(%q) = %q, %v, want ErrInvalid", value, code, err)
		}
		if err != nil && strings.Contains(err.Error(), seed) {
			t.Errorf("the error repeats the seed: %v", err)
		}
	}
}
