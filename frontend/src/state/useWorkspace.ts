// Workspace hook: loads the vault tree and session quick-open files from Go,
// loads file contents on demand, reacts to fsnotify watch events, and exposes
// vault, rename, move, recent-file, and Add to Vault operations.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AddToVault, ClearRecentFiles, CloseLink, CreateNote, CreateSubfolder,
  DeleteNote, GetInitialNote, GetWorkspace, ListVaultDirs, MoveNote,
  NewFolderOnDisk, OpenFile, OpenFilePath, OpenFolder, RemoveRecentVault, RenameNote, SelectVault,
} from '../../wailsjs/go/main/App';
import { EventsOn } from '../../wailsjs/runtime/runtime';
import { vault } from '../../wailsjs/go/models';
import {
  DocState, SaveOutcome, extractErrorMessage, isDocDirty, isQuickOpenNote,
  normalizeEOL, useDocuments,
} from './useDocuments';

export type Note = vault.Note;
export type Folder = vault.Folder;
export type VaultDir = vault.VaultDir;
export type { DocState, SaveOutcome };
export { isQuickOpenNote, isDocDirty };

export interface ConflictInfo {
  id: string;
  title: string;
}

export interface WorkspaceApi {
  folders: Folder[];
  notes: Note[];
  docs: Record<string, DocState>;
  vaultPath: string;
  recentFiles: string[];
  recentVaults: string[];
  vaultCandidates: string[];
  activeId: string | null;
  activeNote: Note | null;
  activeDoc: DocState | null;
  freshNoteId: string | null;
  loaded: boolean;
  conflict: ConflictInfo | null;
  openError: string | null;
  clearConflict: () => void;
  clearOpenError: () => void;
  isDirty: (id: string) => boolean;
  isQuickOpen: (note: Pick<Note, 'linked' | 'folderId'>) => boolean;
  select: (id: string) => void;
  ensureLoaded: (id: string) => Promise<Note | null>;
  newNote: (folderId?: string) => Promise<void>;
  newFolder: (name?: string) => Promise<void>;
  newSubfolder: (parentFolderId: string, name?: string) => Promise<void>;
  renameNote: (id: string, title: string) => Promise<void>;
  removeNote: (id: string) => Promise<void>;
  removeFolder: (id: string) => Promise<void>;
  moveNote: (id: string, targetFolderId: string) => Promise<void>;
  setBody: (id: string, body: string) => void;
  saveNote: (id: string, opts?: { force?: boolean }) => Promise<SaveOutcome>;
  saveActive: () => Promise<SaveOutcome | null>;
  saveAllVault: () => Promise<SaveOutcome[]>;
  reloadNote: (id: string) => Promise<void>;
  discardNote: (id: string) => void;
  dirtyQuickOpenNotes: () => Note[];
  openFolder: () => Promise<void>;
  openFile: () => Promise<void>;
  openFilePath: (path: string) => Promise<void>;
  clearRecentFiles: () => Promise<void>;
  selectVault: (dir: string) => Promise<void>;
  removeRecentVault: (dir: string) => Promise<void>;
  listVaultDirs: () => Promise<VaultDir[]>;
  addToVault: (sourceId: string, destDir: string, move: boolean) => Promise<Note>;
  closeLink: (id: string) => Promise<void>;
}

