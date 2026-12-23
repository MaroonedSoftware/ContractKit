import type { SdkFetch } from '../sdk-options.js';
import { bigIntReplacer, parseJson, encodePathParam } from '../sdk-options.js';
import type { Report } from '../types/quoting.types.js';
import { reviveReport } from '../types/quoting.types.js';
import { DateTime } from 'luxon';

export class QuotingClient {
    constructor(private fetch: SdkFetch) {
    }

    /** @description reads from C:\users\new\x, never """ or *\/ */
    async getReport(reportId: string): Promise<{ data: Report; headers: { xMonth: DateTime } }> {
        const result = await this.fetch(`/reports/${encodePathParam(reportId)}`, { method: 'GET' });
        const data = reviveReport(await parseJson<Report>(result));
        return { data, headers: { xMonth: DateTime.fromFormat(result.headers.get('x-month')!, 'yyyy\'M\'MM') } };
    }

    /** @description one inline body per content type, each validated by its own schema */
    async putReport(reportId: string, body: { title: string } | { pages: number }, options: { contentType: 'application/json' | 'application/vnd.report+json' }): Promise<void> {
        const __contentType = options.contentType;
        const __serialized = __contentType === 'application/json' ? JSON.stringify(body, bigIntReplacer) : JSON.stringify(body, bigIntReplacer);
        await this.fetch(`/reports/${encodePathParam(reportId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': __contentType },
            body: __serialized,
        });
    }
}
