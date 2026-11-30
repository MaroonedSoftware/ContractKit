import { describe, it, expect } from 'vitest';
import type { ContractTypeNode, McpConfigNode, ModelNode, SecurityNode } from '@contractkit/core';
import { SECURITY_NONE } from '@contractkit/core';
import {
    generateMcpFile,
    generateMcpAggregator,
    generateMcpRouter,
    defaultMcpMountSecurity,
    hasMcpOperations,
    deriveMcpRegisterFnName,
} from '../src/codegen-mcp.js';
import type { RouteMiddleware } from '../src/server-framework.js';
import { FASTIFY_SERVER_FRAMEWORK } from '../src/server-framework-fastify.js';
import {
    opRoot,
    opRoute,
    opOperation,
    opParam,
    opRequest,
    opResponse,
    opResponseMulti,
    scalarType,
    arrayType,
    loc,
    model,
    field,
    refType,
    inlineObjectType,
    intersectionType,
    paramType,
    unionType,
    recordType,
    opMultiRequest,
} from './helpers.js';

function mcpBlock(over: Partial<McpConfigNode>): McpConfigNode {
    return { loc: loc(), ...over };
}

describe('hasMcpOperations', () => {
    it('is false when no op is flagged', () => {
        const root = opRoot([opRoute('/users', [opOperation('get', { responses: [opResponse(200, 'User', 'application/json')] })])]);
        expect(hasMcpOperations(root)).toBe(false);
    });

    it('is true when an op is flagged', () => {
        const root = opRoot([opRoute('/users', [opOperation('get', { mcp: true, responses: [opResponse(200, 'User', 'application/json')] })])]);
        expect(hasMcpOperations(root)).toBe(true);
    });

    it('excludes internal ops unless includeInternal', () => {
        const root = opRoot([
            opRoute('/users', [opOperation('get', { mcp: true, responses: [opResponse(200, 'User', 'application/json')] })], undefined, ['internal']),
        ]);
        expect(hasMcpOperations(root)).toBe(false);
        expect(hasMcpOperations(root, true)).toBe(true);
    });
});

