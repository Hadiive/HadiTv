import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Outbound HTTP with timeouts and SSRF protection for user-supplied URLs
 * (Stremio addon manifests etc.): blocks private, loopback, link-local and
 * metadata addresses, non-http(s) schemes and credentials in URLs.
 */
export class HttpError extends Error {
  constructor(public readonly status: number, message: string, public readonly retryAfter?: number) {
    super(message);
  }
}

function ipv4Private(ip: string): boolean {
  const p = ip.split('.').map(Number);
  const [a, b] = p as [number, number];
  return (
    a === 10 || a === 127 || a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) return ipv4Private(ip);
  const v = ip.toLowerCase();
  if (v === '::1' || v === '::') return true;
  if (v.startsWith('fe80') || v.startsWith('fc') || v.startsWith('fd')) return true;
  const mapped = /::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapped) return ipv4Private(mapped[1]!);
  return false;
}

export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, 'invalid URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new HttpError(400, 'only http(s) URLs are allowed');
  if (url.username || url.password) throw new HttpError(400, 'credentials in URL are not allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) throw new HttpError(400, 'host not allowed');
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (addrs.length === 0) throw new HttpError(400, 'host does not resolve');
  if (addrs.some((a) => isPrivateAddress(a.address))) throw new HttpError(400, 'private network addresses are not allowed');
  return url;
}

export interface FetchJsonOptions {
  timeoutMs?: number;
  headers?: Record<string, string>;
  method?: string;
  body?: string | URLSearchParams;
  /** Validate the URL against SSRF rules (for user-supplied URLs). */
  untrusted?: boolean;
  maxBytes?: number;
}

export async function fetchJson<T = unknown>(url: string, opts: FetchJsonOptions = {}): Promise<T> {
  if (opts.untrusted) await assertPublicUrl(url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10_000);
  try {
    const res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers: { accept: 'application/json', 'user-agent': 'NEXUS+/0.1 (+self-hosted)', ...opts.headers },
      body: opts.body,
      signal: ctrl.signal,
      redirect: opts.untrusted ? 'error' : 'follow',
    });
    if (!res.ok) {
      const ra = Number(res.headers.get('retry-after'));
      throw new HttpError(res.status, `HTTP ${res.status} from ${new URL(url).host}`, Number.isFinite(ra) ? ra : undefined);
    }
    const text = await res.text();
    if (opts.maxBytes && text.length > opts.maxBytes) throw new HttpError(413, 'response too large');
    return JSON.parse(text) as T;
  } finally {
    clearTimeout(timer);
  }
}
