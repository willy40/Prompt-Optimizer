// Which URL of an MCP server may be opened in the browser.

import type { ExternalLink } from '../types';

const MAX_URL_LENGTH = 8000;
/** Whitespace, control and invisible or direction-changing characters. */
const UNSAFE = /[\u0000-\u0020\u007f-\u00a0\u00ad\u061c\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\ufeff]/;
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

/** `https:`, or `http:` on this computer, without credentials; otherwise undefined. Never fetches. */
export function externalLink(url: string): ExternalLink | undefined {
  if (url.length > MAX_URL_LENGTH || UNSAFE.test(url) || !/^https?:\/\/[^\\]*$/i.test(url)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const { protocol, hostname, host, username, password, href } = parsed;
  if (protocol !== 'https:' && !(protocol === 'http:' && LOCAL.has(hostname))) return undefined;
  const scheme = `${protocol}//`;
  if (username || password || !href.startsWith(scheme + host)) return undefined;
  return {
    href,
    scheme,
    host,
    rest: href.slice(scheme.length + host.length),
    punycode: hostname.split('.').some((label) => label.startsWith('xn--')),
  };
}
