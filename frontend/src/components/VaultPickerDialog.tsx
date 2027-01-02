import { useEffect, useRef, useState } from 'react';
import { extractErrorMessage } from '../state/useDocuments';

interface Props {
  candidates: string[];
  onSelect: (dir: string) => Promise<void>;
}

function baseName(p: string): string {
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

// Shown once when migrating from a legacy links.json that had multiple folders.
// Lets the user pick which folder becomes the single Vault root without moving files.
export function VaultPickerDialog({ candidates, onSelect }: Props) {
  const [selected, setSelected] = useState(candidates[0] ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => () => { mountedRef.current = false; }, []);

  const confirm = async () => {
    if (!selected || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSelect(selected);
    } catch (err) {
      if (mountedRef.current) setError(extractErrorMessage(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <div className="modal-scrim">
      <div
        className="dlg atv-dlg"
        role="dialog"
        aria-modal="true"
        aria-label="Choose your Vault folder"
      >
        <div className="dlg-head">
          <h3>Choose your Vault folder</h3>
        </div>
        <div className="atv-body">
          <p className="atv-lead">
            EasyNote now uses one root Vault folder for autosaved notes. Pick which of your
            existing folders should be your vault. No files will be moved or deleted.
          </p>
          <div className="vault-pick-list" role="radiogroup" aria-label="Vault folders">
            {candidates.map(dir => (
              <button
                key={dir}
                type="button"
                role="radio"
                aria-checked={selected === dir}
                className={`vault-pick-item${selected === dir ? ' on' : ''}`}
                disabled={busy}
                onClick={() => setSelected(dir)}
              >
                <span className="vp-name">{baseName(dir)}</span>
                <span className="vp-path">{dir}</span>
              </button>
            ))}
          </div>
          {error ? <div className="test-line err">{error}</div> : null}
        </div>
        <div className="dlg-foot">
          <div className="dlg-foot-end">
            <button className="solid" autoFocus disabled={busy || !selected} onClick={() => void confirm()}>
              Use as Vault
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
