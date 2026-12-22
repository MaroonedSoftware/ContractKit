import { z } from 'zod';
import { DateTime, Duration } from 'luxon';

const __dtf = (v: unknown, path: string, fmt: string): DateTime => {
    if (typeof v !== 'string') {
        throw new TypeError(`ContractKit: expected a string at '${path}' in format ${fmt}, received ${typeof v}.`);
    }
    const d = DateTime.fromFormat(v, fmt);
    if (!d.isValid) throw new TypeError(`ContractKit: '${v}' at '${path}' does not match format ${fmt}.`);
    return d;
};
const __dur = (v: unknown, path: string): Duration => {
    if (typeof v !== 'string') {
        throw new TypeError(`ContractKit: expected an ISO 8601 duration string at '${path}', received ${typeof v}.`);
    }
    const d = Duration.fromISO(v);
    if (!d.isValid) throw new TypeError(`ContractKit: '${v}' at '${path}' is not a valid ISO 8601 duration.`);
    return d;
};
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

/** Rehydrates every wire-encoded scalar in a Report into its runtime type. Mutates and returns `raw`. */
export function reviveReport(raw: Report): Report {
    const __o0 = raw as unknown as Record<string, unknown>;
    __o0["month"] = __dtf(__o0["month"], 'Report.month', 'yyyy\'M\'MM');
    if (__o0["at"] != null) {
        __o0["at"] = __dtf(__o0["at"], 'Report.at', 'HH\'h\'mm');
    }
    if (__o0["timeout"] != null) {
        __o0["timeout"] = __dur(__o0["timeout"], 'Report.timeout');
    }
    return raw;
}

/** Report as a request body sends it, with every `date`, `time` and `decimal` in the text the server parses. Returns a copy; `value` is not modified. */
export function serializeReport(value: Report): unknown {
    const __o0 = { ...value } as Record<string, unknown>;
    __o0["month"] = __wireDt(__o0["month"], 'yyyy\'M\'MM');
    if (__o0["at"] != null) {
        __o0["at"] = __wireDt(__o0["at"], 'HH\'h\'mm');
    }
    return __o0;
}
