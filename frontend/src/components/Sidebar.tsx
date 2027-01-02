import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Folder, Note, WorkspaceApi, isDocDirty } from '../state/useWorkspace';
import { FolderIcon } from './icons';
import { ConfirmDialog } from './ConfirmDialog';
import { ChoiceDialog } from './ChoiceDialog';
import { Tooltip } from './Tooltip';

type Pending =
  | { kind: 'note'; id: string; name: string; quickOpen?: boolean }
  | null;

type PendingDirtyClose = { id: string; name: string } | null;

type ContextMenuState = {
  x: number;
  y: number;
  note: Note;
} | null;

interface Props {
  api: WorkspaceApi;
  collapsed: boolean;
  onExpand: () => void;
  onCollapse?: () => void;
  onAddToVault: (note: Note) => void;
  onManageVaults: () => void;
}

type Editing = { kind: 'note'; id: string } | null;

function fileBaseName(p: string): string {
  const name = p.split(/[\\/]/).pop() || p;
  return name.replace(/\.(md|markdown|mdown|mkd)$/i, '') || name;
}

function vaultBaseName(p: string): string {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
}

export function Sidebar({ api, collapsed, onExpand, onCollapse, onAddToVault, onManageVaults }: Props) {
  const { folders, notes, recentFiles, activeId } = api;
  const [query, setQuery] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Editing>(null);
  const [pendingDelete, setPendingDelete] = useState<Pending>(null);
  const [pendingDirtyClose, setPendingDirtyClose] = useState<PendingDirtyClose>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState>(null);
  const [vaultMenuOpen, setVaultMenuOpen] = useState(false);
  const vaultMenuRef = useRef<HTMLDivElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  useEffect(() => {
    if (!vaultMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (vaultMenuRef.current && !vaultMenuRef.current.contains(e.target as Node)) {
        setVaultMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setVaultMenuOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [vaultMenuOpen]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCtxMenu(null); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const onDrop = (target: string) => {
    if (dragId) {
      const dragged = notes.find(n => n.id === dragId);
      if (dragged && api.isQuickOpen(dragged)) {
        onAddToVault(dragged);
      } else {
        void api.moveNote(dragId, target);
      }
    }
    setDragId(null);
    setDropTarget(null);
  };

  const dropProps = (dt: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!dragId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (dropTarget !== dt) setDropTarget(dt);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
        setDropTarget(t => (t === dt ? null : t));
      }
    },
    onDrop: (e: React.DragEvent) => { e.preventDefault(); onDrop(dt); },
  });

  const confirmDelete = () => {
    if (!pendingDelete) return;
    if (pendingDelete.quickOpen) {
      void api.closeLink(pendingDelete.id);
    } else {
      void api.removeNote(pendingDelete.id);
    }
    setPendingDelete(null);
  };

  const requestCloseOrDeleteNote = (n: Note) => {
    const dirty = isDocDirty(api.docs[n.id]);
    const quickOpen = api.isQuickOpen(n);
    const name = n.title || 'Untitled';
    if (quickOpen && dirty) {
      setPendingDirtyClose({ id: n.id, name });
    } else {
      setPendingDelete({
        kind: 'note',
        id: n.id,
        name,
        quickOpen,
      });
    }
  };

  // Build real nested folder hierarchy keyed by parentId.
  const { topFolders, childFoldersByParent, notesByFolder } = useMemo(() => {
    const byParent = new Map<string, Folder[]>();
    for (const f of folders) {
      const pid = f.parentId || '';
      const arr = byParent.get(pid);
      if (arr) arr.push(f);
      else byParent.set(pid, [f]);
    }
    for (const arr of byParent.values()) {
      arr.sort((a, b) => a.name.localeCompare(b.name));
    }

    const byFolder = new Map<string, Note[]>();
    for (const n of notes) {
      const fid = n.folderId || '';
      const arr = byFolder.get(fid);
      if (arr) arr.push(n);
      else byFolder.set(fid, [n]);
    }

    return {
      topFolders: byParent.get('') ?? [],
      childFoldersByParent: byParent,
      notesByFolder: byFolder,
    };
  }, [folders, notes]);

  const openFiles = useMemo(() => notesByFolder.get('') ?? [], [notesByFolder]);

  const openPathSet = useMemo(() => {
    const s = new Set<string>();
    for (const n of notes) {
      if (n.path) s.add(n.path.toLowerCase());
    }
    return s;
  }, [notes]);

  const filteredRecent = useMemo(
    () => recentFiles.filter(p => !openPathSet.has(p.toLowerCase())),
    [recentFiles, openPathSet],
  );

  const q = query.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!q) return null;
    return notes.filter(n =>
      n.title.toLowerCase().includes(q) || (n.body && n.body.toLowerCase().includes(q)));
  }, [q, notes]);

  const hasVault = topFolders.length > 0;

  if (collapsed) {
    return (
      <aside className="sidebar collapsed">
        <Tooltip tip="Expand sidebar"><button className="collapse-toggle" aria-label="Expand sidebar" onClick={onExpand}>☰</button></Tooltip>
        <Tooltip tip={hasVault ? 'New note' : 'Open a vault first'}>
          <button
            className="rail-new"
            aria-label="New note"
            disabled={!hasVault}
            onClick={() => void api.newNote()}
          >+</button>
        </Tooltip>
        {topFolders.map(f => <Tooltip key={f.id} tip={f.name}><span className="rail-folder"><FolderIcon /></span></Tooltip>)}
      </aside>
    );
  }

  const toggleFolder = (id: string) =>
    setCollapsedFolders(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  const commitRename = (value: string) => {
    if (!editing) return;
    const name = value.trim();
    const targetId = editing.id;
    setEditing(null);
    if (name) {
      void api.renameNote(targetId, name);
    }
  };

  const renameInput = (initial: string) => (
    <input
      className="rename-input"
      autoFocus
      defaultValue={initial}
      onBlur={e => commitRename(e.currentTarget.value)}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          commitRename(e.currentTarget.value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          setEditing(null);
        }
      }}
      onClick={e => e.stopPropagation()}
    />
  );

  const noteRow = (n: Note, flat = false, depth = 0) => {
    const dirty = isDocDirty(api.docs[n.id]);
    const quickOpen = api.isQuickOpen(n);
    const padStyle = !flat && depth > 0
      ? { paddingInlineStart: `${26 + depth * 14}px` }
      : undefined;
    return (
      <div
        key={n.id}
        className={`note-item${n.id === activeId ? ' active' : ''}${flat ? ' flat' : ''}${n.id === dragId ? ' dragging' : ''}`}
        style={padStyle}
        role="button"
        tabIndex={0}
        draggable={editing?.id !== n.id}
        aria-current={n.id === activeId}
        onDragStart={e => { setDragId(n.id); e.dataTransfer.effectAllowed = 'move'; }}
        onDragEnd={() => { setDragId(null); setDropTarget(null); }}
        onClick={() => api.select(n.id)}
        onContextMenu={e => {
          e.preventDefault();
          e.stopPropagation();
          setCtxMenu({ x: e.clientX, y: e.clientY, note: n });
        }}
        onKeyDown={e => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); api.select(n.id); }
        }}
        onDoubleClick={() => setEditing({ kind: 'note', id: n.id })}
      >
        {editing?.kind === 'note' && editing.id === n.id
          ? renameInput(n.title)
          : (
            <Tooltip tip={n.path || n.title}>
              <span className="row-label">{n.title || 'Untitled'}</span>
            </Tooltip>
          )}
        <span className="row-action">
          {dirty ? (
            <Tooltip tip="Unsaved changes">
              <span className="dirty-dot" role="img" aria-label="Unsaved changes" />
            </Tooltip>
          ) : null}
          <button
            className="row-del"
            aria-label={quickOpen ? `Close ${n.title || 'Untitled'}` : `Delete ${n.title || 'Untitled'}`}
            onClick={e => {
              e.stopPropagation();
              requestCloseOrDeleteNote(n);
            }}
          >✕</button>
        </span>
      </div>
    );
  };

  const folderBlock = (f: Folder, depth = 0): React.ReactNode => {
    const open = !collapsedFolders.has(f.id);
    const subFolders = childFoldersByParent.get(f.id) ?? [];
    const kids = notesByFolder.get(f.id) ?? [];
    const padStyle = depth > 0
      ? { paddingInlineStart: `${6 + depth * 14}px` }
      : undefined;

    return (
      <div key={f.id}>
        <div
          className={`folder${dropTarget === f.id ? ' drop-target' : ''}`}
          style={padStyle}
          onClick={() => toggleFolder(f.id)}
          {...dropProps(f.id)}
        >
          <span className="tri">{open ? '▾' : '▸'}</span>
          <Tooltip tip={f.path}><span className="folder-ic-wrap"><FolderIcon /></span></Tooltip>
          <Tooltip tip={f.path}><span className="row-label">{f.name}</span></Tooltip>
          <button
            className="row-add"
            aria-label={`New note in ${f.name}`}
            onClick={e => { e.stopPropagation(); void api.newNote(f.id); }}
          >+</button>
        </div>
        {open ? (
          <>
            {subFolders.map(sf => folderBlock(sf, depth + 1))}
            {kids.map(n => noteRow(n, false, depth))}
          </>
        ) : null}
      </div>
    );
  };

  const ctxIsQuickOpen = ctxMenu ? api.isQuickOpen(ctxMenu.note) : false;

  return (
    <aside className="sidebar">
      <div className="sb-head">
        <Tooltip tip={hasVault ? undefined : 'Open a vault first'}>
          <button className="btn-new no-drag" disabled={!hasVault} onClick={() => void api.newNote()}>
            <span className="plus">+</span> New Note
          </button>
        </Tooltip>
        {onCollapse ? (
          <Tooltip tip="Collapse sidebar"><button className="collapse-toggle" aria-label="Collapse sidebar" onClick={onCollapse}>«</button></Tooltip>
        ) : null}
      </div>
      <div className="search">
        <span className="mag" />
        <input
          className="search-input"
          placeholder="Search notes…"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
      </div>

      <div className="tree">
        {matches ? (
          <>
            <div className="sec">{matches.length} result{matches.length === 1 ? '' : 's'}</div>
            {matches.map(n => noteRow(n, true))}
            {matches.length === 0 ? <div className="empty">No matching notes</div> : null}
          </>
        ) : (
          <>
            <div className="sec">
              Vault
              <div className="vault-sec-wrap" ref={vaultMenuRef}>
                <Tooltip tip="Switch or open a vault">
                  <button
                    type="button"
                    className={`sec-switch${vaultMenuOpen ? ' on' : ''}`}
                    aria-haspopup="true"
                    aria-expanded={vaultMenuOpen}
                    onClick={() => setVaultMenuOpen(o => !o)}
                  >Switch ▾</button>
                </Tooltip>
                {vaultMenuOpen ? (
                  <div className="vault-pop" role="menu">
                    {api.recentVaults.map(v => {
                      const isActive = Boolean(api.vaultPath && v.toLowerCase() === api.vaultPath.toLowerCase());
                      const name = vaultBaseName(v);
                      return (
                        <div key={v} className="vault-pop-row">
                          <Tooltip tip={v}>
                            <button
                              type="button"
                              className="mi"
                              role="menuitemradio"
                              aria-checked={isActive}
                              onClick={() => {
                                setVaultMenuOpen(false);
                                if (!isActive) void api.selectVault(v);
                              }}
                            >
                              <span className="tick">{isActive ? '✓' : ''}</span>
                              <span className="row-label">{name}</span>
                            </button>
                          </Tooltip>
                          {!isActive ? (
                            <Tooltip tip="Remove from list">
                              <button
                                type="button"
                                className="vault-pop-rm"
                                aria-label={`Remove ${name} from list`}
                                onClick={e => {
                                  e.stopPropagation();
                                  void api.removeRecentVault(v);
                                }}
                              >✕</button>
                            </Tooltip>
                          ) : null}
                        </div>
                      );
                    })}
                    {api.recentVaults.length > 0 ? <div className="msep" /> : null}
                    <button
                      type="button"
                      className="mi"
                      role="menuitem"
                      onClick={() => { setVaultMenuOpen(false); void api.openFolder(); }}
                    >Open Vault…</button>
                    <button
                      type="button"
                      className="mi"
                      role="menuitem"
                      onClick={() => { setVaultMenuOpen(false); void api.newFolder(); }}
                    >New Vault…</button>
                    {api.recentVaults.length > 0 ? (
                      <>
                        <div className="msep" />
                        <button
                          type="button"
                          className="mi"
                          role="menuitem"
                          onClick={() => { setVaultMenuOpen(false); onManageVaults(); }}
                        >Manage Vaults…</button>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
            {hasVault
              ? topFolders.map(f => folderBlock(f, 0))
              : (
                <div className="vault-empty">
                  <div className="empty">No vault open</div>
                  <button type="button" className="vault-open-btn" onClick={() => void api.openFolder()}>
                    Open Vault…
                  </button>
                </div>
              )}

            {openFiles.length > 0 ? (
              <div>
                <div className="sec">Open Files</div>
                {openFiles.map(n => noteRow(n, true))}
              </div>
            ) : null}

            {filteredRecent.length > 0 ? (
              <div>
                <div className="sec">
                  Recent
                  <button className="sec-clear" onClick={() => void api.clearRecentFiles()}>Clear</button>
                </div>
                {filteredRecent.map(p => (
                  <Tooltip key={p} tip={p}>
                    <button
                      type="button"
                      className="recent-item"
                      onClick={() => void api.openFilePath(p)}
                    >
                      <span className="row-label">{fileBaseName(p)}</span>
                    </button>
                  </Tooltip>
                ))}
              </div>
            ) : null}
          </>
        )}
      </div>

      {ctxMenu ? (
        <div
          className="ctx-menu"
          role="menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onMouseDown={e => e.stopPropagation()}
        >
          {ctxIsQuickOpen ? (
            <button
              className="mi"
              role="menuitem"
              onClick={() => {
                const target = ctxMenu.note;
                setCtxMenu(null);
                onAddToVault(target);
              }}
            >
              <span>Add to Vault…</span>
            </button>
          ) : null}
          <button
            className="mi"
            role="menuitem"
            onClick={() => {
              const target = ctxMenu.note;
              setCtxMenu(null);
              setEditing({ kind: 'note', id: target.id });
            }}
          >
            <span>Rename</span>
          </button>
          {ctxIsQuickOpen ? (
            <button
              className="mi"
              role="menuitem"
              disabled={!isDocDirty(api.docs[ctxMenu.note.id])}
              onClick={() => {
                const target = ctxMenu.note;
                setCtxMenu(null);
                void api.saveNote(target.id);
              }}
            >
              <span>Save</span>
              <span className="accel">Ctrl+S</span>
            </button>
          ) : null}
          <div className="msep" />
          <button
            className="mi"
            role="menuitem"
            onClick={() => {
              const target = ctxMenu.note;
              setCtxMenu(null);
              requestCloseOrDeleteNote(target);
            }}
          >
            <span>{ctxIsQuickOpen ? 'Close File' : 'Delete'}</span>
          </button>
        </div>
      ) : null}

      {pendingDelete ? (
        <ConfirmDialog
          title={pendingDelete.quickOpen ? 'Close file' : 'Delete note'}
          confirmLabel={pendingDelete.quickOpen ? 'Close' : 'Delete'}
          message={
            pendingDelete.quickOpen
              ? `Remove “${pendingDelete.name}” from EasyNote? The files stay on disk in their original location.`
              : `Move “${pendingDelete.name}” to the Recycle Bin?`
          }
          onConfirm={confirmDelete}
          onClose={() => setPendingDelete(null)}
        />
      ) : null}

      {pendingDirtyClose ? (
        <ChoiceDialog
          title="Unsaved changes"
          message={`Save changes to “${pendingDirtyClose.name}.md” before closing?`}
          onCancel={() => setPendingDirtyClose(null)}
          actions={[
            {
              label: 'Discard',
              variant: 'danger',
              onClick: () => {
                const target = pendingDirtyClose;
                setPendingDirtyClose(null);
                void api.closeLink(target.id);
              },
            },
            {
              label: 'Save',
              variant: 'solid',
              autoFocus: true,
              onClick: () => {
                const target = pendingDirtyClose;
                setPendingDirtyClose(null);
                void api.saveNote(target.id).then(outcome => {
                  if (outcome.status === 'saved' || outcome.status === 'clean') {
                    void api.closeLink(target.id);
                  }
                });
              },
            },
          ]}
        />
      ) : null}
    </aside>
  );
}
