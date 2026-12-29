// Auto-detects the dominant text direction ('ltr' | 'rtl') of a Markdown
// document by inspecting its prose while ignoring frontmatter, code blocks,
// inline code, URLs, and HTML tags. Returns null when no strong directional
// characters are present (e.g. an empty or symbols-only document).

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const FENCED_CODE_RE = /(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g;
const INLINE_CODE_RE = /`[^`\n]+`/g;
const MD_LINK_URL_RE = /\]\([^)\n]*\)/g;
const RAW_URL_RE = /https?:\/\/\S+/gi;
const HTML_TAG_RE = /<[^>]+>/g;

const RTL_CHAR_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const LTR_CHAR_RE = /[A-Za-z\u00C0-\u024F\u0370-\u052F]/;

const SAMPLE_LIMIT = 2000;

export function detectTextDir(markdown: string): 'ltr' | 'rtl' | null {
  if (!markdown) return null;
  const prose = markdown
    .replace(FRONTMATTER_RE, '')
    .replace(FENCED_CODE_RE, '\n')
    .replace(INLINE_CODE_RE, ' ')
    .replace(MD_LINK_URL_RE, ']')
    .replace(RAW_URL_RE, ' ')
    .replace(HTML_TAG_RE, ' ');

  let rtl = 0;
  let ltr = 0;
  const limit = Math.min(prose.length, SAMPLE_LIMIT);
  for (let i = 0; i < limit; i++) {
    const ch = prose[i];
    if (RTL_CHAR_RE.test(ch)) rtl++;
    else if (LTR_CHAR_RE.test(ch)) ltr++;
  }
  if (rtl === 0 && ltr === 0) return null;
  return rtl > ltr ? 'rtl' : 'ltr';
}
