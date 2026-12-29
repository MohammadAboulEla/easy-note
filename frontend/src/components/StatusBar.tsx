import { Dir } from '../state/settings';
import { Tooltip } from './Tooltip';

export interface EditorStats {
  words: number;
  ln: number;
  col: number;
}

export type SaveStatus = 'saved' | 'unsaved' | 'saving' | 'error';

interface Props {
  mode: string;          // e.g. "Markdown" or "Focus mode"
  stats: EditorStats;
  dir: Dir;
  saveStatus?: SaveStatus;
  saveError?: string | null;
}

export function StatusBar({ mode, stats, dir, saveStatus, saveError }: Props) {
  return (
    <div className="statusbar">
      <span className="sb-accent">● {mode}</span>
      <span>{stats.words} words</span>
      <span>Ln {stats.ln}, Col {stats.col}</span>
      <div className="right">
        {saveStatus === 'saving' ? (
          <span className="sb-status">Saving…</span>
        ) : saveStatus === 'error' ? (
          <Tooltip tip={saveError || 'Save failed'}>
            <span className="sb-status sb-err">Save failed</span>
          </Tooltip>
        ) : saveStatus === 'unsaved' ? (
          <span className="sb-status sb-unsaved">Unsaved</span>
        ) : saveStatus === 'saved' ? (
          <span className="sb-status">Saved</span>
        ) : null}
        <span>UTF-8</span>
        <span>{dir.toUpperCase()}</span>
      </div>
    </div>
  );
}
