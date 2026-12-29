// Detects relative image links in Markdown (![alt](url) and <img src="url">)
// while ignoring fenced code blocks, so Add to Vault can warn when moving or
// copying a file to a different folder might break local images.

const FENCED_CODE_RE = /(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g;
const MD_IMG_RE = /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g;
const HTML_IMG_RE = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;

function isRelativePath(url: string): boolean {
  const u = url.trim();
  if (!u) return false;
  if (u.startsWith('#') || u.startsWith('//') || u.startsWith('/')) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(u)) return false; // http:, https:, data:, file:, C:, etc.
  if (/^[a-zA-Z]:[\\/]/.test(u)) return false;
  return true;
}

export function findRelativeImageLinks(markdown: string): string[] {
  if (!markdown) return [];
  const stripped = markdown.replace(FENCED_CODE_RE, '\n');
  const found: string[] = [];
  const seen = new Set<string>();

  const push = (raw: string | undefined) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (isRelativePath(trimmed) && !seen.has(trimmed)) {
      seen.add(trimmed);
      found.push(trimmed);
    }
  };

  let m: RegExpExecArray | null;
  MD_IMG_RE.lastIndex = 0;
  while ((m = MD_IMG_RE.exec(stripped)) !== null) {
    push(m[1] || m[2]);
  }
  HTML_IMG_RE.lastIndex = 0;
  while ((m = HTML_IMG_RE.exec(stripped)) !== null) {
    push(m[1] || m[2] || m[3]);
  }
  return found;
}
