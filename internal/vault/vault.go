package vault

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"memo/internal/document"
	"memo/internal/session"
	"memo/internal/settings"
)

type legacyLinks struct {
	Folders []string `json:"folders"`
	Files   []string `json:"files"`
}

// Service owns vault tree scanning, file operations, legacy migration, and
// session quick-open coordination.
type Service struct {
	mu              sync.Mutex
	dataDir         string
	docs            *document.Store
	settings        *settings.Store
	session         *session.Manager
	legacyLinks     legacyLinks
	vaultCandidates []string
}

// NewService creates a vault Service wired to the shared document, settings,
// and session stores.
func NewService(dataDir string, docs *document.Store, cfg *settings.Store, sess *session.Manager) *Service {
	return &Service{
		dataDir:  dataDir,
		docs:     docs,
		settings: cfg,
		session:  sess,
	}
}

func nowMillis() int64 { return time.Now().UnixMilli() }

func (s *Service) linksPath() string     { return filepath.Join(s.dataDir, "links.json") }
func (s *Service) workspacePath() string { return filepath.Join(s.dataDir, "workspace.json") }

// LoadLegacyLinks reads legacy links.json if present (read-only migration source).
func (s *Service) LoadLegacyLinks() {
	data, err := os.ReadFile(s.linksPath())
	if err != nil {
		return
	}
	s.mu.Lock()
	_ = json.Unmarshal(data, &s.legacyLinks)
	s.mu.Unlock()
}

// SetLegacyLinks is a helper for tests to populate legacy links directly.
func (s *Service) SetLegacyLinks(folders, files []string) {
	s.mu.Lock()
	s.legacyLinks = legacyLinks{Folders: folders, Files: files}
	s.mu.Unlock()
}

// MigrateLinksToVault inspects legacy links.json when VaultPath is unset.
// One existing folder is adopted automatically; multiple existing folders are
// surfaced as vaultCandidates so the user can pick one without moving any files.
func (s *Service) MigrateLinksToVault() {
	s.mu.Lock()
	folders := append([]string{}, s.legacyLinks.Folders...)
	files := append([]string{}, s.legacyLinks.Files...)
	s.mu.Unlock()

	if s.settings.VaultPath() == "" && len(folders) > 0 {
		var valid []string
		for _, dir := range folders {
			abs, err := filepath.Abs(dir)
			if err != nil {
				abs = dir
			}
			if info, err := os.Stat(abs); err == nil && info.IsDir() && !document.ContainsPath(valid, abs) {
				valid = append(valid, abs)
			}
		}
		if len(valid) == 1 {
			s.settings.SetVaultPath(valid[0])
		} else if len(valid) > 1 {
			s.mu.Lock()
			s.vaultCandidates = valid
			s.mu.Unlock()
		}
	}

	// Seed recentFiles once from legacy standalone files if empty.
	if len(s.settings.RecentFiles()) == 0 && len(files) > 0 {
		vaultPath := s.settings.VaultPath()
		for _, f := range files {
			abs, err := filepath.Abs(f)
			if err != nil {
				abs = f
			}
			if info, err := os.Stat(abs); err != nil || info.IsDir() {
				continue
			}
			if vaultPath != "" && document.IsPathInsideDir(abs, vaultPath) {
				continue
			}
			s.settings.AddRecentFile(abs)
		}
	}
}

// GetVaultCandidates returns legacy folders waiting for the user to choose one
// as the vault root.
func (s *Service) GetVaultCandidates() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.vaultCandidates) == 0 {
		return []string{}
	}
	return append([]string{}, s.vaultCandidates...)
}

// SelectVault sets the vault root directory without moving any files.
func (s *Service) SelectVault(dir string) error {
	if dir == "" {
		return errors.New("empty vault path")
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		abs = dir
	}
	info, err := os.Stat(abs)
	if err != nil {
		if os.IsNotExist(err) {
			s.settings.RemoveRecentVault(abs)
			return fmt.Errorf("vault folder not found: %s", abs)
		}
		return err
	}
	if !info.IsDir() {
		return errors.New("vault path is not a directory")
	}
	s.SetVault(abs)
	_ = s.MigrateWorkspace()
	return nil
}

