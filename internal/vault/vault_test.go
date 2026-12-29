package vault

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"testing"
	"time"

	"memo/internal/document"
	"memo/internal/session"
	"memo/internal/settings"
)

func newTestEnv(t *testing.T) (*Service, *document.Store, *settings.Store, *session.Manager, string) {
	t.Helper()
	dataDir := t.TempDir()
	docs := document.NewStore()
	cfg := settings.NewStore(dataDir)
	sess := session.NewManager()
	svc := NewService(dataDir, docs, cfg, sess)
	return svc, docs, cfg, sess, dataDir
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", path, err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func TestScanTreeBuildsRealNestedSubfoldersAndLoadsLazily(t *testing.T) {
	svc, _, cfg, _, _ := newTestEnv(t)
	root := t.TempDir()
	cfg.SetVaultPath(root)

	writeFile(t, filepath.Join(root, "RootNote.md"), "root content")
	writeFile(t, filepath.Join(root, "Work", "Spec.md"), "spec content")
	writeFile(t, filepath.Join(root, "Work", "Deep", "Nested.md"), "nested content")

	folders, notes := svc.ScanTree()
	if len(folders) != 3 {
		t.Fatalf("expected 3 folders (root, Work, Deep), got %d: %+v", len(folders), folders)
	}

	byID := make(map[string]Folder)
	for _, f := range folders {
		byID[f.ID] = f
	}
	workDir := filepath.Join(root, "Work")
	deepDir := filepath.Join(workDir, "Deep")
	if byID[FolderID(workDir)].ParentID != FolderID(root) {
		t.Fatalf("Work ParentID = %q, want %q", byID[FolderID(workDir)].ParentID, FolderID(root))
	}
	if byID[FolderID(deepDir)].ParentID != FolderID(workDir) {
		t.Fatalf("Deep ParentID = %q, want %q", byID[FolderID(deepDir)].ParentID, FolderID(workDir))
	}

	if len(notes) != 3 {
		t.Fatalf("expected 3 notes, got %d", len(notes))
	}
	var nested Note
	for _, n := range notes {
		if n.Loaded {
			t.Fatalf("expected lazy scan note %q to have Loaded=false", n.Title)
		}
		if n.Body != "" {
			t.Fatalf("expected lazy scan note %q to have empty Body, got %q", n.Title, n.Body)
		}
		if n.Title == "Nested" {
			nested = n
		}
	}
	if nested.FolderID != FolderID(deepDir) {
		t.Fatalf("Nested FolderID = %q, want %q", nested.FolderID, FolderID(deepDir))
	}

	// ReadNote loads contents on demand.
	loaded, err := svc.ReadNote(nested.ID, false)
	if err != nil {
		t.Fatalf("ReadNote: %v", err)
	}
	if !loaded.Loaded || loaded.Body != "nested content" || loaded.Hash == "" {
		t.Fatalf("unexpected loaded note: %+v", loaded)
	}
}

