import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { fetchJson, isPrivateAddress } from '../src/lib/http.js';

describe('SSRF guard', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '198.18.0.1', '224.0.0.1',
    '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::127.0.0.1',
    '64:ff9b::7f00:1', '2002:7f00:1::', '[::1]', 'fe80::1%eth0', 'not-an-ip',
  ])('blocks %s', (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each(['1.1.1.1', '8.8.8.8', '2606:4700:4700::1111', '::ffff:1.1.1.1'])('allows %s', (ip) => expect(isPrivateAddress(ip)).toBe(false));

  it('refuses user-supplied URLs pointing at this machine', async () => {
    const srv = createServer((_q, r) => r.end('{"secret":true}')).listen(0, '127.0.0.1');
    await new Promise((r) => srv.once('listening', r));
    const port = (srv.address() as { port: number }).port;
    for (const url of [`http://127.0.0.1:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, `http://localhost:${port}/`, `http://2130706433:${port}/`])
      await expect(fetchJson(url, { untrusted: true })).rejects.toThrow();
    srv.close();
  });
});
