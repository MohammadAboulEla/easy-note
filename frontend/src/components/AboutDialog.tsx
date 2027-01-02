import { useEffect, useState } from 'react';
import { BrowserOpenURL } from '../../wailsjs/runtime/runtime';
import { AppVersion } from '../../wailsjs/go/main/App';
import appImage from '../assets/images/app-image.png';
import { UpdateStatus, isActionableUpdate } from '../state/useUpdater';
import { DownloadIcon, RefreshIcon } from './icons';

interface AboutDialogProps {
  onClose: () => void;
  updateStatus: UpdateStatus;
  autoCheckUpdates: boolean;
  onCheckUpdates: () => void;
  onOpenUpdate: () => void;
  onToggleAutoCheck: (enabled: boolean) => void;
}

export function AboutDialog({
  onClose,
  updateStatus,
  autoCheckUpdates,
  onCheckUpdates,
  onOpenUpdate,
  onToggleAutoCheck,
}: AboutDialogProps) {
  const [ver, setVer] = useState<{ version: string; build: string } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => { AppVersion().then(setVer).catch(() => {}); }, []);

  const st = updateStatus.state || 'idle';
  const actionable = isActionableUpdate(st);

  let updateSummary = 'Checks GitHub Releases';
  if (st === 'checking') updateSummary = 'Checking for updates…';
  else if (st === 'available' || st === 'downloading' || st === 'verifying') {
    updateSummary = `Update available: v${updateStatus.latestVersion}`;
  } else if (st === 'ready') {
    updateSummary = `v${updateStatus.latestVersion} is ready to install`;
  } else if (st === 'up_to_date') {
    updateSummary = 'You’re up to date';
  } else if (st === 'error') {
    updateSummary = updateStatus.error || 'Could not check for updates';
  }

  return (
    <div className="modal-scrim" onMouseDown={onClose}>
      <div className="dlg about-dlg" role="dialog" aria-modal="true" aria-label="About EasyNote"
        onMouseDown={e => e.stopPropagation()}>
        <div className="dlg-head">
          <h3>About EasyNote</h3>
          <button className="x" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <div className="about">
          <img className="logo" src={appImage} alt="EasyNote" />
          <h3>EasyNote</h3>
          <div className="ver">{ver ? `Version ${ver.version} · build ${ver.build}` : '\u00a0'}</div>
          <p>A minimalist, markdown-first notebook with built-in AI editing. Light &amp; dark, LTR &amp; RTL.</p>
          <div className="links">
            <button onClick={() => BrowserOpenURL('https://github.com/MohammadAboulEla/easy-note')}>GitHubRepo</button>
            <button onClick={() => BrowserOpenURL('https://github.com/MohammadAboulEla/easy-note/releases')}>Releases</button>
          </div>
          <div className="about-upd">
            <div className="about-upd-top">
              <div className="about-upd-info">
                <span className="about-upd-title">App Updates</span>
                <span className={`about-upd-sub${actionable ? ' avail' : st === 'error' ? ' err' : ''}`}>
                  {updateSummary}
                </span>
              </div>
              {actionable ? (
                <button type="button" className="about-upd-btn accent" onClick={onOpenUpdate}>
                  <DownloadIcon size={12} />
                  <span>View Update</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="about-upd-btn"
                  disabled={st === 'checking'}
                  onClick={onCheckUpdates}
                >
                  <RefreshIcon size={12} />
                  <span>Check for Updates</span>
                </button>
              )}
            </div>
            <label className="about-upd-check">
              <input
                type="checkbox"
                checked={autoCheckUpdates}
                onChange={e => onToggleAutoCheck(e.target.checked)}
              />
              <span>Check automatically on startup</span>
            </label>
          </div>
        </div>
        <div className="dlg-foot" style={{ justifyContent: 'center' }}>
          <button className="ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
