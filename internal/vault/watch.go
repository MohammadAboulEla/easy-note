package vault

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
	"memo/internal/document"
)

const watchDebounce = 150 * time.Millisecond

// Watcher recursively watches the vault directory with fsnotify, debounces
// event bursts, suppresses self-writes via document.Store hash comparison, and
// invokes onEvent for external tree changes and file modifications.
type Watcher struct {
	lifecycleMu sync.Mutex
	mu          sync.Mutex
	root        string
	docs        *document.Store
	onEvent     func(WatchEvent)
	fsw         *fsnotify.Watcher
	stopCh      chan struct{}
	doneCh      chan struct{}
}

// NewWatcher creates a stopped Watcher. Call SetRoot to begin watching a vault.
func NewWatcher(docs *document.Store, onEvent func(WatchEvent)) *Watcher {
	return &Watcher{
		docs:    docs,
		onEvent: onEvent,
	}
}

// SetRoot switches the watched vault root (or stops watching if rootDir is "").
func (w *Watcher) SetRoot(rootDir string) error {
	w.lifecycleMu.Lock()
	defer w.lifecycleMu.Unlock()

	w.mu.Lock()
	if rootDir != "" {
		if abs, err := filepath.Abs(rootDir); err == nil {
			rootDir = abs
		}
	}
	if w.fsw != nil && document.SamePath(w.root, rootDir) {
		w.mu.Unlock()
		return nil
	}
	w.stopLocked()
	if rootDir == "" {
		w.mu.Unlock()
		return nil
	}
	info, err := os.Stat(rootDir)
	if err != nil || !info.IsDir() {
		w.mu.Unlock()
		return err
	}

	fsw, err := fsnotify.NewWatcher()
	if err != nil {
		w.mu.Unlock()
		return err
	}
	addDirsRecursive(fsw, rootDir)

	stopCh := make(chan struct{})
	doneCh := make(chan struct{})
	w.root = rootDir
	w.fsw = fsw
	w.stopCh = stopCh
	w.doneCh = doneCh
	w.mu.Unlock()

	go w.loop(fsw, stopCh, doneCh)
	return nil
}

// Close stops any active watcher and waits for its goroutine to exit.
func (w *Watcher) Close() {
	w.lifecycleMu.Lock()
	defer w.lifecycleMu.Unlock()

	w.mu.Lock()
	w.stopLocked()
	w.mu.Unlock()
}

func (w *Watcher) stopLocked() {
	if w.fsw == nil {
		return
	}
	close(w.stopCh)
	_ = w.fsw.Close()
	done := w.doneCh
	w.fsw = nil
	w.root = ""
	w.stopCh = nil
	w.doneCh = nil
	w.mu.Unlock()
	<-done
	w.mu.Lock()
}

func addDirsRecursive(fsw *fsnotify.Watcher, root string) {
	_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil || !d.IsDir() {
			return nil
		}
		if !document.SamePath(p, root) && strings.HasPrefix(d.Name(), ".") {
			return filepath.SkipDir
		}
		_ = fsw.Add(p)
		return nil
	})
}

func isTempFile(name string) bool {
	base := filepath.Base(name)
	return strings.HasPrefix(base, ".easynote-") && strings.HasSuffix(base, ".tmp")
}

func (w *Watcher) loop(fsw *fsnotify.Watcher, stopCh <-chan struct{}, doneCh chan<- struct{}) {
	defer close(doneCh)

	var (
		pendingTree bool
		pendingMod  = make(map[string]string) // pathKey -> original path
		timer       = time.NewTimer(time.Hour)
		timerActive = false
	)
	if !timer.Stop() {
		select {
		case <-timer.C:
		default:
		}
	}

	arm := func() {
		if !timerActive {
			timer.Reset(watchDebounce)
			timerActive = true
		} else {
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			timer.Reset(watchDebounce)
		}
	}

	flush := func() {
		timerActive = false
		emitTree := pendingTree
		pendingTree = false
		mods := pendingMod
		pendingMod = make(map[string]string)

		if emitTree && w.onEvent != nil {
			w.onEvent(WatchEvent{Kind: "tree"})
		}
		for _, p := range mods {
			// Skip if the file no longer exists (e.g. removed right after write).
			if info, err := os.Stat(p); err != nil || info.IsDir() {
				continue
			}
			// Suppress self-writes: if disk bytes match what EasyNote last read/wrote,
			// there is no external modification to reload or prompt for.
			if w.docs != nil && w.docs.MatchesDiskHash(p) {
				continue
			}
			if w.onEvent != nil {
				w.onEvent(WatchEvent{Kind: "modified", Path: p, ID: NoteID(p)})
			}
		}
	}

	for {
		select {
		case <-stopCh:
			timer.Stop()
			return

		case <-timer.C:
			flush()

		case ev, ok := <-fsw.Events:
			if !ok {
				timer.Stop()
				return
			}
			name := ev.Name
			if name == "" || isTempFile(name) {
				continue
			}
			base := filepath.Base(name)
			if strings.HasPrefix(base, ".") {
				continue
			}

			// Watch newly created subdirectories recursively.
			if ev.Op&fsnotify.Create != 0 {
				if info, err := os.Stat(name); err == nil && info.IsDir() {
					addDirsRecursive(fsw, name)
					pendingTree = true
					arm()
					continue
				}
			}

			if document.IsMarkdown(name) {
				if ev.Op&(fsnotify.Create|fsnotify.Remove|fsnotify.Rename) != 0 {
					pendingTree = true
				}
				if ev.Op&(fsnotify.Write|fsnotify.Create) != 0 {
					abs, err := filepath.Abs(name)
					if err != nil {
						abs = name
					}
					pendingMod[document.PathKey(abs)] = abs
				}
				arm()
				continue
			}

			// Directory removal or rename (stat fails on removed dir, so treat non-md
			// Create/Remove/Rename conservatively as a possible folder change).
			if ev.Op&(fsnotify.Remove|fsnotify.Rename) != 0 {
				pendingTree = true
				arm()
			}

		case _, ok := <-fsw.Errors:
			if !ok {
				timer.Stop()
				return
			}
		}
	}
}
