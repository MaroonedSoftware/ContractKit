import type {
    OpRootNode,
    OpRouteNode,
    OpOperationNode,
    OpRequestBodyNode,
    OpResponseNode,
    OpResponseBodyNode,
    OpResponseHeaderNode,
    ContractTypeNode,
    FieldNode,
    ModelNode,
    OpParamNode,
    ParamSource,
    ScalarTypeNode,
} from '@contractkit/core';
import {
    resolveModifiers,
    isJsonMime,
    classifyContentType,
    observableResponses,
    thrownResponses,
    PATH_PARAM_RE_G,
    toIdentifier,
    deriveSdkMethodName,
    eventStreamResponse,
} from '@contractkit/core';
import {
    renderInputTsType,
    renderOutputTsType,
    quoteKey,
    headerNameToProperty,
    escapeJsDocLines,
    escapeSingleQuoted,
    sourceLink,
    JSON_VALUE_TYPE_DECL,
} from './ts-render.js';
import { requestWireFields } from './codegen-wire-input.js';
import { pascalToDotCase, typeNeedsScalar } from './codegen-contract.js';
import { bodyTypesStructurallyEqual } from './codegen-operation.js';
import { reviveFnName, renderInlineReviver, typeReachesDecimal, coerceDeclsFor } from './codegen-revive.js';
import { calledSerializerModels, renderInlineSerializer, serializeFnName, temporalWireFormat, wireDeclsFor } from './codegen-serialize.js';
import { DECIMAL_IMPORT, sdkDecimalCloneFor } from './decimal-runtime.js';
import { typeReachesBigInt } from './bigint-runtime.js';
import { bindIdentifiers } from './reserved-words.js';
import { basename, dirname, relative } from 'path';

// ─── Body strategy ────────────────────────────────────────────────────────

type BodyStrategy =
    | { kind: 'none' }
    | { kind: 'single'; body: OpRequestBodyNode }
    | { kind: 'multi-equal'; bodies: OpRequestBodyNode[] }
    | { kind: 'multi-formdata-detect'; bodies: OpRequestBodyNode[] }
    | { kind: 'multi-required-arg'; bodies: OpRequestBodyNode[] };

/**
 * Serialize expression for a single MIME, given the source body var (e.g. 'body').
 *
 * @param wire The body with its `date`, `time` and `decimal` values rewritten, from
 * {@link bodyWireExpr}, when it holds any. A multipart body is `FormData` and never has one.
 */
function jsonOrFormSerialize(varName: string, contentType: string, wire?: string): string {
    if (contentType === 'application/x-www-form-urlencoded') {
        return wire
            ? `new URLSearchParams(${wire} as Record<string, string>).toString()`
            : `new URLSearchParams(${varName} as unknown as Record<string, string>).toString()`;
    }
    if (contentType === 'multipart/form-data') {
        return `(${varName} as FormData)`;
    }
    // application/json + any `+json` structured suffix — JSON.stringify with bigint support.
    return `JSON.stringify(${wire ?? varName}, bigIntReplacer)`;
}

/**
 * Build a runtime expression that picks the right serialization based on a contentType variable.
 * Used by the SDK when the caller passes (or defaults to) a content-type at call time.
 *
 * @param wireFor The rewritten body for the arm at each index, as {@link jsonOrFormSerialize} takes it.
 */
function renderSerializeExpr(varName: string, bodies: OpRequestBodyNode[], ctVar: string, wireFor: (index: number) => string | undefined): string {
    // Build a chained ternary, last MIME is the fallback
    const arms = bodies.slice(0, -1);
    const last = bodies[bodies.length - 1]!;
    let expr = jsonOrFormSerialize(varName, last.contentType, wireFor(bodies.length - 1));
    for (let i = arms.length - 1; i >= 0; i--) {
        const arm = arms[i]!;
        expr = `${ctVar} === '${arm.contentType}' ? ${jsonOrFormSerialize(varName, arm.contentType, wireFor(i))} : ${expr}`;
    }
    return expr;
}

function classifyBodyStrategy(op: OpOperationNode): BodyStrategy {
    const bodies = op.request?.bodies ?? [];
    if (bodies.length === 0) return { kind: 'none' };
    if (bodies.length === 1) return { kind: 'single', body: bodies[0]! };
    if (bodies.every(b => bodyTypesStructurallyEqual(b.bodyType, bodies[0]!.bodyType))) {
        return { kind: 'multi-equal', bodies };
    }
    if (bodies.some(b => b.contentType === 'multipart/form-data')) {
        return { kind: 'multi-formdata-detect', bodies };
    }
    return { kind: 'multi-required-arg', bodies };
}

// ─── Public entry point ────────────────────────────────────────────────────

/** Options shared by every SDK code-generation entry point. */
export interface SdkCodegenOptions {
    /** Template for type import paths when `modelOutPaths` is not provided. Supports `{module}` and `{base}`. */
    typeImportPathTemplate?: string;
    /** Absolute path of the file currently being generated. Used to compute relative imports. */
    outPath?: string;
    /** Map from model name → absolute output file path (for cross-module type imports) */
    modelOutPaths?: Map<string, string>;
    /** Absolute path to the shared sdk-options.ts file (if set, imports SdkOptions instead of defining inline) */
    sdkOptionsPath?: string;
    /** Set of model names that have Input variants (models with visibility modifiers) */
    modelsWithInput?: Set<string>;
    /** Set of model names that have Output variants (models with format(output=...)) */
    modelsWithOutput?: Set<string>;
    /**
     * Models whose request keys `format(input=)` renames, directly or below them. A request body,
     * query or header object referencing one is typed with its `WireInput` type.
     */
    modelsWithWireInput?: Set<string>;
    /** Model names carrying a `decimal`, whose response bodies need rehydrating client-side. */
    modelsWithDecimal?: Set<string>;
    /** Model names carrying a `bigint`, directly or transitively. Selects the JSON reviver. */
    modelsWithBigInt?: Set<string>;
    /**
     * Models whose types file declares a `serializeX`, from `computeModelsWithSerializer`. A request
     * body reaching one is passed through it before it is stringified.
     */
    modelsWithSerializer?: Set<string>;
    /** Every model in scope, for resolving discriminated-union members inside an inline reviver. */
    modelMap?: Map<string, ModelNode>;
    /**
     * Whether to emit SDK methods for operations marked `internal`. Defaults to `false` —
     * internal ops are omitted from the SDK so consumers don't pick them up. Set to `true`
     * to include them (e.g. for an internal-use SDK).
     */
    includeInternal?: boolean;
    /**
     * Override the generated client class name. When omitted, falls back to
     * `deriveClientClassName(root.file)` (the legacy per-file name). The aggregator
     * uses this to emit `<Area><Subarea>Client` for area+subarea leaf files.
     */
    clientClassName?: string;
}

/**
 * Returns true if the root contains at least one operation eligible for SDK emission.
 * With `includeInternal: false` (default) that means at least one non-internal op; with
 * `includeInternal: true` any op qualifies.
 */
export function hasPublicOperations(root: OpRootNode, includeInternal = false): boolean {
    for (const route of root.routes) {
        for (const op of route.operations) {
            if (includeInternal || !resolveModifiers(route, op).includes('internal')) return true;
        }
    }
    return false;
}

/**
 * Returns true if an operation the SDK emits for `root` names a scalar with the given `name` in
 * one of its inline types: a path, query or header param, a request body, or a response body or
 * header.
 *
 * The contract roots alone undercount what a client needs. A `date` query param is typed
 * `DateTime` in the method signature and a `decimal` in an inline response body pulls in the
 * reviver prelude, so a client can import `luxon` or `decimal.js` with no model using either.
 * Model references are not followed: the model's own type file carries its imports, and the
 * contract roots cover it. Internal operations are skipped unless `includeInternal` is set,
 * matching {@link generateSdk}.
 */
export function opRootNeedsScalar(root: OpRootNode, name: string, includeInternal = false): boolean {
    const sourceNeeds = (source: ParamSource | undefined): boolean => {
        if (!source) return false;
        if (source.kind === 'params') return source.nodes.some(p => typeNeedsScalar(p.type, name));
        if (source.kind === 'type') return typeNeedsScalar(source.node, name);
        return false;
    };
    for (const route of root.routes) {
        for (const op of route.operations) {
            if (!includeInternal && resolveModifiers(route, op).includes('internal')) continue;
            if (sourceNeeds(route.params) || sourceNeeds(op.query) || sourceNeeds(op.headers)) return true;
            if (op.request?.bodies.some(b => typeNeedsScalar(b.bodyType, name))) return true;
            for (const response of op.responses) {
                if (response.bodies.some(b => typeNeedsScalar(b.bodyType, name))) return true;
                if (response.headers?.some(h => typeNeedsScalar(h.type, name))) return true;
            }
        }
    }
    return false;
}

/**
 * Generate a complete `*.client.ts` file for one operation root: imports, the client class
 * declaration, and one method per public operation. Used for top-level (no-area) files and
 * for subarea-leaf files. Area-level files are NOT routed through this — their methods get
 * inlined into the SDK aggregator via {@link generateClientMethods} + {@link generateSdkAggregator}.
 */
export function generateSdk(root: OpRootNode, options: SdkCodegenOptions = {}): string {
    const lines: string[] = [];
    const includeInternal = options.includeInternal ?? false;

    const types = collectTypes(root, options.modelsWithInput, options.modelsWithOutput, includeInternal, options.modelsWithWireInput);
    const clientClassName = options.clientClassName ?? deriveClientClassName(root.file);

    // The method bodies are generated first so the imports can be read off them, the same way
    // codegen-operation decides its imports from the code it just emitted. A reviver import that
    // came from a predicate instead could drift and leave an unused local behind.
    const inlineRevivers = new Map<string, string[]>();
    const serialize = newBodySerializeState();
    const classBody: string[] = [];
    for (const route of root.routes) {
        for (const op of route.operations) {
            const mods = resolveModifiers(route, op);
            if (!includeInternal && mods.includes('internal')) continue;
            classBody.push('');
            classBody.push(...generateMethod(route, op, root.file, options, inlineRevivers, serialize));
        }
    }

    const inlineReviverDecls = [...inlineRevivers.values()].flat();
    const inlineSerializerDecls = [...serialize.inlineSerializers.values()].flat();
    const decimalPrelude = inlinePreludeFor([...inlineReviverDecls, ...inlineSerializerDecls]);
    // Computed here rather than at its splice point below, so the import filter can see the
    // aliases: an error-body alias is a genuine reference to a model type.
    const errorAliases = generateErrorBodyAliases(root, options);

    // Type-only imports, plus the model revivers the methods actually call.
    //
    // `collectTypes` walks the AST and so reports every model a request body names, including one
    // carried by a `multipart/form-data` body — which `buildMethodParams` types as `FormData`, so
    // the model is never mentioned in the emitted code and its import is unused. Rather than
    // special-casing multipart in `collectTypes`, which validating multipart bodies would later
    // have to undo, keep only the types the emitted text actually names. This is the same
    // text-derived idiom the reviver imports already use just below.
    const referenced = referencedTypes(types, [...classBody, ...errorAliases, ...inlineReviverDecls, ...inlineSerializerDecls]);
    if (referenced.length > 0) {
        lines.push(
            ...generateTypeImports(
                referenced,
                root.file,
                options,
                usedRevivers([...classBody, ...inlineReviverDecls]),
                usedSerializers(serialize, options),
            ),
        );
    }
    lines.push(...scalarClassImports([...classBody, ...errorAliases, ...decimalPrelude, ...inlineReviverDecls, ...inlineSerializerDecls]));

    // SdkOptions import (from shared file) or inline fallback
    if (options.sdkOptionsPath && options.outPath) {
        let rel = relative(dirname(options.outPath), options.sdkOptionsPath);
        rel = rel.replace(/\.ts$/, '.js');
        if (!rel.startsWith('.')) rel = './' + rel;
        const jsonImport = sdkNeedsJson(root, includeInternal) ? ', JsonValue' : '';
        const sse = sseRuntimeImports(classBody);
        lines.push(`import type { ${['SdkFetch', ...sse.types].join(', ')}${jsonImport} } from '${rel}';`);
        const valueImports: string[] = [...sse.values];
        if (sdkNeedsBigIntReplacer(root, includeInternal)) valueImports.push('bigIntReplacer');
        // Aliased rather than emitted at each call site: the method bodies are identical either
        // way, and the import line is where the choice is legible.
        if (sdkParsesJsonResponse(root, includeInternal)) {
            valueImports.push(sdkResponsesUseBigInt(root, options, includeInternal) ? 'parseJsonWithBigInt as parseJson' : 'parseJson');
        }
        if (sdkNeedsQueryString(root, includeInternal)) valueImports.push('buildQueryString');
        if (sdkNeedsHeaders(root, includeInternal)) valueImports.push('buildHeaders');
        if (sdkNeedsReadContentType(root, includeInternal)) valueImports.push('readContentType');
        if (usesParseBigIntHeader(classBody)) valueImports.push('parseBigIntHeader');
        if (usesEncodePathParam(classBody)) valueImports.push('encodePathParam');
        if (valueImports.length > 0) {
            lines.push(`import { ${valueImports.join(', ')} } from '${rel}';`);
        }
    } else {
        lines.push('');
        lines.push('export class SdkError<TBody = unknown> extends Error {');
        lines.push('    constructor(');
        lines.push('        public readonly status: number,');
        lines.push('        public readonly statusText: string,');
        lines.push('        public readonly body: TBody,');
        lines.push('        public readonly headers: Headers,');
        lines.push('    ) {');
        lines.push('        super(`${status} ${statusText}`);');
        lines.push("        this.name = 'SdkError';");
        lines.push('    }');
        lines.push('}');
        lines.push('');
        lines.push('export interface SdkRequestInit extends RequestInit {');
        lines.push('    /**');
        lines.push('     * Statuses this operation declares as values rather than errors — a 304 from');
        lines.push('     * conditional-GET middleware, or an error status the service returns deliberately.');
        lines.push('     * Anything else at or above 400 still throws SdkError.');
        lines.push('     */');
        lines.push('    expectStatuses?: number[];');
        lines.push('}');
        lines.push('');
        lines.push('export type SdkFetch = (url: string, init: SdkRequestInit) => Promise<Response>;');
        lines.push('');
        lines.push('export interface SdkOptions {');
        lines.push('    baseUrl: string;');
        lines.push('    headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);');
        lines.push('    fetch?: SdkFetch;');
        lines.push('    /** Called once per request to produce a unique X-Request-ID header value */');
        lines.push('    requestIdFactory?: () => string;');
        lines.push('}');
        lines.push('');
        lines.push('export function readContentType(res: Response): string {');
        lines.push("    return res.headers.get('content-type')?.split(';')[0]?.trim() ?? '';");
        lines.push('}');
        lines.push('');
        lines.push(...RANDOM_REQUEST_ID_DECL);
        lines.push('');
        lines.push('export function createSdkFetch(options: SdkOptions): SdkFetch {');
        lines.push('    const getRequestId = options.requestIdFactory ?? randomRequestId;');
        lines.push('    return async (url: string, init: SdkRequestInit): Promise<Response> => {');
        lines.push("        const baseHeaders = typeof options.headers === 'function'");
        lines.push('            ? await options.headers()');
        lines.push('            : options.headers ?? {};');
        lines.push('        const res = await fetch(`${options.baseUrl}${url}`, {');
        lines.push('            ...init,');
        lines.push("            headers: { ...baseHeaders, 'X-Request-ID': getRequestId(), ...init.headers as Record<string, string> },");
        lines.push('        });');
        lines.push('        if (!res.ok && !(init.expectStatuses ?? []).includes(res.status)) {');
        lines.push('            const text = await res.text();');
        lines.push('            let body: unknown;');
        lines.push('            try { body = JSON.parse(text); } catch { body = text; }');
        lines.push('            throw new SdkError(res.status, res.statusText, body, res.headers);');
        lines.push('        }');
        lines.push('        return res;');
        lines.push('    };');
        lines.push('}');
        lines.push('');
        lines.push('export function buildQueryString(query: object | undefined): string {');
        lines.push('    const searchParams = new URLSearchParams();');
        lines.push('    if (query) {');
        lines.push('        for (const [k, v] of Object.entries(query)) {');
        lines.push('            if (v === undefined || v === null) continue;');
        lines.push('            if (Array.isArray(v)) { for (const item of v) searchParams.append(k, String(item)); }');
        lines.push('            else searchParams.set(k, String(v));');
        lines.push('        }');
        lines.push('    }');
        lines.push('    const qs = searchParams.toString();');
        lines.push("    return qs ? `?${qs}` : '';");
        lines.push('}');
        lines.push('');
        lines.push(...BUILD_HEADERS_DECL);
        lines.push('');
        if (usesEncodePathParam(classBody)) {
            lines.push(...ENCODE_PATH_PARAM_DECL);
            lines.push('');
        }
        if (usesParseBigIntHeader(classBody)) {
            lines.push(...PARSE_BIGINT_HEADER_DECL);
            lines.push('');
        }
        const sse = sseRuntimeImports(classBody);
        if (sse.values.includes('parseSse')) {
            lines.push(...SSE_RUNTIME_DECL);
            lines.push('');
        }
        if (sse.values.includes('bigIntReviver')) {
            lines.push(...BIGINT_REVIVER_DECL);
            lines.push('');
        }
        lines.push('export async function parseJson<T>(res: Response): Promise<T> {');
        lines.push(
            sdkResponsesUseBigInt(root, options, includeInternal)
                ? '    return JSON.parse(await res.text(), bigIntReviver) as T;'
                : '    return JSON.parse(await res.text()) as T;',
        );
        lines.push('}');
    }

    if (sdkNeedsJson(root, includeInternal) && !(options.sdkOptionsPath && options.outPath)) {
        lines.push(JSON_VALUE_TYPE_DECL);
    }

    lines.push('');

    if (errorAliases.length > 0) {
        lines.push(...errorAliases);
        lines.push('');
    }

    if (decimalPrelude.length > 0) {
        lines.push('');
        lines.push(...decimalPrelude);
    }

    // Wrappers for bodies with no `reviveX` or `serializeX` of their own: an inline object, a
    // record, a tuple.
    for (const decl of [...inlineRevivers.values(), ...serialize.inlineSerializers.values()]) {
        lines.push('');
        lines.push(...decl);
    }

    // Client class
    lines.push('/**');
    lines.push(` * generated from ${sourceLink(basename(root.file), options.outPath, root.file)}`);
    lines.push(' */');
    lines.push(`export class ${clientClassName} {`);
    lines.push('    constructor(private fetch: SdkFetch) {}');
    lines.push(...classBody);

    lines.push('}');
    lines.push('');

    return lines.join('\n');
}

