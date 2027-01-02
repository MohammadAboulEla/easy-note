package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/runtime"

	"memo/internal/ai"
	"memo/internal/document"
	"memo/internal/session"
	"memo/internal/settings"
	"memo/internal/updater"
	"memo/internal/vault"
)

type secondInstanceLaunch struct {
	args []string
	wd   string
}

//go:embed wails.json
var wailsConfigJSON []byte

const appBuild = "242"

// overrideVersion can be injected at build time via -ldflags "-X main.overrideVersion=x.y.z"
// for temporary test builds without modifying wails.json.
var overrideVersion string

var appVersion = readAppVersion()

// readAppVersion parses info.productVersion from the embedded wails.json so
// the About dialog and Windows executable metadata share one source of truth.
func readAppVersion() string {
	if v := strings.TrimSpace(overrideVersion); v != "" {
		return strings.TrimPrefix(v, "v")
	}
	var cfg struct {
		Info struct {
			ProductVersion string `json:"productVersion"`
		} `json:"info"`
	}
	if err := json.Unmarshal(wailsConfigJSON, &cfg); err == nil && cfg.Info.ProductVersion != "" {
		return cfg.Info.ProductVersion
	}
	return "0.0.0"
}

// VersionInfo is returned to the frontend for display (e.g. the About dialog).
type VersionInfo struct {
	Version string `json:"version"`
	Build   string `json:"build"`
}

// App is the thin Wails-bound backend struct. All business logic lives under
// internal/{document,vault,session,ai,settings}.
type App struct {
	ctx context.Context
	mu  sync.Mutex

	dataDir  string
	docs     *document.Store
	settings *settings.Store
	session  *session.Manager
	vault    *vault.Service
	watcher  *vault.Watcher
	ai       *ai.Client
	updater  *updater.Manager

	updatedFrom    string
	updateStop     chan struct{}
	updateStopOnce sync.Once
	started        bool
	allowQuit      bool
	lastCloseAt    time.Time
	closeAcked     bool
	pendingNoteID  string
	queuedLaunches []secondInstanceLaunch
}

// NewApp creates a new App instance with initialized internal services.
func NewApp() *App {
	a := &App{}
	a.initServices("")
	return a
}

func (a *App) initServices(dataDir string) {
	a.dataDir = dataDir
	a.docs = document.NewStore()
	a.settings = settings.NewStore(dataDir)
	a.session = session.NewManager()
	a.vault = vault.NewService(dataDir, a.docs, a.settings, a.session)
	a.ai = ai.NewClient(dataDir)
	a.watcher = vault.NewWatcher(a.docs, a.onWatchEvent)
}

func appDataDir() string {
	base, err := os.UserConfigDir()
	if err != nil || base == "" {
		base, _ = os.UserHomeDir()
	}
	dir := filepath.Join(base, "EasyNote")
	_ = os.MkdirAll(dir, 0o755)
	return dir
}

func (a *App) onWatchEvent(ev vault.WatchEvent) {
	a.mu.Lock()
	ctx := a.ctx
	a.mu.Unlock()
	if ctx == nil {
		return
	}
	switch ev.Kind {
	case "tree":
		runtime.EventsEmit(ctx, "vault:tree-changed")
	case "modified":
		runtime.EventsEmit(ctx, "vault:file-changed", ev.ID)
	}
}

func (a *App) syncWatcher() {
	if a.watcher == nil || a.settings == nil {
		return
	}
	_ = a.watcher.SetRoot(a.settings.VaultPath())
}

