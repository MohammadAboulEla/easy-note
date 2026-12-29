import { Quit, WindowMinimise, WindowToggleMaximise } from '../../wailsjs/runtime/runtime';
import appImage from '../assets/images/app-image.png';
import { Tooltip } from './Tooltip';

// Custom title bar for the frameless window. Stays LTR in every direction mode
// (the `.titlebar` rule pins `direction: ltr`). The bar itself is draggable;
// the window controls opt out of dragging via `.no-drag`.
export function TitleBar({ title, dirty }: { title: string; dirty?: boolean }) {
  return (
    <div className="titlebar drag">
      <img className="appicon" src={appImage} alt="" draggable={false} />
      <span className="title">{title}</span>
      {dirty ? (
        <Tooltip tip="Unsaved changes">
          <span className="dirty-dot no-drag" role="img" aria-label="Unsaved changes" />
        </Tooltip>
      ) : null}
      <span className="wctrl no-drag">
        <button className="wc" aria-label="Minimize" onClick={() => WindowMinimise()}>—</button>
        <button className="wc" aria-label="Maximize" onClick={() => WindowToggleMaximise()}>▢</button>
        <button className="wc x" aria-label="Close" onClick={() => Quit()}>✕</button>
      </span>
    </div>
  );
}