export function useWorkspace(): WorkspaceApi {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [rawNotes, setRawNotes] = useState<Note[]>([]);
  const [vaultPath, setVaultPath] = useState('');
  const [recentFiles, setRecentFiles] = useState<string[]>([]);
  const [recentVaults, setRecentVaults] = useState<string[]>([]);
  const [vaultCandidates, setVaultCandidates] = useState<string[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [freshNoteId, setFreshNoteId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [conflict, setConflict] = useState<ConflictInfo | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  const rawNotesRef = useRef<Note[]>([]);
  rawNotesRef.current = rawNotes;
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;

  const onNoteSaved = useCallback((id: string, updated: Note) => {
    setRawNotes(prev => prev.map(n => (n.id === id
      ? vault.Note.createFrom({
        ...n,
        title: updated.title,
        body: normalizeEOL(updated.body),
        updatedAt: updated.updatedAt,
        hash: updated.hash,
        loaded: true,
      })
      : n)));
  }, []);

  const onConflict = useCallback((id: string, title: string) => {
    setConflict(cur => cur ?? { id, title });
  }, []);

  const docsApi = useDocuments(rawNotesRef, onNoteSaved, onConflict);
  const {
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
  } = docsApi;

  const notes = useMemo(() => rawNotes.map(n => {
    const doc = docs[n.id];
    if (!doc || !doc.loaded) return n;
    return vault.Note.createFrom({ ...n, body: doc.draft, loaded: true });
  }), [rawNotes, docs]);

  const reload = useCallback(async (selectId?: string) => {
    const ws = await GetWorkspace();
    const nextNotes = ws.notes ?? [];
    setFolders(ws.folders ?? []);
    setVaultPath(ws.vaultPath ?? '');
    setRecentFiles(ws.recentFiles ?? []);
    setRecentVaults(ws.recentVaults ?? []);
    setVaultCandidates(ws.vaultCandidates ?? []);
    rawNotesRef.current = nextNotes;
    setRawNotes(nextNotes);
    syncNotes(nextNotes);
    if (selectId) setFreshNoteId(null);
    setActiveId(cur => {
      if (selectId && nextNotes.some(n => n.id === selectId)) return selectId;
      if (cur && nextNotes.some(n => n.id === cur)) return cur;
      return nextNotes[0]?.id ?? null;
    });
    setLoaded(true);
  }, [syncNotes]);

  // Load the active note's file contents on demand whenever selection changes.
  useEffect(() => {
    if (!activeId) return;
    const doc = getDoc(activeId);
    if (!doc || (!doc.loaded && !doc.loading)) {
      void loadDoc(activeId);
    }
  }, [activeId, getDoc, loadDoc]);

  const openFolder = useCallback(async () => {
    const results = await saveAllVault();
    if (results.some(r => r.status === 'conflict' || r.status === 'error')) return;
    const dir = await OpenFolder();
    if (dir) await reload();
  }, [reload, saveAllVault]);

  const openFile = useCallback(async () => {
    try {
      const id = await OpenFile();
      if (id) await reload(id);
    } catch (err) {
      setOpenError(extractErrorMessage(err));
    }
  }, [reload]);

  const openFilePath = useCallback(async (path: string) => {
    try {
      const id = await OpenFilePath(path);
      if (id) await reload(id);
    } catch (err) {
      setOpenError(extractErrorMessage(err));
      await reload();
    }
  }, [reload]);

  const clearRecentFiles = useCallback(async () => {
    await ClearRecentFiles();
    setRecentFiles([]);
  }, []);

  const selectVault = useCallback(async (dir: string) => {
    const results = await saveAllVault();
    if (results.some(r => r.status === 'conflict' || r.status === 'error')) return;
    try {
      await SelectVault(dir);
      await reload();
    } catch (err) {
      setOpenError(extractErrorMessage(err));
      await reload();
    }
  }, [reload, saveAllVault]);

  const removeRecentVault = useCallback(async (dir: string) => {
    try {
      await RemoveRecentVault(dir);
      await reload();
    } catch (err) {
      setOpenError(extractErrorMessage(err));
    }
  }, [reload]);

  const listVaultDirs = useCallback(async (): Promise<VaultDir[]> => {
    const dirs = await ListVaultDirs();
    return dirs ?? [];
  }, []);

  const addToVault = useCallback(async (sourceId: string, destDir: string, move: boolean): Promise<Note> => {
    let doc = getDoc(sourceId);
    if (!doc || !doc.loaded) {
      await loadDoc(sourceId);
      doc = getDoc(sourceId);
    }
    const srcNote = rawNotesRef.current.find(n => n.id === sourceId);
    const body = doc?.draft ?? srcNote?.body ?? '';
    const created = await AddToVault(vault.AddToVaultRequest.createFrom({
      sourceId,
      destDir,
      body,
      move,
    }));
    promoteDoc(sourceId, created);
    await reload(created.id);
    return created;
  }, [getDoc, loadDoc, promoteDoc, reload]);

  const closeLink = useCallback(async (id: string) => {
    dropDoc(id);
    await CloseLink(id);
    await reload();
  }, [dropDoc, reload]);

  const select = useCallback((id: string) => { setFreshNoteId(null); setActiveId(id); }, []);

  const newNote = useCallback(async (folderId = '') => {
    const n = await CreateNote(folderId, 'Untitled');
    rawNotesRef.current = [...rawNotesRef.current, n];
    setRawNotes(prev => [...prev, n]);
    registerNote(n);
    setFreshNoteId(n.id);
    setActiveId(n.id);
  }, [registerNote]);

  const newFolder = useCallback(async (name = 'EasyNote') => {
    const results = await saveAllVault();
    if (results.some(r => r.status === 'conflict' || r.status === 'error')) return;
    const id = await NewFolderOnDisk(name);
    if (id) await reload();
  }, [reload, saveAllVault]);

  const newSubfolder = useCallback(async (parentFolderId: string, name = 'New Folder') => {
    try {
      await CreateSubfolder(parentFolderId, name);
      await reload();
    } catch (err) {
      setOpenError(extractErrorMessage(err));
    }
  }, [reload]);

  const renameNote = useCallback(async (id: string, title: string) => {
    const note = rawNotesRef.current.find(n => n.id === id);
    if (!note) return;
    const trimmed = title.trim();
    if (!trimmed || trimmed === note.title) return;
    // Flush dirty vault notes before renaming on disk; quick-open notes preserve
    // their unsaved draft across the rename via renameDoc.
    if (!isQuickOpenNote(note) && isDirty(id)) {
      const outcome = await save(id);
      if (outcome.status === 'conflict' || outcome.status === 'error') return;
    }
    try {
      const renamed = await RenameNote(id, trimmed);
      renameDoc(id, renamed.id);
      await reload(activeIdRef.current === id ? renamed.id : undefined);
    } catch (err) {
      setOpenError(extractErrorMessage(err));
    }
  }, [isDirty, renameDoc, reload, save]);

  const removeNote = useCallback(async (id: string) => {
    dropDoc(id);
    await DeleteNote(id);
    const remaining = rawNotesRef.current.filter(n => n.id !== id);
    rawNotesRef.current = remaining;
    setRawNotes(remaining);
    setActiveId(cur => (cur === id ? remaining[0]?.id ?? null : cur));
  }, [dropDoc]);

  const removeFolder = useCallback(async (id: string) => {
    // Detach the vault root after flushing any dirty vault notes.
    const results = await saveAllVault();
    if (results.some(r => r.status === 'conflict' || r.status === 'error')) return;
    await CloseLink(id);
    await reload();
  }, [saveAllVault, reload]);

  const moveNote = useCallback(async (id: string, targetFolderId: string) => {
    if (!targetFolderId) return;
    const cur = rawNotesRef.current.find(n => n.id === id);
    if (!cur || cur.folderId === targetFolderId) return;
    if (isDirty(id)) {
      const outcome = await save(id);
      if (outcome.status === 'conflict' || outcome.status === 'error') return;
    }
    dropDoc(id);
    const moved = await MoveNote(id, targetFolderId);
    await reload(moved.id);
  }, [dropDoc, isDirty, save, reload]);

  const saveActive = useCallback(async (): Promise<SaveOutcome | null> => {
    const id = activeIdRef.current;
    if (!id) return null;
    return save(id);
  }, [save]);

  const reloadNote = useCallback(async (id: string) => {
    await reloadDoc(id);
    setConflict(cur => (cur?.id === id ? null : cur));
  }, [reloadDoc]);

  const dirtyQuickOpenNotes = useCallback((): Note[] => {
    return rawNotesRef.current.filter(n => isQuickOpenNote(n) && isDirty(n.id));
  }, [isDirty]);

  const clearConflict = useCallback(() => setConflict(null), []);
  const clearOpenError = useCallback(() => setOpenError(null), []);

  useEffect(() => {
    const offOpen = EventsOn('open-file', (id: string) => {
      if (id) void reload(id);
    });
    const offTree = EventsOn('vault:tree-changed', () => {
      void reload();
    });
    const offFile = EventsOn('vault:file-changed', (id: string) => {
      if (!id) return;
      const doc = getDoc(id);
      // Unloaded files will read fresh content on demand when opened.
      if (!doc || !doc.loaded || doc.saving) return;
      if (isDocDirty(doc)) {
        const note = rawNotesRef.current.find(n => n.id === id);
        onConflict(id, note?.title || 'Untitled');
      } else {
        void reloadDoc(id);
      }
    });
    void (async () => {
      const initial = await GetInitialNote();
      await reload(initial || undefined);
    })();
    return () => {
      offOpen();
      offTree();
      offFile();
    };
  }, [getDoc, onConflict, reload, reloadDoc]);

  const activeNote = notes.find(n => n.id === activeId) ?? null;
  const activeDoc = activeId ? (docs[activeId] ?? null) : null;

  return {
    folders,
    notes,
    docs,
    vaultPath,
    recentFiles,
    recentVaults,
    vaultCandidates,
    activeId,
    activeNote,
    activeDoc,
    freshNoteId,
    loaded,
    conflict,
    openError,
    clearConflict,
    clearOpenError,
    isDirty,
    isQuickOpen: isQuickOpenNote,
    select,
    ensureLoaded: loadDoc,
    newNote,
    newFolder,
    newSubfolder,
    renameNote,
    removeNote,
    removeFolder,
    moveNote,
    setBody: edit,
    saveNote: save,
    saveActive,
    saveAllVault,
    reloadNote,
    discardNote: discardDoc,
    dirtyQuickOpenNotes,
    openFolder,
    openFile,
    openFilePath,
    clearRecentFiles,
    selectVault,
    removeRecentVault,
    listVaultDirs,
    addToVault,
    closeLink,
  };
}
