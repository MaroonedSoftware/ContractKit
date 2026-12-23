import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createTypescriptPlugin } from '../src/index.js';
import type { PluginContext } from '@contractkit/core';
import { DiagnosticCollector, SECURITY_NONE, computeModelsWithInput, computeModelsWithOutput, decomposeCk, parseCk } from '@contractkit/core';
import {
    opRoot,
    opRoute,
    opOperation,
    opParam,
    opRequest,
    opResponse,
    scalarType,
    refType,
    inlineObjectType,
    contractRoot,
    model,
    field,
} from './helpers.js';

// ─── Helpers ───────────────────────────────────────────────────────────────

function makeCtx(
    rootDir = '/project',
    options: Record<string, unknown> = {},
): PluginContext & { emitted: Map<string, string>; warnings: string[] } {
    const emitted = new Map<string, string>();
    const warnings: string[] = [];
    return {
        rootDir,
        options,
        cacheEnabled: true,
        cacheDir: `${rootDir}/.contractkit/cache`,
        emitFile: (outPath: string, content: string) => {
            emitted.set(outPath, content);
        },
        warn: (message: string) => {
            warnings.push(message);
        },
        emitted,
        warnings,
    };
}

function inputs(opRoots = [opRoot([opRoute('/users', [opOperation('get')])], '/project/contracts/users.ck')], contractRoots = []) {
    return {
        contractRoots,
        opRoots,
        modelOutPaths: new Map<string, string>(),
        modelsWithInput: new Set<string>(),
        modelsWithOutput: new Set<string>(),
    };
}

/** Inputs carrying an MCP-exposed operation, which is what makes the mcp sub-generator emit a router. */
function mcpInputs() {
    return inputs([
        opRoot([opRoute('/users', [opOperation('get', { mcp: true, responses: [opResponse(200, 'User', 'application/json')] })])], '/project/contracts/users.ck'),
    ]);
}

/**
 * The router and the schema file the plugin emits for one `.ck` source, and the MCP tools file when
 * an operation sets `mcp: true`.
 */
async function buildReports(source: string): Promise<{ router: string; schemas: string; tools?: string }> {
    const diag = new DiagnosticCollector();
    const { contract, op } = decomposeCk(parseCk(source, '/project/contracts/reports.ck', diag));
    expect(diag.getAll().filter(d => d.severity === 'error')).toEqual([]);
    const plugin = createTypescriptPlugin({ server: { zod: true, output: { types: 'types/{filename}.ts' } }, mcp: {} }, '/project');
    const ctx = makeCtx('/project');
    await plugin.generateTargets!(
        {
            contractRoots: [contract],
            opRoots: [op],
            modelOutPaths: new Map<string, string>(),
            modelsWithInput: computeModelsWithInput(contract.models),
            modelsWithOutput: new Set<string>(),
        },
        ctx,
    );
    const emitted = [...ctx.emitted.entries()];
    const router = emitted.find(([p]) => p.endsWith('.router.ts'))![1];
    const schemas = emitted.find(([p]) => p.endsWith('types/reports.ts'))![1];
    const tools = emitted.find(([p]) => p.endsWith('.mcp.ts'))?.[1];
    return { router, schemas, tools };
}

type Validator = { safeParse: (v: unknown) => { success: boolean; data?: unknown } };

/**
 * The schema each `const <name> = await parseAndValidate(<source>, <schema>)` in the router
 * validates with, evaluated with real Zod against the models the schema file exports. Reads the
 * call on one line, and spread over several with the source and the schema each on their own.
 */
async function routerValidators(router: string, schemas: string): Promise<(name: string) => Validator> {
    const evaluate = await schemaEvaluator(schemas);
    return (name: string) => {
        const expr =
            new RegExp(`const ${name} = await parseAndValidate\\(\\n[^\\n]*,\\n([\\s\\S]*?),\\n    \\);`).exec(router)?.[1] ??
            new RegExp(`const ${name} = await parseAndValidate\\([^,\\n]+, ([\\s\\S]*?)\\);\\n`).exec(router)?.[1];
        expect(expr, `no ${name} validation in:\n${router}`).toBeDefined();
        return evaluate(expr!) as Validator;
    };
}

/**
 * The args schema a generated MCP tool parses with, `const <name> = z.object({...});`, evaluated with
 * real Zod against the models the schema file exports.
 */
async function toolArgs(tools: string, schemas: string): Promise<(name: string) => Validator> {
    const evaluate = await schemaEvaluator(schemas);
    return (name: string) => {
        const expr = new RegExp(`^const ${name} = ([\\s\\S]*?);\\n(?=const |\\n)`, 'm').exec(tools)?.[1];
        expect(expr, `no ${name} in:\n${tools}`).toBeDefined();
        return evaluate(expr!) as Validator;
    };
}

/**
 * The JSON Schema a generated MCP tool publishes as its `inputSchema`: the definition's own
 * `z.toJSONSchema(...)` call, evaluated with real Zod over the tool's args schema.
 */
async function toolInputSchema(tools: string, schemas: string, argsName: string): Promise<Record<string, unknown>> {
    const evaluate = await schemaEvaluator(schemas);
    const args = new RegExp(`^const ${argsName} = ([\\s\\S]*?);\\n(?=const |\\n)`, 'm').exec(tools)?.[1];
    const call = new RegExp(`inputSchema: (z\\.toJSONSchema\\(${argsName}, [^\\n]*\\)) as Tool\\['inputSchema'\\],`).exec(tools)?.[1];
    expect(args && call, `no ${argsName} input schema in:\n${tools}`).toBeTruthy();
    return evaluate(`(() => { const ${argsName} = ${args}; return ${call}; })()`) as Record<string, unknown>;
}

/** Evaluates an expression with real Zod and every schema the schema file exports in scope. */
async function schemaEvaluator(schemas: string): Promise<(expr: string) => unknown> {
    const names = [...schemas.matchAll(/^export const (\w+)/gm)].map(m => m[1]!);
    const body = schemas
        .split('\n')
        .filter(l => !l.startsWith('import ') && !l.startsWith('export type '))
        .join('\n')
        .replace(/^export const /gm, 'const ');
    const { z } = await import('zod');
    const scope = new Function('z', `${body}\nreturn { ${names.join(', ')} };`)(z) as Record<string, unknown>;
    return expr => new Function('z', ...Object.keys(scope), `return ${expr};`)(z, ...Object.values(scope));
}

// ─── Tests ─────────────────────────────────────────────────────────────────

