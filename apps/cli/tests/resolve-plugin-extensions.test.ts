import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DiagnosticCollector } from '@contractkit/core';
import type { OpRootNode, OpRouteNode, OpOperationNode } from '@contractkit/core';
import { lookup } from 'node:dns/promises';
import { resolvePluginExtensions, assertPublicUrl } from '../src/resolve-plugin-extensions.js';
import { isBlockedAddress } from '../src/blocked-addresses.js';
import { getPublicText } from '../src/public-http.js';
import { CacheService } from '../src/cache.js';

// Stub DNS so hostname-based SSRF checks don't make real network calls; default
// to a public address so normal `example.com` fetches pass the guard.
vi.mock('node:dns/promises', () => ({
    lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
}));
const lookupMock = vi.mocked(lookup);

// The request itself is covered in public-http.test.ts.
vi.mock('../src/public-http.js', () => ({ getPublicText: vi.fn() }));
const getMock = vi.mocked(getPublicText);

beforeEach(() => {
    getMock.mockReset();
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
});

function makeOp(overrides: Partial<OpOperationNode> = {}): OpOperationNode {
    return {
        method: 'get',
        responses: [],
        loc: { file: 'test.ck', line: 1 },
        ...overrides,
    };
}

function makeRoute(path: string, operations: OpOperationNode[]): OpRouteNode {
    return { path, operations, loc: { file: 'test.ck', line: 1 } };
}

function makeRoot(file: string, routes: OpRouteNode[]): OpRootNode {
    return { kind: 'opRoot', meta: {}, routes, file };
}

