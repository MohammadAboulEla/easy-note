// Document editing, lazy loading, and persistence state hook.
// Tracks per-document draft/savedContent/baseHash/saving/error/loaded, derives
// dirty as `draft !== savedContent`, debounces vault saves independently per
// doc, and serializes concurrent saves per document.
import { MutableRefObject, useCallback, useEffect, useRef, useState } from 'react';
import { ForceUpdateNote, ReadNote, ReloadNote, UpdateNote } from '../../wailsjs/go/main/App';
import { vault } from '../../wailsjs/go/models';

export type Note = vault.Note;

const AUTOSAVE_MS = 500;

export interface DocState {
  draft: string;
  savedContent: string;
  baseHash: string;
  saving: boolean;
  error: string | null;
  loaded: boolean;
  loading: boolean;
  // Stable editor session id preserved across Add to Vault and Rename so the
  // editor keeps cursor position and undo history.
  sessionId: number;
  // Incremented when disk content replaces the draft (e.g. initial load or
  // Conflict -> Reload) so the Editor resets undo history.
  version: number;
}

export type SaveOutcome =
  | { status: 'saved'; id: string }
  | { status: 'clean'; id: string }
  | { status: 'conflict'; id: string; title: string }
  | { status: 'error'; id: string; message: string };

export function normalizeEOL(text: string): string {
  if (!text || !text.includes('\r')) return text ?? '';
  return text.replace(/\r\n?/g, '\n');
}

export function isQuickOpenNote(note: Pick<Note, 'linked' | 'folderId'>): boolean {
  return Boolean(note.linked && !note.folderId);
}

// Derived dirty check — never stored as a separate boolean flag.
export function isDocDirty(doc: DocState | undefined): boolean {
  return Boolean(doc && doc.loaded && doc.draft !== doc.savedContent);
}

export function extractErrorMessage(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return 'Unknown error';
}

function isConflictError(message: string): boolean {
  return message.includes('CONFLICT:');
}

export interface DocumentsApi {
  docs: Record<string, DocState>;
  getDoc: (id: string) => DocState | undefined;
  isDirty: (id: string) => boolean;
  syncNotes: (nextNotes: Note[]) => void;
  registerNote: (note: Note) => void;
  promoteDoc: (oldId: string, newNote: Note) => void;
  renameDoc: (oldId: string, newId: string) => void;
  loadDoc: (id: string) => Promise<Note | null>;
  edit: (id: string, body: string) => void;
  save: (id: string, opts?: { force?: boolean }) => Promise<SaveOutcome>;
  saveAllVault: () => Promise<SaveOutcome[]>;
  reloadDoc: (id: string) => Promise<Note | null>;
  discardDoc: (id: string) => void;
  dropDoc: (id: string) => void;
  waitPendingSave: (id: string) => Promise<void>;
}

