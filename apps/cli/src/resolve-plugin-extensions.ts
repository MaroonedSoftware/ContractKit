import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname, relative, isAbsolute } from 'node:path';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { OpRootNode, PluginValue } from '@contractkit/core';
import type { DiagnosticCollector } from '@contractkit/core';
import type { HttpCache } from './cache.js';

const FILE_URL_PREFIX = 'file://';

/** Abort an outbound plugin-extension fetch after this many milliseconds. */
const HTTP_TIMEOUT_MS = 10_000;
/** Reject a plugin-extension response body larger than this many bytes. */
const MAX_HTTP_BYTES = 5 * 1024 * 1024;

/**
 * Returns true when `p` (the result of `relative(root, target)`) indicates the
 * target escapes `root` — i.e. it walks up out of the tree (`..`) or is an
 * absolute path (different drive/root). Callers pass `relative(root, target)`.
 */
function escapesRoot(rel: string): boolean {
    return rel === '..' || rel.startsWith(`..${'/'}`) || rel.startsWith('..\\') || isAbsolute(rel);
}

/**
 * Everything that is not a public unicast address, from the IANA special-purpose registries. The
 * list checks an IPv4-mapped IPv6 address (`::ffff:10.0.0.1`) against the IPv4 entries.
 */
const BLOCKED = new BlockList();
for (const [net, prefix] of [
    ['0.0.0.0', 8], // "this host"
    ['10.0.0.0', 8], // private
    ['100.64.0.0', 10], // carrier-grade NAT, also used for cloud-internal services
    ['127.0.0.0', 8], // loopback
    ['169.254.0.0', 16], // link-local, incl. cloud metadata
    ['172.16.0.0', 12], // private
    ['192.0.0.0', 24], // protocol assignments
    ['192.168.0.0', 16], // private
    ['198.18.0.0', 15], // benchmarking
    ['224.0.0.0', 4], // multicast
    ['240.0.0.0', 4], // reserved, incl. broadcast
] as const) {
    BLOCKED.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
    ['::', 96], // unspecified, loopback, and the deprecated IPv4-compatible form
    ['64:ff9b:1::', 48], // local-use NAT64
    ['2002::', 16], // 6to4, which embeds an IPv4 address
    ['fc00::', 7], // unique-local
    ['fe80::', 10], // link-local
    ['fec0::', 10], // deprecated site-local
    ['ff00::', 8], // multicast
] as const) {
    BLOCKED.addSubnet(net, prefix, 'ipv6');
}

/** The NAT64 prefix. An IPv6-only network resolves public IPv4 hosts to it, so the embedded address decides. */
const NAT64_PREFIX = /^64:ff9b::(?:([0-9a-f]{1,4}):)?([0-9a-f]{1,4})$/;

/**
 * Returns true when `ip` is an address plugin-extension fetches must never reach (SSRF guard):
 * loopback, private, link-local, or otherwise not public. Accepts IPv4 dotted-quad and IPv6 literals
 * in any spelling, with or without brackets. Text that is not an IP address, a hostname, is not
 * blocked here; {@link assertPublicUrl} resolves those.
 */
export function isBlockedAddress(ip: string): boolean {
    // Strip brackets and the zone id (e.g. fe80::1%eth0).
    const host = ip
        .trim()
        .toLowerCase()
        .replace(/^\[(.*)\]$/, '$1')
        .replace(/%.*$/, '');
    const family = isIP(host);
    if (family === 4) return BLOCKED.check(host, 'ipv4');
    // No hostname holds a colon, so this is a malformed address rather than a name.
    if (family === 0) return host.includes(':');

    // One spelling per address: `64:ff9b::10.0.0.1` and `64:ff9b:0::a00:1` become `64:ff9b::a00:1`.
    const canonical = new URL(`http://[${host}]`).hostname.slice(1, -1);
    const nat64 = NAT64_PREFIX.exec(canonical);
    if (nat64) {
        const [high, low] = [parseInt(nat64[1] ?? '0', 16), parseInt(nat64[2]!, 16)];
        return BLOCKED.check([high >> 8, high & 0xff, low >> 8, low & 0xff].join('.'), 'ipv4');
    }
    return BLOCKED.check(canonical, 'ipv6');
}

/**
 * Throws when `url`'s host is a literal private/loopback/link-local address, is
 * `localhost`, or resolves (via DNS) to any such address. Resolving all A/AAAA
 * records and rejecting if ANY is blocked mitigates DNS-rebinding on this
 * pre-fetch check. Callers should treat a throw as "leave the URL in place".
 *
 * @throws if the host is `localhost`, a blocked IP literal, or resolves to any
 * blocked address.
 */
export async function assertPublicUrl(url: string): Promise<void> {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost')) {
        throw new Error(`refusing to fetch loopback host: ${host}`);
    }
    // IP literal (an IPv6 one keeps its brackets in `hostname`).
    if (isBlockedAddress(host)) {
        throw new Error(`refusing to fetch private/loopback address: ${host}`);
    }
    // Hostname → resolve and reject if any address is blocked.
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(host) && !host.includes(':')) {
        const records = await lookup(host, { all: true });
        for (const { address } of records) {
            if (isBlockedAddress(address)) {
                throw new Error(`host ${host} resolves to blocked address ${address}`);
            }
        }
    }
}

/** Options for {@link resolvePluginExtensions}. */
export interface ResolvePluginExtensionsOptions {
    /**
     * Persistent HTTP response cache. Successful responses are written through
     * `set` and reused via `get` on subsequent runs. Omit to disable disk
     * caching entirely (e.g. for `--force`).
     */
    httpCache?: HttpCache;
}