describe('resolvePluginExtensions', () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `contractkit-resolve-test-${Date.now()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it('replaces a file:// URL string with the file contents', async () => {
        const content = 'info:\n  name: Custom Request\n  type: http\n';
        writeFileSync(join(tmpDir, 'stub.yml'), content, 'utf-8');

        const op = makeOp({ plugins: { bruno: { template: 'file://stub.yml' } } });
        const root = makeRoot(join(tmpDir, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], tmpDir, diag);

        expect(op.pluginExtensions).toEqual({ bruno: { template: content } });
        expect(diag.hasErrors()).toBe(false);
    });

    it('warns and leaves the original string when the file is missing', async () => {
        const op = makeOp({ plugins: { bruno: { template: 'file://missing.yml' } } });
        const root = makeRoot(join(tmpDir, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], tmpDir, diag);

        expect(op.pluginExtensions).toEqual({ bruno: { template: 'file://missing.yml' } });
        const warnings = diag.getAll().filter(d => d.severity === 'warning');
        expect(warnings).toHaveLength(1);
        expect(warnings[0]!.message).toContain('missing.yml');
    });

    it('warns and leaves the original string when the path is a directory', async () => {
        mkdirSync(join(tmpDir, 'stubs'));
        const op = makeOp({ plugins: { bruno: { template: 'file://stubs' } } });
        const root = makeRoot(join(tmpDir, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], tmpDir, diag);

        expect(op.pluginExtensions).toEqual({ bruno: { template: 'file://stubs' } });
        expect(diag.getAll().map(d => d.message)).toEqual([expect.stringContaining('could not read stubs')]);
    });

    it('resolves the file path relative to the contract file directory', async () => {
        const subDir = join(tmpDir, 'contracts');
        mkdirSync(subDir, { recursive: true });
        writeFileSync(join(subDir, 'override.yml'), 'content', 'utf-8');

        const op = makeOp({ plugins: { bruno: { template: 'file://override.yml' } } });
        const root = makeRoot(join(subDir, 'users.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], tmpDir, diag);

        expect(op.pluginExtensions).toEqual({ bruno: { template: 'content' } });
        expect(diag.hasErrors()).toBe(false);
    });

    it('skips ops without a plugins block', async () => {
        const op = makeOp();
        const root = makeRoot(join(tmpDir, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], tmpDir, diag);

        expect(op.pluginExtensions).toBeUndefined();
        expect(diag.getAll()).toHaveLength(0);
    });

    it('passes through non-string and non-URL leaves unchanged', async () => {
        const op = makeOp({
            plugins: {
                misc: { count: 3, enabled: true, label: 'plain', tags: ['a', 'b'], absent: null },
            },
        });
        const root = makeRoot(join(tmpDir, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], tmpDir, diag);

        expect(op.pluginExtensions).toEqual({
            misc: { count: 3, enabled: true, label: 'plain', tags: ['a', 'b'], absent: null },
        });
    });

    it('walks nested objects and arrays to resolve every file:// URL', async () => {
        writeFileSync(join(tmpDir, 'a.yml'), 'aaa', 'utf-8');
        writeFileSync(join(tmpDir, 'b.yml'), 'bbb', 'utf-8');

        const op = makeOp({
            plugins: {
                bruno: {
                    fragments: ['file://a.yml', { nested: 'file://b.yml' }],
                },
            },
        });
        const root = makeRoot(join(tmpDir, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], tmpDir, diag);

        expect(op.pluginExtensions).toEqual({
            bruno: { fragments: ['aaa', { nested: 'bbb' }] },
        });
    });
});

describe('resolvePluginExtensions — http(s) URLs', () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `contractkit-resolve-http-${Date.now()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it('replaces an https URL with the response body', async () => {
        const body = 'info:\n  name: Remote Request\n';
        getMock.mockResolvedValue(body);

        const op = makeOp({ plugins: { bruno: { template: 'https://example.com/req.yml' } } });
        const root = makeRoot(join(tmpDir, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], tmpDir, diag);

        expect(op.pluginExtensions).toEqual({ bruno: { template: body } });
        expect(diag.hasErrors()).toBe(false);
    });

    it('also handles http:// URLs', async () => {
        getMock.mockResolvedValue('plain');

        const op = makeOp({ plugins: { bruno: { template: 'http://example.com/x' } } });
        const root = makeRoot(join(tmpDir, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], tmpDir, diag);

        expect(op.pluginExtensions).toEqual({ bruno: { template: 'plain' } });
    });

    it('warns and leaves the URL when the response is non-2xx', async () => {
        getMock.mockRejectedValue(new Error('HTTP 404'));

        const op = makeOp({ plugins: { bruno: { template: 'https://example.com/missing' } } });
        const root = makeRoot(join(tmpDir, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], tmpDir, diag);

        expect(op.pluginExtensions).toEqual({ bruno: { template: 'https://example.com/missing' } });
        const warnings = diag.getAll().filter(d => d.severity === 'warning');
        expect(warnings).toHaveLength(1);
        expect(warnings[0]!.message).toContain('failed to fetch');
    });

    it('warns and leaves the URL when fetch throws', async () => {
        getMock.mockRejectedValue(new Error('network down'));

        const op = makeOp({ plugins: { bruno: { template: 'https://example.com/x' } } });
        const root = makeRoot(join(tmpDir, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], tmpDir, diag);

        expect(op.pluginExtensions).toEqual({ bruno: { template: 'https://example.com/x' } });
        expect(diag.getAll().filter(d => d.severity === 'warning')).toHaveLength(1);
    });

    it('persists fetched bodies via the http cache and reuses them on subsequent runs', async () => {
        const service = new CacheService(tmpDir, { enabled: true });
        getMock.mockResolvedValue('cached body');

        // First run — populates the cache.
        const op1 = makeOp({ plugins: { bruno: { template: 'https://example.com/persist' } } });
        const root1 = makeRoot(join(tmpDir, 'a.ck'), [makeRoute('/x', [op1])]);
        await resolvePluginExtensions([root1], tmpDir, new DiagnosticCollector(), { httpCache: service.httpCache() });
        expect(op1.pluginExtensions).toEqual({ bruno: { template: 'cached body' } });
        expect(getMock).toHaveBeenCalledTimes(1);

        // Second run with a fresh service pointing at the same dir — fetch should NOT be called.
        const service2 = new CacheService(tmpDir, { enabled: true });
        const op2 = makeOp({ plugins: { bruno: { template: 'https://example.com/persist' } } });
        const root2 = makeRoot(join(tmpDir, 'a.ck'), [makeRoute('/x', [op2])]);
        await resolvePluginExtensions([root2], tmpDir, new DiagnosticCollector(), { httpCache: service2.httpCache() });
        expect(op2.pluginExtensions).toEqual({ bruno: { template: 'cached body' } });
        expect(getMock).toHaveBeenCalledTimes(1);
    });

    it('does not write to disk when httpCache is omitted', async () => {
        getMock.mockResolvedValue('body');

        const op1 = makeOp({ plugins: { bruno: { template: 'https://example.com/no-cache' } } });
        const root1 = makeRoot(join(tmpDir, 'a.ck'), [makeRoute('/x', [op1])]);
        await resolvePluginExtensions([root1], tmpDir, new DiagnosticCollector());

        // Re-run with a fresh cache map — without disk cache, fetch is called again.
        const op2 = makeOp({ plugins: { bruno: { template: 'https://example.com/no-cache' } } });
        const root2 = makeRoot(join(tmpDir, 'a.ck'), [makeRoute('/x', [op2])]);
        await resolvePluginExtensions([root2], tmpDir, new DiagnosticCollector());

        expect(getMock).toHaveBeenCalledTimes(2);
    });

    it('does not cache non-2xx responses', async () => {
        getMock.mockRejectedValue(new Error('HTTP 500'));

        const op = makeOp({ plugins: { bruno: { template: 'https://example.com/fail' } } });
        const root = makeRoot(join(tmpDir, 'a.ck'), [makeRoute('/x', [op])]);
        const service = new CacheService(tmpDir, { enabled: true });
        await resolvePluginExtensions([root], tmpDir, new DiagnosticCollector(), { httpCache: service.httpCache() });

        // Re-run with a working response — must hit the network again, not return the failed body from disk.
        getMock.mockResolvedValue('good');
        const op2 = makeOp({ plugins: { bruno: { template: 'https://example.com/fail' } } });
        const root2 = makeRoot(join(tmpDir, 'a.ck'), [makeRoute('/x', [op2])]);
        await resolvePluginExtensions([root2], tmpDir, new DiagnosticCollector(), { httpCache: service.httpCache() });
        expect(op2.pluginExtensions).toEqual({ bruno: { template: 'good' } });
    });

    it('fetches each unique URL only once across operations', async () => {
        getMock.mockResolvedValue('shared');

        const op1 = makeOp({ plugins: { bruno: { template: 'https://example.com/shared' } } });
        const op2 = makeOp({ plugins: { bruno: { template: 'https://example.com/shared' } } });
        const root = makeRoot(join(tmpDir, 'api.ck'), [makeRoute('/a', [op1]), makeRoute('/b', [op2])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], tmpDir, diag);

        expect(op1.pluginExtensions).toEqual({ bruno: { template: 'shared' } });
        expect(op2.pluginExtensions).toEqual({ bruno: { template: 'shared' } });
        expect(getMock).toHaveBeenCalledTimes(1);
    });
});

