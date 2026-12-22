import { z } from 'zod';
import { DateTime, Duration } from 'luxon';

/** A luxon DateTime in `fmt`, as the reader's `DateTime.fromFormat` parses it. Anything else is returned as it is. */
const __wireDt = (v: unknown, fmt: string): unknown =>
    (v as { isLuxonDateTime?: unknown } | null | undefined)?.isLuxonDateTime === true ? (v as { toFormat(fmt: string): string }).toFormat(fmt) : v;

/**
 * A report stored under C:\users\reports, with a date format holding a quoted literal
 * generated from [Report](../../contracts/quoting.ck)
*/
export const Report = z.strictObject({
    id: z.string(),
    month: z.preprocess((val) => typeof val === 'string' ? DateTime.fromFormat(val, 'yyyy\'M\'MM') : val, z.custom<DateTime>((val) => val instanceof DateTime && val.isValid, { message: 'Must be a date in format yyyy\'M\'MM' })),
    at: z.preprocess((val) => typeof val === 'string' ? DateTime.fromFormat(val, 'HH\'h\'mm') : val, z.custom<DateTime>((val) => val instanceof DateTime && val.isValid, { message: 'Must be a time in format HH\'h\'mm' })).optional(),
    timeout: z.preprocess((val) => typeof val === 'string' ? Duration.fromISO(val) : val, z.custom<Duration>((val) => val instanceof Duration && val.isValid && val.toMillis() >= Duration.fromISO('PT1S').toMillis() && val.toMillis() <= Duration.fromISO('PT5M').toMillis(), { message: 'Must be an ISO 8601 duration between PT1S and PT5M' })).optional(),
});
export type Report = z.infer<typeof Report>;

/** Report as a response body writes it, with every `date` and `time` in the text the SDK parses. Returns a copy; `value` is not modified. */
export function serializeReport(value: Report): unknown {
    const __o0 = { ...value } as Record<string, unknown>;
    __o0["month"] = __wireDt(__o0["month"], 'yyyy\'M\'MM');
    if (__o0["at"] != null) {
        __o0["at"] = __wireDt(__o0["at"], 'HH\'h\'mm');
    }
    return __o0;
}
