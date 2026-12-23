import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * A failed build must leave no trace: the plugin runs before the outcome is known, and used to save
 * its manifest and delete its stale outputs straight away. The next build then skipped the file as
 * unchanged, and it kept its old content until `--force`.
 */
const here = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(here, '../dist/cli.js');
const PLUGINS = resolve(here, '../../../packages');

const GOOD = 'contract B: {\n    z: string\n}\n';
const CYCLE = 'contract B: C & {\n    z: string\n}\n\ncontract C: B & {\n    y: int\n}\n';
const typeA = (type: string) => `contract A: {\n    x: ${type}\n}\n`;

describe.each([
    ['typescript', { zod: { baseDir: 'out' } }, 'out/a.schema.ts', /x: z\.string\(\)/],
    ['python', { baseDir: 'out' }, 'out/_models_a.py', /x: str/],
    ['kotlin', { baseDir: 'out' }, 'out/src/commonMain/kotlin/contractkit/sdk/models/AModels.kt', /val x: String/],
    ['swift', { baseDir: 'out' }, 'out/Sources/ContractKitSdk/Models/AModels.swift', /x: String/],
    ['csharp', { baseDir: 'out' }, 'out/Models/A.cs', /string X/],
] as const)('a failed build with the cache on (%s)', (name, options, output, asString) => {
    let dir: string;
    const write = (file: string, source: string) => writeFileSync(join(dir, file), source);
    const build = () => spawnSync(process.execPath, [CLI], { cwd: dir, encoding: 'utf-8' });
    const read = () => readFileSync(join(dir, output), 'utf-8');

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'ck-cli-failed-'));
        write(
            'contractkit.config.json',
            JSON.stringify({ cache: true, patterns: ['*.ck'], plugins: { [join(PLUGINS, `plugin-${name}/dist/index.js`)]: options } }),
        );
        write('a.ck', typeA('string'));
        write('b.ck', GOOD);
        expect(build().status).toBe(0);
        expect(read()).toMatch(asString);
    });

    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('does not mark the changed file as generated', () => {
        write('a.ck', typeA('int'));
        write('b.ck', CYCLE);
        expect(build().status).toBe(1);
        expect(read()).toMatch(asString);

        write('b.ck', GOOD);
        expect(build().status).toBe(0);
        expect(read()).not.toMatch(asString);
    });

    it('does not delete outputs, and the next good build does', () => {
        renameSync(join(dir, 'a.ck'), join(dir, 'renamed.ck'));
        write('renamed.ck', typeA('string').replace('contract A', 'contract Renamed'));
        write('b.ck', CYCLE);
        expect(build().status).toBe(1);
        expect(existsSync(join(dir, output))).toBe(true);

        write('b.ck', GOOD);
        expect(build().status).toBe(0);
        expect(existsSync(join(dir, output))).toBe(false);
    });

    it('does not delete a path outside the project that an edited manifest names', () => {
        const outside = mkdtempSync(join(tmpdir(), 'ck-cli-outside-'));
        const victim = join(outside, 'keep.txt');
        writeFileSync(victim, 'x');
        const cacheDir = join(dir, '.contractkit/cache');
        const manifests = readdirSync(cacheDir, { recursive: true, encoding: 'utf-8' }).filter(f => f.endsWith('manifest.json'));
        expect(manifests).toHaveLength(1);
        const path = join(cacheDir, manifests[0]!);
        const manifest = JSON.parse(readFileSync(path, 'utf-8')) as { files: string[] };
        manifest.files.push(victim);
        writeFileSync(path, JSON.stringify(manifest));

        write('a.ck', typeA('int'));
        const { status, stdout, stderr } = build();
        expect(status).toBe(0);
        expect(existsSync(victim)).toBe(true);
        expect(stdout + stderr).toContain(`refusing to delete path outside project root: ${victim}`);
        rmSync(outside, { recursive: true });
    });
});

describe('import-openapi with an unreadable spec', () => {
    it('exits 1 and says why', () => {
        const { status, stderr } = spawnSync(process.execPath, [CLI, 'import-openapi', 'no-such-spec.yaml'], { cwd: tmpdir(), encoding: 'utf-8' });
        expect(status).toBe(1);
        expect(stderr).toMatch(/Failed to read OpenAPI spec: ENOENT/);
    });
});
