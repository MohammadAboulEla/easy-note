import { useEffect } from 'react';
import { Tooltip } from './Tooltip';

interface Props {
  vaultPath: string;
  recentVaults: string[];
  onSwitch: (dir: string) => Promise<void>;
  onRemove: (dir: string) => Promise<void>;
  onOpenVault: () => Promise<void>;
  onNewVault: () => void;
  onClose: () => void;
}

function vaultBaseName(p: string): string {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
}

// Modal dialog for managing saved vault shortcuts: shows full paths, lets the
// user switch directly or remove inactive vaults from the list without touching disk.
export function ManageVaultsDialog({
  vaultPath,
  recentVaults,
  onSwitch,
  onRemove,
  onOpenVault,
  onNewVault,
  onClose,
}: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-scrim" onMouseDown={onClose}>
      <div
        className="dlg atv-dlg"
        role="dialog"
        aria-modal="true"
        aria-label="Manage Vaults"
        onMouseDown={e => e.stopPropagation()}
      >
        <div className="dlg-head">
          <h3>Manage Vaults</h3>
          <button className="x" aria-label="Close" onClick={onClose}>✕</button>
        </div>

        <div className="atv-body">
          <p className="atv-lead">
            Manage your saved vault shortcuts. Removing a vault only hides it from this list — your files stay on disk.
          </p>

          <div className="vault-pick-list">
            {recentVaults.length === 0 ? (
              <div className="empty">No vaults in history yet.</div>
            ) : (
              recentVaults.map(dir => {
                const isActive = Boolean(vaultPath && dir.toLowerCase() === vaultPath.toLowerCase());
                const name = vaultBaseName(dir);
                return (
                  <div key={dir} className={`mv-row${isActive ? ' on' : ''}`}>
                    <div className="mv-info">
                      <div className="mv-head">
                        <span className="vp-name">{name}</span>
                        {isActive ? <span className="mv-badge">Active</span> : null}
                      </div>
                      <Tooltip tip={dir}>
                        <span className="vp-path">{dir}</span>
                      </Tooltip>
                    </div>
                    {!isActive ? (
                      <div className="mv-actions">
                        <button
                          type="button"
                          className="mv-btn"
                          onClick={() => void onSwitch(dir).then(onClose)}
                        >
                          Switch
                        </button>
                        <Tooltip tip="Remove from list (files stay on disk)">
                          <button
                            type="button"
                            className="mv-rm"
                            aria-label={`Remove ${name} from list`}
                            onClick={() => void onRemove(dir)}
                          >
                            ✕
                          </button>
                        </Tooltip>
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="dlg-foot">
          <button type="button" className="ghost" onClick={() => { onClose(); void onOpenVault(); }}>
            Open Existing…
          </button>
          <button type="button" className="ghost-accent" onClick={() => { onClose(); onNewVault(); }}>
            + New Vault…
          </button>
          <div className="dlg-foot-end">
            <button type="button" className="solid" autoFocus onClick={onClose}>Done</button>
          </div>
        </div>
      </div>
    </div>
  );
}
