import { useEffect, useMemo, useState } from 'react';
import { Note, VaultDir } from '../state/useWorkspace';
import { findRelativeImageLinks } from '../lib/relativeImages';
import { extractErrorMessage } from '../state/useDocuments';

interface Props {
  note: Note;
  draft: string;
  dirty: boolean;
  vaultDirs: VaultDir[];
  onConfirm: (destDir: string, move: boolean) => Promise<void>;
  onClose: () => void;
}

// Modal dialog for copying or moving a quick-open file into the Vault.
// Copy is the default action (original stays untouched); Move deletes the
// original only after the new vault file has been written successfully.
export function AddToVaultDialog({ note, draft, dirty, vaultDirs, onConfirm, onClose }: Props) {
  const [destDir, setDestDir] = useState(vaultDirs[0]?.path ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!destDir && vaultDirs.length > 0) {
      setDestDir(vaultDirs[0].path);
    }
  }, [destDir, vaultDirs]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const relativeImages = useMemo(() => findRelativeImageLinks(draft), [draft]);

  const submit = async (move: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(destDir, move);
    } catch (err) {
      setError(extractErrorMessage(err));
      setBusy(false);
    }
  };

  const title = note.title || 'Untitled';

  return (
    <div className="modal-scrim" onMouseDown={() => { if (!busy) onClose(); }}>
      <div
        className="dlg atv-dlg"
        role="dialog"
        aria-modal="true"
        aria-label="Add to Vault"
        onMouseDown={e => e.stopPropagation()}
      >
        <div className="dlg-head">
          <h3>Add to Vault</h3>
          <button className="x" aria-label="Close" disabled={busy} onClick={onClose}>✕</button>
        </div>

        <div className="atv-body">
          <p className="atv-lead">
            Add <strong>{title}.md</strong> to your vault.
            {dirty
              ? ' Unsaved changes will be written to the vault file; Copy leaves the original file untouched with its last saved content.'
              : ' Copy leaves the original file untouched; Move removes the original after the vault file is written.'}
          </p>

          <label className="field">
            <span className="lbl">Destination folder</span>
            <select
              className="atv-select"
              value={destDir}
              disabled={busy || vaultDirs.length === 0}
              onChange={e => setDestDir(e.target.value)}
            >
              {vaultDirs.map(d => (
                <option key={d.path} value={d.path}>{d.label}</option>
              ))}
            </select>
          </label>

          {relativeImages.length > 0 ? (
            <div className="atv-warn" role="alert">
              <strong>Relative image links detected:</strong>{' '}
              <code>{relativeImages.slice(0, 3).join(', ')}</code>
              {relativeImages.length > 3 ? ` (+${relativeImages.length - 3} more)` : ''}.
              {' '}Moving or copying this file to another folder may break these image links.
            </div>
          ) : null}

          {error ? <div className="test-line err">{error}</div> : null}
        </div>

        <div className="dlg-foot">
          <button className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <div className="dlg-foot-end">
            <button className="ghost" disabled={busy || !destDir} onClick={() => void submit(true)}>
              Move
            </button>
            <button className="solid" autoFocus disabled={busy || !destDir} onClick={() => void submit(false)}>
              Copy
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
