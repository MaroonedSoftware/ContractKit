import { describe, expect, it } from 'vitest';
import { serializeBuilds } from '../src/watch.js';

/** A build that finishes when told to, recording how many run at once. */
function controlled() {
    const finish: (() => void)[] = [];
    let active = 0;
    let most = 0;
    const build = async () => {
        most = Math.max(most, ++active);
        await new Promise<void>(resolve => finish.push(resolve));
        active--;
    };
    return { build, finish, most: () => most };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

describe('serializeBuilds', () => {
    it('runs one more build after the current one, however many changes arrive', async () => {
        const { build, finish, most } = controlled();
        const request = serializeBuilds(build, () => {});
        void request();
        void request();
        const done = request();
        expect(finish).toHaveLength(1);

        finish[0]!();
        await settle();
        expect(finish).toHaveLength(2);

        finish[1]!();
        await done;
        expect(finish).toHaveLength(2);
        expect(most()).toBe(1);
    });

    it('reports a build that throws and runs the next one', async () => {
        const errors: unknown[] = [];
        let builds = 0;
        const request = serializeBuilds(
            async () => {
                if (++builds === 1) throw new Error('boom');
            },
            error => errors.push(error),
        );
        await request();
        await request();
        expect(errors).toEqual([new Error('boom')]);
        expect(builds).toBe(2);
    });
});
