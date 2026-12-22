import type {
    OpRootNode,
    OpRouteNode,
    OpOperationNode,
    McpConfigNode,
    ParamSource,
    ContractTypeNode,
    SecurityNode,
    ModelNode,
} from '@contractkit/core';
import {
    resolveModifiers,
    resolveSecurity,
    SECURITY_NONE,
    MCP_EXCLUDE,
    emittedResponses,
    isMcpTool,
    resolveMcpHints,
    MCP_HINT_KEYS,
    isJsonMime,
    classifyContentType,
    eventStreamResponse,
} from '@contractkit/core';
import { renderType, renderInputType, pascalToDotCase, compilesToPipe, isExtendChain, applyFieldModifiers } from './codegen-contract.js';
import { inferService, deriveModulePath, buildArgs, deriveBaseName, bodyTypesStructurallyEqual } from './codegen-operation.js';
import { quoteKey, escapeSingleQuoted, sourceLink } from './ts-render.js';
import { DECIMAL_IMPORT, DECIMAL_PRELUDE_LINES } from './decimal-runtime.js';
import { BIGINT_REPLACER_IMPORT, typeReachesBigInt } from './bigint-runtime.js';
import { basename, dirname, relative } from 'node:path';
import type { RouteMiddleware, ServerFramework } from './server-framework.js';
import { KOA_SERVER_FRAMEWORK } from './server-framework-koa.js';
import { policyGuard } from './route-guards.js';
import { bindIdentifiers } from './reserved-words.js';
import { namesSerializer, responseWireExpr, serializeFnName, wireDeclsFor } from './codegen-serialize.js';

/**
 * Source location for a `SecurityNode` this generator builds rather than reads off a `.ck` file.
 * Nothing on the MCP path reports a location for one, but `SecurityFields` requires it.
 */
const SYNTHETIC_LOC = { file: '', line: 0 } as const;

// ─── Options ────────────────────────────────────────────────────────────────

export interface McpCodegenOptions {
    /** Absolute path of the file being generated. Used to compute relative imports. */
    outPath?: string;
    /** Map from schema identifier (model name / `${name}Input`) → absolute output file. */
    modelOutPaths?: Map<string, string>;
    /** Model names that have an Input variant schema. */
    modelsWithInput?: Set<string>;
    /** Model names that have an Output variant schema. */
    modelsWithOutput?: Set<string>;
    /** Import-path template for service implementations (same semantics as ServerConfig). */
    servicePathTemplate?: string;
    /** Emit tools for `internal` operations. Default false. */
    includeInternal?: boolean;
    /**
     * Model names carrying a `bigint`, directly or through a referenced model. A tool whose result
     * can reach one serializes it with `bigIntReplacer`: a bare `JSON.stringify` throws on a `bigint`.
     */
    modelsWithBigInt?: Set<string>;
    /**
     * Models whose types file declares a response-direction `serializeX`, as the router takes them.
     * A tool writes its result through it, so a `date` or `time` is reported in its contract format
     * rather than as `DateTime.toJSON()`'s full timestamp. Pass an empty set where the schemas come
     * from a file that declares none: an inline body still gets a wrapper in the tools file.
     */
    modelsWithSerializer?: Set<string>;
    /**
     * Every model a ref may name, across all files. An intersection with a `format()` member is built
     * from that member's object rather than its schema, which is a pipe with no `.extend()` or
     * `.shape`, and only the models tell the two apart. Without them every member is taken for a
     * plain object, which fails `tsc` for a `format()` one.
     */
    models?: Map<string, ModelNode>;
    /**
     * When a tool resolves its service and `PolicyService`. `'boot'` (default) constructor-injects
     * them once, from the container the tool map is built from. `'perCall'` resolves them in `handle()`
     * from the request's scoped container on the MCP context, as the HTTP router does from
     * `ctx.container`, so a request-scoped service sees the caller's actor.
     */
    resolve?: McpResolveMode;
    /**
     * Also generate a handler for every operation a tool can serve, flagged or not, and a
     * `register<File>McpCatalog` adding them to a catalog map apart from the listed tools. See
     * {@link isCatalogOperation} for what a tool cannot serve.
     */
    catalog?: boolean;
}

/** When a generated tool resolves its service and policies: once at boot, or per call. */
export type McpResolveMode = 'boot' | 'perCall';

// ─── MCP flag helpers ─────────────────────────────────────────────────────

/** The explicit settings block, if the operation used the object form of `mcp:`. */
function mcpConfig(op: OpOperationNode): McpConfigNode | undefined {
    return op.mcp && typeof op.mcp === 'object' ? op.mcp : undefined;
}

/**
 * True if the root has at least one MCP-exposed operation. With `includeInternal: false`
 * (default) `internal` operations don't count. Mirrors `hasPublicOperations`.
 */
export function hasMcpOperations(root: OpRootNode, includeInternal = false, catalog = false, models?: Map<string, ModelNode>): boolean {
    return planTools(root, includeInternal, catalog, models).length > 0;
}

/**
 * Whether an operation belongs in the catalog of every operation: not `mcp: exclude`, and one a
 * tool can serve. A tool takes JSON arguments and returns JSON, so an operation with a multipart
 * request, a response that is not JSON (audio, an HLS playlist), or a `format()` result, whose
 * schema is a pipe JSON Schema cannot describe, is left out.
 */
export function isCatalogOperation(op: OpOperationNode, models?: Map<string, ModelNode>): boolean {
    if (op.mcp === MCP_EXCLUDE) return false;
    if ((op.request?.bodies ?? []).some(b => classifyContentType(b.contentType) === 'multipart')) return false;
    const emitted = emittedResponses(op);
    if (emitted.some(resp => resp.bodies.some(b => !isJsonMime(b.contentType)))) return false;
    const body = primaryResponseBody(op);
    if (body && models && pipeRefs(body).some(name => compilesToPipe(name, models))) return false;
    return true;
}

// ─── Name derivation ────────────────────────────────────────────────────────

/** camelCase / PascalCase / spaced / hyphenated → snake_case. */
function toSnake(s: string): string {
    return s
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/[\s\-.]+/g, '_')
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');
}

/** snake_case → PascalCase, with a `_` before a leading digit so the result can open an identifier. */
function toPascal(s: string): string {
    const pascal = s
        .split('_')
        .filter(Boolean)
        .map(p => p.charAt(0).toUpperCase() + p.slice(1))
        .join('');
    return /^\d/.test(pascal) ? `_${pascal}` : pascal;
}

