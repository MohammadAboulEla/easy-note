package document

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

var (
	// ErrInvalidUTF8 is returned when opening a file whose bytes are not valid UTF-8.
	ErrInvalidUTF8 = errors.New("file is not valid UTF-8")
	// ErrConflict is returned when a file's on-disk contents changed since it was loaded or last saved.
	ErrConflict = errors.New("CONFLICT: file changed on disk")

	UTF8BOM = []byte{0xEF, 0xBB, 0xBF}
)

// Meta records the on-disk encoding and content hash for a markdown file
// so saves preserve CRLF/LF and UTF-8 BOM and detect external modifications.
type Meta struct {
	Hash   string
	HasBOM bool
	EOL    string // "\r\n" or "\n"
}

// Store caches per-file encoding and hash metadata across reads, writes, and renames,
// and provides per-path locking so writes cannot race with deletes/renames.
type Store struct {
	mu      sync.Mutex
	meta    map[string]Meta
	locksMu sync.Mutex
	locks   map[string]*sync.Mutex
}

// NewStore creates an empty metadata Store.
func NewStore() *Store {
	return &Store{
		meta:  make(map[string]Meta),
		locks: make(map[string]*sync.Mutex),
	}
}

func (s *Store) pathMutex(path string) *sync.Mutex {
	key := PathKey(path)
	s.locksMu.Lock()
	defer s.locksMu.Unlock()
	if s.locks == nil {
		s.locks = make(map[string]*sync.Mutex)
	}
	m, ok := s.locks[key]
	if !ok {
		m = &sync.Mutex{}
		s.locks[key] = m
	}
	return m
}

// LockPath acquires a per-path mutex and returns its unlock function.
func (s *Store) LockPath(path string) func() {
	m := s.pathMutex(path)
	m.Lock()
	return m.Unlock
}

// SHA256Hex returns the lowercase hex SHA-256 digest of data.
func SHA256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// NormalizeEOL converts CRLF and bare CR line endings to LF to match <textarea>.
func NormalizeEOL(s string) string {
	if !strings.ContainsRune(s, '\r') {
		return s
	}
	s = strings.ReplaceAll(s, "\r\n", "\n")
	return strings.ReplaceAll(s, "\r", "\n")
}

// Decode validates UTF-8, extracts BOM and line-ending metadata, computes
// the raw content hash, and returns the LF-normalized body text.
func Decode(raw []byte) (string, Meta, error) {
	hasBOM := bytes.HasPrefix(raw, UTF8BOM)
	content := raw
	if hasBOM {
		content = raw[len(UTF8BOM):]
	}
	if !utf8.Valid(content) {
		return "", Meta{}, ErrInvalidUTF8
	}
	eol := "\n"
	if bytes.Contains(content, []byte("\r\n")) {
		eol = "\r\n"
	}
	meta := Meta{
		Hash:   SHA256Hex(raw),
		HasBOM: hasBOM,
		EOL:    eol,
	}
	return NormalizeEOL(string(content)), meta, nil
}

// Encode serializes LF-normalized body text back into the original
// CRLF/LF style and optional UTF-8 BOM recorded in meta.
func Encode(body string, meta Meta) []byte {
	normalized := NormalizeEOL(body)
	text := normalized
	if meta.EOL == "\r\n" {
		text = strings.ReplaceAll(normalized, "\n", "\r\n")
	}
	if !meta.HasBOM {
		return []byte(text)
	}
	out := make([]byte, 0, len(UTF8BOM)+len(text))
	out = append(out, UTF8BOM...)
	out = append(out, text...)
	return out
}

// AtomicWriteFile writes data to a temporary file in the same directory as path,
// syncs it, and atomically renames it into place so a crash cannot leave a
// half-written file.
func AtomicWriteFile(path string, data []byte) error {
	mode := os.FileMode(0o644)
	if info, err := os.Stat(path); err == nil {
		mode = info.Mode().Perm()
	}

	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".easynote-*.tmp")
	if err != nil {
		return fmt.Errorf("create temp file: %w", err)
	}
	tmpPath := tmp.Name()
	cleanup := func() {
		_ = os.Remove(tmpPath)
	}

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("write temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("sync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return fmt.Errorf("close temp file: %w", err)
	}
	_ = os.Chmod(tmpPath, mode)

	var renameErr error
	attempts := 1
	if goruntime.GOOS == "windows" {
		attempts = 6
	}
	for i := 0; i < attempts; i++ {
		renameErr = os.Rename(tmpPath, path)
		if renameErr == nil {
			return nil
		}
		if i+1 < attempts {
			time.Sleep(80 * time.Millisecond)
		}
	}
	cleanup()
	return fmt.Errorf("rename temp file: %w", renameErr)
}

