package worktreefile

import (
	"os"
	"path/filepath"
	"testing"
)

func TestReadRejectsSymlinkParentTraversalAndSpecialFile(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, ".ssh", "subdir"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".ssh", "secret"), []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(".ssh/subdir", filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"link/../secret", "link/../../.ssh/secret", ".ssh/secret"} {
		if value, err := Read(root, path, 1024); err == nil {
			t.Fatalf("policy bypass for %s: %q", path, value)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "safe.txt"), []byte("literal"), 0600); err != nil {
		t.Fatal(err)
	}
	if value, err := Read(root, "./safe.txt", 1024); err != nil || string(value) != "literal" {
		t.Fatalf("safe read: %q %v", value, err)
	}
}