// SetVault updates VaultPath, clears pending candidates, prunes stale cached
// metadata from the previous vault, and promotes any open quick-open files
// that live inside the new vault.
func (s *Service) SetVault(abs string) {
	s.mu.Lock()
	s.vaultCandidates = nil
	s.mu.Unlock()
	s.settings.SetVaultPath(abs)
	s.session.PruneInside(abs)
	s.docs.ClearExcept(s.session.List())
}

// RemoveRecentVault removes an inactive vault directory from RecentVaults.
// Files on disk are left untouched.
func (s *Service) RemoveRecentVault(dir string) error {
	if dir == "" {
		return errors.New("empty vault path")
	}
	if cur := s.settings.VaultPath(); cur != "" && document.SamePath(cur, dir) {
		return errors.New("cannot remove the active vault from the list")
	}
	s.settings.RemoveRecentVault(dir)
	return nil
}

// FolderIDForPath returns the owning subfolder's FolderID if path is inside the
// vault, or "" for a quick-open file outside the vault.
func (s *Service) FolderIDForPath(filePath string) string {
	vaultPath := s.settings.VaultPath()
	if vaultPath == "" {
		return ""
	}
	vaultAbs, err := filepath.Abs(vaultPath)
	if err != nil {
		vaultAbs = vaultPath
	}
	if !document.IsPathInsideDir(filePath, vaultAbs) {
		return ""
	}
	dirAbs, err := filepath.Abs(filepath.Dir(filePath))
	if err != nil {
		dirAbs = filepath.Dir(filePath)
	}
	return FolderID(dirAbs)
}

// GetWorkspace scans the vault folder tree (with real nested subfolders) and
// session quick-open files without reading file contents (Loaded: false).
func (s *Service) GetWorkspace() Workspace {
	folders, notes := s.ScanTree()
	return Workspace{
		Folders:         folders,
		Notes:           notes,
		VaultPath:       s.settings.VaultPath(),
		RecentFiles:     s.settings.RecentFiles(),
		RecentVaults:    s.settings.RecentVaults(),
		VaultCandidates: s.GetVaultCandidates(),
	}
}

// ScanTree builds the real nested folder tree and lazy note metadata entries
// (no file body reads on scan).
func (s *Service) ScanTree() ([]Folder, []Note) {
	folders := []Folder{}
	notes := []Note{}
	seen := make(map[string]struct{})

	vaultPath := s.settings.VaultPath()
	if vaultPath != "" {
		abs, err := filepath.Abs(vaultPath)
		if err != nil {
			abs = vaultPath
		}
		if info, err := os.Stat(abs); err == nil && info.IsDir() {
			folders = append(folders, Folder{
				ID:       FolderID(abs),
				Name:     filepath.Base(abs),
				ParentID: "",
				Linked:   true,
				Path:     abs,
			})
			_ = filepath.WalkDir(abs, func(p string, d os.DirEntry, err error) error {
				if err != nil {
					return nil
				}
				if d.IsDir() {
					if !document.SamePath(p, abs) {
						if strings.HasPrefix(d.Name(), ".") {
							return filepath.SkipDir
						}
						folders = append(folders, Folder{
							ID:       FolderID(p),
							Name:     d.Name(),
							ParentID: FolderID(filepath.Dir(p)),
							Linked:   true,
							Path:     p,
						})
					}
					return nil
				}
				if !document.IsMarkdown(d.Name()) {
					return nil
				}
				key := document.PathKey(p)
				if _, ok := seen[key]; ok {
					return nil
				}
				var ts int64
				if fi, ierr := d.Info(); ierr == nil {
					ts = fi.ModTime().UnixMilli()
				}
				seen[key] = struct{}{}
				notes = append(notes, Note{
					ID:        NoteID(p),
					Title:     document.TitleFromPath(p),
					Body:      "",
					FolderID:  FolderID(filepath.Dir(p)),
					CreatedAt: ts,
					UpdatedAt: ts,
					Linked:    true,
					Path:      p,
					Loaded:    false,
				})
				return nil
			})
		}
	}

	for _, f := range s.session.List() {
		abs, err := filepath.Abs(f)
		if err != nil {
			abs = f
		}
		key := document.PathKey(abs)
		if _, ok := seen[key]; ok {
			continue
		}
		info, err := os.Stat(abs)
		if err != nil || info.IsDir() {
			continue
		}
		ts := info.ModTime().UnixMilli()
		seen[key] = struct{}{}
		notes = append(notes, Note{
			ID:        NoteID(abs),
			Title:     document.TitleFromPath(abs),
			Body:      "",
			FolderID:  "",
			CreatedAt: ts,
			UpdatedAt: ts,
			Linked:    true,
			Path:      abs,
			Loaded:    false,
		})
	}

	sort.Slice(folders, func(i, j int) bool {
		if folders[i].ParentID == "" && folders[j].ParentID != "" {
			return true
		}
		if folders[i].ParentID != "" && folders[j].ParentID == "" {
			return false
		}
		return strings.ToLower(folders[i].Name) < strings.ToLower(folders[j].Name)
	})
	sort.Slice(notes, func(i, j int) bool {
		return strings.ToLower(notes[i].Title) < strings.ToLower(notes[j].Title)
	})
	return folders, notes
}

