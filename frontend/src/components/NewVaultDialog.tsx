import { useEffect, useState } from 'react';

interface Props {
  onCreate: (name: string) => Promise<void>;
  onClose: () => void;
}

// Prompts for the new vault's folder name before opening the native parent
// directory picker, clearly distinguishing New Vault from Open Existing.
export function NewVaultDialog({ onCreate, onClose }: Props) {
  const [name, setName] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const trimmed = name.trim();
  const submit = () => {
    if (!trimmed) return;
    void onCreate(trimmed);
  };

  return (
    <div className="modal-scrim" onMouseDown={onClose}>
      <div
        className="dlg atv-dlg"
        role="dialog"
        aria-modal="true"
        aria-label="New Vault"
        onMouseDown={e => e.stopPropagation()}
      >
        <div className="dlg-head">
          <h3>New Vault</h3>
          <button className="x" aria-label="Close" onClick={onClose}>✕</button>
        </div>

        <div className="atv-body">
          <p className="atv-lead">
            Choose a name for your new vault, then pick where to create the folder on your computer.
          </p>
          <input
            type="text"
            className="nv-input"
            autoFocus
            placeholder="e.g. Work, Personal, Study"
            value={name}
            onChange={e => setName(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
          />
        </div>

        <div className="dlg-foot">
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <div className="dlg-foot-end">
            <button type="button" className="solid" disabled={!trimmed} onClick={submit}>
              Choose Location &amp; Create…
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
