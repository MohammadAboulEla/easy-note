import { useEffect, useMemo, useRef, useState } from 'react';
import { UpdateStatus } from '../state/useUpdater';
import { CheckCircleIcon, DownloadIcon, ExternalLinkIcon, RefreshIcon } from './icons';

interface UpdateDialogProps {
  status: UpdateStatus;
  installError?: string;
  onClose: () => void;
  onDownload: () => Promise<void>;
  onCancelDownload: () => Promise<void>;
  onInstall: () => Promise<void>;
  onSkip: (version: string) => Promise<void>;
  onOpenGithub: (url?: string) => Promise<void>;
}

interface ParsedNoteLine {
  kind: 'heading' | 'bullet' | 'text';
  text: string;
}

function formatBytes(bytes: number): string {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 MB';
  const mb = n / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

function formatPublishedDate(raw: string): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

// Parse basic release notes lines safely without dangerouslySetInnerHTML.
function parseReleaseNotes(raw: string): ParsedNoteLine[] {
  const trimmed = (raw || '').trim();
  if (!trimmed) return [];
  return trimmed
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .map(line => {
      if (/^#{1,4}\s+/.test(line)) {
        return { kind: 'heading', text: line.replace(/^#{1,4}\s+/, '').replace(/\*\*/g, '') };
      }
      if (/^[-*•]\s+/.test(line)) {
        return { kind: 'bullet', text: line.replace(/^[-*•]\s+/, '').replace(/\*\*/g, '') };
      }
      return { kind: 'text', text: line.replace(/\*\*/g, '') };
    });
}

export function UpdateDialog({
  status,
  installError = '',
  onClose,
  onDownload,
  onCancelDownload,
  onInstall,
  onSkip,
  onOpenGithub,
}: UpdateDialogProps) {
  const autoInstallRef = useRef(false);
  const [localError, setLocalError] = useState('');

  const state = status.state || 'idle';
  const errMsg = localError || installError || status.error;
  const lockingApply = state === 'applying' && !errMsg;
  const busy = state === 'downloading' || state === 'verifying' || lockingApply;
  const canDownload = Boolean(status.assetUrl && status.latestVersion && status.writable !== false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !lockingApply) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, lockingApply]);

  useEffect(() => {
    if (state === 'ready' && autoInstallRef.current) {
      autoInstallRef.current = false;
      void onInstall().catch(err => {
        setLocalError(err instanceof Error ? err.message : String(err));
      });
    } else if (state === 'available' || state === 'error') {
      autoInstallRef.current = false;
    }
  }, [state, onInstall]);

  const parsedNotes = useMemo(() => parseReleaseNotes(status.releaseNotes), [status.releaseNotes]);
  const publishedDate = useMemo(() => formatPublishedDate(status.publishedAt), [status.publishedAt]);

  const handleUpdateNow = () => {
    setLocalError('');
    autoInstallRef.current = true;
    void onDownload();
  };

  const handleRestartAndInstall = () => {
    setLocalError('');
    void onInstall().catch(err => {
      setLocalError(err instanceof Error ? err.message : String(err));
    });
  };

  const handleCancelDownload = () => {
    autoInstallRef.current = false;
    void onCancelDownload();
  };

  const handleSkip = () => {
    autoInstallRef.current = false;
    void onSkip(status.latestVersion || '');
    onClose();
  };

  const pct = Math.min(100, Math.max(0, status.progress || 0));

  return (
    <div className="modal-scrim" onMouseDown={() => { if (!lockingApply) onClose(); }}>
      <div
        className="dlg upd-dlg"
        role="dialog"
        aria-modal="true"
        aria-label="EasyNote Update"
        onMouseDown={e => e.stopPropagation()}
      >
        <div className="dlg-head">
          <h3>EasyNote Update</h3>
          <button
            className="x"
            aria-label="Close"
            disabled={lockingApply}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="upd-body">
          <div className="upd-ver-card">
            <div className="upd-ver-col">
              <span className="upd-ver-lbl">Current</span>
              <span className="upd-ver-num" dir="ltr">
                v{status.currentVersion || '0.0.0'}
              </span>
            </div>
            {status.latestVersion ? (
              <>
                <span className="upd-ver-arrow" dir="ltr">→</span>
                <div className="upd-ver-col">
                  <span className="upd-ver-lbl">Latest</span>
                  <span className="upd-ver-num new" dir="ltr">
                    v{status.latestVersion}
                  </span>
                </div>
              </>
            ) : null}
            <div className="upd-ver-meta">
              {publishedDate ? <span>Released: {publishedDate}</span> : null}
              {status.assetSize > 0 ? <span>Size: {formatBytes(status.assetSize)}</span> : null}
            </div>
          </div>

          {status.writable === false ? (
            <div className="upd-notice err">
              <div className="upd-notice-col">
                <span>
                  The application folder is read-only, so automatic replacement cannot run here.
                  Download the latest release manually from GitHub.
                </span>
                <button
                  className="upd-mini-btn"
                  type="button"
                  onClick={() => void onOpenGithub(status.releaseUrl)}
                >
                  <ExternalLinkIcon size={12} />
                  <span>Open on GitHub</span>
                </button>
              </div>
            </div>
          ) : null}

          {state === 'downloading' || state === 'verifying' || state === 'applying' ? (
            <div className="upd-progress">
              <div className="upd-progress-head">
                <span>
                  {state === 'downloading'
                    ? `Downloading update… ${formatBytes(status.downloadedBytes)} / ${formatBytes(status.totalBytes || status.assetSize)}`
                    : state === 'verifying'
                      ? 'Verifying checksum and extracting files…'
                      : 'Applying update and restarting EasyNote…'}
                </span>
                <span className="upd-progress-pct" dir="ltr">{pct}%</span>
              </div>
              <div className="upd-bar-track">
                <div className="upd-bar-fill" style={{ width: `${pct}%` }} />
              </div>
            </div>
          ) : state === 'ready' ? (
            <div className="upd-notice ok">
              <CheckCircleIcon size={15} />
              <span>Download verified — ready to restart and complete the update.</span>
            </div>
          ) : null}

          {errMsg ? (
            <div className="upd-notice err">
              <div className="upd-notice-col">
                <span>{errMsg}</span>
              </div>
            </div>
          ) : null}

          <div className="upd-notes-sec">
            <div className="upd-notes-title">What’s New</div>
            <div className="upd-notes-box" dir="auto">
              {parsedNotes.length > 0 ? (
                parsedNotes.map((item, idx) => {
                  if (item.kind === 'heading') {
                    return <div key={idx} className="upd-note-h">{item.text}</div>;
                  }
                  if (item.kind === 'bullet') {
                    return (
                      <div key={idx} className="upd-note-li">
                        <span className="upd-note-dot">•</span>
                        <span>{item.text}</span>
                      </div>
                    );
                  }
                  return <p key={idx} className="upd-note-p">{item.text}</p>;
                })
              ) : (
                <div className="upd-note-empty">No release notes provided.</div>
              )}
            </div>
          </div>
        </div>

        <div className="dlg-foot upd-foot">
          <div className="upd-foot-grp">
            {!busy && status.latestVersion ? (
              <button className="upd-link-btn" type="button" onClick={handleSkip}>
                Skip This Version
              </button>
            ) : null}
            <button
              className="upd-link-btn"
              type="button"
              onClick={() => void onOpenGithub(status.releaseUrl)}
            >
              <ExternalLinkIcon size={12} />
              <span>Open on GitHub</span>
            </button>
          </div>

          <div className="upd-foot-grp">
            {state === 'downloading' ? (
              <button className="ghost" type="button" onClick={handleCancelDownload}>
                Cancel Download
              </button>
            ) : !lockingApply ? (
              <button className="ghost" type="button" onClick={onClose}>
                Later
              </button>
            ) : null}

            {state === 'ready' ? (
              <button
                className="solid upd-ok upd-btn-ico"
                type="button"
                onClick={handleRestartAndInstall}
              >
                <RefreshIcon size={13} />
                <span>Restart &amp; Install</span>
              </button>
            ) : !busy && canDownload ? (
              <button
                className="solid upd-btn-ico"
                type="button"
                onClick={handleUpdateNow}
              >
                <DownloadIcon size={13} />
                <span>{state === 'error' ? 'Retry' : 'Update Now'}</span>
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
