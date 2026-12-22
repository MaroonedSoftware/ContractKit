// Auto-generated MCP tools
// generated from [quoting.ck](../contracts/quoting.ck)
import { Injectable, type Container, type Registry } from 'injectkit';
import { z } from 'zod';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { requireMcpPolicy, type McpToolHandler, type McpToolHandlerMap, type McpToolContext } from '@maroonedsoftware/mcp';
import { PolicyService } from '@maroonedsoftware/policies';
import { MFA_SATISFIED_POLICY } from '@maroonedsoftware/authentication';
import { parseAndValidate } from '@maroonedsoftware/zod';
import { ReportService } from '#src/services/report.service.js';
import { Report, serializeReport } from './schemas/quoting.schema.js';

/** The request's scoped container, which a tool resolving per call reads its service and policies from. */
function requireMcpContainer(context: McpToolContext): Container {
    if (!context.container) {
        throw new Error(`MCP tool '${context.toolName}' needs the request container: pass \`container: ctx.container\` to createMcpRequestContext.`);
    }
    return context.container;
}

const GetReportArgs = z.object({ reportId: z.string() });
const PutReportArgs = z.object({ reportId: z.string(), body: z.unknown() });

/**
 * from [quoting.ck](../contracts/quoting.ck) `GET /reports/{reportId}`
 */
@Injectable()
export class GetReportMcpTool implements McpToolHandler {
    readonly definition: Tool = {
        name: 'get_report',
        description: 'reads from C:\\users\\new\\x, never """ or */',
        inputSchema: z.toJSONSchema(GetReportArgs, { unrepresentable: 'any', io: 'input' }) as Tool['inputSchema'],
        outputSchema: z.toJSONSchema(Report, { unrepresentable: 'any' }) as Tool['outputSchema'],
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        _meta: { 'contractkit/security': { policy: MFA_SATISFIED_POLICY }, 'contractkit/area': 'quoting' },
    };

    async handle(args: Record<string, unknown>, context: McpToolContext): Promise<CallToolResult> {
        const container = requireMcpContainer(context);
        await requireMcpPolicy(context, container.get(PolicyService), { policy: MFA_SATISFIED_POLICY });
        const { reportId } = await parseAndValidate(args, GetReportArgs);
        const result = await container.get(ReportService).get(reportId);
        const resultJson = JSON.stringify({ ...result, body: serializeReport(result.body) });
        return { content: [{ type: 'text', text: resultJson }], structuredContent: JSON.parse(resultJson) };
    }
}

/**
 * from [quoting.ck](../contracts/quoting.ck) `PUT /reports/{reportId}`
 */
@Injectable()
export class PutReportMcpTool implements McpToolHandler {
    readonly definition: Tool = {
        name: 'put_report',
        description: 'one inline body per content type, each validated by its own schema',
        inputSchema: z.toJSONSchema(PutReportArgs, { unrepresentable: 'any', io: 'input' }) as Tool['inputSchema'],
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        _meta: { 'contractkit/security': { policy: MFA_SATISFIED_POLICY }, 'contractkit/area': 'quoting' },
    };

    async handle(args: Record<string, unknown>, context: McpToolContext): Promise<CallToolResult> {
        const container = requireMcpContainer(context);
        await requireMcpPolicy(context, container.get(PolicyService), { policy: MFA_SATISFIED_POLICY });
        const { reportId, body } = await parseAndValidate(args, PutReportArgs);
        await container.get(ReportService).put(reportId, body);
        return { content: [{ type: 'text', text: 'OK' }] };
    }
}

/** Add a handler for each of this file's operations to the catalog, unlisted in `tools/list`. */
export function registerQuotingMcpCatalog(map: McpToolHandlerMap, container: Container): void {
    map.set('get_report', container.get(GetReportMcpTool));
    map.set('put_report', container.get(PutReportMcpTool));
}

/** Register this file's tool classes on the registry, so the tool maps can resolve them. */
export function registerQuotingMcpToolClasses(registry: Registry): void {
    registry.register(GetReportMcpTool).useClass(GetReportMcpTool).asSingleton();
    registry.register(PutReportMcpTool).useClass(PutReportMcpTool).asSingleton();
}