/**
 * Render the method-block lines for an operation file as if they were declared inside a
 * client class.
 *
 * Skips operations marked `internal` unless `options.includeInternal` is set.
 *
 * @returns `lines`, one consolidated array pre-indented for class-body level with leading blank
 * lines between methods; `methodNames`, used by the caller to detect cross-file collisions when
 * several files contribute to the same area-level client; `inlineDecls`, the module-level
 * functions the methods reference (inline revivers and serializers), which the caller must splice
 * in above the class along with the helpers {@link inlinePreludeFor} finds in them;
 * `serializerModels`, the models whose `serializeX` the methods call. The emitting file derives
 * its other imports from these lines.
 */
export function generateClientMethods(
    root: OpRootNode,
    options: SdkCodegenOptions,
): { lines: string[]; methodNames: string[]; inlineDecls: string[][]; serializerModels: string[] } {
    const lines: string[] = [];
    const methodNames: string[] = [];
    const includeInternal = options.includeInternal ?? false;
    const inlineRevivers = new Map<string, string[]>();
    const serialize = newBodySerializeState();
    for (const route of root.routes) {
        for (const op of route.operations) {
            const mods = resolveModifiers(route, op);
            if (!includeInternal && mods.includes('internal')) continue;
            lines.push('');
            lines.push(...generateMethod(route, op, root.file, options, inlineRevivers, serialize));
            methodNames.push(deriveSdkMethodName(op, route));
        }
    }
    // Returned undivided rather than with their helpers prepended: several files feed one area
    // client, and each helper has to be declared there once.
    const inlineDecls = [...inlineRevivers.values(), ...serialize.inlineSerializers.values()];
    return { lines, methodNames, inlineDecls, serializerModels: usedSerializers(serialize, options) };
}

/**
 * Declarations a client file needs for the inline revivers and serializers it carries.
 *
 * An inline wrapper calls `__dec`, `__wireDt` and the like, which are file-local to the *types*
 * module and not exported, so a client file that has one needs its own copy, along with the
 * private decimal.js clone `__dec` builds through, since nothing else in the file declares it. The
 * imports these declarations need are left to {@link scalarClassImports}, which reads them off the
 * emitted text.
 */
function inlinePreludeFor(declLines: string[]): string[] {
    const decls = [...coerceDeclsFor(declLines), ...wireDeclsFor(declLines)];
    if (decls.length === 0) return [];
    const clone = sdkDecimalCloneFor(decls);
    const preamble = clone.length > 0 ? [...clone, ''] : [];
    return [...preamble, ...decls];
}

/**
 * The `decimal.js` and `luxon` imports a client file needs, read off the code it emits.
 *
 * Every place a client can name one of these classes counts: a method signature (a `date` query
 * parameter is typed `DateTime`), a response header conversion (`DateTime.fromISO`), an inline
 * response or error-body type, and the reviver prelude. Deciding from any one of them alone is how
 * a `date` query parameter came to be typed `DateTime` in a file that never imported it.
 *
 * Doc comments are skipped and a quoted or property-key spelling does not count, so a description
 * that mentions `DateTime`, an inline object with a `Decimal:` key, or the `'[object Decimal]'` tag
 * `__wireDec` compares against, adds no unused import.
 */
function scalarClassImports(emitted: string[]): string[] {
    const code = emitted
        .filter(l => !/^\s*(\/\*\*|\*|\/\/)/.test(l))
        .join('\n')
        .replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
    const uses = (name: string) => new RegExp(`(?<![A-Za-z0-9_$.'"])${name}(?![A-Za-z0-9_$'"]|\\??:)`).test(code);
    const imports: string[] = [];
    if (uses('Decimal')) imports.push(DECIMAL_IMPORT);
    const luxon = ['DateTime', 'Duration'].filter(uses);
    if (luxon.length > 0) imports.push(`import { ${luxon.join(', ')} } from 'luxon';`);
    return imports;
}

/**
 * Narrow a collected type list to the names the emitted code actually mentions.
 *
 * Boundaries are spelled out rather than using `\b`, so a model name containing `-`, `.` or `$`
 * is matched correctly. A name appearing only inside a doc string counts as a reference and the
 * import is kept: an unnecessary import is untidy, a missing one does not compile.
 */
