import { useEffect } from 'react';

export interface DialogAction {
  label: string;
  variant?: 'ghost' | 'solid' | 'danger';
  autoFocus?: boolean;
  onClick: () => void;
}

interface Props {
  title: string;
  message: string;
  cancelLabel?: string;
  onCancel: () => void;
  actions: DialogAction[];
}

// Multi-action modal dialog (e.g. Save/Discard/Cancel or Reload/Overwrite/Cancel).
// Reuses the shared scrim/dialog markup and closes on Escape.
export function ChoiceDialog({ title, message, cancelLabel = 'Cancel', onCancel, actions }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="modal-scrim" onMouseDown={onCancel}>
      <div
        className="dlg confirm-dlg"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={e => e.stopPropagation()}
      >
        <div className="dlg-head">
          <h3>{title}</h3>
          <button className="x" aria-label="Close" onClick={onCancel}>✕</button>
        </div>
        <div className="confirm-body">
          <p>{message}</p>
        </div>
        <div className="dlg-foot">
          {cancelLabel ? (
            <button className="ghost" onClick={onCancel}>{cancelLabel}</button>
          ) : null}
          <div className="dlg-foot-end">
            {actions.map(a => (
              <button
                key={a.label}
                className={a.variant ?? 'ghost'}
                autoFocus={a.autoFocus}
                onClick={a.onClick}
              >
                {a.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