func TestRenameNoteRenamesFileOnDiskAndPreventsCollision(t *testing.T) {
	svc, _, cfg, sess, _ := newTestEnv(t)
	root := t.TempDir()
	cfg.SetVaultPath(root)

	n1, err := svc.CreateNote(FolderID(root), "Draft")
	if err != nil {
		t.Fatalf("CreateNote: %v", err)
	}
	n1.Body = "hello rename"
	if _, err := svc.UpdateNote(n1, false); err != nil {
		t.Fatalf("UpdateNote: %v", err)
	}
	if _, err := svc.CreateNote(FolderID(root), "Existing"); err != nil {
		t.Fatalf("CreateNote existing: %v", err)
	}

	// Collision with Existing.md must fail without overwriting.
	if _, err := svc.RenameNote(n1.ID, "Existing"); err == nil {
		t.Fatalf("expected error on filename collision")
	}

	renamed, err := svc.RenameNote(n1.ID, "Final")
	if err != nil {
		t.Fatalf("RenameNote: %v", err)
	}
	if renamed.Title != "Final" {
		t.Fatalf("renamed title = %q, want Final", renamed.Title)
	}
	if _, err := os.Stat(n1.Path); !os.IsNotExist(err) {
		t.Fatalf("old path %q still exists", n1.Path)
	}
	got, err := os.ReadFile(renamed.Path)
	if err != nil || string(got) != "hello rename" {
		t.Fatalf("renamed file content = %q (%v)", string(got), err)
	}

	// Renaming a quick-open file updates session and recentFiles paths too.
	extDir := t.TempDir()
	extPath := filepath.Join(extDir, "quick.md")
	writeFile(t, extPath, "quick content")
	extID, err := svc.OpenFile(extPath, "")
	if err != nil {
		t.Fatalf("OpenFile: %v", err)
	}
	extRenamed, err := svc.RenameNote(extID, "quick-renamed")
	if err != nil {
		t.Fatalf("RenameNote quick-open: %v", err)
	}
	if !sess.Contains(extRenamed.Path) {
		t.Fatalf("expected renamed path in session openFiles, got %v", sess.List())
	}
	if !document.ContainsPath(cfg.RecentFiles(), extRenamed.Path) {
		t.Fatalf("expected renamed path in recentFiles, got %v", cfg.RecentFiles())
	}
}

func TestWatcherDetectsExternalChangesAndSuppressesSelfWrites(t *testing.T) {
	svc, docs, cfg, _, _ := newTestEnv(t)
	root := t.TempDir()
	cfg.SetVaultPath(root)

	n, err := svc.CreateNote(FolderID(root), "Watched")
	if err != nil {
		t.Fatalf("CreateNote: %v", err)
	}

	events := make(chan WatchEvent, 16)
	watcher := NewWatcher(docs, func(ev WatchEvent) {
		events <- ev
	})
	defer watcher.Close()
	if err := watcher.SetRoot(root); err != nil {
		t.Fatalf("SetRoot: %v", err)
	}

	// Self-write via UpdateNote must NOT produce a "modified" event.
	n.Body = "saved by app\n"
	if _, err := svc.UpdateNote(n, false); err != nil {
		t.Fatalf("UpdateNote: %v", err)
	}
	select {
	case ev := <-events:
		if ev.Kind == "modified" {
			t.Fatalf("unexpected modified event for self-write: %+v", ev)
		}
	case <-time.After(350 * time.Millisecond):
	}

	// External modification on disk MUST produce a "modified" event.
	writeFile(t, n.Path, "changed externally\n")
	deadline := time.After(2 * time.Second)
	gotMod := false
	for !gotMod {
		select {
		case ev := <-events:
			if ev.Kind == "modified" && document.SamePath(ev.Path, n.Path) {
				gotMod = true
			}
		case <-deadline:
			t.Fatalf("timed out waiting for external modified WatchEvent")
		}
	}

	// Creating a new markdown file externally MUST produce a "tree" event.
	writeFile(t, filepath.Join(root, "ExternalNew.md"), "new file\n")
	deadline = time.After(2 * time.Second)
	gotTree := false
	for !gotTree {
		select {
		case ev := <-events:
			if ev.Kind == "tree" {
				gotTree = true
			}
		case <-deadline:
			t.Fatalf("timed out waiting for external tree WatchEvent")
		}
	}
}