function referencedTypes(types: string[], emitted: string[]): string[] {
    const haystack = emitted.join('\n');
    return types.filter(t => {
        const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`).test(haystack);
    });
}

/**
 * The models whose `serializeX` a file's methods call, read off the call-site expressions and the
 * inline serializers rather than the class body, where a method name can spell `serializeX(` too.
 */
function usedSerializers(state: BodySerializeState, options: SdkCodegenOptions): string[] {
    return calledSerializerModels([...state.calls, ...[...state.inlineSerializers.values()].flat()], options.modelsWithSerializer ?? new Set());
}

/**
 * Model reviver names the emitted lines call. Pass the inline `__revive…` wrappers along with the
 * method bodies: a wrapper for an intersection or an inline object calls the `reviveX` of each model
 * it holds. The wrappers themselves are local and never matched, `_` being a word character.
 */
function usedRevivers(lines: string[]): string[] {
    const found = new Set<string>();
    for (const m of lines.join('\n').matchAll(/\brevive[A-Z]\w*/g)) found.add(m[0]);
    return [...found].sort();
}

// ─── Method generation ────────────────────────────────────────────────────

function generateMethod(
    route: OpRouteNode,
    op: OpOperationNode,
    file: string,
    options: SdkCodegenOptions,
    inlineRevivers?: Map<string, string[]>,
    serialize?: BodySerializeState,
): string[] {
    const revive: ReviveContext | undefined =
        options.modelsWithDecimal && options.modelsWithDecimal.size > 0 && inlineRevivers
            ? {
                  modelsWithDecimal: options.modelsWithDecimal,
                  modelsWithOutput: options.modelsWithOutput,
                  modelMap: options.modelMap,
                  inlineRevivers,
                  nameHint: '',
              }
            : undefined;
    const lines: string[] = [];
    const methodName = deriveSdkMethodName(op, route);
    /** Identifies the operation in a codegen rejection, which the CLI scopes to this plugin. */
    const where = `${op.method.toUpperCase()} ${route.path}`;
    const methodPascal = `${methodName.charAt(0).toUpperCase()}${methodName.slice(1)}`;
    const mRevive = hint(revive, methodPascal);
    const httpMethod = op.method.toUpperCase();
    const { modelsWithInput, modelsWithOutput } = options;

    // Build method parameters (request-side — use Input variants, and WireInput where format(input=) re-keys)
    const pathBindings = bindSdkPathParams(route);
    const params = buildMethodParams(route, op, pathBindings, modelsWithInput, options.modelsWithWireInput);
    // A streaming operation returns its events as they arrive rather than a buffered body, and takes
    // one more optional argument: the abort signal and the event id to resume after. `validateOp`
    // guarantees the stream is the only non-error outcome, so nothing below has a union to build.
    const stream = eventStreamResponse(op);
    if (stream) params.push({ name: 'requestOptions', type: 'SseRequestOptions', optional: true });
    const paramStr = params.map(p => `${p.name}${p.optional ? '?' : ''}: ${p.type}`).join(', ');

    // Determine return type — response side uses Output variants (post-transform wire shape).
    // For non-JSON responses the schema is ignored: text/* is read as string, binary as Blob.
    //
    // `observableResponses` is the client-side mirror of the router's `emittedResponses`: it also
    // covers statuses the service never writes but a client can still receive, such as a 304 from
    // conditional-GET middleware. Anything left over reaches the caller as a thrown SdkError.
    const observable = observableResponses(op);
    const thrown = thrownResponses(op);
    const isMultiStatus = observable.length > 1;
    const primaryResponse = observable[0];
    const primaryBodies = primaryResponse ? primaryResponse.bodies : [];
    const isVoid = primaryBodies.length === 0;
    const respHeaders = primaryResponse?.headers ?? [];
    const hasRespHeaders = respHeaders.length > 0;
    const headersShape = hasRespHeaders ? renderSdkHeadersShape(respHeaders, modelsWithOutput) : '';

    // A union of more than one member is broken across lines — a four-status operation runs to
    // several hundred characters on one line otherwise.
    let returnMembers: string[] | undefined;
    let returnType = '';
    if (stream) {
        returnType = `SseEventStream<${renderOutputTsType(stream.body.bodyType, modelsWithOutput)}>`;
    } else if (isMultiStatus) {
        returnMembers = observable.flatMap(r => sdkResponseMembers(r, modelsWithOutput, true));
    } else if (primaryBodies.length > 1) {
        returnMembers = sdkResponseMembers(primaryResponse!, modelsWithOutput, false);
    } else {
        const dataType = isVoid ? 'void' : sdkDataType(primaryBodies[0]!, modelsWithOutput);
        returnType = hasRespHeaders ? (isVoid ? `{ headers: ${headersShape} }` : `{ data: ${dataType}; headers: ${headersShape} }`) : dataType;
    }
    if (returnMembers?.length === 1) {
        returnType = returnMembers[0]!;
        returnMembers = undefined;
    }

    // Statuses the shared fetch would otherwise reject. All-2xx operations pass nothing, so the
    // overwhelmingly common case keeps its existing call shape.
    const expectStatuses = observable.filter(r => r.statusCode < 200 || r.statusCode >= 300).map(r => r.statusCode);

    // JSDoc
    const desc = op.description ?? route.description;
    const errorBodyName = thrown.some(r => r.bodies.length > 0) ? errorBodyTypeName(route, op) : undefined;
    // `@deprecated` belongs in this block rather than in one of its own: TypeScript honours only
    // the JSDoc comment adjacent to the declaration, so a separate `/** @deprecated */` above a
    // description block is dropped by editors entirely. Tag order mirrors the router's.
    const deprecated = resolveModifiers(route, op).includes('deprecated');
    if (op.name || desc || errorBodyName || deprecated) {
        const tags: string[] = [];
        if (op.name) tags.push(`@name ${op.name}`);
        if (desc) tags.push(`@description ${desc}`);
        if (errorBodyName) tags.push(`@throws {SdkError<${errorBodyName}>} on ${thrown.map(r => r.statusCode).join(', ')}`);
        if (deprecated) tags.push('@deprecated');
        const contentLines = tags.flatMap(t => escapeJsDocLines(t));
        if (contentLines.length === 1) {
            lines.push(`    /** ${contentLines[0]} */`);
        } else {
            lines.push(`    /**`);
            for (const l of contentLines) lines.push(`     * ${l}`);
            lines.push(`     */`);
        }
    }

    if (returnMembers) {
        lines.push(`    async ${methodName}(${paramStr}): Promise<`);
        for (const member of returnMembers) lines.push(`        | ${member}`);
        lines.push(`    > {`);
    } else {
        lines.push(`    async ${methodName}(${paramStr}): Promise<${returnType}> {`);
    }

    // Build URL with path params
    const urlExpr = buildUrlExpression(route.path, route.params, pathBindings, options.modelMap);

    // Query string
    const hasQuery = !!op.query;
    let fetchUrl = urlExpr;
    if (hasQuery) {
        const queryOptional = params.find(p => p.name === 'query')?.optional ?? false;
        lines.push(`        const qs = buildQueryString(${serializedParamArg('query', queryOptional, op.query!, options.modelMap)});`);
        fetchUrl = urlExpr;
    }

    // Build fetch options
    const strategy = classifyBodyStrategy(op);
    const hasBody = strategy.kind !== 'none';
    const hasOpHeaders = !!op.headers;

    // The body with its `date`, `time` and `decimal` values rewritten, where it holds any. A body
    // argument typed as a union of the arms is narrowed to the arm's own type first.
    const requestType = (b: OpRequestBodyNode) => renderInputTsType(b.bodyType, modelsWithInput, 'client', options.modelsWithWireInput);
    const wire = (b: OpRequestBodyNode, arg: string, name: string) =>
        classifyContentType(b.contentType) === 'json' || classifyContentType(b.contentType) === 'urlencoded'
            ? bodyWireExpr(b.bodyType, arg, requestType(b), `${methodPascal}${name}`, options, serialize)
            : undefined;

    // Pre-emit serialization preludes for multi-MIME strategies
    if (strategy.kind === 'multi-equal') {
        const defaultCt = strategy.bodies[0]!.contentType;
        // Every arm has the same type, so one rewrite serves them all.
        const shared = wire(strategy.bodies.find(b => b.contentType !== 'multipart/form-data') ?? strategy.bodies[0]!, 'body', 'Body');
        lines.push(`        const __contentType = options?.contentType ?? '${defaultCt}';`);
        lines.push(`        const __serialized = ${renderSerializeExpr('body', strategy.bodies, '__contentType', () => shared)};`);
    } else if (strategy.kind === 'multi-formdata-detect') {
        lines.push(`        const __isFormData = body instanceof FormData;`);
        const nonMultipart = strategy.bodies.find(b => b.contentType !== 'multipart/form-data')!;
        lines.push(`        const __contentType: string = __isFormData ? 'multipart/form-data' : '${nonMultipart.contentType}';`);
        const nonMultipartWire = wire(nonMultipart, `body as ${requestType(nonMultipart)}`, 'Body');
        lines.push(
            `        const __serialized: BodyInit = __isFormData ? (body as FormData) : ${jsonOrFormSerialize('body', nonMultipart.contentType, nonMultipartWire)};`,
        );
    } else if (strategy.kind === 'multi-required-arg') {
        const bodies = strategy.bodies;
        lines.push(`        const __contentType = options.contentType;`);
        lines.push(
            `        const __serialized = ${renderSerializeExpr('body', bodies, '__contentType', i => wire(bodies[i]!, `body as ${requestType(bodies[i]!)}`, `Body${i}`))};`,
        );
    }

    const fetchArgs: string[] = [];

    if (hasQuery) {
        fetchArgs.push(`url: \`${fetchUrl}\${qs}\``);
    } else {
        fetchArgs.push(`url: \`${fetchUrl}\``);
    }

    fetchArgs.push(`method: '${httpMethod}'`);

    if (strategy.kind === 'single') {
        const body = strategy.body;
        const cat = classifyContentType(body.contentType);
        if (cat === 'multipart') {
            // FormData supplies its own Content-Type with boundary; don't override it.
            fetchArgs.push('body: body');
        } else if (cat === 'text' || cat === 'binary') {
            // text/* and binary mimes pass the body through to fetch as-is — no schema serialization.
            fetchArgs.push(`headers: { 'Content-Type': '${body.contentType}' }`);
            fetchArgs.push('body: body');
        } else {
            // JSON or urlencoded: the one shared rule, so a single body and a multi-MIME arm agree.
            fetchArgs.push(`headers: { 'Content-Type': '${body.contentType}' }`);
            fetchArgs.push(`body: ${jsonOrFormSerialize('body', body.contentType, wire(body, 'body', 'Body'))}`);
        }
    } else if (hasBody) {
        // multi-equal | multi-formdata-detect | multi-required-arg — share a __contentType / __serialized prelude
        fetchArgs.push(`headers: { 'Content-Type': __contentType }`);
        fetchArgs.push('body: __serialized');
    }

    if (hasOpHeaders) {
        const headersOptional = params.find(p => p.name === 'customHeaders')?.optional ?? false;
        const headersCall = `buildHeaders(${serializedParamArg('customHeaders', headersOptional, op.headers!, options.modelMap)})`;
        const lastHeaderIdx = fetchArgs.findIndex(a => a.startsWith('headers:'));
        if (lastHeaderIdx !== -1) {
            const existing = fetchArgs[lastHeaderIdx]!;
            const inner = existing.slice('headers: '.length).replace(/^\{\s*|\s*\}$/g, '');
            fetchArgs[lastHeaderIdx] = `headers: { ${inner}, ...${headersCall} }`;
        } else {
            fetchArgs.push(`headers: ${headersCall}`);
        }
    }

    if (stream) {
        const sseHeaders = 'sseRequestHeaders(requestOptions)';
        const headerIdx = fetchArgs.findIndex(a => a.startsWith('headers:'));
        if (headerIdx !== -1) {
            // Either an object literal (a Content-Type, maybe with the custom headers spread in) or
            // a bare `buildHeaders(...)` call, which has to be spread rather than unwrapped.
            const existing = fetchArgs[headerIdx]!.slice('headers: '.length);
            const inner = existing.startsWith('{') ? existing.replace(/^\{\s*|\s*\}$/g, '') : `...${existing}`;
            fetchArgs[headerIdx] = `headers: { ${inner}, ...${sseHeaders} }`;
        } else {
            fetchArgs.push(`headers: ${sseHeaders}`);
        }
        fetchArgs.push('signal: requestOptions?.signal');
    } else if (expectStatuses.length > 0) {
        fetchArgs.push(`expectStatuses: [${expectStatuses.join(', ')}]`);
    }

    const needsResult = isMultiStatus || !isVoid || hasRespHeaders;
    const resultPrefix = needsResult ? 'const result = ' : '';
    if (fetchArgs.length === 2 && !hasBody && !hasOpHeaders && !hasQuery) {
        // Simple case — inline
        lines.push(`        ${resultPrefix}await this.fetch(\`${fetchUrl}\`, { method: '${httpMethod}' });`);
    } else {
        lines.push(`        ${resultPrefix}await this.fetch(${fetchArgs[0]!.split(': ').slice(1).join(': ')}, {`);
        for (let i = 1; i < fetchArgs.length; i++) {
            lines.push(`            ${fetchArgs[i]},`);
        }
        lines.push(`        });`);
    }

    if (stream) {
        lines.push(`        return ${sseReadExpr(stream.body, options, hint(mRevive, stream.response.statusCode))};`);
    } else if (isMultiStatus) {
        // The status is only known at runtime, so the caller gets a union to narrow. The lowest
        // status is the default branch, which keeps the function exhaustively returning.
        const [fallback, ...rest] = observable;
        lines.push(`        switch (result.status) {`);
        for (const resp of rest) {
            lines.push(`            case ${resp.statusCode}:`);
            lines.push(...sdkReturnLines(resp, modelsWithOutput, '                ', true, mRevive, where));
        }
        lines.push(`            default:`);
        lines.push(...sdkReturnLines(fallback!, modelsWithOutput, '                ', true, mRevive, where));
        lines.push(`        }`);
    } else if (primaryBodies.length > 1) {
        lines.push(...sdkReturnLines(primaryResponse!, modelsWithOutput, '        ', false, mRevive, where));
    } else if (hasRespHeaders) {
        const headerEntries = sdkHeaderEntries(respHeaders, where);
        if (isVoid) {
            lines.push(`        return { headers: { ${headerEntries} } };`);
        } else {
            lines.push(`        const data = ${sdkReadExpr(primaryBodies[0]!, modelsWithOutput, hint(mRevive, primaryResponse!.statusCode))};`);
            lines.push(`        return { data, headers: { ${headerEntries} } };`);
        }
    } else if (!isVoid) {
        lines.push(`        return ${sdkReadExpr(primaryBodies[0]!, modelsWithOutput, hint(mRevive, primaryResponse!.statusCode))};`);
    }

    lines.push('    }');

    return lines;
}

// ─── Response shapes ──────────────────────────────────────────────────────

/** The TypeScript type a client sees for one response body. */
function sdkDataType(body: OpResponseBodyNode, modelsWithOutput?: Set<string>): string {
    const category = classifyContentType(body.contentType);
    if (category === 'text') return 'string';
    if (category === 'binary') return 'Blob';
    return renderOutputTsType(body.bodyType, modelsWithOutput);
}

/**
 * How a client reads one response body off the `Response`.
 *
 * A decimal-bearing body is wrapped in its reviver: `parseJson` is a bare cast, so without this the
 * type would say `Decimal` while the runtime held a string. Bodies with no decimal are emitted
 * byte-identically to before.
 */
function sdkReadExpr(body: OpResponseBodyNode, modelsWithOutput?: Set<string>, revive?: ReviveContext): string {
    const category = classifyContentType(body.contentType);
    if (category === 'text') return 'await result.text()';
    if (category === 'binary') return 'await result.blob()';
    const tsType = renderOutputTsType(body.bodyType, modelsWithOutput);
    const read = `await parseJson<${tsType}>(result)`;
    const reviver = reviveExprFor(body.bodyType, revive);
    if (!reviver) return read;
    // `.map` over an array of refs rather than a wrapper function: the reviver returns the same
    // object it mutated, so the mapped array holds the same elements.
    return reviver.kind === 'array' ? `(${read}).map(${reviver.name})` : `${reviver.name}(${read})`;
}

/**
 * How a client turns a streaming response into its events: `parseSse` over the body, with each
 * event's `data` parsed the way {@link sdkReadExpr} parses a buffered JSON body. The `123n` reviver
 * applies only when the event type can carry a `bigint`, and a decimal-bearing event goes through
 * its reviver, so the stream yields the same values a single-response method would return.
 */
function sseReadExpr(body: OpResponseBodyNode, options: SdkCodegenOptions, revive?: ReviveContext): string {
    const tsType = renderOutputTsType(body.bodyType, options.modelsWithOutput);
    const bigint = typeReachesBigInt(body.bodyType, options.modelsWithBigInt);
    const parsed = `JSON.parse(data${bigint ? ', bigIntReviver' : ''}) as ${tsType}`;
    const reviver = reviveExprFor(body.bodyType, revive);
    if (!reviver && !bigint) return `parseSse<${tsType}>(result)`;
    const event = !reviver ? parsed : reviver.kind === 'array' ? `(${parsed}).map(${reviver.name})` : `${reviver.name}(${parsed})`;
    return `parseSse<${tsType}>(result, data => ${event})`;
}

/**
 * Extend the inline-reviver name with one more path segment.
 *
 * Built up compositionally — method, then status, then mime index — because each of those lives in
 * a different function, and the resulting name has to be distinct per body: two operations with
 * different inline decimal bodies must not share one wrapper.
 */
function hint(revive: ReviveContext | undefined, segment: string | number): ReviveContext | undefined {
    if (!revive) return undefined;
    return { ...revive, nameHint: `${revive.nameHint}${segment}` };
}

/** What `sdkReadExpr` needs to decide whether a body has to be revived, and with which function. */
interface ReviveContext {
    modelsWithDecimal: Set<string>;
    /** Which scalars need rehydrating; see `ReviveCodegenOptions.revivableScalars`. */
    revivableScalars?: ReadonlySet<ScalarTypeNode['name']>;
    modelsWithOutput?: Set<string>;
    /** Inline reviver declarations accumulated for the current file, keyed by function name. */
    inlineRevivers: Map<string, string[]>;
    modelMap?: Map<string, ModelNode>;
    /** Distinguishes the inline wrapper emitted for each body. */
    nameHint: string;
}

/** The reviver to apply to a response body, or `null` when the body holds nothing to rehydrate. */
function reviveExprFor(bodyType: ContractTypeNode, ctx: ReviveContext | undefined): { name: string; kind: 'value' | 'array' } | null {
    if (!ctx || ctx.modelsWithDecimal.size === 0) return null;
    const opts = {
        modelsWithDecimal: ctx.modelsWithDecimal,
        revivableScalars: ctx.revivableScalars,
        modelsWithOutput: ctx.modelsWithOutput,
        modelMap: ctx.modelMap,
    };
    if (!typeReachesDecimal(bodyType, opts)) return null;

    const refName = (t: ContractTypeNode): string | null => (t.kind === 'ref' ? t.name : t.kind === 'lazy' ? refName(t.inner) : null);
    const pick = (name: string) => reviveFnName(name, ctx.modelsWithOutput?.has(name) ? 'output' : 'base');

    const direct = refName(bodyType);
    if (direct && ctx.modelsWithDecimal.has(direct)) return { name: pick(direct), kind: 'value' };

    if (bodyType.kind === 'array') {
        const item = refName(bodyType.item);
        if (item && ctx.modelsWithDecimal.has(item)) return { name: pick(item), kind: 'array' };
    }

    // Anything else — an inline object, a record, a tuple — has no `reviveX` to call, so the file
    // gets a wrapper of its own.
    const fnName = `__revive${ctx.nameHint}`;
    if (!ctx.inlineRevivers.has(fnName)) {
        const decl = renderInlineReviver(fnName, renderOutputTsType(bodyType, ctx.modelsWithOutput), bodyType, opts);
        if (!decl) return null;
        ctx.inlineRevivers.set(fnName, decl);
    }
    return { name: fnName, kind: 'value' };
}

// ─── Request body serialization ───────────────────────────────────────────

/** Where one client file collects what its request bodies are serialized with. */
interface BodySerializeState {
    /** Inline serializer declarations for the file, keyed by function name. */
    inlineSerializers: Map<string, string[]>;
    /** Every serializer call a method emitted, to read the `serializeX` imports off. */
    calls: string[];
}

function newBodySerializeState(): BodySerializeState {
    return { inlineSerializers: new Map(), calls: [] };
}

/**
 * The expression a request body is stringified from: `arg` passed through its serializer when the
 * body holds a `date`, `time` or `decimal` to rewrite, otherwise `undefined`, and the call site
 * keeps `arg` exactly as it was.
 *
 * The request-side mirror of {@link reviveExprFor}: a model's own `serializeX` from its types
 * file, `.map` of one over an array of them, or a wrapper for anything else, emitted into this file
 * under `__serialize<nameHint>`.
 *
 * @param arg The body, possibly with a cast (`body as Booking`), which is parenthesized where needed.
 * @param tsType The type `arg` has, for an inline wrapper's parameter.
 */
function bodyWireExpr(
    bodyType: ContractTypeNode,
    arg: string,
    tsType: string,
    nameHint: string,
    options: SdkCodegenOptions,
    state: BodySerializeState | undefined,
): string | undefined {
    if (!state) return undefined;
    const opts = {
        modelsWithSerializer: options.modelsWithSerializer ?? new Set<string>(),
        modelMap: options.modelMap ?? new Map<string, ModelNode>(),
    };
    const refName = (t: ContractTypeNode): string | null => (t.kind === 'ref' ? t.name : t.kind === 'lazy' ? refName(t.inner) : null);

    let expr: string;
    const direct = refName(bodyType);
    const item = bodyType.kind === 'array' ? refName(bodyType.item) : null;
    if (direct && opts.modelsWithSerializer.has(direct)) {
        expr = `${serializeFnName(direct)}(${arg})`;
    } else if (item && opts.modelsWithSerializer.has(item)) {
        expr = `${/^[\w$]+$/.test(arg) ? arg : `(${arg})`}.map(${serializeFnName(item)})`;
    } else {
        const fnName = `__serialize${nameHint}`;
        if (!state.inlineSerializers.has(fnName)) {
            const decl = renderInlineSerializer(fnName, tsType, bodyType, opts);
            if (!decl) return undefined;
            state.inlineSerializers.set(fnName, decl);
        }
        expr = `${fnName}(${arg})`;
    }
    state.calls.push(expr);
    return expr;
}

function renderSdkHeadersShape(headers: OpResponseHeaderNode[], modelsWithOutput?: Set<string>): string {
    const fields = headers.map(
        h => `${quoteKey(headerNameToProperty(h.name))}${h.optional ? '?' : ''}: ${renderOutputTsType(h.type, modelsWithOutput)}`,
    );
    return `{ ${fields.join('; ')} }`;
}

/**
 * The value expression for one response header, matching the type `renderSdkHeadersShape` gives it.
 *
 * Header values always arrive as strings, but the shape is typed from the contract — so a header
 * declared `int` was typed `number` and assigned `string | undefined`, and a required one was
 * typed `T` and assigned `T | undefined`. Both are `TS2322`, in opposite directions.
 *
 * `null` is what `Headers.get` returns for an absent header. A required header is asserted rather
 * than defaulted, because the contract says the service always sends it; an optional one maps the
 * absence onto `undefined`, which is what its `?` in the shape means.
 *
 * Anything that is not one of the scalars below cannot be read from a header at all, and is
 * rejected here rather than emitted as code that does not compile. The list is shared with the
 * Python SDK, except that temporals need coercion there — `renderPyType` maps them to `datetime`
 * objects, while `renderOutputTsType` maps them to `string`.
 */
function sdkHeaderEntry(h: OpResponseHeaderNode, where: string): string {
    const raw = `result.headers.get('${h.name}')`;
    const key = quoteKey(headerNameToProperty(h.name));
    const scalar = h.type.kind === 'scalar' ? h.type.name : undefined;

    /**
     * Wrap a conversion so an optional header maps an absent value onto `undefined`.
     *
     * The value is asserted non-null in both branches. TypeScript does not carry a narrowing from
     * `get(x) === null` across a *second* `get(x)` call, and the conversions below take a `string`
     * — so without the assertion the optional form is a TS2345 even though the ternary has
     * already excluded null.
     */
    const convert = (expr: (v: string) => string) => `${key}: ${h.optional ? `${raw} === null ? undefined : ${expr(`${raw}!`)}` : expr(`${raw}!`)}`;

    switch (scalar) {
        case 'string':
        case 'email':
        case 'url':
        case 'uuid':
        case 'interval':
        case 'unknown':
            return `${key}: ${raw}${h.optional ? ' ?? undefined' : '!'}`;
        // Temporals are Luxon objects since the SDK started reviving them, so the shape
        // `renderOutputTsType` produces says `DateTime` and the raw string no longer satisfies it.
        // The format for date and time comes from the contract, as it does in the reviver.
        case 'datetime':
            return convert(v => `DateTime.fromISO(${v})`);
        case 'duration':
            return convert(v => `Duration.fromISO(${v})`);
        case 'date':
            return convert(v => `DateTime.fromFormat(${v}, '${escapeSingleQuoted((h.type.kind === 'scalar' && h.type.format) || 'yyyy-MM-dd')}')`);
        case 'time':
            return convert(v => `DateTime.fromFormat(${v}, '${escapeSingleQuoted((h.type.kind === 'scalar' && h.type.format) || 'HH:mm:ss')}')`);
        case 'number':
        case 'int':
            return `${key}: ${h.optional ? `${raw} === null ? undefined : Number(${raw})` : `Number(${raw})`}`;
        case 'boolean':
            return `${key}: ${h.optional ? `${raw} === null ? undefined : ${raw} === 'true'` : `${raw} === 'true'`}`;
        case 'bigint':
            return convert(v => `parseBigIntHeader('${h.name}', ${v})`);
        default:
            throw new Error(
                `Response header '${h.name}' on ${where} is declared as ${describeHeaderType(h.type)}, which cannot be read from an HTTP header. ` +
                    `Header values arrive as strings — declare it as string, email, url, uuid, a date/time type, int, number, boolean or bigint.`,
            );
    }
}

/** A short, contract-facing description of a header type, for the rejection message above. */
function describeHeaderType(type: ContractTypeNode): string {
    return type.kind === 'scalar'
        ? `the '${type.name}' scalar`
        : type.kind === 'ref'
          ? `the model '${type.name}'`
          : `${type.kind === 'array' ? 'an' : 'a'} ${type.kind}`;
}

function sdkHeaderEntries(headers: OpResponseHeaderNode[], where: string): string {
    return headers.map(h => sdkHeaderEntry(h, where)).join(', ');
}

/**
 * Render one response as the members of the client's return union — the mirror of the router's
 * service-result members, with `data` in place of `body`.
 *
 * Collapses to a single member with a union of mime literals when every declared mime yields the
 * same data type; otherwise one member per mime, so `contentType` and `data` stay correlated.
 */
function sdkResponseMembers(resp: OpResponseNode, modelsWithOutput: Set<string> | undefined, includeStatus: boolean): string[] {
    const bodies = resp.bodies;
    const headers = resp.headers ?? [];
    const leading = includeStatus ? [`status: ${resp.statusCode}`] : [];
    const trailing = headers.length > 0 ? [`headers: ${renderSdkHeadersShape(headers, modelsWithOutput)}`] : [];

    if (bodies.length === 0) {
        return [`{ ${[...leading, ...trailing].join('; ')} }`];
    }

    const dataTypes = bodies.map(b => sdkDataType(b, modelsWithOutput));
    if (dataTypes.every(t => t === dataTypes[0])) {
        const contentType = bodies.map(b => `'${b.contentType}'`).join(' | ');
        return [`{ ${[...leading, `contentType: ${contentType}`, `data: ${dataTypes[0]}`, ...trailing].join('; ')} }`];
    }
    return bodies.map((b, i) => `{ ${[...leading, `contentType: '${b.contentType}'`, `data: ${dataTypes[i]}`, ...trailing].join('; ')} }`);
}

/** The `return` statement(s) that build one response's member of the return union. */
function sdkReturnLines(
    resp: OpResponseNode,
    modelsWithOutput: Set<string> | undefined,
    indent: string,
    includeStatus: boolean,
    revive: ReviveContext | undefined,
    where: string,
): string[] {
    const bodies = resp.bodies;
    const headers = resp.headers ?? [];
    const leading = includeStatus ? [`status: ${resp.statusCode}`] : [];
    const trailing = headers.length > 0 ? [`headers: { ${sdkHeaderEntries(headers, where)} }`] : [];

    if (bodies.length === 0) {
        return [`${indent}return { ${[...leading, ...trailing].join(', ')} };`];
    }
    if (bodies.length === 1) {
        const fields = [
            ...leading,
            `contentType: '${bodies[0]!.contentType}'`,
            `data: ${sdkReadExpr(bodies[0]!, modelsWithOutput, hint(revive, resp.statusCode))}`,
            ...trailing,
        ];
        return [`${indent}return { ${fields.join(', ')} };`];
    }

    const dataTypes = bodies.map(b => sdkDataType(b, modelsWithOutput));
    if (dataTypes.every(t => t === dataTypes[0])) {
        // Every mime reads the same way, so only the label has to come off the wire.
        const cast = bodies.map(b => `'${b.contentType}'`).join(' | ');
        const fields = [
            ...leading,
            `contentType: readContentType(result) as ${cast}`,
            `data: ${sdkReadExpr(bodies[0]!, modelsWithOutput, hint(revive, resp.statusCode))}`,
            ...trailing,
        ];
        return [`${indent}return { ${fields.join(', ')} };`];
    }

    // The mimes read differently, so the client has to dispatch on what actually came back.
    const lines = [`${indent}switch (readContentType(result)) {`];
    for (const [i, body] of bodies.slice(1).entries()) {
        const fields = [
            ...leading,
            `contentType: '${body.contentType}'`,
            `data: ${sdkReadExpr(body, modelsWithOutput, hint(revive, `${resp.statusCode}_${i + 1}`))}`,
            ...trailing,
        ];
        lines.push(`${indent}    case '${body.contentType}':`);
        lines.push(`${indent}        return { ${fields.join(', ')} };`);
    }
    const first = bodies[0]!;
    const fallbackFields = [
        ...leading,
        `contentType: '${first.contentType}'`,
        `data: ${sdkReadExpr(first, modelsWithOutput, hint(revive, `${resp.statusCode}_0`))}`,
        ...trailing,
    ];
    lines.push(`${indent}    default:`);
    lines.push(`${indent}        return { ${fallbackFields.join(', ')} };`);
    lines.push(`${indent}}`);
    return lines;
}

// ─── Error body typing ────────────────────────────────────────────────────

function errorBodyTypeName(route: OpRouteNode, op: OpOperationNode): string {
    const method = deriveSdkMethodName(op, route);
    return `${method.charAt(0).toUpperCase()}${method.slice(1)}ErrorBody`;
}

/**
 * Module-level `…ErrorBody` aliases for every operation whose thrown statuses declare a body.
 *
 * TypeScript cannot type a `throw`, so the alias plus the method's `@throws` tag is as far as the
 * error contract can be carried: it gives callers something to narrow `SdkError.body` to instead
 * of leaving them with `unknown`.
 */
export function generateErrorBodyAliases(root: OpRootNode, options: SdkCodegenOptions): string[] {
    const includeInternal = options.includeInternal ?? false;
    const lines: string[] = [];
    for (const route of root.routes) {
        for (const op of route.operations) {
            const mods = resolveModifiers(route, op);
            if (!includeInternal && mods.includes('internal')) continue;
            const types = new Set<string>();
            for (const resp of thrownResponses(op)) {
                for (const body of resp.bodies) types.add(sdkDataType(body, options.modelsWithOutput));
            }
            if (types.size === 0) continue;
            lines.push(`export type ${errorBodyTypeName(route, op)} = ${[...types].join(' | ')};`);
        }
    }
    return lines;
}

// ─── URL building ─────────────────────────────────────────────────────────

/**
 * Render a route path as the template-literal body that produces the request URL.
 *
 * `params` says where each value lives. `buildMethodParams` spreads a `params { … }` block across
 * the signature, so those interpolate by bare name; but for `params: SomeModel` it emits a single
 * argument called `params`, and interpolating the bare name then refers to nothing that exists.
 *
 * The placeholder pattern matches what the `.ck` grammar allows rather than just
 * `[a-zA-Z_]\w*`, so a hyphenated `{payment-id}` is interpolated instead of being left in the URL
 * verbatim. Such a name is not a valid property accessor either, hence the bracket form.
 *
 * A value `String` would mangle, a `date`, `time` or `decimal`, is written in the text the router
 * parses; see {@link wireValueExpr}.
 */
function buildUrlExpression(path: string, params: ParamSource | undefined, bindings: Map<string, string>, modelMap?: Map<string, ModelNode>): string {
    return path.replace(PATH_PARAM_RE_G, (_m, name: string) => {
        // Spread across the signature: interpolate the identifier `buildMethodParams` bound.
        if (!params || params.kind === 'params') {
            const binding = bindings.get(name) ?? toIdentifier(name);
            const type = params?.nodes.find(p => p.name === name)?.type;
            return `\${encodePathParam(${type ? spreadPathValue(type, binding, modelMap) : binding})}`;
        }
        // Behind one `params` argument: read the model's field, which keeps its declared spelling
        // and so may need bracket access. `String(...)` because that field may be typed something
        // `encodePathParam` does not accept.
        const access = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name) ? `params.${name}` : `params[${JSON.stringify(name)}]`;
        const field = pathParamFields(params, modelMap).find(f => f.name === name);
        const wire = field && wireValueExpr(field.type, access, Boolean(field.optional || field.nullable), modelMap);
        return `\${encodePathParam(String(${wire ?? access}))}`;
    });
}

/**
 * An inline path parameter as `encodePathParam` takes it.
 *
 * Its TypeScript type is the scalar's, and that accepts only `string | number | boolean`, so
 * a `datetime`, `duration` or `bigint` argument did not compile. Those go through `String`, whose
 * output the router parses. Everything else is passed as it always was.
 */
function spreadPathValue(type: ContractTypeNode, binding: string, modelMap?: Map<string, ModelNode>): string {
    const wire = wireValueExpr(type, binding, false, modelMap);
    if (wire) return wire;
    const resolved = resolveParamType(type, modelMap);
    const needsString = resolved.kind === 'scalar' && (resolved.name === 'datetime' || resolved.name === 'duration' || resolved.name === 'bigint');
    return needsString ? `String(${binding})` : binding;
}

/**
 * The fields behind a `params: Model` or inline-object argument, under their declared names: the
 * URL reads each one by the placeholder's name, so no `format(input=)` casing applies.
 */
function pathParamFields(params: ParamSource, modelMap?: Map<string, ModelNode>): FieldNode[] {
    if (params.kind === 'params') return [];
    if (params.kind === 'type') {
        const node = resolveParamType(params.node, modelMap);
        return node.kind === 'inlineObject' ? node.fields : [];
    }
    const model = modelMap?.get(params.name);
    return model ? requestWireFields(model, modelMap!).map(f => f.field) : [];
}

// ─── Method parameters ────────────────────────────────────────────────────

/**
 * Identifiers a generated method binds or reads besides its path parameters: the other arguments
 * `buildMethodParams` can declare, the locals `generateMethod` declares, and the globals and
 * `sdk-options` helpers its body calls. A path parameter spread into the signature under one of
 * these names would duplicate an argument (`putNote(body: string, body: Note)`), be redeclared by
 * a local, or shadow the function the URL expression calls.
 */
const SDK_METHOD_LOCALS = [
    'body',
    'options',
    'query',
    'customHeaders',
    'params',
    'qs',
    'result',
    'data',
    '__contentType',
    '__serialized',
    '__isFormData',
    'encodePathParam',
    'String',
    'Number',
    'BigInt',
    'JSON',
    'FormData',
    'URLSearchParams',
    'DateTime',
    'Duration',
    'Decimal',
    'bigIntReplacer',
    'parseJson',
    'buildQueryString',
    'buildHeaders',
    'readContentType',
    'parseBigIntHeader',
    'requestOptions',
    'parseSse',
    'sseRequestHeaders',
    'bigIntReviver',
] as const;

/**
 * The argument name each inline path parameter is spread into the signature under, keyed by its
 * declared name. Positional, so a rename changes nothing for a caller; empty when the route has no
 * inline params.
 */
function bindSdkPathParams(route: OpRouteNode): Map<string, string> {
    if (route.params?.kind !== 'params') return new Map();
    return bindIdentifiers(
        route.params.nodes.map(p => p.name),
        SDK_METHOD_LOCALS,
    );
}

interface MethodParam {
    name: string;
    type: string;
    optional: boolean;
}

function buildMethodParams(
    route: OpRouteNode,
    op: OpOperationNode,
    bindings: Map<string, string>,
    modelsWithInput?: Set<string>,
    modelsWithWireInput?: Set<string>,
): MethodParam[] {
    const params: MethodParam[] = [];
    // Path params are interpolated value by value, so their keys never reach the wire and they keep
    // the declared names. Everything serialized as an object below uses `wire`.
    const wire = (type: ContractTypeNode) => renderInputTsType(type, modelsWithInput, 'client', modelsWithWireInput);

    // Path params — always first, always required (request-side — use Input variants)
    if (route.params) {
        if (route.params.kind === 'params') {
            for (const p of route.params.nodes) {
                params.push({ name: bindings.get(p.name)!, type: renderInputTsType(p.type, modelsWithInput), optional: false });
            }
        } else if (route.params.kind === 'ref') {
            const typeName = modelsWithInput?.has(route.params.name) ? `${route.params.name}Input` : route.params.name;
            params.push({ name: 'params', type: typeName, optional: false });
        } else {
            params.push({ name: 'params', type: renderInputTsType(route.params.node, modelsWithInput), optional: false });
        }
    }

    // Body (request-side — use Input variants)
    const strategy = classifyBodyStrategy(op);
    if (strategy.kind === 'single') {
        const body = strategy.body;
        const cat = classifyContentType(body.contentType);
        if (cat === 'multipart') {
            params.push({ name: 'body', type: 'FormData', optional: false });
        } else if (cat === 'text') {
            params.push({ name: 'body', type: 'string', optional: false });
        } else if (cat === 'binary') {
            params.push({ name: 'body', type: 'Blob | ArrayBuffer | Uint8Array | string', optional: false });
        } else {
            params.push({ name: 'body', type: wire(body.bodyType), optional: false });
        }
    } else if (strategy.kind === 'multi-equal') {
        const bodies = strategy.bodies;
        const bodyType = wire(bodies[0]!.bodyType);
        params.push({ name: 'body', type: bodyType, optional: false });
        const ctUnion = bodies.map(b => `'${b.contentType}'`).join(' | ');
        params.push({ name: 'options', type: `{ contentType?: ${ctUnion} }`, optional: true });
    } else if (strategy.kind === 'multi-formdata-detect') {
        const types = strategy.bodies.map(b => (b.contentType === 'multipart/form-data' ? 'FormData' : wire(b.bodyType))).join(' | ');
        params.push({ name: 'body', type: types, optional: false });
    } else if (strategy.kind === 'multi-required-arg') {
        const types = strategy.bodies.map(b => (b.contentType === 'multipart/form-data' ? 'FormData' : wire(b.bodyType))).join(' | ');
        params.push({ name: 'body', type: types, optional: false });
        const ctUnion = strategy.bodies.map(b => `'${b.contentType}'`).join(' | ');
        params.push({ name: 'options', type: `{ contentType: ${ctUnion} }`, optional: false });
    }

    // Query and custom headers (request-side — use Input variants)
    if (op.query) params.push(inlineArgParam('query', op.query, modelsWithInput, modelsWithWireInput));
    if (op.headers) params.push(inlineArgParam('customHeaders', op.headers, modelsWithInput, modelsWithWireInput));

    return normaliseOptionalOrder(params);
}

/**
 * One whole-object argument built from a `query:` or `headers:` source.
 *
 * A field is optional only when the contract says so — with `?`, or by carrying a default, which
 * the caller may equally omit. The argument itself is optional only when every field is, since a
 * caller cannot omit an object that must supply something. Both were previously hardcoded
 * optional, which was wrong in both directions at once: it let a caller omit a value the router
 * demanded, and typed a required field as one you could leave out.
 *
 * A `ref` or a whole type node stays optional. Deciding needs the model's own fields, which
 * `buildMethodParams` has no access to.
 */
function inlineArgParam(name: string, source: ParamSource, modelsWithInput?: Set<string>, modelsWithWireInput?: Set<string>): MethodParam {
    const wire = (type: ContractTypeNode) => renderInputTsType(type, modelsWithInput, 'client', modelsWithWireInput);
    if (source.kind === 'params') {
        const isOptional = (p: OpParamNode) => Boolean(p.optional) || p.default !== undefined;
        const fields = source.nodes.map(p => `${quoteKey(p.name)}${isOptional(p) ? '?' : ''}: ${wire(p.type)}`).join('; ');
        return { name, type: `{ ${fields} }`, optional: source.nodes.every(isOptional) };
    }
    if (source.kind === 'ref') {
        const typeName = modelsWithWireInput?.has(source.name)
            ? `${source.name}WireInput`
            : modelsWithInput?.has(source.name)
              ? `${source.name}Input`
              : source.name;
        return { name, type: typeName, optional: true };
    }
    return { name, type: wire(source.node), optional: true };
}

/**
 * Clear `optional` on every parameter before the last required one.
 *
 * Parameter order is path, then body, then query, then customHeaders. An optional parameter
 * cannot precede a required one in TypeScript (`TS1016`), so an operation with an all-optional
 * `query:` and an all-required `headers:` would emit `async m(query?: Q, customHeaders: H)` and
 * fail to compile. Widening the earlier argument to required is the only option that keeps the
 * positional order the call sites depend on.
 *
 * This could not arise while every query and header argument was hardcoded optional; it becomes
 * reachable the moment optionality is read from the contract.
 */
function normaliseOptionalOrder(params: MethodParam[]): MethodParam[] {
    const lastRequired = params.reduce((last, p, i) => (p.optional ? last : i), -1);
    return params.map((p, i) => (i < lastRequired ? { ...p, optional: false } : p));
}

// ─── Parameter serialization ──────────────────────────────────────────────

/**
 * `type` with `lazy()` and type aliases (`contract Day: date`) unwrapped, which the router parses
 * exactly as whatever they name.
 */
function resolveParamType(type: ContractTypeNode, modelMap?: Map<string, ModelNode>): ContractTypeNode {
    const seen = new Set<string>();
    let current = type;
    for (;;) {
        if (current.kind === 'lazy') {
            current = current.inner;
        } else if (current.kind === 'ref' && !seen.has(current.name) && modelMap?.get(current.name)?.type) {
            seen.add(current.name);
            current = modelMap.get(current.name)!.type!;
        } else {
            return current;
        }
    }
}

/**
 * The text one scalar value has to go out as, where `String(value)` gets it wrong.
 *
 * The router parses a query, header or path value from the text it receives, and for most scalars
 * `String` already produces what it parses: a number, a boolean, a bigint, and a `datetime` or
 * `duration`, whose luxon `toString()` is the ISO form `fromISO` reads back. Three do not:
 *
 * - `date` and `time` are luxon `DateTime`s, which stringify as a full ISO timestamp. The router
 *   reads them with `DateTime.fromFormat` against the contract's `format` (`yyyy-MM-dd` and
 *   `HH:mm:ss` by default), so `2026-09-11T00:00:00.000-04:00` was a 400.
 * - `decimal` stringifies in exponential notation outside decimal.js's `toExpNeg`/`toExpPos`
 *   range unless the file happened to apply the global config, so `0.00000001` went out as
 *   `1e-8`, which the contract's documented pattern rejects. `toFixed()` with no argument is exact
 *   and always in normal notation.
 *
 * A union is left alone: which member a value belongs to is only known at run time, and a
 * `date | time` union has no single format to apply.
 *
 * @param dot `?.` when the value may be absent, so the call is skipped rather than thrown on.
 */
function wireScalarExpr(type: ContractTypeNode, value: string, dot: '.' | '?.'): string | undefined {
    if (type.kind !== 'scalar') return undefined;
    const fmt = temporalWireFormat(type);
    if (fmt !== undefined) return `${value}${dot}toFormat('${escapeSingleQuoted(fmt)}')`;
    return type.name === 'decimal' ? `${value}${dot}toFixed()` : undefined;
}

/**
 * {@link wireScalarExpr} for a value that may also be an array of such scalars, which
 * `buildQueryString` repeats and `buildHeaders` joins item by item.
 *
 * @returns `undefined` when `String` already produces the right text, so the call site is left as
 * it was.
 */
function wireValueExpr(type: ContractTypeNode, value: string, maybeAbsent: boolean, modelMap?: Map<string, ModelNode>): string | undefined {
    const resolved = resolveParamType(type, modelMap);
    const dot = maybeAbsent ? '?.' : '.';
    if (resolved.kind === 'array') {
        const item = wireScalarExpr(resolveParamType(resolved.item, modelMap), 'v', '.');
        return item && `${value}${dot}map(v => ${item})`;
    }
    return wireScalarExpr(resolved, value, dot);
}

/** One key of a `query:` or `headers:` object, as the caller's argument spells it. */
interface ParamField {
    key: string;
    type: ContractTypeNode;
    /** Whether the value can be absent: `?`, a default, or `null`. */
    optional: boolean;
}

/** The keys of a `query:` or `headers:` object whose declaration is visible from here. */
function paramSourceFields(source: ParamSource, modelMap?: Map<string, ModelNode>): ParamField[] {
    if (source.kind === 'params') {
        return source.nodes.map(p => ({ key: p.name, type: p.type, optional: Boolean(p.optional || p.nullable) || p.default !== undefined }));
    }
    return typeFields(source.kind === 'ref' ? { kind: 'ref', name: source.name } : source.node, modelMap, new Set());
}

/**
 * The fields of an object-shaped type: an inline object, a model (under the keys its `XWireInput`
 * type spells), or an intersection of those. Anything else has no keys to name.
 */
function typeFields(type: ContractTypeNode, modelMap: Map<string, ModelNode> | undefined, seen: Set<string>): ParamField[] {
    const field = (key: string, f: FieldNode): ParamField => ({
        key,
        type: f.type,
        optional: Boolean(f.optional || f.nullable) || f.default !== undefined,
    });
    switch (type.kind) {
        case 'lazy':
            return typeFields(type.inner, modelMap, seen);
        case 'inlineObject':
            return type.fields.map(f => field(f.name, f));
        case 'intersection':
            return type.members.flatMap(m => typeFields(m, modelMap, seen));
        case 'ref': {
            const model = modelMap?.get(type.name);
            if (!model || seen.has(model.name)) return [];
            const inner = new Set(seen).add(model.name);
            if (model.type) return typeFields(model.type, modelMap, inner);
            return requestWireFields(model, modelMap!).map(({ key, field: f }) => field(key, f));
        }
        default:
            return [];
    }
}

/**
 * The argument an SDK method hands `buildQueryString` or `buildHeaders` for its `query:` or
 * `headers:` object: the object itself when every value stringifies correctly, otherwise a copy
 * with each value that does not replaced by its wire text, e.g.
 * `{ ...query, from: query?.from?.toFormat('yyyy-MM-dd') }`.
 *
 * Written out here, per field, because only the call site knows each value's declared type. The
 * runtime helpers see a `DateTime` either way, and cannot tell a `date` from a `datetime`.
 *
 * @param argOptional Whether the method's argument itself may be omitted.
 */
function serializedParamArg(arg: string, argOptional: boolean, source: ParamSource, modelMap?: Map<string, ModelNode>): string {
    // Keyed so an intersection naming a key twice keeps the last, as its type does; an object
    // literal repeating a key does not compile.
    const overrides = new Map<string, string>();
    for (const f of paramSourceFields(source, modelMap)) {
        const ident = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(f.key);
        const read = `${arg}${argOptional ? '?.' : ident ? '.' : ''}${ident ? f.key : `['${f.key}']`}`;
        const expr = wireValueExpr(f.type, read, argOptional || f.optional, modelMap);
        if (expr) overrides.set(f.key, `${quoteKey(f.key)}: ${expr}`);
        else overrides.delete(f.key);
    }
    if (overrides.size === 0) return arg;
    return `{ ...${arg}, ${[...overrides.values()].join(', ')} }`;
}

/**
 * How the clients for `root` serialize each request body, for the incremental cache. Which bodies
 * call a `serializeX` depends on which models have one, and an inline wrapper follows type aliases
 * and reads a discriminated-union member's tag off its model, none of which the client's own AST
 * records.
 */
export function sdkBodySerializationKey(root: OpRootNode, options: SdkCodegenOptions): string[] {
    const state = newBodySerializeState();
    const out: string[] = [];
    for (const route of root.routes) {
        for (const op of route.operations) {
            for (const [i, body] of (op.request?.bodies ?? []).entries()) {
                out.push(bodyWireExpr(body.bodyType, 'body', '', `${op.method}${route.path}${i}`, options, state) ?? '');
            }
        }
    }
    return [...out, ...[...state.inlineSerializers.values()].flat()];
}

/**
 * Every parameter serialization the clients for `root` emit that depends on a model rather than on
 * `root` itself, for the incremental cache. A `query: Filter` or `params: Key` argument is written
 * field by field from the model's declaration, so a field becoming a `date`, or changing its
 * `format`, changes the client even though the client's own AST did not move.
 */
export function sdkParamSerializationKey(root: OpRootNode, modelMap: Map<string, ModelNode>): string[] {
    const out: string[] = [];
    for (const route of root.routes) {
        out.push(buildUrlExpression(route.path, route.params, bindSdkPathParams(route), modelMap));
        for (const op of route.operations) {
            if (op.query) out.push(serializedParamArg('query', false, op.query, modelMap));
            if (op.headers) out.push(serializedParamArg('customHeaders', false, op.headers, modelMap));
        }
    }
    return out;
}

// ─── Naming conventions ────────────────────────────────────────────────────

function deriveBaseName(file: string): string {
    const base =
        file
            .split('/')
            .pop()
            ?.replace(/\.(op|ck)$/, '') ?? 'Resource';
    return base
        .split('.')
        .map(s => s.charAt(0).toUpperCase() + s.slice(1))
        .join('');
}

/** Derive a client class name from a `.ck` file path, e.g. `users.ck` → `UsersClient`. Used for legacy flat (no-area) files. */
export function deriveClientClassName(file: string): string {
    return `${deriveBaseName(file)}Client`;
}

/** Camel-cased property name for a flat client on the SDK aggregator, e.g. `users.ck` → `users`. */
export function deriveClientPropertyName(file: string): string {
    const base = deriveBaseName(file);
    return base.charAt(0).toLowerCase() + base.slice(1);
}

/**
 * Pull `area` / `subarea` from a file's `root.meta` (set via `options { keys: { ... } }`).
 * Both are optional. `area` drives top-level SDK grouping; `subarea` drives nesting under
 * an area's client class.
 */
export function getAreaSubarea(root: OpRootNode): { area?: string; subarea?: string } {
    return { area: root.meta?.area, subarea: root.meta?.subarea };
}

function pascal(value: string): string {
    return value
        .split(/[-_\s]+/)
        .filter(Boolean)
        .map(s => s.charAt(0).toUpperCase() + s.slice(1))
        .join('');
}

function camel(value: string): string {
    const p = pascal(value);
    return p.charAt(0).toLowerCase() + p.slice(1);
}

/** Class name for the area-level client, e.g. `area=identity` → `IdentityClient`. */
export function deriveAreaClientClassName(area: string): string {
    return `${pascal(area)}Client`;
}

/** Property name on the SDK aggregator for an area, e.g. `area=identity` → `identity`. */
export function deriveAreaPropertyName(area: string): string {
    return camel(area);
}

/** Class name for a leaf subarea client, e.g. `(identity, invitations)` → `IdentityInvitationsClient`. */
export function deriveSubareaClientClassName(area: string, subarea: string): string {
    return `${pascal(area)}${pascal(subarea)}Client`;
}

/** Property name on the area client for a subarea, e.g. `subarea=invitations` → `invitations`. */
export function deriveSubareaPropertyName(subarea: string): string {
    return camel(subarea);
}

// ─── Type collection ──────────────────────────────────────────────────────

function collectTypes(
    root: OpRootNode,
    modelsWithInput?: Set<string>,
    modelsWithOutput?: Set<string>,
    includeInternal = false,
    modelsWithWireInput?: Set<string>,
): string[] {
    const types = new Set<string>();
    for (const route of root.routes) {
        const publicOps = route.operations.filter(op => includeInternal || !resolveModifiers(route, op).includes('internal'));
        if (publicOps.length === 0) continue;
        // Only collect path-param types if there are public ops on this route
        collectParamSourceRefs(route.params, types);
        collectParamSourceInputRefs(route.params, types, modelsWithInput);
        for (const op of publicOps) {
            if (op.request) {
                for (const body of op.request.bodies) {
                    collectTypeNodeRefs(body.bodyType, types);
                    collectInputTypeNodeRefs(body.bodyType, types, modelsWithInput);
                    collectWireInputTypeNodeRefs(body.bodyType, types, modelsWithWireInput);
                }
            }
            for (const resp of op.responses) {
                for (const body of resp.bodies) {
                    collectTypeNodeRefs(body.bodyType, types);
                    collectOutputTypeNodeRefs(body.bodyType, types, modelsWithOutput);
                }
                if (resp.headers) {
                    for (const h of resp.headers) {
                        collectTypeNodeRefs(h.type, types);
                        collectOutputTypeNodeRefs(h.type, types, modelsWithOutput);
                    }
                }
            }
            collectParamSourceRefs(op.query, types);
            collectParamSourceInputRefs(op.query, types, modelsWithInput);
            collectParamSourceWireInputRefs(op.query, types, modelsWithWireInput);
            collectParamSourceRefs(op.headers, types);
            collectParamSourceInputRefs(op.headers, types, modelsWithInput);
            collectParamSourceWireInputRefs(op.headers, types, modelsWithWireInput);
        }
    }
    return [...types].sort();
}

/** Collect Output variant refs for response-side ContractTypeNode types. */
function collectOutputTypeNodeRefs(type: ContractTypeNode, out: Set<string>, modelsWithOutput?: Set<string>): void {
    if (!modelsWithOutput) return;
    switch (type.kind) {
        case 'ref':
            if (modelsWithOutput.has(type.name)) out.add(`${type.name}Output`);
            break;
        case 'array':
            collectOutputTypeNodeRefs(type.item, out, modelsWithOutput);
            break;
        case 'intersection':
        case 'union':
        case 'discriminatedUnion':
            type.members.forEach(m => collectOutputTypeNodeRefs(m, out, modelsWithOutput));
            break;
        case 'inlineObject':
            type.fields.forEach(f => collectOutputTypeNodeRefs(f.type, out, modelsWithOutput));
            break;
        case 'lazy':
            collectOutputTypeNodeRefs(type.inner, out, modelsWithOutput);
            break;
    }
}

/** Collect Input variant refs for request-side ParamSource types. */
function collectParamSourceInputRefs(source: ParamSource | undefined, out: Set<string>, modelsWithInput?: Set<string>): void {
    if (!source || !modelsWithInput) return;
    if (source.kind === 'ref') {
        if (modelsWithInput.has(source.name)) out.add(`${source.name}Input`);
    } else if (source.kind === 'params') {
        for (const param of source.nodes) {
            collectInputTypeNodeRefs(param.type, out, modelsWithInput);
        }
    } else {
        collectInputTypeNodeRefs(source.node, out, modelsWithInput);
    }
}

/** Collect Input variant refs for request-side ContractTypeNode types. */
function collectInputTypeNodeRefs(type: ContractTypeNode, out: Set<string>, modelsWithInput?: Set<string>): void {
    if (!modelsWithInput) return;
    switch (type.kind) {
        case 'ref':
            if (modelsWithInput.has(type.name)) out.add(`${type.name}Input`);
            break;
        case 'array':
            collectInputTypeNodeRefs(type.item, out, modelsWithInput);
            break;
        case 'intersection':
        case 'union':
        case 'discriminatedUnion':
            type.members.forEach(m => collectInputTypeNodeRefs(m, out, modelsWithInput));
            break;
        case 'inlineObject':
            type.fields.forEach(f => collectInputTypeNodeRefs(f.type, out, modelsWithInput));
            break;
        case 'lazy':
            collectInputTypeNodeRefs(type.inner, out, modelsWithInput);
            break;
    }
}

/** Collect WireInput refs for a request-side query or header object. */
function collectParamSourceWireInputRefs(source: ParamSource | undefined, out: Set<string>, modelsWithWireInput?: Set<string>): void {
    if (!source || !modelsWithWireInput) return;
    if (source.kind === 'ref') {
        if (modelsWithWireInput.has(source.name)) out.add(`${source.name}WireInput`);
    } else if (source.kind === 'params') {
        for (const param of source.nodes) collectWireInputTypeNodeRefs(param.type, out, modelsWithWireInput);
    } else {
        collectWireInputTypeNodeRefs(source.node, out, modelsWithWireInput);
    }
}

/** Collect WireInput refs for request-side ContractTypeNode types, over the nodes `renderInputTsType` substitutes in. */
function collectWireInputTypeNodeRefs(type: ContractTypeNode, out: Set<string>, modelsWithWireInput?: Set<string>): void {
    if (!modelsWithWireInput) return;
    switch (type.kind) {
        case 'ref':
            if (modelsWithWireInput.has(type.name)) out.add(`${type.name}WireInput`);
            break;
        case 'array':
            collectWireInputTypeNodeRefs(type.item, out, modelsWithWireInput);
            break;
        case 'intersection':
        case 'union':
        case 'discriminatedUnion':
            type.members.forEach(m => collectWireInputTypeNodeRefs(m, out, modelsWithWireInput));
            break;
        case 'inlineObject':
            type.fields.forEach(f => collectWireInputTypeNodeRefs(f.type, out, modelsWithWireInput));
            break;
        case 'lazy':
            collectWireInputTypeNodeRefs(type.inner, out, modelsWithWireInput);
            break;
    }
}

function collectParamSourceRefs(source: ParamSource | undefined, out: Set<string>): void {
    if (!source) return;
    if (source.kind === 'ref') {
        if (/^[A-Z]/.test(source.name)) out.add(source.name);
    } else if (source.kind === 'params') {
        for (const param of source.nodes) {
            collectTypeNodeRefs(param.type, out);
        }
    } else {
        collectTypeNodeRefs(source.node, out);
    }
}

/**
 * The runtime behind an operation that streams Server-Sent Events: the per-call options, the
 * iterable the method returns, and `parseSse`, which turns the response body into events.
 *
 * The parser follows the WHATWG event-stream format rather than splitting on blank lines, so a
 * frame split across network chunks, CRLF or bare-CR line endings, a multi-line `data:` field, and
 * comment lines (the heartbeat ServerKit writes) all parse. Each event's `data` is handed to the
 * caller's `parse`, which is where the generated method applies `JSON.parse` and any reviver. The
 * reader is cancelled in a `finally`, so a caller that `break`s out of `for await`, an aborted
 * signal, or a `parse` that throws all release the connection.
 *
 * `String.raw` keeps the regex and escape sequences readable; the block contains no `${`.
 */
const SSE_RUNTIME_DECL: readonly string[] = String.raw`/** Per-call options for an operation that streams Server-Sent Events. */
export interface SseRequestOptions {
    /** Aborts the request. An iteration in progress rejects with the abort reason. */
    signal?: AbortSignal;
    /** Resume after this event id, sent as Last-Event-ID. Usually an earlier stream's lastEventId. */
    lastEventId?: string;
}

/**
 * The events of one Server-Sent Events response, parsed as they arrive. Iterate it once with
 * for await; leaving the loop early closes the connection.
 */
export interface SseEventStream<T> extends AsyncIterable<T> {
    /** The id of the most recent event that carried one, to resume from with SseRequestOptions.lastEventId. */
    readonly lastEventId: string | undefined;
}

/**
 * The request headers a streaming call sends: Accept, plus Last-Event-ID when resuming. An empty
 * id means the server cleared the cursor, so, as EventSource does, no header is sent for it.
 */
export function sseRequestHeaders(options: SseRequestOptions | undefined): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    if (options?.lastEventId) headers['Last-Event-ID'] = options.lastEventId;
    return headers;
}

/**
 * Parse a text/event-stream response into its events. Data lines are joined with newlines and
 * dispatched on a blank line; comments and other fields are skipped; an event cut off by the end
 * of the stream is dropped. Each event's data goes through parse, JSON.parse by default. An id
 * becomes lastEventId only once its event is dispatched, so a dropped event is never skipped on resume.
 */
export function parseSse<T>(res: Response, parse: (data: string) => T = data => JSON.parse(data) as T): SseEventStream<T> {
    let lastEventId: string | undefined;
    let iterated = false;
    async function* events(): AsyncGenerator<T> {
        if (!res.body) return;
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '';
        let data: string[] = [];
        // As in the EventSource spec, the id buffer carries over between events and is published on dispatch.
        let idBuffer: string | undefined;
        try {
            for (;;) {
                const chunk = await reader.read();
                if (!chunk.done) buffer += chunk.value;
                for (;;) {
                    const end = buffer.search(/\r\n|\r|\n/);
                    // A trailing CR may be the first half of a CRLF split across two reads, unless
                    // this was the last read.
                    if (end === -1 || (!chunk.done && end === buffer.length - 1 && buffer[end] === '\r')) break;
                    const line = buffer.slice(0, end);
                    buffer = buffer.slice(buffer.startsWith('\r\n', end) ? end + 2 : end + 1);
                    if (line === '') {
                        lastEventId = idBuffer;
                        if (data.length > 0) yield parse(data.join('\n'));
                        data = [];
                        continue;
                    }
                    const colon = line.indexOf(':');
                    const field = colon === -1 ? line : line.slice(0, colon);
                    const value = colon === -1 ? '' : line.slice(line.startsWith(' ', colon + 1) ? colon + 2 : colon + 1);
                    if (field === 'data') data.push(value);
                    else if (field === 'id' && !value.includes('\0')) idBuffer = value;
                }
                if (chunk.done) return;
            }
        } finally {
            await reader.cancel().catch(() => undefined);
        }
    }
    return {
        get lastEventId() {
            return lastEventId;
        },
        [Symbol.asyncIterator]() {
            if (iterated) throw new Error('An SseEventStream can be iterated only once');
            iterated = true;
            return events();
        },
    };
}`.split('\n');

/**
 * The runtime helper that turns an operation's `headers:` argument into what `fetch` accepts. A
 * header param can be typed `int`, `boolean`, `datetime` and so on, and `HeadersInit` takes only
 * strings, so passing the argument straight through fails to typecheck. At run time it was worse:
 * an optional header given as `undefined` went out as the text "undefined". Mirrors
 * `buildQueryString`: absent values are dropped, arrays are joined the way a repeated header is.
 */
const BUILD_HEADERS_DECL: readonly string[] = [
    'export function buildHeaders(headers: object | undefined): Record<string, string> {',
    '    const out: Record<string, string> = {};',
    '    if (headers) {',
    '        for (const [k, v] of Object.entries(headers)) {',
    '            if (v === undefined || v === null) continue;',
    "            out[k] = Array.isArray(v) ? v.map(String).join(', ') : String(v);",
    '        }',
    '    }',
    '    return out;',
    '}',
];

/**
 * The runtime helper that writes one path parameter into the URL.
 *
 * `encodeURIComponent` leaves `.` and `..` alone, and `fetch` resolves them as relative segments, so
 * deleting the item `..` under `/orgs/acme/items/{id}` sent `DELETE /orgs/acme/`. Percent-encoding
 * the dots does not help: the URL standard reads `%2e%2e` as `..` too. So they are refused.
 */
const ENCODE_PATH_PARAM_DECL: readonly string[] = [
    'export function encodePathParam(value: string | number | boolean): string {',
    '    const text = String(value);',
    "    if (text === '.' || text === '..') {",
    "        throw new Error(`Path parameter cannot be '${text}': it would change which URL is requested`);",
    '    }',
    '    return encodeURIComponent(text);',
    '}',
];

/**
 * The runtime helper that reads a `bigint` response header. The client used to call `BigInt()` on
 * the raw value, which is looser than the wire form in one direction and stricter in the other:
 * it took `0x10`, `''` and `' 7'` as `16n`, `0n` and `7n`, and threw an opaque SyntaxError on
 * `123n`, which the OpenAPI output documents (`^-?\d+n?$`). This accepts exactly that pattern.
 *
 * Anything else throws, naming the header. A header has no validator to hand a bad value to, and
 * no invalid `bigint` exists to stand in for one the way `NaN` does for `Number()`.
 */
const PARSE_BIGINT_HEADER_DECL: readonly string[] = [
    'export function parseBigIntHeader(name: string, value: string): bigint {',
    "    if (/^-?\\d+n?$/.test(value)) return BigInt(value.replace(/n$/, ''));",
    "    throw new Error(`Response header '${name}' is not a bigint: ${JSON.stringify(value)}`);",
    '}',
];

/**
 * The runtime helper behind `createSdkFetch`'s default X-Request-ID. The default used to be
 * `crypto.randomUUID()`, which a browser defines only in a secure context (HTTPS or localhost). An
 * app served over plain HTTP from a LAN address has it undefined, so every request threw a
 * TypeError before `fetch` ran. `crypto.getRandomValues` has no such restriction, so without
 * `randomUUID` this builds the same RFC 9562 version 4 UUID from 16 random bytes: the high nibble
 * of byte 6 is the version (0100) and the top two bits of byte 8 are the variant (10).
 */
const RANDOM_REQUEST_ID_DECL: readonly string[] = [
    '/** A v4 UUID. `crypto.randomUUID` exists only in a secure context, so plain HTTP builds one by hand. */',
    'function randomRequestId(): string {',
    "    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();",
    '    const bytes = crypto.getRandomValues(new Uint8Array(16));',
    '    bytes[6] = (bytes[6]! & 0x0f) | 0x40;',
    '    bytes[8] = (bytes[8]! & 0x3f) | 0x80;',
    "    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');",
    '    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;',
    '}',
];

/** The `123n` JSON reviver, the inverse of `bigIntReplacer`. */
const BIGINT_REVIVER_DECL: readonly string[] = [
    'export const bigIntReviver = (_: string, value: any): any => {',
    "    if (typeof value === 'string' && /^-?\\d+n$/.test(value)) {",
    '        return BigInt(value.slice(0, -1));',
    '    }',
    '    return value;',
    '};',
];

/**
 * The streaming runtime a client's emitted lines use, read off the text the way the other helper
 * imports are: the types for its method signatures, and the functions its method bodies call.
 * `bigIntReviver` appears in a method body only as the per-event reviver of a stream; a buffered
 * body reaches it through `parseJsonWithBigInt` instead.
 */
function sseRuntimeImports(lines: readonly string[]): { types: string[]; values: string[] } {
    const code = lines.join('\n');
    const used = (name: string) => new RegExp(`\\b${name}\\b`).test(code);
    return {
        types: ['SseEventStream', 'SseRequestOptions'].filter(used),
        values: ['parseSse', 'sseRequestHeaders', 'bigIntReviver'].filter(used),
    };
}

/** Whether emitted method lines read a `bigint` response header, and so import its helper. */
function usesParseBigIntHeader(lines: readonly string[]): boolean {
    return lines.some(l => l.includes('parseBigIntHeader('));
}

/** True if the emitted methods write a path parameter (drives the `encodePathParam` import). */
function usesEncodePathParam(lines: readonly string[]): boolean {
    return lines.some(l => l.includes('encodePathParam('));
}

/** True if any emitted operation has query params (drives the `buildQueryString` import). */
function sdkNeedsQueryString(root: OpRootNode, includeInternal = false): boolean {
    for (const route of root.routes) {
        for (const op of route.operations) {
            if (!includeInternal && resolveModifiers(route, op).includes('internal')) continue;
            if (op.query) return true;
        }
    }
    return false;
}

/** True if any emitted operation declares header params (drives the `buildHeaders` import). */
function sdkNeedsHeaders(root: OpRootNode, includeInternal = false): boolean {
    for (const route of root.routes) {
        for (const op of route.operations) {
            if (!includeInternal && resolveModifiers(route, op).includes('internal')) continue;
            if (op.headers) return true;
        }
    }
    return false;
}

/**
 * True if any emitted operation has a status declaring several mimes, so the client has to read
 * the actual content type off the response to know which it got.
 */
function sdkNeedsReadContentType(root: OpRootNode, includeInternal = false): boolean {
    for (const route of root.routes) {
        for (const op of route.operations) {
            if (!includeInternal && resolveModifiers(route, op).includes('internal')) continue;
            if (observableResponses(op).some(r => r.bodies.length > 1)) return true;
        }
    }
    return false;
}

/** True if any emitted operation serializes a JSON request body (uses bigIntReplacer). */
function sdkNeedsBigIntReplacer(root: OpRootNode, includeInternal = false): boolean {
    for (const route of root.routes) {
        for (const op of route.operations) {
            if (!includeInternal && resolveModifiers(route, op).includes('internal')) continue;
            if (op.request && op.request.bodies.some(b => isJsonMime(b.contentType))) return true;
        }
    }
    return false;
}

/** True if any public operation parses a JSON response body, and so calls `parseJson`. */
function sdkParsesJsonResponse(root: OpRootNode, includeInternal = false): boolean {
    for (const route of root.routes) {
        for (const op of route.operations) {
            if (!includeInternal && resolveModifiers(route, op).includes('internal')) continue;
            // Only JSON-shaped responses use parseJson — text/binary read raw.
            if (op.responses.some(r => r.bodies.some(b => classifyContentType(b.contentType) === 'json'))) {
                return true;
            }
        }
    }
    return false;
}

/**
 * True if a public operation's JSON *response* carries a `bigint`, so the client needs the
 * `123n` reviver when parsing one.
 *
 * Response bodies only: the request side is handled by `bigIntReplacer` on the way out. This is
 * the test the reviver always needed and never made — it was applied to every client that read
 * any JSON at all, so a contract with no bigint anywhere still had a legitimate string like
 * "123n" silently converted.
 */
function sdkResponsesUseBigInt(root: OpRootNode, options: SdkCodegenOptions, includeInternal = false): boolean {
    for (const route of root.routes) {
        for (const op of route.operations) {
            if (!includeInternal && resolveModifiers(route, op).includes('internal')) continue;
            for (const resp of op.responses) {
                for (const body of resp.bodies) {
                    if (classifyContentType(body.contentType) === 'json' && typeReachesBigInt(body.bodyType, options.modelsWithBigInt)) return true;
                }
            }
        }
    }
    return false;
}

function sdkNeedsJson(root: OpRootNode, includeInternal = false): boolean {
    for (const route of root.routes) {
        for (const op of route.operations) {
            if (!includeInternal && resolveModifiers(route, op).includes('internal')) continue;
            const check = (src: ParamSource | undefined) => {
                if (!src || src.kind === 'ref') return false;
                if (src.kind === 'params') return src.nodes.some(p => typeNeedsScalar(p.type, 'json'));
                return typeNeedsScalar(src.node, 'json');
            };
            if (
                !!op.request?.bodies.some(b => typeNeedsScalar(b.bodyType, 'json')) ||
                op.responses.some(r => r.bodies.some(b => typeNeedsScalar(b.bodyType, 'json'))) ||
                check(op.query) ||
                check(op.headers) ||
                check(route.params)
            )
                return true;
        }
    }
    return false;
}

function collectTypeNodeRefs(type: ContractTypeNode, out: Set<string>): void {
    switch (type.kind) {
        case 'ref':
            if (/^[A-Z]/.test(type.name)) out.add(type.name);
            break;
        case 'array':
            collectTypeNodeRefs(type.item, out);
            break;
        case 'tuple':
            type.items.forEach(t => collectTypeNodeRefs(t, out));
            break;
        case 'record':
            collectTypeNodeRefs(type.key, out);
            collectTypeNodeRefs(type.value, out);
            break;
        case 'union':
            type.members.forEach(t => collectTypeNodeRefs(t, out));
            break;
        case 'discriminatedUnion':
            type.members.forEach(t => collectTypeNodeRefs(t, out));
            break;
        case 'intersection':
            type.members.forEach(t => collectTypeNodeRefs(t, out));
            break;
        case 'lazy':
            collectTypeNodeRefs(type.inner, out);
            break;
        case 'inlineObject':
            type.fields.forEach(f => collectTypeNodeRefs(f.type, out));
            break;
    }
}

// ─── Type import resolution ───────────────────────────────────────────────

/**
 * @param serializerModels Models whose `serializeX` the file calls. Keyed by the model rather than
 * by a type the file names, so one is imported from its model's module whichever of the model's
 * types (`X`, `XInput`, `XWireInput`) the file happens to mention.
 */
function generateTypeImports(
    types: string[],
    opFile: string,
    options: SdkCodegenOptions,
    revivers: string[] = [],
    serializerModels: string[] = [],
): string[] {
    const lines: string[] = [];
    const { modelOutPaths, outPath } = options;

    if (modelOutPaths && outPath) {
        const byFile = new Map<string, string[]>();
        const unresolved: string[] = [];

        for (const type of types) {
            const typeOutPath = modelOutPaths.get(type);
            if (typeOutPath) {
                const group = byFile.get(typeOutPath) ?? [];
                group.push(type);
                byFile.set(typeOutPath, group);
            } else {
                unresolved.push(type);
            }
        }
        // A module the file calls a serializer from but names no type of still needs its import.
        for (const model of serializerModels) {
            const modelOut = modelOutPaths.get(model);
            if (modelOut && !byFile.has(modelOut)) byFile.set(modelOut, []);
        }

        const fromDir = dirname(outPath);
        for (const [typeOutPath, names] of byFile) {
            let rel = relative(fromDir, typeOutPath);
            rel = rel.replace(/\.ts$/, '.js');
            if (!rel.startsWith('.')) rel = './' + rel;
            if (names.length > 0) lines.push(`import type { ${names.sort().join(', ')} } from '${rel}';`);
            // Revivers and serializers are values, so they need a second, non-type import from the
            // same module.
            const fromHere = [
                ...revivers.filter(r => modelOutPaths.get(reviverModelName(r, names)) === typeOutPath),
                ...serializerModels.filter(m => modelOutPaths.get(m) === typeOutPath).map(serializeFnName),
            ];
            if (fromHere.length > 0) lines.push(`import { ${fromHere.sort().join(', ')} } from '${rel}';`);
        }

        for (const type of unresolved) {
            const moduleName = pascalToDotCase(type);
            lines.push(`import type { ${type} } from './${moduleName}.js';`);
        }
    } else {
        const typeImport = deriveTypeImportPath(opFile, options.typeImportPathTemplate);
        lines.push(`import type { ${types.join(', ')} } from '${typeImport}';`);
        if (serializerModels.length > 0) lines.push(`import { ${serializerModels.map(serializeFnName).join(', ')} } from '${typeImport}';`);
    }

    return lines;
}

/**
 * The model a reviver belongs to. `reviveInvoiceOutput` can come from either `Invoice` (with an
 * `Output` variant) or a model literally called `InvoiceOutput`, so the names actually imported
 * from the module decide it.
 */
function reviverModelName(reviver: string, namesInModule: string[]): string {
    const stem = reviver.replace(/^revive/, '');
    if (namesInModule.includes(stem)) return stem;
    const base = stem.replace(/Output$/, '');
    return namesInModule.includes(base) ? base : stem;
}

function deriveTypeImportPath(file: string, template?: string): string {
    const base =
        file
            .split('/')
            .pop()
            ?.replace(/\.(op|ck)$/, '') ?? 'resource';
    const module = base.split('.')[0] ?? base;
    if (template) {
        return template.replace(/\{module\}/g, module).replace(/\{base\}/g, base);
    }
    return `#modules/${module}/types/index.js`;
}

// ─── Shared SDK files ──────────────────────────────────────────────────────

/** Generate the shared SdkOptions interface file. */
export function generateSdkOptions(): string {
    return [
        'export class SdkError<TBody = unknown> extends Error {',
        '    constructor(',
        '        public readonly status: number,',
        '        public readonly statusText: string,',
        '        public readonly body: TBody,',
        '        public readonly headers: Headers,',
        '    ) {',
        '        super(`${status} ${statusText}`);',
        "        this.name = 'SdkError';",
        '    }',
        '}',
        '',
        'export interface SdkRequestInit extends RequestInit {',
        '    /**',
        '     * Statuses this operation declares as values rather than errors — a 304 from',
        '     * conditional-GET middleware, or an error status the service returns deliberately.',
        '     * Anything else at or above 400 still throws SdkError.',
        '     */',
        '    expectStatuses?: number[];',
        '}',
        '',
        'export type SdkFetch = (url: string, init: SdkRequestInit) => Promise<Response>;',
        '',
        'export interface SdkOptions {',
        '    baseUrl: string;',
        '    headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);',
        '    fetch?: SdkFetch;',
        '    /** Called once per request to produce a unique X-Request-ID header value */',
        '    requestIdFactory?: () => string;',
        '}',
        '',
        'export const bigIntReplacer = (_: string, value: any): any => {',
        "    if (typeof value === 'bigint') {",
        "        return value.toString() + 'n';",
        '    }',
        '    return value;',
        '};',
        '',
        ...BIGINT_REVIVER_DECL,
        '',
        JSON_VALUE_TYPE_DECL,
        '',
        'export function readContentType(res: Response): string {',
        "    return res.headers.get('content-type')?.split(';')[0]?.trim() ?? '';",
        '}',
        '',
        ...RANDOM_REQUEST_ID_DECL,
        '',
        'export function createSdkFetch(options: SdkOptions): SdkFetch {',
        '    const getRequestId = options.requestIdFactory ?? randomRequestId;',
        '    return async (url: string, init: SdkRequestInit): Promise<Response> => {',
        "        const baseHeaders = typeof options.headers === 'function'",
        '            ? await options.headers()',
        '            : options.headers ?? {};',
        '        const res = await fetch(`${options.baseUrl}${url}`, {',
        '            ...init,',
        "            headers: { ...baseHeaders, 'X-Request-ID': getRequestId(), ...init.headers as Record<string, string> },",
        '        });',
        '        if (!res.ok && !(init.expectStatuses ?? []).includes(res.status)) {',
        '            const text = await res.text();',
        '            let body: unknown;',
        '            try { body = JSON.parse(text); } catch { body = text; }',
        '            throw new SdkError(res.status, res.statusText, body, res.headers);',
        '        }',
        '        return res;',
        '    };',
        '}',
        '',
        'export function buildQueryString(query: object | undefined): string {',
        '    const searchParams = new URLSearchParams();',
        '    if (query) {',
        '        for (const [k, v] of Object.entries(query)) {',
        '            if (v === undefined || v === null) continue;',
        '            if (Array.isArray(v)) { for (const item of v) searchParams.append(k, String(item)); }',
        '            else searchParams.set(k, String(v));',
        '        }',
        '    }',
        '    const qs = searchParams.toString();',
        "    return qs ? `?${qs}` : '';",
        '}',
        '',
        ...BUILD_HEADERS_DECL,
        '',
        ...ENCODE_PATH_PARAM_DECL,
        '',
        ...PARSE_BIGINT_HEADER_DECL,
        '',
        ...SSE_RUNTIME_DECL,
        '',
        '/**',
        ' * Read a JSON response body.',
        ' *',
        ' * No reviver: `bigIntReviver` matches any string of the form `123n` anywhere in the',
        ' * document, so a contract with no bigint field would still have a legitimate string like',
        ' * "123n" silently turned into a BigInt. Clients whose contracts do use bigint import',
        ' * `parseJsonWithBigInt` under this name instead.',
        ' */',
        'export async function parseJson<T>(res: Response): Promise<T> {',
        '    return JSON.parse(await res.text()) as T;',
        '}',
        '',
        '/** `parseJson` for contracts that declare a bigint, applying the `123n` reviver. */',
        'export async function parseJsonWithBigInt<T>(res: Response): Promise<T> {',
        '    return JSON.parse(await res.text(), bigIntReviver) as T;',
        '}',
        '',
    ].join('\n');
}

// ─── Scaffold files (package.json / tsconfig.json) ─────────────────────────

/** Pinned dependency ranges for scaffolded SDK packages. Kept in one place so they're easy to bump. */
const SCAFFOLD_DEP_VERSIONS = {
    zod: '^4.3.6',
    luxon: '^3.5.0',
    decimalJs: '^10.4.3',
    typesLuxon: '^3.4.2',
    typescript: '^6.0.3',
} as const;

/** Which optional runtime deps the generated SDK references, derived from the contracts it covers. */
export interface SdkScaffoldDeps {
    /** Zod schema files are emitted (`config.zod`) — the SDK imports `zod`. */
    zod: boolean;
    /**
     * Any covered model uses a `date`/`time`/`datetime`/`duration`/`interval` scalar, or an emitted
     * operation uses a `date`/`time`/`datetime`/`duration` in an inline param, body or header — the
     * SDK imports `luxon`.
     */
    luxon: boolean;
    /** Any covered model, or an emitted operation's inline param, body or header, uses a `decimal` scalar — the SDK imports `decimal.js`. */
    decimal: boolean;
}

/**
 * Generate a starter `package.json` for a generated SDK package. Emitted with
 * `ifAbsent` semantics — written once, then owned by the user — so the dependency
 * ranges here are only ever a starting point, never re-applied on later builds.
 */
export function generateSdkPackageJson(input: { name: string; deps: SdkScaffoldDeps }): string {
    const dependencies: Record<string, string> = {};
    if (input.deps.zod) dependencies.zod = SCAFFOLD_DEP_VERSIONS.zod;
    if (input.deps.luxon) dependencies.luxon = SCAFFOLD_DEP_VERSIONS.luxon;
    // No `@types/` half — decimal.js ships its own declarations.
    if (input.deps.decimal) dependencies['decimal.js'] = SCAFFOLD_DEP_VERSIONS.decimalJs;

    const devDependencies: Record<string, string> = { typescript: SCAFFOLD_DEP_VERSIONS.typescript };
    if (input.deps.luxon) devDependencies['@types/luxon'] = SCAFFOLD_DEP_VERSIONS.typesLuxon;

    const pkg = {
        name: input.name,
        version: '0.0.0',
        type: 'module',
        main: './dist/index.js',
        types: './dist/index.d.ts',
        exports: {
            '.': {
                types: './dist/index.d.ts',
                import: './dist/index.js',
            },
        },
        files: ['dist'],
        scripts: {
            build: 'tsc -p tsconfig.json',
        },
        ...(Object.keys(dependencies).length > 0 ? { dependencies } : {}),
        devDependencies,
    };
    return JSON.stringify(pkg, null, 4) + '\n';
}

/**
 * Generate a standalone `tsconfig.json` for a generated SDK package. Deliberately
 * self-contained (no workspace `extends`) so the scaffold works in a freshly
 * `npm init`'d package outside this monorepo. Emitted with `ifAbsent` semantics.
 */
export function generateSdkTsconfig(): string {
    const tsconfig = {
        compilerOptions: {
            target: 'ES2022',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            declaration: true,
            outDir: './dist',
            rootDir: './src',
            strict: true,
            esModuleInterop: true,
            skipLibCheck: true,
            forceConsistentCasingInFileNames: true,
        },
        include: ['src'],
        exclude: ['dist', 'node_modules'],
    };
    return JSON.stringify(tsconfig, null, 4) + '\n';
}

/**
 * Reference to a per-file leaf client emitted to its own `*.client.ts`. Used by the
 * aggregator to import the class and wire it as either a top-level `sdk.<prop>` or a
 * nested `sdk.<area>.<subarea>` property.
 */
export interface SdkClientInfo {
    /** Client class name (e.g. `UsersClient`, `IdentityInvitationsClient`). */
    className: string;
    /** Property name to expose this client under (e.g. `users`, `invitations`). */
    propertyName: string;
    /** Module specifier for the leaf file, relative to `sdk.ts` and `.js`-suffixed. */
    importPath: string;
}

/**
 * One area-level (no-subarea) `.ck` file whose methods are merged into the area's
 * `<Area>Client` (emitted to its own `<area>.client.ts`).
 */
export interface SdkAreaInlineFile {
    /** Parsed AST. */
    root: OpRootNode;
    /** Codegen options for this file (must have `outPath` pointing at the area client file so type-import paths resolve correctly). */
    codegenOptions: SdkCodegenOptions;
}

/** A grouping of files that share the same `keys.area`. */
export interface SdkAreaInfo {
    area: string;
    /**
     * Reference to the `<Area>Client` class — the file that holds it lives at
     * `client.importPath` (relative to `sdk.ts`) and is generated separately by
     * {@link generateAreaClient}. The aggregator just imports it.
     */
    client: SdkClientInfo;
}

export interface SdkAggregatorInput {
    /** Files with no `keys.area` — kept as flat `Sdk.<filename>` properties (legacy behavior). */
    topLevelClients: SdkClientInfo[];
    /** One entry per `keys.area`. */
    areas: SdkAreaInfo[];
    /** Path to `sdk-options.ts` to import `SdkOptions`/`createSdkFetch`/etc. from. */
    sdkOptionsImportPath?: string;
    /** Name of the top-level aggregator class. Defaults to `Sdk`. */
    sdkClassName?: string;
}

/** Inputs to {@link generateAreaClient}. */
export interface AreaClientInput {
    /** Area name (e.g. `payments`). Drives the generated class name (`PaymentsClient`). */
    area: string;
    /** Output path of the generated `<area>.client.ts` file. Used to resolve relative type / leaf-client / sdk-options imports. */
    outPath: string;
    /** Files contributing inlined methods to the area client (typically area-level files with no subarea). */
    inlineFiles: SdkAreaInlineFile[];
    /** Subarea leaf clients exposed as named properties on the area client. */
    subareaClients: { propertyName: string; client: SdkClientInfo }[];
    /** Path to `sdk-options.ts`, used for `SdkFetch` and runtime helpers. */
    sdkOptionsPath: string;
}

/**
 * Generate a complete `<area>.client.ts` file: the `<Area>Client` class with
 * subarea property fields, a constructor that wires them, and inlined methods
 * merged from every area-level file in `inlineFiles`.
 *
 * Emitted by the plugin alongside the per-leaf `*.client.ts` files. The SDK
 * aggregator just imports the resulting class — see {@link generateSdkAggregator}.
 *
 * @throws if two area-level files contribute the same method name to the area —
 * disambiguate via `sdk:` on the operation, or move one into a subarea.
 */
export function generateAreaClient(input: AreaClientInput): string {
    const { area, outPath, inlineFiles, subareaClients, sdkOptionsPath } = input;
    const className = deriveAreaClientClassName(area);

    // ── Merge inputs across all inline files ────────────────────────────────
    const collectedMethodLines: string[] = [];
    const collectedInlineDecls: string[][] = [];
    /** Reviver and serializer value imports, grouped the same way `typesByImportPath` groups the type imports. */
    const valueImportsByPath = new Map<string, Set<string>>();
    // Aliases are keyed off method names, which already collide-check below, so a Set is enough.
    const collectedErrorAliases = new Set<string>();
    const seenMethods = new Set<string>();
    const typesByImportPath = new Map<string, Set<string>>();
    const unresolvedTypes = new Set<string>();
    let needsJson = false;
    let needsBigIntReplacer = false;
    let needsParseJson = false;
    let needsBigIntReviver = false;
    let needsQueryString = false;
    let needsHeaders = false;
    let needsReadContentType = false;

    for (const inline of inlineFiles) {
        const includeInternal = inline.codegenOptions.includeInternal ?? false;
        const { lines: methodLines, methodNames, inlineDecls, serializerModels } = generateClientMethods(inline.root, inline.codegenOptions);
        collectedInlineDecls.push(...inlineDecls);
        for (const name of methodNames) {
            if (seenMethods.has(name)) {
                throw new Error(
                    `[sdk] duplicate method '${name}' in area '${area}': two area-level files contribute the same method. Disambiguate via 'sdk:' or move one into a subarea.`,
                );
            }
            seenMethods.add(name);
        }
        collectedMethodLines.push(...methodLines);
        for (const alias of generateErrorBodyAliases(inline.root, inline.codegenOptions)) collectedErrorAliases.add(alias);
        if (sdkNeedsJson(inline.root, includeInternal)) needsJson = true;
        if (sdkNeedsBigIntReplacer(inline.root, includeInternal)) needsBigIntReplacer = true;
        if (sdkParsesJsonResponse(inline.root, includeInternal)) needsParseJson = true;
        if (sdkResponsesUseBigInt(inline.root, inline.codegenOptions, includeInternal)) needsBigIntReviver = true;
        if (sdkNeedsQueryString(inline.root, includeInternal)) needsQueryString = true;
        if (sdkNeedsHeaders(inline.root, includeInternal)) needsHeaders = true;
        if (sdkNeedsReadContentType(inline.root, includeInternal)) needsReadContentType = true;

        // Revivers this file's methods and inline wrappers call, resolved against the same
        // modelOutPaths. Derived from the emitted lines, exactly as `generateSdk` does, so the two
        // paths cannot disagree.
        for (const reviver of usedRevivers([...methodLines, ...inlineDecls.flat()])) {
            const stem = reviver.replace(/^revive/, '');
            const modelOut = inline.codegenOptions.modelOutPaths?.get(stem) ?? inline.codegenOptions.modelOutPaths?.get(stem.replace(/Output$/, ''));
            if (!modelOut) continue;
            let rel = relative(dirname(outPath), modelOut).replace(/\.ts$/, '.js');
            if (!rel.startsWith('.')) rel = './' + rel;
            const set = valueImportsByPath.get(rel) ?? new Set<string>();
            set.add(reviver);
            valueImportsByPath.set(rel, set);
        }
        for (const model of serializerModels) {
            const modelOut = inline.codegenOptions.modelOutPaths?.get(model);
            if (!modelOut) continue;
            let rel = relative(dirname(outPath), modelOut).replace(/\.ts$/, '.js');
            if (!rel.startsWith('.')) rel = './' + rel;
            const set = valueImportsByPath.get(rel) ?? new Set<string>();
            set.add(serializeFnName(model));
            valueImportsByPath.set(rel, set);
        }

        // Resolve each file's type refs against THIS file's modelOutPaths, but
        // produce import paths relative to the area client's outPath (not the
        // contributing file's outPath, which pointed at the now-defunct sdk.ts).
        // Filtered against this file's own emitted text for the same reason `generateSdk` filters
        // its own — a multipart body's model is collected but never named in the output.
        const typesForFile = referencedTypes(
            collectTypes(
                inline.root,
                inline.codegenOptions.modelsWithInput,
                inline.codegenOptions.modelsWithOutput,
                includeInternal,
                inline.codegenOptions.modelsWithWireInput,
            ),
            [...methodLines, ...generateErrorBodyAliases(inline.root, inline.codegenOptions), ...inlineDecls.flat()],
        );
        const { modelOutPaths } = inline.codegenOptions;
        if (modelOutPaths) {
            const fromDir = dirname(outPath);
            for (const t of typesForFile) {
                const typeOutPath = modelOutPaths.get(t);
                if (typeOutPath) {
                    let rel = relative(fromDir, typeOutPath).replace(/\.ts$/, '.js');
                    if (!rel.startsWith('.')) rel = './' + rel;
                    const set = typesByImportPath.get(rel) ?? new Set();
                    set.add(t);
                    typesByImportPath.set(rel, set);
                } else {
                    unresolvedTypes.add(t);
                }
            }
        }
    }

    // ── Imports ─────────────────────────────────────────────────────────────
    let sdkOptionsRel = relative(dirname(outPath), sdkOptionsPath).replace(/\.ts$/, '.js');
    if (!sdkOptionsRel.startsWith('.')) sdkOptionsRel = './' + sdkOptionsRel;

    const lines: string[] = [];
    const jsonImport = needsJson ? ', JsonValue' : '';
    const sse = sseRuntimeImports(collectedMethodLines);
    lines.push(`import type { ${['SdkFetch', ...sse.types].join(', ')}${jsonImport} } from '${sdkOptionsRel}';`);
    const valueImports: string[] = [...sse.values];
    if (needsBigIntReplacer) valueImports.push('bigIntReplacer');
    if (needsParseJson) valueImports.push(needsBigIntReviver ? 'parseJsonWithBigInt as parseJson' : 'parseJson');
    if (needsQueryString) valueImports.push('buildQueryString');
    if (needsHeaders) valueImports.push('buildHeaders');
    if (needsReadContentType) valueImports.push('readContentType');
    if (usesParseBigIntHeader(collectedMethodLines)) valueImports.push('parseBigIntHeader');
    if (usesEncodePathParam(collectedMethodLines)) valueImports.push('encodePathParam');
    if (valueImports.length > 0) {
        lines.push(`import { ${valueImports.join(', ')} } from '${sdkOptionsRel}';`);
    }

    for (const path of [...new Set([...typesByImportPath.keys(), ...valueImportsByPath.keys()])].sort()) {
        const names = [...(typesByImportPath.get(path) ?? [])].sort();
        if (names.length > 0) lines.push(`import type { ${names.join(', ')} } from '${path}';`);
        const values = valueImportsByPath.get(path);
        if (values && values.size > 0) lines.push(`import { ${[...values].sort().join(', ')} } from '${path}';`);
    }
    for (const t of [...unresolvedTypes].sort()) {
        lines.push(`import type { ${t} } from './${pascalToDotCase(t)}.js';`);
    }

    // Helpers are found across every file's declarations at once, so each is declared once.
    const helperDecls = inlinePreludeFor(collectedInlineDecls.flat());
    const collectedRevivePrelude = [...(helperDecls.length > 0 ? ['', ...helperDecls] : []), ...collectedInlineDecls.flatMap(decl => ['', ...decl])];
    lines.push(...scalarClassImports([...collectedMethodLines, ...collectedErrorAliases, ...collectedRevivePrelude]));

    // Leaf client imports (subareas only — top-level clients live next to sdk.ts).
    const importedClients = new Set<string>();
    for (const sc of subareaClients) {
        const key = `${sc.client.className}|${sc.client.importPath}`;
        if (importedClients.has(key)) continue;
        importedClients.add(key);
        lines.push(`import { ${sc.client.className} } from '${sc.client.importPath}';`);
    }
    lines.push('');

    if (collectedErrorAliases.size > 0) {
        lines.push(...collectedErrorAliases);
        lines.push('');
    }

    if (collectedRevivePrelude.length > 0) {
        lines.push(...collectedRevivePrelude);
        lines.push('');
    }

    // ── <Area>Client class ──────────────────────────────────────────────────
    lines.push(`export class ${className} {`);
    for (const sc of subareaClients) {
        lines.push(`    readonly ${sc.propertyName}: ${sc.client.className};`);
    }
    if (subareaClients.length > 0) lines.push('');
    if (collectedMethodLines.length > 0 || subareaClients.length > 0) {
        const fetchModifier = collectedMethodLines.length > 0 ? 'private ' : '';
        lines.push(`    constructor(${fetchModifier}fetch: SdkFetch) {`);
        for (const sc of subareaClients) {
            lines.push(`        this.${sc.propertyName} = new ${sc.client.className}(fetch);`);
        }
        lines.push('    }');
    }
    for (const ln of collectedMethodLines) lines.push(ln);
    lines.push('}');
    lines.push('');

    return lines.join('\n');
}

/**
 * Generate the SDK aggregator (`sdk.ts`) — the entry-point file consumers import.
 *
 * Imports every `<Area>Client` (one per area, generated by {@link generateAreaClient}
 * to its own `<area>.client.ts`) and every leaf top-level client, then emits a
 * `class Sdk` that exposes them as properties.
 */
export function generateSdkAggregator(input: SdkAggregatorInput): string {
    const sdkOptionsImportPath = input.sdkOptionsImportPath ?? './sdk-options.js';
    const sdkClassName = input.sdkClassName ?? 'Sdk';

    const lines: string[] = [];
    lines.push(`import type { SdkOptions } from '${sdkOptionsImportPath}';`);
    lines.push(`import { createSdkFetch } from '${sdkOptionsImportPath}';`);

    const importedClients = new Set<string>();
    const pushClientImport = (c: SdkClientInfo): void => {
        const key = `${c.className}|${c.importPath}`;
        if (importedClients.has(key)) return;
        importedClients.add(key);
        lines.push(`import { ${c.className} } from '${c.importPath}';`);
    };
    // Areas first, then top-level — keeps the aggregator's import order stable.
    for (const area of input.areas) pushClientImport(area.client);
    for (const c of input.topLevelClients) pushClientImport(c);
    lines.push('');

    lines.push(`export class ${sdkClassName} {`);
    for (const area of input.areas) {
        lines.push(`    readonly ${deriveAreaPropertyName(area.area)}: ${area.client.className};`);
    }
    for (const c of input.topLevelClients) {
        lines.push(`    readonly ${c.propertyName}: ${c.className};`);
    }
    lines.push('');
    lines.push('    constructor(options: SdkOptions) {');
    lines.push('        const sdkFetch = options.fetch ?? createSdkFetch(options);');
    for (const area of input.areas) {
        lines.push(`        this.${deriveAreaPropertyName(area.area)} = new ${area.client.className}(sdkFetch);`);
    }
    for (const c of input.topLevelClients) {
        lines.push(`        this.${c.propertyName} = new ${c.className}(sdkFetch);`);
    }
    lines.push('    }');
    lines.push('}');
    lines.push('');

    return lines.join('\n');
}
