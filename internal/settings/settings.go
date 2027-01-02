package settings

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"

	"memo/internal/document"
)

const (
	MaxRecentFiles  = 10
	MaxRecentVaults = 8
)

// ApiConfig holds AI provider connection settings. The API key is stored locally
// only (in settings.json under the user's config dir) and never logged.
type ApiConfig struct {
	Provider  string `json:"provider"`
	APIKey    string `json:"apiKey"`
	BaseURL   string `json:"baseURL"`
	Model     string `json:"model"`
	Stream    bool   `json:"stream"`
	UseEnvKey bool   `json:"useEnvKey"`
	EnvVar    string `json:"envVar"`
}

// Appearance holds reading-comfort and theme-accent preferences.
type Appearance struct {
	Accent            string  `json:"accent"`
	PageBg            string  `json:"pageBg"`
	InkColor          string  `json:"inkColor"`
	AiBubbleBg        string  `json:"aiBubbleBg"`
	ContentWidth      int     `json:"contentWidth"`
	Font              string  `json:"font"`
	CustomFont        string  `json:"customFont"`
	UIFont            string  `json:"uiFont"`
	UICustomFont      string  `json:"uiCustomFont"`
	EditorFont        string  `json:"editorFont"`
	EditorCustomFont  string  `json:"editorCustomFont"`
	PreviewFont       string  `json:"previewFont"`
	PreviewCustomFont string  `json:"previewCustomFont"`
	PreviewColoring   bool    `json:"previewColoring"`
	FontSize          int     `json:"fontSize"`
	LineSpacing       float64 `json:"lineSpacing"`
}

// AiCommand is a user-defined reusable tweak action shown as an overlay chip.
type AiCommand struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Instruction string `json:"instruction"`
}

// AiBehavior holds user-tunable AI tweak settings (persona, tone, etc.).
type AiBehavior struct {
	SystemPrompt     string      `json:"systemPrompt"`
	Tone             string      `json:"tone"`
	Language         string      `json:"language"`
	Verbosity        string      `json:"verbosity"`
	Temperature      float64     `json:"temperature"`
	PreserveMarkdown bool        `json:"preserveMarkdown"`
	AiOverlayFixed   bool        `json:"aiOverlayFixed"`
	AiFlipAbove      bool        `json:"aiFlipAbove"`
	Commands         []AiCommand `json:"commands"`
}

// UpdateSettings configures automatic GitHub release checks and skipped versions.
type UpdateSettings struct {
	AutoCheck      bool   `json:"autoCheck"`
	SkippedVersion string `json:"skippedVersion,omitempty"`
	LastCheckedAt  string `json:"lastCheckedAt,omitempty"`
	ETag           string `json:"etag,omitempty"`
}

// Settings is the full persisted preference set.
type Settings struct {
	Theme        string         `json:"theme"`  // light | dark | system
	Dir          string         `json:"dir"`    // ltr | rtl
	Layout       string         `json:"layout"` // classic | three-pane | focus
	VaultPath    string         `json:"vaultPath"`
	RecentFiles  []string       `json:"recentFiles"`
	RecentVaults []string       `json:"recentVaults"`
	Appearance   Appearance     `json:"appearance"`
	API          ApiConfig      `json:"api"`
	AI           AiBehavior     `json:"ai"`
	Update       UpdateSettings `json:"update"`
}

