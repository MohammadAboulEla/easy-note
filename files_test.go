package main

import (
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"testing"

	"github.com/wailsapp/wails/v2/pkg/options"
)

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", path, err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func TestOpenExternalFilesStandaloneAndDedup(t *testing.T) {
	app := &App{dataDir: t.TempDir()}
	dir := t.TempDir()
	notePath := filepath.Join(dir, "hello.md")
	writeFile(t, notePath, "# Hello")

	app.mu.Lock()
	id1 := app.openExternalFiles([]string{notePath}, "")
	app.mu.Unlock()
	if id1 == "" {
		t.Fatal("expected non-empty note id for standalone file")
	}
	if len(app.links.Files) != 1 {
		t.Fatalf("expected 1 standalone file, got %d", len(app.links.Files))
	}

	// Re-opening the same path (including different casing on Windows) must not duplicate.
	altPath := notePath
	if goruntime.GOOS == "windows" {
		altPath = strings.ToUpper(filepath.VolumeName(notePath)) + strings.ToLower(notePath[len(filepath.VolumeName(notePath)):])
	}
	app.mu.Lock()
	id2 := app.openExternalFiles([]string{altPath}, "")
	app.mu.Unlock()
	if !samePath(strings.TrimPrefix(id1, linkPrefix), strings.TrimPrefix(id2, linkPrefix)) {
		t.Fatalf("expected same note id, got %q vs %q", id1, id2)
	}
	if len(app.links.Files) != 1 {
		t.Fatalf("expected no duplicate file link, got %d", len(app.links.Files))
	}
}

func TestOpenExternalFilesInsideLinkedFolder(t *testing.T) {
	app := &App{dataDir: t.TempDir()}
	folder := t.TempDir()
	notePath := filepath.Join(folder, "inside.md")
	writeFile(t, notePath, "# Inside")

	app.links.Folders = []string{folder}
	app.mu.Lock()
	id := app.openExternalFiles([]string{notePath}, "")
	_, notes := app.scanLinks()
	app.mu.Unlock()

	if !samePath(strings.TrimPrefix(id, linkPrefix), notePath) {
		t.Fatalf("expected folder note id for %q, got %q", notePath, id)
	}
	if len(app.links.Files) != 0 {
		t.Fatalf("expected file inside linked folder not to be added to links.Files, got %v", app.links.Files)
	}
	if len(notes) != 1 {
		t.Fatalf("expected 1 scanned note without duplicates, got %d", len(notes))
	}
}

func TestOpenExternalFilesRelativeAndInvalidArgs(t *testing.T) {
	app := &App{dataDir: t.TempDir()}
	dir := t.TempDir()
	relName := "rel.md"
	fullPath := filepath.Join(dir, relName)
	writeFile(t, fullPath, "# Relative")

	app.mu.Lock()
	id := app.openExternalFiles([]string{"--devtools", filepath.Join(dir, "missing.md"), dir, relName}, dir)
	app.mu.Unlock()
	if id == "" {
		t.Fatal("expected valid note id for relative file")
	}
	if !samePath(strings.TrimPrefix(id, linkPrefix), fullPath) {
		t.Fatalf("expected resolved path %q, got %q", fullPath, id)
	}
	if len(app.links.Files) != 1 {
		t.Fatalf("expected only 1 valid file linked, got %d", len(app.links.Files))
	}
}

func TestOnSecondInstanceLaunchQueuesBeforeStartup(t *testing.T) {
	app := &App{dataDir: t.TempDir()}
	dir := t.TempDir()
	notePath := filepath.Join(dir, "queued.md")
	writeFile(t, notePath, "# Queued")

	app.onSecondInstanceLaunch(options.SecondInstanceData{
		Args:             []string{"queued.md"},
		WorkingDirectory: dir,
	})
	if len(app.queuedLaunches) != 1 {
		t.Fatalf("expected 1 queued launch before startup, got %d", len(app.queuedLaunches))
	}
	if len(app.links.Files) != 0 {
		t.Fatalf("expected no files linked before startup, got %d", len(app.links.Files))
	}
}
