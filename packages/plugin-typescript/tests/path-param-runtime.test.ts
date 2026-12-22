import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { generateSdk, generateSdkOptions } from '../src/codegen-sdk.js';
import { opOperation, opParam, opResponse, opRoot, opRoute, scalarType } from './helpers.js';

/** Runs the emitted helper, since what matters is the URL `fetch` ends up requesting. */
function load(source: string): { encodePathParam: (value: string | number | boolean) => string } {
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports: {} as Record<string, unknown> };
    new Function('require', 'exports', 'module', js)(() => ({}), module.exports, module);
    return module.exports as ReturnType<typeof load>;
}

const root = opRoot([
    opRoute('/items/{id}', [opOperation('delete', { sdk: 'deleteItem', responses: [opResponse(204)] })], [opParam('id', scalarType('string'))]),
]);

describe.each([
    ['shared sdk-options', () => generateSdkOptions()],
    ['inline fallback', () => generateSdk(root)],
])('encodePathParam (%s)', (_name, source) => {
    it.each(['.', '..'])('refuses %s, which fetch would resolve to another URL', value => {
        expect(() => load(source()).encodePathParam(value)).toThrow(/would change which URL is requested/);
    });

    it('keeps every other value inside its own segment', () => {
        const { encodePathParam } = load(source());
        for (const value of ['a/../b', '...', '.a', '%2e%2e', 'x?y#z', 'é', 7, true]) {
            const { pathname } = new URL(`https://api.test/items/${encodePathParam(value)}`);
            expect(pathname.split('/')).toHaveLength(3);
            expect(decodeURIComponent(pathname.slice('/items/'.length))).toBe(String(value));
        }
    });
});

it('imports the helper from sdk-options where a client writes a path parameter', () => {
    const out = generateSdk(root, { sdkOptionsPath: '/sdk/sdk-options.ts', outPath: '/sdk/items.client.ts' });
    expect(out).toContain('import { encodePathParam }');
    expect(out).toContain('`/items/${encodePathParam(id)}`');
});
