import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { convertOpenApiToMarkdown } from '../src/commands/openapi-to-markdown.js';

const CLI = resolve(import.meta.dirname, '../dist/cli.js');

const SPEC = {
    openapi: '3.1.0',
    info: { title: 'Pets', version: '1.0.0' },
    paths: {
        '/pets/{petId}': {
            get: {
                operationId: 'getPet',
                summary: 'Get a pet',
                tags: ['pets'],
                parameters: [{ name: 'petId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
                responses: {
                    '200': { description: 'OK', content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } },
                },
            },
        },
    },
    components: {
        schemas: {
            Pet: {
                type: 'object',
                description: 'A pet in the store.',
                required: ['id', 'name'],
                properties: { id: { type: 'string', format: 'uuid' }, name: { type: 'string', description: 'What the pet answers to.' } },
            },
        },
    },
};

describe('convertOpenApiToMarkdown', () => {
    it('renders endpoints and models through the markdown target', async () => {
        const { markdown, errors } = await convertOpenApiToMarkdown({ input: SPEC });
        expect(errors).toEqual([]);
        expect(markdown).toMatch(/^# Pets\n/);
        expect(markdown).toContain('#### Get a pet');
        expect(markdown).toContain('**`GET`** `/pets/{petId}`');
        expect(markdown).toContain('What the pet answers to.');
        expect(markdown).toMatch(/\[Pet\]\(#pet\)/);
    });

    it('falls back to API Reference when the spec has no title', async () => {
        const { markdown } = await convertOpenApiToMarkdown({ input: { ...SPEC, info: { version: '1.0.0' } } });
        expect(markdown).toMatch(/^# API Reference\n/);
    });

    it('groups by tag, with area labels naming the sections', async () => {
        const { markdown } = await convertOpenApiToMarkdown({ input: SPEC, areaLabels: { pets: 'Pet Store' } });
        expect(markdown).toContain('<summary><strong>Pet Store</strong> (1)</summary>');
    });

    it('drops descriptions with includeComments: false', async () => {
        const { markdown } = await convertOpenApiToMarkdown({ input: SPEC, includeComments: false });
        expect(markdown).not.toContain('What the pet answers to.');
    });

    it('puts everything in one ungrouped list with split: single', async () => {
        const { markdown } = await convertOpenApiToMarkdown({ input: SPEC, split: 'single' });
        expect(markdown).not.toContain('<summary><strong>');
        // With no area sections, an endpoint sits one heading level higher.
        expect(markdown).toContain('\n### Get a pet\n');
    });
});

describe('contractkit openapi-to-markdown', () => {
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'ck-cli-oa2md-'));
        writeFileSync(join(dir, 'spec.json'), JSON.stringify(SPEC));
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    function run(...args: string[]) {
        return spawnSync(process.execPath, [CLI, 'openapi-to-markdown', ...args], { cwd: dir, encoding: 'utf-8' });
    }

    it('writes api-reference.md by default', () => {
        const { status } = run('spec.json');
        expect(status).toBe(0);
        expect(readFileSync(join(dir, 'api-reference.md'), 'utf-8')).toContain('#### Get a pet');
    });

    it('writes to the --output path, creating its directory', () => {
        const { status } = run('spec.json', '-o', 'docs/ref/pets.md');
        expect(status).toBe(0);
        expect(readFileSync(join(dir, 'docs/ref/pets.md'), 'utf-8')).toContain('#### Get a pet');
    });

    it('writes only the document to stdout with -o -', () => {
        const { status, stdout } = run('spec.json', '-o', '-');
        expect(status).toBe(0);
        expect(stdout).toMatch(/^# Pets\n/);
    });

    it('fails with usage on a missing spec path or a bad option', () => {
        expect(run().status).toBe(1);
        const bad = run('spec.json', '--split', 'sideways');
        expect(bad.status).toBe(1);
        expect(bad.stderr).toMatch(/--split must be "by-tag" or "single"/);
    });

    it('is listed in --help', () => {
        const { stdout } = spawnSync(process.execPath, [CLI, '--help'], { cwd: dir, encoding: 'utf-8' });
        expect(stdout).toContain('openapi-to-markdown');
    });
});
