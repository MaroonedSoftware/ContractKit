import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deleteStaleOutputs } from '../src/stale-outputs.js';

describe('deleteStaleOutputs', () => {
    let base: string;
    let rootDir: string;
    const touch = (path: string) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, 'x');
        return path;
    };

    beforeEach(() => {
        base = mkdtempSync(join(tmpdir(), 'ck-stale-'));
        rootDir = join(base, 'project');
        mkdirSync(rootDir);
    });
    afterEach(() => rmSync(base, { recursive: true, force: true }));

    it('deletes the file and the directories it leaves empty, up to outDir', () => {
        const outDir = join(rootDir, 'sdk');
        touch(join(outDir, 'models/billing/a.ts'));
        deleteStaleOutputs({ rootDir, outDir, paths: ['models/billing/a.ts'] });
        expect(existsSync(join(outDir, 'models'))).toBe(false);
        expect(existsSync(outDir)).toBe(true);
    });

    it('keeps a directory that still holds something', () => {
        const kept = touch(join(rootDir, 'out/mine.ts'));
        deleteStaleOutputs({ rootDir, outDir: rootDir, paths: [touch(join(rootDir, 'out/a.ts'))] });
        expect(existsSync(kept)).toBe(true);
    });

    it('leaves a path outside the project alone, and says so', () => {
        const absolute = touch(join(base, 'elsewhere/a.ts'));
        // Shares the root's name as a prefix, which a string comparison would accept.
        const sibling = touch(join(base, 'project-other/a.ts'));
        const warnings: string[] = [];
        deleteStaleOutputs({
            rootDir,
            outDir: join(rootDir, 'sdk'),
            paths: [absolute, '../../project-other/a.ts'],
            warn: message => warnings.push(message),
        });
        expect(existsSync(absolute)).toBe(true);
        expect(existsSync(sibling)).toBe(true);
        expect(warnings).toEqual([absolute, sibling].map(p => `refusing to delete path outside project root: ${p}`));
    });

    it('skips a path that is a directory rather than failing the build', () => {
        const file = touch(join(rootDir, 'out/dir/a.ts'));
        expect(() => deleteStaleOutputs({ rootDir, outDir: rootDir, paths: ['out/dir'] })).not.toThrow();
        expect(existsSync(file)).toBe(true);
    });
});
