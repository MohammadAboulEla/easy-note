import { useEffect, useMemo, useState } from 'react';
import { Note, WorkspaceApi, isDocDirty } from '../state/useWorkspace';
import { FolderIcon } from './icons';
import { Tooltip } from './Tooltip';

// Three-pane layout: an icon rail of vault / open files + a flat note list + the editor.
interface Props {
  api: WorkspaceApi;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onAddToVault: (note: Note) => void;
}

export function RailList({ api, collapsed, onToggleCollapse, onAddToVault }: Props) {
  const { folders, notes, activeId, vaultPath } = api;
  const [sel, setSel] = useState<string>('all'); // 'all' | 'open' | folderId
  const [query, setQuery] = useState('');
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; note: Note } | null>(null);

  useEffect(() => {
    setSel('all');
  }, [vaultPath]);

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

  const topFolders = useMemo(
    () => folders.filter(f => !f.parentId).sort((a, b) => a.name.localeCompare(b.name)),
    [folders],
  );
  const hasOpenFiles = useMemo(() => notes.some(n => !n.folderId), [notes]);

  // Include descendant subfolder IDs when filtering by a folder in three-pane view.
  const folderDescendants = useMemo(() => {
    const map = new Map<string, Set<string>>();
    const byParent = new Map<string, string[]>();
    for (const f of folders) {
      const pid = f.parentId || '';
      const arr = byParent.get(pid);
      if (arr) arr.push(f.id);
      else byParent.set(pid, [f.id]);
    }
    const collect = (id: string, acc: Set<string>) => {
      acc.add(id);
      for (const child of byParent.get(id) ?? []) collect(child, acc);
    };
    for (const f of folders) {
      const s = new Set<string>();
      collect(f.id, s);
      map.set(f.id, s);
    }
    return map;
  }, [folders]);

  const effectiveSel =
    sel === 'all'
      ? 'all'
      : sel === 'open'
        ? (hasOpenFiles ? 'open' : 'all')
        : (folderDescendants.has(sel) ? sel : 'all');

  const q = query.trim().toLowerCase();
  const list = useMemo(() => notes.filter(n => {
    if (effectiveSel === 'open' && n.folderId) return false;
    else if (effectiveSel !== 'all' && effectiveSel !== 'open') {
      const allowed = folderDescendants.get(effectiveSel);
      if (allowed ? !allowed.has(n.folderId) : n.folderId !== effectiveSel) return false;
    }
    if (!q) return true;
    return n.title.toLowerCase().includes(q) || (n.body && n.body.toLowerCase().includes(q));
  }), [notes, effectiveSel, q, folderDescendants]);

  const snippet = (n: Note) => {
    const doc = api.docs[n.id];
    if (!doc?.loaded) return n.path ? n.path.split(/[\\/]/).slice(-2, -1)[0] || '' : '';
    return n.body.replace(/[#>*`_\-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 64) || 'No additional text';
  };

  const hasVault = topFolders.length > 0;

  return (
    <>
      <aside className="rail">
        <Tooltip tip={collapsed ? 'Show note list' : 'Hide note list'}>
          <button
            className="rail-item"
            aria-label={collapsed ? 'Show note list' : 'Hide note list'}
            onClick={onToggleCollapse}
          >{collapsed ? '»' : '«'}</button>
        </Tooltip>
        <Tooltip tip={hasVault ? 'New note' : 'Open a vault first'}>
          <button
            className="rail-new"
            aria-label="New note"
            disabled={!hasVault}
            onClick={() => api.newNote(effectiveSel === 'all' || effectiveSel === 'open' ? '' : effectiveSel)}
          >+</button>
        </Tooltip>
        <Tooltip tip="All notes"><button className={`rail-item${effectiveSel === 'all' ? ' on' : ''}`} onClick={() => setSel('all')}>◎</button></Tooltip>
        {topFolders.map(f => (
          <Tooltip key={f.id} tip={f.name}>
            <button className={`rail-item${effectiveSel === f.id ? ' on' : ''}`} aria-label={f.name} onClick={() => setSel(f.id)}>
              <FolderIcon />
            </button>
          </Tooltip>
        ))}
        {hasOpenFiles ? (
          <Tooltip tip="Open Files">
            <button className={`rail-item${effectiveSel === 'open' ? ' on' : ''}`} aria-label="Open Files" onClick={() => setSel('open')}>
              ▤
            </button>
          </Tooltip>
        ) : null}
      </aside>

      {collapsed ? null : (
        <aside className="note-list">
          <div className="search">
            <span className="mag" />
            <input className="search-input" placeholder="Search…" value={query} onChange={e => setQuery(e.target.value)} />
          </div>
          <div className="nl-scroll">
            {list.length === 0 ? <div className="empty">No notes here</div> : null}
            {list.map(n => {
              const dirty = isDocDirty(api.docs[n.id]);
              const quickOpen = api.isQuickOpen(n);
              return (
                <div
                  key={n.id}
                  className={`nl-item${n.id === activeId ? ' active' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-current={n.id === activeId}
                  onClick={() => api.select(n.id)}
                  onContextMenu={quickOpen ? e => {
                    e.preventDefault();
                    e.stopPropagation();
                    setCtxMenu({ x: e.clientX, y: e.clientY, note: n });
                  } : undefined}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); api.select(n.id); } }}
                >
                  <div className="nl-head">
                    <Tooltip tip={n.path || n.title}>
                      <div className="nl-title">{n.title || 'Untitled'}</div>
                    </Tooltip>
                    {dirty ? (
                      <Tooltip tip="Unsaved changes">
                        <span className="dirty-dot" role="img" aria-label="Unsaved changes" />
                      </Tooltip>
                    ) : null}
                  </div>
                  <div className="nl-snippet">{snippet(n)}</div>
                </div>
              );
            })}
          </div>
        </aside>
      )}

      {ctxMenu ? (
        <div
          className="ctx-menu"
          role="menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onMouseDown={e => e.stopPropagation()}
        >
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
        </div>
      ) : null}
    </>
  );
}