// startup initializes per-user storage, migrates legacy state, opens CLI files,
// and starts watching the vault with fsnotify.
func (a *App) startup(ctx context.Context) {
	dataDir := appDataDir()
	_, wsErr := os.Stat(filepath.Join(dataDir, "workspace.json"))
	_, linksErr := os.Stat(filepath.Join(dataDir, "links.json"))
	_, settingsErr := os.Stat(filepath.Join(dataDir, "settings.json"))

	a.mu.Lock()
	a.ctx = ctx
	a.initServices(dataDir)
	a.settings.Load()
	a.vault.LoadLegacyLinks()

	freshInstall := os.IsNotExist(wsErr) && os.IsNotExist(linksErr) && os.IsNotExist(settingsErr)
	if freshInstall {
		_, _ = a.vault.SeedVault()
	} else {
		a.vault.MigrateLinksToVault()
		_ = a.vault.MigrateWorkspace()
	}

	if id := a.vault.OpenExternalFiles(os.Args[1:], ""); id != "" {
		a.pendingNoteID = id
	}
	for _, q := range a.queuedLaunches {
		if id := a.vault.OpenExternalFiles(q.args, q.wd); id != "" {
			a.pendingNoteID = id
		}
	}
	a.queuedLaunches = nil
	a.started = true
	a.mu.Unlock()

	a.syncWatcher()
	a.initUpdater(ctx)
}

func (a *App) shutdown(_ context.Context) {
	if a.updateStop != nil {
		a.updateStopOnce.Do(func() { close(a.updateStop) })
	}
	if a.watcher != nil {
		a.watcher.Close()
	}
}

func (a *App) beforeClose(ctx context.Context) bool {
	a.mu.Lock()
	allow := a.allowQuit
	// Failsafe: if a previous close request was never acknowledged by the frontend
	// (e.g. WebView navigated away or crashed), allow the user's retry to close cleanly.
	unresponsive := !a.lastCloseAt.IsZero() && !a.closeAcked && time.Since(a.lastCloseAt) > 1500*time.Millisecond
	if !allow && !unresponsive {
		a.lastCloseAt = time.Now()
		a.closeAcked = false
	}
	a.mu.Unlock()
	if allow || unresponsive {
		return false
	}
	runtime.EventsEmit(ctx, "app:before-close")
	return true
}

// AckBeforeClose lets the frontend confirm it received app:before-close so
// normal dirty-file prompts stay protected while unresponsive WebViews can still exit.
func (a *App) AckBeforeClose() {
	a.mu.Lock()
	a.closeAcked = true
	a.mu.Unlock()
}

func (a *App) onSecondInstanceLaunch(data options.SecondInstanceData) {
	a.mu.Lock()
	if !a.started {
		a.queuedLaunches = append(a.queuedLaunches, secondInstanceLaunch{
			args: append([]string(nil), data.Args...),
			wd:   data.WorkingDirectory,
		})
		a.mu.Unlock()
		return
	}
	id := a.vault.OpenExternalFiles(data.Args, data.WorkingDirectory)
	if id != "" {
		a.pendingNoteID = id
	}
	ctx := a.ctx
	a.mu.Unlock()

	if ctx != nil {
		runtime.WindowShow(ctx)
		if id != "" {
			runtime.EventsEmit(ctx, "open-file", id)
		}
	}
}

// ---- Bound Wails API ----

func (a *App) AppVersion() VersionInfo {
	return VersionInfo{Version: appVersion, Build: appBuild}
}

func (a *App) GetInitialNote() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.pendingNoteID
}

func (a *App) ConfirmQuit() {
	a.mu.Lock()
	a.allowQuit = true
	ctx := a.ctx
	a.mu.Unlock()
	if ctx != nil {
		runtime.Quit(ctx)
	}
}

// ---- Settings bindings ----

func (a *App) GetSettings() settings.Settings {
	return a.settings.Get()
}

func (a *App) SaveSettings(in settings.Settings) settings.Settings {
	return a.settings.Save(in)
}

func (a *App) ClearRecentFiles() {
	a.settings.ClearRecentFiles()
}

// ---- Vault, document, and session bindings ----

func (a *App) GetWorkspace() vault.Workspace {
	return a.vault.GetWorkspace()
}

