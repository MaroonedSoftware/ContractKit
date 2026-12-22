import { z } from 'zod';
import { ServerKitRouter, bodyParserMiddleware, requirePolicy } from '@maroonedsoftware/koa';
import { ReportService } from '#src/services/report.service.js';
import { Report, serializeReport } from '../schemas/quoting.schema.js';
import { DateTime } from 'luxon';
import { parseAndValidate } from '@maroonedsoftware/zod';

/**
 * generated from [quoting.ck](../../contracts/quoting.ck)
*/
export const QuotingRouter = ServerKitRouter();

/**
 * reads from C:\users\new\x, never """ or *\/
 * from [quoting.ck](../../contracts/quoting.ck) `GET /reports/{reportId}`
*/
QuotingRouter.get('/reports/:reportId', requirePolicy(), async ctx => {
    const { reportId } = await parseAndValidate(
        ctx.params,
        z.strictObject({
            reportId: z.string(),
        }),
    );

    const service = ctx.container.get(ReportService);
    const result: { body: Report; headers: { xMonth: DateTime } } = await service.get(reportId);

    ctx.status = 200;
    ctx.set('x-month', result.headers["xMonth"].toFormat('yyyy\'M\'MM'));
    ctx.type = 'application/json';
    ctx.body = serializeReport(result.body);
});

/**
 * one inline body per content type, each validated by its own schema
 * from [quoting.ck](../../contracts/quoting.ck) `PUT /reports/{reportId}`
*/
QuotingRouter.put('/reports/:reportId', requirePolicy(), bodyParserMiddleware(['json', '+json']), async ctx => {
    const { reportId } = await parseAndValidate(
        ctx.params,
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
    switch (ctx.request.type) {
        case 'application/json':
            body = await parseAndValidate(ctx.parsedBody, __bodySchema0);
            break;
        case 'application/vnd.report+json':
            body = await parseAndValidate(ctx.parsedBody, __bodySchema1);
            break;
    }

    const service = ctx.container.get(ReportService);
    await service.put(reportId, body);

    ctx.status = 204;
});
