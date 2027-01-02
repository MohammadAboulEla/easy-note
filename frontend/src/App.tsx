import { useCallback, useEffect, useRef, useState } from 'react';
import { AckBeforeClose, ConfirmQuit } from '../wailsjs/go/main/App';
import { EventsOn, Quit } from '../wailsjs/runtime/runtime';
import { useSettings } from './state/useSettings';
import { isActionableUpdate, useUpdater } from './state/useUpdater';
import { extractErrorMessage } from './state/useDocuments';
import { Note, VaultDir, isDocDirty, useWorkspace } from './state/useWorkspace';
import { TitleBar } from './components/TitleBar';
import { MenuBar } from './components/MenuBar';
import { EditorStats, SaveStatus, StatusBar } from './components/StatusBar';
import { Sidebar } from './components/Sidebar';
import { RailList } from './components/RailList';
import { Editor, EditorHandle, ViewMode } from './components/Editor';
import { SettingsDialog } from './components/SettingsDialog';
import { AboutDialog } from './components/AboutDialog';
import { UpdateDialog } from './components/UpdateDialog';
import { GuideDialog } from './components/GuideDialog';
import { ChoiceDialog } from './components/ChoiceDialog';
import { AddToVaultDialog } from './components/AddToVaultDialog';
import { VaultPickerDialog } from './components/VaultPickerDialog';
import { ManageVaultsDialog } from './components/ManageVaultsDialog';
import { NewVaultDialog } from './components/NewVaultDialog';

const ZERO_STATS: EditorStats = { words: 0, ln: 1, col: 1 };

