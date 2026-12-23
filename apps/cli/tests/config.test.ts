import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, mergeConfig } from '../src/config.js';
import type { DslConfig } from '../src/config.js';

describe('mergeConfig', () => {
    const baseCli = { watch: false, force: false };

    it('uses patterns from top-level patterns field', () => {
        const config: DslConfig = {
            patterns: ['contracts/**/*.ck'],
        };
        const result = mergeConfig(config, baseCli);
        expect(result.patterns).toEqual(['contracts/**/*.ck']);
    });

    it('returns empty patterns when config has no patterns', () => {
        const result = mergeConfig({}, baseCli);
        expect(result.patterns).toEqual([]);
    });

    it('resolves rootDir defaulting to cwd', () => {
        const result = mergeConfig({}, baseCli);
        expect(result.rootDir).toBeTruthy();
    });

    it('resolves rootDir against the config file, not the current directory', () => {
        expect(mergeConfig({}, baseCli, '/repo/api').rootDir).toBe('/repo/api');
        expect(mergeConfig({ rootDir: '../shared' }, baseCli, '/repo/api').rootDir).toBe('/repo/shared');
        expect(mergeConfig({ rootDir: '/abs' }, baseCli, '/repo/api').rootDir).toBe('/abs');
    });

    it('passes through force flag', () => {
        const result = mergeConfig({}, { ...baseCli, force: true });
        expect(result.force).toBe(true);
    });

    it('passes through watch flag', () => {
        const result = mergeConfig({}, { ...baseCli, watch: true });
        expect(result.watch).toBe(true);
    });

    it('resolves cache config from boolean', () => {
        const result = mergeConfig({ cache: true }, baseCli);
        expect(result.cache.enabled).toBe(true);
        expect(result.cache.dir).toBe('.contractkit/cache');
    });

    it('treats cache string as a custom cache directory', () => {
        const result = mergeConfig({ cache: 'my-cache-dir' }, baseCli);
        expect(result.cache.enabled).toBe(true);
        expect(result.cache.dir).toBe('my-cache-dir');
    });

    it('disables cache by default', () => {
        const result = mergeConfig({}, baseCli);
        expect(result.cache.enabled).toBe(false);
    });

    it('defaults prettier to false', () => {
        const result = mergeConfig({}, baseCli);
        expect(result.prettier).toBe(false);
    });

    it('passes through prettier: true', () => {
        const result = mergeConfig({ prettier: true }, baseCli);
        expect(result.prettier).toBe(true);
    });

    it('passes through prettier: false explicitly', () => {
        const result = mergeConfig({ prettier: false }, baseCli);
        expect(result.prettier).toBe(false);
    });

    it('normalizes plugins from record format', () => {
        const config: DslConfig = {
            plugins: {
                '@contractkit/core-plugin-typescript': { server: { baseDir: 'apps/api/' } },
            },
        };
        const result = mergeConfig(config, baseCli);
        expect(result.plugins).toHaveLength(1);
        expect(result.plugins[0]!.plugin).toBe('@contractkit/core-plugin-typescript');
        expect(result.plugins[0]!.options).toEqual({ server: { baseDir: 'apps/api/' } });
    });

    it('returns empty plugins when none configured', () => {
        const result = mergeConfig({}, baseCli);
        expect(result.plugins).toEqual([]);
    });
});

describe('loadConfig', () => {
    let dir: string;
    let nested: string;
    const writeConfig = (text: string) => writeFileSync(join(dir, 'contractkit.config.json'), text);

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'ck-config-'));
        nested = join(dir, 'a/b');
        mkdirSync(nested, { recursive: true });
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('finds the config in a parent directory', () => {
        writeConfig('{"patterns":["*.ck"]}');
        expect(loadConfig(undefined, nested)).toEqual({ config: { patterns: ['*.ck'] }, configDir: dir });
    });

    it('throws on a config it finds but cannot use, rather than carrying on without one', () => {
        for (const text of ['{"patterns": ["*.ck"],}', 'null', '[]']) {
            writeConfig(text);
            expect(() => loadConfig(undefined, nested), text).toThrow(`Failed to load config from ${join(dir, 'contractkit.config.json')}`);
        }
    });
});
