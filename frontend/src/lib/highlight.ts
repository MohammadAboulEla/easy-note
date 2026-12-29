// Zero-dependency Markdown syntax highlighter for edit mode.
// Emits <span class="md-..."> tokens while preserving every input character
// losslessly (HTML-escaped) so the backdrop aligns 1:1 with the <textarea>.

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function span(cls: string, escapedContent: string): string {
  return `<span class="${cls}">${escapedContent}</span>`;
}

const ASCII_PUNCT = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;
const WORD_CHAR = /^[A-Za-z0-9_]$/;

const FENCE_OPEN_RE = /^(\s*)(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^(\s*)(#{1,6})(\s+)(.*)$/;
const HR_RE = /^(\s*)([-*_])(?:\s*\2){2,}\s*$/;
const QUOTE_RE = /^(\s*(?:>\s?)+)(.*)$/;
const LIST_RE = /^(\s*)([-*+]|\d+\.)(\s+)(\[[ xX]\])?(.*)$/;
const HTML_TAG_RE = /^(<\/?)([A-Za-z][A-Za-z0-9-]*)((?:\s+[^<>]*)?)(\/?>)/;
const ATTR_RE = /(\s+)([A-Za-z_:][A-Za-z0-9_.:-]*)(?:(\s*=\s*)("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;
const URL_RE = /^https?:\/\/[^\s<>)\]]+/;

function highlightHtmlAttrs(attrs: string): string {
  if (!attrs) return '';
  let out = '';
  let last = 0;
  ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ATTR_RE.exec(attrs)) !== null) {
    if (m.index > last) {
      out += escapeHtml(attrs.slice(last, m.index));
    }
    out += escapeHtml(m[1]);
    out += span('md-html-attr', escapeHtml(m[2]));
    if (m[3] !== undefined && m[4] !== undefined) {
      out += span('md-punct', escapeHtml(m[3]));
      out += span('md-html-val', escapeHtml(m[4]));
    }
    last = m.index + m[0].length;
  }
  if (last < attrs.length) {
    out += escapeHtml(attrs.slice(last));
  }
  return out;
}