func TestOpenExternalFilesStandaloneAndDedup(t *testing.T) {
	svc, _, cfg, sess, _ := newTestEnv(t)
	dir := t.TempDir()
	notePath := filepath.Join(dir, "hello.md")
	writeFile(t, notePath, "# Hello")

	id1 := svc.OpenExternalFiles([]string{notePath}, "")
	if id1 == "" {
		t.Fatal("expected non-empty note id for standalone file")
	}
	if len(sess.List()) != 1 {
		t.Fatalf("expected 1 session open file, got %d", len(sess.List()))
	}
	if len(cfg.RecentFiles()) != 1 {
		t.Fatalf("expected 1 recent file, got %d", len(cfg.RecentFiles()))
	}
	if _, err := os.Stat(svc.linksPath()); !os.IsNotExist(err) {
		t.Fatalf("expected links.json not to be created when opening a file")
	}

	altPath := notePath
	if goruntime.GOOS == "windows" {
		altPath = strings.ToUpper(filepath.VolumeName(notePath)) + strings.ToLower(notePath[len(filepath.VolumeName(notePath)):])
	}
	id2 := svc.OpenExternalFiles([]string{altPath}, "")
	if !document.SamePath(strings.TrimPrefix(id1, LinkPrefix), strings.TrimPrefix(id2, LinkPrefix)) {
		t.Fatalf("expected same note id, got %q vs %q", id1, id2)
	}
	if len(sess.List()) != 1 || len(cfg.RecentFiles()) != 1 {
		t.Fatalf("expected no duplicates on reopen")
	}
}

func TestOpenExternalFilesInsideVault(t *testing.T) {
	svc, _, cfg, sess, _ := newTestEnv(t)
	folder := t.TempDir()
	notePath := filepath.Join(folder, "inside.md")
	writeFile(t, notePath, "# Inside")
	cfg.SetVaultPath(folder)

	id := svc.OpenExternalFiles([]string{notePath}, "")
	_, notes := svc.ScanTree()

	if !document.SamePath(strings.TrimPrefix(id, LinkPrefix), notePath) {
		t.Fatalf("expected vault note id for %q, got %q", notePath, id)
	}
	if len(sess.List()) != 0 || len(cfg.RecentFiles()) != 0 {
		t.Fatalf("expected vault file not added to session/recent")
	}
	if len(notes) != 1 || notes[0].FolderID == "" {
		t.Fatalf("expected 1 vault note with folderId, got %+v", notes)
	}
}

func TestOpenExternalFilesRelativeAndInvalidUTF8(t *testing.T) {
	svc, _, _, sess, _ := newTestEnv(t)
	dir := t.TempDir()
	fullPath := filepath.Join(dir, "rel.md")
	writeFile(t, fullPath, "# Relative")

	badPath := filepath.Join(dir, "bad.md")
	if err := os.WriteFile(badPath, []byte{0xFF, 0xFE, 0x41, 0x00}, 0o644); err != nil {
		t.Fatalf("write bad: %v", err)
	}
	if _, err := svc.OpenFile(badPath, ""); !errors.Is(err, document.ErrInvalidUTF8) {
		t.Fatalf("expected ErrInvalidUTF8, got %v", err)
	}

	id := svc.OpenExternalFiles([]string{"--devtools", filepath.Join(dir, "missing.md"), dir, "rel.md"}, dir)
	if !document.SamePath(strings.TrimPrefix(id, LinkPrefix), fullPath) {
		t.Fatalf("expected resolved path %q, got %q", fullPath, id)
	}
	if len(sess.List()) != 1 {
		t.Fatalf("expected 1 open file, got %d", len(sess.List()))
	}
}

