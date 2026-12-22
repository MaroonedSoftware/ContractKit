import type {
    OpRootNode,
    OpRouteNode,
    OpOperationNode,
    OpResponseNode,
    OpResponseBodyNode,
    OpResponseHeaderNode,
    ContractTypeNode,
    ModelNode,
    ScalarTypeNode,
    ParamSource,
    ObjectMode,
} from '@contractkit/core';
import {
    resolveModifiers,
    resolveSecurity,
    SECURITY_NONE,
    emittedResponses,
    PATH_PARAM_RE_G,
    toIdentifier,
    classifyContentType,
    eventStreamResponse,
} from '@contractkit/core';
import {
    renderType,
    renderInputType,
    renderQueryType,
    applyFieldModifiers,
    pascalToDotCase,
    modeToWrapper,
    isExtendChain,
    typeKeys,
} from './codegen-contract.js';
import { renderOutputTsType, quoteKey, headerNameToProperty, escapeJsDocLines, escapeSingleQuoted, sourceLink } from './ts-render.js';
import { DECIMAL_IMPORT, DECIMAL_PRELUDE_LINES } from './decimal-runtime.js';
import { BIGINT_REPLACER_IMPORT, typeReachesBigInt } from './bigint-runtime.js';
import { basename, dirname, relative } from 'path';
import type { RouteMiddleware, ServerFramework } from './server-framework.js';
import { KOA_SERVER_FRAMEWORK } from './server-framework-koa.js';
import { policyGuard, signatureGuard } from './route-guards.js';
import { bindIdentifiers } from './reserved-words.js';
import { namesSerializer, responseWireExpr, serializeFnName, temporalWireFormat, wireDeclsFor } from './codegen-serialize.js';
import type { SerializeCodegenOptions } from './codegen-serialize.js';

/**
 * The runtime a router with a streaming route declares at module level: the `EventSink` its
 * services write events to, and `streamEvents`, which runs the service against one.
 *
 * The response opens on the service's first use of the sink rather than before the call. That is
 * what lets a service still answer with an error status (a 404 for a conversation that does not
 * exist) by throwing before it streams anything; once the stream has taken the socket over there is
 * no status left to set. The stream ends when the service method settles, so a service that streams
 * until the client leaves awaits `events.signal` or an `onClose` of its own.
 *
 * Exported so a service can name the parameter's type. Every streaming router declares the same
 * structural type, so one file's `EventSink` is assignable to another's.
 */
const EVENT_SINK_DECL: readonly string[] = String.raw`/**
 * What a streaming operation's service writes its events to. The response opens the first time the
 * service uses the sink (send, onClose or signal), so it can still throw an error status before then,
 * and it ends when the service method settles.
 */
export interface EventSink<T> {
    /** Send one event. A client echoes the last id back as Last-Event-ID when it reconnects. A no-op once closed. */
    send(event: T, options?: { id?: string | number; event?: string }): void;
    /** Run cleanup when the stream closes, for any reason. Runs at once if it already has. */
    onClose(listener: () => void): void;
    /** True once the stream has closed. */
    readonly closed: boolean;
    /** Aborts when the stream closes: the client left, the server is shutting down, or the service settled. */
    readonly signal: AbortSignal;
}

/**
 * Run a streaming service against an EventSink over the stream open() starts, opening it on the
 * service's first use. A throw before then answers the request like any other error; after it, the
 * response already belongs to the stream, which is closed before the error propagates to be logged.
 */
async function streamEvents<T>(open: () => SseStream, serialize: (event: T) => string, run: (events: EventSink<T>) => Promise<unknown>): Promise<void> {
    let stream: SseStream | undefined;
    const closed = new AbortController();
    const use = (): SseStream => {
        if (stream === undefined) {
            stream = open();
            stream.onClose(() => closed.abort());
        }
        return stream;
    };
    const events: EventSink<T> = {
        send: (event, options) => use().event({ ...options, data: serialize(event) }),
        onClose: listener => use().onClose(listener),
        get closed() {
            return stream?.closed ?? false;
        },
        get signal() {
            use();
            return closed.signal;
        },
    };
    try {
        await run(events);
    } catch (error) {
        stream?.close();
        throw error;
    }
    use().close();
}`.split('\n');

/** Which request-side object a validation block reads from. Names the variable the block declares. */
export type ParamKind = 'params' | 'query' | 'headers';

/**
 * Identifiers the generated handler body binds for itself, plus the two module imports the path
 * parameter destructuring reads in its own initializer. A path parameter destructured under one of
 * these names would redeclare or shadow it, so those bindings are renamed the same way a collision
 * with a handler parameter is.
 */
const GENERATOR_HANDLER_LOCALS = [
    'service',
    'result',
    'body',
    'multipartBody',
    'params',
    'query',
    'headers',
    'z',
    'parseAndValidate',
    'events',
    'lastEventId',
    'streamEvents',
] as const;

/** The local a request body's schema is bound to when a handler dispatches on several content types. */
const bodySchemaLocal = (index: number) => `__bodySchema${index}`;

/**
 * Local identifier for each inline path parameter, keyed by its declared name.
 *
 * The declared name is what the framework keys its params object by, so it stays the schema key and
 * the route placeholder; only the local binding moves, away from a JavaScript reserved word, a
 * handler local, and another parameter's binding. Path parameters are spread positionally into the
 * service call, so a rename is invisible to the service.
 */
function bindPathParams(nodes: readonly { name: string }[], handlerLocals: readonly string[]): Map<string, string> {
    return bindIdentifiers(
        nodes.map(n => n.name),
        [...handlerLocals, ...GENERATOR_HANDLER_LOCALS],
    );
}

/**
 * Deep structural equality on ContractTypeNode, ignoring source locations on inline fields.
 * Used to decide whether multiple declared request MIMEs can share a single validate path.
 */
export function bodyTypesStructurallyEqual(a: ContractTypeNode, b: ContractTypeNode): boolean {
    if (a.kind !== b.kind) return false;
    switch (a.kind) {
        case 'scalar': {
            const bb = b as typeof a;
            return (
                a.name === bb.name &&
                a.min === bb.min &&
                a.max === bb.max &&
                a.len === bb.len &&
                a.scale === bb.scale &&
                a.regex === bb.regex &&
                a.format === bb.format
            );
        }
        case 'array': {
            const bb = b as typeof a;
            return a.min === bb.min && a.max === bb.max && bodyTypesStructurallyEqual(a.item, bb.item);
        }
        case 'tuple': {
            const bb = b as typeof a;
            return a.items.length === bb.items.length && a.items.every((x, i) => bodyTypesStructurallyEqual(x, bb.items[i]!));
        }
        case 'record': {
            const bb = b as typeof a;
            return bodyTypesStructurallyEqual(a.key, bb.key) && bodyTypesStructurallyEqual(a.value, bb.value);
        }
        case 'enum': {
            const bb = b as typeof a;
            return a.values.length === bb.values.length && a.values.every((v, i) => v === bb.values[i]);
        }
        case 'literal': {
            const bb = b as typeof a;
            return a.value === bb.value;
        }
        case 'union':
        case 'intersection': {
            const bb = b as typeof a;
            return a.members.length === bb.members.length && a.members.every((m, i) => bodyTypesStructurallyEqual(m, bb.members[i]!));
        }
        case 'discriminatedUnion': {
            const bb = b as typeof a;
            return (
                a.discriminator === bb.discriminator &&
                a.members.length === bb.members.length &&
                a.members.every((m, i) => bodyTypesStructurallyEqual(m, bb.members[i]!))
            );
        }
        case 'ref': {
            const bb = b as typeof a;
            return a.name === bb.name && !!a.lazy === !!bb.lazy;
        }
        case 'lazy': {
            const bb = b as typeof a;
            return bodyTypesStructurallyEqual(a.inner, bb.inner);
        }
        case 'inlineObject': {
            const bb = b as typeof a;
            if (a.mode !== bb.mode) return false;
            if (a.fields.length !== bb.fields.length) return false;
            return a.fields.every((f, i) => {
                const g = bb.fields[i]!;
                return (
                    f.name === g.name &&
                    f.optional === g.optional &&
                    f.nullable === g.nullable &&
                    f.visibility === g.visibility &&
                    f.default === g.default &&
                    !!f.deprecated === !!g.deprecated &&
                    bodyTypesStructurallyEqual(f.type, g.type)
                );
            });
        }
    }
}