/** Inferred snake_case tool name from method + path, e.g. GET /payments/{id} → get_payments_by_id. */
function inferToolName(method: string, path: string): string {
    const parts: string[] = [method.toLowerCase()];
    for (const seg of path.split('/').filter(Boolean)) {
        if (seg.startsWith('{')) {
            parts.push('by', toSnake(seg.slice(1, -1)));
        } else {
            parts.push(toSnake(seg));
        }
    }
    return parts.filter(Boolean).join('_');
}

/** Tool name: explicit `mcp.name` (verbatim) → `sdk` → `name` → inferred; derived forms snake_cased. */
function deriveToolName(op: OpOperationNode, route: OpRouteNode): string {
    const cfg = mcpConfig(op);
    if (cfg?.name) return cfg.name;
    if (op.sdk) return toSnake(op.sdk);
    // `name:` is free text, so it can snake_case down to nothing.
    return (op.name && toSnake(op.name)) || inferToolName(op.method, route.path);
}

/** Tool class name — PascalCase of the tool name with an `McpTool` suffix for clarity. */
function deriveToolClassName(toolName: string): string {
    return `${toPascal(toolName)}McpTool`;
}

// ─── Input args schema ────────────────────────────────────────────────────

interface ArgsProp {
    key: string;
    /** The identifier `handle` destructures the key into; the key itself unless that is not bindable. */
    local: string;
    expr: string;
    optional: boolean;
}

/** Keys the flat args object gives an operation's body, query and headers. */
const MCP_ARG_KEYS = ['body', 'multipartBody', 'query', 'headers'] as const;

/** Identifiers `handle` binds or reads besides the args it destructures. */
const MCP_HANDLER_LOCALS = [
    'args',
    '_args',
    'context',
    '_context',
    'container',
    'result',
    'resultJson',
    'parseAndValidate',
    'bigIntReplacer',
    'requireMcpContainer',
    'JSON',
] as const;

/**
 * The args key and the local binding for each inline path param, both keyed by its declared name.
 *
 * Path params share the flat args object with the body, query and headers, so a param named
 * `body` needs a different key, or the schema would declare `body` twice. The MCP input schema is
 * ours to name, since nothing on an HTTP wire depends on it. A key that is fine as a key but not
 * as a binding (`class`) keeps its spelling and is destructured under an alias instead, so the
 * tool's arguments still read like the contract.
 */
function bindMcpPathParams(route: OpRouteNode): { keys: Map<string, string>; locals: Map<string, string> } {
    if (route.params?.kind !== 'params') return { keys: new Map(), locals: new Map() };
    const names = route.params.nodes.map(n => n.name);
    const keys = bindIdentifiers(names, MCP_ARG_KEYS, new Set());
    const localsByKey = bindIdentifiers([...keys.values()], [...MCP_ARG_KEYS, ...MCP_HANDLER_LOCALS]);
    return { keys, locals: new Map(names.map(n => [n, localsByKey.get(keys.get(n)!)!])) };
}

/** The request-side schema of a type in a tool's args: `Input` variants, and pipes told apart by the models. */
type InputSchema = (type: ContractTypeNode) => string;

/** Build the flat args properties for a tool, matching the router's `buildArgs` variable names. */
function buildArgsProps(route: OpRouteNode, op: OpOperationNode, options: McpCodegenOptions): ArgsProp[] {
    const { modelsWithInput, models } = options;
    const inputSchema: InputSchema = type => renderInputType(type, modelsWithInput, undefined, undefined, models);
    const props: ArgsProp[] = [];
    const add = (key: string, expr: string, optional: boolean) => props.push({ key, local: key, expr, optional });

    // Path params — spread individually (inline) or as a single `params` object (ref/type).
    if (route.params) {
        if (route.params.kind === 'params') {
            const { keys, locals } = bindMcpPathParams(route);
            for (const node of route.params.nodes) {
                props.push({
                    key: keys.get(node.name)!,
                    local: locals.get(node.name)!,
                    expr: inputSchema(node.type),
                    optional: false,
                });
            }
        } else if (route.params.kind === 'ref') {
            add('params', refSchema(route.params.name, modelsWithInput), false);
        } else {
            add('params', inputSchema(route.params.node), false);
        }
    }

    // Body — single JSON body maps to a `body` field; multipart/binary/multi bodies aren't cleanly
    // representable as JSON tool args, so they fall back to `z.unknown()` (advisory only).
    const bodies = op.request?.bodies ?? [];
    if (bodies.length === 1 && bodies[0]!.contentType === 'multipart/form-data') {
        add('multipartBody', 'z.unknown()', false);
    } else if (bodies.length === 1) {
        add('body', inputSchema(bodies[0]!.bodyType), false);
    } else if (bodies.length > 1) {
        add('body', 'z.unknown()', false);
    }

    // Query / headers — whole objects, optional.
    if (op.query) add('query', paramSourceSchema(op.query, inputSchema, modelsWithInput), true);
    if (op.headers) add('headers', paramSourceSchema(op.headers, inputSchema, modelsWithInput), true);

    return props;
}

function refSchema(name: string, modelsWithInput?: Set<string>): string {
    return modelsWithInput?.has(name) ? `${name}Input` : name;
}

function paramSourceSchema(src: ParamSource, inputSchema: InputSchema, modelsWithInput?: Set<string>): string {
    if (src.kind === 'ref') return refSchema(src.name, modelsWithInput);
    if (src.kind === 'type') return inputSchema(src.node);
    // Each param's own optional, nullable and default, as the router's inline block applies them, so a
    // tool's query means what the route's does: `limit?: int = 20` is optional and defaults to 20.
    const fields = src.nodes.map(n => `${quoteKey(n.name)}: ${applyFieldModifiers(inputSchema(n.type), n)}`).join(', ');
    return `z.object({ ${fields} })`;
}

function argsSchemaExpr(props: ArgsProp[]): string {
    if (props.length === 0) return 'z.object({})';
    const fields = props.map(p => `${quoteKey(p.key)}: ${p.expr}${p.optional ? '.optional()' : ''}`).join(', ');
    return `z.object({ ${fields} })`;
}

// ─── Output schema ──────────────────────────────────────────────────────────

/**
 * The body an MCP tool reports as its output: the first body the service can actually return.
 *
 * Documented and thrown statuses are skipped — an MCP tool describes what a successful call
 * produces, not what the operation is allowed to document.
 */