// Find matching closing bracket index starting just after the opening `[` at `openIdx`.
function findClosingBracket(line: string, openIdx: number): number {
  let depth = 1;
  for (let i = openIdx + 1; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      i++;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// Find closing `)` for a link URL starting at `openParenIdx`.
function findClosingParen(line: string, openParenIdx: number): number {
  let depth = 1;
  for (let i = openParenIdx + 1; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      i++;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findExactBackticks(line: string, from: number, count: number): number {
  let i = from;
  while (i < line.length) {
    if (line[i] === '`') {
      let end = i;
      while (end < line.length && line[end] === '`') end++;
      if (end - i === count) return i;
      i = end;
    } else {
      i++;
    }
  }
  return -1;
}

function highlightInline(line: string): string {
  let out = '';
  let i = 0;
  const n = line.length;

  while (i < n) {
    const ch = line[i];

    // Backslash escape (\ + ASCII punctuation)
    if (ch === '\\' && i + 1 < n && ASCII_PUNCT.test(line[i + 1])) {
      out += span('md-punct', escapeHtml(line.slice(i, i + 2)));
      i += 2;
      continue;
    }

    // Inline code (`...`)
    if (ch === '`') {
      let tickEnd = i;
      while (tickEnd < n && line[tickEnd] === '`') tickEnd++;
      const tickLen = tickEnd - i;
      const closeIdx = findExactBackticks(line, tickEnd, tickLen);
      if (closeIdx !== -1) {
        const ticks = escapeHtml(line.slice(i, tickEnd));
        const inner = escapeHtml(line.slice(tickEnd, closeIdx));
        out += span('md-punct', ticks) + span('md-code', inner) + span('md-punct', ticks);
        i = closeIdx + tickLen;
        continue;
      }
      out += escapeHtml(line.slice(i, tickEnd));
      i = tickEnd;
      continue;
    }

    // HTML comments and HTML tags
    if (ch === '<') {
      if (line.startsWith('<!--', i)) {
        const end = line.indexOf('-->', i + 4);
        if (end !== -1) {
          out += span('md-comment', escapeHtml(line.slice(i, end + 3)));
          i = end + 3;
          continue;
        }
        out += span('md-comment', escapeHtml(line.slice(i)));
        break;
      }
      const tagMatch = HTML_TAG_RE.exec(line.slice(i));
      if (tagMatch) {
        const [full, open, tagName, attrs, close] = tagMatch;
        out += span('md-html-tag', escapeHtml(open + tagName));
        out += highlightHtmlAttrs(attrs);
        out += span('md-html-tag', escapeHtml(close));
        i += full.length;
        continue;
      }
    }

    // Images and links: ![alt](url), [label](url), [![alt](img)](url)
    if (ch === '[' || (ch === '!' && i + 1 < n && line[i + 1] === '[')) {
      const isImg = ch === '!';
      const openBracket = isImg ? i + 1 : i;
      const closeBracket = findClosingBracket(line, openBracket);
      if (closeBracket !== -1 && closeBracket + 1 < n && line[closeBracket + 1] === '(') {
        const closeParen = findClosingParen(line, closeBracket + 1);
        if (closeParen !== -1) {
          const label = line.slice(openBracket + 1, closeBracket);
          const url = line.slice(closeBracket + 2, closeParen);
          const prefix = isImg ? '![' : '[';
          const renderedLabel = label.includes('![')
            ? highlightInline(label)
            : escapeHtml(label);
          out += span('md-punct', prefix)
            + span('md-link-text', renderedLabel)
            + span('md-punct', '](')
            + span('md-link-url', escapeHtml(url))
            + span('md-punct', ')');
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bare URLs
    if (ch === 'h' && (line.startsWith('https://', i) || line.startsWith('http://', i))) {
      const urlMatch = URL_RE.exec(line.slice(i));
      if (urlMatch) {
        out += span('md-link-url', escapeHtml(urlMatch[0]));
        i += urlMatch[0].length;
        continue;
      }
    }

    // Strikethrough (~~...~~)
    if (ch === '~' && line[i + 1] === '~' && i + 2 < n && line[i + 2] !== ' ') {
      const closeIdx = line.indexOf('~~', i + 2);
      if (closeIdx !== -1 && closeIdx > i + 2) {
        out += span('md-punct', '~~')
          + span('md-strike', highlightInline(line.slice(i + 2, closeIdx)))
          + span('md-punct', '~~');
        i = closeIdx + 2;
        continue;
      }
    }

    // Emphasis: ***...***, **...**, *...*
    if (ch === '*') {
      if (line.startsWith('***', i) && i + 3 < n && line[i + 3] !== ' ' && line[i + 3] !== '*') {
        const closeIdx = line.indexOf('***', i + 3);
        if (closeIdx !== -1 && closeIdx > i + 3) {
          out += span('md-punct', '***')
            + span('md-bold', span('md-italic', highlightInline(line.slice(i + 3, closeIdx))))
            + span('md-punct', '***');
          i = closeIdx + 3;
          continue;
        }
      }
      if (line.startsWith('**', i) && i + 2 < n && line[i + 2] !== ' ' && line[i + 2] !== '*') {
        const closeIdx = line.indexOf('**', i + 2);
        if (closeIdx !== -1 && closeIdx > i + 2) {
          out += span('md-punct', '**')
            + span('md-bold', highlightInline(line.slice(i + 2, closeIdx)))
            + span('md-punct', '**');
          i = closeIdx + 2;
          continue;
        }
      }
      if (i + 1 < n && line[i + 1] !== ' ' && line[i + 1] !== '*') {
        const closeIdx = findSingleDelim(line, i + 1, '*');
        if (closeIdx !== -1) {
          out += span('md-punct', '*')
            + span('md-italic', highlightInline(line.slice(i + 1, closeIdx)))
            + span('md-punct', '*');
          i = closeIdx + 1;
          continue;
        }
      }
    }

    // Word-bounded underscore emphasis: __...__, _..._
    if (ch === '_' && (i === 0 || !WORD_CHAR.test(line[i - 1]))) {
      if (line.startsWith('__', i) && i + 2 < n && line[i + 2] !== ' ' && line[i + 2] !== '_') {
        const closeIdx = findWordBoundedClose(line, i + 2, '__');
        if (closeIdx !== -1) {
          out += span('md-punct', '__')
            + span('md-bold', highlightInline(line.slice(i + 2, closeIdx)))
            + span('md-punct', '__');
          i = closeIdx + 2;
          continue;
        }
      }
      if (i + 1 < n && line[i + 1] !== ' ' && line[i + 1] !== '_') {
        const closeIdx = findWordBoundedClose(line, i + 1, '_');
        if (closeIdx !== -1) {
          out += span('md-punct', '_')
            + span('md-italic', highlightInline(line.slice(i + 1, closeIdx)))
            + span('md-punct', '_');
          i = closeIdx + 1;
          continue;
        }
      }
    }

    out += escapeHtml(ch);
    i++;
  }

  return out;
}

function findSingleDelim(line: string, from: number, ch: string): number {
  for (let i = from; i < line.length; i++) {
    if (line[i] === '\\' && i + 1 < line.length) {
      i++;
      continue;
    }
    if (line[i] === ch && line[i - 1] !== ' ') {
      if (line[i + 1] === ch) {
        while (i < line.length && line[i] === ch) i++;
        i--;
        continue;
      }
      return i;
    }
  }
  return -1;
}

function findWordBoundedClose(line: string, from: number, delim: string): number {
  let idx = from;
  while (idx < line.length) {
    const found = line.indexOf(delim, idx);
    if (found === -1) return -1;
    const prev = line[found - 1];
    const after = line[found + delim.length];
    const isEscaped = prev === '\\';
    const hasSpaceBefore = prev === ' ';
    const hasWordAfter = after !== undefined && WORD_CHAR.test(after);
    if (!isEscaped && !hasSpaceBefore && !hasWordAfter && found > from) {
      return found;
    }
    idx = found + 1;
  }
  return -1;
}

/**
 * Highlight Markdown source into HTML spans for the edit-mode backdrop.
 * Every input character is preserved verbatim (HTML-escaped).
 */
export function highlightMarkdown(text: string): string {
  const lines = text.split('\n');
  let fence: { char: '`' | '~'; len: number } | null = null;
  const out: string[] = new Array(lines.length);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (fence) {
      const closeRe = new RegExp(`^(\\s*)(${fence.char}{${fence.len},})(\\s*)$`);
      const cm = closeRe.exec(line);
      if (cm) {
        out[i] = escapeHtml(cm[1])
          + span('md-punct', escapeHtml(cm[2]))
          + escapeHtml(cm[3]);
        fence = null;
      } else {
        out[i] = span('md-code', escapeHtml(line));
      }
      continue;
    }

    const fm = FENCE_OPEN_RE.exec(line);
    if (fm) {
      const marker = fm[2];
      fence = { char: marker[0] as '`' | '~', len: marker.length };
      out[i] = escapeHtml(fm[1])
        + span('md-punct', escapeHtml(marker))
        + (fm[3] ? span('md-code', escapeHtml(fm[3])) : '');
      continue;
    }

    const hm = HEADING_RE.exec(line);
    if (hm) {
      out[i] = escapeHtml(hm[1])
        + span('md-punct', escapeHtml(hm[2]))
        + span('md-heading', escapeHtml(hm[3] + hm[4]));
      continue;
    }

    if (HR_RE.test(line)) {
      out[i] = span('md-punct', escapeHtml(line));
      continue;
    }

    const qm = QUOTE_RE.exec(line);
    if (qm) {
      out[i] = span('md-punct', escapeHtml(qm[1]))
        + span('md-quote', highlightInline(qm[2]));
      continue;
    }

    const lm = LIST_RE.exec(line);
    if (lm) {
      out[i] = escapeHtml(lm[1])
        + span('md-list', escapeHtml(lm[2]))
        + escapeHtml(lm[3])
        + (lm[4] ? span('md-punct', escapeHtml(lm[4])) : '')
        + highlightInline(lm[5]);
      continue;
    }

    out[i] = highlightInline(line);
  }

  // Trailing zero-width space forces the backdrop to render an empty last line
  // with the same height as <textarea> when the text ends with a newline.
  return out.join('\n') + (text.endsWith('\n') ? '\u200b' : '');
}
