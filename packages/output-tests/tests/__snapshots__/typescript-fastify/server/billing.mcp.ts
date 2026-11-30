// Auto-generated MCP tools
// generated from [billing.ck](../contracts/billing.ck)
import { Injectable, type Container, type Registry } from 'injectkit';
import { z } from 'zod';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { requireMcpPolicy, withMcpUi, type McpToolHandler, type McpToolHandlerMap, type McpToolContext } from '@maroonedsoftware/mcp';
import { PolicyService } from '@maroonedsoftware/policies';
import { MFA_SATISFIED_POLICY } from '@maroonedsoftware/authentication';
import { parseAndValidate } from '@maroonedsoftware/zod';
import { bigIntReplacer } from '@maroonedsoftware/utilities';
import { PaymentService } from '#src/services/payment.service.js';
import { Payment, PaymentFilter, PaymentRef, PaymentScope, SavedSearch, ScopedFilter, SnakeFilter, SnakeHeaders, TenantHeaders, serializeSavedSearch, serializeSnakeFilter } from './schemas/billing.schema.js';

const SearchPaymentsArgs = z.object({ query: PaymentFilter.optional(), headers: TenantHeaders.optional() });
const GetRefundArgs = z.object({ params: PaymentRef });
const SearchPaymentsByDateArgs = z.object({ query: SnakeFilter.optional(), headers: SnakeHeaders.optional() });
const SearchPaymentsScopedArgs = z.object({ query: SnakeFilter.in.extend({
    q: z.string(),
}).transform(({ from_date: _0, tag_ids: _1, ...rest }) => ({
    ...rest,
    ...SnakeFilter.out.parse({ from_date: _0, tag_ids: _1 }),
})).optional(), headers: SnakeHeaders.in.extend({
    xTrace: z.string().optional(),
}).transform(({ tenant_id: _0, ...rest }) => ({
    ...rest,
    ...SnakeHeaders.out.parse({ tenant_id: _0 }),
})).optional() });
const SaveScopedSearchArgs = z.object({ body: PaymentScope.extend(SnakeFilter.in.shape).transform(({ from_date: _0, tag_ids: _1, ...rest }) => ({
    ...rest,
    ...SnakeFilter.out.parse({ from_date: _0, tag_ids: _1 }),
})), query: ScopedFilter.optional() });

/** One response body as it is written, with every `date` and `time` in the text the SDK parses. Returns a copy. */
function __serializeSearchPaymentsScopedMcpToolResult(value: unknown): unknown {
    let __v: unknown = value;
    __v = serializeSnakeFilter(__v as never);
    return __v;
}

/**
 * from [billing.ck](../contracts/billing.ck) `GET /payments/search`
 */
@Injectable()
export class SearchPaymentsMcpTool implements McpToolHandler {
    readonly definition: Tool = withMcpUi({
        name: 'search_payments',
        description: 'search payments with a filter model',
        inputSchema: z.toJSONSchema(SearchPaymentsArgs, { unrepresentable: 'any', io: 'input' }) as Tool['inputSchema'],
        outputSchema: z.toJSONSchema(z.object({ items: z.array(Payment) }), { unrepresentable: 'any' }) as Tool['outputSchema'],
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        _meta: { 'contractkit/security': { policy: MFA_SATISFIED_POLICY }, 'contractkit/area': 'billing' },
    }, { resourceUri: 'ui://billing/payments' });

    constructor(private readonly service: PaymentService, private readonly policies: PolicyService) {}

    async handle(args: Record<string, unknown>, context: McpToolContext): Promise<CallToolResult> {
        await requireMcpPolicy(context, this.policies, { policy: MFA_SATISFIED_POLICY });
        const { query = await parseAndValidate({}, SearchPaymentsArgs.shape.query.unwrap()), headers = await parseAndValidate({}, SearchPaymentsArgs.shape.headers.unwrap()) } = await parseAndValidate(args, SearchPaymentsArgs);
        const result = await this.service.search(query, headers);
        const resultJson = JSON.stringify({ items: result }, bigIntReplacer);
        return { content: [{ type: 'text', text: resultJson }], structuredContent: JSON.parse(resultJson) };
    }
}

/**
 * from [billing.ck](../contracts/billing.ck) `GET /refunds/{paymentId}`
 */
@Injectable()
export class GetRefundMcpTool implements McpToolHandler {
    readonly definition: Tool = {
        name: 'get_refund',
        description: 'look up a refund by its originating payment',
        inputSchema: z.toJSONSchema(GetRefundArgs, { unrepresentable: 'any', io: 'input' }) as Tool['inputSchema'],
        outputSchema: z.toJSONSchema(Payment, { unrepresentable: 'any' }) as Tool['outputSchema'],
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        _meta: { 'contractkit/security': { policy: MFA_SATISFIED_POLICY }, 'contractkit/area': 'billing' },
    };

    constructor(private readonly service: PaymentService, private readonly policies: PolicyService) {}

    async handle(args: Record<string, unknown>, context: McpToolContext): Promise<CallToolResult> {
        await requireMcpPolicy(context, this.policies, { policy: MFA_SATISFIED_POLICY });
        const { params } = await parseAndValidate(args, GetRefundArgs);
        const result = await this.service.getRefund(params);
        const resultJson = JSON.stringify(result, bigIntReplacer);
        return { content: [{ type: 'text', text: resultJson }], structuredContent: JSON.parse(resultJson) };
    }
}

