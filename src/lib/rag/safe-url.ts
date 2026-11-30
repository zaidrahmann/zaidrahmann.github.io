/**
 * URLs the chat widget is allowed to turn into anchors.
 *
 * http(s) links must not carry credentials. mailto links are a single
 * address with no query, so a model cannot smuggle headers or another scheme.
 * javascript:, data:, and other schemes never qualify.
 */

export interface SafeLink {
  href: string;
  target: '_blank';
  rel: 'noopener noreferrer';
}

const SAFE_HTTP_URL = /^https?:\/\/[^\s<>"'`\\]+$/i;
const SAFE_MAILTO = /^mailto:[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export function isSafeHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const candidate = value.trim();
  if (candidate.length === 0 || candidate.length > 2000) return false;
  if (!SAFE_HTTP_URL.test(candidate)) return false;
  if (/[\u0000-\u001F\u007F]/.test(candidate)) return false;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username || url.password) return false;
    return true;
  } catch {
    return false;
  }
}

export function isSafeMailtoUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const candidate = value.trim();
  if (candidate.length === 0 || candidate.length > 320) return false;
  if (!SAFE_MAILTO.test(candidate)) return false;
  if (/[\u0000-\u001F\u007F]/.test(candidate)) return false;
  if (/[?#]/.test(candidate)) return false;
  return true;
}

export function isSafeChatUrl(value: unknown): value is string {
  return isSafeHttpUrl(value) || isSafeMailtoUrl(value);
}

export function safeLinkAttributes(href: unknown): SafeLink | null {
  if (!isSafeChatUrl(href)) return null;
  return {
    href: href.trim(),
    target: '_blank',
    rel: 'noopener noreferrer',
  };
}

/**
 * A visitor-facing resource link. HTTPS only, no credentials, and not a
 * private Supabase Storage URL or an internal Markdown path.
 * mailto is for contact answers, not this list.
 */
export function isVisitorResourceUrl(value: unknown): value is string {
  if (!isSafeHttpUrl(value)) return false;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (host === 'supabase.co' || host.endsWith('.supabase.co')) return false;
  if (host === 'supabase.in' || host.endsWith('.supabase.in')) return false;
  const path = `${url.pathname}${url.search}`;
  if (/\/storage\/v1\//i.test(path)) return false;
  if (/\.md$/i.test(url.pathname)) return false;
  return true;
}