// ReadNote loads one note's contents on demand from disk.
func (s *Service) ReadNote(id string, refreshMeta bool) (Note, error) {
	path, ok := NotePath(id)
	if !ok || path == "" {
		return Note{}, errors.New("not a linked note")
	}
	body, meta, ts, err := s.docs.Read(path, refreshMeta)
	if err != nil {
		return Note{}, err
	}
	return Note{
		ID:        NoteID(path),
		Title:     document.TitleFromPath(path),
		Body:      body,
		FolderID:  s.FolderIDForPath(path),
		CreatedAt: ts,
		UpdatedAt: ts,
		Linked:    true,
		Path:      path,
		Hash:      meta.Hash,
		Loaded:    true,
	}, nil
}

// CreateNote creates an empty .md file in folderID (or vault root if empty).
func (s *Service) CreateNote(folderID, title string) (Note, error) {
	if title == "" {
		title = "Untitled"
	}
	var dir string
	if d, ok := FolderDir(folderID); ok {
		dir = d
	} else if folderID == "" && s.settings.VaultPath() != "" {
		abs, err := filepath.Abs(s.settings.VaultPath())
		if err != nil {
			abs = s.settings.VaultPath()
		}
		dir = abs
	}
	if dir == "" {
		return Note{}, errors.New("no vault folder configured; open or create a vault first")
	}
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		return Note{}, errors.New("vault folder not found")
	}

	base := document.SanitizeFilename(title)
	if base == "" {
		base = "Untitled"
	}
	path := document.UniqueFilePath(dir, base, ".md")
	if err := document.AtomicWriteFile(path, []byte("")); err != nil {
		return Note{}, err
	}
	return s.ReadNote(NoteID(path), true)
}

// UpdateNote atomically writes a note back to disk with BOM/EOL preservation
// and external-change conflict detection unless force is true.
func (s *Service) UpdateNote(in Note, force bool) (Note, error) {
	path, ok := NotePath(in.ID)
	if !ok || path == "" {
		return Note{}, errors.New("not a linked note")
	}
	body, hash, err := s.docs.Write(path, in.Body, in.Hash, force)
	if err != nil {
		return Note{}, err
	}
	in.Body = body
	in.Path = path
	in.Hash = hash
	in.UpdatedAt = nowMillis()
	in.Loaded = true
	return in, nil
}

