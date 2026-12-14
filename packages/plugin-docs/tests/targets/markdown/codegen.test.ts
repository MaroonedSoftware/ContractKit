import { describe, it, expect } from 'vitest';
import {
    buildModelIndex,
    generateMarkdown,
    githubDialect,
    renderEndpointBody,
    renderModelBody,
    renderTsScalar,
} from '../../../src/targets/markdown/codegen.js';
import type { MarkdownDialect } from '../../../src/targets/markdown/codegen.js';
import {
    scalarType,
    arrayType,
    enumType,
    refType,
    unionType,
    recordType,
    literalType,
    inlineObjectType,
    field,
    model,
    contractRoot,
    opParam,
    opRequest,
    opResponse,
    opOperation,
    opRoute,
    opRoot,
} from '../../helpers.js';
import type { IntersectionTypeNode, ContractTypeNode } from '@contractkit/core';

function intersectionType(...members: ContractTypeNode[]): IntersectionTypeNode {
    return { kind: 'intersection', members };
}

describe('renderTsScalar', () => {
    it('maps time to string', () => {
        expect(renderTsScalar('time')).toBe('string');
    });

    it('throws on an unmapped scalar name', () => {
        expect(() => renderTsScalar('quaternion' as any)).toThrow(/unmapped scalar 'quaternion'/);
    });
});

