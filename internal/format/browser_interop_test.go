package format

import (
	"os"
	"testing"
)

// TestBrowserGeneratedRequest is driven by browser/tests/core.test.mjs. The
// file contains public keys only and is created in a temporary directory.
func TestBrowserGeneratedRequest(t *testing.T) {
	path := os.Getenv("PASSMESH_BROWSER_REQUEST_FILE")
	if path == "" {
		t.Skip("set by browser interoperability test")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParseRequest(data); err != nil {
		t.Fatalf("Go rejected browser-generated request: %v", err)
	}
	if want := os.Getenv("PASSMESH_BROWSER_REQUEST_CODE"); want != "" && RequestCode(data) != want {
		t.Fatalf("browser request code does not match Go: got %q", RequestCode(data))
	}
}