// RenameNote renames a note's file on disk in the same directory, refusing to
// overwrite an existing file with the target name.
func (s *Service) RenameNote(id, newTitle string) (Note, error) {
	oldPath, ok := NotePath(id)
	if !ok || oldPath == "" {
		return Note{}, errors.New("not a linked note")
	}
	info, err := os.Stat(oldPath)
	if err != nil {
		return Note{}, err
	}
	if info.IsDir() {
		return Note{}, errors.New("path is a directory")
	}

	base := document.SanitizeFilename(newTitle)
	if base == "" {
		return Note{}, errors.New("note name cannot be empty")
	}
	ext := filepath.Ext(oldPath)
	if !document.IsMarkdown(oldPath) {
		ext = ".md"
	}
	newPath := filepath.Join(filepath.Dir(oldPath), base+ext)

	if oldPath == newPath {
		return s.ReadNote(NoteID(oldPath), false)
	}
	if !document.SamePath(oldPath, newPath) {
		if _, err := os.Stat(newPath); err == nil {
			return Note{}, fmt.Errorf("a file named %q already exists", base+ext)
		}
	}

	if err := os.Rename(oldPath, newPath); err != nil {
		return Note{}, err
	}
	s.docs.Rename(oldPath, newPath)
	s.session.Rename(oldPath, newPath)
	s.settings.RenameRecentFile(oldPath, newPath)

	meta, hasMeta := s.docs.GetMeta(newPath)
	var hash string
	if hasMeta {
		hash = meta.Hash
	}
	fi, err := os.Stat(newPath)
	ts := nowMillis()
	if err == nil {
		ts = fi.ModTime().UnixMilli()
	}
	return Note{
		ID:        NoteID(newPath),
		Title:     document.TitleFromPath(newPath),
		FolderID:  s.FolderIDForPath(newPath),
		CreatedAt: ts,
		UpdatedAt: ts,
		Linked:    true,
		Path:      newPath,
		Hash:      hash,
		Loaded:    false,
	}, nil
}

// MoveNote moves a note file on disk into targetFolderID ("linked:<dir>").
func (s *Service) MoveNote(noteID, targetFolderID string) (Note, error) {
	srcPath, ok := NotePath(noteID)
	if !ok || srcPath == "" {
		return Note{}, errors.New("note is not a file on disk")
	}
	srcInfo, err := os.Stat(srcPath)
	if err != nil {
		return Note{}, err
	}
	if srcInfo.IsDir() {
		return Note{}, errors.New("cannot move a directory as a note")
	}
	dstDir, ok := FolderDir(targetFolderID)
	if !ok || dstDir == "" {
		return Note{}, errors.New("target folder is not a directory on disk")
	}
	if info, err := os.Stat(dstDir); err != nil || !info.IsDir() {
		return Note{}, errors.New("target folder not found")
	}
	if document.SamePath(filepath.Dir(srcPath), dstDir) {
		return s.ReadNote(NoteID(srcPath), true)
	}

	base := document.TitleFromPath(srcPath)
	ext := filepath.Ext(srcPath)
	if !document.IsMarkdown(srcPath) {
		ext = ".md"
	}
	dst := document.UniqueFilePath(dstDir, base, ext)
	if err := os.Rename(srcPath, dst); err != nil {
		// Fall back to atomic copy + remove for cross-volume moves on Windows.
		raw, rerr := os.ReadFile(srcPath)
		if rerr != nil {
			return Note{}, err
		}
		if werr := document.AtomicWriteFile(dst, raw); werr != nil {
			return Note{}, werr
		}
		if rmErr := os.Remove(srcPath); rmErr != nil && !os.IsNotExist(rmErr) {
			return Note{}, fmt.Errorf("copied to destination, but could not remove original: %w", rmErr)
		}
	}
	s.docs.Rename(srcPath, dst)
	s.session.Close(srcPath)
	s.settings.RemoveRecentFile(srcPath)
	return s.ReadNote(NoteID(dst), true)
}

// DeleteNote moves a note file on disk to the OS trash / Windows Recycle Bin.
func (s *Service) DeleteNote(id string) error {
	path, ok := NotePath(id)
	if !ok || path == "" {
		return errors.New("not a linked note")
	}
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	if info.IsDir() {
		return errors.New("cannot delete a directory as a note")
	}
	unlock := s.docs.LockPath(path)
	defer unlock()
	if err := MoveToTrash(path); err != nil {
		return err
	}
	s.docs.Delete(path)
	s.session.Close(path)
	s.settings.RemoveRecentFile(path)
	return nil
}