// ReadFile reads and decodes one file on disk without mutating any Store.
func ReadFile(path string) (string, Meta, int64, error) {
	info, err := os.Stat(path)
	if err != nil {
		return "", Meta{}, 0, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", Meta{}, 0, err
	}
	body, meta, err := Decode(raw)
	if err != nil {
		return "", Meta{}, 0, fmt.Errorf("cannot open %q: %w", filepath.Base(path), err)
	}
	return body, meta, info.ModTime().UnixMilli(), nil
}

// Read reads a file and records its encoding/hash metadata in Store.
// When refreshMeta is false, an existing metadata entry is kept so background
// reads cannot clobber the baseline hash of an open dirty document.
func (s *Store) Read(path string, refreshMeta bool) (string, Meta, int64, error) {
	body, meta, ts, err := ReadFile(path)
	if err != nil {
		return "", Meta{}, 0, err
	}
	key := PathKey(path)
	s.mu.Lock()
	if refreshMeta {
		s.meta[key] = meta
	} else if _, exists := s.meta[key]; !exists {
		s.meta[key] = meta
	}
	s.mu.Unlock()
	return body, meta, ts, nil
}

// Write atomically writes body to path, preserving original BOM and EOL style.
// Unless force is true, checks the current on-disk hash against expectedHash
// (falling back to the cached hash) and returns ErrConflict on mismatch.
func (s *Store) Write(path, body, expectedHash string, force bool) (string, string, error) {
	unlock := s.LockPath(path)
	defer unlock()

	key := PathKey(path)

	s.mu.Lock()
	meta, hasMeta := s.meta[key]
	s.mu.Unlock()

	if !hasMeta {
		if raw, err := os.ReadFile(path); err == nil {
			if _, detected, derr := Decode(raw); derr == nil {
				meta = detected
			}
		}
		if meta.EOL == "" {
			meta.EOL = "\n"
		}
	}

	wantHash := expectedHash
	if wantHash == "" {
		wantHash = meta.Hash
	}

	if !force && wantHash != "" {
		diskRaw, err := os.ReadFile(path)
		if err != nil {
			if os.IsNotExist(err) {
				return "", "", ErrConflict
			}
			return "", "", err
		}
		if SHA256Hex(diskRaw) != wantHash {
			return "", "", ErrConflict
		}
	}

	encoded := Encode(body, meta)
	if err := AtomicWriteFile(path, encoded); err != nil {
		return "", "", err
	}

	meta.Hash = SHA256Hex(encoded)
	s.mu.Lock()
	s.meta[key] = meta
	s.mu.Unlock()

	return NormalizeEOL(body), meta.Hash, nil
}

// GetMeta returns the cached Meta for path, if any.
func (s *Store) GetMeta(path string) (Meta, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.meta[PathKey(path)]
	return m, ok
}

// Delete removes cached metadata for path.
func (s *Store) Delete(path string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.meta, PathKey(path))
}