describe('createTypescriptPlugin (server)', () => {
    describe('output path computation', () => {
        it('uses template variable {filename} in routes output path', async () => {
            const plugin = createTypescriptPlugin({ server: { output: { routes: 'src/routes/{filename}.router.ts' } } }, '/project');
            const ctx = makeCtx('/project');
            await plugin.generateTargets!(inputs(), ctx);
            expect([...ctx.emitted.keys()].some(p => p.endsWith('users.router.ts'))).toBe(true);
        });

        it('respects baseDir when computing output path', async () => {
            const plugin = createTypescriptPlugin({ server: { baseDir: 'apps/api', output: { routes: 'src/{filename}.router.ts' } } }, '/project');
            const ctx = makeCtx('/project');
            await plugin.generateTargets!(inputs(), ctx);
            const [outPath] = [...ctx.emitted.keys()];
            expect(outPath).toContain('apps/api');
        });

        it('defaults to {filename}.router.ts when no output template', async () => {
            const plugin = createTypescriptPlugin({ server: {} }, '/project');
            const ctx = makeCtx('/project');
            await plugin.generateTargets!(inputs(), ctx);
            expect([...ctx.emitted.keys()].some(p => p.endsWith('users.router.ts'))).toBe(true);
        });

        it('emits one route file per op root', async () => {
            const plugin = createTypescriptPlugin({ server: {} }, '/project');
            const ctx = makeCtx('/project');
            await plugin.generateTargets!(
                inputs([
                    opRoot([opRoute('/users', [opOperation('get')])], '/project/contracts/users.ck'),
                    opRoot([opRoute('/payments', [opOperation('get')])], '/project/contracts/payments.ck'),
                ]),
                ctx,
            );
            const routeFiles = [...ctx.emitted.keys()].filter(p => p.endsWith('.router.ts'));
            expect(routeFiles.length).toBe(2);
        });

        it('emits type files alongside routes when output.types is configured', async () => {
            const plugin = createTypescriptPlugin(
                {
                    server: {
                        output: {
                            routes: 'src/routes/{filename}.router.ts',
                            types: 'src/types/{filename}.ts',
                        },
                    },
                },
                '/project',
            );
            const ctx = makeCtx('/project');
            const contractRoots = [contractRoot([model('User', [field('id', scalarType('uuid'))])], '/project/contracts/users.ck')];
            await plugin.generateTargets!(inputs(undefined, contractRoots as any), ctx);
            expect([...ctx.emitted.keys()].some(p => p.includes('src/types'))).toBe(true);
        });

        it('emits Zod schemas for types when zod: true', async () => {
            const plugin = createTypescriptPlugin(
                {
                    server: {
                        zod: true,
                        output: { types: 'src/types/{filename}.ts' },
                    },
                },
                '/project',
            );
            const ctx = makeCtx('/project');
            const contractRoots = [contractRoot([model('User', [field('id', scalarType('uuid'))])], '/project/contracts/users.ck')];
            await plugin.generateTargets!(inputs([], contractRoots as any), ctx);
            const typeContent = [...ctx.emitted.values()].find(c => c.includes('z.'));
            expect(typeContent).toBeDefined();
        });

        it('emits plain TypeScript types when zod is not set', async () => {
            const plugin = createTypescriptPlugin(
                {
                    server: {
                        output: { types: 'src/types/{filename}.ts' },
                    },
                },
                '/project',
            );
            const ctx = makeCtx('/project');
            const contractRoots = [contractRoot([model('User', [field('id', scalarType('uuid'))])], '/project/contracts/users.ck')];
            await plugin.generateTargets!(inputs([], contractRoots as any), ctx);
            const typeContent = [...ctx.emitted.values()][0]!;
            expect(typeContent).not.toContain('z.');
            expect(typeContent).toContain('export interface User');
        });

        it('renders binary as Buffer in server plain types', async () => {
            const plugin = createTypescriptPlugin({ server: { output: { types: 'src/types/{filename}.ts' } } }, '/project');
            const ctx = makeCtx('/project');
            const contractRoots = [contractRoot([model('Upload', [field('data', scalarType('binary'))])], '/project/contracts/uploads.ck')];
            await plugin.generateTargets!(inputs([], contractRoots as any), ctx);
            const typeContent = [...ctx.emitted.values()][0]!;
            expect(typeContent).toContain('data: Buffer;');
            expect(typeContent).not.toContain('Blob');
        });

        it('renders binary as Blob in SDK plain types', async () => {
            const plugin = createTypescriptPlugin({ sdk: { output: { types: 'src/types/{filename}.ts' } } }, '/project');
            const ctx = makeCtx('/project');
            const contractRoots = [contractRoot([model('Upload', [field('data', scalarType('binary'))])], '/project/contracts/uploads.ck')];
            await plugin.generateTargets!(inputs([], contractRoots as any), ctx);
            const typeContent = [...ctx.emitted.values()].find(c => c.includes('interface Upload'))!;
            expect(typeContent).toContain('data: Blob;');
        });

        it('honors types.target on the standalone types sub-generator', async () => {
            const contractRoots = [contractRoot([model('Upload', [field('data', scalarType('binary'))])], '/project/contracts/uploads.ck')];

            const serverCtx = makeCtx('/project');
            await createTypescriptPlugin({ types: { output: 'src/{filename}.types.ts', target: 'server' } }, '/project').generateTargets!(
                inputs([], contractRoots as any),
                serverCtx,
            );
            expect([...serverCtx.emitted.values()][0]!).toContain('data: Buffer;');

            const defaultCtx = makeCtx('/project');
            await createTypescriptPlugin({ types: { output: 'src/{filename}.types.ts' } }, '/project').generateTargets!(
                inputs([], contractRoots as any),
                defaultCtx,
            );
            expect([...defaultCtx.emitted.values()][0]!).toContain('data: Blob;');
        });
    });

    describe('generated content', () => {
        it('emits a Koa router', async () => {
            const plugin = createTypescriptPlugin({ server: {} }, '/project');
            const ctx = makeCtx('/project');
            await plugin.generateTargets!(inputs(), ctx);
            const content = [...ctx.emitted.values()][0]!;
            expect(content).toContain('ServerKitRouter');
        });

        it('includes route path', async () => {
            const plugin = createTypescriptPlugin({ server: {} }, '/project');
            const ctx = makeCtx('/project');
            await plugin.generateTargets!(inputs([opRoot([opRoute('/payments/{id}', [opOperation('get')])], '/project/contracts/payments.ck')]), ctx);
            const content = [...ctx.emitted.values()][0]!;
            expect(content).toContain('/payments');
        });

        it('includes service call when servicePathTemplate is set', async () => {
            const plugin = createTypescriptPlugin({ server: { servicePathTemplate: '#services/{module}.service.js' } }, '/project');
            const ctx = makeCtx('/project');
            const root = opRoot([opRoute('/users', [opOperation('get', { service: 'UserService.list' })])], '/project/contracts/users.ck');
            await plugin.generateTargets!(inputs([root]), ctx);
            const content = [...ctx.emitted.values()][0]!;
            expect(content).toContain('UserService');
        });

        it('includes request body validation when route has a POST body', async () => {
            const plugin = createTypescriptPlugin({ server: {} }, '/project');
            const ctx = makeCtx('/project');
            const root = opRoot([opRoute('/users', [opOperation('post', { request: opRequest('CreateUser') })])], '/project/contracts/users.ck');
            await plugin.generateTargets!(inputs([root]), ctx);
            const content = [...ctx.emitted.values()][0]!;
            expect(content).toContain('parseAndValidate');
        });

        it('includes uuid param validation', async () => {
            const plugin = createTypescriptPlugin({ server: {} }, '/project');
            const ctx = makeCtx('/project');
            const root = opRoot([opRoute('/users/{id}', [opOperation('get')], [opParam('id', scalarType('uuid'))])], '/project/contracts/users.ck');
            await plugin.generateTargets!(inputs([root]), ctx);
            const content = [...ctx.emitted.values()][0]!;
            expect(content).toContain('parseAndValidate');
        });

        it('includes response type reference when response has model ref', async () => {
            const plugin = createTypescriptPlugin({ server: {} }, '/project');
            const ctx = makeCtx('/project');
            const root = opRoot(
                [opRoute('/users', [opOperation('get', { responses: [opResponse(200, 'User', 'application/json')] })])],
                '/project/contracts/users.ck',
            );
            await plugin.generateTargets!(inputs([root]), ctx);
            const content = [...ctx.emitted.values()][0]!;
            expect(content).toContain('User');
        });
    });

    describe('framework', () => {
        it('emits a Koa router when no framework is configured', async () => {
            const plugin = createTypescriptPlugin({ server: {} }, '/project');
            const ctx = makeCtx('/project');
            await plugin.generateTargets!(inputs(), ctx);
            const [content] = [...ctx.emitted.values()];
            expect(content).toContain("from '@maroonedsoftware/koa'");
        });

        it('emits byte-identical output when koa is named explicitly', async () => {
            const runWith = async (server: Record<string, unknown>) => {
                const ctx = makeCtx('/project');
                await createTypescriptPlugin({ server }, '/project').generateTargets!(inputs(), ctx);
                return [...ctx.emitted.values()].join('\n');
            };
            expect(await runWith({ framework: 'koa' })).toEqual(await runWith({}));
        });

        it('rejects a framework that has no adapter', async () => {
            const plugin = createTypescriptPlugin({ server: { framework: 'express' as never } }, '/project');
            await expect(plugin.generateTargets!(inputs(), makeCtx('/project'))).rejects.toThrow(
                /server\.framework 'express' is not supported — expected one of: koa/,
            );
        });

        it('rejects the unknown framework before any other config complaint', async () => {
            // Both rules are broken here; the framework is the one reported, since a router for a
            // framework that does not exist cannot be generated whatever the other settings say.
            const plugin = createTypescriptPlugin({ server: { framework: 'express' as never, validateResponses: true } }, '/project');
            await expect(plugin.generateTargets!(inputs(), makeCtx('/project'))).rejects.toThrow(/server\.framework/);
        });

        it('renders mcp.router.ts for the configured framework', async () => {
            const plugin = createTypescriptPlugin({ server: { framework: 'koa' }, mcp: {} }, '/project');
            const ctx = makeCtx('/project');
            await plugin.generateTargets!(mcpInputs(), ctx);
            const router = [...ctx.emitted.entries()].find(([p]) => p.endsWith('mcp.router.ts'))?.[1];
            expect(router).toContain("from '@maroonedsoftware/koa'");
        });

        it('still emits a Koa mcp.router.ts when there is no server sub-config', async () => {
            const plugin = createTypescriptPlugin({ mcp: {} }, '/project');
            const ctx = makeCtx('/project');
            await plugin.generateTargets!(mcpInputs(), ctx);
            const router = [...ctx.emitted.entries()].find(([p]) => p.endsWith('mcp.router.ts'))?.[1];
            expect(router).toContain("from '@maroonedsoftware/koa'");
        });
    });

    describe('bigint responses', () => {
        // The bigint sits two models down, in a different .ck file from the operation, so only the
        // cross-file transitive set can tell the router that `Statement` needs the replacer.
        const contractRoots = [
            contractRoot([model('Ledger', [field('total', scalarType('bigint'))])], '/project/contracts/ledger.ck'),
            contractRoot(
                [model('Statement', [field('ledger', refType('Ledger'))]), model('Note', [field('text', scalarType('string'))])],
                '/project/contracts/statement.ck',
            ),
        ];
        const render = async (responseType: string) => {
            const root = opRoot(
                [opRoute('/statements', [opOperation('get', { responses: [opResponse(200, responseType, 'application/json')] })])],
                '/project/contracts/statements.ck',
            );
            const ctx = makeCtx('/project');
            await createTypescriptPlugin({ server: {} }, '/project').generateTargets!(inputs([root], contractRoots as any), ctx);
            return [...ctx.emitted.entries()].find(([p]) => p.endsWith('.router.ts'))?.[1] ?? '';
        };

        it('writes a body reaching a bigint in another file through bigIntReplacer', async () => {
            const router = await render('Statement');
            expect(router).toContain('ctx.body = JSON.stringify(result, bigIntReplacer);');
            expect(router).toContain("import { bigIntReplacer } from '@maroonedsoftware/utilities';");
        });

        it('leaves a body with no bigint below it alone', async () => {
            const router = await render('Note');
            expect(router).toContain('ctx.body = result;');
            expect(router).not.toContain('bigIntReplacer');
        });
    });

    describe('mcp.security', () => {
        const renderRouter = async (mcp: Record<string, unknown>, mcpRoots = mcpInputs()) => {
            const ctx = makeCtx('/project');
            await createTypescriptPlugin({ mcp }, '/project').generateTargets!(mcpRoots, ctx);
            return [...ctx.emitted.entries()].find(([p]) => p.endsWith('mcp.router.ts'))?.[1] ?? '';
        };

        it('guards the mount with a session check when the exposed tools all declare one', async () => {
            expect(await renderRouter({})).toContain('requirePolicy({ policy: false })');
        });

        it('leaves the mount open when an exposed tool is public', async () => {
            const open = inputs([
                opRoot(
                    [opRoute('/users', [opOperation('get', { mcp: true, security: SECURITY_NONE, responses: [opResponse(204)] })])],
                    '/project/contracts/users.ck',
                ),
            ]);
            expect(await renderRouter({}, open)).not.toContain('requirePolicy');
        });

        it('takes the configured policy over what the tools imply', async () => {
            expect(await renderRouter({ security: { policy: 'auth.session.assurance.level' } })).toContain(
                "requirePolicy({ policy: 'auth.session.assurance.level' })",
            );
        });

        it('accepts the none sentinel', async () => {
            expect(await renderRouter({ security: 'none' })).not.toContain('requirePolicy');
        });

        it('rejects a malformed security value', async () => {
            const plugin = createTypescriptPlugin({ mcp: { security: { policy: 7 } as never } }, '/project');
            await expect(plugin.generateTargets!(mcpInputs(), makeCtx('/project'))).rejects.toThrow(
                /mcp\.security must be 'none', or an object whose 'policy' is a policy name or false/,
            );
        });

        it('rejects a bare string that is not the none sentinel', async () => {
            const plugin = createTypescriptPlugin({ mcp: { security: 'admin' as never } }, '/project');
            await expect(plugin.generateTargets!(mcpInputs(), makeCtx('/project'))).rejects.toThrow(/mcp\.security must be 'none'/);
        });
    });

    describe('validateResponses', () => {
        const userRoot = () =>
            opRoot(
                [opRoute('/users', [opOperation('get', { responses: [opResponse(200, 'User', 'application/json')] })])],
                '/project/contracts/users.ck',
            );

        it('throws when validateResponses is set without zod', async () => {
            const plugin = createTypescriptPlugin({ server: { validateResponses: true } }, '/project');
            await expect(plugin.generateTargets!(inputs(), makeCtx('/project'))).rejects.toThrow(/validateResponses requires server\.zod/);
        });

        it('accepts validateResponses alongside zod', async () => {
            const plugin = createTypescriptPlugin({ server: { zod: true, validateResponses: true } }, '/project');
            await expect(plugin.generateTargets!(inputs(), makeCtx('/project'))).resolves.toBeUndefined();
        });

        it('threads validateResponses into the generated router', async () => {
            const plugin = createTypescriptPlugin({ server: { zod: true, validateResponses: true } }, '/project');
            const ctx = makeCtx('/project');
            await plugin.generateTargets!(inputs([userRoot()]), ctx);
            const router = [...ctx.emitted.entries()].find(([p]) => p.endsWith('.router.ts'))![1];
            expect(router).toContain('ctx.body = await parseAndValidate(result, User, 500);');
        });

        it('leaves routers unvalidated without the flag', async () => {
            const plugin = createTypescriptPlugin({ server: { zod: true } }, '/project');
            const ctx = makeCtx('/project');
            await plugin.generateTargets!(inputs([userRoot()]), ctx);
            const router = [...ctx.emitted.entries()].find(([p]) => p.endsWith('.router.ts'))![1];
            expect(router).toContain('ctx.body = result;');
        });

        // The set is derived from the contract roots, not handed in via `inputs`, so a
        // `format(input=...)` model reaches the router codegen and suppresses its validation.
        it('derives modelsWithTransform from the contract roots', async () => {
            const plugin = createTypescriptPlugin({ server: { zod: true, validateResponses: true } }, '/project');
            const ctx = makeCtx('/project');
            const contracts = [
                contractRoot([model('User', [field('id', scalarType('uuid'))], { inputCase: 'snake' })], '/project/contracts/users.ck'),
            ];
            await plugin.generateTargets!({ ...inputs([userRoot()]), contractRoots: contracts } as never, ctx);
            const router = [...ctx.emitted.entries()].find(([p]) => p.endsWith('.router.ts'))![1];
            expect(router).toContain('ctx.body = result;');
            expect(router).not.toContain('parseAndValidate(result');
        });
    });

    describe('default plugin export', () => {
        it('plugin has name "typescript"', async () => {
            const { default: plugin } = await import('../src/index.js');
            expect(plugin.name).toBe('typescript');
        });

        it('plugin reads server config from ctx.options.server', async () => {
            const { default: plugin } = await import('../src/index.js');
            const ctx = makeCtx('/project', { server: { output: { routes: 'src/routes/{filename}.router.ts' } } });
            await plugin.generateTargets!(inputs(), ctx);
            expect([...ctx.emitted.keys()].some(p => p.endsWith('users.router.ts'))).toBe(true);
        });
    });
});