// OpenFile validates and opens a file path (relative to wd when non-empty).
// Files inside VaultPath behave as vault files; files outside open in the
// session quick-open list and are recorded in Settings.RecentFiles.
func (s *Service) OpenFile(raw, wd string) (string, error) {
	if raw == "" {
		return "", errors.New("empty path")
	}
	p := raw
	if !filepath.IsAbs(p) && wd != "" {
		p = filepath.Join(wd, p)
	}
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	if info.IsDir() {
		return "", errors.New("path is a directory")
	}

	// Refuse invalid UTF-8 before opening so the file is never corrupted.
	if _, _, _, err := document.ReadFile(abs); err != nil {
		return "", err
	}

	var resolved string
	if r, err := filepath.EvalSymlinks(abs); err == nil {
		if rAbs, err := filepath.Abs(r); err == nil {
			resolved = rAbs
		} else {
			resolved = r
		}
	}

	target := abs
	if resolved != "" && (document.SamePath(abs, resolved) || strings.Contains(abs, "~")) {
		target = resolved
	}

	vaultPath := s.settings.VaultPath()
	if vaultPath != "" && document.IsMarkdown(target) {
		vaultAbs, err := filepath.Abs(vaultPath)
		if err != nil {
			vaultAbs = vaultPath
		}
		vaultResolved := vaultAbs
		if vr, err := filepath.EvalSymlinks(vaultAbs); err == nil {
			if vrAbs, err := filepath.Abs(vr); err == nil {
				vaultResolved = vrAbs
			}
		}
		inVaultRel := func(file, root string) (string, bool) {
			if !document.IsPathInsideDir(file, root) {
				return "", false
			}
			rel, rerr := filepath.Rel(root, file)
			if rerr != nil {
				return "", false
			}
			for _, seg := range strings.Split(filepath.ToSlash(rel), "/") {
				if strings.HasPrefix(seg, ".") {
					return "", false
				}
			}
			return rel, true
		}
		if rel, ok := inVaultRel(target, vaultAbs); ok {
			return NoteID(filepath.Join(vaultAbs, rel)), nil
		}
		if resolved != "" {
			if rel, ok := inVaultRel(resolved, vaultResolved); ok {
				return NoteID(filepath.Join(vaultAbs, rel)), nil
			}
		}
	}

	s.session.Open(target)
	s.settings.AddRecentFile(target)
	return NoteID(target), nil
}

// OpenFilePath opens a specific file path (e.g. from the Recent list) and
// prunes missing files from RecentFiles automatically.
func (s *Service) OpenFilePath(path string) (string, error) {
	id, err := s.OpenFile(path, "")
	if err != nil && os.IsNotExist(err) {
		s.settings.RemoveRecentFile(path)
		return "", fmt.Errorf("file not found: %s", path)
	}
	return id, err
}

// OpenExternalFiles opens valid file arguments passed via CLI or second instance.
func (s *Service) OpenExternalFiles(args []string, wd string) string {
	lastID := ""
	for _, arg := range args {
		if id, err := s.OpenFile(arg, wd); err == nil && id != "" {
			lastID = id
		}
	}
	return lastID
}

// CloseLink closes a session quick-open file or detaches the configured vault.
func (s *Service) CloseLink(id string) error {
	target, ok := NotePath(id)
	if !ok {
		return errors.New("not a linked id")
	}
	vaultPath := s.settings.VaultPath()
	if vaultPath != "" && document.SamePath(vaultPath, target) {
		s.settings.SetVaultPath("")
	}
	s.session.Close(target)
	s.docs.Delete(target)
	return nil
}