// ClearExcept drops all cached metadata except entries matching keepPaths.
func (s *Store) ClearExcept(keepPaths []string) {
	keep := make(map[string]struct{}, len(keepPaths))
	for _, p := range keepPaths {
		if p != "" {
			keep[PathKey(p)] = struct{}{}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for k := range s.meta {
		if _, ok := keep[k]; !ok {
			delete(s.meta, k)
		}
	}
}

// Rename moves cached metadata from oldPath to newPath.
func (s *Store) Rename(oldPath, newPath string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	oldKey := PathKey(oldPath)
	if m, ok := s.meta[oldKey]; ok {
		delete(s.meta, oldKey)
		s.meta[PathKey(newPath)] = m
	}
}

// MatchesDiskHash reports whether path's current bytes on disk match its cached
// hash in Store (used by the file watcher to ignore self-writes).
func (s *Store) MatchesDiskHash(path string) bool {
	m, ok := s.GetMeta(path)
	if !ok || m.Hash == "" {
		return false
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	return SHA256Hex(raw) == m.Hash
}

// ---- Path & filename helpers ----

func PathKey(p string) string {
	clean := filepath.Clean(p)
	if goruntime.GOOS == "windows" {
		return strings.ToLower(clean)
	}
	return clean
}

func SamePath(a, b string) bool {
	return PathKey(a) == PathKey(b)
}

func IsPathInsideDir(filePath, dirPath string) bool {
	if filePath == "" || dirPath == "" {
		return false
	}
	f := PathKey(filePath)
	d := PathKey(dirPath)
	sep := string(os.PathSeparator)
	if !strings.HasSuffix(d, sep) {
		d += sep
	}
	return strings.HasPrefix(f, d)
}

func IsPathSameOrInsideDir(candidate, root string) bool {
	return SamePath(candidate, root) || IsPathInsideDir(candidate, root)
}

func ContainsPath(s []string, v string) bool {
	for _, x := range s {
		if SamePath(x, v) {
			return true
		}
	}
	return false
}

func RemovePath(s []string, v string) []string {
	out := make([]string, 0, len(s))
	for _, x := range s {
		if !SamePath(x, v) {
			out = append(out, x)
		}
	}
	return out
}

func TitleFromPath(path string) string {
	base := filepath.Base(path)
	return strings.TrimSuffix(base, filepath.Ext(base))
}

func IsMarkdown(name string) bool {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".md", ".markdown", ".mdown", ".mkd":
		return true
	}
	return false
}

const (
	maxFilenameRunes  = 180
	maxUniqueAttempts = 10000
)

func isWindowsReservedName(name string) bool {
	upper := strings.ToUpper(strings.TrimSpace(name))
	if dot := strings.IndexByte(upper, '.'); dot >= 0 {
		upper = upper[:dot]
	}
	switch upper {
	case "CON", "PRN", "AUX", "NUL",
		"COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
		"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9":
		return true
	}
	return false
}

// SanitizeFilename strips characters illegal in Windows/Unix filenames,
// caps overly long names, and avoids reserved Windows device names.
func SanitizeFilename(s string) string {
	s = strings.TrimSpace(s)
	const bad = `<>:"/\|?*`
	out := make([]rune, 0, len(s))
	for _, r := range s {
		if r < 0x20 || strings.ContainsRune(bad, r) {
			out = append(out, '-')
			continue
		}
		out = append(out, r)
		if len(out) >= maxFilenameRunes {
			break
		}
	}
	clean := strings.TrimRight(strings.TrimSpace(string(out)), ". ")
	if clean != "" && isWindowsReservedName(clean) {
		clean += "_"
	}
	return clean
}

func UniqueFilePath(dir, base, ext string) string {
	path := filepath.Join(dir, base+ext)
	for i := 2; i <= maxUniqueAttempts; i++ {
		if _, err := os.Stat(path); err != nil {
			// Return on ErrNotExist, or stop looping on OS errors (e.g. access denied / path too long)
			// so the caller receives the real I/O error instead of spinning forever.
			return path
		}
		path = filepath.Join(dir, fmt.Sprintf("%s-%d%s", base, i, ext))
	}
	return path
}

func UniqueDirPath(parent, base string) string {
	dir := filepath.Join(parent, base)
	for i := 2; i <= maxUniqueAttempts; i++ {
		if _, err := os.Stat(dir); err != nil {
			return dir
		}
		dir = filepath.Join(parent, fmt.Sprintf("%s-%d", base, i))
	}
	return dir
}

func UniqueBackupPath(src string) string {
	candidate := src + ".bak"
	if _, err := os.Stat(candidate); err != nil {
		return candidate
	}
	for i := 2; i <= maxUniqueAttempts; i++ {
		candidate = fmt.Sprintf("%s.bak.%d", src, i)
		if _, err := os.Stat(candidate); err != nil {
			return candidate
		}
	}
	return candidate
}