describe('generateMarkdown', () => {
    // ─── Basic structure ─────────────────────────────────────────

    describe('document structure', () => {
        it('generates API Reference heading', () => {
            const output = generateMarkdown({ contractRoots: [], opRoots: [] });
            expect(output).toContain('# API Reference');
        });

        it('uses the title as the heading when one is given', () => {
            const output = generateMarkdown({ contractRoots: [], opRoots: [], title: 'Pet Store API' });
            expect(output).toMatch(/^# Pet Store API\n/);
            expect(output).not.toContain('# API Reference');
        });

        it('keeps a multi-line title on the heading line', () => {
            const output = generateMarkdown({ contractRoots: [], opRoots: [], title: '  Pet\n  Store  ' });
            expect(output).toMatch(/^# Pet Store\n/);
        });

        it('falls back to API Reference for a blank title', () => {
            const output = generateMarkdown({ contractRoots: [], opRoots: [], title: '   ' });
            expect(output).toMatch(/^# API Reference\n/);
        });

        it('includes Endpoints section when ops exist', () => {
            const op = opRoot([opRoute('/users', [opOperation('get')])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('## Endpoints');
        });

        it('includes Models section when contracts exist', () => {
            const dto = contractRoot([model('User', [field('id', scalarType('uuid'))])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('## Models');
        });

        it('omits Endpoints section when no ops', () => {
            const output = generateMarkdown({ contractRoots: [], opRoots: [] });
            expect(output).not.toContain('## Endpoints');
        });

        it('omits Models section when no contracts', () => {
            const output = generateMarkdown({ contractRoots: [], opRoots: [] });
            expect(output).not.toContain('## Models');
        });

        it('omits Table of Contents when empty', () => {
            const output = generateMarkdown({ contractRoots: [], opRoots: [] });
            expect(output).not.toContain('## Table of Contents');
        });
    });

    // ─── Table of Contents ──────────────────────────────────────

    describe('table of contents', () => {
        it('renders TOC when endpoints exist', () => {
            const op = opRoot([opRoute('/users', [opOperation('get')])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('## Table of Contents');
            expect(output).toContain('**Endpoints**');
        });

        it('renders TOC when models exist', () => {
            const dto = contractRoot([model('User', [field('id', scalarType('uuid'))])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('## Table of Contents');
            expect(output).toContain('**Models**');
        });

        it('lists endpoints in TOC with verb-based titles', () => {
            const op = opRoot([
                opRoute('/users', [opOperation('get', { description: 'List all users' }), opOperation('post', { description: 'Create a user' })]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('[List all users]');
            expect(output).toContain('[Create a user]');
        });

        it('lists models in TOC', () => {
            const dto = contractRoot([model('User', [field('id', scalarType('uuid'))]), model('Order', [field('id', scalarType('uuid'))])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('- [User](#user)');
            expect(output).toContain('- [Order](#order)');
        });

        it('groups endpoints by area in collapsible TOC section', () => {
            const op = opRoot([opRoute('/ledger/accounts', [opOperation('get')])], 'ledger.op', { area: 'ledger' });
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('<summary><strong>Ledger</strong> (1)</summary>');
        });

        it('groups models by area in collapsible TOC section', () => {
            const dto = contractRoot([model('LedgerAccount', [field('id', scalarType('uuid'))])], 'ledger.ck');
            (dto as any).meta = { area: 'ledger' };
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('<summary><strong>Ledger</strong> (1)</summary>');
        });

        it('labels an area group from areaLabels, in the TOC and the section heading', () => {
            const op = opRoot([opRoute('/speech', [opOperation('post')])], 'openai.op', { area: 'openai' });
            const output = generateMarkdown({ contractRoots: [], opRoots: [op], areaLabels: { openai: 'OpenAI' } });
            expect(output).toContain('<summary><strong>OpenAI</strong> (1)</summary>');
            expect(output).toContain('### OpenAI');
            expect(output).not.toContain('Openai');
        });

        it('shows endpoint count per area in TOC', () => {
            const op = opRoot([opRoute('/ledger/accounts', [opOperation('get'), opOperation('post')])], 'ledger.op', { area: 'ledger' });
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('<summary><strong>Ledger</strong> (2)</summary>');
        });

        it('does not wrap ungrouped endpoints in collapsible section', () => {
            const op = opRoot([opRoute('/health', [opOperation('get')])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('- [List health]');
            // Should not have <details> in the TOC for ungrouped items
            const tocSection = output.slice(output.indexOf('**Endpoints**'), output.indexOf('---'));
            expect(tocSection).not.toContain('<details>');
        });
    });

    // ─── Area grouping ──────────────────────────────────────────

    describe('area grouping', () => {
        it('renders area heading for endpoints', () => {
            const op = opRoot([opRoute('/ledger/accounts', [opOperation('get')])], 'ledger.op', { area: 'ledger' });
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('### Ledger');
        });

        it('uses #### for grouped endpoint titles', () => {
            const op = opRoot([opRoute('/ledger/accounts', [opOperation('get')])], 'ledger.op', { area: 'ledger' });
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('#### List ledger accounts');
        });

        it('renders area heading for models', () => {
            const dto = contractRoot([model('LedgerAccount', [field('id', scalarType('uuid'))])], 'ledger.ck');
            (dto as any).meta = { area: 'ledger' };
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('### Ledger');
            expect(output).toContain('#### LedgerAccount');
        });

        it('uses ### for ungrouped endpoints (no area)', () => {
            const op = opRoot([opRoute('/users', [opOperation('get')])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('### List users');
        });

        it('uses ### for ungrouped models (no area)', () => {
            const dto = contractRoot([model('User', [field('id', scalarType('uuid'))])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('### User');
            expect(output).not.toContain('#### User');
        });

        it('groups endpoints from multiple files by area', () => {
            const op1 = opRoot([opRoute('/ledger/accounts', [opOperation('get')])], 'ledger.op', { area: 'ledger' });
            const op2 = opRoot([opRoute('/capital/offers', [opOperation('get')])], 'capital.op', { area: 'capital' });
            const output = generateMarkdown({ contractRoots: [], opRoots: [op1, op2] });
            expect(output).toContain('### Ledger');
            expect(output).toContain('### Capital');
        });

        it('places ungrouped endpoints before grouped ones', () => {
            const ungrouped = opRoot([opRoute('/health', [opOperation('get')])]);
            const grouped = opRoot([opRoute('/ledger/accounts', [opOperation('get')])], 'ledger.op', { area: 'ledger' });
            const output = generateMarkdown({ contractRoots: [], opRoots: [ungrouped, grouped] });
            const healthPos = output.indexOf('List health');
            const ledgerPos = output.indexOf('### Ledger');
            expect(healthPos).toBeLessThan(ledgerPos);
        });
    });

    // ─── Title derivation ───────────────────────────────────────

    describe('title derivation', () => {
        it('uses op.description as title', () => {
            const op = opRoot([opRoute('/users', [opOperation('get', { description: 'list all users' })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('### List all users');
        });

        it('normalizes third-person verbs to imperative mood', () => {
            const op = opRoot([opRoute('/accounts', [opOperation('post', { description: 'Creates a new account' })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('### Create a new account');
        });

        it('normalizes "Lists" to "List"', () => {
            const op = opRoot([opRoute('/accounts', [opOperation('get', { description: 'Lists all accounts' })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('### List all accounts');
        });

        it('normalizes "Finalizes" to "Finalize"', () => {
            const op = opRoot([opRoute('/tx', [opOperation('post', { description: 'Finalizes a transaction' })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('### Finalize a transaction');
        });

        it('preserves words ending in ss (e.g. Process)', () => {
            const op = opRoot([opRoute('/cache', [opOperation('post', { description: 'Process cache queue' })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('### Process cache queue');
        });

        it('derives title from service method name', () => {
            const op = opRoot([opRoute('/users', [opOperation('post', { service: 'UserService.createUser' })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('### Create user');
        });

        it('falls back to method + path', () => {
            const op = opRoot([opRoute('/users', [opOperation('get')])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('### List users');
        });

        it('falls back for delete to Delete verb', () => {
            const op = opRoot([opRoute('/users/{id}', [opOperation('delete')], [opParam('id', scalarType('uuid'))])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('### Delete users');
        });

        it('strips path params from fallback title', () => {
            const op = opRoot([opRoute('/users/{id}/posts', [opOperation('get')], [opParam('id', scalarType('uuid'))])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('### List users posts');
        });
    });

    // ─── Method + path badge ────────────────────────────────────

    describe('method and path badge', () => {
        it('renders method and path as compact badge line', () => {
            const op = opRoot([opRoute('/users', [opOperation('get')])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('**`GET`** `/users`');
        });

        it('uppercases the method', () => {
            const op = opRoot([opRoute('/users', [opOperation('post')])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('**`POST`** `/users`');
        });
    });

    // ─── Endpoint rendering ──────────────────────────────────────

    describe('endpoints', () => {
        it('renders SDK method name in GitHub admonition', () => {
            const op = opRoot([opRoute('/users', [opOperation('get')])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('> [!NOTE]');
            expect(output).toContain('> SDK method: `getUsers`');
        });

        it('uses explicit sdk name when provided', () => {
            const op = opRoot([opRoute('/users', [opOperation('get', { sdk: 'listAllUsers' })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('> SDK method: `listAllUsers`');
        });

        it('derives the method name from name: the way the TypeScript SDK does', () => {
            const op = opRoot([opRoute('/auth/token', [opOperation('post', { name: 'Request token' })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('> SDK method: `requestToken`');
            expect(output).not.toContain('postAuthToken');
        });

        it('splits name: on hyphens and underscores as well as spaces', () => {
            const op = opRoot([opRoute('/users', [opOperation('get', { name: 'list all_users-now' })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('> SDK method: `listAllUsersNow`');
        });

        it('prefers sdk: over name:', () => {
            const op = opRoot([opRoute('/users', [opOperation('get', { sdk: 'listAllUsers', name: 'Fetch users' })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('> SDK method: `listAllUsers`');
        });

        it('reports a security floor stated once in the file options', () => {
            // How most real contracts state it: once in `options`, cascading to every operation.
            const op = { ...opRoot([opRoute('/users', [opOperation('get')])]), security: { policy: 'platform.view' } };
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('Security: authenticated (policy: platform.view)');
        });

        it('lets a route and then an operation override the file floor', () => {
            const routeOverride = { ...opRoute('/admin', [opOperation('get')]), security: { policy: 'platform.manage' } };
            const opOverride = opRoute('/health', [opOperation('get', { security: 'none' })]);
            const op = { ...opRoot([routeOverride, opOverride]), security: { policy: 'platform.view' } };
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('Security: authenticated (policy: platform.manage)');
            expect(output).toContain('Security: public');
            expect(output).not.toContain('policy: platform.view');
        });

        it('derives method name with path params', () => {
            const op = opRoot([opRoute('/users/{id}', [opOperation('get')], [opParam('id', scalarType('uuid'))])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('> SDK method: `getUsersById`');
        });
    });

    // ─── Unified attributes table ───────────────────────────────

    describe('unified attributes table', () => {
        it('notes the wire form of a bigint parameter', () => {
            const op = opRoot([opRoute('/orders/{orderId}', [opOperation('get')], [opParam('orderId', scalarType('bigint'))])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('| `orderId` | `bigint` | Yes | Path parameter. *sent as a digit string, "123" or "123n"* |');
        });

        it('renders path params in attributes table', () => {
            const op = opRoot([opRoute('/users/{userId}', [opOperation('get')], [opParam('userId', scalarType('uuid'))])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('#### Attributes');
            expect(output).toContain('| `userId` | `string` | Yes | Path parameter. |');
        });

        it('renders query params in same attributes table', () => {
            const op = opRoot([
                opRoute('/users', [
                    opOperation('get', {
                        query: [opParam('page', scalarType('int')), opParam('limit', scalarType('int'))],
                    }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('| `page` | `number` | Yes |');
            expect(output).toContain('| `limit` | `number` | Yes |');
        });

        it('merges path and query params in one table', () => {
            const op = opRoot([
                opRoute(
                    '/users/{id}/posts',
                    [
                        opOperation('get', {
                            query: [opParam('page', scalarType('int'))],
                        }),
                    ],
                    [opParam('id', scalarType('uuid'))],
                ),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            // Should have exactly one Attributes heading and table
            const attrCount = output.match(/Attributes\n/g)?.length ?? 0;
            expect(attrCount).toBe(1);
            expect(output).toContain('| `id` | `string` | Yes | Path parameter. |');
            expect(output).toContain('| `page` | `number` | Yes |');
        });

        it('sorts path params before query params', () => {
            const op = opRoot([
                opRoute(
                    '/users/{id}',
                    [
                        opOperation('get', {
                            query: [opParam('page', scalarType('int'))],
                        }),
                    ],
                    [opParam('id', scalarType('uuid'))],
                ),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            const idPos = output.indexOf('`id`');
            const pagePos = output.indexOf('`page`');
            expect(idPos).toBeLessThan(pagePos);
        });

        it('resolves string query reference to model fields', () => {
            const dto = contractRoot([
                model('Pagination', [
                    field('page', scalarType('int'), { description: 'Page number' }),
                    field('limit', scalarType('int'), { optional: true, description: 'Items per page' }),
                ]),
            ]);
            const op = opRoot([opRoute('/users', [opOperation('get', { query: 'Pagination' })])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [op] });
            expect(output).toContain('| `page` | `number` | Yes | Page number |');
            expect(output).toContain('| `limit` | `number` | No | Items per page |');
        });

        it('marks a defaulted query param as not required', () => {
            const dto = contractRoot([model('Pagination', [field('page', scalarType('int'), { default: 1 })])]);
            const op = opRoot([
                opRoute('/users', [opOperation('get', { query: [opParam('limit', scalarType('int'), { default: 20 })] })]),
                opRoute('/posts', [opOperation('get', { query: 'Pagination' })]),
            ]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [op] });
            expect(output).toContain('| `limit` | `number` | No |');
            expect(output).toContain('| `page` | `number` | No |');
        });

        it('resolves ref query type to model fields', () => {
            const dto = contractRoot([model('Pagination', [field('page', scalarType('int'))])]);
            const op = opRoot([opRoute('/users', [opOperation('get', { query: refType('Pagination') })])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [op] });
            expect(output).toContain('| `page` | `number` | Yes |');
        });

        it('resolves intersection query to flattened fields', () => {
            const dto = contractRoot([model('Pagination', [field('page', scalarType('int'), { description: 'Page number' })])]);
            const query = intersectionType(
                refType('Pagination'),
                inlineObjectType([field('status', enumType('active', 'inactive'), { optional: true })]),
            );
            const op = opRoot([opRoute('/users', [opOperation('get', { query })])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [op] });
            expect(output).toContain('| `page` | `number` | Yes | Page number |');
            expect(output).toContain('| `status` |');
        });

        it('omits Attributes section when no params', () => {
            const op = opRoot([opRoute('/health', [opOperation('get')])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).not.toContain('Attributes');
        });
    });

    // ─── Request body ───────────────────────────────────────────

    describe('request body', () => {
        it('renders request body subheading with content type', () => {
            const op = opRoot([opRoute('/users', [opOperation('post', { request: opRequest('CreateUser') })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('Request body (`application/json`)');
        });

        it('renders reference-style text for ref body', () => {
            const op = opRoot([opRoute('/users', [opOperation('post', { request: opRequest('CreateUser') })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('Accepts a [CreateUser](#createuser) object.');
        });

        it('does not expand ref body into inline field table', () => {
            const dto = contractRoot([
                model('CreateUser', [
                    field('name', scalarType('string'), { description: 'The user name' }),
                    field('email', scalarType('email'), { description: 'The user email' }),
                ]),
            ]);
            const op = opRoot([opRoute('/users', [opOperation('post', { request: opRequest('CreateUser') })])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [op] });
            // Should reference the model, NOT expand fields inline
            expect(output).toContain('Accepts a [CreateUser](#createuser) object.');
            // Only check the endpoint section (before ## Models)
            const endpointSection = output.slice(output.indexOf('## Endpoints'), output.indexOf('## Models'));
            const reqSection = endpointSection.slice(endpointSection.indexOf('Request body'));
            // No field table in the request body section
            expect(reqSection).not.toContain('| `name`');
            expect(reqSection).not.toContain('| `email`');
        });

        it('expands inline object body into field table', () => {
            const bodyType = inlineObjectType([
                field('name', scalarType('string'), { description: 'The user name' }),
                field('email', scalarType('email'), { description: 'The user email' }),
            ]);
            const op = opRoot([opRoute('/users', [opOperation('post', { request: { bodies: [{ contentType: 'application/json', bodyType }] } })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('| `name` | `string` | Yes | The user name |');
            expect(output).toContain('| `email` | `string` | Yes | The user email |');
        });

        it('excludes readonly fields from inline object request body', () => {
            const bodyType = inlineObjectType([
                field('id', scalarType('uuid'), { visibility: 'readonly' }),
                field('name', scalarType('string'), { description: 'The user name' }),
            ]);
            const op = opRoot([opRoute('/users', [opOperation('post', { request: { bodies: [{ contentType: 'application/json', bodyType }] } })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('| `name`');
            expect(output).not.toContain('| `id`');
        });

        it('renders reference for unresolvable ref', () => {
            const op = opRoot([opRoute('/users', [opOperation('post', { request: opRequest('UnknownType') })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('Accepts a [UnknownType](#unknowntype) object.');
        });
    });

    // ─── Response rendering ─────────────────────────────────────

    describe('responses', () => {
        it('renders response subheading', () => {
            const op = opRoot([
                opRoute('/users', [
                    opOperation('get', {
                        responses: [opResponse(200, 'User', 'application/json')],
                    }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('Response');
        });

        it('renders status code with reference-style text', () => {
            const op = opRoot([
                opRoute('/users', [
                    opOperation('get', {
                        responses: [opResponse(200, 'User', 'application/json')],
                    }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('`200 OK` — Returns a [User](#user) object.');
        });

        it('labels a text/event-stream body as a stream of its event type', () => {
            const op = opRoot([opRoute('/feed', [opOperation('get', { responses: [opResponse(200, 'User', 'text/event-stream')] })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('`200 OK` — Returns a stream of [User](#user) events (Server-Sent Events).');
        });

        it('labels a stream of inline-object events before their attributes', () => {
            const event = inlineObjectType([field('text', scalarType('string'))]);
            const op = opRoot([opRoute('/feed', [opOperation('get', { responses: [opResponse(200, event, 'text/event-stream')] })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('`200 OK` — Returns a stream of events, each with these attributes:');
        });

        it('lists every declared mime for a status', () => {
            const op = opRoot([
                opRoute('/art', [
                    opOperation('get', {
                        responses: [
                            {
                                statusCode: 200,
                                hasBlock: true,
                                bodies: [
                                    { contentType: 'image/png', bodyType: { kind: 'scalar', name: 'binary' } },
                                    { contentType: 'image/jpeg', bodyType: { kind: 'scalar', name: 'binary' } },
                                ],
                            },
                        ],
                    }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('`image/png`');
            expect(output).toContain('`image/jpeg`');
        });

        it('renders 204 no content without body', () => {
            const op = opRoot([
                opRoute('/users/{id}', [opOperation('delete', { responses: [opResponse(204)] })], [opParam('id', scalarType('uuid'))]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('`204 No Content`');
        });

        it('renders response headers table', () => {
            const op = opRoot([
                opRoute('/transfers/{id}', [
                    opOperation('get', {
                        responses: [
                            {
                                statusCode: 200,
                                hasBlock: true,
                                bodies: [{ contentType: 'application/json', bodyType: { kind: 'ref', name: 'Transfer' } }],
                                headers: [
                                    { name: 'preference-applied', optional: true, type: scalarType('string') },
                                    { name: 'etag', optional: false, type: scalarType('string'), description: 'cache validator' },
                                ],
                            },
                        ],
                    }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('Response headers:');
            expect(output).toContain('| `preference-applied` |');
            expect(output).toContain('| `etag` |');
            expect(output).toContain('*(required)*');
            expect(output).toContain('cache validator');
        });

        it('renders 201 Created status text', () => {
            const op = opRoot([
                opRoute('/users', [
                    opOperation('post', {
                        responses: [opResponse(201, 'User', 'application/json')],
                    }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('`201 Created`');
        });

        it('does not expand ref response body inline', () => {
            const dto = contractRoot([
                model('User', [
                    field('id', scalarType('uuid'), { visibility: 'readonly', description: 'The user ID' }),
                    field('name', scalarType('string'), { description: 'The user name' }),
                ]),
            ]);
            const op = opRoot([
                opRoute('/users', [
                    opOperation('get', {
                        responses: [opResponse(200, 'User', 'application/json')],
                    }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [op] });
            // Should reference the model, NOT expand fields inline
            expect(output).toContain('`200 OK` — Returns a [User](#user) object.');
            // Only check the endpoint section (before ## Models)
            const endpointSection = output.slice(output.indexOf('## Endpoints'), output.indexOf('## Models'));
            const respSection = endpointSection.slice(endpointSection.indexOf('Response'));
            expect(respSection).not.toContain('| `id`');
            expect(respSection).not.toContain('| `name`');
        });

        it('expands inline object response body into field table', () => {
            const bodyType = inlineObjectType([
                field('id', scalarType('uuid'), { visibility: 'readonly', description: 'The ID' }),
                field('status', scalarType('string'), { description: 'The status' }),
            ]);
            const op = opRoot([
                opRoute('/users', [
                    opOperation('get', {
                        responses: [{ statusCode: 200, hasBlock: true, bodies: [{ contentType: 'application/json', bodyType }] }],
                    }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('`200 OK`');
            expect(output).toContain('| `id` | `string` | Yes | The ID. *read-only* |');
            expect(output).toContain('| `status` | `string` | Yes | The status |');
        });

        it('renders array response as list reference', () => {
            const op = opRoot([
                opRoute('/users', [
                    opOperation('get', {
                        responses: [opResponse(200, 'array(User)', 'application/json')],
                    }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('Returns a list of [User](#user) objects.');
        });

        it('renders union response as alternatives', () => {
            const bodyType = unionType(refType('SimpleResult'), refType('DetailedResult'));
            const op = opRoot([
                opRoute('/search', [
                    opOperation('get', {
                        responses: [{ statusCode: 200, hasBlock: true, bodies: [{ contentType: 'application/json', bodyType }] }],
                    }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('[SimpleResult](#simpleresult) or [DetailedResult](#detailedresult)');
        });
    });

    // ─── Model rendering ────────────────────────────────────────

    describe('models', () => {
        it('renders model name as heading', () => {
            const dto = contractRoot([model('User', [field('id', scalarType('uuid'))])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('### User');
        });

        it('renders model description as blockquote', () => {
            const dto = contractRoot([model('User', [field('id', scalarType('uuid'))], { description: 'A user object' })]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('> A user object');
        });

        it('renders extends link for base model', () => {
            const dto = contractRoot([model('Admin', [field('role', scalarType('string'))], { bases: ['User'] })]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('Extends [`User`](#user)');
        });

        it('renders comma-separated links for multi-base inheritance', () => {
            const dto = contractRoot([
                model('A', [field('a', scalarType('string'))]),
                model('B', [field('b', scalarType('int'))]),
                model('Test5', [field('e', scalarType('string'))], { bases: ['A', 'B'] }),
            ]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('Extends [`A`](#a), [`B`](#b)');
        });

        it('uses Attribute column header', () => {
            const dto = contractRoot([model('User', [field('id', scalarType('uuid'))])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('| Attribute | Type | Required | Description |');
        });

        it('renders fields table with types', () => {
            const dto = contractRoot([
                model('User', [field('id', scalarType('uuid')), field('name', scalarType('string')), field('email', scalarType('email'))]),
            ]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('| `id` | `string` | Yes |');
            expect(output).toContain('| `name` | `string` | Yes |');
            expect(output).toContain('| `email` | `string` | Yes |');
        });

        it('renders duration field as string type', () => {
            const dto = contractRoot([model('Task', [field('timeout', scalarType('duration'))])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('| `timeout` | `string` | Yes |');
        });

        it('documents a decimal field as Decimal, not unknown', () => {
            const dto = contractRoot([model('Payslip', [field('gross', scalarType('decimal'))])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('| `gross` | `Decimal` | Yes |');
        });

        it('keeps bigint as the type but notes that it travels as a digit string', () => {
            // The type column is what a generated client works with; a reader writing their own
            // client needs to know the wire carries a string, which the column cannot say.
            const dto = contractRoot([
                model('Order', [
                    field('quantity', scalarType('bigint')),
                    field('batches', arrayType(scalarType('bigint')), { description: 'Batch sizes' }),
                    field('name', scalarType('string')),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('| `quantity` | `bigint` | Yes | *sent as a digit string, "123" or "123n"* |');
            expect(output).toContain('| `batches` | `bigint[]` | Yes | Batch sizes. *sent as a digit string, "123" or "123n"* |');
            expect(output).toContain('| `name` | `string` | Yes |  |');
        });

        it('notes a bigint type alias below its declaration', () => {
            const lines = renderModelBody(model('Snowflake', [], { type: scalarType('bigint') }), githubDialect);
            expect(lines).toContain('A `bigint` here is sent as a digit string, "123" or "123n".');
        });

        it('leaves the note to the referenced model rather than repeating it on every reference', () => {
            const dto = contractRoot([
                model('Ledger', [field('total', scalarType('bigint'))]),
                model('Statement', [field('ledger', refType('Ledger'))]),
            ]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('| `ledger` | `Ledger` | Yes |  |');
        });

        it('marks optional fields as not required', () => {
            const dto = contractRoot([model('User', [field('bio', scalarType('string'), { optional: true })])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('| `bio` | `string` | No |');
        });

        it('includes visibility modifiers in description', () => {
            const dto = contractRoot([
                model('User', [
                    field('id', scalarType('uuid'), { visibility: 'readonly' }),
                    field('password', scalarType('string'), { visibility: 'writeonly' }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('*read-only*');
            expect(output).toContain('*write-only*');
        });

        it('includes default values in description', () => {
            const dto = contractRoot([
                model('Config', [field('active', scalarType('boolean'), { default: true }), field('pageSize', scalarType('int'), { default: 25 })]),
            ]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('default: `true`');
            expect(output).toContain('default: `25`');
        });

        it('includes field description text', () => {
            const dto = contractRoot([model('User', [field('name', scalarType('string'), { description: 'The user name' })])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('The user name');
        });

        it('renders type alias as code block', () => {
            const dto = contractRoot([model('Status', [], { type: enumType('active', 'inactive') })]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain("type Status = 'active' | 'inactive'");
        });

        it('includes nullable modifier', () => {
            const dto = contractRoot([model('User', [field('bio', scalarType('string'), { nullable: true, optional: true })])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('*nullable*');
        });
    });

    // ─── Multiple files combined ─────────────────────────────────

    describe('combining multiple files', () => {
        it('merges endpoints from multiple op files', () => {
            const op1 = opRoot([opRoute('/users', [opOperation('get')])]);
            const op2 = opRoot([opRoute('/orders', [opOperation('get')])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op1, op2] });
            expect(output).toContain('**`GET`** `/users`');
            expect(output).toContain('**`GET`** `/orders`');
        });

        it('merges models from multiple contract files', () => {
            const dto1 = contractRoot([model('User', [field('id', scalarType('uuid'))])]);
            const dto2 = contractRoot([model('Order', [field('id', scalarType('uuid'))])]);
            const output = generateMarkdown({ contractRoots: [dto1, dto2], opRoots: [] });
            expect(output).toContain('### User');
            expect(output).toContain('### Order');
        });

        it('merges endpoints from same area into one group', () => {
            const op1 = opRoot([opRoute('/ledger/accounts', [opOperation('get')])], 'ledger.op', { area: 'ledger' });
            const op2 = opRoot([opRoute('/ledger/transactions', [opOperation('get')])], 'ledger.transactions.op', { area: 'ledger' });
            const output = generateMarkdown({ contractRoots: [], opRoots: [op1, op2] });
            const matches = output.match(/### Ledger/g);
            expect(matches).toHaveLength(1);
            expect(output).toContain('**`GET`** `/ledger/accounts`');
            expect(output).toContain('**`GET`** `/ledger/transactions`');
        });
    });

    // ─── Formatting ─────────────────────────────────────────────

    describe('formatting', () => {
        it('renders horizontal rules between endpoints', () => {
            const op = opRoot([opRoute('/users', [opOperation('get'), opOperation('post')])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            const endpointsSection = output.slice(output.indexOf('## Endpoints'));
            expect(endpointsSection).toContain('\n---\n');
        });

        it('escapes pipe characters in enum types within tables', () => {
            const dto = contractRoot([model('User', [field('status', enumType('active', 'inactive'))])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            // The pipe in 'active' | 'inactive' must be escaped as \|
            expect(output).toContain("'active' \\| 'inactive'");
            // Should NOT contain unescaped pipe that breaks the table
            expect(output).not.toContain("'active' | 'inactive'");
        });

        it('escapes pipe characters in union types within tables', () => {
            const dto = contractRoot([model('User', [field('value', unionType(scalarType('string'), scalarType('number')))])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('string \\| number');
        });

        it('escapes pipe characters in endpoint attribute types', () => {
            const op = opRoot([
                opRoute('/users', [
                    opOperation('get', {
                        query: [opParam('sort', enumType('asc', 'desc'))],
                    }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain("'asc' \\| 'desc'");
        });

        it('wraps endpoint attributes table in collapsed details', () => {
            const op = opRoot([opRoute('/users/{id}', [opOperation('get')], [opParam('id', scalarType('uuid'))])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('<details>');
            expect(output).toContain('<summary>Attributes (1)</summary>');
            expect(output).toContain('</details>');
        });

        it('wraps inline object request body fields in collapsed details', () => {
            const bodyType = inlineObjectType([field('name', scalarType('string')), field('email', scalarType('email'))]);
            const op = opRoot([opRoute('/users', [opOperation('post', { request: { bodies: [{ contentType: 'application/json', bodyType }] } })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('<summary>Attributes (2)</summary>');
        });

        it('wraps inline object response body fields in collapsed details', () => {
            const bodyType = inlineObjectType([field('id', scalarType('uuid')), field('name', scalarType('string'))]);
            const op = opRoot([
                opRoute('/users', [
                    opOperation('get', {
                        responses: [{ statusCode: 200, hasBlock: true, bodies: [{ contentType: 'application/json', bodyType }] }],
                    }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('<summary>Attributes (2)</summary>');
        });

        it('wraps model fields in collapsed details', () => {
            const dto = contractRoot([
                model('User', [field('id', scalarType('uuid')), field('name', scalarType('string')), field('email', scalarType('email'))]),
            ]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            expect(output).toContain('<summary>Attributes (3)</summary>');
        });

        it('wraps TOC area groups in collapsible details', () => {
            const op = opRoot([opRoute('/ledger/accounts', [opOperation('get')])], 'ledger.op', { area: 'ledger' });
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            const tocSection = output.slice(output.indexOf('**Endpoints**'), output.indexOf('---'));
            expect(tocSection).toContain('<details>');
            expect(tocSection).toContain('</details>');
        });
    });
});

describe('route modifiers', () => {
    describe('internal', () => {
        it('excludes an internal operation from the output', () => {
            const op = opRoot([
                opRoute('/users', [
                    opOperation('get', { responses: [opResponse(200)] }),
                    opOperation('post', { modifiers: ['internal'], responses: [opResponse(201)] }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('**`GET`** `/users`');
            expect(output).not.toContain('**`POST`** `/users`');
        });

        it('includes internal operations when includeInternal is true', () => {
            const op = opRoot([
                opRoute('/users', [
                    opOperation('get', { responses: [opResponse(200)] }),
                    opOperation('post', { modifiers: ['internal'], responses: [opResponse(201)] }),
                ]),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op], includeInternal: true });
            expect(output).toContain('**`GET`** `/users`');
            expect(output).toContain('**`POST`** `/users`');
        });

        it('excludes all operations when route is internal', () => {
            const op = opRoot([
                opRoute(
                    '/admin/users',
                    [opOperation('get', { responses: [opResponse(200)] }), opOperation('delete', { responses: [opResponse(204)] })],
                    undefined,
                    ['internal'],
                ),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).not.toContain('`/admin/users`');
        });

        it('operation-level override on internal route makes that operation visible', () => {
            const op = opRoot([
                opRoute(
                    '/admin/users',
                    [
                        opOperation('get', { modifiers: ['deprecated'], responses: [opResponse(200)] }),
                        opOperation('post', { responses: [opResponse(201)] }),
                    ],
                    undefined,
                    ['internal'],
                ),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('**`GET`** `/admin/users`');
            expect(output).not.toContain('**`POST`** `/admin/users`');
        });

        it('does not count internal operations in TOC group summary', () => {
            const op = opRoot(
                [
                    opRoute('/ledger/accounts', [
                        opOperation('get', { responses: [opResponse(200)] }),
                        opOperation('post', { modifiers: ['internal'], responses: [opResponse(201)] }),
                    ]),
                ],
                'ledger.op',
                { area: 'ledger' },
            );
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            // Only 1 public operation — summary should say (1), not (2)
            expect(output).toContain('<strong>Ledger</strong> (1)');
        });
    });

    describe('deprecated', () => {
        it('renders a warning admonition for a deprecated operation', () => {
            const op = opRoot([opRoute('/users', [opOperation('get', { modifiers: ['deprecated'], responses: [opResponse(200)] })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).toContain('> [!WARNING]');
            expect(output).toContain('**Deprecated**');
        });

        it('does not render a warning admonition for a normal operation', () => {
            const op = opRoot([opRoute('/users', [opOperation('get', { responses: [opResponse(200)] })])]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            expect(output).not.toContain('> [!WARNING]');
        });

        it('cascades route-level deprecated to operations', () => {
            const op = opRoot([
                opRoute(
                    '/users',
                    [opOperation('get', { responses: [opResponse(200)] }), opOperation('post', { responses: [opResponse(201)] })],
                    undefined,
                    ['deprecated'],
                ),
            ]);
            const output = generateMarkdown({ contractRoots: [], opRoots: [op] });
            // Both operations inherit deprecated from route — both get the warning
            const warningCount = (output.match(/> \[\!WARNING\]/g) ?? []).length;
            expect(warningCount).toBe(2);
        });
    });
});

describe('model filtering by public reachability', () => {
    it('excludes models only referenced by internal operations', () => {
        const dto = contractRoot([model('WebhookPayload', [field('event', scalarType('string'))])]);
        const op = opRoot([
            opRoute(
                '/webhooks/internal',
                [
                    opOperation('post', {
                        request: opRequest('WebhookPayload'),
                        responses: [opResponse(204)],
                    }),
                ],
                undefined,
                ['internal'],
            ),
        ]);
        const output = generateMarkdown({ contractRoots: [dto], opRoots: [op] });
        expect(output).not.toContain('WebhookPayload');
    });

    it('includes models referenced by at least one public operation', () => {
        const dto = contractRoot([model('User', [field('id', scalarType('string'))])]);
        const op = opRoot([opRoute('/users', [opOperation('get', { responses: [opResponse(200, 'User')] })])]);
        const output = generateMarkdown({ contractRoots: [dto], opRoots: [op] });
        expect(output).toContain('User');
    });

    it('includes models reachable transitively through a public op reference', () => {
        const dto = contractRoot([model('Order', [field('item', refType('OrderItem'))]), model('OrderItem', [field('sku', scalarType('string'))])]);
        const op = opRoot([opRoute('/orders', [opOperation('get', { responses: [opResponse(200, 'Order')] })])]);
        const output = generateMarkdown({ contractRoots: [dto], opRoots: [op] });
        expect(output).toContain('Order');
        expect(output).toContain('OrderItem');
    });

    it('excludes transitively-internal-only models even if named by another internal op', () => {
        const dto = contractRoot(
            [model('InternalPayload', [field('data', scalarType('string'))]), model('InternalChild', [field('x', scalarType('number'))])],
            'webhooks.ck',
        );
        const op = opRoot([
            opRoute(
                '/internal/hook',
                [
                    opOperation('post', {
                        request: opRequest('InternalPayload'),
                        responses: [opResponse(204)],
                    }),
                ],
                undefined,
                ['internal'],
            ),
        ]);
        const output = generateMarkdown({ contractRoots: [dto], opRoots: [op] });
        expect(output).not.toContain('InternalPayload');
        expect(output).not.toContain('InternalChild');
    });

    it('shows all models when no .op files are present', () => {
        const dto = contractRoot([model('Standalone', [field('x', scalarType('string'))])]);
        const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
        expect(output).toContain('Standalone');
    });

    it('keeps public model when shared by both internal and public ops', () => {
        const dto = contractRoot([model('SharedModel', [field('id', scalarType('string'))])]);
        const op = opRoot([
            opRoute('/public', [opOperation('get', { responses: [opResponse(200, 'SharedModel')] })]),
            opRoute(
                '/internal',
                [
                    opOperation('post', {
                        request: opRequest('SharedModel'),
                        responses: [opResponse(204)],
                    }),
                ],
                undefined,
                ['internal'],
            ),
        ]);
        const output = generateMarkdown({ contractRoots: [dto], opRoots: [op] });
        expect(output).toContain('SharedModel');
    });

    // ─── Table cell escaping ────────────────────────────────────────

    describe('table cell escaping', () => {
        it('collapses embedded newlines in a field description into <br> without breaking the row', () => {
            const dto = contractRoot([model('User', [field('name', scalarType('string'), { description: 'First line\nSecond line' })])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            const row = output.split('\n').find(l => l.startsWith('| `name`'));
            expect(row).toBeDefined();
            // The whole cell content stays on a single table row.
            expect(row).toContain('First line<br>Second line');
            // No raw newline leaked into the description that would terminate the row early.
            expect(row).not.toContain('First line\n');
        });

        it('escapes pipe characters in a field description', () => {
            const dto = contractRoot([model('User', [field('name', scalarType('string'), { description: 'a | b' })])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            const row = output.split('\n').find(l => l.startsWith('| `name`'));
            expect(row).toBeDefined();
            expect(row).toContain('a \\| b');
        });
    });

    // ─── Scalar type rendering ──────────────────────────────────────

    describe('scalar type rendering', () => {
        it('documents an interval field as string, not unknown', () => {
            const dto = contractRoot([model('Booking', [field('window', scalarType('interval'))])]);
            const output = generateMarkdown({ contractRoots: [dto], opRoots: [] });
            const row = output.split('\n').find(l => l.startsWith('| `window`'));
            expect(row).toBeDefined();
            expect(row).toContain('| `string` |');
            expect(row).not.toContain('unknown');
        });
    });
});

// ─── The dialect seam ───────────────────────────────────────

describe('rendering dialect', () => {
    /** A dialect that renders callouts as fenced blocks and knows about one model page. */
    const stub: MarkdownDialect = {
        admonition: block => [`:::${block.kind}${block.title ? `[${block.title}]` : ''}`, ...block.lines, ':::'],
        modelLink: name => (name === 'User' ? './user.md' : undefined),
    };

    describe('githubDialect', () => {
        it('folds a title into the first line, continuing the sentence from it', () => {
            expect(githubDialect.admonition({ kind: 'warning', title: 'Deprecated', lines: ['This is going away.'] })).toEqual([
                '> [!WARNING]',
                '> **Deprecated** — this is going away.',
            ]);
        });

        it('keeps an untitled callout as one soft-wrapped paragraph', () => {
            expect(githubDialect.admonition({ kind: 'note', lines: ['One', 'Two'] })).toEqual(['> [!NOTE]', '> One', '> Two']);
        });

        it('links every model to its in-document anchor, resolvable or not', () => {
            expect(githubDialect.modelLink('CreateUser')).toBe('#createuser');
            expect(githubDialect.modelLink('Unknown')).toBe('#unknown');
        });
    });

    describe('renderEndpointBody', () => {
        const route = opRoute('/users', [opOperation('get', { responses: [opResponse(200, refType('User'))] })]);

        it('leaves the title to the caller', () => {
            const body = renderEndpointBody(route, route.operations[0]!, {
                subHeadingLevel: 2,
                dialect: stub,
                modelIndex: new Map(),
            });
            expect(body[0]).toBe('**`GET`** `/users`');
        });

        it('renders subsections at the requested heading level', () => {
            const body = renderEndpointBody(route, route.operations[0]!, {
                subHeadingLevel: 2,
                dialect: stub,
                modelIndex: new Map(),
            });
            expect(body).toContain('## Response');
        });

        it('routes the SDK note through the dialect', () => {
            const body = renderEndpointBody(route, route.operations[0]!, {
                subHeadingLevel: 2,
                dialect: stub,
                modelIndex: new Map(),
            });
            expect(body).toContain(':::note');
            expect(body).toContain('SDK method: `getUsers`');
        });

        it('titles the deprecation callout through the dialect', () => {
            const deprecated = opRoute('/users', [opOperation('get', { modifiers: ['deprecated'], responses: [opResponse(200)] })]);
            const body = renderEndpointBody(deprecated, deprecated.operations[0]!, {
                subHeadingLevel: 2,
                dialect: stub,
                modelIndex: new Map(),
            });
            expect(body[0]).toBe(':::warning[Deprecated]');
            expect(body[1]).toBe('This endpoint is deprecated and may be removed in a future version.');
        });

        it("links a response model to the dialect's target", () => {
            const body = renderEndpointBody(route, route.operations[0]!, {
                subHeadingLevel: 2,
                dialect: stub,
                modelIndex: new Map(),
            });
            expect(body.join('\n')).toContain('Returns a [User](./user.md) object.');
        });

        it('renders a model the dialect has no page for as plain code', () => {
            const unknown = opRoute('/things', [opOperation('get', { responses: [opResponse(200, refType('Thing'))] })]);
            const body = renderEndpointBody(unknown, unknown.operations[0]!, {
                subHeadingLevel: 2,
                dialect: stub,
                modelIndex: new Map(),
            });
            expect(body.join('\n')).toContain('Returns a `Thing` object.');
        });
    });

    describe('renderModelBody', () => {
        it('leaves the name to the caller', () => {
            const body = renderModelBody(model('User', [field('id', scalarType('uuid'))]), stub);
            expect(body.join('\n')).not.toContain('User\n');
            expect(body).toContain('| Attribute | Type | Required | Description |');
        });

        it('renders a deprecated model as a warning callout', () => {
            const body = renderModelBody(model('User', [field('id', scalarType('uuid'))], { deprecated: true }), githubDialect);
            expect(body[0]).toBe('> [!WARNING]');
            expect(body[1]).toBe('> **Deprecated** — this type is deprecated and may be removed in a future version.');
        });

        it('quotes every line of a multi-line description, so the block quote does not end early', () => {
            const body = renderModelBody(model('User', [], { description: 'A person.\nWith a second line.' }), githubDialect);
            expect(body).toContain('> A person.');
            expect(body).toContain('> With a second line.');
        });

        it('links a base model through the dialect', () => {
            const body = renderModelBody(model('Admin', [field('role', scalarType('string'))], { bases: ['User'] }), stub);
            expect(body).toContain('Extends [`User`](./user.md)');
        });

        it('renders a base with no page as plain code', () => {
            const body = renderModelBody(model('Admin', [field('role', scalarType('string'))], { bases: ['Ghost'] }), stub);
            expect(body).toContain('Extends `Ghost`');
        });
    });

    describe('buildModelIndex', () => {
        it('indexes every model by name across contract roots', () => {
            const index = buildModelIndex([contractRoot([model('User', [])]), contractRoot([model('Order', [])], 'orders.ck')]);
            expect([...index.keys()].sort()).toEqual(['Order', 'User']);
        });
    });
});
