import { lookup } from 'node:dns/promises';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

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

// Every range a user-supplied URL must never reach (RFC 6890 special-purpose + cloud metadata).
const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32],
  ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) blocked.addSubnet(net, bits, 'ipv6');

export function isPrivateAddress(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]!;
  const fam = isIP(v);
  if (fam === 4) return blocked.check(v, 'ipv4');
  if (fam !== 6) return true; // not an IP: refuse
  // IPv4-mapped / -compatible (::ffff:a.b.c.d, ::ffff:7f00:1, ::a.b.c.d): judge the embedded IPv4 address.
  const dotted = /^::(?:ffff:(?:0:)?)?(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (dotted) return blocked.check(dotted[1]!, 'ipv4');
  const hex = /^::ffff:(?:0:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v);
  if (hex) {
    const a = parseInt(hex[1]!, 16);
    const b = parseInt(hex[2]!, 16);
    return blocked.check(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`, 'ipv4');
  }
  return blocked.check(v, 'ipv6');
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

/**
 * DNS lookup used for the actual connection of untrusted requests: the address is checked at connect
 * time, so a hostname that re-resolves to a private IP after assertPublicUrl (DNS rebinding) is refused.
 */
const safeLookup: LookupFunction = (hostname, options, cb) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err, '', 0);
    const list = addresses as LookupAddress[];
    const bad = list.find((a) => isPrivateAddress(a.address));
    if (bad || !list.length) return cb(Object.assign(new Error('private network addresses are not allowed'), { code: 'EPRIVATE' }), '', 0);
    if ((options as { all?: boolean }).all) return (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    cb(null, list[0]!.address, list[0]!.family);
  });
};

/** GET/POST to an untrusted host: connect-time IP check, no redirects, timeout and streaming size cap. */
function untrustedRequest(url: URL, opts: FetchJsonOptions): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  const max = opts.maxBytes ?? 2_000_000;
  const mod = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      url,
      {
        method: opts.method ?? 'GET',
        headers: { accept: 'application/json', 'user-agent': 'NEXUS+/0.1 (+self-hosted)', ...opts.headers },
        lookup: safeLookup,
        timeout: opts.timeoutMs ?? 10_000,
        agent: false,
      },
      (res) => {
        let size = 0;
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > max) {
            req.destroy(new HttpError(413, 'response too large'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new HttpError(504, `timeout contacting ${url.host}`)));
    req.on('error', (e: Error & { code?: string }) => reject(e instanceof HttpError ? e : new HttpError(e.code === 'EPRIVATE' ? 400 : 502, e.code === 'EPRIVATE' ? e.message : `cannot reach ${url.host}`)));
    if (opts.body !== undefined) req.write(String(opts.body));
    req.end();
  });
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
  if (opts.untrusted) {
    const u = await assertPublicUrl(url);
    const res = await untrustedRequest(u, opts);
    if (res.status >= 300 && res.status < 400) throw new HttpError(400, 'redirects are not followed for user-supplied URLs');
    if (res.status < 200 || res.status >= 300) {
      const ra = Number(res.headers['retry-after']);
      throw new HttpError(res.status, `HTTP ${res.status} from ${u.host}`, Number.isFinite(ra) ? ra : undefined);
    }
    try {
      return JSON.parse(res.body) as T;
    } catch {
      throw new HttpError(502, `invalid JSON from ${u.host}`);
    }
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10_000);
  try {
    const res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers: { accept: 'application/json', 'user-agent': 'NEXUS+/0.1 (+self-hosted)', ...opts.headers },
      body: opts.body,
      signal: ctrl.signal,
      redirect: 'follow',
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
