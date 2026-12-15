package mobile

import (
	"encoding/json/v2"
	"os"
	"testing"
)

// TestOneTimeCodes is test A4 of docs/android.md: every shared vector gives
// its code or is rejected.
func TestOneTimeCodes(t *testing.T) {
	data, err := os.ReadFile("../testdata/otp/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Codes []struct {
			Value string `json:"value"`
			Time  int64  `json:"time"`
			Code  string `json:"code"`
		} `json:"codes"`
		Rejected []string `json:"rejected"`
	}
	if err := json.Unmarshal(data, &vectors); err != nil {
		t.Fatal(err)
	}
	for _, c := range vectors.Codes {
		got, err := CurrentCode([]byte(c.Value), c.Time)
		if err != nil || got.Code != c.Code {
			t.Errorf("CurrentCode(%q, %d) = %+v, %v, want %q", c.Value, c.Time, got, err, c.Code)
		}
	}
	for _, value := range vectors.Rejected {
		if got, err := CurrentCode([]byte(value), 59); err == nil {
			t.Errorf("CurrentCode(%q) = %+v, want an error", value, got)
		}
	}
}

func TestSecondsLeft(t *testing.T) {
	for now, want := range map[int64]int64{0: 30, 29: 1, 30: 30, 59: 1} {
		got, err := CurrentCode([]byte("JBSWY3DPEHPK3PXP"), now)
		if err != nil || got.SecondsLeft != want {
			t.Errorf("at %d: %+v, %v, want %d seconds left", now, got, err, want)
		}
	}
}