export function useDocuments(
  notesRef: MutableRefObject<Note[]>,
  onNoteSaved: (id: string, updated: Note) => void,
  onConflict: (id: string, title: string) => void,
): DocumentsApi {
  const [docs, setDocs] = useState<Record<string, DocState>>({});
  const docsRef = useRef<Record<string, DocState>>({});
  const nextSessionIdRef = useRef(1);
  const timersRef = useRef<Map<string, number>>(new Map());
  const queuesRef = useRef<Map<string, Promise<SaveOutcome>>>(new Map());
  const loadingPromisesRef = useRef<Map<string, Promise<Note | null>>>(new Map());

  const updateDocs = useCallback((fn: (prev: Record<string, DocState>) => Record<string, DocState>) => {
    const next = fn(docsRef.current);
    docsRef.current = next;
    setDocs(next);
  }, []);

  const clearTimer = useCallback((id: string) => {
    const t = timersRef.current.get(id);
    if (t !== undefined) {
      window.clearTimeout(t);
      timersRef.current.delete(id);
    }
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const t of timers.values()) window.clearTimeout(t);
      timers.clear();
    };
  }, []);

  const saveRef = useRef<(id: string, opts?: { force?: boolean }) => Promise<SaveOutcome>>();

  const scheduleAutosave = useCallback((id: string) => {
    clearTimer(id);
    const t = window.setTimeout(() => {
      timersRef.current.delete(id);
      void saveRef.current?.(id);
    }, AUTOSAVE_MS);
    timersRef.current.set(id, t);
  }, [clearTimer]);

  const save = useCallback((id: string, opts?: { force?: boolean }): Promise<SaveOutcome> => {
    const force = Boolean(opts?.force);
    clearTimer(id);

    const prev = queuesRef.current.get(id) ?? Promise.resolve<SaveOutcome>({ status: 'clean', id });
    const run = prev
      .catch((): SaveOutcome => ({ status: 'clean', id }))
      .then(async (): Promise<SaveOutcome> => {
        const note = notesRef.current.find(n => n.id === id);
        const doc = docsRef.current[id];
        if (!note || !doc || !doc.loaded) return { status: 'clean', id };

        const sentBody = doc.draft;
        const sentHash = doc.baseHash;
        if (!force && sentBody === doc.savedContent && !doc.error) {
          return { status: 'clean', id };
        }

        updateDocs(cur => {
          const entry = cur[id];
          if (!entry) return cur;
          return { ...cur, [id]: { ...entry, saving: true, error: null } };
        });

        try {
          const payload = vault.Note.createFrom({
            ...note,
            body: sentBody,
            hash: sentHash,
            loaded: true,
          });
          const updated = force
            ? await ForceUpdateNote(payload)
            : await UpdateNote(payload);

          const nextHash = updated.hash ?? sentHash;
          updateDocs(cur => {
            const entry = cur[id];
            if (!entry) return cur;
            return {
              ...cur,
              [id]: {
                ...entry,
                savedContent: sentBody,
                baseHash: nextHash,
                saving: false,
                error: null,
              },
            };
          });
          onNoteSaved(id, updated);

          const after = docsRef.current[id];
          if (
            after
            && after.draft !== after.savedContent
            && !isQuickOpenNote(note)
            && !timersRef.current.has(id)
          ) {
            scheduleAutosave(id);
          }

          return { status: 'saved', id };
        } catch (err) {
          const msg = extractErrorMessage(err);
          if (isConflictError(msg)) {
            updateDocs(cur => {
              const entry = cur[id];
              if (!entry) return cur;
              return { ...cur, [id]: { ...entry, saving: false, error: 'File changed on disk' } };
            });
            const title = note.title || 'Untitled';
            onConflict(id, title);
            return { status: 'conflict', id, title };
          }
          updateDocs(cur => {
            const entry = cur[id];
            if (!entry) return cur;
            return { ...cur, [id]: { ...entry, saving: false, error: msg } };
          });
          return { status: 'error', id, message: msg };
        }
      });

    queuesRef.current.set(id, run);
    return run;
  }, [clearTimer, notesRef, onConflict, onNoteSaved, scheduleAutosave, updateDocs]);

  saveRef.current = save;

  // On-demand content load for a note scanned lazily (loaded === false).
  const loadDoc = useCallback(async (id: string): Promise<Note | null> => {
    const existing = docsRef.current[id];
    if (existing?.loaded) {
      const note = notesRef.current.find(n => n.id === id);
      return note ?? null;
    }
    const inflight = loadingPromisesRef.current.get(id);
    if (inflight) return inflight;

    updateDocs(prev => {
      const cur = prev[id];
      return {
        ...prev,
        [id]: cur
          ? { ...cur, loading: true, error: null }
          : {
            draft: '',
            savedContent: '',
            baseHash: '',
            saving: false,
            error: null,
            loaded: false,
            loading: true,
            sessionId: nextSessionIdRef.current++,
            version: 0,
          },
      };
    });

    const p = (async (): Promise<Note | null> => {
      try {
        const fresh = await ReadNote(id);
        const normalized = normalizeEOL(fresh.body);
        updateDocs(prev => {
          const cur = prev[id];
          // If the doc disappeared while loading, ignore the late response.
          if (!cur && !notesRef.current.some(n => n.id === id)) return prev;
          return {
            ...prev,
            [id]: {
              draft: normalized,
              savedContent: normalized,
              baseHash: fresh.hash ?? '',
              saving: false,
              error: null,
              loaded: true,
              loading: false,
              sessionId: cur?.sessionId ?? nextSessionIdRef.current++,
              version: (cur?.version ?? 0) + 1,
            },
          };
        });
        onNoteSaved(id, fresh);
        return fresh;
      } catch (err) {
        const msg = extractErrorMessage(err);
        updateDocs(prev => {
          const cur = prev[id];
          if (!cur) return prev;
          return { ...prev, [id]: { ...cur, loading: false, error: msg } };
        });
        return null;
      } finally {
        loadingPromisesRef.current.delete(id);
      }
    })();

    loadingPromisesRef.current.set(id, p);
    return p;
  }, [notesRef, onNoteSaved, updateDocs]);

  const syncNotes = useCallback((nextNotes: Note[]) => {
    const validIds = new Set(nextNotes.map(n => n.id));
    for (const id of Array.from(timersRef.current.keys())) {
      if (!validIds.has(id)) clearTimer(id);
    }
    for (const id of Array.from(queuesRef.current.keys())) {
      if (!validIds.has(id)) queuesRef.current.delete(id);
    }

    updateDocs(prev => {
      const next: Record<string, DocState> = {};
      for (const n of nextNotes) {
        const existing = prev[n.id];
        if (!n.loaded) {
          // Lazy metadata scan: keep any already-loaded state (clean or dirty)
          // intact instead of wiping content or forcing a redundant disk read.
          if (existing) {
            next[n.id] = existing;
          } else {
            next[n.id] = {
              draft: '',
              savedContent: '',
              baseHash: '',
              saving: false,
              error: null,
              loaded: false,
              loading: false,
              sessionId: nextSessionIdRef.current++,
              version: 0,
            };
          }
          continue;
        }

        const normalized = normalizeEOL(n.body);
        const hash = n.hash ?? '';
        if (!existing) {
          next[n.id] = {
            draft: normalized,
            savedContent: normalized,
            baseHash: hash,
            saving: false,
            error: null,
            loaded: true,
            loading: false,
            sessionId: nextSessionIdRef.current++,
            version: 0,
          };
        } else if (existing.draft !== existing.savedContent || existing.saving) {
          next[n.id] = existing;
        } else {
          const changed = existing.savedContent !== normalized;
          next[n.id] = {
            draft: normalized,
            savedContent: normalized,
            baseHash: hash,
            saving: false,
            error: null,
            loaded: true,
            loading: false,
            sessionId: existing.sessionId,
            version: changed ? existing.version + 1 : existing.version,
          };
        }
      }
      return next;
    });
  }, [clearTimer, updateDocs]);

  const registerNote = useCallback((note: Note) => {
    const normalized = normalizeEOL(note.body);
    const hash = note.hash ?? '';
    updateDocs(prev => ({
      ...prev,
      [note.id]: {
        draft: normalized,
        savedContent: normalized,
        baseHash: hash,
        saving: false,
        error: null,
        loaded: note.loaded ?? true,
        loading: false,
        sessionId: nextSessionIdRef.current++,
        version: 0,
      },
    }));
  }, [updateDocs]);

  // promoteDoc transfers a quick-open document's sessionId and version onto its
  // new vault note after Add to Vault, preserving editor cursor and undo history.
  const promoteDoc = useCallback((oldId: string, newNote: Note) => {
    clearTimer(oldId);
    queuesRef.current.delete(oldId);
    const normalized = normalizeEOL(newNote.body);
    updateDocs(prev => {
      const oldDoc = prev[oldId];
      const next = { ...prev };
      delete next[oldId];
      next[newNote.id] = {
        draft: normalized,
        savedContent: normalized,
        baseHash: newNote.hash ?? '',
        saving: false,
        error: null,
        loaded: true,
        loading: false,
        sessionId: oldDoc ? oldDoc.sessionId : nextSessionIdRef.current++,
        version: oldDoc ? oldDoc.version : 0,
      };
      return next;
    });
  }, [clearTimer, updateDocs]);

  // renameDoc moves an existing DocState (including draft, savedContent, and
  // sessionId) to its new note ID after a file rename on disk.
  const renameDoc = useCallback((oldId: string, newId: string) => {
    if (oldId === newId) return;
    clearTimer(oldId);
    queuesRef.current.delete(oldId);
    updateDocs(prev => {
      const oldDoc = prev[oldId];
      if (!oldDoc) return prev;
      const next = { ...prev };
      delete next[oldId];
      next[newId] = oldDoc;
      return next;
    });
  }, [clearTimer, updateDocs]);

  const edit = useCallback((id: string, body: string) => {
    const normalized = normalizeEOL(body);
    const current = docsRef.current[id];
    if (current && current.draft === normalized) return;

    updateDocs(prev => {
      const entry = prev[id];
      if (!entry) {
        return {
          ...prev,
          [id]: {
            draft: normalized,
            savedContent: '',
            baseHash: '',
            saving: false,
            error: null,
            loaded: true,
            loading: false,
            sessionId: nextSessionIdRef.current++,
            version: 0,
          },
        };
      }
      return {
        ...prev,
        [id]: { ...entry, draft: normalized, error: null },
      };
    });

    const note = notesRef.current.find(n => n.id === id);
    if (note && !isQuickOpenNote(note)) {
      scheduleAutosave(id);
    }
  }, [notesRef, scheduleAutosave, updateDocs]);

  const saveAllVault = useCallback(async (): Promise<SaveOutcome[]> => {
    const targets = notesRef.current.filter(n => {
      if (isQuickOpenNote(n)) return false;
      const doc = docsRef.current[n.id];
      return isDocDirty(doc) || Boolean(doc?.saving) || timersRef.current.has(n.id);
    });
    const results: SaveOutcome[] = [];
    for (const n of targets) {
      results.push(await save(n.id));
    }
    return results;
  }, [notesRef, save]);

  const reloadDoc = useCallback(async (id: string): Promise<Note | null> => {
    clearTimer(id);
    const pending = queuesRef.current.get(id);
    if (pending) {
      await pending.catch(() => undefined);
    }
    const fresh = await ReloadNote(id);
    const normalized = normalizeEOL(fresh.body);
    updateDocs(prev => {
      const existing = prev[id];
      return {
        ...prev,
        [id]: {
          draft: normalized,
          savedContent: normalized,
          baseHash: fresh.hash ?? '',
          saving: false,
          error: null,
          loaded: true,
          loading: false,
          sessionId: existing?.sessionId ?? nextSessionIdRef.current++,
          version: (existing?.version ?? 0) + 1,
        },
      };
    });
    onNoteSaved(id, fresh);
    return fresh;
  }, [clearTimer, onNoteSaved, updateDocs]);

  const discardDoc = useCallback((id: string) => {
    clearTimer(id);
    updateDocs(prev => {
      const existing = prev[id];
      if (!existing) return prev;
      return {
        ...prev,
        [id]: {
          ...existing,
          draft: existing.savedContent,
          error: null,
          version: existing.version + 1,
        },
      };
    });
  }, [clearTimer, updateDocs]);

  const dropDoc = useCallback((id: string) => {
    clearTimer(id);
    queuesRef.current.delete(id);
    updateDocs(prev => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, [clearTimer, updateDocs]);

  const waitPendingSave = useCallback(async (id: string) => {
    clearTimer(id);
    const pending = queuesRef.current.get(id);
    if (pending) {
      await pending.catch(() => undefined);
    }
  }, [clearTimer]);

  const getDoc = useCallback((id: string) => docsRef.current[id], []);
  const isDirty = useCallback((id: string) => isDocDirty(docsRef.current[id]), []);

  return {
    docs,
    getDoc,
    isDirty,
    syncNotes,
    registerNote,
    promoteDoc,
    renameDoc,
    loadDoc,
    edit,
    save,
    saveAllVault,
    reloadDoc,
    discardDoc,
    dropDoc,
    waitPendingSave,
  };
}