function primaryResponseBody(op: OpOperationNode): ContractTypeNode | undefined {
    for (const resp of emittedResponses(op)) {
        if (resp.bodies[0]) return resp.bodies[0].bodyType;
    }
    return undefined;
}

/**
 * The service result a tool reports, with every `date` and `time` in it passed through the response
 * serializer its type calls for, or `undefined` when nothing needs rewriting.
 *
 * Covers an operation that answers with one status whose mimes share a body type, which is what a
 * tool is almost always built on: the result is the body itself, or `{ body, ... }` when the status
 * declares headers or several mimes. An operation choosing between several statuses is reported as
 * the service returned it, since which body the result holds is known only per status.
 */
function resultWireExpr(op: OpOperationNode, wrapperName: string, options: McpCodegenOptions, inline: Map<string, string[]>): string | undefined {
    if (!options.modelsWithSerializer) return undefined;
    const emitted = emittedResponses(op);
    const resp = emitted[0];
    if (emitted.length !== 1 || !resp || resp.bodies.length === 0) return undefined;
    const bodyType = resp.bodies[0]!.bodyType;
    if (!resp.bodies.every(b => bodyTypesStructurallyEqual(b.bodyType, bodyType))) return undefined;
    const opts = { modelsWithSerializer: options.modelsWithSerializer, modelMap: options.models ?? new Map(), direction: 'response' as const };
    const wrapped = (resp.headers ?? []).length > 0 || resp.bodies.length > 1;
    const value = wrapped ? 'result.body' : 'result';
    const wire = responseWireExpr(bodyType, value, wrapperName, opts, inline);
    if (wire === value) return undefined;
    return wrapped ? `{ ...result, body: ${wire} }` : wire;
}

/**
 * Whether the service result a tool reports can hold a `bigint`. Every emitted body counts, whatever
 * its content type, and so does every response header: the tool stringifies the whole result as
 * JSON, not just one body of it.
 */
function resultReachesBigInt(op: OpOperationNode, modelsWithBigInt: Set<string> | undefined): boolean {
    return emittedResponses(op).some(
        resp =>
            resp.bodies.some(b => typeReachesBigInt(b.bodyType, modelsWithBigInt)) ||
            (resp.headers ?? []).some(h => typeReachesBigInt(h.type, modelsWithBigInt)),
    );
}

/**
 * How a tool presents its result as `structuredContent`, which MCP requires to be an object, with an
 * `outputSchema` of `type: 'object'` to match.
 *
 * - `object`: the body already is one (a model with fields, an inline object, a record, or an
 *   intersection `.extend()` builds) and is reported as it is.
 * - `items`: a list, reported as `{ items }`.
 * - `value`: anything else (a scalar, an enum, a union that may be `null`), reported as `{ value }`.
 */
type ResultShape = { kind: 'object'; body: ContractTypeNode } | { kind: 'items' | 'value'; body: ContractTypeNode; key: 'items' | 'value' };

/**
 * The shape of the body a tool reports, if it reports one as structured content at all.
 *
 * Not a model whose schema is a `format()` pipe ({@link compilesToPipe}): its output side is the
 * transform that renames its keys, which JSON Schema renders as `{}`, with no `type: 'object'`. A
 * client parsing `tools/list` rejects the whole list over one such schema, so the tool publishes none
 * and returns its result as text only.
 *
 * A body the service hands back in an envelope (`{ status, body }` for several statuses, `{ body,
 * headers }` for response headers or several mimes) is reported as an object only, as before: which
 * value a wrapper would hold is known only per status.
 */
function resultShape(op: OpOperationNode, models?: Map<string, ModelNode>): ResultShape | undefined {
    const body = primaryResponseBody(op);
    if (!body) return undefined;
    if (models && pipeRefs(body).some(name => compilesToPipe(name, models))) return undefined;
    const resolved = resolveAlias(body, models);
    if (isObjectSchema(resolved)) return { kind: 'object', body };
    const emitted = emittedResponses(op);
    const resp = emitted[0];
    if (emitted.length !== 1 || !resp || (resp.headers ?? []).length > 0 || resp.bodies.length > 1) return undefined;
    const kind = resolved.kind === 'array' || resolved.kind === 'tuple' ? 'items' : 'value';
    return { kind, key: kind, body };
}

/** The refs whose `format()` would make a body's schema a pipe: the body itself, or an `.extend()` chain's members. */
function pipeRefs(body: ContractTypeNode): string[] {
    if (body.kind === 'ref') return [body.name];
    if (body.kind === 'intersection' && isExtendChain(body)) return body.members.flatMap(m => (m.kind === 'ref' ? [m.name] : []));
    return [];
}

/** A ref to an alias model (`Payments: array(Payment)`) followed to the type it names. */
function resolveAlias(type: ContractTypeNode, models: Map<string, ModelNode> | undefined): ContractTypeNode {
    const seen = new Set<string>();
    while (type.kind === 'ref' && !seen.has(type.name)) {
        seen.add(type.name);
        const alias = models?.get(type.name)?.type;
        if (!alias) break;
        type = alias;
    }
    return type;
}

/** Whether a type's schema is a JSON Schema object: a ref here is to a model with fields, or one not known. */
function isObjectSchema(type: ContractTypeNode): boolean {
    return type.kind === 'ref' || type.kind === 'inlineObject' || type.kind === 'record' || (type.kind === 'intersection' && isExtendChain(type));
}

function outputSchemaExpr(op: OpOperationNode, models?: Map<string, ModelNode>): string | undefined {
    const shape = resultShape(op, models);
    if (!shape) return undefined;
    const schema = shape.body.kind === 'ref' ? shape.body.name : renderType(shape.body, undefined, undefined, models);
    return shape.kind === 'object' ? schema : `z.object({ ${shape.key}: ${schema} })`;
}

// ─── Annotations ────────────────────────────────────────────────────────────

/**
 * All four annotations, each the contract's `hint:` where it sets one and the method's otherwise.
 * Emitted in full so a client never falls back to MCP's own defaults, two of which are `true`: an
 * unannotated tool reads as destructive and open-world.
 */
function annotationsExpr(op: OpOperationNode): string {
    const hints = resolveMcpHints(op);
    return `{ ${MCP_HINT_KEYS.map(key => `${key}: ${hints[key]}`).join(', ')} }`;
}

/** The `_meta` key a tool definition reports its operation's effective security under. */
export const MCP_SECURITY_META_KEY = 'contractkit/security';