// ─── Public entry point ────────────────────────────────────────────────────

/** Options controlling how {@link generateOp} renders a server router module. */
export interface OpCodegenOptions {
    servicePathTemplate?: string;
    typeImportPathTemplate?: string;
    outPath?: string;
    /** Map from model name → absolute output file path (for cross-module type imports) */
    modelOutPaths?: Map<string, string>;
    /** Set of model names that have Input variants (models with visibility modifiers) */
    modelsWithInput?: Set<string>;
    /** Set of model names that have Output variants (models with format(output=...)) */
    modelsWithOutput?: Set<string>;
    /**
     * Whether to emit handlers for operations marked `internal`. Defaults to `true` because
     * the server still needs routes for internal endpoints; set to `false` to omit them
     * from the generated router entirely.
     */
    includeInternal?: boolean;
    /**
     * Re-parse the service result through its declared response schema before writing the response
     * body, and write the parsed value. Requires the type file to hold Zod schemas (`server.zod`) —
     * plain interfaces are types, with no runtime schema value to validate against. Default false.
     */
    validateResponses?: boolean;
    /**
     * Set of model names whose schema applies a `format(...)` key transform, directly or through a
     * referenced model. Response bodies touching one are left unvalidated: the service returns the
     * post-transform shape, which the schema itself cannot re-parse.
     */
    modelsWithTransform?: Set<string>;
    /**
     * Set of model names carrying a `bigint`, directly or through a referenced model. A JSON response
     * body reaching one is written with `bigIntReplacer`, since the framework's own `JSON.stringify`
     * throws on a `bigint`.
     */
    modelsWithBigInt?: Set<string>;
    /**
     * Models whose types file declares a response-direction `serializeX`, from
     * `computeModelsWithSerializer(..., 'response')`. A JSON response body reaching a `date` or `time`
     * is written through it, so the value goes out in its contract format rather than as
     * `DateTime.toJSON()`'s full timestamp, which every SDK rejects. A body with no serializer of its
     * own (an inline object, a record, a bare `date`) gets a wrapper in the router file instead.
     *
     * Pass an empty set where no types file is generated: a hand-written one declares no
     * `serializeX`, but the router can still wrap what it declares inline. Leave it unset to write
     * every body as the service returned it.
     */
    modelsWithSerializer?: Set<string>;
    /**
     * Which HTTP framework the emitted router targets. Every framework-specific string in the output
     * comes from here. Defaults to Koa; pass `FASTIFY_SERVER_FRAMEWORK` (or resolve a configured
     * `server.framework` name via `resolveServerFramework`) to target Fastify instead.
     */
    framework?: ServerFramework;
    /**
     * Every model, from every `.ck` file, keyed by name. A `query:` declared as a model reuses that
     * model's schema, whose array fields lack the split an inline query array gets; with the models
     * to hand the router re-wraps them. Without it those fields stay as the model declares them.
     * It is also how the router tells that a model used as `query:`, `headers:` or `params:` compiles
     * to a `format()` pipe, whose object mode has to be applied inside it, and how an intersection
     * anywhere in a request or response builds a `format()` member from its object rather than its
     * pipe. Without it the router calls the mode method on the schema itself and extends each
     * member's `.shape`, which only a plain object has.
     */
    models?: Map<string, ModelNode>;
}

/**
 * {@link OpCodegenOptions} after {@link generateOp} has filled in the framework default, plus the
 * per-file wrappers the handlers call to serialize a response body that has no `serializeX` of its
 * own, keyed by name, for {@link generateOp} to emit once the handlers are written.
 */
type ResolvedOpCodegenOptions = OpCodegenOptions & { framework: ServerFramework; responseSerializers: Map<string, string[]> };

/**
 * Generate a server router module for every operation in `root`, including the imports, type
 * aliases, and handler list.
 *
 * Imports are derived from the generated body — each candidate symbol is emitted only if it
 * actually appears in the output. Deciding them from predicates over the AST instead means any
 * drift between predicate and codegen leaves an unused import in every generated file, which
 * trips `noUnusedLocals` and lint downstream.
 */
