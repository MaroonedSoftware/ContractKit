import { z } from 'zod';
import type { FastifyPluginAsync } from 'fastify';
import { requirePolicy } from '@maroonedsoftware/fastify';
import { ReportService } from '#src/services/report.service.js';
import { Report, serializeReport } from '../schemas/quoting.schema.js';
import { DateTime } from 'luxon';
import { parseAndValidate } from '@maroonedsoftware/zod';

/**
 * generated from [quoting.ck](../../contracts/quoting.ck)
*/
export const QuotingRoutes: FastifyPluginAsync = async app => {

    /**
     * reads from C:\users\new\x, never """ or *\/
     * from [quoting.ck](../../contracts/quoting.ck) `GET /reports/{reportId}`
    */
    app.get('/reports/:reportId', { preHandler: [requirePolicy()] }, async (request, reply) => {
        const { reportId } = await parseAndValidate(
            request.params,
            z.strictObject({
                reportId: z.string(),
            }),
        );

        const service = request.container.get(ReportService);
        const result: { body: Report; headers: { xMonth: DateTime } } = await service.get(reportId);

        reply.status(200);
        reply.header('x-month', result.headers["xMonth"].toFormat('yyyy\'M\'MM'));
        reply.type('application/json');
        return reply.send(serializeReport(result.body));
    });

    /**
     * one inline body per content type, each validated by its own schema
     * from [quoting.ck](../../contracts/quoting.ck) `PUT /reports/{reportId}`
    */
    app.put('/reports/:reportId', { config: { body: ['application/json', 'application/vnd.report+json'] }, preHandler: [requirePolicy()] }, async (request, reply) => {
        const { reportId } = await parseAndValidate(
            request.params,
            z.strictObject({
                reportId: z.string(),
            }),
        );

        const __bodySchema0 = z.strictObject({
    title: z.string(),
});
        const __bodySchema1 = z.strictObject({
    pages: z.preprocess((v) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : v), z.number().int()),
});
        let body!: z.infer<typeof __bodySchema0> | z.infer<typeof __bodySchema1>;
        switch ((request.headers['content-type'] ?? '').split(';', 1)[0]!.trim()) {
            case 'application/json':
                body = await parseAndValidate(request.body, __bodySchema0);
                break;
            case 'application/vnd.report+json':
                body = await parseAndValidate(request.body, __bodySchema1);
                break;
        }

        const service = request.container.get(ReportService);
        await service.put(reportId, body);

        reply.status(204);
        return reply.send();
    });

};