/**
 * The `_meta` key a tool definition reports its file's area under: the `area` of the file's
 * `options { keys }`, the same value that names the SDK client the operation lands on. It is what
 * lets a meta tool over a large catalog group operations the way the API is organised (list the
 * areas, then one area's operations) rather than by keyword alone. Absent when the file names none.
 */
export const MCP_AREA_META_KEY = 'contractkit/area';

/**
 * The `_meta` key a tool definition reports `mcp: { confirm: true }` under, as `true`: a call needs
 * the person's own confirmation in their MCP client before it runs. The generated handler does not
 * enforce it; the server reads it from the definition, so one runtime gate covers every such tool
 * and a contract cannot add a confirmed operation the gate does not know about. Absent otherwise,
 * `confirm: false` included.
 */
export const MCP_CONFIRM_META_KEY = 'contractkit/confirm';

/**
 * The operation's effective security as a tool's `_meta` reports it, in the vocabulary a `.ck` file
 * uses: `'none'`, or `{ policy }` with the policy the tool asserts (`false` for a bare session
 * check). It mirrors {@link toolPolicyCheck}, so a meta tool searching the catalog can filter on
 * the same gate a call would meet, without a second source.
 */
function securityMetaExpr(security: SecurityNode | undefined): string {
    if (security === SECURITY_NONE) return `'none'`;
    const policy = security?.policy;
    if (policy === undefined) return '{ policy: MFA_SATISFIED_POLICY }';
    if (policy === false) return '{ policy: false }';
    return `{ policy: '${escapeSingleQuoted(policy)}' }`;
}

// ─── Schema-import collection ───────────────────────────────────────────────

function walkTypeRefs(type: ContractTypeNode, ids: Set<string>, variant: 'input' | 'read', modelsWithInput?: Set<string>): void {
    switch (type.kind) {
        case 'ref':
            ids.add(variant === 'input' ? refSchema(type.name, modelsWithInput) : type.name);
            break;
        case 'array':
            walkTypeRefs(type.item, ids, variant, modelsWithInput);
            break;
        case 'tuple':
            type.items.forEach(t => walkTypeRefs(t, ids, variant, modelsWithInput));
            break;
        case 'record':
            walkTypeRefs(type.key, ids, variant, modelsWithInput);
            walkTypeRefs(type.value, ids, variant, modelsWithInput);
            break;
        case 'union':
        case 'discriminatedUnion':
        case 'intersection':
            type.members.forEach(t => walkTypeRefs(t, ids, variant, modelsWithInput));
            break;
        case 'inlineObject':
            type.fields.forEach(f => walkTypeRefs(f.type, ids, variant, modelsWithInput));
            break;
        case 'lazy':
            walkTypeRefs(type.inner, ids, variant, modelsWithInput);
            break;
    }
}

function walkSourceRefs(src: ParamSource | undefined, ids: Set<string>, modelsWithInput?: Set<string>): void {
    if (!src) return;
    if (src.kind === 'ref') ids.add(refSchema(src.name, modelsWithInput));
    else if (src.kind === 'params') src.nodes.forEach(n => walkTypeRefs(n.type, ids, 'input', modelsWithInput));
    else walkTypeRefs(src.node, ids, 'input', modelsWithInput);
}

/** Collect every schema identifier the emitted tools import (input variants + read variants for output). */
function collectSchemaIds(ops: { route: OpRouteNode; op: OpOperationNode }[], options: McpCodegenOptions): Set<string> {
    const { modelsWithInput, models } = options;
    const ids = new Set<string>();
    for (const { route, op } of ops) {
        walkSourceRefs(route.params, ids, modelsWithInput);
        const bodies = op.request?.bodies ?? [];
        if (bodies.length === 1 && bodies[0]!.contentType !== 'multipart/form-data') {
            walkTypeRefs(bodies[0]!.bodyType, ids, 'input', modelsWithInput);
        }
        walkSourceRefs(op.query, ids, modelsWithInput);
        walkSourceRefs(op.headers, ids, modelsWithInput);

        const shape = resultShape(op, models);
        if (shape) walkTypeRefs(shape.body, ids, 'read');
    }
    return ids;
}

function schemaImportLines(ids: Set<string>, options: McpCodegenOptions): string[] {
    const lines: string[] = [];
    const { modelOutPaths, outPath } = options;
    if (ids.size === 0) return lines;
    if (modelOutPaths && outPath) {
        const byFile = new Map<string, string[]>();
        const unresolved: string[] = [];
        for (const id of ids) {
            const p = modelOutPaths.get(id);
            if (p) {
                const group = byFile.get(p) ?? [];
                group.push(id);
                byFile.set(p, group);
            } else {
                unresolved.push(id);
            }
        }
        const fromDir = dirname(outPath);
        for (const [file, names] of byFile) {
            let rel = relative(fromDir, file).replace(/\.ts$/, '.js');
            if (!rel.startsWith('.')) rel = './' + rel;
            lines.push(`import { ${names.sort().join(', ')} } from '${rel}';`);
        }
        for (const id of unresolved.sort()) lines.push(`import { ${id} } from './${pascalToDotCase(id)}.js';`);
    } else {
        for (const id of [...ids].sort()) lines.push(`import { ${id} } from './${pascalToDotCase(id)}.js';`);
    }
    return lines;
}

// ─── Zod scalar helper preludes ─────────────────────────────────────────────

function scalarHelperLines(body: string): string[] {
    const lines: string[] = [];
    if (body.includes('_ZodBinary')) {
        lines.push(`const _ZodBinary = z.custom<Buffer>((val) => Buffer.isBuffer(val), { error: 'Must be binary data' });`);
    }
    if (body.includes('_ZodDatetime')) {
        lines.push(
            `const _ZodDatetime = z.preprocess((val) => typeof val === 'string' ? DateTime.fromISO(val) : val, z.custom<DateTime>((val) => val instanceof DateTime && val.isValid, { message: 'Must be in ISO 8601 format' }));`,
        );
    }
    if (body.includes('_ZodDecimal')) {
        lines.push(...DECIMAL_PRELUDE_LINES);
    }
    if (body.includes('_ZodInterval')) {
        lines.push(
            `const _ZodInterval = z.preprocess((val) => typeof val === 'string' ? Interval.fromISO(val) : val, z.custom<Interval>((val) => val instanceof Interval && val.isValid, { message: 'Must be an ISO 8601 interval' })).transform(val => val.toISO()!);`,
        );
    }
    if (body.includes('_ZodJson')) {
        lines.push(`type _JsonValue = string | number | boolean | null | _JsonValue[] | { [key: string]: _JsonValue };`);
        lines.push(
            `const _ZodJson: z.ZodType<_JsonValue> = z.lazy(() => z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(_ZodJson), z.record(z.string(), _ZodJson)]));`,
        );
    }
    return lines;
}

