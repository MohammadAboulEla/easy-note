// Markdown rendering is done in Go (goldmark + bluemonday + Chroma class-based
// highlighting) so notes render identically everywhere and code blocks get real
// coloring. This wraps the generated binding; each call is an IPC round-trip, so
// callers should debounce per-keystroke use (the Editor preview effect does).
import type { MouseEvent } from 'react';
import { RenderMarkdown } from '../../wailsjs/go/main/App';
import { BrowserOpenURL } from '../../wailsjs/runtime/runtime';

/** Render markdown to sanitized HTML via the Go backend. */
export async function renderMarkdown(md: string): Promise<string> {
  try {
    return await RenderMarkdown(md);
  } catch {
    return '';
  }
}

/**
 * Intercept anchor clicks inside rendered Markdown so external URLs open in the
 * OS browser instead of navigating the frameless Wails WebView away from EasyNote.
 */
export function handleMarkdownLinkClick(e: MouseEvent<HTMLElement>): void {
  const target = e.target as HTMLElement | null;
  const anchor = target?.closest('a');
  if (!anchor) return;

  const rawHref = (anchor.getAttribute('href') || '').trim();
  e.preventDefault();
  if (!rawHref) return;

  if (rawHref.startsWith('#')) {
    const id = decodeURIComponent(rawHref.slice(1));
    if (!id) return;
    const container = e.currentTarget;
    const heading = Array.from(container.querySelectorAll<HTMLElement>('[id]'))
      .find(el => el.id === id);
    heading?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }

  const resolved = anchor.href;
  if (/^(https?:|mailto:)/i.test(resolved)) {
    BrowserOpenURL(resolved);
  }
}