// CreateSubfolder creates a new directory inside parentFolderID (or vault root).
func (s *Service) CreateSubfolder(parentFolderID, name string) (Folder, error) {
	parentDir, ok := FolderDir(parentFolderID)
	if !ok || parentDir == "" {
		parentDir = s.settings.VaultPath()
	}
	if parentDir == "" {
		return Folder{}, errors.New("no vault folder configured")
	}
	vaultAbs, err := filepath.Abs(s.settings.VaultPath())
	if err != nil {
		vaultAbs = s.settings.VaultPath()
	}
	parentAbs, err := filepath.Abs(parentDir)
	if err != nil {
		parentAbs = parentDir
	}
	if !document.IsPathSameOrInsideDir(parentAbs, vaultAbs) {
		return Folder{}, errors.New("parent folder must be inside the vault")
	}
	base := document.SanitizeFilename(name)
	if base == "" {
		base = "New Folder"
	}
	dir := document.UniqueDirPath(parentAbs, base)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Folder{}, err
	}
	return Folder{
		ID:       FolderID(dir),
		Name:     filepath.Base(dir),
		ParentID: FolderID(parentAbs),
		Linked:   true,
		Path:     dir,
	}, nil
}

// ListVaultDirs returns the vault root and all non-hidden subdirectories inside
// the configured vault for destination selection (e.g. Add to Vault).
func (s *Service) ListVaultDirs() ([]VaultDir, error) {
	vaultPath := s.settings.VaultPath()
	if vaultPath == "" {
		return []VaultDir{}, nil
	}
	abs, err := filepath.Abs(vaultPath)
	if err != nil {
		abs = vaultPath
	}
	info, err := os.Stat(abs)
	if err != nil || !info.IsDir() {
		return nil, errors.New("vault folder not found")
	}

	rootName := filepath.Base(abs)
	dirs := []VaultDir{{
		Path:    abs,
		RelPath: "",
		Label:   rootName + " (vault root)",
	}}
	_ = filepath.WalkDir(abs, func(p string, d os.DirEntry, err error) error {
		if err != nil || !d.IsDir() || document.SamePath(p, abs) {
			return nil
		}
		if strings.HasPrefix(d.Name(), ".") {
			return filepath.SkipDir
		}
		rel, rerr := filepath.Rel(abs, p)
		if rerr != nil {
			return nil
		}
		relSlash := filepath.ToSlash(rel)
		dirs = append(dirs, VaultDir{
			Path:    p,
			RelPath: relSlash,
			Label:   rootName + "/" + relSlash,
		})
		return nil
	})

	sort.Slice(dirs[1:], func(i, j int) bool {
		return dirs[i+1].RelPath < dirs[j+1].RelPath
	})
	return dirs, nil
}

// AddToVault copies or moves a quick-open file (writing its current draft)
// into a directory inside the vault. Never overwrites existing files.
func (s *Service) AddToVault(req AddToVaultRequest) (Note, error) {
	vaultPath := s.settings.VaultPath()
	if vaultPath == "" {
		return Note{}, errors.New("no vault folder configured")
	}
	vaultAbs, err := filepath.Abs(vaultPath)
	if err != nil {
		vaultAbs = vaultPath
	}
	if info, err := os.Stat(vaultAbs); err != nil || !info.IsDir() {
		return Note{}, errors.New("vault folder not found")
	}

	srcPath, ok := NotePath(req.SourceID)
	if !ok || srcPath == "" {
		return Note{}, errors.New("invalid source note id")
	}
	srcAbs, err := filepath.Abs(srcPath)
	if err != nil {
		srcAbs = srcPath
	}
	if document.IsPathInsideDir(srcAbs, vaultAbs) {
		return Note{}, errors.New("file is already in the vault")
	}

	destDir := vaultAbs
	if strings.TrimSpace(req.DestDir) != "" {
		candidate, err := filepath.Abs(req.DestDir)
		if err != nil {
			return Note{}, err
		}
		if !document.IsPathSameOrInsideDir(candidate, vaultAbs) {
			return Note{}, errors.New("destination folder must be inside the vault")
		}
		info, err := os.Stat(candidate)
		if err != nil || !info.IsDir() {
			return Note{}, errors.New("destination folder not found")
		}
		destDir = candidate
	}

	base := document.SanitizeFilename(document.TitleFromPath(srcAbs))
	if base == "" {
		base = "Untitled"
	}
	ext := filepath.Ext(srcAbs)
	if !document.IsMarkdown(srcAbs) {
		ext = ".md"
	}
	dstPath := document.UniqueFilePath(destDir, base, ext)

	meta := document.Meta{EOL: "\n"}
	if existing, ok := s.docs.GetMeta(srcAbs); ok {
		meta = existing
	}
	encoded := document.Encode(req.Body, meta)
	if err := document.AtomicWriteFile(dstPath, encoded); err != nil {
		return Note{}, fmt.Errorf("write vault file: %w", err)
	}

	newNote, err := s.ReadNote(NoteID(dstPath), true)
	if err != nil {
		return Note{}, err
	}

	if req.Move {
		if err := os.Remove(srcAbs); err != nil && !os.IsNotExist(err) {
			return Note{}, fmt.Errorf("copied to vault, but could not remove original: %w", err)
		}
		s.settings.RemoveRecentFile(srcAbs)
	}

	s.session.Close(srcAbs)
	s.docs.Delete(srcAbs)
	return newNote, nil
}