// ─── Per-tool codegen ─────────────────────────────────────────────────────

interface ToolPlan {
    route: OpRouteNode;
    op: OpOperationNode;
    toolName: string;
    className: string;
    argsConstName: string;
    /** Effective security for the operation, cascaded operation → route → file. */
    security: SecurityNode | undefined;
    /** Flagged `mcp:`, so listed in `tools/list` through `register<File>McpTools`. */
    listed: boolean;
    /** In the catalog of every operation, through `register<File>McpCatalog`. */
    inCatalog: boolean;
    /** The file's `options { keys: { area } }`, reported in `_meta` when the file declares one. */
    area: string | undefined;
}

/**
 * Every operation a file generates a handler for: each one flagged `mcp:`, and with `catalog` on,
 * each one {@link isCatalogOperation} admits too. `internal` operations only with `includeInternal`.
 */
export function planTools(root: OpRootNode, includeInternal: boolean, catalog = false, models?: Map<string, ModelNode>): ToolPlan[] {
    const plans: ToolPlan[] = [];
    for (const route of root.routes) {
        for (const op of route.operations) {
            // A tool returns one JSON result, and a stream's service writes to an event sink rather
            // than returning anything, so a streaming operation is never a tool, even when it asks to be.
            if (eventStreamResponse(op)) continue;
            const listed = isMcpTool(op);
            const inCatalog = catalog && isCatalogOperation(op, models);
            if (!listed && !inCatalog) continue;
            if (!includeInternal && resolveModifiers(route, op).includes('internal')) continue;
            const toolName = deriveToolName(op, route);
            const className = deriveToolClassName(toolName);
            plans.push({
                route,
                op,
                toolName,
                className,
                argsConstName: `${toPascal(toolName)}Args`,
                security: resolveSecurity(route, op, root),
                listed,
                inCatalog,
                area: root.meta?.area,
            });
        }
    }
    return plans;
}

/**
 * The `requireMcpPolicy` call a tool handler opens with, or undefined when the operation is
 * declared `security: none` and the tool is deliberately public.
 *
 * The guard on `POST /mcp` closes the mount, not the tools behind it: one `tools/call` reaches every
 * registered tool. So a tool enforces its operation's own declaration, the same one its HTTP route
 * carries — a tool is another way to invoke the operation, not a way around its security.
 *
 * An operation that declares nothing takes {@link MFA_SATISFIED_POLICY}, which is exactly what
 * `requirePolicy()` applies to its HTTP route. Note this is *not* `requireMcpPolicy`'s own default
 * of session-only: a caller holding ServerKit's static MCP token carries no factors and fails the
 * MFA gate, and the fix for that is an app-level policy override recognising `claims.mcp`, not a
 * generated floor lower than the contract's.
 */
function toolPolicyCheck(security: SecurityNode | undefined, policies: string): string | undefined {
    if (security === SECURITY_NONE) return undefined;

    const policy = security?.policy;
    if (policy === undefined) return `await requireMcpPolicy(context, ${policies}, { policy: MFA_SATISFIED_POLICY });`;
    // `false` is a declaration: validate the session, apply no policy.
    if (policy === false) return `await requireMcpPolicy(context, ${policies});`;

    return `await requireMcpPolicy(context, ${policies}, { policy: '${escapeSingleQuoted(policy)}' });`;
}

/**
 * The guard a per-call tool file declares: the request's scoped container off the MCP context, or a
 * clear error naming the fix when the route did not pass one. Declared in the file rather than
 * imported, since `@maroonedsoftware/mcp` carries the container but no guard for it.
 */
const REQUIRE_MCP_CONTAINER_LINES = [
    `/** The request's scoped container, which a tool resolving per call reads its service and policies from. */`,
    `function requireMcpContainer(context: McpToolContext): Container {`,
    `    if (!context.container) {`,
    `        throw new Error(\`MCP tool '\${context.toolName}' needs the request container: pass \\\`container: ctx.container\\\` to createMcpRequestContext.\`);`,
    `    }`,
    `    return context.container;`,
    `}`,
];

/**
 * @param inline The tools file's wrappers for results with no `serializeX` of their own, which a tool
 *   adds to for the file to declare.
 */
