package session

import (
	"sync"

	"memo/internal/document"
)

// Manager tracks session-only quick-open file paths in memory (never persisted).
type Manager struct {
	mu        sync.Mutex
	openFiles []string
}

// NewManager creates an empty session Manager.
func NewManager() *Manager {
	return &Manager{}
}

// Open adds path to the session open-files list if not already present.
func (m *Manager) Open(path string) {
	if path == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !document.ContainsPath(m.openFiles, path) {
		m.openFiles = append(m.openFiles, path)
	}
}

// Close removes path from the session open-files list.
func (m *Manager) Close(path string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.openFiles = document.RemovePath(m.openFiles, path)
}

// Rename updates an open file's path after an on-disk rename.
func (m *Manager) Rename(oldPath, newPath string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, p := range m.openFiles {
		if document.SamePath(p, oldPath) {
			m.openFiles[i] = newPath
		}
	}
}

// PruneInside removes any session open files that now live inside dir (e.g.
// when switching vaults).
func (m *Manager) PruneInside(dir string) {
	if dir == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	kept := m.openFiles[:0]
	for _, p := range m.openFiles {
		if !document.IsPathInsideDir(p, dir) {
			kept = append(kept, p)
		}
	}
	m.openFiles = kept
}

// Contains reports whether path is currently open in the session.
func (m *Manager) Contains(path string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return document.ContainsPath(m.openFiles, path)
}

// List returns a snapshot of the session's open file paths.
func (m *Manager) List() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.openFiles) == 0 {
		return []string{}
	}
	return append([]string{}, m.openFiles...)
}