// ---- First-run seeding ----

type seedFile struct {
	name string
	body string
}

func makeVaultDir(parent string) (string, error) {
	dir := document.UniqueDirPath(parent, "EasyNote")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		abs = dir
	}
	return abs, nil
}

// SeedVault creates the initial on-disk EasyNote vault and sample files.
func (s *Service) SeedVault() (string, error) {
	dir, err := makeVaultDir(s.dataDir)
	if err != nil {
		return "", err
	}
	for _, f := range seedFiles() {
		path := filepath.Join(dir, document.SanitizeFilename(f.name)+".md")
		_ = document.AtomicWriteFile(path, []byte(f.body))
	}
	s.SetVault(dir)
	return dir, nil
}

func seedFiles() []seedFile {
	bt := "```"
	return []seedFile{
		{name: "Welcome", body: "# Welcome to EasyNote\n\nA minimalist, **markdown-first** notebook with built-in AI editing.\n\n- Write in markdown\n- Toggle between edit and preview\n- Select a paragraph and ask AI to tweak it\n\n> Tip: open Settings to configure your AI provider and tune the appearance.\n\nEvery note you see is a real `.md` file in this folder on your disk — move, rename, or delete them freely."},
		{name: "Reading list", body: "# Reading list\n\nMy books for **2026**.\n\n- Dune\n- Project Hail Mary\n- The Overstory\n\n> A quote I liked."},
		{name: "Markdown cheatsheet", body: "# Markdown cheatsheet\n\nA quick tour of what the preview can render.\n\n## Text\n\n**Bold**, *italic*, ~~strikethrough~~, `inline code`, and [a link](https://wails.io).\n\n## Lists\n\n1. First step\n2. Second step\n   - a nested bullet\n   - another one\n3. Third step\n\n- [x] Done task\n- [ ] Pending task\n\n## Table\n\n| Feature      | Status | Notes              |\n| ------------ | :----: | ------------------ |\n| Editor       |   ✅   | plain textarea     |\n| AI tweak     |   ✅   | select + prompt    |\n| Cloud sync   |   ❌   | not in v1          |\n\n## Quote\n\n> Simplicity is the ultimate sophistication.\n\n---\n\nThat horizontal rule above is a `---`."},
		{name: "Python snippets", body: "# Python snippets\n\nSyntax highlighting is rendered server-side (goldmark + Chroma).\n\n## Greeting\n\n" + bt + "python\ndef greet(name: str, *, excited: bool = False) -> str:\n    \"\"\"Return a friendly greeting.\"\"\"\n    punctuation = \"!\" if excited else \".\"\n    return f\"Hello, {name}{punctuation}\"\n\n\nprint(greet(\"world\", excited=True))\n" + bt + "\n\n## A small class\n\n" + bt + "python\nfrom dataclasses import dataclass\n\n\n@dataclass\nclass Note:\n    title: str\n    body: str = \"\"\n\n    def word_count(self) -> int:\n        return len(self.body.split())\n" + bt + "\n\n## Complexity table\n\n| Operation | List | Dict |\n| --------- | :--: | :--: |\n| lookup    | O(n) | O(1) |\n| append    | O(1) | —    |\n| delete    | O(n) | O(1) |\n"},
		{name: "Roadmap", body: "# Roadmap\n\n## Q3\n\n- Ship editor\n- Wire AI tweak\n"},
	}
}