export function generateOp(root: OpRootNode, options: OpCodegenOptions = {}): string {
    // Resolved once here rather than defaulted at each use, so every helper below reads a framework
    // that is definitely present and no branch can quietly fall back to a different one.
    const resolved: ResolvedOpCodegenOptions = {
        ...options,
        framework: options.framework ?? KOA_SERVER_FRAMEWORK,
        responseSerializers: new Map(),
    };
    const framework = resolved.framework;
    // Collect all referenced types across all routes
    const types = collectTypes(root, options.modelsWithInput, options.modelsWithOutput);
    const services = collectServices(root);
    const routerName = deriveRouterName(root.file, framework);

    const lines: string[] = [];

    lines.push('');
    lines.push('/**');
    lines.push(` * generated from ${sourceLink(basename(root.file), options.outPath, root.file)}`);
    lines.push('*/');
    lines.push(framework.routerDeclaration(routerName));
    lines.push('');

    const includeInternal = options.includeInternal ?? true;
    const routeLines: string[] = [];
    const streams = root.routes.some(route =>
        route.operations.some(op => (includeInternal || !resolveModifiers(route, op).includes('internal')) && eventStreamResponse(op)),
    );
    const streamSetup = streams ? framework.streamSetup() : [];
    if (streamSetup.length > 0) routeLines.push(...streamSetup, '');
    for (const route of root.routes) {
        for (const op of route.operations) {
            if (!includeInternal && resolveModifiers(route, op).includes('internal')) continue;
            routeLines.push(...generateHandler(route, op, root, resolved));
            routeLines.push('');
        }
    }
    // A framework whose routes are written inside the router's own function body (Fastify) needs
    // them indented one level and the block closed; one whose routes are top-level statements
    // against the exported router (Koa) writes them exactly as generated.
    if (framework.routerWrapsRoutes) {
        lines.push(...indentBlock(routeLines, '    '));
        lines.push(...framework.routerClose());
    } else {
        lines.push(...routeLines);
    }

    // Helpers and imports are both decided from the code we just generated, not from predicates
    // over the AST that have to be kept in step with it by hand. A predicate that drifts leaves an
    // unused declaration in every generated file, which trips `noUnusedLocals` and lint in
    // consuming projects — `opNeedsScalar(root, 'binary')` over-approximates exactly that way,
    // since a binary *response* body is a plain `Buffer` annotation with no schema behind it.
    const handlerBody = lines.join('\n');
    const references = (symbol: string) => new RegExp(`\\b${symbol}\\b`).test(handlerBody);

    const helpers: string[] = [];
    if (references('_ZodBinary')) {
        helpers.push(`const _ZodBinary = z.custom<Buffer>((val) => Buffer.isBuffer(val), { error: 'Must be binary data' });`);
    }
    if (references('_ZodDatetime')) {
        helpers.push(
            `const _ZodDatetime = z.preprocess((val) => typeof val === 'string' ? DateTime.fromISO(val) : val, z.custom<DateTime>((val) => val instanceof DateTime && val.isValid, { message: 'Must be in ISO 8601 format' }));`,
        );
    }
    if (references('_ZodDecimal')) {
        helpers.push(...DECIMAL_PRELUDE_LINES);
    }
    if (references('_ZodInterval')) {
        helpers.push(
            `const _ZodInterval = z.preprocess((val) => typeof val === 'string' ? Interval.fromISO(val) : val, z.custom<Interval>((val) => val instanceof Interval && val.isValid, { message: 'Must be an ISO 8601 interval' })).transform(val => val.toISO()!);`,
        );
    }
    // `_ZodJson`'s own declaration is annotated with `_JsonValue`, so the type alias comes along
    // with it; the alias is also needed on its own for a `json` body's server-side annotation.
    const needsZodJson = references('_ZodJson');
    if (needsZodJson || references('_JsonValue')) {
        helpers.push(`type _JsonValue = string | number | boolean | null | _JsonValue[] | { [key: string]: _JsonValue };`);
    }
    if (needsZodJson) {
        helpers.push(
            `const _ZodJson: z.ZodType<_JsonValue> = z.lazy(() => z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(_ZodJson), z.record(z.string(), _ZodJson)]));`,
        );
    }

    // Wrappers for response bodies with no `serializeX` of their own, and the leaf helper they call.
    const responseSerializerDecls = [...resolved.responseSerializers.values()].flatMap((decl, i) => (i === 0 ? decl : ['', ...decl]));
    if (responseSerializerDecls.length > 0) {
        if (helpers.length > 0) helpers.push('');
        helpers.push(...wireDeclsFor(responseSerializerDecls), ...responseSerializerDecls);
    }
    if (references('streamEvents')) {
        if (helpers.length > 0) helpers.push('');
        helpers.push(...EVENT_SINK_DECL);
    }

    const generated = [...(helpers.length ? ['', ...helpers] : []), ...lines].join('\n');
    const uses = (symbol: string) => new RegExp(`\\b${symbol}\\b`).test(generated);

    const body: string[] = [];

    body.push(...framework.imports(uses));

    // Services and model names come from the AST, which over-approximates two ways: a model with an
    // Input/Output variant contributes its base name even when only the variant is ever annotated,
    // and `collectServices`/`collectTypes` walk every operation including the `internal` ones
    // `includeInternal: false` drops. Filtering through `uses` — the same gate every symbol above
    // goes through — keeps the import list to what the handlers actually reference, so generated
    // code does not trip `noUnusedLocals` in the consuming project.
    for (const svc of services.filter(uses)) {
        const modulePath = root.services?.[svc] ?? root.meta[svc] ?? deriveModulePath(svc, options.servicePathTemplate);
        body.push(`import { ${svc} } from '${escapeSingleQuoted(modulePath)}';`);
    }

    // A model's response serializer lives in its types file, so it is imported beside the model.
    const usedSerializers = [...(options.modelsWithSerializer ?? [])].filter(m => namesSerializer(generated, m)).map(serializeFnName);
    const usedTypes = [...types.filter(uses), ...usedSerializers];
    if (usedTypes.length > 0) {
        body.push(...generateTypeImports(usedTypes, root.file, options));
    }

    // luxon is needed for date/time/datetime (DateTime), duration (Duration) and interval (Interval);
    // the rendered Zod schemas and the service-result annotations both reference these classes.
    const luxonImports = ['DateTime', 'Duration', 'Interval'].filter(uses);
    if (luxonImports.length > 0) {
        body.push(`import { ${luxonImports.join(', ')} } from 'luxon';`);
    }

    // Same `uses` gate: `Decimal` appears in the `_ZodDecimal` helper and in service-result
    // annotations via `serverTsScalar`, and the helper text is folded into `generated` above.
    if (uses('Decimal')) {
        body.push(DECIMAL_IMPORT);
    }

    if (uses('parseAndValidate')) {
        body.push(`import { parseAndValidate } from '@maroonedsoftware/zod';`);
    }

    if (uses('bigIntReplacer')) {
        body.push(BIGINT_REPLACER_IMPORT);
    }

    if (uses('MultipartBody')) {
        body.push(`import { MultipartBody } from '@maroonedsoftware/multipart';`);
    }

    const allContent = [...body, ...(helpers.length ? ['', ...helpers] : []), ...lines].join('\n');
    const needsZod = /\bz\./.test(allContent);
    return (needsZod ? `import { z } from 'zod';\n` : '') + allContent;
}

// ─── Handler generation ────────────────────────────────────────────────────

function generateHandler(route: OpRouteNode, op: OpOperationNode, root: OpRootNode, options: ResolvedOpCodegenOptions): string[] {
    const lines: string[] = [];
    const file = root.file;
    const outPath = options.outPath;
    const modelsWithInput = options.modelsWithInput;
    const framework = options.framework;

    lines.push('/**');

    // JSDoc from description
    const desc = op.description ?? route.description;
    if (desc) {
        for (const l of escapeJsDocLines(desc)) lines.push(` * ${l}`);
    }
    // Source location comment
    lines.push(` * from ${sourceLink(basename(file), outPath, file)} \`${op.method.toUpperCase()} ${route.path}\``);

    // Security annotation (operation-level wins; falls back to route → file level)
    const effectiveSecurity = resolveSecurity(route, op, root);
    if (effectiveSecurity === SECURITY_NONE) {
        lines.push(` * anonymous access, no security required`);
    }

    // Modifier annotations
    const mods = resolveModifiers(route, op);
    if (mods.includes('internal')) lines.push(` * @internal`);
    if (mods.includes('deprecated')) lines.push(` * @deprecated`);

    lines.push('*/');

    const method = op.method;
    // The framework's placeholder syntax, from `{name}`, mapped to a valid identifier. Unlike a query
    // parameter or a header, a path placeholder's name never reaches the wire — the framework matches
    // by position — so renaming it is free, and it is what lets the params object be destructured.
    const path = route.path.replace(PATH_PARAM_RE_G, (_m, name: string) => framework.pathParam(toIdentifier(name)));
    const bodies = op.request?.bodies ?? [];
    const hasBody = bodies.length > 0;
    const isSingleMultipart = bodies.length === 1 && bodies[0]!.contentType === 'multipart/form-data';

    // Guards and body declaration for this route
    const guards: RouteMiddleware = {};
    const policy = policyGuard(framework, effectiveSecurity);
    if (policy) guards.policy = policy;
    if (hasBody) {
        // Deduped by exact MIME string, not by parser token: only Koa's adapter collapses these to
        // its own body-parser vocabulary, and it does so itself in `routeOpen`.
        guards.bodyContentTypes = Array.from(new Set(bodies.map(b => b.contentType)));
    }
    if (op.signature) {
        guards.signature = signatureGuard(framework, op.signature, op.signaturePolicy);
    }
    const stream = eventStreamResponse(op);
    if (stream) guards.stream = true;
    lines.push(framework.routeOpen(deriveRouterName(file, framework), method, path, guards));

    // Params / query / headers validation (request-side — use Input variants)
    const pathBindings = route.params?.kind === 'params' ? bindPathParams(route.params.nodes, framework.handlerLocals) : undefined;

    lines.push(
        ...generateParamValidation(
            route.params,
            'params',
            framework.request.params,
            route.paramsMode ?? 'strict',
            '',
            modelsWithInput,
            pathBindings,
            options.models,
        ),
    );
    lines.push(
        ...generateParamValidation(
            op.query,
            'query',
            framework.request.query,
            op.queryMode ?? 'strict',
            '',
            modelsWithInput,
            undefined,
            options.models,
        ),
    );
    lines.push(
        ...generateParamValidation(
            op.headers,
            'headers',
            framework.request.headers,
            op.headersMode ?? 'strip',
            '',
            modelsWithInput,
            undefined,
            options.models,
        ),
    );

    // Body validation (request-side — use Input variants)
    if (hasBody && op.request) {
        if (isSingleMultipart) {
            lines.push(`    const multipartBody = ${framework.request.parsedBody} as MultipartBody;`);
            lines.push('');
        } else if (bodies.length === 1) {
            lines.push(
                `    const body = await parseAndValidate(${framework.request.parsedBody}, ${renderInputType(bodies[0]!.bodyType, modelsWithInput, undefined, undefined, options.models)});`,
            );
            lines.push('');
        } else if (bodies.every(b => bodyTypesStructurallyEqual(b.bodyType, bodies[0]!.bodyType))) {
            // All declared MIMEs share the same body shape — single validation suffices
            lines.push(
                `    const body = await parseAndValidate(${framework.request.parsedBody}, ${renderInputType(bodies[0]!.bodyType, modelsWithInput, undefined, undefined, options.models)});`,
            );
            lines.push('');
        } else {
            // Different body types per MIME — dispatch on Content-Type
            // `typeof` takes a name, not a call, so a schema that is not already a named contract is
            // bound to a const first.
            const schemas = bodies.map((b, i) => {
                if (b.contentType === 'multipart/form-data') return undefined;
                const expr = renderInputType(b.bodyType, modelsWithInput, undefined, undefined, options.models);
                if (isValidIdentifier(expr)) return expr;
                lines.push(`    const ${bodySchemaLocal(i)} = ${expr};`);
                return bodySchemaLocal(i);
            });
            const annotation = schemas.map(schema => (schema === undefined ? 'MultipartBody' : `z.infer<typeof ${schema}>`)).join(' | ');
            lines.push(`    let body!: ${annotation};`);
            lines.push(`    switch (${framework.request.contentType}) {`);
            bodies.forEach((b, i) => {
                lines.push(`        case '${b.contentType}':`);
                if (schemas[i] === undefined) {
                    lines.push(`            body = ${framework.request.parsedBody} as MultipartBody;`);
                } else {
                    lines.push(`            body = await parseAndValidate(${framework.request.parsedBody}, ${schemas[i]});`);
                }
                lines.push(`            break;`);
            });
            lines.push(`    }`);
            lines.push('');
        }
    }

    // Service call. `emittedResponses` decides which of the declared statuses the service is
    // responsible for producing; the rest are documentation, or the thrown-error path.
    const emitted = emittedResponses(op);
    const serviceParts = inferService(op, route, file);
    const call = `await service.${serviceParts.methodName}(${buildArgs(route, op, pathBindings)})`;

    // Names a response wrapper after the service method it serializes the result of.
    const wrapperHint = `__serialize${upperFirst(serviceParts.methodName)}`;
    if (stream) {
        const args = buildArgs(route, op, pathBindings);
        const streamCall = `service.${serviceParts.methodName}(${args ? `${args}, ` : ''}events, lastEventId)`;
        lines.push(...generateStreamResult(stream.body, serviceParts.className, streamCall, `${wrapperHint}Event`, options));
    } else if (emitted.length > 1) {
        lines.push(...generateMultiStatusResult(emitted, serviceParts.className, call, wrapperHint, options));
    } else {
        lines.push(...generateSingleStatusResult(emitted[0], op, serviceParts.className, call, wrapperHint, options));
    }

    lines.push(...framework.routeClose());

    return lines;
}

