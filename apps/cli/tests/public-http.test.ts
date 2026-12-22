import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { lookup as dnsLookup } from 'node:dns';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPublicText, publicLookup } from '../src/public-http.js';

vi.mock('node:dns', async importOriginal => ({ ...(await importOriginal<typeof import('node:dns')>()), lookup: vi.fn() }));
const dnsMock = vi.mocked(dnsLookup);

type Address = { address: string; family: number };
const answer = (addresses: Address[]) =>
    dnsMock.mockImplementation(((_host: string, _options: unknown, callback: (err: null, found: Address[]) => void) =>
        callback(null, addresses)) as never);

/** Sends every name to this machine, where the test server is. The guarded lookup would refuse it. */
const toLoopback: LookupFunction = (_hostname, options, callback) =>
    options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4);

describe('getPublicText', () => {
    let server: Server;
    let handler: RequestListener;
    let requests: number;
    const url = (path = '/') => `http://plugins.example:${(server.address() as AddressInfo).port}${path}`;
    const get = () => getPublicText(url(), { lookup: toLoopback });

    beforeEach(async () => {
        requests = 0;
        server = createServer((req, res) => {
            requests++;
            handler(req, res);
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    });
    afterEach(async () => {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    });

    it('never connects to a private address, whatever DNS said before', async () => {
        handler = (_req, res) => res.end('internal');
        // What a rebinding server does: public to an earlier check, private to the connection.
        answer([{ address: '127.0.0.1', family: 4 }]);
        await expect(getPublicText(url())).rejects.toThrow('resolves to blocked address 127.0.0.1');
        expect(requests).toBe(0);
    });

    it('returns the body, asking for the host by name', async () => {
        handler = (req, res) => res.end(`${req.headers.host} é`);
        expect(await get()).toBe(`${new URL(url()).host} é`);
    });

    it('decompresses', async () => {
        for (const [encoding, compress] of [
            ['gzip', gzipSync],
            ['br', brotliCompressSync],
        ] as const) {
            handler = (_req, res) => res.setHeader('content-encoding', encoding).end(compress('packed'));
            expect(await get()).toBe('packed');
        }
    });

    it('refuses a redirect and any other status outside 2xx', async () => {
        for (const status of [302, 404, 500]) {
            requests = 0;
            handler = (_req, res) => res.writeHead(status, { location: url('/next') }).end('no');
            await expect(get()).rejects.toThrow(`HTTP ${status}`);
            expect(requests).toBe(1);
        }
    });

    it('stops at the size cap, counted after decompression', async () => {
        const big = Buffer.alloc(6 * 1024 * 1024);
        handler = (_req, res) => res.end(big);
        await expect(get()).rejects.toThrow('larger than');
        handler = (_req, res) => res.setHeader('content-encoding', 'gzip').end(gzipSync(big));
        await expect(get()).rejects.toThrow('larger than');
    });

    it('fails on a connection cut off mid-body', async () => {
        handler = (_req, res) => {
            res.writeHead(200, { 'content-length': '100' });
            res.write('part', () => res.destroy());
        };
        await expect(get()).rejects.toThrow();
    });
});

describe('publicLookup', () => {
    const run = (all: boolean) =>
        new Promise((resolve, reject) =>
            publicLookup('host.example', { all }, (err, address, family) => (err ? reject(err) : resolve([address, family]))),
        );
    const PUBLIC = { address: '93.184.216.34', family: 4 };

    it('returns the checked addresses in the shape the socket asked for', async () => {
        answer([PUBLIC]);
        expect(await run(true)).toEqual([[PUBLIC], undefined]);
        expect(await run(false)).toEqual([PUBLIC.address, 4]);
    });

    it('refuses a host when any one of its addresses is private', async () => {
        answer([PUBLIC, { address: '::ffff:a00:1', family: 6 }]);
        await expect(run(true)).rejects.toThrow('blocked address');
    });
});