// ─── SDK pipeline: area / subarea grouping ─────────────────────────────────

describe('createTypescriptPlugin (sdk) — area / subarea grouping', () => {
    function findEmitted(emitted: Map<string, string>, suffix: string): string | undefined {
        for (const [path, content] of emitted) {
            if (path.endsWith(suffix)) return content;
        }
        return undefined;
    }

    it('emits a leaf <Area><Subarea>Client and a separate <Area>Client wrapper file', async () => {
        const plugin = createTypescriptPlugin({ sdk: { output: { sdk: 'sdk.ts', clients: '{area}/{subarea}.client.ts' } } }, '/project');
        const ctx = makeCtx('/project');
        const root = opRoot(
            [opRoute('/identity/invitations', [opOperation('post', { sdk: 'createInvitation', responses: [opResponse(201)] })])],
            '/project/contracts/identity-invitations.ck',
            { area: 'identity', subarea: 'invitations' },
        );
        await plugin.generateTargets!(inputs([root]), ctx);

        // Leaf client emitted at the {area}/{subarea}.client.ts path
        const leaf = findEmitted(ctx.emitted, 'identity/invitations.client.ts');
        expect(leaf).toBeDefined();
        expect(leaf!).toContain('export class IdentityInvitationsClient');
        expect(leaf!).toContain('async createInvitation');

        // Separate <area>.client.ts holds the IdentityClient wrapper
        const areaClient = findEmitted(ctx.emitted, 'identity/identity.client.ts');
        expect(areaClient).toBeDefined();
        expect(areaClient!).toContain('export class IdentityClient {');
        expect(areaClient!).toContain('readonly invitations: IdentityInvitationsClient');
        expect(areaClient!).toContain('this.invitations = new IdentityInvitationsClient(fetch)');

        // sdk.ts just imports + wires the area client onto Sdk
        const sdk = findEmitted(ctx.emitted, '/sdk.ts');
        expect(sdk).toBeDefined();
        expect(sdk!).toContain("import { IdentityClient } from './identity/identity.client.js'");
        expect(sdk!).toContain('export class Sdk {');
        expect(sdk!).toContain('readonly identity: IdentityClient');
        expect(sdk!).toContain('this.identity = new IdentityClient(sdkFetch)');
        // The class declaration itself is no longer in sdk.ts.
        expect(sdk!).not.toContain('class IdentityClient {');
    });

    it('emits a synthesized <area>.client.ts for area-level (no-subarea) inputs instead of inlining into sdk.ts', async () => {
        const plugin = createTypescriptPlugin({ sdk: { output: { sdk: 'sdk.ts', clients: '{area}/{filename}.client.ts' } } }, '/project');
        const ctx = makeCtx('/project');
        const root = opRoot(
            [opRoute('/me', [opOperation('get', { sdk: 'getCurrentUser', responses: [opResponse(200)] })])],
            '/project/contracts/identity-me.ck',
            { area: 'identity' },
        );
        await plugin.generateTargets!(inputs([root]), ctx);

        // The contributing file does NOT get its own *.client.ts (per the previous design).
        for (const path of ctx.emitted.keys()) {
            expect(path).not.toMatch(/identity[/-]me\.client\.ts$/);
        }

        // The area client lives in <area>/<area>.client.ts and holds the merged methods.
        const areaClient = findEmitted(ctx.emitted, 'identity/identity.client.ts');
        expect(areaClient).toBeDefined();
        expect(areaClient!).toContain('export class IdentityClient {');
        expect(areaClient!).toContain('async getCurrentUser');

        // sdk.ts just imports it.
        const sdk = findEmitted(ctx.emitted, '/sdk.ts');
        expect(sdk!).toContain("import { IdentityClient } from './identity/identity.client.js'");
        expect(sdk!).not.toContain('class IdentityClient {');
    });

    it('mixes area-level inline methods with subarea property wiring on the same <area>.client.ts', async () => {
        const plugin = createTypescriptPlugin({ sdk: { output: { sdk: 'sdk.ts', clients: '{area}/{filename}.client.ts' } } }, '/project');
        const ctx = makeCtx('/project');
        const me = opRoot(
            [opRoute('/me', [opOperation('get', { sdk: 'getCurrentUser', responses: [opResponse(200)] })])],
            '/project/contracts/identity-me.ck',
            { area: 'identity' },
        );
        const invitations = opRoot(
            [opRoute('/identity/invitations', [opOperation('post', { sdk: 'createInvitation', responses: [opResponse(201)] })])],
            '/project/contracts/identity-invitations.ck',
            { area: 'identity', subarea: 'invitations' },
        );
        await plugin.generateTargets!(inputs([me, invitations]), ctx);

        const areaClient = findEmitted(ctx.emitted, 'identity/identity.client.ts')!;
        expect(areaClient).toContain('export class IdentityClient {');
        expect(areaClient).toContain('readonly invitations: IdentityInvitationsClient');
        expect(areaClient).toContain('async getCurrentUser');
    });

    it('preserves legacy flat wiring for files with no area', async () => {
        const plugin = createTypescriptPlugin({ sdk: { output: { sdk: 'sdk.ts', clients: '{filename}.client.ts' } } }, '/project');
        const ctx = makeCtx('/project');
        const root = opRoot(
            [opRoute('/webhooks', [opOperation('post', { sdk: 'sendWebhook', responses: [opResponse(202)] })])],
            '/project/contracts/webhooks.ck',
        );
        await plugin.generateTargets!(inputs([root]), ctx);

        const sdk = findEmitted(ctx.emitted, '/sdk.ts')!;
        // No <Area>Client wrapper; flat property on Sdk
        expect(sdk).toContain('export class Sdk {');
        expect(sdk).toContain('readonly webhooks: WebhooksClient');
        expect(sdk).toContain('this.webhooks = new WebhooksClient(sdkFetch)');
        expect(sdk).not.toMatch(/class \w+Client \{/m);
    });
});

describe('createTypescriptPlugin (sdk) — scaffold', () => {
    // ctx variant that records the ifAbsent flag passed to emitFile.
    function makeScaffoldCtx(rootDir = '/project', options: Record<string, unknown> = {}): PluginContext & {
        emitted: Map<string, { content: string; ifAbsent?: boolean }>;
    } {
        const emitted = new Map<string, { content: string; ifAbsent?: boolean }>();
        return {
            rootDir,
            options,
            cacheEnabled: true,
            cacheDir: `${rootDir}/.contractkit/cache`,
            emitFile: (outPath: string, content: string, opts?: { ifAbsent?: boolean }) => {
                emitted.set(outPath, { content, ifAbsent: opts?.ifAbsent });
            },
            emitted,
        };
    }

    function find(emitted: Map<string, { content: string; ifAbsent?: boolean }>, suffix: string) {
        for (const [path, value] of emitted) if (path.endsWith(suffix)) return { path, ...value };
        return undefined;
    }

    function eventInputs() {
        // An op that responds with the Event model (has a datetime field) so the type
        // is publicly reachable and surfaces into the SDK.
        const root = opRoot(
            [opRoute('/events', [opOperation('get', { sdk: 'getEvent', responses: [opResponse(200, 'Event', 'application/json')] })])],
            '/project/contracts/events.ck',
        );
        return {
            contractRoots: [contractRoot([model('Event', [field('id', scalarType('uuid')), field('at', scalarType('datetime'))])], '/project/contracts/events.ck')],
            opRoots: [root],
            modelOutPaths: new Map<string, string>(),
            modelsWithInput: new Set<string>(),
            modelsWithOutput: new Set<string>(),
        };
    }

    it('does not emit scaffold files unless scaffold is enabled', async () => {
        const plugin = createTypescriptPlugin(
            { sdk: { baseDir: 'packages/sdk', output: { sdk: 'src/sdk.ts', clients: 'src/{filename}.client.ts', types: 'src/types/{filename}.ts' } } },
            '/project',
        );
        const ctx = makeScaffoldCtx();
        await plugin.generateTargets!(eventInputs(), ctx);
        expect(find(ctx.emitted, 'package.json')).toBeUndefined();
        expect(find(ctx.emitted, 'tsconfig.json')).toBeUndefined();
    });

    it('emits package.json and tsconfig.json at the SDK baseDir as ifAbsent files', async () => {
        const plugin = createTypescriptPlugin(
            {
                sdk: {
                    baseDir: 'packages/sdk',
                    name: 'my-sdk',
                    zod: true,
                    scaffold: true,
                    output: { sdk: 'src/sdk.ts', clients: 'src/{filename}.client.ts', types: 'src/types/{filename}.ts' },
                },
            },
            '/project',
        );
        const ctx = makeScaffoldCtx();
        await plugin.generateTargets!(eventInputs(), ctx);

        const pkg = find(ctx.emitted, 'packages/sdk/package.json');
        const tsconfig = find(ctx.emitted, 'packages/sdk/tsconfig.json');
        expect(pkg).toBeDefined();
        expect(tsconfig).toBeDefined();
        // Both are write-once scaffold files.
        expect(pkg!.ifAbsent).toBe(true);
        expect(tsconfig!.ifAbsent).toBe(true);
        // Name carried from sdk.name; zod (enabled) and luxon (datetime field) detected.
        const parsed = JSON.parse(pkg!.content);
        expect(parsed.name).toBe('my-sdk');
        expect(parsed.dependencies.zod).toBeDefined();
        expect(parsed.dependencies.luxon).toBeDefined();
    });

    it('omits luxon when no covered model uses a date/time scalar', async () => {
        const root = opRoot(
            [opRoute('/things', [opOperation('get', { sdk: 'getThing', responses: [opResponse(200, 'Thing', 'application/json')] })])],
            '/project/contracts/things.ck',
        );
        const plugin = createTypescriptPlugin(
            { sdk: { baseDir: 'packages/sdk', scaffold: true, output: { sdk: 'src/sdk.ts', clients: 'src/{filename}.client.ts', types: 'src/types/{filename}.ts' } } },
            '/project',
        );
        const ctx = makeScaffoldCtx();
        await plugin.generateTargets!(
            {
                contractRoots: [contractRoot([model('Thing', [field('id', scalarType('uuid'))])], '/project/contracts/things.ck')],
                opRoots: [root],
                modelOutPaths: new Map<string, string>(),
                modelsWithInput: new Set<string>(),
                modelsWithOutput: new Set<string>(),
            },
            ctx,
        );
        const pkg = JSON.parse(find(ctx.emitted, 'packages/sdk/package.json')!.content);
        expect(pkg.dependencies?.luxon).toBeUndefined();
        // zod also absent (zod not enabled) → no dependencies block at all.
        expect(pkg.dependencies).toBeUndefined();
    });

    /**
     * Scaffold an SDK whose only model has no temporal or decimal field, so any luxon or
     * decimal.js dependency has to come from the operations. Returns every emitted client file
     * joined, and the parsed package.json.
     */
    async function scaffoldWith(ops: ReturnType<typeof opOperation>[], opts: { includeInternal?: boolean; meta?: Record<string, string> } = {}) {
        const plugin = createTypescriptPlugin(
            {
                sdk: {
                    baseDir: 'packages/sdk',
                    scaffold: true,
                    includeInternal: opts.includeInternal,
                    output: { sdk: 'src/sdk.ts', clients: 'src/{filename}.client.ts', types: 'src/types/{filename}.ts' },
                },
            },
            '/project',
        );
        const ctx = makeScaffoldCtx();
        await plugin.generateTargets!(
            {
                contractRoots: [contractRoot([model('Thing', [field('id', scalarType('uuid'))])], '/project/contracts/things.ck')],
                opRoots: [opRoot([opRoute('/things', ops)], '/project/contracts/things.ck', opts.meta)],
                modelOutPaths: new Map<string, string>(),
                modelsWithInput: new Set<string>(),
                modelsWithOutput: new Set<string>(),
            },
            ctx,
        );
        const clients = [...ctx.emitted].filter(([path]) => path.endsWith('.client.ts')).map(([, v]) => v.content);
        return { client: clients.join('\n'), pkg: JSON.parse(find(ctx.emitted, 'packages/sdk/package.json')!.content) };
    }

    it('adds luxon when the only temporal scalar is an operation query param', async () => {
        const { client, pkg } = await scaffoldWith([
            opOperation('get', { sdk: 'listThings', query: [opParam('since', scalarType('date'))], responses: [opResponse(200, 'Thing')] }),
        ]);
        // The client imports luxon for the param, so the package has to declare it.
        expect(client).toContain("from 'luxon';");
        expect(pkg.dependencies.luxon).toBeDefined();
        expect(pkg.devDependencies['@types/luxon']).toBeDefined();
        expect(pkg.dependencies['decimal.js']).toBeUndefined();
    });

    it('adds decimal.js when the only decimal is in an inline response body', async () => {
        const { client, pkg } = await scaffoldWith([
            opOperation('get', { sdk: 'getTotal', responses: [opResponse(200, inlineObjectType([field('total', scalarType('decimal'))]))] }),
        ]);
        expect(client).toContain("from 'decimal.js';");
        expect(pkg.dependencies['decimal.js']).toBeDefined();
        expect(pkg.dependencies.luxon).toBeUndefined();
    });

    it('adds luxon for a temporal request header', async () => {
        const { client, pkg } = await scaffoldWith([
            opOperation('get', { sdk: 'getThing', headers: [opParam('x-as-of', scalarType('datetime'))], responses: [opResponse(200, 'Thing')] }),
        ]);
        expect(client).toContain("from 'luxon';");
        expect(pkg.dependencies.luxon).toBeDefined();
    });

    it('adds luxon for a duration in an inline request body', async () => {
        const { client, pkg } = await scaffoldWith([
            opOperation('post', {
                sdk: 'schedule',
                request: opRequest(inlineObjectType([field('every', scalarType('duration'))])),
                responses: [opResponse(204)],
            }),
        ]);
        expect(client).toContain("import { Duration } from 'luxon';");
        expect(pkg.dependencies.luxon).toBeDefined();
    });

    it('adds luxon for an operation in an area client, not only a top-level one', async () => {
        // An `area` with no `subarea` inlines the op's methods into `<area>.client.ts`, a
        // different bucket from the top-level clients the other cases exercise.
        const { client, pkg } = await scaffoldWith(
            [opOperation('get', { sdk: 'listThings', query: [opParam('since', scalarType('time'))], responses: [opResponse(200, 'Thing')] })],
            { meta: { area: 'catalog' } },
        );
        expect(client).toContain("from 'luxon';");
        expect(pkg.dependencies.luxon).toBeDefined();
    });

    it('adds no luxon for an interval op param, which a client types as a string', async () => {
        const { client, pkg } = await scaffoldWith([
            opOperation('get', { sdk: 'listThings', query: [opParam('span', scalarType('interval'))], responses: [opResponse(200, 'Thing')] }),
        ]);
        expect(client).not.toContain('luxon');
        expect(pkg.dependencies?.luxon).toBeUndefined();
    });

    it('ignores an internal operation the SDK does not emit, unless includeInternal is set', async () => {
        const ops = () => [
            opOperation('get', { sdk: 'getThing', responses: [opResponse(200, 'Thing')] }),
            opOperation('post', {
                sdk: 'sync',
                modifiers: ['internal'],
                query: [opParam('since', scalarType('datetime'))],
                responses: [opResponse(204)],
            }),
        ];
        const hidden = await scaffoldWith(ops());
        expect(hidden.pkg.dependencies?.luxon).toBeUndefined();
        const shown = await scaffoldWith(ops(), { includeInternal: true });
        expect(shown.pkg.dependencies.luxon).toBeDefined();
    });
});

// ─── Output path template variables ───────────────────────────────────────

describe('unresolved output path template variables', () => {
    it('warns and names the key when a template variable has no value', async () => {
        const plugin = createTypescriptPlugin({ server: { output: { routes: '{area}/{filename}.router.ts' } } }, '/project');
        const ctx = makeCtx('/project');
        // The .ck file declares no `options { keys { area } }`, so `{area}` has no value.
        await plugin.generateTargets!(inputs(), ctx);

        expect(ctx.warnings).toHaveLength(1);
        expect(ctx.warnings[0]).toContain('{area}');
        expect(ctx.warnings[0]).toContain('users.router.ts');
        expect(ctx.warnings[0]).toContain('options { keys { area');
    });

    it('still emits the file, since visibility is the point and not refusal', async () => {
        // Throwing would be worse than a literal directory: cli.ts catches and continues to the
        // next plugin, so one bad template would cost this plugin its entire output.
        const plugin = createTypescriptPlugin({ server: { output: { routes: '{area}/{filename}.router.ts' } } }, '/project');
        const ctx = makeCtx('/project');
        await plugin.generateTargets!(inputs(), ctx);

        expect([...ctx.emitted.keys()].some(p => p.includes('{area}'))).toBe(true);
    });

    it('stays quiet when every variable resolves', async () => {
        const plugin = createTypescriptPlugin({ server: { output: { routes: '{filename}.router.ts' } } }, '/project');
        const ctx = makeCtx('/project');
        await plugin.generateTargets!(inputs(), ctx);

        expect(ctx.warnings).toEqual([]);
    });
});

describe('createTypescriptPlugin — format() across files', () => {
    /** A context whose emits land on disk, so the incremental cache sees real files between runs. */
    function diskCtx(rootDir: string): PluginContext & { emitted: Map<string, string> } {
        const emitted = new Map<string, string>();
        return {
            rootDir,
            options: {},
            cacheEnabled: true,
            cacheDir: join(rootDir, '.contractkit/cache'),
            emitFile: (outPath: string, content: string) => {
                mkdirSync(dirname(outPath), { recursive: true });
                writeFileSync(outPath, content, 'utf-8');
                emitted.set(outPath, content);
            },
            emitted,
        };
    }

    function contracts(rootDir: string, baseFields: string[]) {
        const base = contractRoot(
            [
                model(
                    'Base',
                    baseFields.map(n => field(n, scalarType('string'))),
                    { loc: { file: join(rootDir, 'contracts/base.ck'), line: 1 } },
                ),
            ],
            join(rootDir, 'contracts/base.ck'),
        );
        const child = contractRoot(
            [
                model('Child', [field('childField', scalarType('string'))], {
                    bases: ['Base'],
                    inputCase: 'snake',
                    loc: { file: join(rootDir, 'contracts/child.ck'), line: 1 },
                }),
            ],
            join(rootDir, 'contracts/child.ck'),
        );
        return { contractRoots: [base, child], opRoots: [], modelsWithInput: new Set<string>(), modelsWithOutput: new Set<string>() };
    }

    it("flattens a base from another .ck file, and re-emits the child when that base's fields change", async () => {
        const rootDir = mkdtempSync(join(tmpdir(), 'ck-format-'));
        const plugin = createTypescriptPlugin({ server: { zod: true, output: { types: 'types/{filename}.ts' } } }, rootDir);
        const childPath = join(rootDir, 'types/child.ts');

        const first = diskCtx(rootDir);
        await plugin.generateTargets!(contracts(rootDir, ['baseField']), first);
        expect(first.emitted.get(childPath)).toContain('base_field: z.string(),');

        // Only base.ck changed. child.ck's own AST did not, but its schema carries Base's fields.
        const second = diskCtx(rootDir);
        await plugin.generateTargets!(contracts(rootDir, ['baseField', 'addedField']), second);
        expect(second.emitted.get(childPath)).toContain('added_field: z.string(),');
    });

    it('re-emits a router when its query model in another .ck file gains format()', async () => {
        const rootDir = mkdtempSync(join(tmpdir(), 'ck-format-'));
        const plugin = createTypescriptPlugin({ server: { zod: true, output: { types: 'types/{filename}.ts' } } }, rootDir);
        // Filter already carries a transform, through Owner, so gaining its own format() changes
        // neither the transform set nor its fields: only whether its schema is a pipe.
        const run = (filterCase?: 'snake') => ({
            contractRoots: [
                contractRoot(
                    [
                        model('Owner', [field('ownerId', scalarType('string'))], { inputCase: 'snake' }),
                        model('Filter', [field('owner', refType('Owner'), { optional: true })], { inputCase: filterCase }),
                    ],
                    join(rootDir, 'contracts/filters.ck'),
                ),
            ],
            opRoots: [opRoot([opRoute('/reports', [opOperation('get', { query: 'Filter' })])], join(rootDir, 'contracts/reports.ck'))],
            modelOutPaths: new Map<string, string>(),
            modelsWithInput: new Set<string>(),
            modelsWithOutput: new Set<string>(),
        });
        const router = (ctx: { emitted: Map<string, string> }) => [...ctx.emitted.entries()].find(([p]) => p.endsWith('.router.ts'))?.[1];

        const first = diskCtx(rootDir);
        await plugin.generateTargets!(run(), first);
        expect(router(first)).toContain('parseAndValidate(ctx.query, Filter.strict())');

        const second = diskCtx(rootDir);
        await plugin.generateTargets!(run('snake'), second);
        expect(router(second)).toContain('parseAndValidate(ctx.query, Filter.in.strict().pipe(Filter.out))');
    });

    // An intersection names each key of a format() member in its transform, so a member in another
    // .ck file gaining a field changes the router and the schema file with no change to their own AST.
    it('re-emits a router and a schema file whose intersection holds a format() model from another .ck file that gains a field', async () => {
        const rootDir = mkdtempSync(join(tmpdir(), 'ck-format-'));
        const plugin = createTypescriptPlugin({ server: { zod: true, output: { types: 'types/{filename}.ts' } } }, rootDir);
        const withQ = { kind: 'intersection' as const, members: [refType('Filter'), inlineObjectType([field('q', scalarType('string'))])] };
        const run = (filterFields: string[]) => ({
            contractRoots: [
                contractRoot(
                    [
                        model(
                            'Filter',
                            filterFields.map(n => field(n, scalarType('string'), { optional: true })),
                            { inputCase: 'snake' },
                        ),
                    ],
                    join(rootDir, 'contracts/filters.ck'),
                ),
                contractRoot([model('Saved', [field('filter', withQ)])], join(rootDir, 'contracts/saved.ck')),
            ],
            // A request body: no param block, so neither of the router's param-model inputs sees Filter.
            opRoots: [
                opRoot(
                    [opRoute('/reports', [opOperation('post', { request: opRequest(withQ), responses: [opResponse(204)] })])],
                    join(rootDir, 'contracts/reports.ck'),
                ),
            ],
            modelOutPaths: new Map<string, string>(),
            modelsWithInput: new Set<string>(),
            modelsWithOutput: new Set<string>(),
        });
        const emitted = (ctx: { emitted: Map<string, string> }, suffix: string) => [...ctx.emitted.entries()].find(([p]) => p.endsWith(suffix))?.[1];

        const first = diskCtx(rootDir);
        await plugin.generateTargets!(run(['fromDate']), first);
        expect(emitted(first, '.router.ts')).toContain('...Filter.out.parse({ from_date: _0 }),');
        expect(emitted(first, 'types/saved.ts')).toContain('...Filter.out.parse({ from_date: _0 }),');

        const second = diskCtx(rootDir);
        await plugin.generateTargets!(run(['fromDate', 'toDate']), second);
        expect(emitted(second, '.router.ts')).toContain('...Filter.out.parse({ from_date: _0, to_date: _1 }),');
        expect(emitted(second, 'types/saved.ts')).toContain('...Filter.out.parse({ from_date: _0, to_date: _1 }),');
    });

    it('re-emits an MCP tools file whose args intersect a format() model from another .ck file that gains a field', async () => {
        const rootDir = mkdtempSync(join(tmpdir(), 'ck-format-'));
        const plugin = createTypescriptPlugin({ server: { zod: true, output: { types: 'types/{filename}.ts' } }, mcp: {} }, rootDir);
        const withQ = { kind: 'intersection' as const, members: [refType('Filter'), inlineObjectType([field('q', scalarType('string'))])] };
        const run = (filterFields: string[]) => ({
            contractRoots: [
                contractRoot(
                    [
                        model(
                            'Filter',
                            filterFields.map(n => field(n, scalarType('string'), { optional: true })),
                            { inputCase: 'snake' },
                        ),
                    ],
                    join(rootDir, 'contracts/filters.ck'),
                ),
            ],
            opRoots: [
                opRoot(
                    [opRoute('/reports', [opOperation('post', { mcp: true, request: opRequest(withQ), responses: [opResponse(204)] })])],
                    join(rootDir, 'contracts/reports.ck'),
                ),
            ],
            modelOutPaths: new Map<string, string>(),
            modelsWithInput: new Set<string>(),
            modelsWithOutput: new Set<string>(),
        });
        const tools = (ctx: { emitted: Map<string, string> }) => [...ctx.emitted.entries()].find(([p]) => p.endsWith('.mcp.ts'))?.[1];

        const first = diskCtx(rootDir);
        await plugin.generateTargets!(run(['fromDate']), first);
        expect(tools(first)).toContain('...Filter.out.parse({ from_date: _0 }),');

        const second = diskCtx(rootDir);
        await plugin.generateTargets!(run(['fromDate', 'toDate']), second);
        expect(tools(second)).toContain('...Filter.out.parse({ from_date: _0, to_date: _1 }),');
    });

    it('re-emits an MCP tools file when its result model in another .ck file gains format()', async () => {
        const rootDir = mkdtempSync(join(tmpdir(), 'ck-format-'));
        const plugin = createTypescriptPlugin({ server: { zod: true, output: { types: 'types/{filename}.ts' } }, mcp: {} }, rootDir);
        const run = (reportCase?: 'snake') => ({
            contractRoots: [
                contractRoot(
                    [model('Report', [field('fromDate', scalarType('string'))], { inputCase: reportCase })],
                    join(rootDir, 'contracts/report.ck'),
                ),
            ],
            opRoots: [
                opRoot(
                    [opRoute('/reports', [opOperation('get', { mcp: true, responses: [opResponse(200, 'Report', 'application/json')] })])],
                    join(rootDir, 'contracts/reports.ck'),
                ),
            ],
            modelOutPaths: new Map<string, string>(),
            modelsWithInput: new Set<string>(),
            modelsWithOutput: new Set<string>(),
        });
        const tools = (ctx: { emitted: Map<string, string> }) => [...ctx.emitted.entries()].find(([p]) => p.endsWith('.mcp.ts'))?.[1];

        const first = diskCtx(rootDir);
        await plugin.generateTargets!(run(), first);
        expect(tools(first)).toContain('outputSchema: z.toJSONSchema(Report,');

        const second = diskCtx(rootDir);
        await plugin.generateTargets!(run('snake'), second);
        expect(tools(second)).toBeDefined();
        expect(tools(second)).not.toContain('outputSchema:');
    });
});

describe('createTypescriptPlugin: a format() model as query, headers or params', () => {
    // A format() model's schema is `z.strictObject({...}).transform(...)`, a pipe with no `.strict()`,
    // so the router applies the block's mode to the object inside it and pipes back through `.out`.
    it('validates the query of the reported contract through the pipe', async () => {
        const { router } = await buildReports(`
contract format(input=snake) SnakeFilter: { fromDate?: date }

operation /reports/snake: {
    get: {
        sdk: snakeReports
        service: ReportService.snake
        query: SnakeFilter
        response: { 204: }
    }
}
`);
        expect(router).toContain('const query = await parseAndValidate(ctx.query, SnakeFilter.in.strict().pipe(SnakeFilter.out));');
        expect(router).not.toContain('SnakeFilter.strict()');
    });

    it('parses with the block mode at run time: a strict query and params, stripped headers', async () => {
        const { router, schemas } = await buildReports(`
contract format(input=snake) SnakeFilter: { fromDate?: string }
contract format(input=snake) SnakeHeaders: { tenantId: string }
contract format(input=snake) SnakeRef: { reportId: string }

operation /reports/{report_id}: {
    params: SnakeRef
    get: {
        sdk: snakeReport
        service: ReportService.snake
        query: SnakeFilter
        headers: SnakeHeaders
        response: { 204: }
    }
}
`);
        const validator = await routerValidators(router, schemas);

        const query = validator('query');
        expect(query.safeParse({ from_date: '2026-01-01' })).toMatchObject({ success: true, data: { fromDate: '2026-01-01' } });
        expect(query.safeParse({ from_date: '2026-01-01', page: '2' }).success).toBe(false);

        // Every request carries headers the block does not declare; a headers block strips them.
        const headers = validator('headers');
        expect(headers.safeParse({ tenant_id: 't', host: 'example.com', 'user-agent': 'x' })).toMatchObject({
            success: true,
            data: { tenantId: 't' },
        });

        const params = validator('params');
        expect(params.safeParse({ report_id: 'r' })).toMatchObject({ success: true, data: { reportId: 'r' } });
        expect(params.safeParse({ report_id: 'r', other: 'x' }).success).toBe(false);
    });

    // A query string carries a one-element list as `tag_ids=only`, which the framework parses to a
    // string. An inline query array is split on commas; a format() model's now is too.
    it('splits a comma-joined array of a format() query model, on its own and in an intersection', async () => {
        const source = (query: string) => `
contract format(input=snake) TagFilter: { tagIds?: array(string), pageSizes?: array(int) }

operation /reports: {
    get: {
        sdk: listReports
        service: ReportService.list
        query: ${query}
        response: { 204: }
    }
}
`;
        for (const query of ['TagFilter', 'TagFilter & { q?: string }']) {
            const { router, schemas } = await buildReports(source(query));
            const validator = (await routerValidators(router, schemas))('query');
            expect(validator.safeParse({ tag_ids: 'a,b', page_sizes: '1,2' }), query).toEqual({
                success: true,
                data: { tagIds: ['a', 'b'], pageSizes: [1, 2] },
            });
            expect(validator.safeParse({ tag_ids: 'only' }), query).toEqual({ success: true, data: { tagIds: ['only'] } });
            expect(validator.safeParse({ tag_ids: ['a', 'b'] }), query).toEqual({ success: true, data: { tagIds: ['a', 'b'] } });
            expect(validator.safeParse({}), query).toEqual({ success: true, data: {} });
            expect(validator.safeParse({ tagIds: 'a' }).success, query).toBe(false);
        }
    });
});

describe('createTypescriptPlugin: a format() model inside an intersection', () => {
    // `SnakeFilter & { q: string }` is built from SnakeFilter's object and renamed through its `.out`,
    // so a request carries the member's keys as the SDK sends them and the service gets the declared names.
    it('parses a query and headers extended inline, strict and stripped', async () => {
        const { router, schemas } = await buildReports(`
contract format(input=snake) SnakeFilter: { fromDate?: string }
contract format(input=snake) SnakeHeaders: { tenantId: string }

operation /reports: {
    get: {
        sdk: listReports
        service: ReportService.list
        query: SnakeFilter & { q: string }
        headers: SnakeHeaders & { xTrace?: string }
        response: { 204: }
    }
}
`);
        const validator = await routerValidators(router, schemas);

        const query = validator('query');
        expect(query.safeParse({ from_date: '2026-01-01', q: 'x' })).toEqual({ success: true, data: { q: 'x', fromDate: '2026-01-01' } });
        expect(query.safeParse({ q: 'x' })).toEqual({ success: true, data: { q: 'x' } });
        // The member's keys as the service names them are not what a request sends.
        expect(query.safeParse({ fromDate: '2026-01-01', q: 'x' }).success).toBe(false);
        // Strict: an undeclared key is rejected, and the inline member's key is still required.
        expect(query.safeParse({ q: 'x', page: '2' }).success).toBe(false);
        expect(query.safeParse({ from_date: '2026-01-01' }).success).toBe(false);

        const headers = validator('headers');
        expect(headers.safeParse({ tenant_id: 't', xTrace: 'abc', host: 'example.com' })).toEqual({
            success: true,
            data: { xTrace: 'abc', tenantId: 't' },
        });
    });

    it('parses a request body, and a query that references an alias of such an intersection', async () => {
        const { router, schemas } = await buildReports(`
contract format(input=snake) SnakeFilter: { fromDate?: string }
contract Scope: { region: string }
contract Scoped: SnakeFilter & Scope

operation /reports: {
    post: {
        sdk: saveReport
        service: ReportService.save
        query: Scoped
        request: { application/json: Scope & SnakeFilter }
        response: { 204: }
    }
}
`);
        expect(schemas).toContain('export const Scoped = SnakeFilter.in.extend(Scope.shape).transform(');
        const validator = await routerValidators(router, schemas);

        const body = validator('body');
        expect(body.safeParse({ region: 'eu', from_date: '2026-01-01' })).toEqual({ success: true, data: { region: 'eu', fromDate: '2026-01-01' } });
        expect(body.safeParse({ region: 'eu', fromDate: '2026-01-01' }).success).toBe(false);

        const query = validator('query');
        expect(query.safeParse({ region: 'eu', from_date: '2026-01-01' })).toEqual({ success: true, data: { region: 'eu', fromDate: '2026-01-01' } });
        expect(query.safeParse({ region: 'eu', page: '2' }).success).toBe(false);
    });

    // A tool is another way to call the same service method, so its args parse what the router
    // parses and hand the service the same values.
    it('parses the args of an MCP tool as the router parses the request', async () => {
        const { tools, schemas } = await buildReports(`
contract format(input=snake) SnakeFilter: { fromDate?: string }
contract format(input=snake) SnakeHeaders: { tenantId: string }
contract Scope: { region: string }

operation /reports: {
    post: {
        sdk: saveReport
        service: ReportService.save
        mcp: true
        query: SnakeFilter & { q: string }
        headers: SnakeHeaders & { xTrace?: string }
        request: { application/json: Scope & SnakeFilter }
        response: { 204: }
    }
}
`);
        const args = (await toolArgs(tools!, schemas))('SaveReportArgs');
        const call = {
            query: { from_date: '2026-01-01', q: 'x' },
            headers: { tenant_id: 't', xTrace: 'abc' },
            body: { region: 'eu', from_date: '2026-02-01' },
        };
        expect(args.safeParse(call)).toEqual({
            success: true,
            data: {
                query: { q: 'x', fromDate: '2026-01-01' },
                headers: { xTrace: 'abc', tenantId: 't' },
                body: { region: 'eu', fromDate: '2026-02-01' },
            },
        });
        expect(args.safeParse({ ...call, query: { fromDate: '2026-01-01', q: 'x' } }).success).toBe(false);
        expect(args.safeParse({ ...call, body: { region: 'eu', fromDate: '2026-02-01' } }).success).toBe(false);
    });

    // A format() schema is a pipe ending in a transform, which JSON Schema cannot describe, so its
    // output side came out as `{}`: a client was told nothing of the `from_date` its args require.
    it("publishes an MCP tool's args as it parses them, keyed as a request spells them", async () => {
        const { tools, schemas } = await buildReports(`
contract format(input=snake) SnakeFilter: { fromDate?: string }
contract Scope: { region: string, page?: int = 1 }

operation /reports: {
    post: {
        sdk: saveReport
        service: ReportService.save
        mcp: true
        query: SnakeFilter
        request: { application/json: Scope & SnakeFilter }
        response: { 204: }
    }
}
`);
        const inputSchema = await toolInputSchema(tools!, schemas, 'SaveReportArgs');
        // How zod 4.6 spells a nullable string. Earlier versions wrote the equivalent `anyOf`.
        const fromDate = { type: ['string', 'null'] };
        expect(inputSchema).toMatchObject({
            type: 'object',
            properties: {
                query: { type: 'object', properties: { from_date: fromDate }, additionalProperties: false },
                body: {
                    type: 'object',
                    properties: { region: { type: 'string' }, page: { type: 'integer' }, from_date: fromDate },
                    // A field with a default is one the caller may leave out.
                    required: ['region'],
                    additionalProperties: false,
                },
            },
            required: ['body'],
        });
    });

    // A client parses `tools/list` against the MCP schema, which requires every output schema to be
    // `type: 'object'`, so one that is not makes the whole list unreadable.
    it("publishes only an object output schema, leaving a format() model's out", async () => {
        const { tools, schemas } = await buildReports(`
contract format(input=snake) SnakeFilter: { fromDate?: string }
contract Scope: { region: string }
contract Scoped: SnakeFilter & Scope

operation /reports: {
    get: {
        sdk: getFilter
        service: ReportService.filter
        mcp: true
        response: { 200: { application/json: SnakeFilter } }
    }
    post: {
        sdk: getScoped
        service: ReportService.scoped
        mcp: true
        response: { 200: { application/json: Scoped } }
    }
    put: {
        sdk: getScope
        service: ReportService.scope
        mcp: true
        response: { 200: { application/json: Scope } }
    }
}
`);
        const evaluate = await schemaEvaluator(schemas);
        const published = [...tools!.matchAll(/outputSchema: (z\.toJSONSchema\([^\n]*\)) as Tool\['outputSchema'\],/g)].map(
            m => evaluate(m[1]!) as Record<string, unknown>,
        );
        expect(published).toEqual([expect.objectContaining({ type: 'object', required: ['region'] })]);
    });
});

describe('createTypescriptPlugin: date and time response bodies', () => {
    /** Every file the server sub-generator emits for `.ck` sources, keyed by the path under /project. */
    async function serverFiles(sources: Record<string, string>, zod = true): Promise<Map<string, string>> {
        const diag = new DiagnosticCollector();
        const parsed = Object.entries(sources).map(([name, source]) => decomposeCk(parseCk(source, `/project/contracts/${name}.ck`, diag)));
        expect(diag.getAll().filter(d => d.severity === 'error')).toEqual([]);
        const contractRoots = parsed.map(p => p.contract);
        const models = contractRoots.flatMap(r => r.models);
        const ctx = makeCtx('/project');
        await createTypescriptPlugin({ server: { zod, output: { types: 'types/{filename}.ts' } } }, '/project').generateTargets!(
            {
                contractRoots,
                opRoots: parsed.map(p => p.op).filter(op => op.routes.length > 0),
                modelOutPaths: new Map<string, string>(),
                modelsWithInput: computeModelsWithInput(models),
                modelsWithOutput: computeModelsWithOutput(models),
            },
            ctx,
        );
        return new Map([...ctx.emitted].map(([p, c]) => [p.replace('/project/', ''), c]));
    }

    const RELEASE = `
contract Release: {
    version: string
    date: date
    at: time("HH:mm")
    price: decimal
}
`;

    it.each([true, false])('declares a response serializer beside a model with a date (zod: %s)', async zod => {
        const types = (await serverFiles({ releases: RELEASE }, zod)).get('types/releases.ts')!;
        expect(types).toContain('export function serializeRelease(value: Release): unknown {');
        expect(types).toContain(`__o0["date"] = __wireDt(__o0["date"], 'yyyy-MM-dd');`);
        expect(types).toContain(`__o0["at"] = __wireDt(__o0["at"], 'HH:mm');`);
        expect(types).toContain('const __wireDt = ');
        // A server writes decimals through its own global decimal.js config, and revives nothing.
        expect(types).not.toContain('__wireDec');
        expect(types).not.toContain('revive');
    });

    it('takes the Output type of a model format(output=) re-keys, which is what the service returns', async () => {
        const types = (await serverFiles({ reports: 'contract format(output=snake) Report: { runOn: date }' })).get('types/reports.ts')!;
        expect(types).toContain('export function serializeReport(value: ReportOutput): unknown {');
        expect(types).toContain(`__o0["run_on"] = __wireDt(__o0["run_on"], 'yyyy-MM-dd');`);
    });

    it('declares nothing for a model with no date or time', async () => {
        const types = (await serverFiles({ notes: 'contract Note: { text: string, at: datetime }' })).get('types/notes.ts')!;
        expect(types).not.toContain('serialize');
        expect(types).not.toContain('__wireDt');
    });

    it("re-emits a child's types file when a base in another .ck file gains a date", async () => {
        const rootDir = mkdtempSync(join(tmpdir(), 'ck-date-'));
        const plugin = createTypescriptPlugin({ server: { zod: true, output: { types: 'types/{filename}.ts' } } }, rootDir);
        const childPath = join(rootDir, 'types/child.ts');
        const run = (baseType: 'string' | 'date') => ({
            contractRoots: [
                contractRoot([model('Base', [field('on', scalarType(baseType))])], join(rootDir, 'contracts/base.ck')),
                contractRoot([model('Child', [field('label', scalarType('string'))], { bases: ['Base'] })], join(rootDir, 'contracts/child.ck')),
            ],
            opRoots: [],
            modelOutPaths: new Map<string, string>(),
            modelsWithInput: new Set<string>(),
            modelsWithOutput: new Set<string>(),
        });
        const diskCtx = () => {
            const ctx = makeCtx(rootDir);
            const emitted = ctx.emitted;
            ctx.emitFile = (outPath: string, content: string) => {
                mkdirSync(dirname(outPath), { recursive: true });
                writeFileSync(outPath, content, 'utf-8');
                emitted.set(outPath, content);
            };
            return ctx;
        };

        const first = diskCtx();
        await plugin.generateTargets!(run('string'), first);
        expect(first.emitted.get(childPath)).not.toContain('serializeChild');

        // Only base.ck changed. child.ck's own AST did not, but Child now carries a date.
        const second = diskCtx();
        await plugin.generateTargets!(run('date'), second);
        expect(second.emitted.get(childPath)).toContain('export function serializeChild(value: Child): unknown {');
    });
});

describe('createTypescriptPlugin: date and time in MCP tool results', () => {
    const tool = (response: string, extra = '') => `
contract Release: {
    version: string
    date: date
}
contract Note: { text: string }

operation /releases: {
    get: {
        service: ReleaseService.latest
        mcp: true
        ${extra}
        response: {
            ${response}
        }
    }
}
`;

    it("reports a model result through the model's serializer, imported beside its schema", async () => {
        const { tools } = await buildReports(tool('200: { application/json: Release }'));
        expect(tools).toContain('const resultJson = JSON.stringify(serializeRelease(result));');
        expect(tools).toContain(`return { content: [{ type: 'text', text: resultJson }], structuredContent: JSON.parse(resultJson) };`);
        expect(tools).toContain("import { Release, serializeRelease } from './types/reports.js';");
    });

    it('wraps an inline result in a function the tools file declares, with the helper it calls', async () => {
        const { tools } = await buildReports(tool('200: { application/json: array({ on: date }) }'));
        expect(tools).toContain('const resultJson = JSON.stringify({ items: __serializeGetReleasesMcpToolResult(result) });');
        expect(tools).toContain('function __serializeGetReleasesMcpToolResult(value: unknown): unknown {');
        expect(tools).toContain('const __wireDt = ');
    });

    it('serializes the body of a result that also carries headers', async () => {
        const { tools } = await buildReports(
            tool('200: {\n                headers: { x-total: int }\n                application/json: Release\n            }'),
        );
        expect(tools).toContain('const resultJson = JSON.stringify({ ...result, body: serializeRelease(result.body) });');
    });

    it('reports a result with no date or time exactly as before', async () => {
        const { tools } = await buildReports(tool('200: { application/json: Note }'));
        expect(tools).toContain(`return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };`);
        expect(tools).not.toContain('serialize');
        expect(tools).not.toContain('__wireDt');
    });
});