/**
 * The service produces exactly one status (or none): the result is the body itself, or
 * `{ body, headers }` when the status declares headers, and the status code is a constant.
 *
 * A status declaring several mimes also gains a `contentType` the service picks, which is the
 * only thing here that can turn the response content type from a literal into an expression.
 */
function generateSingleStatusResult(
    resp: OpResponseNode | undefined,
    op: OpOperationNode,
    className: string,
    call: string,
    wrapperHint: string,
    options: ResolvedOpCodegenOptions,
): string[] {
    const framework = options.framework;
    const lines: string[] = [];
    const bodies = resp ? resp.bodies : [];
    const respHeaders = resp?.headers ?? [];
    const hasRespHeaders = respHeaders.length > 0;
    const headersAnnotation = hasRespHeaders ? renderHeadersAnnotation(respHeaders, options.modelsWithOutput) : '';

    let bodySchema: string | undefined;

    if (bodies.length === 1) {
        const { annotation, prelude } = formatTypeAnnotation(bodies[0]!.bodyType, options);
        if (prelude) lines.push(`    ${prelude}`);
        bodySchema = responseBodySchema(bodies[0]!.bodyType, options, prelude ? 'resultType' : undefined);
        lines.push(`    const service = ${framework.resolveService(className)};`);
        if (hasRespHeaders) {
            lines.push(`    const result: { body: ${annotation}; headers: ${headersAnnotation} } = ${call};`);
        } else {
            lines.push(`    const result: ${annotation} = ${call};`);
        }
    } else if (bodies.length > 1) {
        const rendered = renderResponseMembers(resp!, options, { includeStatus: false, varPrefix: 'result' });
        const { members, preludes } = rendered;
        bodySchema = rendered.bodySchema;
        for (const prelude of preludes) lines.push(`    ${prelude}`);
        lines.push(`    const service = ${framework.resolveService(className)};`);
        lines.push(`    const result: ${members.join(' | ')} = ${call};`);
    } else {
        lines.push(`    const service = ${framework.resolveService(className)};`);
        if (hasRespHeaders) {
            lines.push(`    const result: { headers: ${headersAnnotation} } = ${call};`);
        } else {
            lines.push(`    ${call};`);
        }
    }

    lines.push('');
    // 204 when the operation emits nothing. Falling back to the first *declared* status wrote an
    // error code on the success path, since a documentation-only block starts at a 4xx. 204 is
    // also what aligns the three generators: `observableResponses` excludes a bare `400:` too, so
    // the SDK already types such a method `Promise<void>` and `thrownResponses` puts the 400 in
    // `@throws`. A bodyless 204 success is exactly what `Promise<void>` means.
    lines.push(`    ${framework.response.status(String(resp?.statusCode ?? 204))}`);
    lines.push(...headerSetLines(respHeaders, '    ', framework));

    if (bodies.length === 1) {
        lines.push(`    ${framework.response.type(`'${bodies[0]!.contentType}'`)}`);
        const value = responseBodyExpr(hasRespHeaders ? 'result.body' : 'result', bodySchema);
        lines.push(...indent(sendBody(bodies, value, `${wrapperHint}${resp!.statusCode}`, options), '    '));
    } else if (bodies.length > 1) {
        lines.push(`    ${framework.response.type('result.contentType')}`);
        const value = responseBodyExpr('result.body', bodySchema);
        lines.push(...indent(sendBody(bodies, value, `${wrapperHint}${resp!.statusCode}`, options), '    '));
    } else {
        // Nothing to write, but a framework that ends a response by returning still needs a statement.
        lines.push(...indent(framework.response.send(undefined), '    '));
    }

    return lines;
}

/**
 * A streaming operation: the service is handed an `EventSink` in place of returning a body, and
 * `streamEvents` opens the Server-Sent Events response on its first use. Each event is written the
 * way a JSON body would be: through its response serializer when it holds a `date` or `time`, and
 * with `bigIntReplacer` when its type can carry a `bigint`. `validateResponses` does not apply, since
 * events are written as the service produces them rather than as one returned value.
 *
 * The status, content type and any declared response headers are the stream's own to write, so none
 * of the single-status writes appear here.
 */
