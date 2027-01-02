package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"

	"memo/internal/updater"
)

func installDir() string {
	exe, err := os.Executable()
	if err != nil {
		return "."
	}
	return filepath.Dir(exe)
}

func (a *App) initUpdater(ctx context.Context) {
	exeDir := installDir()
	updater.CleanupOldFiles(exeDir)

	mgr := updater.New(
		appVersion,
		exeDir,
		func(name string, data any) { runtime.EventsEmit(ctx, name, data) },
		a.settings.Update,
		a.settings.SetUpdateMeta,
	)

	a.mu.Lock()
	updatedFrom := a.updatedFrom
	a.updater = mgr
	a.updateStop = make(chan struct{})
	stop := a.updateStop
	a.mu.Unlock()

	if updatedFrom != "" {
		mgr.SetUpdatedFrom(updatedFrom)
	}
	if uerr := updater.ReadAndClearUpdateError(exeDir); uerr != "" {
		runtime.LogError(ctx, "updater: "+uerr)
		mgr.SetStartupError(uerr)
	}
	go a.updateLoop(ctx, stop)
}

func (a *App) updateLoop(ctx context.Context, stop <-chan struct{}) {
	initial := time.NewTimer(5 * time.Second)
	defer initial.Stop()
	select {
	case <-stop:
		return
	case <-ctx.Done():
		return
	case <-initial.C:
	}

	runSilentCheck := func() {
		a.mu.Lock()
		mgr := a.updater
		a.mu.Unlock()
		if mgr == nil || a.settings == nil {
			return
		}
		if !a.settings.Update().AutoCheck {
			return
		}
		cctx, cancel := context.WithTimeout(ctx, 25*time.Second)
		_, _ = mgr.Check(cctx, false)
		cancel()
	}

	runSilentCheck()

	ticker := time.NewTicker(12 * time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case <-ctx.Done():
			return
		case <-ticker.C:
			runSilentCheck()
		}
	}
}

// GetUpdateStatus returns the current auto-update status snapshot.
func (a *App) GetUpdateStatus() updater.Status {
	a.mu.Lock()
	mgr := a.updater
	a.mu.Unlock()
	if mgr == nil {
		return updater.Status{
			State:          updater.StateIdle,
			CurrentVersion: appVersion,
			ReleaseURL:     updater.DefaultReleasesPageURL,
		}
	}
	return mgr.Status()
}

// CheckForUpdates checks GitHub Releases for a newer stable EasyNote version.
func (a *App) CheckForUpdates(manual bool) (updater.Status, error) {
	a.mu.Lock()
	mgr := a.updater
	ctx := a.ctx
	a.mu.Unlock()
	if mgr == nil || ctx == nil {
		return a.GetUpdateStatus(), errors.New("updater not initialized")
	}
	cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	return mgr.Check(cctx, manual)
}

// DownloadUpdate downloads, verifies, and stages the available update archive.
func (a *App) DownloadUpdate() error {
	a.mu.Lock()
	mgr := a.updater
	ctx := a.ctx
	a.mu.Unlock()
	if mgr == nil || ctx == nil {
		return errors.New("updater not initialized")
	}
	return mgr.Download(ctx)
}

// CancelUpdateDownload cancels an in-progress update download.
func (a *App) CancelUpdateDownload() {
	a.mu.Lock()
	mgr := a.updater
	a.mu.Unlock()
	if mgr != nil {
		mgr.CancelDownload()
	}
}

// InstallUpdate launches the isolated self-updater helper and exits EasyNote cleanly.
func (a *App) InstallUpdate() error {
	a.mu.Lock()
	mgr := a.updater
	a.mu.Unlock()
	if mgr == nil {
		return errors.New("updater not initialized")
	}
	helperExe, args, err := mgr.PrepareApply()
	if err != nil {
		return err
	}
	if err := updater.LaunchHelper(helperExe, args); err != nil {
		_ = os.Remove(helperExe)
		mgr.FailApply(err)
		return err
	}
	go func() {
		time.Sleep(150 * time.Millisecond)
		a.ConfirmQuit()
	}()
	return nil
}

// SkipUpdateVersion persists a skipped version so silent checks do not re-notify for it.
func (a *App) SkipUpdateVersion(version string) {
	clean := strings.TrimPrefix(strings.TrimSpace(version), "v")
	if a.settings != nil {
		a.settings.SetSkippedVersion(clean)
	}
	a.mu.Lock()
	mgr := a.updater
	a.mu.Unlock()
	if mgr != nil {
		mgr.MarkSkipped(clean)
	}
}

// OpenReleasePage opens the GitHub release page in the user's default browser.
func (a *App) OpenReleasePage(rawURL string) {
	target := updater.DefaultReleasesPageURL
	trimmed := strings.TrimSpace(rawURL)
	if strings.HasPrefix(trimmed, "https://github.com/MohammadAboulEla/easy-note/releases") {
		target = trimmed
	}
	a.mu.Lock()
	ctx := a.ctx
	a.mu.Unlock()
	if ctx != nil {
		runtime.BrowserOpenURL(ctx, target)
	}
}
