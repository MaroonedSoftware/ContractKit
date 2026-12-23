import type { SdkFetch } from '../sdk-options.js';
import { bigIntReplacer, parseJsonWithBigInt as parseJson, buildQueryString, buildHeaders, readContentType, parseBigIntHeader, encodePathParam } from '../sdk-options.js';
import type { Folder, Instrument, LedgerOutput, LedgerWireInput, Named, Rating, Shared, SharedInput, StampedOutput, StampedWireInput, Tally, TokenOutput, TokenWireInput } from '../types/kitchen.types.js';
import { reviveFolder, reviveLedgerOutput, reviveStampedOutput } from '../types/kitchen.types.js';
import { DateTime } from 'luxon';

export class KitchenClient {
    constructor(private fetch: SdkFetch) {
    }

    /** @description several statuses, and two content types on one of them */
    async getFolder(folderId: string, query: { depth?: number; tags?: string[] }, customHeaders: { 'x-trace': string; 'x-opt'?: number }): Promise<
        | { status: 200; contentType: 'application/json'; data: Folder; headers: { xCount: number; xWhen?: DateTime; xSeq?: bigint } }
        | { status: 200; contentType: 'text/plain'; data: string; headers: { xCount: number; xWhen?: DateTime; xSeq?: bigint } }
        | { status: 204 }
        | { status: 404; contentType: 'application/json'; data: Shared }
    > {
        const qs = buildQueryString(query);
        const result = await this.fetch(`/folders/${encodePathParam(folderId)}${qs}`, {
            method: 'GET',
            headers: buildHeaders(customHeaders),
            expectStatuses: [404],
        });
        switch (result.status) {
            case 204:
                return { status: 204 };
            case 404:
                return { status: 404, contentType: 'application/json', data: await parseJson<Shared>(result) };
            default:
                switch (readContentType(result)) {
                    case 'text/plain':
                        return { status: 200, contentType: 'text/plain', data: await result.text(), headers: { xCount: Number(result.headers.get('x-count')), xWhen: result.headers.get('x-when') === null ? undefined : DateTime.fromISO(result.headers.get('x-when')!), xSeq: result.headers.get('x-seq') === null ? undefined : parseBigIntHeader('x-seq', result.headers.get('x-seq')!) } };
                    default:
                        return { status: 200, contentType: 'application/json', data: reviveFolder(await parseJson<Folder>(result)), headers: { xCount: Number(result.headers.get('x-count')), xWhen: result.headers.get('x-when') === null ? undefined : DateTime.fromISO(result.headers.get('x-when')!), xSeq: result.headers.get('x-seq') === null ? undefined : parseBigIntHeader('x-seq', result.headers.get('x-seq')!) } };
                }
        }
    }

    /** @description a method name that is a keyword in the target languages */
    async import(folderId: string, body: SharedInput): Promise<Instrument> {
        const result = await this.fetch(`/folders/${encodePathParam(folderId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body, bigIntReplacer),
        });
        return await parseJson<Instrument>(result);
    }

    /** @description the one verb with no HttpMethod static of its own on every C# target framework */
    async touchFolder(folderId: string, body: Named): Promise<Folder> {
        const result = await this.fetch(`/folders/${encodePathParam(folderId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body, bigIntReplacer),
        });
        return reviveFolder(await parseJson<Folder>(result));
    }

    async postLedger(body: LedgerWireInput): Promise<LedgerOutput> {
        const result = await this.fetch(`/ledgers`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body, bigIntReplacer),
        });
        return reviveLedgerOutput(await parseJson<LedgerOutput>(result));
    }

    async stamp(body: StampedWireInput): Promise<StampedOutput> {
        const result = await this.fetch(`/stamps`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body, bigIntReplacer),
        });
        return reviveStampedOutput(await parseJson<StampedOutput>(result));
    }

    async mint(body: TokenWireInput): Promise<TokenOutput> {
        const result = await this.fetch(`/tokens`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body, bigIntReplacer),
        });
        return await parseJson<TokenOutput>(result);
    }

    async listTokens(): Promise<TokenOutput[]> {
        const result = await this.fetch(`/tokens`, { method: 'GET' });
        return await parseJson<TokenOutput[]>(result);
    }

    /** @description one status with two content types and response headers, so the headers are read before the mime dispatch */
    async exportFolder(folderId: string): Promise<
        | { contentType: 'application/json'; data: Folder; headers: { xExportId: string; xRows?: number } }
        | { contentType: 'text/csv'; data: string; headers: { xExportId: string; xRows?: number } }
    > {
        const result = await this.fetch(`/folders/${encodePathParam(folderId)}/export`, { method: 'GET' });
        switch (readContentType(result)) {
            case 'text/csv':
                return { contentType: 'text/csv', data: await result.text(), headers: { xExportId: result.headers.get('x-export-id')!, xRows: result.headers.get('x-rows') === null ? undefined : Number(result.headers.get('x-rows')) } };
            default:
                return { contentType: 'application/json', data: reviveFolder(await parseJson<Folder>(result)), headers: { xExportId: result.headers.get('x-export-id')!, xRows: result.headers.get('x-rows') === null ? undefined : Number(result.headers.get('x-rows')) } };
        }
    }

    /** @description an enum query parameter, sent by its wire spelling and never as the unknown member */
    async listTallies(query?: { rating?: Rating }): Promise<Tally[]> {
        const qs = buildQueryString(query);
        const result = await this.fetch(`/tallies${qs}`, {
            method: 'GET',
        });
        return await parseJson<Tally[]>(result);
    }
}