/**
 * Resolves URL strings inside operation `plugins` JSON values.
 *
 * For each operation that declares a `plugins` block, walks the JSON tree of
 * every entry and replaces:
 *   - `file://<path>` strings with the contents of the file (path is resolved
 *     relative to the operation's `.ck` source file).
 *   - `http://<url>` / `https://<url>` strings with the response body of a GET
 *     request to that URL.
 *
 * The transformed tree is stored as `op.pluginExtensions[name]`. Strings without
 * a recognized URL prefix and non-string leaves pass through unchanged. Missing
 * files, `file://` paths that escape `rootDir`, and failed/blocked/non-2xx HTTP
 * requests emit warnings and leave the original string in place.
 *
 * `file://` reads are contained to `rootDir` and outbound HTTP is guarded against
 * SSRF (private/loopback/link-local targets, DNS rebinding, redirects, oversized
 * bodies). Each unique HTTP URL is fetched at most once per CLI invocation; when
 * `options.httpCache` is provided, successful responses are persisted through it
 * and reused on subsequent runs.
 */
export async function resolvePluginExtensions(
    roots: OpRootNode[],
    rootDir: string,
    diag: DiagnosticCollector,
    options: ResolvePluginExtensionsOptions = {},
): Promise<void> {
    const inFlight = new Map<string, Promise<string | null>>();
    const httpCache = options.httpCache;

    for (const root of roots) {
        const contractDir = dirname(resolve(rootDir, root.file));
        for (const route of root.routes) {
            for (const op of route.operations) {
                if (!op.plugins) continue;
                const resolved: Record<string, PluginValue> = {};
                for (const [name, value] of Object.entries(op.plugins)) {
                    resolved[name] = await resolveUrls(value, contractDir, rootDir, root.file, op.loc.line, name, diag, inFlight, httpCache);
                }
                op.pluginExtensions = resolved;
            }
        }
    }
}

async function resolveUrls(
    value: PluginValue,
    contractDir: string,
    rootDir: string,
    file: string,
    line: number,
    pluginName: string,
    diag: DiagnosticCollector,
    inFlight: Map<string, Promise<string | null>>,
    httpCache: HttpCache | undefined,
): Promise<PluginValue> {
    if (typeof value === 'string') {
        if (value.startsWith(FILE_URL_PREFIX)) {
            const relPath = value.slice(FILE_URL_PREFIX.length);
            const absPath = resolve(contractDir, relPath);
            // Containment: reject `..` traversal and absolute overrides that would
            // read a file outside the project root and embed it into generated output.
            const rel = relative(rootDir, absPath);
            if (escapesRoot(rel)) {
                diag.warn(file, line, `plugins.${pluginName}: refusing to read file outside project root: ${relPath}`);
                return value;
            }
            if (!existsSync(absPath)) {
                diag.warn(file, line, `plugins.${pluginName}: file not found: ${relPath}`);
                return value;
            }
            try {
                return readFileSync(absPath, 'utf-8');
            } catch (err) {
                // A directory, or a file this user cannot read
                diag.warn(file, line, `plugins.${pluginName}: could not read ${relPath}: ${(err as Error).message}`);
                return value;
            }
        }
        if (value.startsWith('http://') || value.startsWith('https://')) {
            let pending = inFlight.get(value);
            if (!pending) {
                pending = fetchUrl(value, httpCache);
                inFlight.set(value, pending);
            }
            const fetched = await pending;
            if (fetched === null) {
                diag.warn(file, line, `plugins.${pluginName}: failed to fetch ${value}`);
                return value;
            }
            return fetched;
        }
        return value;
    }
    if (Array.isArray(value)) {
        return Promise.all(value.map(item => resolveUrls(item, contractDir, rootDir, file, line, pluginName, diag, inFlight, httpCache)));
    }
    if (value !== null && typeof value === 'object') {
        const out: Record<string, PluginValue> = {};
        for (const [k, v] of Object.entries(value)) {
            out[k] = await resolveUrls(v, contractDir, rootDir, file, line, pluginName, diag, inFlight, httpCache);
        }
        return out;
    }
    return value;
}

async function fetchUrl(url: string, httpCache: HttpCache | undefined): Promise<string | null> {
    if (httpCache) {
        const cached = httpCache.get(url);
        if (cached !== null) return cached;
    }
    try {
        // SSRF guard: refuse loopback/private/link-local/metadata targets before
        // the request goes out (resolving hostnames to catch DNS-based bypass).
        await assertPublicUrl(url);

        const res = await fetch(url, {
            signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
            // Refuse redirects outright — following them would bypass the pre-fetch
            // SSRF check by bouncing to a private/internal target.
            redirect: 'manual',
        });
        // A manual-mode 3xx (or opaqueredirect) is treated as a failure.
        if (res.status >= 300 && res.status < 400) return null;
        if (res.type === 'opaqueredirect') return null;
        if (!res.ok) return null;

        // Size cap: reject via the advertised content-length first (cheap), then
        // guard the actual decoded byte length after reading.
        const contentLength = Number(res.headers.get('content-length'));
        if (Number.isFinite(contentLength) && contentLength > MAX_HTTP_BYTES) return null;

        const buf = await res.arrayBuffer();
        if (buf.byteLength > MAX_HTTP_BYTES) return null;
        const body = new TextDecoder('utf-8').decode(buf);

        httpCache?.set(url, body);
        return body;
    } catch {
        return null;
    }
}
