import {
  forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
} from 'react';
import { InsertKind } from './MenuBar';
import { handleMarkdownLinkClick, renderMarkdown } from '../lib/markdown';
import { highlightMarkdown } from '../lib/highlight';
import { detectTextDir } from '../lib/textDir';
import { EditorStats } from './StatusBar';
import { AiOverlay, AiState } from './AiOverlay';
import { Tooltip } from './Tooltip';
import { useHistory } from '../state/useHistory';
import { AiBehavior } from '../state/settings';
import { TweakText, CancelTweak } from '../../wailsjs/go/main/App';

export interface EditorHandle {
  format: (kind: InsertKind) => void;
  undo: () => void;
  redo: () => void;
  focus: () => void;
}

export type ViewMode = 'edit' | 'split' | 'preview';

interface Props {
  noteId: string;
  docKey?: string;
  isNew?: boolean;
  body: string;
  defaultDir?: 'ltr' | 'rtl';
  onChange: (body: string) => void;
  onStats: (stats: EditorStats) => void;
  focus?: boolean;
  behavior: AiBehavior;
  view?: ViewMode;
  onViewChange?: (view: ViewMode) => void;
  splitPct?: number;
  onSplitPctChange?: (pct: number) => void;
}

// Backend preset action keys; anything else is sent as a free-text prompt.
const PRESET_ACTIONS = new Set(['improve', 'shorten', 'grammar', 'formal', 'summarize']);

const IDLE_AI: AiState = {
  phase: 'idle', x: 0, y: 0, arrowX: 0, placement: 'below',
  sel: { start: 0, end: 0, text: '' }, prompt: '', result: '', error: '',
};

// Maximum height a popup (Ask prompt, loading, diff, error) can grow to in
// CSS pixels. Used to reserve space when deciding where to anchor it so it
// never clips the editor's bottom edge.
const POP_MAX_H = 240;

// Decide where the click anchor should sit so the popup fits inside the
// editor area, and which side of the click to render it on.
function placePopup(
  areaH: number, clickY: number, flip: boolean,
): { y: number; placement: 'below' | 'above' } {
  if (flip) {
    // Render above the click; clamp the click to a small top inset so the
    // popup's bottom never leaves the editor area.
    return { y: Math.max(20, clickY), placement: 'above' };
  }
  // Default: render below the click, but pull the anchor upward so
  // clickY + POP_MAX_H fits inside areaH.
  return {
    y: Math.min(clickY, Math.max(20, areaH - POP_MAX_H - 12)),
    placement: 'below',
  };
}

function countWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}
function lineCol(text: string, pos: number): { ln: number; col: number } {
  const upto = text.slice(0, pos);
  const nl = upto.lastIndexOf('\n');
  return { ln: (upto.match(/\n/g)?.length ?? 0) + 1, col: pos - nl };
}
function clamp(v: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, v)); }

// List-item marker at the start of a line: optional indent, a bullet or ordered
// marker, and an optional task-list checkbox.
const LIST_RE = /^(\s*)([-*+]|\d+\.)(\s+)(\[[ xX]\]\s+)?/;
const INDENT = '  ';

