package vault

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"memo/internal/document"
)

type migrationState struct {
	Folders map[string]string `json:"folders"`
	Notes   map[string]string `json:"notes"`
}

func (s *Service) migrationStatePath() string {
	return filepath.Join(s.dataDir, "workspace.migration.json")
}

func (s *Service) loadMigrationState() migrationState {
	st := migrationState{
		Folders: make(map[string]string),
		Notes:   make(map[string]string),
	}
	data, err := os.ReadFile(s.migrationStatePath())
	if err != nil {
		return st
	}
	var parsed migrationState
	if err := json.Unmarshal(data, &parsed); err != nil {
		return st
	}
	if parsed.Folders != nil {
		st.Folders = parsed.Folders
	}
	if parsed.Notes != nil {
		st.Notes = parsed.Notes
	}
	return st
}

func (s *Service) saveMigrationState(st migrationState) error {
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return document.AtomicWriteFile(s.migrationStatePath(), data)
}

func legacyFolderKey(f Folder) string {
	if f.ID != "" {
		return "id:" + f.ID
	}
	return "anon:" + document.SHA256Hex([]byte(f.ParentID+"\x00"+f.Name))
}

func legacyNoteKey(n Note) string {
	if n.ID != "" {
		return "id:" + n.ID
	}
	return "anon:" + document.SHA256Hex([]byte(n.FolderID+"\x00"+n.Title+"\x00"+n.Body))
}

func (s *Service) ensureVaultDir() (string, error) {
	if vp := s.settings.VaultPath(); vp != "" {
		abs, err := filepath.Abs(vp)
		if err != nil {
			abs = vp
		}
		if info, err := os.Stat(abs); err == nil && info.IsDir() {
			return abs, nil
		}
	}
	s.mu.Lock()
	legacyFolders := append([]string{}, s.legacyLinks.Folders...)
	s.mu.Unlock()
	for _, dir := range legacyFolders {
		abs, err := filepath.Abs(dir)
		if err != nil {
			abs = dir
		}
		if info, err := os.Stat(abs); err == nil && info.IsDir() {
			s.settings.SetVaultPath(abs)
			return abs, nil
		}
	}
	dir, err := makeVaultDir(s.dataDir)
	if err != nil {
		return "", err
	}
	s.settings.SetVaultPath(dir)
	return dir, nil
}

// MigrateWorkspace migrates legacy embedded notes and folders from
// workspace.json into real .md files and subdirectories in the vault.
// Backs up workspace.json first, resolves name collisions, and is strictly idempotent.
func (s *Service) MigrateWorkspace() error {
	wsPath := s.workspacePath()
	raw, err := os.ReadFile(wsPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}

	var legacy Workspace
	if err := json.Unmarshal(raw, &legacy); err != nil {
		return fmt.Errorf("parse workspace.json: %w", err)
	}
	if len(legacy.Folders) == 0 && len(legacy.Notes) == 0 {
		return nil
	}

	st := s.loadMigrationState()

	hasPending := false
	for _, f := range legacy.Folders {
		if _, ok := st.Folders[legacyFolderKey(f)]; !ok {
			hasPending = true
			break
		}
	}
	if !hasPending {
		for _, n := range legacy.Notes {
			if _, ok := st.Notes[legacyNoteKey(n)]; !ok {
				hasPending = true
				break
			}
		}
	}
	if !hasPending {
		return nil
	}
	// If multiple legacy folders await user vault selection, wait until SelectVault picks one.
	if s.settings.VaultPath() == "" && len(s.GetVaultCandidates()) > 1 {
		return nil
	}

	backupPath := document.UniqueBackupPath(wsPath)
	if err := document.AtomicWriteFile(backupPath, raw); err != nil {
		return fmt.Errorf("backup workspace.json: %w", err)
	}

	vaultDir, err := s.ensureVaultDir()
	if err != nil {
		return fmt.Errorf("prepare vault directory: %w", err)
	}

	folderByID := make(map[string]Folder, len(legacy.Folders))
	for _, f := range legacy.Folders {
		if f.ID != "" {
			folderByID[f.ID] = f
		}
	}

	var resolveFolder func(f Folder, visiting map[string]bool) (string, error)
	resolveFolder = func(f Folder, visiting map[string]bool) (string, error) {
		key := legacyFolderKey(f)
		if existing, ok := st.Folders[key]; ok {
			if err := os.MkdirAll(existing, 0o755); err != nil {
				return "", err
			}
			return existing, nil
		}

		parentDir := vaultDir
		if f.ParentID != "" && !visiting[f.ParentID] {
			if pf, ok := folderByID[f.ParentID]; ok {
				if f.ID != "" {
					visiting[f.ID] = true
				}
				pd, err := resolveFolder(pf, visiting)
				if err != nil {
					return "", err
				}
				parentDir = pd
			}
		}

		base := document.SanitizeFilename(f.Name)
		if base == "" {
			base = "Notebook"
		}
		dir := document.UniqueDirPath(parentDir, base)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return "", fmt.Errorf("create folder %q: %w", dir, err)
		}
		st.Folders[key] = dir
		if err := s.saveMigrationState(st); err != nil {
			return "", err
		}
		return dir, nil
	}

	for _, f := range legacy.Folders {
		if _, err := resolveFolder(f, make(map[string]bool)); err != nil {
			return err
		}
	}

	for _, n := range legacy.Notes {
		key := legacyNoteKey(n)
		if _, done := st.Notes[key]; done {
			continue
		}

		targetDir := vaultDir
		if n.FolderID != "" {
			if f, ok := folderByID[n.FolderID]; ok {
				if dir, ok := st.Folders[legacyFolderKey(f)]; ok {
					targetDir = dir
				}
			}
		}

		base := document.SanitizeFilename(n.Title)
		if base == "" {
			base = "Untitled"
		}
		target := document.UniqueFilePath(targetDir, base, ".md")
		body := document.NormalizeEOL(n.Body)
		if err := document.AtomicWriteFile(target, []byte(body)); err != nil {
			return fmt.Errorf("write migrated note %q: %w", target, err)
		}
		st.Notes[key] = target
		if err := s.saveMigrationState(st); err != nil {
			return err
		}
	}

	return nil
}