describe('resolvePluginExtensions — file:// path containment', () => {
    let tmpDir: string;
    let projectRoot: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `contractkit-contain-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
        // Project root is a nested subdir so `..` traversal escapes it.
        projectRoot = join(tmpDir, 'project');
        mkdirSync(projectRoot, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it('refuses a file:// path that escapes the project root via ..', async () => {
        // A secret living outside the project root.
        writeFileSync(join(tmpDir, 'secret.txt'), 'TOP SECRET', 'utf-8');

        const op = makeOp({ plugins: { bruno: { template: 'file://../secret.txt' } } });
        const root = makeRoot(join(projectRoot, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], projectRoot, diag);

        // URL left in place, secret NOT embedded.
        expect(op.pluginExtensions).toEqual({ bruno: { template: 'file://../secret.txt' } });
        const warnings = diag.getAll().filter(d => d.severity === 'warning');
        expect(warnings).toHaveLength(1);
        expect(warnings[0]!.message).toContain('outside project root');
    });

    it('refuses an absolute file:// override outside the project root', async () => {
        const secretPath = join(tmpDir, 'id_rsa');
        writeFileSync(secretPath, 'PRIVATE KEY', 'utf-8');

        const op = makeOp({ plugins: { bruno: { template: `file://${secretPath}` } } });
        const root = makeRoot(join(projectRoot, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], projectRoot, diag);

        expect(op.pluginExtensions).toEqual({ bruno: { template: `file://${secretPath}` } });
        expect(diag.getAll().filter(d => d.severity === 'warning')).toHaveLength(1);
    });

    it('still resolves an in-root file:// path', async () => {
        writeFileSync(join(projectRoot, 'local.txt'), 'in-root content', 'utf-8');

        const op = makeOp({ plugins: { bruno: { template: 'file://./local.txt' } } });
        const root = makeRoot(join(projectRoot, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], projectRoot, diag);

        expect(op.pluginExtensions).toEqual({ bruno: { template: 'in-root content' } });
        expect(diag.hasErrors()).toBe(false);
        expect(diag.getAll()).toHaveLength(0);
    });
});