// True if `pos` sits inside an open fenced code block (odd number of ``` before it).
function insideFence(text: string, pos: number): boolean {
  const before = text.slice(0, pos);
  const fences = before.match(/^```/gm);
  return !!fences && fences.length % 2 === 1;
}

const WRAP: Partial<Record<InsertKind, [string, string]>> = {
  bold: ['**', '**'], italic: ['*', '*'], code: ['`', '`'], link: ['[', '](https://)'],
};
const PREFIX: Partial<Record<InsertKind, string>> = {
  h1: '# ', h2: '## ', quote: '> ', list: '- ',
};

export const Editor = forwardRef<EditorHandle, Props>(function Editor(
  {
    noteId, docKey, isNew, body, defaultDir = 'ltr', onChange, onStats, focus, behavior,
    view: controlledView, onViewChange, splitPct: controlledSplitPct, onSplitPctChange,
  },
  ref,
) {
  const [localView, setLocalView] = useState<ViewMode>('preview');
  const view = controlledView ?? localView;
  const setView = onViewChange ?? setLocalView;
  // Split-pane ratio: percentage width of the editor (left) pane. Dragged via
  // the divider; clamped so neither pane collapses.
  const [localSplitPct, setLocalSplitPct] = useState(50);
  const splitPct = controlledSplitPct ?? localSplitPct;
  const setSplitPct = onSplitPctChange ?? setLocalSplitPct;
  const splitRef = useRef<HTMLDivElement>(null);
  const [textDir, setTextDir] = useState<'ltr' | 'rtl'>(() => detectTextDir(body) ?? defaultDir);
  const manualDirRef = useRef(false);
  const awaitingFirstTextRef = useRef(detectTextDir(body) === null);
  const [html, setHtml] = useState('');
  const [ai, setAi] = useState<AiState>(IDLE_AI);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const pendingSel = useRef<[number, number] | null>(null);
  const pendingFormatRef = useRef<InsertKind | null>(null);
  const history = useHistory();
  const reqId = useRef(0);          // increments per tweak; identifies the request
  const activeReq = useRef<string>(''); // id of the request currently in flight
  const lastTweakRef = useRef<{
    action: string;
    prompt: string;
    docKey: string;
    body: string;
    sel: { start: number; end: number; text: string };
  } | null>(null);
  // Last click anchor (in editor-area coords) so popup-phase transitions
  // (Ask / loading / diff / error) can re-place themselves.
  const lastClickY = useRef(0);
  const historyKey = docKey ?? noteId;
  const historyKeyRef = useRef(historyKey);
  historyKeyRef.current = historyKey;
  const bodyRef = useRef(body);
  bodyRef.current = body;

  const effectiveView = view;

  const highlightedHtml = useMemo(
    () => (effectiveView === 'preview' ? '' : highlightMarkdown(body)),
    [effectiveView, body],
  );

  function syncScroll() {
    const ta = taRef.current, bd = backdropRef.current;
    if (!ta || !bd) return;
    bd.scrollTop = ta.scrollTop;
    bd.scrollLeft = ta.scrollLeft;
  }

  useLayoutEffect(() => {
    syncScroll();
  }, [body, splitPct, effectiveView, textDir]);

  // Route every body mutation through here so the custom history stays in sync.
  // kind 'type' coalesces rapid typing; 'structural' pushes a discrete entry.
  function commit(next: string, sel: [number, number], kind: 'type' | 'structural') {
    if (next === body) return;
    onChange(next);
    pendingSel.current = sel;
    history.push({ body: next, sel }, kind);
  }

  function applySnapshot(snap: { body: string; sel: [number, number] } | null) {
    if (!snap) return;
    onChange(snap.body);
    pendingSel.current = snap.sel;
  }
  const doUndo = () => applySnapshot(history.undo());
  const doRedo = () => applySnapshot(history.redo());

  useEffect(() => {
    // Switching notes preserves the user's last-chosen view (edit/preview);
    // only a freshly created note forces edit mode so they can start typing.
    // Keying on docKey (sessionId:version) preserves cursor and undo history
    // when a quick-open file is promoted to the vault via Add to Vault.
    if (isNew) setView('edit');
    cancelTweak();
    const detected = detectTextDir(body);
    manualDirRef.current = false;
    awaitingFirstTextRef.current = detected === null;
    setTextDir(detected ?? defaultDir);
    history.reset(body, [body.length, body.length]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyKey]);

  // Cancel any in-flight AI tweak on unmount so stale IPC results never leak.
  useEffect(() => () => {
    const id = activeReq.current;
    activeReq.current = '';
    if (id) void CancelTweak(id);
  }, []);

  // For a newly created empty note, auto-pick direction once the user types the
  // first strong directional characters (unless they flipped it manually).
  useEffect(() => {
    if (!awaitingFirstTextRef.current || manualDirRef.current) return;
    const detected = detectTextDir(body);
    if (detected) {
      awaitingFirstTextRef.current = false;
      setTextDir(detected);
    }
  }, [body]);
  useEffect(() => {
    if (effectiveView === 'preview') cancelTweak();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveView]);

  useEffect(() => {
    onStats({ words: countWords(body), ...cursor() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [body, noteId]);

  useEffect(() => {
    if (effectiveView === 'edit') return;
    let alive = true;
    // Each render is now an IPC round-trip — debounce per-keystroke calls.
    const t = window.setTimeout(() => {
      renderMarkdown(body).then(h => { if (alive) setHtml(h); });
    }, 120);
    return () => { alive = false; window.clearTimeout(t); };
  }, [effectiveView, body]);

  useLayoutEffect(() => {
    if (pendingFormatRef.current && taRef.current) {
      const kind = pendingFormatRef.current;
      pendingFormatRef.current = null;
      taRef.current.focus();
      const w = WRAP[kind];
      if (w) applyWrap(w[0], w[1]);
      else {
        const p = PREFIX[kind];
        if (p) applyPrefix(p);
      }
      return;
    }
    if (pendingSel.current && taRef.current) {
      const [s, e] = pendingSel.current;
      taRef.current.focus();
      taRef.current.setSelectionRange(s, e);
      pendingSel.current = null;
    }
  }, [body, effectiveView]);

  function cursor(): { ln: number; col: number } {
    return lineCol(body, taRef.current?.selectionStart ?? 0);
  }
  const report = () => onStats({ words: countWords(body), ...cursor() });

  // ---- formatting ----
  function applyWrap(before: string, after: string) {
    const ta = taRef.current; if (!ta) return;
    const s = ta.selectionStart, e = ta.selectionEnd;
    commit(
      body.slice(0, s) + before + body.slice(s, e) + after + body.slice(e),
      [s + before.length, e + before.length],
      'structural',
    );
  }
  function applyPrefix(prefix: string) {
    const ta = taRef.current; if (!ta) return;
    const s = ta.selectionStart;
    const lineStart = body.lastIndexOf('\n', s - 1) + 1;
    commit(
      body.slice(0, lineStart) + prefix + body.slice(lineStart),
      [s + prefix.length, s + prefix.length],
      'structural',
    );
  }
  function format(kind: InsertKind) {
    if (effectiveView === 'preview') {
      pendingFormatRef.current = kind;
      setView('edit');
      return;
    }
    const w = WRAP[kind]; if (w) return applyWrap(w[0], w[1]);
    const p = PREFIX[kind]; if (p) applyPrefix(p);
  }
  useImperativeHandle(ref, () => ({
    format,
    undo: doUndo,
    redo: doRedo,
    focus: () => { taRef.current?.focus(); },
  }));

  // ---- AI tweak ----
  function openBubble(e: React.MouseEvent<HTMLTextAreaElement>) {
    const ta = taRef.current, area = areaRef.current;
    if (!ta || !area) return;
    const start = ta.selectionStart, end = ta.selectionEnd;
    if (end <= start) return; // no selection
    const text = body.slice(start, end);
    const r = area.getBoundingClientRect();
    const clickY = e.clientY - r.top;
    // Stash the click y so the popup phase transitions (Ask / loading /
    // diff / error) can decide where to anchor themselves.
    lastClickY.current = clickY;
    // When the user has pinned the overlay in Settings, the bubble ignores
    // the click point and AiOverlay centers itself on the bottom edge.
    if (behavior.aiOverlayFixed) {
      setAi({ ...IDLE_AI, phase: 'bubble',
              x: 0, y: 0, sel: { start, end, text } });
      return;
    }
    // The bubble keeps its original "lift above the click" placement —
    // the upward overflow fix is for the taller popups, not the bubble.
    const bubbleX = clamp(e.clientX - r.left, 130, r.width - 130);
    setAi({
      ...IDLE_AI, phase: 'bubble',
      x: bubbleX,
      y: clamp(clickY, 56, r.height - 20),
      // Arrow tracks the click x relative to the bubble's left edge so it
      // points at the selection even when the bubble is clamped horizontally.
      arrowX: clamp(e.clientX - r.left - bubbleX + 130, 12, 248),
      sel: { start, end, text },
    });
  }

  // Move the overlay's y/placement to a popup-friendly spot, preserving the
  // rest of the state. Use this whenever we transition from the bubble to a
  // popup phase (Ask / loading / diff / error) so the taller popup never
  // overflows the editor area.
  function placeForPopup(s: AiState, flip: boolean): AiState {
    if (behavior.aiOverlayFixed) return s; // fixed mode ignores the click
    const area = areaRef.current;
    if (!area) return s;
    const { y, placement } = placePopup(area.getBoundingClientRect().height,
      lastClickY.current, flip);
    return { ...s, y, placement };
  }

  async function runTweak(action: string, prompt = '') {
    const prevId = activeReq.current;
    if (prevId) void CancelTweak(prevId);

    const id = `tweak-${++reqId.current}`;
    activeReq.current = id;
    const snap = {
      action,
      prompt,
      docKey: historyKeyRef.current,
      body: bodyRef.current,
      sel: { ...ai.sel },
    };
    lastTweakRef.current = snap;
    setAi(s => placeForPopup({ ...s, phase: 'loading' }, behavior.aiFlipAbove));
    try {
      const result = await TweakText({
        id, action, prompt, text: snap.sel.text,
        systemPrompt: behavior.systemPrompt,
        tone: behavior.tone,
        language: behavior.language,
        verbosity: behavior.verbosity,
        temperature: behavior.temperature,
        preserveMarkdown: behavior.preserveMarkdown,
      } as any);
      if (
        activeReq.current !== id
        || historyKeyRef.current !== snap.docKey
        || bodyRef.current !== snap.body
      ) {
        return; // superseded, canceled, or document changed while in flight
      }
      setAi(s => placeForPopup({ ...s, sel: snap.sel, phase: 'diff', result }, behavior.aiFlipAbove));
    } catch (err: any) {
      // If the user canceled or switched notes, swallow the error.
      if (activeReq.current !== id || historyKeyRef.current !== snap.docKey) return;
      setAi(s => placeForPopup(
        { ...s, phase: 'error', error: String(err?.message ?? err) },
        behavior.aiFlipAbove,
      ));
    }
  }

  // Run a custom command: a known preset goes through `action`, else `prompt`.
  function runInstruction(instruction: string) {
    if (PRESET_ACTIONS.has(instruction)) runTweak(instruction);
    else runTweak('', instruction);
  }

  function cancelTweak() {
    const id = activeReq.current;
    activeReq.current = ''; // mark canceled so the pending await is swallowed
    if (id) void CancelTweak(id);
    setAi(IDLE_AI);
  }

  function replaceWith(text: string, insertBelow: boolean) {
    const snap = lastTweakRef.current;
    if (snap && (historyKeyRef.current !== snap.docKey || bodyRef.current !== snap.body)) {
      cancelTweak();
      return;
    }
    const { start, end } = ai.sel;
    const next = insertBelow
      ? body.slice(0, end) + '\n\n' + text + body.slice(end)
      : body.slice(0, start) + text + body.slice(end);
    const sel: [number, number] = insertBelow
      ? [end + 2, end + 2 + text.length]
      : [start, start + text.length];
    commit(next, sel, 'structural');
    setAi(IDLE_AI);
  }

  // Drag the split divider: track pointer over the split container and set the
  // left pane width as a percentage. Pointer capture keeps it smooth over the
  // textarea/iframe-free preview.
  function onDividerDown(e: React.PointerEvent) {
    e.preventDefault();
    const container = splitRef.current;
    if (!container) return;
    const move = (ev: PointerEvent) => {
      const r = container.getBoundingClientRect();
      // Respect text direction: in RTL the editor pane is on the right.
      const raw = ((ev.clientX - r.left) / r.width) * 100;
      const pct = textDir === 'rtl' ? 100 - raw : raw;
      setSplitPct(clamp(pct, 20, 80));
    };
    // Suppress text selection / caret jumps in either pane while dragging.
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    const up = () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // ---- render ----
  const fb = (kind: InsertKind, label: React.ReactNode, title: string) => (
    <Tooltip tip={title}><button className="fb" onClick={() => format(kind)}>{label}</button></Tooltip>
  );

  // Plain typing: record into history (coalesced), let React handle the value.
  const onType = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const ta = e.target;
    if (ai.phase !== 'idle') cancelTweak();
    history.push({ body: ta.value, sel: [ta.selectionStart, ta.selectionEnd] }, 'type');
    onChange(ta.value);
  };

  // Enter on a list item continues / exits the list. Returns true if handled.
  function handleEnter(): boolean {
    const ta = taRef.current; if (!ta) return false;
    const s = ta.selectionStart, e = ta.selectionEnd;
    if (s !== e) return false;
    if (insideFence(body, s)) return false;
    const lineStart = body.lastIndexOf('\n', s - 1) + 1;
    const line = body.slice(lineStart, s);
    const m = LIST_RE.exec(line);
    if (!m) return false;

    const [, indent, marker, gap, task] = m;
    const contentAfterMarker = line.slice(m[0].length);
    // Empty item (marker only) → exit the list / outdent.
    if (contentAfterMarker.trim() === '') {
      const next = body.slice(0, lineStart) + body.slice(s);
      commit(next, [lineStart, lineStart], 'structural');
      return true;
    }
    // Continue the list.
    let nextMarker = marker;
    if (/^\d+\.$/.test(marker)) nextMarker = (parseInt(marker, 10) + 1) + '.';
    const taskPart = task ? '[ ] ' : '';
    const ins = '\n' + indent + nextMarker + gap + taskPart;
    const next = body.slice(0, s) + ins + body.slice(e);
    const caret = s + ins.length;
    commit(next, [caret, caret], 'structural');
    return true;
  }

  // Tab / Shift+Tab: indent or outdent. Handles single caret and multi-line selection.
  function handleTab(outdent: boolean): boolean {
    const ta = taRef.current; if (!ta) return false;
    const s = ta.selectionStart, e = ta.selectionEnd;
    const firstLineStart = body.lastIndexOf('\n', s - 1) + 1;

    if (s === e && !outdent) {
      const line = body.slice(firstLineStart, s);
      // On a list line, indent the whole line; otherwise insert spaces at caret.
      if (LIST_RE.test(line)) {
        const next = body.slice(0, firstLineStart) + INDENT + body.slice(firstLineStart);
        commit(next, [s + INDENT.length, s + INDENT.length], 'structural');
      } else {
        const next = body.slice(0, s) + INDENT + body.slice(e);
        commit(next, [s + INDENT.length, s + INDENT.length], 'structural');
      }
      return true;
    }

    // Selection (or outdent): operate on every covered line.
    const regionEnd = e;
    const region = body.slice(firstLineStart, regionEnd);
    const lines = region.split('\n');
    let delta = 0, firstDelta = 0;
    const out = lines.map((ln, i) => {
      if (outdent) {
        const m = ln.match(/^( {1,2}|\t)/);
        if (m) {
          const removed = m[1].length;
          if (i === 0) firstDelta = -removed;
          delta -= removed;
          return ln.slice(removed);
        }
        return ln;
      }
      if (i === 0) firstDelta = INDENT.length;
      delta += INDENT.length;
      return INDENT + ln;
    });
    const next = body.slice(0, firstLineStart) + out.join('\n') + body.slice(regionEnd);
    commit(next, [Math.max(firstLineStart, s + firstDelta), e + delta], 'structural');
    return true;
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') { cancelTweak(); return; }

    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); return; }
      if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); doRedo(); return; }
      if (k === 'b') { e.preventDefault(); format('bold'); return; }
      if (k === 'i') { e.preventDefault(); format('italic'); return; }
      if (k === 'k') { e.preventDefault(); format('link'); return; }
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      if (handleEnter()) e.preventDefault();
      return;
    }
    if (e.key === 'Tab') {
      if (handleTab(e.shiftKey)) e.preventDefault();
      return;
    }
  };

  return (
    <div className={`editor${focus ? ' focus' : ''}`}>
      <div className="fmtbar">
        {fb('bold', <b>B</b>, 'Bold')}
        {fb('italic', <i>I</i>, 'Italic')}
        {fb('h1', 'H', 'Heading')}
        {fb('quote', '“”', 'Quote')}
        {fb('code', '</>', 'Code')}
        {fb('list', '≡', 'List')}
        <Tooltip tip={`Text direction: ${textDir.toUpperCase()} (click to flip)`}>
          <button
            className="fb"
            onClick={() => {
              manualDirRef.current = true;
              awaitingFirstTextRef.current = false;
              setTextDir(d => (d === 'ltr' ? 'rtl' : 'ltr'));
            }}
          >
            {textDir === 'ltr' ? '⇥' : '⇤'}
          </button>
        </Tooltip>
        <span className="sp" />
        <div className="seg-sm" role="group" aria-label="View mode">
          <button className={view === 'edit' ? 'on' : ''} onClick={() => setView('edit')}>Edit</button>
          <button className={view === 'split' ? 'on' : ''} onClick={() => setView('split')}>Split</button>
          <button className={view === 'preview' ? 'on' : ''} onClick={() => setView('preview')}>Preview</button>
        </div>
      </div>

      <div className={effectiveView === 'split' ? 'editor-split' : 'editor-single'} ref={splitRef}>
        {effectiveView !== 'preview' && (
          <div
            className="editor-area"
            ref={areaRef}
            style={effectiveView === 'split' ? { flex: `0 0 ${splitPct}%` } : undefined}
          >
            <div
              ref={backdropRef}
              className="md-highlight"
              dir={textDir}
              aria-hidden="true"
              dangerouslySetInnerHTML={{ __html: highlightedHtml }}
            />
            <textarea
              ref={taRef}
              className="md-input"
              dir={textDir}
              value={body}
              placeholder="Start writing… select a paragraph to tweak it with AI."
              spellCheck
              onChange={onType}
              onScroll={syncScroll}
              onKeyDown={onKeyDown}
              onKeyUp={report}
              onClick={report}
              onSelect={report}
              onMouseDown={() => { if (ai.phase !== 'idle') cancelTweak(); }}
              onMouseUp={openBubble}
            />
            <AiOverlay
              state={ai}
              commands={behavior.commands}
              fixed={behavior.aiOverlayFixed}
              onQuick={action => runTweak(action)}
              onAsk={() => setAi(s => placeForPopup({ ...s, phase: 'prompt' }, behavior.aiFlipAbove))}
              onPromptChange={v => setAi(s => ({ ...s, prompt: v }))}
              onRunPrompt={() => runTweak('', ai.prompt)}
              onCommand={instruction => runInstruction(instruction)}
              onReplace={() => replaceWith(ai.result, false)}
              onInsert={() => replaceWith(ai.result, true)}
              onDiscard={cancelTweak}
              onCancel={cancelTweak}
              onRetry={() => {
                const last = lastTweakRef.current;
                if (last) void runTweak(last.action, last.prompt);
                else void runTweak('', ai.prompt);
              }}
            />
          </div>
        )}
        {effectiveView === 'split' && (
          <Tooltip tip="Drag to resize · double-click to reset">
            <div
              className="split-divider"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize panes"
              onPointerDown={onDividerDown}
              onDoubleClick={() => setSplitPct(50)}
            />
          </Tooltip>
        )}
        {effectiveView !== 'edit' && (
          <div
            className="preview"
            style={effectiveView === 'split' ? { flex: '1 1 0' } : undefined}
          >
            <div
              className="real"
              dir={textDir}
              onClick={handleMarkdownLinkClick}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          </div>
        )}
      </div>
    </div>
  );
});