describe('generateMcpFile', () => {
    describe('op selection', () => {
        it('emits a tool class only for flagged ops', () => {
            const root = opRoot([
                opRoute('/users', [
                    opOperation('get', { sdk: 'listUsers', mcp: true, responses: [opResponse(200, 'User', 'application/json')] }),
                    opOperation('post', { sdk: 'createUser', request: opRequest('User'), responses: [opResponse(201, 'User', 'application/json')] }),
                ]),
            ]);
            const out = generateMcpFile(root);
            expect(out).toContain('export class ListUsersMcpTool');
            expect(out).not.toContain('CreateUserMcpTool');
        });

        it('skips mcp: false', () => {
            const root = opRoot([
                opRoute('/users', [opOperation('get', { sdk: 'listUsers', mcp: false, responses: [opResponse(200, 'User', 'application/json')] })]),
            ]);
            const out = generateMcpFile(root);
            expect(out).not.toContain('implements McpToolHandler');
        });

        it('skips mcp: exclude, which is no tool', () => {
            const root = opRoot([
                opRoute('/users', [
                    opOperation('get', { sdk: 'listUsers', mcp: 'exclude', responses: [opResponse(200, 'User', 'application/json')] }),
                ]),
            ]);
            expect(hasMcpOperations(root)).toBe(false);
            expect(generateMcpFile(root)).not.toContain('implements McpToolHandler');
        });

        it('skips internal ops unless includeInternal', () => {
            const root = opRoot([
                opRoute(
                    '/users',
                    [opOperation('get', { sdk: 'listUsers', mcp: true, responses: [opResponse(200, 'User', 'application/json')] })],
                    undefined,
                    ['internal'],
                ),
            ]);
            expect(generateMcpFile(root)).not.toContain('ListUsersMcpTool');
            expect(generateMcpFile(root, { includeInternal: true })).toContain('ListUsersMcpTool');
        });
    });

    describe('tool name + class name', () => {
        it('prefixes a class name that would start with a digit', () => {
            const root = opRoot([opRoute('/users', [opOperation('get', { name: '2fa setup', mcp: true, responses: [opResponse(200, 'User')] })])]);
            const out = generateMcpFile(root);
            expect(out).toContain("name: '2fa_setup'");
            expect(out).toContain('export class _2faSetupMcpTool');
        });

        it('infers the tool name when name: has no identifier characters', () => {
            const root = opRoot([opRoute('/users', [opOperation('get', { name: '###', mcp: true, responses: [opResponse(200, 'User')] })])]);
            const out = generateMcpFile(root);
            expect(out).toContain("name: 'get_users'");
            expect(out).toContain('export class GetUsersMcpTool');
        });

        it('uses explicit mcp.name verbatim', () => {
            const root = opRoot([
                opRoute('/routes', [
                    opOperation('post', {
                        mcp: mcpBlock({ name: 'searchRoutes' }),
                        request: opRequest('Query'),
                        responses: [opResponse(200, 'RouteList', 'application/json')],
                    }),
                ]),
            ]);
            const out = generateMcpFile(root);
            expect(out).toContain("name: 'searchRoutes'");
            expect(out).toContain('export class SearchRoutesMcpTool');
        });

        it('snake_cases the sdk field', () => {
            const root = opRoot([
                opRoute('/users', [opOperation('get', { sdk: 'listAllUsers', mcp: true, responses: [opResponse(200, 'User', 'application/json')] })]),
            ]);
            const out = generateMcpFile(root);
            expect(out).toContain("name: 'list_all_users'");
            expect(out).toContain('export class ListAllUsersMcpTool');
        });

        it('snake_cases the name field', () => {
            const root = opRoot([
                opRoute('/users', [opOperation('get', { name: 'Get User', mcp: true, responses: [opResponse(200, 'User', 'application/json')] })]),
            ]);
            expect(generateMcpFile(root)).toContain("name: 'get_user'");
        });

        it('infers snake_case name from method + path', () => {
            const root = opRoot([
                opRoute(
                    '/payments/{id}',
                    [opOperation('get', { mcp: true, responses: [opResponse(200, 'Payment', 'application/json')] })],
                    [opParam('id', scalarType('uuid'))],
                ),
            ]);
            expect(generateMcpFile(root)).toContain("name: 'get_payments_by_id'");
        });
    });

    describe('definition metadata', () => {
        it('emits title, description, and every annotation', () => {
            const root = opRoot([
                opRoute(
                    '/payments/{id}',
                    [
                        opOperation('get', {
                            mcp: mcpBlock({
                                title: 'Get Payment',
                                description: 'Fetch a payment by id.',
                                readOnlyHint: true,
                                idempotentHint: true,
                                destructiveHint: false,
                            }),
                            responses: [opResponse(200, 'Payment', 'application/json')],
                        }),
                    ],
                    [opParam('id', scalarType('uuid'))],
                ),
            ]);
            const out = generateMcpFile(root);
            expect(out).toContain("title: 'Get Payment'");
            expect(out).toContain("description: 'Fetch a payment by id.'");
            expect(out).toContain('annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }');
        });

        describe('annotations the contract leaves unset', () => {
            const annotationsFor = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', mcp: McpConfigNode | true = true) =>
                generateMcpFile(
                    opRoot([opRoute('/users', [opOperation(method, { mcp, responses: [opResponse(200, 'User', 'application/json')] })])]),
                );

            it('reads a GET as read-only and idempotent', () => {
                expect(annotationsFor('get')).toContain(
                    'annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }',
                );
            });

            it('reads a PUT as idempotent', () => {
                expect(annotationsFor('put')).toContain(
                    'annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }',
                );
            });

            it('reads a DELETE as destructive', () => {
                expect(annotationsFor('delete')).toContain(
                    'annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }',
                );
            });

            it('reads a POST or PATCH as neither read-only nor destructive', () => {
                for (const method of ['post', 'patch'] as const) {
                    expect(annotationsFor(method)).toContain(
                        'annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }',
                    );
                }
            });

            it('fills only the hints a partial hint: list leaves unset', () => {
                expect(annotationsFor('delete', mcpBlock({ destructiveHint: false, openWorldHint: true }))).toContain(
                    'annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }',
                );
            });
        });

        describe('an MCP App', () => {
            const generate = (mcp: McpConfigNode | true) =>
                generateMcpFile(
                    opRoot([
                        opRoute('/searches', [
                            opOperation('get', { sdk: 'getSearch', mcp, responses: [opResponse(200, 'User', 'application/json')] }),
                        ]),
                    ]),
                );

            it('wraps the definition in withMcpUi with the ui:// resource', () => {
                const out = generate(mcpBlock({ ui: 'ui://ats/search.review' }));
                expect(out).toContain('readonly definition: Tool = withMcpUi({');
                expect(out).toContain("}, { resourceUri: 'ui://ats/search.review' });");
                // The security entry stays in _meta beside the ui entry withMcpUi adds.
                expect(out).toContain("_meta: { 'contractkit/security':");
            });

            it('imports withMcpUi as a value', () => {
                expect(generate(mcpBlock({ ui: 'ui://ats/search.review' }))).toMatch(
                    /import \{ [^}]*\bwithMcpUi\b[^}]*\} from '@maroonedsoftware\/mcp';/,
                );
            });

            it('leaves a tool without one as a plain definition', () => {
                const out = generate(true);
                expect(out).toContain('readonly definition: Tool = {');
                expect(out).not.toContain('withMcpUi');
            });
        });

        describe("the file's area in _meta", () => {
            const metaFor = (meta: Record<string, string>) =>
                generateMcpFile(
                    opRoot(
                        [
                            opRoute('/users', [
                                opOperation('get', { mcp: true, security: SECURITY_NONE, responses: [opResponse(200, 'User', 'application/json')] }),
                            ]),
                        ],
                        'users.op',
                        meta,
                    ),
                );

            it("reports the file's area beside its security", () => {
                expect(metaFor({ area: 'users' })).toContain("_meta: { 'contractkit/security': 'none', 'contractkit/area': 'users' },");
            });

            it('reports no area for a file that names none', () => {
                expect(metaFor({})).toContain("_meta: { 'contractkit/security': 'none' },");
                expect(metaFor({})).not.toContain('contractkit/area');
            });

            it('escapes an area that would break the string', () => {
                expect(metaFor({ area: "o'clock" })).toContain("'contractkit/area': 'o\\'clock'");
            });
        });

        describe('confirmation in _meta', () => {
            const toolFor = (mcp: Parameters<typeof opOperation>[1]['mcp'], meta: Record<string, string> = {}) =>
                generateMcpFile(
                    opRoot(
                        [
                            opRoute('/payouts', [
                                opOperation('post', {
                                    mcp,
                                    security: SECURITY_NONE,
                                    request: opRequest('Payout'),
                                    responses: [opResponse(201, 'Payout', 'application/json')],
                                }),
                            ]),
                        ],
                        'payouts.op',
                        meta,
                    ),
                );

            it('reports confirm: true after the security and area', () => {
                expect(toolFor(mcpBlock({ confirm: true }), { area: 'payouts' })).toContain(
                    "_meta: { 'contractkit/security': 'none', 'contractkit/area': 'payouts', 'contractkit/confirm': true },",
                );
            });

            it('reports nothing for confirm: false, an unset confirm, or mcp: true', () => {
                for (const mcp of [mcpBlock({ confirm: false }), mcpBlock({}), true] as const) {
                    expect(toolFor(mcp)).toContain("_meta: { 'contractkit/security': 'none' },");
                    expect(toolFor(mcp)).not.toContain('contractkit/confirm');
                }
            });

            it('keeps the flag inside an MCP App wrapper', () => {
                const out = toolFor(mcpBlock({ confirm: true, ui: 'ui://billing/payout' }));
                expect(out).toContain("'contractkit/confirm': true },");
                expect(out).toContain("}, { resourceUri: 'ui://billing/payout' });");
            });

            it('leaves the annotations to the hints', () => {
                expect(toolFor(mcpBlock({ confirm: true }))).toContain(
                    'annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },',
                );
            });
        });

        describe("the operation's security in _meta", () => {
            const metaFor = (security?: SecurityNode) =>
                generateMcpFile(
                    opRoot([
                        opRoute('/users', [opOperation('get', { mcp: true, security, responses: [opResponse(200, 'User', 'application/json')] })]),
                    ]),
                );

            it('reports the MFA default for an operation that declares nothing', () => {
                const out = metaFor();
                expect(out).toContain("_meta: { 'contractkit/security': { policy: MFA_SATISFIED_POLICY } },");
                expect(out).toContain("import { MFA_SATISFIED_POLICY } from '@maroonedsoftware/authentication';");
            });

            it('reports a named policy', () => {
                expect(metaFor({ policy: 'users.read', loc: loc() })).toContain("_meta: { 'contractkit/security': { policy: 'users.read' } },");
            });

            it('reports a bare session check', () => {
                expect(metaFor({ policy: false, loc: loc() })).toContain("_meta: { 'contractkit/security': { policy: false } },");
            });

            it('reports security: none, and imports no policy for it', () => {
                const out = metaFor(SECURITY_NONE);
                expect(out).toContain("_meta: { 'contractkit/security': 'none' },");
                expect(out).not.toContain('MFA_SATISFIED_POLICY');
            });
        });

        it('falls back to op description', () => {
            const root = opRoot([
                opRoute('/users', [
                    opOperation('get', { mcp: true, description: 'List users.', responses: [opResponse(200, 'User', 'application/json')] }),
                ]),
            ]);
            expect(generateMcpFile(root)).toContain("description: 'List users.'");
        });
    });

    describe('input schema + validation', () => {
        it('folds path params into a shared args const used for schema and validation', () => {
            const root = opRoot([
                opRoute(
                    '/payments/{id}',
                    [opOperation('get', { mcp: true, responses: [opResponse(200, 'Payment', 'application/json')] })],
                    [opParam('id', scalarType('uuid'))],
                ),
            ]);
            const out = generateMcpFile(root);
            expect(out).toContain('const GetPaymentsByIdArgs = z.object({ id: z.uuid() });');
            expect(out).toContain("inputSchema: z.toJSONSchema(GetPaymentsByIdArgs, { unrepresentable: 'any', io: 'input' }) as Tool['inputSchema']");
            expect(out).toContain('const { id } = await parseAndValidate(args, GetPaymentsByIdArgs);');
        });

        it('nests the request body under a body field', () => {
            const root = opRoot([
                opRoute('/payments', [
                    opOperation('post', {
                        sdk: 'createPayment',
                        mcp: true,
                        request: opRequest('PaymentInput'),
                        responses: [opResponse(201, 'Payment', 'application/json')],
                    }),
                ]),
            ]);
            const out = generateMcpFile(root);
            expect(out).toContain('const CreatePaymentArgs = z.object({ body: PaymentInput });');
            expect(out).toContain('const { body } = await parseAndValidate(args, CreatePaymentArgs);');
        });

        it('keeps a keyword path param as the args key but destructures it under an alias', () => {
            const root = opRoot([
                opRoute(
                    '/seats/{class}',
                    [opOperation('get', { sdk: 'getSeat', mcp: true, responses: [opResponse(200, 'Seat', 'application/json')] })],
                    [opParam('class', scalarType('string'))],
                ),
            ]);
            const out = generateMcpFile(root);
            expect(out).toContain('const GetSeatArgs = z.object({ class: z.string() });');
            expect(out).toContain('const { class: class_ } = await parseAndValidate(args, GetSeatArgs);');
            expect(out).toContain('await this.service.getById(class_)');
        });

        it('gives a path param named `body` its own args key, so the schema does not declare `body` twice', () => {
            const root = opRoot([
                opRoute(
                    '/notes/{body}',
                    [
                        opOperation('put', {
                            sdk: 'putNote',
                            mcp: true,
                            request: opRequest('Note'),
                            responses: [opResponse(200, 'Note', 'application/json')],
                        }),
                    ],
                    [opParam('body', scalarType('string'))],
                ),
            ]);
            const out = generateMcpFile(root);
            expect(out).toContain('const PutNoteArgs = z.object({ body_: z.string(), body: Note });');
            expect(out).toContain('const { body_, body } = await parseAndValidate(args, PutNoteArgs);');
            expect(out).toContain('await this.service.replace(body_, body)');
        });

        it('renames a path param that would shadow a handle() local', () => {
            const root = opRoot([
                opRoute(
                    '/results/{result}',
                    [opOperation('get', { sdk: 'getResult', mcp: true, responses: [opResponse(200, 'Result', 'application/json')] })],
                    [opParam('result', scalarType('string'))],
                ),
            ]);
            const out = generateMcpFile(root);
            expect(out).toContain('const { result: result_ } = await parseAndValidate(args, GetResultArgs);');
            expect(out).toContain('const result = await this.service.getById(result_);');
        });

        it('underscores the args param when the op takes no arguments', () => {
            const root = opRoot([
                opRoute('/health', [opOperation('get', { mcp: true, responses: [opResponse(200, 'Health', 'application/json')] })]),
            ]);
            const out = generateMcpFile(root);
            // Nothing destructures `args` here, so an un-prefixed name trips no-unused-vars in
            // consumers that lint generated output.
            // The context is read now: an undeclared operation still enforces its MFA gate per tool.
            expect(out).toContain('async handle(_args: Record<string, unknown>, context: McpToolContext)');
            expect(out).not.toContain('async handle(args:');
            expect(out).not.toContain('parseAndValidate');
        });
    });

    describe('service call + result', () => {
        it('injects the declared service and calls it', () => {
            const root = opRoot([
                opRoute(
                    '/payments/{id}',
                    [
                        opOperation('get', {
                            mcp: true,
                            service: 'PaymentsService.getById',
                            responses: [opResponse(200, 'Payment', 'application/json')],
                        }),
                    ],
                    [opParam('id', scalarType('uuid'))],
                ),
            ]);
            const out = generateMcpFile(root);
            expect(out).toContain('constructor(private readonly service: PaymentsService, private readonly policies: PolicyService) {}');
            expect(out).toContain('const result = await this.service.getById(id);');
            expect(out).toContain('structuredContent: result');
        });

        describe('a result that can carry a bigint', () => {
            const REPLACER_IMPORT = "import { bigIntReplacer } from '@maroonedsoftware/utilities';";
            const toolFor = (op: ReturnType<typeof opOperation>, modelsWithBigInt = new Set(['Ledger'])) =>
                generateMcpFile(opRoot([opRoute('/ledgers', [op])]), { modelsWithBigInt });

            it('serializes the text through bigIntReplacer and hands structuredContent the parsed-back JSON', () => {
                const out = toolFor(opOperation('get', { mcp: true, responses: [opResponse(200, 'Ledger', 'application/json')] }));
                expect(out).toContain('const resultJson = JSON.stringify(result, bigIntReplacer);');
                expect(out).toContain("return { content: [{ type: 'text', text: resultJson }], structuredContent: JSON.parse(resultJson) };");
                expect(out).not.toContain('structuredContent: result');
                expect(out).toContain(REPLACER_IMPORT);
            });

            it('uses the replacer for a wrapped list too', () => {
                const out = toolFor(
                    opOperation('get', { mcp: true, responses: [opResponse(200, arrayType(scalarType('bigint')), 'application/json')] }),
                );
                expect(out).toContain('const resultJson = JSON.stringify({ items: result }, bigIntReplacer);');
            });

            it('counts a bigint response header, since the whole result is stringified', () => {
                const out = toolFor(
                    opOperation('get', {
                        mcp: true,
                        responses: [
                            opResponseMulti(200, [{ contentType: 'application/json', bodyType: 'User' }], {
                                headers: [{ name: 'x-total', optional: false, type: scalarType('bigint') }],
                            }),
                        ],
                    }),
                );
                expect(out).toContain('JSON.stringify(result, bigIntReplacer)');
            });

            it('leaves a result with no bigint below it as it was', () => {
                const out = toolFor(opOperation('get', { mcp: true, responses: [opResponse(200, 'User', 'application/json')] }));
                expect(out).toContain("return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };");
                expect(out).not.toContain('bigIntReplacer');
            });
        });

        it('returns bare content (no structuredContent / outputSchema) for a void response', () => {
            const root = opRoot([
                opRoute(
                    '/payments/{id}',
                    [opOperation('delete', { mcp: true, service: 'PaymentsService.remove', responses: [opResponse(204)] })],
                    [opParam('id', scalarType('uuid'))],
                ),
            ]);
            const out = generateMcpFile(root);
            expect(out).toContain('await this.service.remove(id);');
            expect(out).toContain("return { content: [{ type: 'text', text: 'OK' }] };");
            expect(out).not.toContain('structuredContent');
            expect(out).not.toContain('outputSchema');
        });

        it('emits outputSchema for an object response', () => {
            const root = opRoot([
                opRoute(
                    '/payments/{id}',
                    [
                        opOperation('get', {
                            mcp: true,
                            service: 'PaymentsService.getById',
                            responses: [opResponse(200, 'Payment', 'application/json')],
                        }),
                    ],
                    [opParam('id', scalarType('uuid'))],
                ),
            ]);
            expect(generateMcpFile(root)).toContain("outputSchema: z.toJSONSchema(Payment, { unrepresentable: 'any' }) as Tool['outputSchema']");
        });
    });

    describe('a result that is not an object', () => {
        const STRUCTURED = "return { content: [{ type: 'text', text: resultJson }], structuredContent: JSON.parse(resultJson) };";
        const toolFor = (body: string | ContractTypeNode, models?: Map<string, ModelNode>) =>
            generateMcpFile(
                opRoot([opRoute('/things', [opOperation('get', { mcp: true, responses: [opResponse(200, body, 'application/json')] })])]),
                { models },
            );

        it('reports a list as { items }', () => {
            const out = toolFor(arrayType(refType('Payment')));
            expect(out).toContain(
                "outputSchema: z.toJSONSchema(z.object({ items: z.array(Payment) }), { unrepresentable: 'any' }) as Tool['outputSchema']",
            );
            expect(out).toContain('const resultJson = JSON.stringify({ items: result });');
            expect(out).toContain(STRUCTURED);
            expect(out).toContain("import { Payment } from './payment.js';");
        });

        it('reports a ref to an alias of a list as { items }', () => {
            const models = new Map([['Payments', model('Payments', [], { type: arrayType(refType('Payment')) })]]);
            const out = toolFor('Payments', models);
            expect(out).toContain('z.toJSONSchema(z.object({ items: Payments })');
            expect(out).toContain('JSON.stringify({ items: result })');
        });

        it('reports a scalar as { value }', () => {
            const out = toolFor(scalarType('string'));
            expect(out).toContain('z.toJSONSchema(z.object({ value: z.string() })');
            expect(out).toContain('const resultJson = JSON.stringify({ value: result ?? null });');
            expect(out).toContain(STRUCTURED);
        });

        it('reports a nullable union as { value }, holding null for a missing result', () => {
            const out = toolFor(unionType(refType('Payment'), scalarType('null')));
            expect(out).toContain('z.toJSONSchema(z.object({ value: ');
            expect(out).toContain('JSON.stringify({ value: result ?? null })');
        });

        it('reports a record as the object it is', () => {
            const out = toolFor(recordType(scalarType('string'), scalarType('number')));
            expect(out).not.toContain('{ value:');
            expect(out).toContain('structuredContent: result');
        });

        it('leaves a format() result as text only', () => {
            const models = new Map([['Snake', model('Snake', [field('fromDate', scalarType('string'))], { outputCase: 'snake' })]]);
            const out = toolFor('Snake', models);
            expect(out).not.toContain('outputSchema');
            expect(out).not.toContain('structuredContent');
        });

        it('leaves a list in a { body, headers } envelope as text only', () => {
            const root = opRoot([
                opRoute('/things', [
                    opOperation('get', {
                        mcp: true,
                        responses: [
                            opResponseMulti(200, [{ contentType: 'application/json', bodyType: arrayType(refType('User')) }], {
                                headers: [{ name: 'x-total', optional: false, type: scalarType('int') }],
                            }),
                        ],
                    }),
                ]),
            ]);
            const out = generateMcpFile(root);
            expect(out).not.toContain('outputSchema');
            expect(out).not.toContain('structuredContent');
        });
    });

    describe('imports + registration', () => {
        it('imports the MCP + injectkit primitives and emits a per-file register fn', () => {
            const root = opRoot(
                [
                    opRoute(
                        '/payments/{id}',
                        [
                            opOperation('get', {
                                mcp: true,
                                service: 'PaymentsService.getById',
                                responses: [opResponse(200, 'Payment', 'application/json')],
                            }),
                        ],
                        [opParam('id', scalarType('uuid'))],
                    ),
                ],
                'payments.op',
            );
            const out = generateMcpFile(root);
            expect(out).toContain("import { Injectable, type Container, type Registry } from 'injectkit';");
            expect(out).toContain(
                "import { requireMcpPolicy, type McpToolHandler, type McpToolHandlerMap, type McpToolContext } from '@maroonedsoftware/mcp';",
            );
            expect(out).toContain("import { parseAndValidate } from '@maroonedsoftware/zod';");
            expect(out).toContain('export function registerPaymentsMcpTools(map: McpToolHandlerMap, container: Container): void {');
            expect(out).toContain("map.set('get_payments_by_id', container.get(GetPaymentsByIdMcpTool));");
            expect(out).toContain('export function registerPaymentsMcpToolClasses(registry: Registry): void {');
            expect(out).toContain('registry.register(GetPaymentsByIdMcpTool).useClass(GetPaymentsByIdMcpTool).asSingleton();');
        });

        it('resolves service + schema imports via modelOutPaths', () => {
            const root = opRoot(
                [
                    opRoute('/payments', [
                        opOperation('post', {
                            sdk: 'createPayment',
                            mcp: true,
                            service: 'PaymentsService.create',
                            request: opRequest('PaymentInput'),
                            responses: [opResponse(201, 'Payment', 'application/json')],
                        }),
                    ]),
                ],
                'payments.op',
            );
            const modelOutPaths = new Map<string, string>([
                ['Payment', '/api/src/types/payment.ts'],
                ['PaymentInput', '/api/src/types/payment.ts'],
            ]);
            const out = generateMcpFile(root, {
                outPath: '/api/src/mcp/payments.mcp.ts',
                modelOutPaths,
                modelsWithInput: new Set(['Payment']),
                servicePathTemplate: '#modules/{kebab}/{kebab}.service.js',
            });
            expect(out).toContain("import { PaymentsService } from '#modules/payments/payments.service.js';");
            expect(out).toContain("import { Payment, PaymentInput } from '../types/payment.js';");
        });
    });

    // A format() model compiles to `z.strictObject({...}).transform(...)`, a pipe with neither
    // `.extend()` nor `.shape`. The router builds an intersection with one from its object,
    // `SnakeFilter.in`, and so must a tool's args: `SnakeFilter.extend({...})` fails tsc with TS2339.
    describe('a format() model inside an intersection', () => {
        const models = (...ms: ModelNode[]) => new Map(ms.map(m => [m.name, m]));
        const snake = (name: string, fieldName = 'fromDate') =>
            model(name, [field(fieldName, scalarType('string'), { optional: true })], { inputCase: 'snake' });
        const withQ = (ref: string) => intersectionType(refType(ref), inlineObjectType([field('q', scalarType('string'))]));
        const tool = (op: Partial<Parameters<typeof opOperation>[1]>, params?: Parameters<typeof opRoute>[2]) =>
            opRoot([opRoute('/reports', [opOperation('post', { sdk: 'saveReport', mcp: true, responses: [opResponse(204)], ...op })], params)]);
        const transform = (schema: string) =>
            `.transform(({ from_date: _0, ...rest }) => ({\n    ...rest,\n    ...${schema}.out.parse({ from_date: _0 }),\n}))`;

        it("builds a query intersection from the member's object and renames its keys through .out", () => {
            const out = generateMcpFile(tool({ query: withQ('SnakeFilter') }), { models: models(snake('SnakeFilter')) });
            expect(out).toContain(`query: SnakeFilter.in.extend({\n    q: z.string(),\n})${transform('SnakeFilter')}.optional()`);
            expect(out).not.toContain('SnakeFilter.extend(');
        });

        it('builds a headers intersection the same way', () => {
            const out = generateMcpFile(tool({ headers: withQ('SnakeHeaders') }), { models: models(snake('SnakeHeaders')) });
            expect(out).toContain(`headers: SnakeHeaders.in.extend({\n    q: z.string(),\n})${transform('SnakeHeaders')}.optional()`);
        });

        it("extends a request body with the member's object shape, not the pipe's", () => {
            const body = intersectionType(refType('Scope'), refType('SnakeFilter'));
            const out = generateMcpFile(tool({ request: opRequest(body) }), {
                models: models(snake('SnakeFilter'), model('Scope', [field('region', scalarType('string'))])),
            });
            expect(out).toContain(`const SaveReportArgs = z.object({ body: Scope.extend(SnakeFilter.in.shape)${transform('SnakeFilter')} });`);
            expect(out).not.toContain('SnakeFilter.shape');
        });

        it("reads a split model's Input variant through its object", () => {
            const filter = model(
                'SnakeFilter',
                [field('id', scalarType('uuid'), { visibility: 'readonly' }), field('fromDate', scalarType('string'), { optional: true })],
                { inputCase: 'snake' },
            );
            const out = generateMcpFile(tool({ query: withQ('SnakeFilter') }), { models: models(filter), modelsWithInput: new Set(['SnakeFilter']) });
            expect(out).toContain(`query: SnakeFilterInput.in.extend({\n    q: z.string(),\n})${transform('SnakeFilterInput')}.optional()`);
        });

        it('builds a path params intersection the same way', () => {
            const out = generateMcpFile(tool({}, paramType(withQ('SnakeRef'))), { models: models(snake('SnakeRef')) });
            expect(out).toContain(`params: SnakeRef.in.extend({\n    q: z.string(),\n})${transform('SnakeRef')}`);
        });

        it('builds an inline param typed as such an intersection the same way', () => {
            const out = generateMcpFile(tool({ query: [opParam('filter', withQ('SnakeFilter'))] }), { models: models(snake('SnakeFilter')) });
            expect(out).toContain(
                `query: z.object({ filter: SnakeFilter.in.extend({\n    q: z.string(),\n})${transform('SnakeFilter')} }).optional()`,
            );
        });

        it('builds an inline output schema whose field is such an intersection the same way', () => {
            const response = opResponse(200, inlineObjectType([field('filter', withQ('SnakeFilter'))]), 'application/json');
            const out = generateMcpFile(tool({ responses: [response] }), { models: models(snake('SnakeFilter')) });
            expect(out).toContain(
                `outputSchema: z.toJSONSchema(z.strictObject({\n    filter: SnakeFilter.in.extend({\n    q: z.string(),\n})${transform('SnakeFilter')},\n})`,
            );
        });

        it('validates a format() model referenced on its own through its pipe, as the router does', () => {
            // The args parse the keys the SDK sends (`from_date`) and hand the service the model's own (`fromDate`).
            const out = generateMcpFile(tool({ query: 'SnakeFilter' }), { models: models(snake('SnakeFilter')) });
            expect(out).toContain('const SaveReportArgs = z.object({ query: SnakeFilter.optional() });');
        });

        it('keeps an intersection without a format() member as it was', () => {
            const out = generateMcpFile(tool({ query: withQ('Plain') }), { models: models(model('Plain', [field('since', scalarType('string'))])) });
            expect(out).toContain('query: Plain.extend({\n    q: z.string(),\n}).optional()');
            expect(out).not.toContain('.transform(');
        });
    });

    // An MCP output schema must be `type: 'object'`, and a client rejects the whole `tools/list`
    // when one is not. A pipe's output side is the transform, which JSON Schema renders as `{}`.
    describe('a format() model as the result', () => {
        const models = (...ms: ModelNode[]) => new Map(ms.map(m => [m.name, m]));
        const snake = model('SnakeFilter', [field('fromDate', scalarType('string'), { optional: true })], { inputCase: 'snake' });
        const scope = model('Scope', [field('region', scalarType('string'))]);
        const tool = (body: string) =>
            opRoot([
                opRoute('/reports', [opOperation('get', { sdk: 'getReport', mcp: true, responses: [opResponse(200, body, 'application/json')] })]),
            ]);

        it('publishes no output schema, and returns the result as text only', () => {
            const out = generateMcpFile(tool('SnakeFilter'), { models: models(snake) });
            expect(out).not.toContain('outputSchema:');
            expect(out).toContain("return { content: [{ type: 'text', text: JSON.stringify(result) }] };");
            expect(out).not.toContain('structuredContent');
            // Nothing else reads the model, and an unused import fails `noUnusedLocals`.
            expect(out).not.toContain('import { SnakeFilter }');
        });

        it('treats a format(output=) model the same way', () => {
            const outbound = model('Outbound', [field('fromDate', scalarType('string'))], { outputCase: 'snake' });
            expect(generateMcpFile(tool('Outbound'), { models: models(outbound) })).not.toContain('outputSchema:');
        });

        it('treats an alias of an intersection with a format() member the same way', () => {
            const alias = model('Scoped', [], { type: intersectionType(refType('SnakeFilter'), refType('Scope')) });
            expect(generateMcpFile(tool('Scoped'), { models: models(snake, scope, alias) })).not.toContain('outputSchema:');
        });

        it('keeps the output schema of a model without format()', () => {
            const out = generateMcpFile(tool('Scope'), { models: models(scope) });
            expect(out).toContain("outputSchema: z.toJSONSchema(Scope, { unrepresentable: 'any' }) as Tool['outputSchema'],");
            expect(out).toContain('structuredContent: result');
        });
    });
});

