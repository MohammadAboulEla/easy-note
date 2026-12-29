package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/wailsapp/wails/v2/pkg/options"
)

func TestOnSecondInstanceLaunchQueuesBeforeStartup(t *testing.T) {
	app := NewApp()
	app.initServices(t.TempDir())
	dir := t.TempDir()
	notePath := filepath.Join(dir, "queued.md")
	if err := os.WriteFile(notePath, []byte("# Queued"), 0o644); err != nil {
		t.Fatalf("write queued.md: %v", err)
	}

	app.onSecondInstanceLaunch(options.SecondInstanceData{
		Args:             []string{"queued.md"},
		WorkingDirectory: dir,
	})
	if len(app.queuedLaunches) != 1 {
		t.Fatalf("expected 1 queued launch before startup, got %d", len(app.queuedLaunches))
	}
	if len(app.session.List()) != 0 {
		t.Fatalf("expected no files opened before startup, got %d", len(app.session.List()))
	}
}