/**
 * from [billing.ck](../contracts/billing.ck) `GET /payments/by-date`
 */
@Injectable()
export class SearchPaymentsByDateMcpTool implements McpToolHandler {
    readonly definition: Tool = {
        name: 'search_payments_by_date',
        description: 'search payments with snake_case filter and header models',
        inputSchema: z.toJSONSchema(SearchPaymentsByDateArgs, { unrepresentable: 'any', io: 'input' }) as Tool['inputSchema'],
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        _meta: { 'contractkit/security': { policy: MFA_SATISFIED_POLICY }, 'contractkit/area': 'billing' },
    };

    constructor(private readonly service: PaymentService, private readonly policies: PolicyService) {}

    async handle(args: Record<string, unknown>, context: McpToolContext): Promise<CallToolResult> {
        await requireMcpPolicy(context, this.policies, { policy: MFA_SATISFIED_POLICY });
        const { query = await parseAndValidate({}, SearchPaymentsByDateArgs.shape.query.unwrap()), headers = await parseAndValidate({}, SearchPaymentsByDateArgs.shape.headers.unwrap()) } = await parseAndValidate(args, SearchPaymentsByDateArgs);
        await this.service.searchByDate(query, headers);
        return { content: [{ type: 'text', text: 'OK' }] };
    }
}

/**
 * from [billing.ck](../contracts/billing.ck) `GET /payments/by-date/scoped`
 */
@Injectable()
export class SearchPaymentsScopedMcpTool implements McpToolHandler {
    readonly definition: Tool = {
        name: 'search_payments_scoped',
        description: 'search payments with a snake_case filter extended inline',
        inputSchema: z.toJSONSchema(SearchPaymentsScopedArgs, { unrepresentable: 'any', io: 'input' }) as Tool['inputSchema'],
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        _meta: { 'contractkit/security': { policy: MFA_SATISFIED_POLICY }, 'contractkit/area': 'billing' },
    };

    constructor(private readonly service: PaymentService, private readonly policies: PolicyService) {}

    async handle(args: Record<string, unknown>, context: McpToolContext): Promise<CallToolResult> {
        await requireMcpPolicy(context, this.policies, { policy: MFA_SATISFIED_POLICY });
        const { query = await parseAndValidate({}, SearchPaymentsScopedArgs.shape.query.unwrap()), headers = await parseAndValidate({}, SearchPaymentsScopedArgs.shape.headers.unwrap()) } = await parseAndValidate(args, SearchPaymentsScopedArgs);
        const result = await this.service.searchScoped(query, headers);
        const resultJson = JSON.stringify(__serializeSearchPaymentsScopedMcpToolResult(result));
        return { content: [{ type: 'text', text: resultJson }] };
    }
}

/**
 * from [billing.ck](../contracts/billing.ck) `POST /payments/by-date/scoped`
 */
@Injectable()
export class SaveScopedSearchMcpTool implements McpToolHandler {
    readonly definition: Tool = {
        name: 'save_scoped_search',
        description: 'save a scoped search',
        inputSchema: z.toJSONSchema(SaveScopedSearchArgs, { unrepresentable: 'any', io: 'input' }) as Tool['inputSchema'],
        outputSchema: z.toJSONSchema(SavedSearch, { unrepresentable: 'any' }) as Tool['outputSchema'],
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        _meta: { 'contractkit/security': { policy: MFA_SATISFIED_POLICY }, 'contractkit/area': 'billing', 'contractkit/confirm': true },
    };

    constructor(private readonly service: PaymentService, private readonly policies: PolicyService) {}

    async handle(args: Record<string, unknown>, context: McpToolContext): Promise<CallToolResult> {
        await requireMcpPolicy(context, this.policies, { policy: MFA_SATISFIED_POLICY });
        const { body, query = await parseAndValidate({}, SaveScopedSearchArgs.shape.query.unwrap()) } = await parseAndValidate(args, SaveScopedSearchArgs);
        const result = await this.service.saveScopedSearch(body, query);
        const resultJson = JSON.stringify(serializeSavedSearch(result));
        return { content: [{ type: 'text', text: resultJson }], structuredContent: JSON.parse(resultJson) };
    }
}

/** Add this file's tools to the tool map. */
export function registerBillingMcpTools(map: McpToolHandlerMap, container: Container): void {
    map.set('search_payments', container.get(SearchPaymentsMcpTool));
    map.set('get_refund', container.get(GetRefundMcpTool));
    map.set('search_payments_by_date', container.get(SearchPaymentsByDateMcpTool));
    map.set('search_payments_scoped', container.get(SearchPaymentsScopedMcpTool));
    map.set('save_scoped_search', container.get(SaveScopedSearchMcpTool));
}

/** Register this file's tool classes on the registry, so the tool maps can resolve them. */
export function registerBillingMcpToolClasses(registry: Registry): void {
    registry.register(SearchPaymentsMcpTool).useClass(SearchPaymentsMcpTool).asSingleton();
    registry.register(GetRefundMcpTool).useClass(GetRefundMcpTool).asSingleton();
    registry.register(SearchPaymentsByDateMcpTool).useClass(SearchPaymentsByDateMcpTool).asSingleton();
    registry.register(SearchPaymentsScopedMcpTool).useClass(SearchPaymentsScopedMcpTool).asSingleton();
    registry.register(SaveScopedSearchMcpTool).useClass(SaveScopedSearchMcpTool).asSingleton();
}
