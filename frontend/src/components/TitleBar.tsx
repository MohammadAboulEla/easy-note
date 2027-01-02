import type { CSSProperties } from 'react';
import { Quit, WindowMinimise, WindowToggleMaximise } from '../../wailsjs/runtime/runtime';
import appImage from '../assets/images/app-image.png';
import { UpdateStatus, isActionableUpdate } from '../state/useUpdater';
import { CheckCircleIcon, DownloadIcon } from './icons';
import { Tooltip } from './Tooltip';

interface TitleBarProps {
  title: string;
  dirty?: boolean;
  updateStatus?: UpdateStatus;
  onOpenUpdate?: () => void;
}

// Custom title bar for the frameless window. Stays LTR in every direction mode
// (the `.titlebar` rule pins `direction: ltr`). The bar itself is draggable;
// the window controls and update tag opt out of dragging via `.no-drag`.
export function TitleBar({ title, dirty, updateStatus, onOpenUpdate }: TitleBarProps) {
  const updState = updateStatus?.state;
  const showUpdateTag = isActionableUpdate(updState);

  let pillLabel = '';
  let pillTip = '';
  if (showUpdateTag) {
    if (updState === 'ready') {
      pillLabel = 'Restart to Update';
      pillTip = 'Update is verified and ready — click to restart and install';
    } else if (updState === 'applying') {
      pillLabel = 'Updating…';
      pillTip = 'Applying update and restarting EasyNote…';
    } else if (updState === 'downloading' || updState === 'verifying') {
      const pct = updateStatus?.progress ?? 0;
      pillLabel = `${pct}%`;
      pillTip = `Downloading update (${pct}%) — click to view progress`;
    } else {
      const ver = updateStatus?.latestVersion || '';
      pillLabel = ver ? `Update v${ver}` : 'Update';
      pillTip = `New release v${ver} is available — click to review and update`;
    }
  }

  const isDownloading = updState === 'downloading' || updState === 'verifying';
  const pillStyle = isDownloading
    ? ({ '--upd-pct': `${updateStatus?.progress ?? 0}%` } as CSSProperties)
    : undefined;

  return (
    <div className="titlebar drag">
      <img className="appicon" src={appImage} alt="" draggable={false} />
      <span className="title">{title}</span>
      {dirty ? (
        <Tooltip tip="Unsaved changes">
          <span className="dirty-dot no-drag" role="img" aria-label="Unsaved changes" />
        </Tooltip>
      ) : null}
      <div className="titlebar-end no-drag">
        {showUpdateTag ? (
          <Tooltip tip={pillTip}>
            <button
              type="button"
              className={`upd-pill${updState === 'ready' ? ' ready' : ''}${isDownloading ? ' downloading' : ''}`}
              style={pillStyle}
              onClick={onOpenUpdate}
            >
              {updState === 'available' ? <span className="upd-dot" /> : null}
              {updState === 'ready' ? <CheckCircleIcon size={12} /> : <DownloadIcon size={12} />}
              <span>{pillLabel}</span>
            </button>
          </Tooltip>
        ) : null}
        <span className="wctrl">
          <button className="wc" aria-label="Minimize" onClick={() => WindowMinimise()}>—</button>
          <button className="wc" aria-label="Maximize" onClick={() => WindowToggleMaximise()}>▢</button>
          <button className="wc x" aria-label="Close" onClick={() => Quit()}>✕</button>
        </span>
      </div>
    </div>
  );
}
