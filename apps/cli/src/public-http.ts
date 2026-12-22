import { lookup as dnsLookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { isBlockedAddress } from './blocked-addresses.js';

/** Abort a request after this many milliseconds, its body included. */
const TIMEOUT_MS = 10_000;
/** Reject a response body larger than this many bytes, once decompressed. */
const MAX_BYTES = 5 * 1024 * 1024;

const DECODERS: Record<string, () => NodeJS.ReadWriteStream> = {
    gzip: createGunzip,
    'x-gzip': createGunzip,
    deflate: createInflate,
    br: createBrotliDecompress,
};

/**
 * A DNS lookup that fails when any address of the host is not public.
 *
 * The socket connects to what this returns, so the address checked is the address used. Checking
 * first and leaving the connection to look the name up again would let a DNS server give a public
 * address to the check and a private one to the connection.
 */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
        if (err) return callback(err, '', 0);
        const blocked = addresses.find(({ address }) => isBlockedAddress(address));
        if (blocked) return callback(new Error(`host ${hostname} resolves to blocked address ${blocked.address}`), '', 0);
        const first = addresses[0];
        if (!first) return callback(new Error(`host ${hostname} has no address`), '', 0);
        if (options.all) callback(null, addresses);
        else callback(null, first.address, first.family);
    });
};

/**
 * GET `url` and return its body as text, connecting only to a public address.
 *
 * This is `node:http` rather than `fetch` because `fetch` takes no lookup of its own. An IP literal
 * in the URL needs no lookup, so the caller must have checked it.
 *
 * Redirects are refused, not followed: the target would need every check over again.
 *
 * @throws On a non-2xx status, a blocked address, a timeout, a body over the size cap, or any network error.
 */
export async function getPublicText(url: string, { lookup = publicLookup }: { lookup?: LookupFunction } = {}): Promise<string> {
    const target = new URL(url);
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
    const signal = AbortSignal.timeout(TIMEOUT_MS);

    return new Promise<string>((resolve, reject) => {
        const req = send(
            target,
            {
                signal,
                // With NODE_USE_ENV_PROXY the connection is to the proxy, which the user configured and
                // which may well be private. The proxy resolves the target itself.
                lookup: (hostname, options, callback) =>
                    (hostname === target.hostname ? lookup : dnsLookup)(hostname, options as never, callback as never),
                headers: { accept: '*/*', 'accept-encoding': 'gzip, deflate, br', 'user-agent': 'contractkit' },
            },
            res => {
                const status = res.statusCode ?? 0;
                if (status < 200 || status >= 300) {
                    req.destroy();
                    reject(new Error(`HTTP ${status}`));
                    return;
                }
                readText(res, res.headers['content-encoding']).then(resolve, err => {
                    req.destroy();
                    reject(err as Error);
                });
            },
        );
        req.on('error', reject);
        req.end();
    });
}

/** Read a body as UTF-8 text, giving up as soon as it passes the size cap rather than once it has all arrived. */
async function readText(body: Readable, encoding = 'identity'): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge: Error | undefined;
    const collect = async (source: AsyncIterable<Buffer>) => {
        for await (const chunk of source) {
            size += chunk.length;
            if (size > MAX_BYTES) throw (tooLarge = new Error(`response is larger than ${MAX_BYTES} bytes`));
            chunks.push(chunk);
        }
    };

    const name = encoding.trim().toLowerCase();
    const decoder = Object.hasOwn(DECODERS, name) ? DECODERS[name] : undefined;
    if (!decoder && name !== 'identity') throw new Error(`unsupported content-encoding: ${encoding}`);
    try {
        await (decoder ? pipeline(body, decoder(), collect) : pipeline(body, collect));
    } catch (err) {
        // Stopping early makes `pipeline` report the abort instead of why.
        throw tooLarge ?? err;
    }
    return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
}