// M6 — three switchable layouts (Classic / Three-pane / Focus) + About dialog.
function App() {
  const settingsApi = useSettings();
  const { settings } = settingsApi;
  const updater = useUpdater();
  const ws = useWorkspace();
  const wsRef = useRef(ws);
  wsRef.current = ws;
  const editorRef = useRef<EditorHandle>(null);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [editorView, setEditorView] = useState<ViewMode>('preview');
  const [splitPct, setSplitPct] = useState(50);
  const [modal, setModal] = useState<'settings' | 'about' | 'update' | 'guide' | 'needFolder' | 'manageVaults' | 'newVault' | null>(null);
  const [stats, setStats] = useState<EditorStats>(ZERO_STATS);
  const [quitQueue, setQuitQueue] = useState<Note[]>([]);
  const [quitError, setQuitError] = useState<string | null>(null);
  const [updateInstallError, setUpdateInstallError] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [addToVaultTarget, setAddToVaultTarget] = useState<Note | null>(null);
  const [vaultDirs, setVaultDirs] = useState<VaultDir[]>([]);
  const closingRef = useRef(false);
  const pendingInstallRef = useRef(false);
  const updatedToastShownRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string, ms = 4000) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, ms);
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
  }, []);

  // Show a one-time confirmation toast after relaunching into an updated version.
  useEffect(() => {
    const from = updater.status.updatedFrom;
    if (!from || updatedToastShownRef.current) return;
    updatedToastShownRef.current = true;
    const ver = updater.status.currentVersion;
    showToast(ver ? `Updated to v${ver} ✓` : 'EasyNote updated ✓', 4500);
  }, [updater.status.updatedFrom, updater.status.currentVersion, showToast]);

  // Every note lives as a real .md file inside a vault folder on disk. If no
  // vault exists yet, prompt the user to create or open one first.
  const newNote = useCallback((folderId?: string) => {
    if (!folderId && wsRef.current.folders.length === 0) {
      setModal('needFolder');
      return;
    }
    void wsRef.current.newNote(folderId);
  }, []);
  // The sidebars create notes via api.newNote; route them through the guard too.
  const guardedWs = {
    ...ws,
    newNote: async (folderId?: string) => { newNote(folderId); },
    newFolder: async () => { setModal('newVault'); },
  };

  const openAddToVault = useCallback((note: Note) => {
    if (!wsRef.current.isQuickOpen(note)) return;
    if (!wsRef.current.vaultPath) {
      setModal('needFolder');
      return;
    }
    void Promise.all([
      wsRef.current.ensureLoaded(note.id),
      wsRef.current.listVaultDirs(),
    ]).then(([loadedNote, dirs]) => {
      const doc = wsRef.current.docs[note.id];
      if (!loadedNote && !doc?.loaded) {
        setQuitError(doc?.error || `Could not read “${note.title || 'Untitled'}” before adding to vault.`);
        return;
      }
      setVaultDirs(dirs);
      setAddToVaultTarget(note);
    }).catch(err => {
      setQuitError(extractErrorMessage(err));
    });
  }, []);

  // Handle app close intercepted by Go's OnBeforeClose: acknowledge receipt,
  // flush debounced settings and dirty vault files, then prompt for any dirty
  // quick-open files before ConfirmQuit().
  useEffect(() => {
    return EventsOn('app:before-close', () => {
      void AckBeforeClose();
      if (closingRef.current) return;
      closingRef.current = true;
      void (async () => {
        await settingsApi.flushSave();
        const results = await wsRef.current.saveAllVault();
        const failed = results.find(r => r.status === 'conflict' || r.status === 'error');
        if (failed) {
          closingRef.current = false;
          if (failed.status === 'error') {
            setQuitError(`Could not save before closing: ${failed.message}`);
          }
          return;
        }
        const dirtyQuick = wsRef.current.dirtyQuickOpenNotes();
        if (dirtyQuick.length === 0) {
          await ConfirmQuit();
          return;
        }
        setQuitQueue(dirtyQuick);
      })();
    });
  }, [settingsApi.flushSave]);

  const cancelQuit = useCallback(() => {
    setQuitQueue([]);
    pendingInstallRef.current = false;
    closingRef.current = false;
  }, []);

  const triggerUpdateInstall = useCallback(async () => {
    setUpdateInstallError('');
    try {
      await settingsApi.flushSave();
      await updater.installUpdate();
    } catch (err) {
      pendingInstallRef.current = false;
      closingRef.current = false;
      setUpdateInstallError(extractErrorMessage(err));
      setModal('update');
      throw err;
    }
  }, [settingsApi.flushSave, updater]);

  const handleInstallUpdate = useCallback(async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    const results = await wsRef.current.saveAllVault();
    const failed = results.find(r => r.status === 'conflict' || r.status === 'error');
    if (failed) {
      closingRef.current = false;
      if (failed.status === 'error') {
        setQuitError(`Could not save before updating: ${failed.message}`);
      }
      return;
    }
    const dirtyQuick = wsRef.current.dirtyQuickOpenNotes();
    if (dirtyQuick.length > 0) {
      pendingInstallRef.current = true;
      setModal(null);
      setQuitQueue(dirtyQuick);
      return;
    }
    await triggerUpdateInstall();
  }, [triggerUpdateInstall]);

  const handleCheckUpdatesFromMenu = useCallback(async () => {
    const st = await updater.checkForUpdates(true);
    if (isActionableUpdate(st.state) || st.state === 'error') {
      setModal('update');
    } else if (st.state === 'up_to_date') {
      showToast(st.currentVersion ? `EasyNote is up to date (v${st.currentVersion})` : 'EasyNote is up to date', 3500);
    }
  }, [updater, showToast]);

  const advanceQuitQueue = useCallback((rest: Note[]) => {
    if (rest.length === 0) {
      setQuitQueue([]);
      if (pendingInstallRef.current) {
        pendingInstallRef.current = false;
        void triggerUpdateInstall().catch(() => {});
      } else {
        void ConfirmQuit();
      }
    } else {
      setQuitQueue(rest);
    }
  }, [triggerUpdateInstall]);

  const hasBlockingDialog =
    modal !== null
    || quitQueue.length > 0
    || ws.vaultCandidates.length > 1
    || addToVaultTarget !== null
    || ws.conflict !== null
    || Boolean(ws.openError || quitError);
  const hasBlockingDialogRef = useRef(hasBlockingDialog);
  hasBlockingDialogRef.current = hasBlockingDialog;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === 'q') { e.preventDefault(); Quit(); return; }
      if (hasBlockingDialogRef.current) return;
      if (k === 's') { e.preventDefault(); void wsRef.current.saveActive(); }
      else if (k === 'n') { e.preventDefault(); newNote(); }
      else if (k === 'o') { e.preventDefault(); void wsRef.current.openFile(); }
      else if (k === ',') { e.preventDefault(); setModal('settings'); }
      else if (k === '\\') { e.preventDefault(); setSidebarCollapsed(c => !c); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [newNote]);

  const active = ws.activeNote;
  const activeDoc = ws.activeDoc;
  const activeDirty = isDocDirty(activeDoc ?? undefined);
  const canAddActiveToVault = Boolean(active && ws.isQuickOpen(active));
  const saveStatus: SaveStatus | undefined = !active || !activeDoc || !activeDoc.loaded
    ? undefined
    : activeDoc.saving
      ? 'saving'
      : activeDoc.error
        ? 'error'
        : activeDirty
          ? 'unsaved'
          : 'saved';

  const layout = settings.layout;
  const focusMode = layout === 'focus';
  const mode = focusMode ? 'Focus mode' : 'Markdown';

  const editorPane = active && activeDoc?.loaded ? (
    <Editor
      ref={editorRef}
      noteId={active.id}
      docKey={`${activeDoc.sessionId}:${activeDoc.version}`}
      isNew={ws.freshNoteId === active.id}
      body={active.body}
      defaultDir={settings.dir}
      onChange={b => ws.setBody(active.id, b)}
      onStats={setStats}
      focus={focusMode}
      behavior={settings.ai}
      view={editorView}
      onViewChange={setEditorView}
      splitPct={splitPct}
      onSplitPctChange={setSplitPct}
    />
  ) : (
    <div className="editor">
      <div className="editor-empty">
        {active && !activeDoc?.loaded && activeDoc?.error ? (
          <div className="editor-err-box">
            <p>Could not open “{active.title || 'Untitled'}”: {activeDoc.error}</p>
            <button type="button" onClick={() => void ws.ensureLoaded(active.id)}>Retry</button>
          </div>
        ) : !ws.loaded || (active && !activeDoc?.loaded) ? 'Loading…'
          : ws.folders.length === 0
            ? 'No vault yet. Create or open a vault folder to start adding notes.'
            : 'No note selected. Create one with “New Note”.'}
      </div>
    </div>
  );

  const quitCurrent = quitQueue[0] ?? null;
  const atvDoc = addToVaultTarget ? ws.docs[addToVaultTarget.id] : undefined;

  return (
    <div className={`app${focusMode ? ' focus' : ''}`}>
      <TitleBar
        title={active ? `EasyNote — ${active.title}.md` : 'EasyNote'}
        dirty={activeDirty}
        updateStatus={updater.status}
        onOpenUpdate={() => setModal('update')}
      />

      {focusMode ? null : (
        <MenuBar
          settingsApi={settingsApi}
          onNewNote={() => newNote()}
          onNewFolder={() => setModal('newVault')}
          onOpenFolder={() => ws.openFolder()}
          onOpenFile={() => ws.openFile()}
          hasVault={ws.folders.length > 0}
          vaultPath={ws.vaultPath}
          recentVaults={ws.recentVaults}
          onSwitchVault={dir => void ws.selectVault(dir)}
          onManageVaults={() => setModal('manageVaults')}
          recentFiles={ws.recentFiles}
          onOpenRecent={p => void ws.openFilePath(p)}
          onClearRecent={() => void ws.clearRecentFiles()}
          canAddToVault={canAddActiveToVault}
          onAddToVault={() => { if (active) openAddToVault(active); }}
          onSave={() => void ws.saveActive()}
          onToggleSidebar={() => setSidebarCollapsed(c => !c)}
          onSettings={() => setModal('settings')}
          onAbout={() => setModal('about')}
          onCheckUpdates={() => void handleCheckUpdatesFromMenu()}
          onGuide={() => setModal('guide')}
          onInsert={k => editorRef.current?.format(k)}
          onUndo={() => editorRef.current?.undo()}
          onRedo={() => editorRef.current?.redo()}
        />
      )}

      <div className="app-body">
        {focusMode ? (
          <>
            <button className="focus-exit" onClick={() => settingsApi.setLayout('classic')}>‹ Exit focus</button>
            {editorPane}
          </>
        ) : layout === 'three-pane' ? (
          <>
            <RailList
              api={guardedWs}
              collapsed={sidebarCollapsed}
              onToggleCollapse={() => setSidebarCollapsed(c => !c)}
              onAddToVault={openAddToVault}
            />
            {editorPane}
          </>
        ) : (
          <>
            <Sidebar
              api={guardedWs}
              collapsed={sidebarCollapsed}
              onExpand={() => setSidebarCollapsed(false)}
              onCollapse={() => setSidebarCollapsed(true)}
              onAddToVault={openAddToVault}
              onManageVaults={() => setModal('manageVaults')}
            />
            {editorPane}
          </>
        )}
      </div>

      <StatusBar
        mode={mode}
        stats={active ? stats : ZERO_STATS}
        dir={settings.dir}
        saveStatus={saveStatus}
        saveError={activeDoc?.error}
      />

      {modal === 'settings' ? <SettingsDialog api={settingsApi} onClose={() => setModal(null)} /> : null}
      {modal === 'about' ? (
        <AboutDialog
          onClose={() => setModal(null)}
          updateStatus={updater.status}
          autoCheckUpdates={settings.update?.autoCheck !== false}
          onCheckUpdates={() => void updater.checkForUpdates(true)}
          onOpenUpdate={() => setModal('update')}
          onToggleAutoCheck={enabled => settingsApi.patchUpdate({ autoCheck: enabled })}
        />
      ) : null}
      {modal === 'update' ? (
        <UpdateDialog
          status={updater.status}
          installError={updateInstallError}
          onClose={() => { setUpdateInstallError(''); setModal(null); }}
          onDownload={updater.downloadUpdate}
          onCancelDownload={updater.cancelDownload}
          onInstall={handleInstallUpdate}
          onSkip={updater.skipVersion}
          onOpenGithub={updater.openReleasePage}
        />
      ) : null}
      {modal === 'guide' ? <GuideDialog onClose={() => setModal(null)} /> : null}
      {modal === 'needFolder' ? (
        <div className="modal-scrim" onMouseDown={() => setModal(null)}>
          <div className="dlg confirm-dlg" role="dialog" aria-modal="true" aria-label="Open a vault first"
            onMouseDown={e => e.stopPropagation()}>
            <div className="dlg-head">
              <h3>Open a vault first</h3>
              <button className="x" aria-label="Close" onClick={() => setModal(null)}>✕</button>
            </div>
            <div className="confirm-body">
              <p>EasyNote stores your notes as real <code>.md</code> files inside a Vault folder on
                your disk. Create a new vault folder or open an existing one to continue.</p>
            </div>
            <div className="dlg-foot">
              <button className="ghost" onClick={() => setModal(null)}>Cancel</button>
              <div className="dlg-foot-end">
                <button className="ghost" onClick={() => { setModal(null); void ws.openFolder(); }}>Open Vault…</button>
                <button className="solid" autoFocus onClick={() => setModal('newVault')}>New Vault</button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {modal === 'manageVaults' ? (
        <ManageVaultsDialog
          vaultPath={ws.vaultPath}
          recentVaults={ws.recentVaults}
          onSwitch={dir => ws.selectVault(dir)}
          onRemove={dir => ws.removeRecentVault(dir)}
          onOpenVault={() => ws.openFolder()}
          onNewVault={() => setModal('newVault')}
          onClose={() => setModal(null)}
        />
      ) : null}

      {modal === 'newVault' ? (
        <NewVaultDialog
          onCreate={async name => {
            setModal(null);
            await ws.newFolder(name);
          }}
          onClose={() => setModal(null)}
        />
      ) : null}

      {ws.vaultCandidates.length > 1 ? (
        <VaultPickerDialog
          candidates={ws.vaultCandidates}
          onSelect={dir => ws.selectVault(dir, { rethrow: true })}
        />
      ) : null}

      {addToVaultTarget ? (
        <AddToVaultDialog
          note={addToVaultTarget}
          draft={atvDoc?.draft ?? addToVaultTarget.body}
          dirty={isDocDirty(atvDoc)}
          vaultDirs={vaultDirs}
          onConfirm={async (destDir, move) => {
            const target = addToVaultTarget;
            const wasActive = ws.activeId === target.id;
            await ws.addToVault(target.id, destDir, move);
            setAddToVaultTarget(null);
            if (wasActive) {
              // Restore focus to the textarea at the preserved cursor position.
              window.requestAnimationFrame(() => editorRef.current?.focus());
            }
          }}
          onClose={() => setAddToVaultTarget(null)}
        />
      ) : null}

      {ws.conflict ? (
        <ChoiceDialog
          title="File changed on disk"
          message={`“${ws.conflict.title}.md” was modified outside EasyNote. Reload the disk version, or overwrite it with your changes?`}
          onCancel={ws.clearConflict}
          actions={[
            {
              label: 'Reload',
              variant: 'ghost',
              onClick: () => {
                const target = ws.conflict;
                if (target) void ws.reloadNote(target.id);
              },
            },
            {
              label: 'Overwrite',
              variant: 'danger',
              autoFocus: true,
              onClick: () => {
                const target = ws.conflict;
                if (!target) return;
                ws.clearConflict();
                void ws.saveNote(target.id, { force: true });
              },
            },
          ]}
        />
      ) : null}

      {quitCurrent ? (
        <ChoiceDialog
          title="Unsaved changes"
          message={`Save changes to “${quitCurrent.title || 'Untitled'}.md” before closing?${quitQueue.length > 1 ? ` (${quitQueue.length} files remaining)` : ''}`}
          onCancel={cancelQuit}
          actions={[
            {
              label: 'Discard',
              variant: 'danger',
              onClick: () => advanceQuitQueue(quitQueue.slice(1)),
            },
            {
              label: 'Save',
              variant: 'solid',
              autoFocus: true,
              onClick: () => {
                const target = quitCurrent;
                const rest = quitQueue.slice(1);
                void ws.saveNote(target.id).then(outcome => {
                  if (outcome.status === 'conflict' || outcome.status === 'error') {
                    setQuitQueue([]);
                    pendingInstallRef.current = false;
                    closingRef.current = false;
                    if (outcome.status === 'error') {
                      setQuitError(`Could not save “${target.title || 'Untitled'}.md”: ${outcome.message}`);
                    }
                    return;
                  }
                  advanceQuitQueue(rest);
                });
              },
            },
          ]}
        />
      ) : null}

      {ws.openError || quitError ? (
        <ChoiceDialog
          title={ws.openError ? 'Could not open file' : 'Save failed'}
          message={ws.openError ?? quitError ?? ''}
          cancelLabel=""
          onCancel={() => {
            if (ws.openError) ws.clearOpenError();
            else setQuitError(null);
          }}
          actions={[
            {
              label: 'OK',
              variant: 'solid',
              autoFocus: true,
              onClick: () => {
                if (ws.openError) ws.clearOpenError();
                else setQuitError(null);
              },
            },
          ]}
        />
      ) : null}
      {toast ? <div className="app-toast" role="status">{toast}</div> : null}
    </div>
  );
}

export default App;