func seedLegacyWorkspaceJSON(t *testing.T, dataDir string, ws Workspace) []byte {
	t.Helper()
	raw, err := json.MarshalIndent(ws, "", "  ")
	if err != nil {
		t.Fatalf("marshal workspace: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "workspace.json"), raw, 0o644); err != nil {
		t.Fatalf("write workspace.json: %v", err)
	}
	return raw
}

func TestMigrateWorkspaceBackupCollisionsAndIdempotency(t *testing.T) {
	svc, _, cfg, _, dataDir := newTestEnv(t)
	vaultDir := t.TempDir()
	cfg.SetVaultPath(vaultDir)

	writeFile(t, filepath.Join(vaultDir, "Ideas.md"), "existing user ideas")
	writeFile(t, filepath.Join(vaultDir, "Work", "keep.md"), "existing work note")

	legacy := Workspace{
		Folders: []Folder{
			{ID: "f-1", Name: "Work"},
			{ID: "f-sub", Name: "Sub", ParentID: "f-1"},
		},
		Notes: []Note{
			{ID: "n-1", Title: "Ideas", Body: "migrated ideas\r\n"},
			{ID: "n-2", Title: "Nested", Body: "nested body", FolderID: "f-sub"},
		},
	}
	origBytes := seedLegacyWorkspaceJSON(t, dataDir, legacy)

	if err := svc.MigrateWorkspace(); err != nil {
		t.Fatalf("first MigrateWorkspace: %v", err)
	}
	if err := svc.MigrateWorkspace(); err != nil {
		t.Fatalf("second MigrateWorkspace: %v", err)
	}

	bakBytes, err := os.ReadFile(filepath.Join(dataDir, "workspace.json.bak"))
	if err != nil || !bytes.Equal(bakBytes, origBytes) {
		t.Fatalf("expected exact workspace.json.bak (%v)", err)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "workspace.json.bak.2")); !os.IsNotExist(err) {
		t.Fatalf("unexpected duplicate backup on second run")
	}

	got, _ := os.ReadFile(filepath.Join(vaultDir, "Ideas.md"))
	if string(got) != "existing user ideas" {
		t.Fatalf("existing Ideas.md overwritten: %q", string(got))
	}
	got, _ = os.ReadFile(filepath.Join(vaultDir, "Ideas-2.md"))
	if string(got) != "migrated ideas\n" {
		t.Fatalf("Ideas-2.md = %q", string(got))
	}
	got, _ = os.ReadFile(filepath.Join(vaultDir, "Work-2", "Sub", "Nested.md"))
	if string(got) != "nested body" {
		t.Fatalf("Work-2/Sub/Nested.md = %q", string(got))
	}

	_, notes := svc.ScanTree()
	if len(notes) != 4 {
		t.Fatalf("expected 4 total notes (2 existing + 2 migrated, 0 duplicates), got %d", len(notes))
	}
}

func TestMigrateLinksMultiFolderAndAddToVault(t *testing.T) {
	svc, _, cfg, sess, _ := newTestEnv(t)
	dir1 := t.TempDir()
	dir2 := t.TempDir()
	writeFile(t, filepath.Join(dir1, "a.md"), "in dir1")
	writeFile(t, filepath.Join(dir2, "b.md"), "in dir2")
	svc.SetLegacyLinks([]string{dir1, dir2}, nil)

	svc.MigrateLinksToVault()
	if cfg.VaultPath() != "" || len(svc.GetVaultCandidates()) != 2 {
		t.Fatalf("expected 2 vault candidates without auto-selecting")
	}
	if err := svc.SelectVault(dir2); err != nil {
		t.Fatalf("SelectVault: %v", err)
	}
	if !document.SamePath(cfg.VaultPath(), dir2) || len(svc.GetVaultCandidates()) != 0 {
		t.Fatalf("SelectVault did not configure vault properly")
	}

	// Copy with unsaved draft leaves original intact.
	outsideDir := t.TempDir()
	srcCopy := filepath.Join(outsideDir, "b.md")
	writeFile(t, srcCopy, "saved orig\n")
	copyID, err := svc.OpenFilePath(srcCopy)
	if err != nil {
		t.Fatalf("OpenFilePath: %v", err)
	}
	copied, err := svc.AddToVault(AddToVaultRequest{
		SourceID: copyID,
		DestDir:  dir2,
		Body:     "unsaved draft\n",
		Move:     false,
	})
	if err != nil {
		t.Fatalf("AddToVault copy: %v", err)
	}
	if !document.SamePath(copied.Path, filepath.Join(dir2, "b-2.md")) {
		t.Fatalf("expected collision-suffixed b-2.md, got %q", copied.Path)
	}
	origRaw, _ := os.ReadFile(srcCopy)
	if string(origRaw) != "saved orig\n" {
		t.Fatalf("original modified on Copy: %q", string(origRaw))
	}

	// Move deletes original only after vault write succeeds.
	srcMove := filepath.Join(outsideDir, "move.md")
	writeFile(t, srcMove, "move orig\n")
	moveID, err := svc.OpenFilePath(srcMove)
	if err != nil {
		t.Fatalf("OpenFilePath move: %v", err)
	}
	moved, err := svc.AddToVault(AddToVaultRequest{
		SourceID: moveID,
		DestDir:  dir2,
		Body:     "moved draft\n",
		Move:     true,
	})
	if err != nil {
		t.Fatalf("AddToVault move: %v", err)
	}
	if _, err := os.Stat(srcMove); !os.IsNotExist(err) {
		t.Fatalf("expected original deleted on Move")
	}
	if sess.Contains(srcMove) || document.ContainsPath(cfg.RecentFiles(), srcMove) {
		t.Fatalf("expected moved original cleaned from session and recentFiles")
	}
	if moved.FolderID != FolderID(dir2) {
		t.Fatalf("moved FolderID = %q, want %q", moved.FolderID, FolderID(dir2))
	}
}

