import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname, relative, isAbsolute } from 'node:path';
import { lookup } from 'node:dns/promises';
import { isBlockedAddress } from './blocked-addresses.js';
import { getPublicText } from './public-http.js';
import type { OpRootNode, PluginValue } from '@contractkit/core';
import type { DiagnosticCollector } from '@contractkit/core';
import type { HttpCache } from './cache.js';

const FILE_URL_PREFIX = 'file://';

/**
 * Returns true when `p` (the result of `relative(root, target)`) indicates the
 * target escapes `root` — i.e. it walks up out of the tree (`..`) or is an
 * absolute path (different drive/root). Callers pass `relative(root, target)`.
 */
function escapesRoot(rel: string): boolean {
    return rel === '..' || rel.startsWith(`..${'/'}`) || rel.startsWith('..\\') || isAbsolute(rel);
}

/**
 * Throws when `url`'s host is a literal private/loopback/link-local address, is
 * `localhost`, or resolves (via DNS) to any such address. It rejects if ANY
 * A/AAAA record is blocked. The answer can differ by the time of the request, so
 * `getPublicText` checks again as it connects. Callers should treat a throw as "leave the URL in place".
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
        // SSRF guard, in two parts. This refuses `localhost`, IP literals and names that resolve to a
        // blocked address, and is the one that applies when a proxy makes the connection. The request
        // then checks the addresses it connects to, which a second DNS answer cannot change.
        await assertPublicUrl(url);
        const body = await getPublicText(url);
        httpCache?.set(url, body);
        return body;
    } catch {
        return null;
    }
}