describe('resolve: perCall', () => {
    const toolFor = (op: ReturnType<typeof opOperation>, resolve?: 'boot' | 'perCall') =>
        generateMcpFile(opRoot([opRoute('/payments/{id}', [op], [opParam('id', scalarType('uuid'))])], 'payments.op'), { resolve });
    const getById = (over: Partial<Parameters<typeof opOperation>[1]> = {}) =>
        opOperation('get', { mcp: true, service: 'PaymentsService.getById', responses: [opResponse(200, 'Payment', 'application/json')], ...over });

    it('takes no constructor dependencies', () => {
        expect(toolFor(getById(), 'perCall')).not.toContain('constructor(');
    });

    it("resolves the policies and the service from the request's container, the policy first", () => {
        const out = toolFor(getById(), 'perCall');
        const guard = out.indexOf('const container = requireMcpContainer(context);');
        const policy = out.indexOf('await requireMcpPolicy(context, container.get(PolicyService), { policy: MFA_SATISFIED_POLICY });');
        const parse = out.indexOf('await parseAndValidate(args, GetPaymentsByIdArgs)');
        const call = out.indexOf('const result = await container.get(PaymentsService).getById(id);');
        expect(guard).toBeGreaterThan(-1);
        expect(policy).toBeGreaterThan(guard);
        expect(parse).toBeGreaterThan(policy);
        expect(call).toBeGreaterThan(parse);
        expect(out).toContain("import { PolicyService } from '@maroonedsoftware/policies';");
    });

    it('declares the container guard once in the file', () => {
        const out = toolFor(getById(), 'perCall');
        expect(out.match(/function requireMcpContainer\(context: McpToolContext\): Container \{/g)).toHaveLength(1);
        expect(out).toContain('needs the request container');
    });

    it('still reads the context for a security: none tool', () => {
        const out = toolFor(getById({ security: SECURITY_NONE }), 'perCall');
        expect(out).toContain('async handle(args: Record<string, unknown>, context: McpToolContext)');
        expect(out).not.toContain('requireMcpPolicy');
        expect(out).not.toContain('PolicyService');
    });

    it('aliases a path param named container', () => {
        const root = opRoot([opRoute('/boxes/{container}', [getById()], [opParam('container', scalarType('string'))])], 'boxes.op');
        const out = generateMcpFile(root, { resolve: 'perCall' });
        expect(out).toContain('const { container: container_ } = await parseAndValidate(args, GetBoxesByContainerArgs);');
        expect(out).toContain('container.get(PaymentsService).getById(container_)');
    });

    it('leaves boot mode on constructor injection', () => {
        const out = toolFor(getById(), 'boot');
        expect(out).toContain('constructor(private readonly service: PaymentsService, private readonly policies: PolicyService) {}');
        expect(out).not.toContain('requireMcpContainer');
        expect(out).toBe(toolFor(getById()));
    });
});

describe('catalog', () => {
    const user = [opResponse(200, 'User', 'application/json')];
    const catalogFile = (ops: ReturnType<typeof opOperation>[], extra: { includeInternal?: boolean; models?: Map<string, ModelNode> } = {}) =>
        generateMcpFile(opRoot([opRoute('/users', ops)], 'users.op'), { catalog: true, ...extra });

    it('gives an unflagged operation a handler in the catalog only', () => {
        const out = catalogFile([opOperation('get', { sdk: 'listUsers', responses: user })]);
        expect(out).toContain('export class ListUsersMcpTool implements McpToolHandler');
        expect(out).toContain('export function registerUsersMcpCatalog(map: McpToolHandlerMap, container: Container): void {');
        expect(out).toContain("map.set('list_users', container.get(ListUsersMcpTool));");
        expect(out).not.toContain('registerUsersMcpTools');
        expect(out).toContain('registry.register(ListUsersMcpTool).useClass(ListUsersMcpTool).asSingleton();');
    });

    it('lists a flagged operation and puts it in the catalog too', () => {
        const out = catalogFile([opOperation('get', { sdk: 'listUsers', mcp: true, responses: user })]);
        expect(out).toContain('export function registerUsersMcpTools(map: McpToolHandlerMap, container: Container): void {');
        expect(out).toContain('export function registerUsersMcpCatalog(map: McpToolHandlerMap, container: Container): void {');
    });

    it('keeps a settings block that says list: false out of the listing, with its settings, in the catalog', () => {
        const out = catalogFile([opOperation('post', { sdk: 'stopUsers', mcp: mcpBlock({ list: false, confirm: true }), responses: user })]);
        expect(out).not.toContain('registerUsersMcpTools');
        expect(out).toContain("map.set('stop_users', container.get(StopUsersMcpTool));");
        expect(out).toContain("'contractkit/confirm': true");
    });

    it('lists a settings block that says list: true, as one that says nothing', () => {
        const out = catalogFile([opOperation('get', { sdk: 'listUsers', mcp: mcpBlock({ list: true }), responses: user })]);
        expect(out).toContain('export function registerUsersMcpTools(map: McpToolHandlerMap, container: Container): void {');
    });

    it('generates nothing for list: false without the catalog, since nothing would reach it', () => {
        const ops = [opOperation('get', { sdk: 'listUsers', mcp: mcpBlock({ list: false }), responses: user })];
        expect(generateMcpFile(opRoot([opRoute('/users', ops)], 'users.op'))).not.toContain('ListUsersMcpTool');
    });

    it('leaves out mcp: exclude', () => {
        expect(catalogFile([opOperation('get', { sdk: 'listUsers', mcp: 'exclude', responses: user })])).not.toContain('ListUsersMcpTool');
    });

    it('leaves out a multipart request', () => {
        const op = opOperation('post', { sdk: 'upload', request: opMultiRequest([['multipart/form-data', 'Upload']]), responses: user });
        expect(catalogFile([op])).not.toContain('UploadMcpTool');
    });

    it('leaves out a response that is not JSON', () => {
        const op = opOperation('get', { sdk: 'stream', responses: [opResponse(200, scalarType('binary'), 'audio/mpeg')] });
        expect(catalogFile([op])).not.toContain('StreamMcpTool');
    });

    it('leaves out a format() result', () => {
        const models = new Map([['Snake', model('Snake', [field('fromDate', scalarType('string'))], { outputCase: 'snake' })]]);
        const op = opOperation('get', { sdk: 'snake', responses: [opResponse(200, 'Snake', 'application/json')] });
        expect(catalogFile([op], { models })).not.toContain('SnakeMcpTool');
    });

    it('keeps a void operation', () => {
        const op = opOperation('delete', { sdk: 'removeUser', responses: [opResponse(204)] });
        expect(catalogFile([op])).toContain('RemoveUserMcpTool');
    });

    it('leaves out internal operations unless includeInternal', () => {
        const root = (includeInternal: boolean) =>
            generateMcpFile(opRoot([opRoute('/users', [opOperation('get', { sdk: 'listUsers', responses: user })], undefined, ['internal'])]), {
                catalog: true,
                includeInternal,
            });
        expect(root(false)).not.toContain('ListUsersMcpTool');
        expect(root(true)).toContain('ListUsersMcpTool');
    });

    it('is off by default', () => {
        const root = opRoot([opRoute('/users', [opOperation('get', { sdk: 'listUsers', responses: user })])]);
        expect(hasMcpOperations(root)).toBe(false);
        expect(hasMcpOperations(root, false, true)).toBe(true);
    });

    it('does not let an unlisted security: none operation open the mount', () => {
        const root = opRoot([opRoute('/users', [opOperation('get', { sdk: 'listUsers', security: SECURITY_NONE, responses: user })])]);
        expect(defaultMcpMountSecurity([root], false)).toEqual({ policy: false, loc: expect.anything() });
    });
});

describe('generateMcpAggregator', () => {
    it('builds the catalog under its own token when the catalog is on', () => {
        const out = generateMcpAggregator(
            [
                {
                    registerCatalogFn: 'registerPaymentsMcpCatalog',
                    registerClassesFn: 'registerPaymentsMcpToolClasses',
                    importPath: './payments.mcp.js',
                },
                {
                    registerFn: 'registerUsersMcpTools',
                    registerCatalogFn: 'registerUsersMcpCatalog',
                    registerClassesFn: 'registerUsersMcpToolClasses',
                    importPath: './users.mcp.js',
                },
            ],
            { catalog: true },
        );
        expect(out).toContain("import { Injectable, type Container, type Registry } from 'injectkit';");
        expect(out).toContain("import { registerPaymentsMcpCatalog, registerPaymentsMcpToolClasses } from './payments.mcp.js';");
        expect(out).toContain('@Injectable()\nexport class McpToolCatalog extends McpToolHandlerMap {}');
        expect(out).toContain('export function registerMcpCatalog(container: Container): McpToolCatalog {');
        expect(out).toContain('registerPaymentsMcpCatalog(map, container);');
        expect(out).toContain('registerUsersMcpCatalog(map, container);');
        expect(out).toContain('export function registerMcpTools(container: Container): McpToolHandlerMap {');
        expect(out).not.toContain('registerPaymentsMcpTools');
    });

    it('leaves the container unread when no operation is flagged', () => {
        const out = generateMcpAggregator(
            [
                {
                    registerCatalogFn: 'registerPaymentsMcpCatalog',
                    registerClassesFn: 'registerPaymentsMcpToolClasses',
                    importPath: './payments.mcp.js',
                },
            ],
            { catalog: true },
        );
        expect(out).toContain('export function registerMcpTools(_container: Container): McpToolHandlerMap {');
    });

    it('imports each register fn and assembles one map', () => {
        const out = generateMcpAggregator([
            { registerFn: 'registerPaymentsMcpTools', registerClassesFn: 'registerPaymentsMcpToolClasses', importPath: './payments.mcp.js' },
            { registerFn: 'registerUsersMcpTools', registerClassesFn: 'registerUsersMcpToolClasses', importPath: './users.mcp.js' },
        ]);
        expect(out).toContain("import { McpToolHandlerMap } from '@maroonedsoftware/mcp';");
        expect(out).toContain("import { registerPaymentsMcpTools, registerPaymentsMcpToolClasses } from './payments.mcp.js';");
        expect(out).toContain('export function registerMcpToolClasses(registry: Registry): void {');
        expect(out).toContain('registerUsersMcpToolClasses(registry);');
        expect(out).toContain('export function registerMcpTools(container: Container): McpToolHandlerMap {');
        expect(out).toContain('const map = new McpToolHandlerMap();');
        expect(out).toContain('registerPaymentsMcpTools(map, container);');
        expect(out).toContain('registerUsersMcpTools(map, container);');
        expect(out).toContain('return map;');
    });

    it('only builds the map — Container has no register, that belongs to Registry', () => {
        const out = generateMcpAggregator([
            { registerFn: 'registerPaymentsMcpTools', registerClassesFn: 'registerPaymentsMcpToolClasses', importPath: './payments.mcp.js' },
        ]);
        expect(out).not.toContain('container.register');
        expect(out).toContain('registry.register(McpToolHandlerMap).useFactory(registerMcpTools).asSingleton();');
    });
});

describe('per-tool security enforcement', () => {
    const toolRoot = (over: Record<string, unknown> = {}, routeOver: Record<string, unknown> = {}, rootOver: Record<string, unknown> = {}) => ({
        ...opRoot([
            {
                ...opRoute('/payments', [opOperation('post', { mcp: true, responses: [opResponse(200, 'Payment', 'application/json')], ...over })]),
                ...routeOver,
            },
        ]),
        ...rootOver,
    });

    it('applies the same MFA gate its HTTP route gets when the operation declares nothing', () => {
        const out = generateMcpFile(toolRoot());
        expect(out).toContain('await requireMcpPolicy(context, this.policies, { policy: MFA_SATISFIED_POLICY });');
        expect(out).toContain("import { MFA_SATISFIED_POLICY } from '@maroonedsoftware/authentication';");
    });

    it('runs no check at all for security: none', () => {
        const out = generateMcpFile(toolRoot({ security: SECURITY_NONE }));
        expect(out).not.toContain('requireMcpPolicy');
        expect(out).not.toContain('PolicyService');
        // Nothing reads the context, so it keeps the underscore that opts it out of no-unused-vars.
        expect(out).toContain('_context: McpToolContext');
    });

    it('validates the session only when the operation declares policy: false', () => {
        const out = generateMcpFile(toolRoot({ security: { policy: false, loc: loc() } }));
        expect(out).toContain('await requireMcpPolicy(context, this.policies);');
        expect(out).not.toContain('MFA_SATISFIED_POLICY');
    });

    it('asserts the named policy the operation declares', () => {
        const out = generateMcpFile(toolRoot({ security: { policy: 'payments.write', loc: loc() } }));
        expect(out).toContain("await requireMcpPolicy(context, this.policies, { policy: 'payments.write' });");
    });

    it('escapes a quote in the policy name rather than closing the literal', () => {
        const out = generateMcpFile(toolRoot({ security: { policy: "pol'y", loc: loc() } }));
        expect(out).toContain("{ policy: 'pol\\'y' }");
    });

    it('cascades security from the route', () => {
        const out = generateMcpFile(toolRoot({}, { security: { policy: 'route.level', loc: loc() } }));
        expect(out).toContain("{ policy: 'route.level' }");
    });

    it('cascades security from the file, and the operation still wins over it', () => {
        expect(generateMcpFile(toolRoot({}, {}, { security: { policy: 'file.level', loc: loc() } }))).toContain("{ policy: 'file.level' }");
        expect(
            generateMcpFile(toolRoot({ security: { policy: 'op.level', loc: loc() } }, {}, { security: { policy: 'file.level', loc: loc() } })),
        ).toContain("{ policy: 'op.level' }");
    });

    it('checks before parsing the arguments, so an unauthorized caller learns nothing about the schema', () => {
        const out = generateMcpFile(toolRoot({ request: opRequest('Payment', 'application/json') }));
        const check = out.indexOf('requireMcpPolicy');
        const parse = out.indexOf('parseAndValidate');
        expect(check).toBeGreaterThan(-1);
        expect(parse).toBeGreaterThan(check);
    });

    it('injects PolicyService only into the tools that check', () => {
        const root = opRoot([
            opRoute('/open', [opOperation('get', { mcp: true, security: SECURITY_NONE, responses: [opResponse(204)] })]),
            opRoute('/gated', [opOperation('get', { mcp: true, security: { policy: 'x', loc: loc() }, responses: [opResponse(204)] })]),
        ]);
        const out = generateMcpFile(root);
        expect(out).toContain('constructor(private readonly service: UsersService, private readonly policies: PolicyService) {}');
        expect(out).toContain('constructor(private readonly service: UsersService) {}');
        // One gated tool is enough to pull the runtime imports in for the whole file.
        expect(out).toContain(
            "import { requireMcpPolicy, type McpToolHandler, type McpToolHandlerMap, type McpToolContext } from '@maroonedsoftware/mcp';",
        );
        expect(out).toContain("import { PolicyService } from '@maroonedsoftware/policies';");
    });

    it('leaves the mcp import type-only when no tool checks', () => {
        const out = generateMcpFile(toolRoot({ security: SECURITY_NONE }));
        expect(out).toContain("import type { McpToolHandler, McpToolHandlerMap, McpToolContext } from '@maroonedsoftware/mcp';");
        expect(out).not.toContain("from '@maroonedsoftware/policies'");
        expect(out).not.toContain("from '@maroonedsoftware/authentication'");
    });
});

describe('generateMcpRouter', () => {
    it('emits a ServerKit route wired to the dispatcher at the configured path', () => {
        const out = generateMcpRouter({ path: '/mcp' });
        expect(out).toContain("import { McpDispatcher, createMcpRequestContext } from '@maroonedsoftware/mcp';");
        expect(out).toContain("router.post('/mcp'");
        expect(out).toContain('ctx.container.get(McpDispatcher)');
        expect(out).toContain("dispatcher.sessionMode === 'stateful'");
    });

    it("hands the request's container to the MCP context for per-call tools, and only then", () => {
        expect(generateMcpRouter({ resolve: 'perCall' })).toContain(
            'createMcpRequestContext({ requestId: ctx.requestId, logger: ctx.logger, authenticationSession: ctx.authenticationSession, container: ctx.container });',
        );
        expect(generateMcpRouter({ resolve: 'perCall', framework: FASTIFY_SERVER_FRAMEWORK })).toContain('container: request.container });');
        expect(generateMcpRouter()).not.toContain('container: ctx.container');
        expect(generateMcpRouter({ framework: FASTIFY_SERVER_FRAMEWORK })).not.toContain('container: request.container');
    });

    it('never emits the deprecated header-reading bearer guard', () => {
        // `requireSignature` + MCP_AUTH_POLICY read the Authorization header, which the
        // authentication stack deletes before any route guard runs.
        const out = generateMcpRouter();
        expect(out).not.toContain('MCP_AUTH_POLICY');
        expect(out).not.toContain('requireSignature');
    });

    it('tells consumers to bind the aggregator rather than call it at startup', () => {
        const out = generateMcpRouter();
        expect(out).toContain('Bind `registerMcpTools` to the `McpToolHandlerMap` token.');
        expect(out).not.toContain('Call `registerMcpTools(container)` at startup');
    });

    it('guards the mount with a bare session check by default', () => {
        const out = generateMcpRouter({ path: '/mcp' });
        expect(out).toContain("import { ServerKitRouter, bodyParserMiddleware, requirePolicy } from '@maroonedsoftware/koa';");
        // Asserting the whole route line pins the guard order too: the body parser fills
        // `ctx.parsedBody` and `ctx.rawBody`, which the handler below reads.
        expect(out).toContain("router.post('/mcp', requirePolicy({ policy: false }), bodyParserMiddleware(['json']), async ctx => {");
    });

    it('takes a named policy for the mount', () => {
        const out = generateMcpRouter({ security: { policy: 'auth.session.assurance.level', loc: loc() } });
        expect(out).toContain("requirePolicy({ policy: 'auth.session.assurance.level' })");
    });

    it('leaves the mount unguarded for security: none', () => {
        const out = generateMcpRouter({ security: SECURITY_NONE });
        expect(out).toContain("router.post('/mcp', bodyParserMiddleware(['json']), async ctx => {");
        expect(out).not.toContain('requirePolicy');
    });

    it('answers notifications with 202 rather than falling through to a 404', () => {
        const out = generateMcpRouter();
        // `dispatch` resolves undefined for a notification; an unset ctx.body 404s in errorMiddleware.
        expect(out).toContain('if (response) ctx.body = response;');
        expect(out).toContain('else ctx.status = 202;');
    });

    it('stringifies rawBody before JSON.parse', () => {
        const out = generateMcpRouter();
        // ctx.rawBody is BinaryLike; JSON.parse takes string.
        expect(out).toContain('JSON.parse(String(ctx.rawBody))');
        expect(out).not.toContain('JSON.parse(ctx.rawBody)');
    });

    it('hands the stateful transport the parsed body', () => {
        const out = generateMcpRouter();
        // The parser drains the stream and writes ctx.parsedBody; ctx.request.body is never set.
        expect(out).toContain('body: ctx.parsedBody');
        expect(out).not.toContain('ctx.request.body');
    });

    it('delegates the whole file to the framework adapter', () => {
        const stub = {
            middleware: { policy: (args: string) => `requirePolicy(${args})` },
            mcpRouter: ({ path }: { path: string }) => `// stub mount at ${path}`,
        };
        // Only `mcpRouter` and the guard factory it needs are reachable from here, so the rest of
        // the adapter is left off the stub.
        const out = generateMcpRouter({ framework: stub as never });
        expect(out).toBe('// stub mount at /mcp');
    });

    it('passes a configured path through to the adapter', () => {
        const stub = {
            middleware: { policy: (args: string) => `requirePolicy(${args})` },
            mcpRouter: ({ path }: { path: string }) => `// stub mount at ${path}`,
        };
        expect(generateMcpRouter({ path: '/tools', framework: stub as never })).toBe('// stub mount at /tools');
    });

    it('hands the adapter the guards rather than letting the template spell them', () => {
        const stub = {
            middleware: { policy: (args: string) => `requirePolicy(${args})` },
            mcpRouter: ({ guards }: { guards: RouteMiddleware }) => JSON.stringify(guards),
        };
        expect(JSON.parse(generateMcpRouter({ framework: stub as never }))).toEqual({
            bodyContentTypes: ['application/json'],
            policy: 'requirePolicy({ policy: false })',
        });
    });

    it('defaults the mount path to /mcp', () => {
        expect(generateMcpRouter()).toContain("router.post('/mcp'");
    });
});

describe('defaultMcpMountSecurity', () => {
    const tool = (over: Record<string, unknown> = {}) => opOperation('get', { mcp: true, responses: [opResponse(204)], ...over });

    it('is a bare session check when every exposed tool declares a gate', () => {
        const root = opRoot([opRoute('/a', [tool()]), opRoute('/b', [tool({ security: { policy: 'x', loc: loc() } })])]);
        expect(defaultMcpMountSecurity([root], false)).toEqual({ policy: false, loc: { file: '', line: 0 } });
    });

    it('opens the mount as soon as one tool is public — the route serves them all', () => {
        const root = opRoot([opRoute('/a', [tool()]), opRoute('/b', [tool({ security: SECURITY_NONE })])]);
        expect(defaultMcpMountSecurity([root], false)).toBe(SECURITY_NONE);
    });

    it('ignores an internal tool that is not exposed', () => {
        const root = opRoot([opRoute('/a', [tool()]), opRoute('/b', [tool({ security: SECURITY_NONE, modifiers: ['internal'] })])]);
        expect(defaultMcpMountSecurity([root], false)).toEqual({ policy: false, loc: { file: '', line: 0 } });
        expect(defaultMcpMountSecurity([root], true)).toBe(SECURITY_NONE);
    });

    it('looks across every op root, not just the first', () => {
        const gated = opRoot([opRoute('/a', [tool()])], 'a.op');
        const open = opRoot([opRoute('/b', [tool({ security: SECURITY_NONE })])], 'b.op');
        expect(defaultMcpMountSecurity([gated, open], false)).toBe(SECURITY_NONE);
    });
});

describe('deriveMcpRegisterFnName', () => {
    it('derives from the op-root filename', () => {
        expect(deriveMcpRegisterFnName('payments.op')).toBe('registerPaymentsMcpTools');
        expect(deriveMcpRegisterFnName('ledger.categories.op')).toBe('registerLedgerCategoriesMcpTools');
    });
});
