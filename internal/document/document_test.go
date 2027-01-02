package document

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAtomicWriteFile(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "note.md")

	if err := AtomicWriteFile(target, []byte("first\n")); err != nil {
		t.Fatalf("first atomic write failed: %v", err)
	}
	if err := AtomicWriteFile(target, []byte("second version\n")); err != nil {
		t.Fatalf("second atomic write failed: %v", err)
	}

	got, err := os.ReadFile(target)
	if err != nil {
		t.Fatalf("read target: %v", err)
	}
	if string(got) != "second version\n" {
		t.Fatalf("unexpected contents: %q", string(got))
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("readdir: %v", err)
	}
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".tmp") {
			t.Fatalf("leftover temp file found: %s", e.Name())
		}
	}
}

func TestCRLFAndBOMRoundTrip(t *testing.T) {
	cases := []struct {
		name      string
		initial   []byte
		wantBody  string
		edited    string
		wantFinal []byte
	}{
		{
			name:      "UTF-8 BOM + CRLF",
			initial:   append(append([]byte{}, UTF8BOM...), []byte("line 1\r\nline 2\r\n")...),
			wantBody:  "line 1\nline 2\n",
			edited:    "line 1\nline 2 edited\nline 3\n",
			wantFinal: append(append([]byte{}, UTF8BOM...), []byte("line 1\r\nline 2 edited\r\nline 3\r\n")...),
		},
		{
			name:      "CRLF without BOM",
			initial:   []byte("alpha\r\nbeta\r\n"),
			wantBody:  "alpha\nbeta\n",
			edited:    "alpha\ngamma\n",
			wantFinal: []byte("alpha\r\ngamma\r\n"),
		},
		{
			name:      "UTF-8 BOM + LF",
			initial:   append(append([]byte{}, UTF8BOM...), []byte("one\ntwo\n")...),
			wantBody:  "one\ntwo\n",
			edited:    "one\nthree\n",
			wantFinal: append(append([]byte{}, UTF8BOM...), []byte("one\nthree\n")...),
		},
		{
			name:      "Plain LF",
			initial:   []byte("plain\ntext\n"),
			wantBody:  "plain\ntext\n",
			edited:    "plain\nupdated\n",
			wantFinal: []byte("plain\nupdated\n"),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := NewStore()
			p := filepath.Join(t.TempDir(), "sample.md")
			if err := os.WriteFile(p, tc.initial, 0o644); err != nil {
				t.Fatalf("seed file: %v", err)
			}

			body, meta, _, err := store.Read(p, false)
			if err != nil {
				t.Fatalf("Read: %v", err)
			}
			if body != tc.wantBody {
				t.Fatalf("decoded body = %q, want %q", body, tc.wantBody)
			}

			if _, _, err := store.Write(p, tc.edited, meta.Hash, false); err != nil {
				t.Fatalf("Write: %v", err)
			}

			raw, err := os.ReadFile(p)
			if err != nil {
				t.Fatalf("read back: %v", err)
			}
			if !bytes.Equal(raw, tc.wantFinal) {
				t.Fatalf("disk bytes = %q, want %q", raw, tc.wantFinal)
			}
		})
	}
}

func TestInvalidUTF8Refused(t *testing.T) {
	p := filepath.Join(t.TempDir(), "binary.md")
	original := []byte{0xFF, 0xFE, 0x48, 0x00, 0x69, 0x00}
	if err := os.WriteFile(p, original, 0o644); err != nil {
		t.Fatalf("seed binary file: %v", err)
	}

	if _, _, _, err := ReadFile(p); !errors.Is(err, ErrInvalidUTF8) {
		t.Fatalf("expected ErrInvalidUTF8, got %v", err)
	}
	after, _ := os.ReadFile(p)
	if !bytes.Equal(after, original) {
		t.Fatalf("file was modified despite rejection")
	}
}

func TestConflictDetectionAndResolution(t *testing.T) {
	store := NewStore()
	p := filepath.Join(t.TempDir(), "conflict.md")
	if err := os.WriteFile(p, []byte("v1\n"), 0o644); err != nil {
		t.Fatalf("seed: %v", err)
	}

	_, meta, _, err := store.Read(p, true)
	if err != nil || meta.Hash == "" {
		t.Fatalf("Read: meta=%+v err=%v", meta, err)
	}

	// External modification on disk.
	if err := os.WriteFile(p, []byte("external edit\n"), 0o644); err != nil {
		t.Fatalf("external write: %v", err)
	}

	// Non-refreshing background read must not clobber conflict detection.
	if _, _, _, err := store.Read(p, false); err != nil {
		t.Fatalf("background read: %v", err)
	}

	if _, _, err := store.Write(p, "local edit\n", meta.Hash, false); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected ErrConflict, got %v", err)
	}
	got, _ := os.ReadFile(p)
	if string(got) != "external edit\n" {
		t.Fatalf("external edit was overwritten: %q", string(got))
	}

	// Reload refreshes hash, allowing normal save.
	reloadedBody, reloadedMeta, _, err := store.Read(p, true)
	if err != nil || reloadedBody != "external edit\n" {
		t.Fatalf("Reload: body=%q err=%v", reloadedBody, err)
	}
	_, savedHash, err := store.Write(p, "merged edit\n", reloadedMeta.Hash, false)
	if err != nil {
		t.Fatalf("Write after reload: %v", err)
	}

	// External edit again -> force overwrite.
	if err := os.WriteFile(p, []byte("external 2\n"), 0o644); err != nil {
		t.Fatalf("external write 2: %v", err)
	}
	_, forcedHash, err := store.Write(p, "forced local\n", savedHash, true)
	if err != nil {
		t.Fatalf("Force Write: %v", err)
	}
	if _, _, err := store.Write(p, "follow up\n", forcedHash, false); err != nil {
		t.Fatalf("follow-up Write: %v", err)
	}
}

func TestSanitizeFilenameReservedAndLength(t *testing.T) {
	if got := SanitizeFilename("CON"); got != "CON_" {
		t.Fatalf("SanitizeFilename(CON) = %q, want CON_", got)
	}
	if got := SanitizeFilename("nul.txt"); got != "nul.txt_" {
		t.Fatalf("SanitizeFilename(nul.txt) = %q, want nul.txt_", got)
	}
	long := strings.Repeat("a", 300)
	if got := len([]rune(SanitizeFilename(long))); got != maxFilenameRunes {
		t.Fatalf("SanitizeFilename(long) len = %d, want %d", got, maxFilenameRunes)
	}
}