// Default returns the default EasyNote settings.
func Default() Settings {
	return Settings{
		Theme:       "dark",
		Dir:         "ltr",
		Layout:      "classic",
		VaultPath:    "",
		RecentFiles:  []string{},
		RecentVaults: []string{},
		Appearance: Appearance{
			Accent:            "#e0613a",
			PageBg:            "",
			InkColor:          "",
			AiBubbleBg:        "",
			ContentWidth:      680,
			Font:              "sans",
			CustomFont:        "",
			UIFont:            "sans",
			UICustomFont:      "",
			EditorFont:        "sans",
			EditorCustomFont:  "",
			PreviewFont:       "sans",
			PreviewCustomFont: "",
			PreviewColoring:   false,
			FontSize:          16,
			LineSpacing:       1.7,
		},
		API: ApiConfig{
			Provider:  "OpenAI-compatible",
			BaseURL:   "https://api.openai.com/v1",
			Model:     "gpt-4o-mini",
			Stream:    false,
			UseEnvKey: false,
			EnvVar:    "OPENAI_API_KEY",
		},
		AI: AiBehavior{
			SystemPrompt:     "",
			Tone:             "neutral",
			Language:         "",
			Verbosity:        "balanced",
			Temperature:      0.4,
			PreserveMarkdown: true,
			AiOverlayFixed:   false,
			AiFlipAbove:      false,
			Commands: []AiCommand{
				{ID: "improve", Label: "Improve writing", Instruction: "improve"},
				{ID: "summarize", Label: "Summarize", Instruction: "summarize"},
				{ID: "formal", Label: "Make formal", Instruction: "formal"},
				{ID: "translate", Label: "Translate", Instruction: "Translate this text to English."},
				{ID: "grammar", Label: "Fix grammar", Instruction: "grammar"},
			},
		},
		Update: UpdateSettings{
			AutoCheck: true,
		},
	}
}

// Store owns the persisted Settings under dataDir/settings.json.
type Store struct {
	mu      sync.Mutex
	dataDir string
	current Settings
}

// NewStore creates a settings Store targeting dataDir (initialized with defaults).
func NewStore(dataDir string) *Store {
	return &Store{
		dataDir: dataDir,
		current: Default(),
	}
}

// Path returns the path to settings.json.
func (s *Store) Path() string {
	return filepath.Join(s.dataDir, "settings.json")
}

// Load reads settings.json from disk, creating it with defaults if missing.
func (s *Store) Load() {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.current = Default()
	data, err := os.ReadFile(s.Path())
	if err != nil {
		s.persistLocked()
		return
	}
	// Clear split font fields before unmarshaling so older settings.json files
	// that only stored font/customFont inherit them seamlessly.
	s.current.Appearance.EditorFont = ""
	s.current.Appearance.PreviewFont = ""
	_ = json.Unmarshal(data, &s.current)

	ap := &s.current.Appearance
	if ap.Font == "" {
		ap.Font = "sans"
	}
	if ap.UIFont == "" {
		ap.UIFont = "sans"
	}
	if ap.EditorFont == "" {
		ap.EditorFont = ap.Font
		ap.EditorCustomFont = ap.CustomFont
	}
	if ap.PreviewFont == "" {
		ap.PreviewFont = ap.Font
		ap.PreviewCustomFont = ap.CustomFont
	}
	if s.current.RecentFiles == nil {
		s.current.RecentFiles = []string{}
	}
	if s.current.RecentVaults == nil {
		s.current.RecentVaults = []string{}
	}
}

func (s *Store) persistLocked() {
	if s.dataDir == "" {
		return
	}
	if s.current.RecentFiles == nil {
		s.current.RecentFiles = []string{}
	}
	if s.current.RecentVaults == nil {
		s.current.RecentVaults = []string{}
	}
	data, err := json.MarshalIndent(s.current, "", "  ")
	if err != nil {
		return
	}
	_ = document.AtomicWriteFile(s.Path(), data)
}

// Get returns a snapshot of the current Settings.
func (s *Store) Get() Settings {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.current
	out.RecentFiles = append([]string{}, s.current.RecentFiles...)
	out.RecentVaults = append([]string{}, s.current.RecentVaults...)
	return out
}