func TestRecentVaultsDedupPreserveAndPruneMissing(t *testing.T) {
	svc, _, cfg, _, _ := newTestEnv(t)
	v1 := t.TempDir()
	v2 := t.TempDir()

	cfg.SetVaultPath(v1)
	cfg.SetVaultPath(v2)
	cfg.SetVaultPath(v1)

	recent := cfg.RecentVaults()
	if len(recent) != 2 || !document.SamePath(recent[0], v1) || !document.SamePath(recent[1], v2) {
		t.Fatalf("unexpected RecentVaults order/dedup: %v", recent)
	}

	// Saving UI settings must preserve VaultPath and RecentVaults.
	saved := cfg.Save(settings.Settings{Theme: "light", Dir: "rtl", Layout: "classic"})
	if !document.SamePath(saved.VaultPath, v1) || len(saved.RecentVaults) != 2 {
		t.Fatalf("Save clobbered vault settings: vault=%q recent=%v", saved.VaultPath, saved.RecentVaults)
	}

	// Selecting a missing vault must return an error and prune it from RecentVaults.
	missing := filepath.Join(t.TempDir(), "deleted-vault")
	if err := os.MkdirAll(missing, 0o755); err != nil {
		t.Fatalf("mkdir missing: %v", err)
	}
	cfg.SetVaultPath(missing)
	if err := os.RemoveAll(missing); err != nil {
		t.Fatalf("remove missing: %v", err)
	}
	if err := svc.SelectVault(missing); err == nil {
		t.Fatalf("expected error selecting missing vault")
	}
	if document.ContainsPath(cfg.RecentVaults(), missing) {
		t.Fatalf("expected missing vault pruned from RecentVaults, got %v", cfg.RecentVaults())
	}
}

func TestRemoveRecentVaultGuardsActive(t *testing.T) {
	svc, _, cfg, _, _ := newTestEnv(t)
	v1 := t.TempDir()
	v2 := t.TempDir()

	cfg.SetVaultPath(v1)
	cfg.SetVaultPath(v2) // v2 is now active; v1 is inactive

	if err := svc.RemoveRecentVault(v2); err == nil {
		t.Fatalf("expected error removing active vault")
	}
	if err := svc.RemoveRecentVault(v1); err != nil {
		t.Fatalf("RemoveRecentVault inactive: %v", err)
	}
	if document.ContainsPath(cfg.RecentVaults(), v1) {
		t.Fatalf("expected v1 removed from RecentVaults, got %v", cfg.RecentVaults())
	}
	if !document.ContainsPath(cfg.RecentVaults(), v2) {
		t.Fatalf("expected active v2 to remain in RecentVaults, got %v", cfg.RecentVaults())
	}
	// Files on disk must remain untouched.
	if _, err := os.Stat(v1); err != nil {
		t.Fatalf("expected v1 directory untouched on disk: %v", err)
	}
}