function generateStreamResult(
    body: OpResponseBodyNode,
    className: string,
    call: string,
    wrapperName: string,
    options: ResolvedOpCodegenOptions,
): string[] {
    const framework = options.framework;
    const lines: string[] = [];
    const { annotation, prelude } = formatTypeAnnotation(body.bodyType, options, 'eventType');
    if (prelude) lines.push(`    ${prelude}`);

    const serializeOpts: SerializeCodegenOptions | undefined = options.modelsWithSerializer && {
        modelsWithSerializer: options.modelsWithSerializer,
        modelMap: options.models ?? new Map(),
        direction: 'response',
    };
    const wire = serializeOpts ? responseWireExpr(body.bodyType, 'event', wrapperName, serializeOpts, options.responseSerializers) : 'event';
    const bigint = typeReachesBigInt(body.bodyType, options.modelsWithBigInt);

    lines.push(`    const service = ${framework.resolveService(className)};`);
    lines.push(`    const lastEventId = ${framework.request.lastEventId};`);
    lines.push(`    await streamEvents<${annotation}>(`);
    lines.push(`        () => ${framework.response.openSse()},`);
    lines.push(`        event => JSON.stringify(${wire}${bigint ? ', bigIntReplacer' : ''}),`);
    lines.push(`        events => ${call},`);
    lines.push(`    );`);
    return lines;
}

/**
 * The service chooses between several statuses: the result is a union discriminated on
 * `status`, and the handler switches on it so each status writes only its own headers, mime
 * and body.
 */
function generateMultiStatusResult(
    emitted: OpResponseNode[],
    className: string,
    call: string,
    wrapperHint: string,
    options: ResolvedOpCodegenOptions,
): string[] {
    const framework = options.framework;
    const lines: string[] = [];
    const members: string[] = [];
    const preludes: string[] = [];

    const bodySchemas = new Map<number, string | undefined>();

    for (const resp of emitted) {
        const rendered = renderResponseMembers(resp, options, { includeStatus: true, varPrefix: `result${resp.statusCode}` });
        members.push(...rendered.members);
        preludes.push(...rendered.preludes);
        bodySchemas.set(resp.statusCode, rendered.bodySchema);
    }

    for (const prelude of preludes) lines.push(`    ${prelude}`);
    lines.push(`    const service = ${framework.resolveService(className)};`);
    lines.push(`    const result:`);
    for (const member of members) lines.push(`        | ${member}`);
    lines.push(`        = ${call};`);
    lines.push('');
    lines.push(`    ${framework.response.status('result.status')}`);
    lines.push(`    switch (result.status) {`);
    for (const resp of emitted) {
        lines.push(`        case ${resp.statusCode}:`);
        lines.push(...headerSetLines(resp.headers ?? [], '            ', framework));
        if (resp.bodies.length > 0) {
            lines.push(`            ${framework.response.type('result.contentType')}`);
            const value = responseBodyExpr('result.body', bodySchemas.get(resp.statusCode));
            lines.push(...indent(sendBody(resp.bodies, value, `${wrapperHint}${resp.statusCode}`, options), '            '));
        } else {
            lines.push(...indent(framework.response.send(undefined), '            '));
        }
        lines.push(...indent(framework.response.caseEnd(), '            '));
    }
    lines.push(`    }`);

    return lines;
}

/**
 * Render one status as the members of the service-result union — its `contentType`, `body` and
 * `headers`, plus `status` when the operation emits more than one.
 *
 * A status declaring several mimes collapses to a single member with a union of mime literals
 * when the bodies are structurally identical (`image/png` and `image/jpeg` both `binary`).
 * When they differ, it produces one member per mime so `contentType` and `body` stay correlated.
 */
function renderResponseMembers(
    resp: OpResponseNode,
    options: OpCodegenOptions,
    opts: { includeStatus: boolean; varPrefix: string },
): { members: string[]; preludes: string[]; bodySchema?: string } {
    const bodies = resp.bodies;
    const headers = resp.headers ?? [];
    const leading = opts.includeStatus ? [`status: ${resp.statusCode}`] : [];
    const trailing = headers.length > 0 ? [`headers: ${renderHeadersAnnotation(headers, options.modelsWithOutput)}`] : [];
    const preludes: string[] = [];

    if (bodies.length === 0) {
        return { members: [`{ ${[...leading, ...trailing].join('; ')} }`], preludes };
    }

    const uniform = bodies.every(b => bodyTypesStructurallyEqual(b.bodyType, bodies[0]!.bodyType));
    if (uniform) {
        const { annotation, prelude } = formatTypeAnnotation(bodies[0]!.bodyType, options, `${opts.varPrefix}Type`);
        if (prelude) preludes.push(prelude);
        const bodySchema = responseBodySchema(bodies[0]!.bodyType, options, prelude ? `${opts.varPrefix}Type` : undefined);
        const contentType = bodies.map(b => `'${b.contentType}'`).join(' | ');
        return {
            members: [`{ ${[...leading, `contentType: ${contentType}`, `body: ${annotation}`, ...trailing].join('; ')} }`],
            preludes,
            bodySchema,
        };
    }

    // One member per mime: `contentType` and `body` stay correlated, so validating would need a
    // second switch on `result.contentType` nested inside the status switch. Left unvalidated —
    // note the absent `bodySchema` in the return below.
    const members = bodies.map((b, i) => {
        const { annotation, prelude } = formatTypeAnnotation(b.bodyType, options, `${opts.varPrefix}Type${i}`);
        if (prelude) preludes.push(prelude);
        return `{ ${[...leading, `contentType: '${b.contentType}'`, `body: ${annotation}`, ...trailing].join('; ')} }`;
    });
    return { members, preludes };
}

function renderHeadersAnnotation(headers: OpResponseHeaderNode[], modelsWithOutput?: Set<string>): string {
    const fields = headers.map(
        h => `${quoteKey(headerNameToProperty(h.name))}${h.optional ? '?' : ''}: ${renderOutputTsType(h.type, modelsWithOutput, 'server')}`,
    );
    return `{ ${fields.join('; ')} }`;
}

/**
 * The terminal write for one status's body.
 *
 * Two things decide how a body is written, and both depend on the mime:
 * - A JSON body passes through its response serializer (see
 *   {@link OpCodegenOptions.modelsWithSerializer}) when it holds a `date` or `time`. Any other mime
 *   goes out as the service built it.
 * - A JSON body whose type can carry a `bigint` is written with
 *   {@link ServerFramework.response.sendBigIntJson}, the framework's plain `send` otherwise.
 *
 * A status declaring several mimes can mix these (a bigint model as `application/json` beside a
 * `text/csv` string, or a different body type per mime), and the service picks one per call. So the
 * mimes are grouped by the write they need, and more than one group branches on `result.contentType`,
 * which also narrows `result.body` to the type each serializer takes. The bigint groups are tested
 * first and the last group is the `else`.
 *
 * @param value The body expression, possibly `await parseAndValidate(...)`.
 * @param wrapperName What a wrapper for a body with no `serializeX` of its own is called.
 */
function sendBody(bodies: readonly OpResponseBodyNode[], value: string, wrapperName: string, options: ResolvedOpCodegenOptions): string[] {
    const { response } = options.framework;
    const uniform = bodies.every(b => bodyTypesStructurallyEqual(b.bodyType, bodies[0]!.bodyType));
    const serializeOpts: SerializeCodegenOptions | undefined = options.modelsWithSerializer && {
        modelsWithSerializer: options.modelsWithSerializer,
        modelMap: options.models ?? new Map(),
        direction: 'response',
    };

    const groups = new Map<string, { mimes: string[]; bigint: boolean; expr: string }>();
    bodies.forEach((b, i) => {
        const json = classifyContentType(b.contentType) === 'json';
        const bigint = json && typeReachesBigInt(b.bodyType, options.modelsWithBigInt);
        // Bodies of one type share a wrapper; one per mime otherwise, so no two can collide.
        const name = uniform ? wrapperName : `${wrapperName}_${i}`;
        const expr = json && serializeOpts ? responseWireExpr(b.bodyType, value, name, serializeOpts, options.responseSerializers) : value;
        const key = `${bigint}\u0000${expr}`;
        const group = groups.get(key) ?? { mimes: [], bigint, expr };
        if (!group.mimes.includes(b.contentType)) group.mimes.push(b.contentType);
        groups.set(key, group);
    });

    const write = (g: { bigint: boolean; expr: string }) => (g.bigint ? response.sendBigIntJson(g.expr) : response.send(g.expr));
    const ordered = [...groups.values()].sort((a, b) => Number(b.bigint) - Number(a.bigint));
    if (ordered.length === 1) return write(ordered[0]!);

    const test = (mimes: string[]) => mimes.map(mime => `result.contentType === '${mime}'`).join(' || ');
    const out: string[] = [];
    ordered.forEach((g, i) => {
        const open = i === 0 ? `if (${test(g.mimes)}) {` : i === ordered.length - 1 ? '} else {' : `} else if (${test(g.mimes)}) {`;
        out.push(open, ...indent(write(g), '    '));
    });
    out.push('}');
    return out;
}