function renderToolClass(plan: ToolPlan, file: string, options: McpCodegenOptions, inline: Map<string, string[]>): string[] {
    const { route, op, toolName, className, argsConstName } = plan;
    const cfg = mcpConfig(op);
    const lines: string[] = [];

    // JSDoc source link
    lines.push('/**');
    lines.push(` * from ${sourceLink(basename(file), options.outPath, file)} \`${op.method.toUpperCase()} ${route.path}\``);
    lines.push(' */');

    lines.push('@Injectable()');
    lines.push(`export class ${className} implements McpToolHandler {`);

    // definition
    // A tool with an MCP App is wrapped in ServerKit's `withMcpUi`, which owns the `_meta.ui` shape
    // (and keeps the security entry beside it), rather than the codegen spelling it by hand.
    lines.push(cfg?.ui ? '    readonly definition: Tool = withMcpUi({' : '    readonly definition: Tool = {');
    lines.push(`        name: '${escapeSingleQuoted(toolName)}',`);
    if (cfg?.title) lines.push(`        title: '${escapeSingleQuoted(cfg.title)}',`);
    const desc = cfg?.description ?? op.description ?? route.description;
    if (desc) lines.push(`        description: '${escapeSingleQuoted(desc)}',`);
    // The input side, which is what a caller sends. A `format()` model's schema is a pipe ending in
    // the transform that renames its keys, which JSON Schema cannot describe, so its output side is
    // `{}` and a client learns nothing of the keys the args require. Its input side is the object the
    // pipe parses, keyed as a request spells them (`from_date`). A field with a default is left out
    // of `required` there too, being one the caller may omit.
    lines.push(`        inputSchema: z.toJSONSchema(${argsConstName}, { unrepresentable: 'any', io: 'input' }) as Tool['inputSchema'],`);
    const outExpr = outputSchemaExpr(op, options.models);
    if (outExpr) lines.push(`        outputSchema: z.toJSONSchema(${outExpr}, { unrepresentable: 'any' }) as Tool['outputSchema'],`);
    lines.push(`        annotations: ${annotationsExpr(op)},`);
    const areaMeta = plan.area ? `, '${MCP_AREA_META_KEY}': '${escapeSingleQuoted(plan.area)}'` : '';
    const confirmMeta = cfg?.confirm ? `, '${MCP_CONFIRM_META_KEY}': true` : '';
    lines.push(`        _meta: { '${MCP_SECURITY_META_KEY}': ${securityMetaExpr(plan.security)}${areaMeta}${confirmMeta} },`);
    lines.push(cfg?.ui ? `    }, { resourceUri: '${escapeSingleQuoted(cfg.ui)}' });` : '    };');
    lines.push('');

    // At boot, the constructor injects the operation's service, plus the PolicyService when the tool
    // has a security check to run — a tool declared `security: none` needs neither. Per call, the tool
    // takes nothing and resolves both from the request's container in `handle()`.
    const perCall = options.resolve === 'perCall';
    const service = inferService(op, route, file);
    const policyCheck = toolPolicyCheck(plan.security, perCall ? 'container.get(PolicyService)' : 'this.policies');
    const serviceExpr = perCall ? `container.get(${service.className})` : 'this.service';
    if (!perCall) {
        const ctorParams = [`private readonly service: ${service.className}`];
        if (policyCheck) ctorParams.push('private readonly policies: PolicyService');
        lines.push(`    constructor(${ctorParams.join(', ')}) {}`);
        lines.push('');
    }

    // handle
    const props = buildArgsProps(route, op, options);
    // The query and headers are optional in the tool's schema, since a caller with nothing to filter
    // should not have to send an empty object. The service still takes the parsed object, as it does
    // from the router, which validates `ctx.query` (never absent) against the same schema. So an
    // omitted one is parsed from `{}`: its defaults apply, and a required field missing is the same
    // validation error the router gives, rather than `undefined` reaching the service.
    const destructure = props.map(p => {
        const binding = p.local === p.key ? p.key : `${p.key}: ${p.local}`;
        return p.optional ? `${binding} = await parseAndValidate({}, ${argsConstName}.shape.${p.key}.unwrap())` : binding;
    });
    const callArgs = buildArgs(route, op, bindMcpPathParams(route).locals);
    const isVoid = !primaryResponseBody(op);
    const shape = resultShape(op, options.models);
    const structured = !!outExpr;

    // No args to destructure means the parameter goes unread, which trips no-unused-vars in
    // consumers that lint generated output; the leading underscore opts it out.
    const argsParam = destructure.length > 0 ? 'args' : '_args';
    // Same reasoning for the context parameter: only a tool that runs a security check, or resolves
    // per call, reads it.
    const contextParam = policyCheck || perCall ? 'context' : '_context';
    lines.push(`    async handle(${argsParam}: Record<string, unknown>, ${contextParam}: McpToolContext): Promise<CallToolResult> {`);
    if (perCall) lines.push('        const container = requireMcpContainer(context);');
    // Before the arguments are even parsed: an unauthorized caller learns nothing about the schema.
    if (policyCheck) lines.push(`        ${policyCheck}`);
    if (destructure.length > 0) {
        lines.push(`        const { ${destructure.join(', ')} } = await parseAndValidate(args, ${argsConstName});`);
    }
    if (isVoid) {
        lines.push(`        await ${serviceExpr}.${service.methodName}(${callArgs});`);
        lines.push(`        return { content: [{ type: 'text', text: 'OK' }] };`);
    } else {
        lines.push(`        const result = await ${serviceExpr}.${service.methodName}(${callArgs});`);
        const wire = resultWireExpr(op, `__serialize${className}Result`, options, inline);
        const bigint = resultReachesBigInt(op, options.modelsWithBigInt);
        if (shape && shape.kind !== 'object') {
            // A list or a scalar is not an object, which is all `structuredContent` may be, so it is
            // reported under one key. The text carries the same JSON: the spec asks a tool returning
            // structured content to serialize it into a text block too. A service answering
            // `undefined` for a nullable body is reported as `null`: `JSON.stringify` would drop the
            // key, leaving `{}` where the output schema requires `value`.
            const value = shape.key === 'value' ? `${wire ?? 'result'} ?? null` : (wire ?? 'result');
            lines.push(`        const resultJson = JSON.stringify({ ${shape.key}: ${value} }${bigint ? ', bigIntReplacer' : ''});`);
            lines.push(`        return { content: [{ type: 'text', text: resultJson }], structuredContent: JSON.parse(resultJson) };`);
        } else if (wire) {
            // The text and the structured content report the same serialized result. The structured
            // content is the parsed-back JSON, as in the bigint case below: the serialized value is
            // typed `unknown`, and the dispatcher serializes it again.
            lines.push(`        const resultJson = JSON.stringify(${wire}${bigint ? ', bigIntReplacer' : ''});`);
            lines.push(
                structured
                    ? `        return { content: [{ type: 'text', text: resultJson }], structuredContent: JSON.parse(resultJson) };`
                    : `        return { content: [{ type: 'text', text: resultJson }] };`,
            );
        } else if (!bigint) {
            if (structured) {
                lines.push(`        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };`);
            } else {
                lines.push(`        return { content: [{ type: 'text', text: JSON.stringify(result) }] };`);
            }
        } else if (structured) {
            // `structuredContent` is serialized again by the dispatcher (Koa's `ctx.body`, or the SDK
            // transport), which would throw on the same `bigint`, so it is the parsed-back JSON
            // rather than the raw result: the `"123n"` strings the text content carries.
            lines.push(`        const resultJson = JSON.stringify(result, bigIntReplacer);`);
            lines.push(`        return { content: [{ type: 'text', text: resultJson }], structuredContent: JSON.parse(resultJson) };`);
        } else {
            lines.push(`        return { content: [{ type: 'text', text: JSON.stringify(result, bigIntReplacer) }] };`);
        }
    }
    lines.push('    }');
    lines.push('}');

    return lines;
}

// ─── Public entry points ────────────────────────────────────────────────────

/** The exported register-fn name for an op-root file, e.g. `payments.op` → `registerPaymentsMcpTools`. */
export function deriveMcpRegisterFnName(file: string): string {
    return `register${deriveBaseName(file)}McpTools`;
}

/** The exported catalog fn for an op-root file, e.g. `payments.op` → `registerPaymentsMcpCatalog`. */
export function deriveMcpRegisterCatalogFnName(file: string): string {
    return `register${deriveBaseName(file)}McpCatalog`;
}

