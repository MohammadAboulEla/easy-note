package main

import (
	"encoding/json"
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

func TestAppVersionMatchesWailsJSON(t *testing.T) {
	raw, err := os.ReadFile("wails.json")
	if err != nil {
		t.Fatalf("read wails.json: %v", err)
	}
	var cfg struct {
		Info struct {
			ProductVersion string `json:"productVersion"`
		} `json:"info"`
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatalf("parse wails.json: %v", err)
	}
	got := NewApp().AppVersion()
	if got.Version != cfg.Info.ProductVersion {
		t.Fatalf("AppVersion().Version = %q, want %q", got.Version, cfg.Info.ProductVersion)
	}
	if got.Version != "1.2.0" {
		t.Fatalf("AppVersion().Version = %q, want 1.2.0", got.Version)
	}
}