func (a *App) ReadNote(id string) (vault.Note, error) {
	return a.vault.ReadNote(id, false)
}

func (a *App) ReloadNote(id string) (vault.Note, error) {
	return a.vault.ReadNote(id, true)
}

func (a *App) CreateNote(folderID, title string) (vault.Note, error) {
	return a.vault.CreateNote(folderID, title)
}

func (a *App) UpdateNote(in vault.Note) (vault.Note, error) {
	return a.vault.UpdateNote(in, false)
}

func (a *App) ForceUpdateNote(in vault.Note) (vault.Note, error) {
	return a.vault.UpdateNote(in, true)
}

func (a *App) RenameNote(id, newTitle string) (vault.Note, error) {
	return a.vault.RenameNote(id, newTitle)
}

func (a *App) MoveNote(noteID, targetFolderID string) (vault.Note, error) {
	return a.vault.MoveNote(noteID, targetFolderID)
}

func (a *App) DeleteNote(id string) error {
	return a.vault.DeleteNote(id)
}

func (a *App) CreateSubfolder(parentFolderID, name string) (vault.Folder, error) {
	return a.vault.CreateSubfolder(parentFolderID, name)
}

func (a *App) OpenFolder() (string, error) {
	dir, err := runtime.OpenDirectoryDialog(a.ctx, runtime.OpenDialogOptions{
		Title: "Open vault folder",
	})
	if err != nil || dir == "" {
		return "", err
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		abs = dir
	}
	a.vault.SetVault(abs)
	a.syncWatcher()
	return abs, nil
}

func (a *App) NewFolderOnDisk(name string) (string, error) {
	parent, err := runtime.OpenDirectoryDialog(a.ctx, runtime.OpenDialogOptions{
		Title: "Choose where to create the vault folder",
	})
	if err != nil || parent == "" {
		return "", err
	}
	base := document.SanitizeFilename(name)
	if base == "" {
		base = "EasyNote"
	}
	dir := document.UniqueDirPath(parent, base)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		abs = dir
	}
	a.vault.SetVault(abs)
	a.syncWatcher()
	return vault.FolderID(abs), nil
}

func (a *App) OpenFile() (string, error) {
	path, err := runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title: "Open a markdown file",
		Filters: []runtime.FileFilter{
			{DisplayName: "Markdown (*.md;*.markdown)", Pattern: "*.md;*.markdown;*.mdown;*.mkd"},
			{DisplayName: "All files (*.*)", Pattern: "*.*"},
		},
	})
	if err != nil || path == "" {
		return "", err
	}
	return a.vault.OpenFile(path, "")
}

func (a *App) OpenFilePath(path string) (string, error) {
	return a.vault.OpenFilePath(path)
}

func (a *App) CloseLink(id string) error {
	err := a.vault.CloseLink(id)
	a.syncWatcher()
	return err
}

func (a *App) GetVaultCandidates() []string {
	return a.vault.GetVaultCandidates()
}

func (a *App) SelectVault(dir string) error {
	if err := a.vault.SelectVault(dir); err != nil {
		return err
	}
	a.syncWatcher()
	return nil
}

func (a *App) RemoveRecentVault(dir string) error {
	return a.vault.RemoveRecentVault(dir)
}

func (a *App) ListVaultDirs() ([]vault.VaultDir, error) {
	return a.vault.ListVaultDirs()
}

func (a *App) AddToVault(req vault.AddToVaultRequest) (vault.Note, error) {
	return a.vault.AddToVault(req)
}

// ---- AI bindings ----

func (a *App) TweakText(req ai.TweakRequest) (string, error) {
	cfg := a.settings.Get().API
	return a.ai.TweakText(a.ctx, cfg, req)
}

func (a *App) CancelTweak(id string) {
	a.ai.CancelTweak(id)
}

func (a *App) TestConnection(cfg settings.ApiConfig) (string, error) {
	return a.ai.TestConnection(a.ctx, cfg)
}