/** The exported fn registering a file's tool classes, e.g. `payments.op` → `registerPaymentsMcpToolClasses`. */
export function deriveMcpRegisterClassesFnName(file: string): string {
    return `register${deriveBaseName(file)}McpToolClasses`;
}

/** Generate one `<filename>.mcp.ts` for an op-root: tool handler classes + a per-file register fn. */
export function generateMcpFile(root: OpRootNode, options: McpCodegenOptions = {}): string {
    const includeInternal = options.includeInternal ?? false;
    const plans = planTools(root, includeInternal, options.catalog, options.models);

    // Args schema consts (also drive the JSON-Schema definitions).
    const argsConsts = plans.map(p => `const ${p.argsConstName} = ${argsSchemaExpr(buildArgsProps(p.route, p.op, options))};`);

    // Tool classes.
    const inlineSerializers = new Map<string, string[]>();
    const classes = plans.map(p => renderToolClass(p, root.file, options, inlineSerializers).join('\n'));

    // Per-file register fns: one for the listed tools and one for the catalog, each emitted only when
    // it has something to add, so neither takes parameters it never reads.
    const registerFn: string[] = [];
    const addTo = (doc: string, fnName: string, members: ToolPlan[]) => {
        if (members.length === 0) return;
        registerFn.push(`/** ${doc} */`);
        registerFn.push(`export function ${fnName}(map: McpToolHandlerMap, container: Container): void {`);
        for (const p of members) registerFn.push(`    map.set('${escapeSingleQuoted(p.toolName)}', container.get(${p.className}));`);
        registerFn.push('}');
        registerFn.push('');
    };
    addTo(
        "Add this file's tools to the tool map.",
        deriveMcpRegisterFnName(root.file),
        plans.filter(p => p.listed),
    );
    addTo(
        "Add a handler for each of this file's operations to the catalog, unlisted in `tools/list`.",
        deriveMcpRegisterCatalogFnName(root.file),
        plans.filter(p => p.inCatalog),
    );
    registerFn.push(`/** Register this file's tool classes on the registry, so the tool maps can resolve them. */`);
    registerFn.push(`export function ${deriveMcpRegisterClassesFnName(root.file)}(registry: Registry): void {`);
    for (const p of plans) registerFn.push(`    registry.register(${p.className}).useClass(${p.className}).asSingleton();`);
    registerFn.push('}');

    const serializerDecls = [...inlineSerializers.values()].map(decl => decl.join('\n'));
    const bodyCore = [argsConsts.join('\n'), ...serializerDecls, classes.join('\n\n'), registerFn.join('\n')].filter(Boolean).join('\n\n');

    // Zod scalar helper consts (must precede the args consts that reference them).
    const helperConsts = [...scalarHelperLines(bodyCore), ...wireDeclsFor([bodyCore])];
    if (/\brequireMcpContainer\b/.test(bodyCore)) helperConsts.push(...REQUIRE_MCP_CONTAINER_LINES);
    const bodyWithHelpers = [helperConsts.join('\n'), bodyCore].filter(Boolean).join('\n\n');

    // ── Imports ──
    const needsParseAndValidate = plans.some(p => buildArgsProps(p.route, p.op, options).length > 0);
    const imports: string[] = [];
    imports.push(`import { Injectable, type Container, type Registry } from 'injectkit';`);
    imports.push(`import { z } from 'zod';`);

    const luxon: string[] = [];
    if (/\bDateTime\b/.test(bodyWithHelpers)) luxon.push('DateTime');
    if (/\bInterval\b/.test(bodyWithHelpers)) luxon.push('Interval');
    if (/\bDuration\b/.test(bodyWithHelpers)) luxon.push('Duration');
    if (luxon.length > 0) imports.push(`import { ${luxon.join(', ')} } from 'luxon';`);
    if (/\bDecimal\b/.test(bodyWithHelpers)) imports.push(DECIMAL_IMPORT);

    imports.push(`import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';`);

    // The mcp import turns into a mixed value/type one as soon as a tool guards itself, and the
    // policy imports follow the same rule: nothing a file does not reference reaches its imports.
    const guardsItself = /\brequireMcpPolicy\b/.test(bodyWithHelpers);
    const mcpValues = ['requireMcpPolicy', 'withMcpUi'].filter(name => new RegExp(`\\b${name}\\b`).test(bodyWithHelpers));
    const mcpTypes = `type McpToolHandler, type McpToolHandlerMap, type McpToolContext`;
    imports.push(
        mcpValues.length > 0
            ? `import { ${mcpValues.join(', ')}, ${mcpTypes} } from '@maroonedsoftware/mcp';`
            : `import type { McpToolHandler, McpToolHandlerMap, McpToolContext } from '@maroonedsoftware/mcp';`,
    );
    if (guardsItself) imports.push(`import { PolicyService } from '@maroonedsoftware/policies';`);
    if (/\bMFA_SATISFIED_POLICY\b/.test(bodyWithHelpers)) imports.push(`import { MFA_SATISFIED_POLICY } from '@maroonedsoftware/authentication';`);
    if (needsParseAndValidate) imports.push(`import { parseAndValidate } from '@maroonedsoftware/zod';`);
    if (/\bbigIntReplacer\b/.test(bodyWithHelpers)) imports.push(BIGINT_REPLACER_IMPORT);

    // Service imports (one per distinct service used by the emitted tools).
    const serviceModules = new Map<string, string>();
    for (const p of plans) {
        const svc = inferService(p.op, p.route, root.file).className;
        if (!serviceModules.has(svc)) {
            serviceModules.set(svc, root.services?.[svc] ?? root.meta[svc] ?? deriveModulePath(svc, options.servicePathTemplate));
        }
    }
    for (const [svc, mod] of [...serviceModules.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        imports.push(`import { ${svc} } from '${escapeSingleQuoted(mod)}';`);
    }

    // Schema imports.
    // A model's response serializer lives beside its schema, so it is imported the same way.
    const schemaIds = collectSchemaIds(plans, options);
    for (const m of options.modelsWithSerializer ?? []) if (namesSerializer(bodyWithHelpers, m)) schemaIds.add(serializeFnName(m));
    imports.push(...schemaImportLines(schemaIds, options));

    const header = `// Auto-generated MCP tools\n// generated from ${sourceLink(basename(root.file), options.outPath, root.file)}`;

    return `${header}\n${imports.join('\n')}\n\n${bodyWithHelpers}\n`;
}

/** One entry per emitted `<filename>.mcp.ts` for the aggregator to import. */
export interface McpAggregatorEntry {
    /** The file's register fn for its listed tools, e.g. `registerPaymentsMcpTools`. Absent when it has none. */
    registerFn?: string;
    /** The file's register fn for its catalog handlers, e.g. `registerPaymentsMcpCatalog`. Absent when it has none. */
    registerCatalogFn?: string;
    /** The file's exported fn registering its tool classes, e.g. `registerPaymentsMcpToolClasses`. */
    registerClassesFn: string;
    /** Module specifier for the file, relative to the aggregator and `.js`-suffixed. */
    importPath: string;
}

/**
 * Generate the aggregator `mcp.tools.ts` that assembles the single McpToolHandlerMap, and with
 * `catalog` on, the `McpToolCatalog` of every operation beside it.
 */
export function generateMcpAggregator(entries: McpAggregatorEntry[], options: { catalog?: boolean } = {}): string {
    const sorted = [...entries].sort((a, b) => a.registerClassesFn.localeCompare(b.registerClassesFn));
    const listed = sorted.flatMap(e => (e.registerFn ? [e.registerFn] : []));
    const catalog = sorted.flatMap(e => (e.registerCatalogFn ? [e.registerCatalogFn] : []));
    const lines: string[] = [];
    lines.push(
        options.catalog
            ? `import { Injectable, type Container, type Registry } from 'injectkit';`
            : `import { type Container, type Registry } from 'injectkit';`,
    );
    lines.push(`import { McpToolHandlerMap } from '@maroonedsoftware/mcp';`);
    for (const e of sorted) {
        const names = [e.registerFn, options.catalog ? e.registerCatalogFn : undefined, e.registerClassesFn].filter(Boolean);
        lines.push(`import { ${names.join(', ')} } from '${e.importPath}';`);
    }
    lines.push('');
    lines.push('/**');
    lines.push(' * Build the MCP tool map: the tools `tools/list` reports.');
    lines.push(' *');
    lines.push(' * Bind it to the `McpToolHandlerMap` token from a factory, which is what supplies the');
    lines.push(' * `Container` needed to resolve each handler:');
    lines.push(' *');
    lines.push(' * ```ts');
    lines.push(' * registry.register(McpToolHandlerMap).useFactory(registerMcpTools).asSingleton();');
    lines.push(' * ```');
    lines.push(' */');
    // With the catalog on, a project may flag no operation at all, and the container goes unread.
    lines.push(`export function registerMcpTools(${listed.length > 0 ? 'container' : '_container'}: Container): McpToolHandlerMap {`);
    lines.push('    const map = new McpToolHandlerMap();');
    for (const fn of listed) lines.push(`    ${fn}(map, container);`);
    lines.push('    return map;');
    lines.push('}');
    if (options.catalog) {
        lines.push('');
        lines.push('/**');
        lines.push(' * A handler for every operation a tool can serve, flagged `mcp:` or not, kept apart from the');
        lines.push(' * listed tools. Its own token, since `McpToolHandlerMap` is bound to `registerMcpTools`.');
        lines.push(' */');
        lines.push('@Injectable()');
        lines.push('export class McpToolCatalog extends McpToolHandlerMap {}');
        lines.push('');
        lines.push('/**');
        lines.push(' * Build the catalog. Nothing lists it: a meta tool (one that searches the API, say) looks a');
        lines.push(' * handler up by name and calls it. Bind it from a factory, as `registerMcpTools` is bound:');
        lines.push(' *');
        lines.push(' * ```ts');
        lines.push(' * registry.register(McpToolCatalog).useFactory(registerMcpCatalog).asSingleton();');
        lines.push(' * ```');
        lines.push(' */');
        lines.push(`export function registerMcpCatalog(${catalog.length > 0 ? 'container' : '_container'}: Container): McpToolCatalog {`);
        lines.push('    const map = new McpToolCatalog();');
        for (const fn of catalog) lines.push(`    ${fn}(map, container);`);
        lines.push('    return map;');
        lines.push('}');
    }
    lines.push('');
    lines.push('/**');
    lines.push(' * Register every generated tool class on the registry, so the tool maps can resolve them:');
    lines.push(' *');
    lines.push(' * ```ts');
    lines.push(' * registerMcpToolClasses(registry);');
    lines.push(' * ```');
    lines.push(' */');
    lines.push('export function registerMcpToolClasses(registry: Registry): void {');
    for (const e of sorted) lines.push(`    ${e.registerClassesFn}(registry);`);
    lines.push('}');
    return lines.join('\n') + '\n';
}

/**
 * Generate the optional `mcp.router.ts` — the standard ServerKit route wiring for the dispatcher.
 *
 * The whole file is framework-specific boilerplate rather than a per-operation render, so the
 * adapter owns the template. Defaults to Koa, matching the router generator.
 */
export function generateMcpRouter(
    options: { path?: string; framework?: ServerFramework; security?: SecurityNode; resolve?: McpResolveMode } = {},
): string {
    const framework = options.framework ?? KOA_SERVER_FRAMEWORK;
    const guards: RouteMiddleware = { bodyContentTypes: ['application/json'] };

    // Defaults to a session check with no policy, matching `defaultMcpMountSecurity` for a config
    // that names none. The tools behind the mount enforce their own declarations either way.
    const policy = policyGuard(framework, options.security ?? { policy: false, loc: SYNTHETIC_LOC });
    if (policy) guards.policy = policy;

    // A per-call tool reads its container off the MCP context, so the mount has to put it there.
    return framework.mcpRouter({ path: options.path ?? '/mcp', guards, passContainer: options.resolve === 'perCall' });
}

/**
 * The mount guard for a config that names no `mcp.security`: open when any exposed tool is declared
 * `security: none`, and a bare session check otherwise.
 *
 * One route serves every tool, so the mount can be no stricter than the most permissive tool behind
 * it without locking that tool out. It is still never weaker than the contracts, because each
 * handler asserts its own policy — the mount only decides whether an unauthenticated caller is
 * turned away at the door or inside the tool.
 */
export function defaultMcpMountSecurity(roots: readonly OpRootNode[], includeInternal: boolean): SecurityNode {
    for (const root of roots) {
        for (const plan of planTools(root, includeInternal)) {
            if (plan.listed && plan.security === SECURITY_NONE) return SECURITY_NONE;
        }
    }
    return { policy: false, loc: SYNTHETIC_LOC };
}
