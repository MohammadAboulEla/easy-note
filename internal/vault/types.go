package vault

import "strings"

// LinkPrefix prefixes stable IDs derived from absolute disk paths.
const LinkPrefix = "linked:"

// FolderID builds a stable folder ID from an absolute directory path.
func FolderID(dir string) string { return LinkPrefix + dir }

// NoteID builds a stable note ID from an absolute file path.
func NoteID(path string) string { return LinkPrefix + path }

// NotePath extracts the absolute file path from a note ID.
func NotePath(id string) (string, bool) {
	return strings.CutPrefix(id, LinkPrefix)
}

// FolderDir extracts the absolute directory path from a folder ID.
func FolderDir(folderID string) (string, bool) {
	return strings.CutPrefix(folderID, LinkPrefix)
}

// Folder represents a real directory inside the vault tree.
type Folder struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	ParentID string `json:"parentId"`
	Linked   bool   `json:"linked,omitempty"`
	Path     string `json:"path,omitempty"`
}

// Note represents a markdown file on disk. During tree scans, Loaded is false
// and Body/Hash are empty until loaded on demand via ReadNote.
type Note struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Body      string `json:"body"`
	FolderID  string `json:"folderId"` // "" = quick-open file outside vault
	CreatedAt int64  `json:"createdAt"`
	UpdatedAt int64  `json:"updatedAt"`
	Linked    bool   `json:"linked,omitempty"`
	Path      string `json:"path,omitempty"`
	Hash      string `json:"hash,omitempty"`
	Loaded    bool   `json:"loaded"`
}

// Workspace is the full tree and session/vault metadata returned to the frontend.
type Workspace struct {
	Folders         []Folder `json:"folders"`
	Notes           []Note   `json:"notes"`
	VaultPath       string   `json:"vaultPath"`
	RecentFiles     []string `json:"recentFiles"`
	RecentVaults    []string `json:"recentVaults"`
	VaultCandidates []string `json:"vaultCandidates,omitempty"`
}

// VaultDir describes a selectable destination directory inside the vault.
type VaultDir struct {
	Path    string `json:"path"`
	RelPath string `json:"relPath"`
	Label   string `json:"label"`
}

// AddToVaultRequest moves or copies a quick-open file (with its current draft)
// into a directory inside the configured vault.
type AddToVaultRequest struct {
	SourceID string `json:"sourceId"`
	DestDir  string `json:"destDir"`
	Body     string `json:"body"`
	Move     bool   `json:"move"`
}

// WatchEvent notifies the app of external filesystem changes inside the vault.
// Kind is "tree" (files/dirs added, removed, or renamed) or "modified" (a .md
// file's contents changed externally).
type WatchEvent struct {
	Kind string `json:"kind"`
	Path string `json:"path,omitempty"`
	ID   string `json:"id,omitempty"`
}