describe('isBlockedAddress', () => {
    it('blocks loopback, private, link-local, and metadata IPv4 ranges', () => {
        expect(isBlockedAddress('127.0.0.1')).toBe(true);
        expect(isBlockedAddress('127.99.1.2')).toBe(true);
        expect(isBlockedAddress('10.0.0.5')).toBe(true);
        expect(isBlockedAddress('172.16.0.1')).toBe(true);
        expect(isBlockedAddress('172.31.255.255')).toBe(true);
        expect(isBlockedAddress('192.168.1.1')).toBe(true);
        expect(isBlockedAddress('169.254.169.254')).toBe(true); // cloud metadata
        expect(isBlockedAddress('0.0.0.0')).toBe(true);
    });

    it('allows public IPv4 addresses', () => {
        expect(isBlockedAddress('93.184.216.34')).toBe(false);
        expect(isBlockedAddress('8.8.8.8')).toBe(false);
        expect(isBlockedAddress('172.32.0.1')).toBe(false); // just outside 172.16/12
    });

    it('blocks loopback and unique/link-local IPv6', () => {
        expect(isBlockedAddress('::1')).toBe(true);
        expect(isBlockedAddress('fc00::1')).toBe(true);
        expect(isBlockedAddress('fd12:3456::1')).toBe(true);
        expect(isBlockedAddress('fe80::1')).toBe(true);
        expect(isBlockedAddress('::ffff:127.0.0.1')).toBe(true); // IPv4-mapped loopback
    });

    it('blocks an IPv4 address inside an IPv6 one, however it is spelled', () => {
        // The URL parser rewrites the first form to the second.
        for (const ip of [
            '::ffff:169.254.169.254',
            '::ffff:a9fe:a9fe',
            '[::ffff:a9fe:a9fe]',
            '0:0:0:0:0:ffff:7f00:1',
            '64:ff9b::a9fe:a9fe',
            '64:ff9b::10.0.0.1',
            '2002:7f00:1::',
        ]) {
            expect(isBlockedAddress(ip), ip).toBe(true);
        }
        for (const ip of ['::ffff:8.8.8.8', '64:ff9b::808:808']) expect(isBlockedAddress(ip), ip).toBe(false);
    });

    it('blocks carrier-grade NAT and the other ranges that are not public', () => {
        for (const ip of ['100.64.0.1', '100.127.255.254', '198.18.0.1', '192.0.0.1', '224.0.0.1', '255.255.255.255', 'ff02::1', 'fec0::1', '::']) {
            expect(isBlockedAddress(ip), ip).toBe(true);
        }
        for (const ip of ['100.63.255.255', '100.128.0.1', '198.20.0.1', '223.255.255.255']) expect(isBlockedAddress(ip), ip).toBe(false);
    });

    it('allows public IPv6', () => {
        expect(isBlockedAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
    });
});

describe('assertPublicUrl', () => {
    beforeEach(() => {
        lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    });

    it('refuses loopback IP literal', async () => {
        await expect(assertPublicUrl('http://127.0.0.1/x')).rejects.toThrow();
    });

    it('refuses the cloud metadata address', async () => {
        await expect(assertPublicUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow();
    });

    it('refuses it as an IPv4-mapped IPv6 literal, which the URL parser rewrites to hex', async () => {
        await expect(assertPublicUrl('http://[::ffff:169.254.169.254]/latest/meta-data')).rejects.toThrow(/private\/loopback/);
    });

    it('refuses localhost', async () => {
        await expect(assertPublicUrl('http://localhost/x')).rejects.toThrow();
    });

    it('allows a normal public host (resolving to a public IP)', async () => {
        await expect(assertPublicUrl('https://example.com/x')).resolves.toBeUndefined();
    });

    it('refuses a hostname that resolves to a private address (DNS rebinding)', async () => {
        lookupMock.mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }] as never);
        await expect(assertPublicUrl('https://rebind.example/x')).rejects.toThrow();
    });
});

describe('resolvePluginExtensions — SSRF guard integration', () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `contractkit-ssrf-test-${Date.now()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it('does not fetch a blocked private target and leaves the URL in place', async () => {
        const op = makeOp({ plugins: { bruno: { template: 'http://169.254.169.254/latest/meta-data' } } });
        const root = makeRoot(join(tmpDir, 'api.ck'), [makeRoute('/users', [op])]);
        const diag = new DiagnosticCollector();

        await resolvePluginExtensions([root], tmpDir, diag);

        expect(getMock).not.toHaveBeenCalled();
        expect(op.pluginExtensions).toEqual({ bruno: { template: 'http://169.254.169.254/latest/meta-data' } });
        expect(diag.getAll().filter(d => d.severity === 'warning')).toHaveLength(1);
    });
});