/** `name` with its first character upper-cased. */
function upperFirst(name: string): string {
    return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * The text a response header's value is written as. A `date` or `time` is written in its contract
 * format, the one every SDK reads it back with, where `String()` would give luxon's full timestamp.
 */
function headerValueExpr(type: ContractTypeNode, accessor: string): string {
    const fmt = type.kind === 'scalar' ? temporalWireFormat(type) : undefined;
    return fmt !== undefined ? `${accessor}.toFormat('${escapeSingleQuoted(fmt)}')` : `String(${accessor})`;
}

/** Response-header writes for a status's declared headers, guarding the optional ones. */
function headerSetLines(headers: OpResponseHeaderNode[], pad: string, framework: ServerFramework): string[] {
    return headers.map(h => {
        const accessor = `result.headers[${JSON.stringify(headerNameToProperty(h.name))}]`;
        const write = framework.response.header(h.name, headerValueExpr(h.type, accessor));
        return h.optional ? `${pad}if (${accessor} !== undefined) ${write}` : `${pad}${write}`;
    });
}

/** Prefix each of a framework's statements with the handler indentation the caller is writing at. */
function indent(lines: string[], pad: string): string[] {
    return lines.map(line => `${pad}${line}`);
}

/**
 * Indent a whole block of route lines by one level, for a framework whose routes are written
 * inside the router's own function body (Fastify) rather than as top-level statements against it
 * (Koa). Unlike {@link indent}, a blank separator line is left bare rather than padded, so the
 * generated file has no trailing whitespace on its blank lines.
 */
function indentBlock(lines: string[], pad: string): string[] {
    return lines.map(line => (line === '' ? line : `${pad}${line}`));
}

// ─── Inference helpers ─────────────────────────────────────────────────────

/**
 * Resolve the service class and method a handler should delegate to.
 *
 * Uses the operation's explicit `service: Class.method` declaration when present; otherwise derives
 * the class from the contract file name (`ledger.categories.ck` → `LedgerCategoriesService`) and the
 * method from the HTTP verb and whether the path carries a parameter (`get` → `list` / `getById`).
 *
 * @param file Path of the `.ck` file the operation came from.
 */
export function inferService(op: OpOperationNode, route: OpRouteNode, file: string): { className: string; methodName: string } {
    // If explicitly declared: service: ServiceClass.methodName
    if (op.service) {
        const [cls = '', method] = op.service.split('.');
        return { className: cls, methodName: method ?? 'handle' };
    }

    // Infer from file name + method + path
    const baseName = deriveBaseName(file); // e.g. "ledger.categories" -> "LedgerCategories"
    const className = `${baseName}Service`;
    const methodName = inferMethodName(op.method, route.path);
    return { className, methodName };
}

function inferMethodName(method: string, path: string): string {
    const hasParam = path.includes('{');
    switch (method) {
        case 'get':
            return hasParam ? 'getById' : 'list';
        case 'post':
            return 'create';
        case 'put':
            return 'replace';
        case 'patch':
            return 'update';
        case 'delete':
            return 'delete';
        default:
            return 'handle';
    }
}

/**
 * Build the comma-separated argument list passed to the service method in a generated handler.
 *
 * Order is params, body, query, headers. Inline path params are spread as individual identifiers;
 * a referenced/compound params type is passed as a single `params` object. A lone
 * `multipart/form-data` request body is passed as `multipartBody` rather than `body`.
 *
 * @returns The rendered argument list, or an empty string when the method takes no arguments.
 */
export function buildArgs(route: OpRouteNode, op: OpOperationNode, bindings?: Map<string, string>): string {
    const args: string[] = [];
    // Path params: spread individually (inline) or pass 'params' object (type-ref/ContractTypeNode)
    if (route.params) {
        if (route.params.kind === 'params') {
            // `bindings` carries any rename the handler needed. Each caller computes its own, since a
            // router handler and an MCP tool handler bind different locals.
            args.push(...route.params.nodes.map(p => bindings?.get(p.name) ?? toIdentifier(p.name)));
        } else {
            args.push('params');
        }
    }
    // Body
    if (op.request && op.request.bodies.length > 0) {
        const bodies = op.request.bodies;
        const isSingleMultipart = bodies.length === 1 && bodies[0]!.contentType === 'multipart/form-data';
        args.push(isSingleMultipart ? 'multipartBody' : 'body');
    }
    // Query
    if (op.query) args.push('query');
    // Headers
    if (op.headers) args.push('headers');
    return args.join(', ');
}

/**
 * Map a `.ck` scalar to the TypeScript type a server handler sees, i.e. `z.infer` of the schema
 * `renderType` emits for that scalar. This is deliberately NOT `renderTsScalar` from ts-render:
 * that one describes the wire/SDK view (`binary` → `Blob`, dates → `string`), while the router
 * runs on Node against the parsed Zod output (`binary` → `Buffer`, dates → luxon `DateTime`).
 */
function serverTsScalar(name: ScalarTypeNode['name']): string {
    switch (name) {
        case 'string':
        case 'email':
        case 'url':
        case 'uuid':
            return 'string';
        case 'number':
        case 'int':
            return 'number';
        case 'bigint':
            return 'bigint';
        case 'decimal':
            // Unlike the date scalars, this matches `renderTsScalar`'s wire view — `_ZodDecimal`
            // has no output transform, so `z.infer` is a `Decimal` on both sides.
            return 'Decimal';
        case 'boolean':
            return 'boolean';
        case 'date':
        case 'time':
        case 'datetime':
            return 'DateTime';
        case 'duration':
            return 'Duration';
        case 'interval':
            // _ZodInterval transforms to an ISO string, so the inferred output type is string.
            return 'string';
        case 'binary':
            return 'Buffer';
        case 'json':
            return '_JsonValue';
        case 'object':
            return 'Record<string, unknown>';
        case 'null':
            return 'null';
        case 'unknown':
            return 'unknown';
        default: {
            const _exhaustive: never = name;
            throw new Error(`plugin-typescript: unmapped scalar '${String(_exhaustive)}' — add a case`);
        }
    }
}

/**
 * @param varName Name for the extracted schema variable. Distinct per status and per mime when
 *   an operation emits several, so two complex bodies in one handler cannot collide.
 */
function formatTypeAnnotation(
    bodyType: ContractTypeNode,
    options: Pick<OpCodegenOptions, 'modelsWithOutput' | 'models'>,
    varName = 'resultType',
): { annotation: string; prelude?: string } {
    if (bodyType.kind === 'array') {
        const inner = formatTypeAnnotation(bodyType.item, options, varName);
        return { annotation: `${inner.annotation}[]`, prelude: inner.prelude };
    }
    if (bodyType.kind === 'ref') {
        const name = options.modelsWithOutput?.has(bodyType.name) ? `${bodyType.name}Output` : bodyType.name;
        return { annotation: name };
    }
    if (bodyType.kind === 'scalar') return { annotation: serverTsScalar(bodyType.name) };
    // For complex types, extract schema into a variable so the result line stays readable
    const schema = renderType(bodyType, undefined, undefined, options.models);
    return {
        annotation: `z.infer<typeof ${varName}>`,
        prelude: `const ${varName} = ${schema};`,
    };
}

/**
 * Whether a response body can be soundly re-parsed through the schema `renderType` emits for it.
 *
 * False for anything transitively touching a model with a `format(...)` key transform — the service
 * returns the post-transform value while the schema expects the pre-transform one — and for an
 * intersection outside `renderIntersection`'s `.extend()` fast path, where `.and()` of two strict
 * objects rejects every value because each side sees the other's keys as unrecognized.
 */
function isRevalidatable(type: ContractTypeNode, modelsWithOutput?: Set<string>, modelsWithTransform?: Set<string>): boolean {
    const rec = (t: ContractTypeNode): boolean => isRevalidatable(t, modelsWithOutput, modelsWithTransform);
    switch (type.kind) {
        case 'ref':
            return !modelsWithOutput?.has(type.name) && !modelsWithTransform?.has(type.name);
        case 'array':
            return rec(type.item);
        case 'tuple':
            return type.items.every(rec);
        case 'record':
            return rec(type.key) && rec(type.value);
        case 'intersection': {
            // Mirrors renderIntersection: a lone member renders as itself, `ref & (ref|object)*`
            // renders as an `.extend()` chain, and anything else falls back to `.and()`.
            const [first, ...rest] = type.members;
            if (!first) return true;
            if (rest.length === 0) return rec(first);
            return isExtendChain(type) && type.members.every(rec);
        }
        case 'union':
        case 'discriminatedUnion':
            return type.members.every(rec);
        case 'inlineObject':
            return type.fields.every(f => rec(f.type));
        case 'lazy':
            return rec(type.inner);
        default:
            // scalar, enum, literal — identity or idempotent under re-parse
            return true;
    }
}

/**
 * The runtime schema a handler validates a response body against, or `undefined` when the body
 * cannot be soundly re-parsed and validation must be skipped.
 *
 * @param preludeVar The schema const {@link formatTypeAnnotation} already emitted for this body
 *   (complex types only — `undefined` when it returned no prelude). Reusing it keeps a large object
 *   literal from appearing twice in the same handler.
 */
function responseBodySchema(bodyType: ContractTypeNode, options: OpCodegenOptions, preludeVar: string | undefined): string | undefined {
    if (!options.validateResponses) return undefined;
    if (!isRevalidatable(bodyType, options.modelsWithOutput, options.modelsWithTransform)) return undefined;
    return preludeVar ?? renderType(bodyType, undefined, undefined, options.models);
}

/**
 * The right-hand side of a response body write: the raw result expression, or a
 * `parseAndValidate` of it. The `500` is deliberate — a service returning a shape its own contract
 * rejects is a server fault, not a client one, and `@maroonedsoftware/zod` routes the field-level
 * detail to `internalDetails` (log-only) rather than the response body at 5xx.
 */
function responseBodyExpr(value: string, schema: string | undefined): string {
    return schema ? `await parseAndValidate(${value}, ${schema}, 500)` : value;
}

function generateParamValidation(
    source: ParamSource | undefined,
    kind: ParamKind,
    sourceExpr: string,
    mode: ObjectMode,
    suffix = '',
    modelsWithInput?: Set<string>,
    bindings?: Map<string, string>,
    models?: Map<string, ModelNode>,
): string[] {
    if (!source) return [];
    const lines: string[] = [];
    const isQuery = kind === 'query';
    // Path params are destructured and spread into the service call; query and headers pass as
    // whole objects. The variable the block declares is named after the kind either way.
    const isPathParams = kind === 'params';
    // What the block validates: the framework's own object, except that a header declared with a
    // name that is not lowercase has to be read from the lowercase key the server delivers it under.
    const input = kind === 'headers' ? headerSource(sourceExpr, declaredHeaderNames(source, models, modelsWithInput)) : sourceExpr;
    if (source.kind === 'ref' || source.kind === 'type') {
        // A model reference or a type expression, validated under the block's mode, which the
        // renderer places: on the schema, or inside a `format()` model's pipe. A query goes through
        // renderQueryType, which re-wraps a model's array fields with the split an inline query
        // array gets; the model's own schema is shared with request bodies and has none.
        const node: ContractTypeNode = source.kind === 'ref' ? { kind: 'ref', name: source.name } : source.node;
        const schema = isQuery
            ? renderQueryType(node, modelsWithInput, undefined, models, mode)
            : renderInputType(node, modelsWithInput, undefined, undefined, models, mode);
        lines.push(...validationCall(kind, input, schema));
        lines.push('');
    } else if (source.kind === 'params') {
        // Inline param declarations — wrap with the appropriate z.*Object constructor
        if (source.nodes.length > 0) {
            const bind = (name: string) => (isPathParams ? toIdentifier(name) : name);
            // A path param whose binding was renamed is destructured under an alias, so the key the
            // framework supplies stays the declared one while the local is collision-free.
            const lhs = isPathParams
                ? `{ ${source.nodes
                      .map(p => {
                          const wire = bind(p.name);
                          const local = bindings?.get(p.name) ?? wire;
                          return wire === local ? wire : `${wire}: ${local}`;
                      })
                      .join(', ')} }`
                : kind;
            lines.push(`    const ${lhs} = await parseAndValidate(`);
            lines.push(`        ${input},`);
            lines.push(`        ${modeToWrapper(mode)}({`);
            for (const param of source.nodes) {
                // For path params the key must match the name in the route pattern above, which
                // is what the framework keys its params object by. For query and headers it is the
                // wire name, quoted when that is not an identifier — those the client actually sends.
                const bound = bind(param.name);
                const key = isValidIdentifier(bound) ? bound : `'${bound}'`;
                // Delegating to renderQueryType rather than hand-rolling the array preprocess here:
                // it is the same rule, and a second copy is a second thing to keep in sync. The
                // modifier chain then comes from the shared helper, so an inline param means the
                // same thing to the router as a model field does.
                const base = isQuery
                    ? renderQueryType(param.type, modelsWithInput, undefined, models)
                    : renderInputType(param.type, modelsWithInput, undefined, undefined, models);
                lines.push(`            ${key}: ${applyFieldModifiers(base, param)},`);
            }
            lines.push(`        })${suffix},`);
            lines.push(`    );`);
            lines.push('');
        }
    }
    return lines;
}

/**
 * The names a headers block declares, as its schema keys them: a model's and a type expression's
 * are the keys of its object ({@link typeKeys}), which for a `format()` model are the recased ones
 * (`tenant_id`, `TenantId`). A model's come from `models`, so there are none without it.
 */
function declaredHeaderNames(source: ParamSource, models?: Map<string, ModelNode>, modelsWithInput?: Set<string>): string[] {
    switch (source.kind) {
        case 'params':
            return source.nodes.map(n => n.name);
        case 'ref':
            return models ? typeKeys({ kind: 'ref', name: source.name }, models, modelsWithInput) : [];
        case 'type':
            return typeKeys(source.node, models ?? new Map(), modelsWithInput);
    }
}

/**
 * The request's headers, with each declared name that is not lowercase copied over from its
 * lowercase key: `{ ...ctx.headers, xTenant: ctx.headers['xtenant'] }`. Node lowercases every
 * incoming header name, so a schema keyed `xTenant` would otherwise never find it, whatever the
 * client sent. The spread keeps every other header for a block that passes them on. Returns
 * `sourceExpr` itself when every name is already lowercase.
 */
function headerSource(sourceExpr: string, names: readonly string[]): string {
    const cased = [...new Set(names.filter(n => n !== n.toLowerCase()))];
    if (cased.length === 0) return sourceExpr;
    const copies = cased.map(n => `${quoteKey(n)}: ${sourceExpr}['${escapeSingleQuoted(n.toLowerCase())}']`);
    return `{ ...${sourceExpr}, ${copies.join(', ')} }`;
}

/**
 * `const <kind> = await parseAndValidate(<source>, <schema>);` on one line, or with each argument on
 * its own line when the schema spans several or the source is a remapped header object, indented to
 * sit inside the call.
 *
 * One array element per output line, never a string with a newline in it: a framework whose routes
 * sit inside the router's function body (Fastify) indents the handler element by element.
 */
function validationCall(kind: ParamKind, sourceExpr: string, schema: string): string[] {
    const schemaLines = schema.split('\n');
    if (schemaLines.length === 1 && !sourceExpr.startsWith('{')) return [`    const ${kind} = await parseAndValidate(${sourceExpr}, ${schema});`];
    schemaLines[schemaLines.length - 1] += ',';
    return [`    const ${kind} = await parseAndValidate(`, `        ${sourceExpr},`, ...schemaLines.map(l => `        ${l}`), `    );`];
}

// ─── Type import resolution ────────────────────────────────────────────────

/**
 * Generate per-file type import statements.
 * When modelOutPaths is available, groups types by their actual output file
 * and computes correct relative paths. Falls back to the template-based
 * single-import approach for types not found in the map.
 */
function generateTypeImports(types: string[], opFile: string, options: OpCodegenOptions): string[] {
    const lines: string[] = [];
    const { modelOutPaths, outPath } = options;

    if (modelOutPaths && outPath) {
        // Group types by their output file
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

        // Emit one import per source file with a relative path
        const fromDir = dirname(outPath);
        for (const [typeOutPath, names] of byFile) {
            let rel = relative(fromDir, typeOutPath);
            rel = rel.replace(/\.ts$/, '.js');
            if (!rel.startsWith('.')) rel = './' + rel;
            lines.push(`import { ${names.sort().join(', ')} } from '${rel}';`);
        }

        // Fallback for types not in the map
        for (const type of unresolved) {
            const moduleName = pascalToDotCase(type);
            lines.push(`import { ${type} } from './${moduleName}.js';`);
        }
    } else {
        // No resolution context — fall back to template-based single import
        const typeImport = deriveTypeImportPath(opFile, options.typeImportPathTemplate);
        lines.push(`import { ${types.join(', ')} } from '${typeImport}';`);
    }

    return lines;
}

// ─── Collection helpers ────────────────────────────────────────────────────

function collectTypes(root: OpRootNode, modelsWithInput?: Set<string>, modelsWithOutput?: Set<string>): string[] {
    const types = new Set<string>();
    for (const route of root.routes) {
        collectParamSourceRefs(route.params, types);
        collectParamSourceInputRefs(route.params, types, modelsWithInput);
        for (const op of route.operations) {
            if (op.request) {
                for (const body of op.request.bodies) {
                    collectTypeNodeRefs(body.bodyType, types);
                    collectInputTypeNodeRefs(body.bodyType, types, modelsWithInput);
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
            collectParamSourceRefs(op.headers, types);
            collectParamSourceInputRefs(op.headers, types, modelsWithInput);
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
        case 'tuple':
            type.items.forEach(t => collectOutputTypeNodeRefs(t, out, modelsWithOutput));
            break;
        case 'record':
            collectOutputTypeNodeRefs(type.key, out, modelsWithOutput);
            collectOutputTypeNodeRefs(type.value, out, modelsWithOutput);
            break;
        case 'union':
            type.members.forEach(t => collectOutputTypeNodeRefs(t, out, modelsWithOutput));
            break;
        case 'discriminatedUnion':
            type.members.forEach(t => collectOutputTypeNodeRefs(t, out, modelsWithOutput));
            break;
        case 'intersection':
            type.members.forEach(t => collectOutputTypeNodeRefs(t, out, modelsWithOutput));
            break;
        case 'lazy':
            collectOutputTypeNodeRefs(type.inner, out, modelsWithOutput);
            break;
        case 'inlineObject':
            type.fields.forEach(f => collectOutputTypeNodeRefs(f.type, out, modelsWithOutput));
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

/** Collect Input variant refs for request-side ParamSource types. */
function collectParamSourceInputRefs(source: ParamSource | undefined, out: Set<string>, modelsWithInput?: Set<string>): void {
    if (!source || !modelsWithInput) return;
    if (source.kind === 'ref') {
        if (modelsWithInput.has(source.name)) out.add(`${source.name}Input`);
    } else if (source.kind === 'type') {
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
        case 'tuple':
            type.items.forEach(t => collectInputTypeNodeRefs(t, out, modelsWithInput));
            break;
        case 'record':
            collectInputTypeNodeRefs(type.key, out, modelsWithInput);
            collectInputTypeNodeRefs(type.value, out, modelsWithInput);
            break;
        case 'union':
            type.members.forEach(t => collectInputTypeNodeRefs(t, out, modelsWithInput));
            break;
        case 'discriminatedUnion':
            type.members.forEach(t => collectInputTypeNodeRefs(t, out, modelsWithInput));
            break;
        case 'intersection':
            type.members.forEach(t => collectInputTypeNodeRefs(t, out, modelsWithInput));
            break;
        case 'lazy':
            collectInputTypeNodeRefs(type.inner, out, modelsWithInput);
            break;
        case 'inlineObject':
            type.fields.forEach(f => collectInputTypeNodeRefs(f.type, out, modelsWithInput));
            break;
    }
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

function collectServices(root: OpRootNode): string[] {
    const services = new Set<string>();
    const inferredService = `${deriveBaseName(root.file)}Service`;

    for (const route of root.routes) {
        for (const op of route.operations) {
            if (op.service) {
                services.add(op.service.split('.')[0] ?? op.service);
            } else {
                services.add(inferredService);
            }
        }
    }
    return [...services].sort();
}

function isValidIdentifier(name: string): boolean {
    return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name);
}

// ─── Naming conventions ────────────────────────────────────────────────────

/**
 * Derive the PascalCase base name used for router, service, and type names from a contract file path.
 *
 * Strips directories and the `.op`/`.ck` extension, then PascalCases each dot-separated segment
 * (`contracts/ledger.categories.ck` → `LedgerCategories`). Falls back to `Resource` for an empty path.
 */
export function deriveBaseName(file: string): string {
    const base =
        file
            .split('/')
            .pop()
            ?.replace(/\.(op|ck)$/, '') ?? 'Resource';
    // ledger.categories -> LedgerCategories
    return base
        .split('.')
        .map(s => s.charAt(0).toUpperCase() + s.slice(1))
        .join('');
}

function deriveRouterName(file: string, framework: ServerFramework): string {
    return framework.routerName(deriveBaseName(file));
}

/**
 * Resolve the import specifier for a service class.
 *
 * Drops the trailing `Service` suffix and kebab-cases the remainder, then applies `template` if given
 * (`{name}` → `Ledger`, `{kebab}` → `ledger`). Without a template, defaults to
 * `#modules/<kebab>/<kebab>.service.js`.
 *
 * @param template Optional `servicePathTemplate` from the plugin config.
 */
export function deriveModulePath(serviceName: string, template?: string): string {
    // LedgerService -> #modules/ledger/ledger.service.js
    const base = serviceName.replace(/Service$/, '');
    const kebab = base.replace(/([A-Z])/g, m => `-${m.toLowerCase()}`).replace(/^-/, '');
    if (template) {
        return template.replace(/\{name\}/g, base).replace(/\{kebab\}/g, kebab);
    }
    return `#modules/${kebab}/${kebab}.service.js`;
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
