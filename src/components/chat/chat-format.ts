/**
 * Safe formatting for assistant replies. Model text is never used as HTML:
 * it is parsed into plain-text, bold, link and line-break tokens, and the
 * widget builds DOM nodes from those with textContent.
 *
 * Supported: **bold**, line breaks, "- " list lines (shown as bullets) and
 * links to only three kinds of target:
 *   - https://wa.me/<digits>[?text=...]
 *   - tel:+<digits>
 *   - same-site paths starting with a single "/"
 * Any other link is shown as its plain text.
 */
export type Token =
  | { t: 'text'; v: string }
  | { t: 'bold'; v: string }
  | { t: 'link'; v: string; href: string }
  | { t: 'br' };

const WA = /^https:\/\/wa\.me\/\d{6,15}(?:\?text=[A-Za-z0-9%._~+\-!*'()]*)?$/;
const TEL = /^tel:\+?\d{6,15}$/;
const PATH = /^\/(?!\/)[A-Za-z0-9\-._~/]*(?:\?[A-Za-z0-9\-._~=&%]*)?(?:#[A-Za-z0-9\-_]*)?$/;

/** Returns the href if it is one of the allowed targets, otherwise null. */
export function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (href.length > 600) return null;
  if (WA.test(href) || TEL.test(href) || PATH.test(href)) return href;
  return null;
}

// One pass over a line: markdown link | bold | bare wa.me | bare tel | bare path.
const INLINE =
  /\[([^\]\n]{1,200})\]\(([^)\s]{1,600})\)|\*\*([^*\n]{1,500})\*\*|(https:\/\/wa\.me\/[^\s)<>"]+)|(tel:\+?\d{6,15})|(?<=^|[\s(])(\/[A-Za-z0-9][A-Za-z0-9\-._/]*)/g;

const TRAILING = /[.,;:!?]+$/;

function inline(line: string, out: Token[]): void {
  let last = 0;
  for (const m of line.matchAll(INLINE)) {
    let whole = m[0];
    let start = m.index ?? 0;
    let bare = m[4] ?? m[5] ?? m[6];
    let trail = '';
    if (bare) {
      // "see /ac-cleaning/checkout/1." → keep the full stop out of the link
      const tm = bare.match(TRAILING);
      if (tm) {
        trail = tm[0];
        bare = bare.slice(0, -trail.length);
        whole = whole.slice(0, -trail.length);
      }
    }
    if (start > last) out.push({ t: 'text', v: line.slice(last, start) });
    if (m[1] !== undefined && m[2] !== undefined) {
      const href = safeHref(m[2]);
      out.push(href ? { t: 'link', v: m[1], href } : { t: 'text', v: m[1] });
    } else if (m[3] !== undefined) {
      out.push({ t: 'bold', v: m[3] });
    } else if (bare) {
      const href = safeHref(bare);
      out.push(href ? { t: 'link', v: bare, href } : { t: 'text', v: bare });
    }
    if (trail) out.push({ t: 'text', v: trail });
    last = start + whole.length + trail.length;
  }
  if (last < line.length) out.push({ t: 'text', v: line.slice(last) });
}

export function formatReply(text: string): Token[] {
  const out: Token[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  lines.forEach((raw, i) => {
    if (i > 0) out.push({ t: 'br' });
    const line = raw.replace(/^(\s*)[-*]\s+/, '$1• ').replace(/^#{1,6}\s+/, '');
    inline(line, out);
  });
  // merge adjacent text tokens
  return out.reduce<Token[]>((acc, tok) => {
    const prev = acc[acc.length - 1];
    if (tok.t === 'text' && prev && prev.t === 'text') prev.v += tok.v;
    else acc.push(tok.t === 'text' ? { ...tok } : tok);
    return acc;
  }, []);
}