// Save replaces user preferences while preserving backend-managed VaultPath,
// RecentFiles, RecentVaults, and update metadata so debounced UI saves cannot clobber them.
func (s *Store) Save(in Settings) Settings {
	s.mu.Lock()
	defer s.mu.Unlock()
	in.VaultPath = s.current.VaultPath
	in.RecentFiles = append([]string{}, s.current.RecentFiles...)
	in.RecentVaults = append([]string{}, s.current.RecentVaults...)
	in.Update.LastCheckedAt = s.current.Update.LastCheckedAt
	in.Update.ETag = s.current.Update.ETag
	in.Update.SkippedVersion = s.current.Update.SkippedVersion
	s.current = in
	s.persistLocked()
	return s.current
}

// Update returns a copy of the persisted update settings.
func (s *Store) Update() UpdateSettings {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.current.Update
}

// SetUpdateMeta persists the last-check timestamp and GitHub ETag if changed.
func (s *Store) SetUpdateMeta(lastCheckedAt, etag string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current.Update.LastCheckedAt == lastCheckedAt && s.current.Update.ETag == etag {
		return
	}
	s.current.Update.LastCheckedAt = lastCheckedAt
	s.current.Update.ETag = etag
	s.persistLocked()
}

// SetSkippedVersion records a release version to suppress silent update notifications for.
func (s *Store) SetSkippedVersion(version string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current.Update.SkippedVersion == version {
		return
	}
	s.current.Update.SkippedVersion = version
	s.persistLocked()
}

// VaultPath returns the configured vault root directory.
func (s *Store) VaultPath() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.current.VaultPath
}

// SetVaultPath updates and persists VaultPath, recording non-empty paths in RecentVaults.
func (s *Store) SetVaultPath(path string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.current.VaultPath = path
	if path != "" {
		next := make([]string, 0, MaxRecentVaults)
		next = append(next, path)
		for _, p := range s.current.RecentVaults {
			if !document.SamePath(p, path) {
				next = append(next, p)
				if len(next) >= MaxRecentVaults {
					break
				}
			}
		}
		s.current.RecentVaults = next
	}
	s.persistLocked()
}

// RecentVaults returns a copy of the persisted recently used vault directories.
func (s *Store) RecentVaults() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.current.RecentVaults) == 0 {
		return []string{}
	}
	return append([]string{}, s.current.RecentVaults...)
}

// RemoveRecentVault drops path from RecentVaults if present and persists.
func (s *Store) RemoveRecentVault(path string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !document.ContainsPath(s.current.RecentVaults, path) {
		return
	}
	s.current.RecentVaults = document.RemovePath(s.current.RecentVaults, path)
	s.persistLocked()
}

// RecentFiles returns a copy of the persisted recent quick-open file paths.
func (s *Store) RecentFiles() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.current.RecentFiles) == 0 {
		return []string{}
	}
	return append([]string{}, s.current.RecentFiles...)
}

// AddRecentFile moves path to the front of RecentFiles and persists.
func (s *Store) AddRecentFile(path string) {
	if path == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	next := make([]string, 0, MaxRecentFiles)
	next = append(next, path)
	for _, p := range s.current.RecentFiles {
		if !document.SamePath(p, path) {
			next = append(next, p)
			if len(next) >= MaxRecentFiles {
				break
			}
		}
	}
	s.current.RecentFiles = next
	s.persistLocked()
}

// RemoveRecentFile drops path from RecentFiles if present and persists.
func (s *Store) RemoveRecentFile(path string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !document.ContainsPath(s.current.RecentFiles, path) {
		return
	}
	s.current.RecentFiles = document.RemovePath(s.current.RecentFiles, path)
	s.persistLocked()
}

// RenameRecentFile updates a path inside RecentFiles when a file is renamed on disk.
func (s *Store) RenameRecentFile(oldPath, newPath string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	changed := false
	for i, p := range s.current.RecentFiles {
		if document.SamePath(p, oldPath) {
			s.current.RecentFiles[i] = newPath
			changed = true
		}
	}
	if changed {
		s.persistLocked()
	}
}

// ClearRecentFiles empties RecentFiles and persists.
func (s *Store) ClearRecentFiles() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.current.RecentFiles = []string{}
	s.persistLocked()
}
