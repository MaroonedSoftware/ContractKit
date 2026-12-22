import type {
    OpRootNode,
    OpRouteNode,
    OpOperationNode,
    OpResponseNode,
    OpResponseBodyNode,
    OpResponseHeaderNode,
    ContractTypeNode,
    ParamSource,
} from '@contractkit/core';
import { resolveModifiers, classifyContentType, observableResponses } from '@contractkit/core';
import {
    escapePythonKeyword,
    renderPyType,
    toPythonFieldName,
    SCALARS_MODULE,
    ENUMS_MODULE,
    enumUnionShape,
    isEnumMember,
} from './codegen-models.js';
import type { EnumAliases } from './codegen-models.js';

// ─── Response shape ────────────────────────────────────────────────────────

/**
 * How a method reports what came back, mirroring the TypeScript SDK.
 *
 * `simple` is the overwhelmingly common case and generates exactly what it always has: the body
 * itself, or a `(data, headers)` tuple. The other two exist because the caller cannot otherwise
 * know which status or which mime it received.
 */
type PyResponseShape =
    | { kind: 'simple'; resp?: OpResponseNode }
    | { kind: 'multiMime'; resp: OpResponseNode }
    | { kind: 'multiStatus'; responses: OpResponseNode[] };

/**
 * The name of a response-headers TypedDict: `<Method><Status>Headers` when the status is part of
 * the value, otherwise `<Method>Headers`.
 *
 * The request-headers TypedDict claims `<Method>Headers` first, since it is the one a caller builds
 * by name, so an operation that declares both gets `<Method>ResponseHeaders` for its response side.
 * Python does not reject a second definition of one name: the later one silently replaced the
 * earlier, typing the returned headers as the request's.
 */
function headersClassName(op: OpOperationNode, methodBase: string, statusCode?: number): string {
    if (statusCode !== undefined) return `${methodBase}${statusCode}Headers`;
    return declaresRequestHeadersDict(op) ? `${methodBase}ResponseHeaders` : `${methodBase}Headers`;
}

/** Whether the operation's `headers:` block gets a generated `<Method>Headers` TypedDict. */
function declaresRequestHeadersDict(op: OpOperationNode): boolean {
    return op.headers?.kind === 'params' && op.headers.nodes.length > 0;
}

function responseClassName(methodBase: string, statusCode?: number): string {
    return statusCode === undefined ? `${methodBase}Response` : `${methodBase}${statusCode}Response`;
}

/** The Python type of one response body — non-JSON mimes ignore the schema, as elsewhere. */
function pyBodyType(body: OpResponseBodyNode, modelsWithInput?: Set<string>, enums?: EnumAliases): string {
    const category = classifyContentType(body.contentType);
    // Read whole, as text: the Python SDK does not stream (the plugin warns on these operations).
    if (category === 'text' || category === 'event-stream') return 'str';
    if (category === 'binary') return 'bytes';
    return renderPyType(body.bodyType, modelsWithInput, false, enums);
}

function pyDataAnnotation(bodies: OpResponseBodyNode[], modelsWithInput?: Set<string>, enums?: EnumAliases): string {
    const types = [...new Set(bodies.map(b => pyBodyType(b, modelsWithInput, enums)))];
    return types.join(' | ');
}

function pyContentTypeAnnotation(bodies: OpResponseBodyNode[]): string {
    return `Literal[${bodies.map(b => JSON.stringify(b.contentType)).join(', ')}]`;
}

/**
 * Whether the method returns a text or binary body as it arrived. `_fetch` returns `Any`, so the
 * method casts it to `str` or `bytes`: returning the bare value from a method annotated `-> str`
 * is an error under `mypy --strict`.
 */
function returnsRawBody(op: OpOperationNode): boolean {
    const shape = responseShape(op);
    const body = shape.kind === 'simple' ? shape.resp?.bodies[0] : undefined;
    if (!body) return false;
    const category = classifyContentType(body.contentType);
    return category === 'text' || category === 'event-stream' || category === 'binary';
}

function responseShape(op: OpOperationNode): PyResponseShape {
    const observable = observableResponses(op);
    if (observable.length > 1) return { kind: 'multiStatus', responses: observable };
    const resp = observable[0];
    if (resp && resp.bodies.length > 1) return { kind: 'multiMime', resp };
    return { kind: 'simple', resp };
}

// ─── Public entry point ────────────────────────────────────────────────────

export interface ClientCodegenOptions {
    /** Map from model name → Python module path (e.g. "._models_payments") */
    modelModulePaths?: Map<string, string>;
    /** Current client's module name (e.g. "_client_payments") — used to avoid self-imports */
    currentModule?: string;
    /** Set of model names that have Input variants */
    modelsWithInput?: Set<string>;
    /**
     * Contracts emitted as a type alias rather than a Pydantic class (see `computeTypeAliases`).
     * They have no `model_validate` or `model_dump`, so a body of one goes through a
     * `TypeAdapter` instead. Any other capitalised ref is taken to be a model class.
     */
    typeAliases?: Set<string>;
    /** Every enum contract's wire values, by name (see `computeEnumAliases`). */
    enums?: EnumAliases;
    /**
     * Whether to emit client methods for operations marked `internal`. Defaults to `false` —
     * internal ops are omitted so consumers don't pick them up. Set to `true` for an
     * internal-use SDK that should expose them.
     */
    includeInternal?: boolean;
}

/**
 * Returns true if the root contains at least one operation eligible for client emission.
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
 * Generate a Pydantic/httpx async Python client class from an OpRootNode.
 */
export function generatePythonClient(root: OpRootNode, opts: ClientCodegenOptions = {}): string {
    const clientClassName = deriveClientClassName(root.file);
    const { modelsWithInput, typeAliases, enums } = opts;
    const includeInternal = opts.includeInternal ?? false;

    // Collect all model types referenced in public ops
    const referencedModels = collectReferencedModels(root, modelsWithInput, includeInternal, enums);

    const lines: string[] = [];
    lines.push('# Auto-generated by contractkit-plugin-python-sdk. Do not edit manually.');
    lines.push('from __future__ import annotations');
    lines.push('');

    // Collect public ops once — used both for TypedDict emission and method generation.
    const publicOps: Array<{ route: OpRouteNode; op: OpOperationNode }> = [];
    for (const route of root.routes) {
        for (const op of route.operations) {
            if (!includeInternal && resolveModifiers(route, op).includes('internal')) continue;
            publicOps.push({ route, op });
        }
    }

    // stdlib imports. Every name a rendered type can use, not just the ones annotations happen to
    // need: annotations are lazy under `from __future__ import annotations`, but a functional
    // `TypedDict` evaluates its value types when the module is imported.
    const needsDatetime = referencedModels.has('__datetime__');
    const needsDate = referencedModels.has('__date__');
    const needsTime = referencedModels.has('__time__');
    const needsTimedelta = referencedModels.has('__timedelta__');
    const needsDecimal = referencedModels.has('__decimal__');
    const needsUUID = referencedModels.has('__uuid__');
    const needsAny = referencedModels.has('__any__');
    // An enum is `Annotated[..., ReadsUnknown]`, which needs `Annotated` but not pydantic's `Field`.
    const needsUnknown = referencedModels.has('__unknown__');
    const needsAnnotated = referencedModels.has('__annotated__') || needsUnknown;

    if (needsDatetime || needsDate || needsTime || needsTimedelta) {
        const dtParts: string[] = [];
        if (needsDate) dtParts.push('date');
        if (needsDatetime) dtParts.push('datetime');
        if (needsTime) dtParts.push('time');
        if (needsTimedelta) dtParts.push('timedelta');
        lines.push(`from datetime import ${dtParts.join(', ')}`);
    }
    if (needsUUID) lines.push('from uuid import UUID');
    // Path params are percent-encoded, so `quote` is needed wherever a route interpolates one, and
    // `_path_text` to write each value in its wire form first.
    const hasPathParams = publicOps.some(({ route }) => /\{[a-zA-Z_$][a-zA-Z0-9_$.-]*\}/.test(route.path));
    if (hasPathParams) {
        lines.push('from urllib.parse import quote');
    }

    const opShapes = new Map<OpOperationNode, PyResponseShape>(publicOps.map(({ op }) => [op, responseShape(op)]));
    const opsWithRespHeaders = publicOps.filter(({ op }) => {
        const shape = opShapes.get(op)!;
        if (shape.kind === 'multiStatus') return shape.responses.some(r => (r.headers?.length ?? 0) > 0);
        return (shape.resp?.headers?.length ?? 0) > 0;
    });
    const opsWithResponseDict = publicOps.filter(({ op }) => opShapes.get(op)!.kind !== 'simple');
    /** Inline `query:`/`headers:` blocks, each of which gets a request-side TypedDict. */
    const inlineRequestDicts = publicOps
        .flatMap(({ op }) => [op.query, op.headers])
        .filter((src): src is Extract<ParamSource, { kind: 'params' }> => src?.kind === 'params' && src.nodes.length > 0);
    const needsTypedDict = opsWithRespHeaders.length > 0 || opsWithResponseDict.length > 0 || inlineRequestDicts.length > 0;
    const needsLiteral = opsWithResponseDict.length > 0 || referencedModels.has('__literal__');
    // `NotRequired` needs Python 3.11; only a request dict with an optional field pulls it in.
    const needsNotRequired = inlineRequestDicts.some(src => src.nodes.some(p => Boolean(p.optional) || p.default !== undefined));

    const needsCast = publicOps.some(({ op }) => returnsRawBody(op));

    if (needsAnnotated || needsAny || needsLiteral || needsTypedDict || needsCast) {
        const typingImports: string[] = [];
        if (needsAnnotated) typingImports.push('Annotated');
        if (needsAny) typingImports.push('Any');
        if (needsLiteral) typingImports.push('Literal');
        if (needsNotRequired) typingImports.push('NotRequired');
        if (needsTypedDict) typingImports.push('TypedDict');
        if (needsCast) typingImports.push('cast');
        lines.push(`from typing import ${typingImports.join(', ')}`);
    }
    // Module-level TypeAdapters, built once at import rather than on every call: one for each
    // request body that is neither a single model nor sent raw, and one for each JSON response
    // type that is not a single model. Each method's come in the order it declares them.
    const adapters: { name: string; type: string }[] = [];
    const responseAdapterNames = new Map<OpResponseBodyNode, string>();
    for (const { route, op } of publicOps) {
        const bodyName = bodyAdapterName(route, op, typeAliases);
        if (bodyName) adapters.push({ name: bodyName, type: renderInputPyType(op.request!.bodies[0]!.bodyType, modelsWithInput, enums) });
        for (const { body, name, type } of responseAdapters(route, op, opShapes.get(op)!, modelsWithInput, typeAliases, enums)) {
            responseAdapterNames.set(body, name);
            if (!adapters.some(a => a.name === name)) adapters.push({ name, type });
        }
    }

    const pydanticImports: string[] = [];
    // A discriminated union renders as `Annotated[A | B, Field(discriminator=...)]`.
    if (referencedModels.has('__annotated__')) pydanticImports.push('Field');
    if (adapters.length > 0) pydanticImports.push('TypeAdapter');
    if (pydanticImports.length > 0) lines.push(`from pydantic import ${pydanticImports.join(', ')}`);
    lines.push(`from ._base_client import BaseClient, SdkError${hasPathParams ? ', _path_text' : ''}  # noqa: F401`);
    const scalarImports = [...(referencedModels.has('__bigint__') ? ['BigInt'] : []), ...(needsDecimal ? ['ExactDecimal'] : [])];
    if (scalarImports.length > 0) lines.push(`from ${SCALARS_MODULE} import ${scalarImports.join(', ')}`);
    if (needsUnknown) lines.push(`from ${ENUMS_MODULE} import ReadsUnknown, UnknownValue`);

    // Model imports grouped by module
    const modelImportsByModule = new Map<string, Set<string>>();
    for (const name of referencedModels) {
        if (name.startsWith('__')) continue; // sentinel keys
        const modulePath = opts.modelModulePaths?.get(name);
        if (modulePath) {
            let s = modelImportsByModule.get(modulePath);
            if (!s) {
                s = new Set();
                modelImportsByModule.set(modulePath, s);
            }
            s.add(name);
        }
    }
    for (const [mod, names] of [...modelImportsByModule].sort((a, b) => a[0].localeCompare(b[0]))) {
        const sorted = [...names].sort().join(', ');
        lines.push(`from ${mod} import ${sorted}`);
    }

    // Per-method response-header TypedDicts. Multi-status methods get one per status, since
    // each status declares its own headers.
    for (const { route, op } of opsWithRespHeaders) {
        const shape = opShapes.get(op)!;
        const base = snakeToPascal(deriveMethodName(op, route));
        const targets =
            shape.kind === 'multiStatus'
                ? shape.responses.filter(r => (r.headers?.length ?? 0) > 0).map(r => ({ name: headersClassName(op, base, r.statusCode), resp: r }))
                : [{ name: headersClassName(op, base), resp: shape.resp! }];
        for (const { name, resp } of targets) {
            lines.push('');
            lines.push('');
            lines.push(`class ${name}(TypedDict, total=False):`);
            const where = `${op.method.toUpperCase()} ${route.path}`;
            for (const h of resp.headers!) {
                const pyName = toPythonFieldName(h.name);
                const tag = h.optional ? 'optional' : 'required';
                lines.push(`    ${pyName}: ${pyHeaderReader(h, where).type}  # ${h.name} (${tag})`);
            }
        }
    }

    // Per-method request TypedDicts for inline `query:` and `headers:` blocks. A bare `dict`
    // told a type checker nothing about what the request accepts, while the router has always
    // validated these fields — so a typo in a key was a runtime 400 with nothing to catch it.
    //
    // The dict goes to httpx as-is, so its keys are the names on the wire. That rules out the
    // class syntax, whose keys have to be identifiers: `api-key` cannot be one and `from` is a
    // keyword. Snake-casing them instead typed the dict to send `api_key`, which the server
    // reads as a different header, and `page_size`, which a strict query schema rejects.
    for (const { route, op } of publicOps) {
        const base = snakeToPascal(deriveMethodName(op, route));
        for (const { source, suffix } of [
            { source: op.query, suffix: 'Query' },
            { source: op.headers, suffix: 'Headers' },
        ]) {
            if (source?.kind !== 'params' || source.nodes.length === 0) continue;
            const name = `${base}${suffix}`;
            lines.push('');
            lines.push('');
            lines.push(`${name} = TypedDict(${JSON.stringify(name)}, {`);
            for (const p of source.nodes) {
                // `NotRequired` rather than `total=False`, so a required field stays required.
                const optional = Boolean(p.optional) || p.default !== undefined;
                const type = renderPyType(p.type, modelsWithInput, true, enums);
                lines.push(`    ${JSON.stringify(p.name)}: ${optional ? `NotRequired[${type}]` : type},`);
            }
            lines.push('})');
        }
    }

    // Per-method response TypedDicts for the shapes that have to report status or mime.
    for (const { route, op } of opsWithResponseDict) {
        const shape = opShapes.get(op)!;
        const base = snakeToPascal(deriveMethodName(op, route));
        const targets: OpResponseNode[] = shape.kind === 'multiStatus' ? shape.responses : shape.kind === 'multiMime' ? [shape.resp] : [];
        for (const resp of targets) {
            lines.push('');
            lines.push('');
            lines.push(`class ${responseClassName(base, shape.kind === 'multiStatus' ? resp.statusCode : undefined)}(TypedDict):`);
            if (shape.kind === 'multiStatus') lines.push(`    status: Literal[${resp.statusCode}]`);
            const bodies = resp.bodies;
            if (bodies.length > 0) {
                lines.push(`    content_type: ${pyContentTypeAnnotation(bodies)}`);
                lines.push(`    data: ${pyDataAnnotation(bodies, opts.modelsWithInput, enums)}`);
            }
            if ((resp.headers?.length ?? 0) > 0) {
                lines.push(`    headers: ${headersClassName(op, base, shape.kind === 'multiStatus' ? resp.statusCode : undefined)}`);
            }
            if (shape.kind !== 'multiStatus' && bodies.length === 0 && (resp.headers?.length ?? 0) === 0) {
                lines.push('    pass');
            }
        }
    }

    if (adapters.length > 0) {
        lines.push('');
        lines.push('');
        // Annotated: mypy cannot infer the parameter of a TypeAdapter built from an Annotated alias.
        for (const { name, type } of adapters) lines.push(`${name}: TypeAdapter[${type}] = TypeAdapter(${type})`);
    }

    lines.push('');
    lines.push('');
    lines.push(`class ${clientClassName}(BaseClient):`);

    let hasAnyMethod = false;
    for (const route of root.routes) {
        for (const op of route.operations) {
            const mods = resolveModifiers(route, op);
            if (!includeInternal && mods.includes('internal')) continue;
            hasAnyMethod = true;
            lines.push('');
            if (mods.includes('deprecated')) lines.push('    # @deprecated');
            lines.push(...generateMethod(route, op, opts, responseAdapterNames));
        }
    }

    if (!hasAnyMethod) {
        lines.push('    pass');
    }

    lines.push('');

    return lines.join('\n');
}

// ─── Method generation ────────────────────────────────────────────────────

interface MethodParam {
    name: string;
    type: string;
    optional: boolean;
    isModel: boolean; // Pydantic BaseModel → serialized with .model_dump(...) by its contract names
}

function generateMethod(
    route: OpRouteNode,
    op: OpOperationNode,
    opts: ClientCodegenOptions,
    responseAdapterNames: Map<OpResponseBodyNode, string>,
): string[] {
    const lines: string[] = [];
    const { modelsWithInput, typeAliases, enums } = opts;
    const methodName = deriveMethodName(op, route);
    const httpMethod = op.method.toUpperCase();
    /** Identifies the operation in a codegen rejection, which the CLI scopes to this plugin. */
    const where = `${httpMethod} ${route.path}`;

    const params = buildMethodParams(route, op, modelsWithInput, typeAliases, enums);
    const selfParam = 'self';
    const allParams = params.map(p => {
        if (p.optional) return `${p.name}: ${p.type} | None = None`;
        return `${p.name}: ${p.type}`;
    });
    const paramStr = allParams.length > 0 ? `, ${allParams.join(', ')}` : '';

    // Return type — non-JSON responses ignore the schema and return raw bytes/str.
    //
    // `observableResponses` is shared with the Koa router and the TypeScript SDK, so all three
    // agree on which statuses are values and which are errors.
    const shape = responseShape(op);
    const methodBase = snakeToPascal(methodName);
    const primaryResponse = shape.kind === 'multiStatus' ? undefined : shape.resp;
    const primaryBodies = primaryResponse ? primaryResponse.bodies : [];
    const isVoid = primaryBodies.length === 0;
    const primaryCategory = primaryBodies[0] ? classifyContentType(primaryBodies[0].contentType) : 'json';
    const respCategory = primaryCategory === 'event-stream' ? 'text' : primaryCategory;
    const dataType = isVoid ? 'None' : pyBodyType(primaryBodies[0]!, modelsWithInput, enums);
    const dataExpr = (body: OpResponseBodyNode) => pyDataExpr(body, responseAdapterNames, modelsWithInput, typeAliases);
    const respHeaders = primaryResponse?.headers ?? [];
    const hasRespHeaders = respHeaders.length > 0;
    const headersTypeName = hasRespHeaders ? headersClassName(op, methodBase) : '';
    const returnType =
        shape.kind === 'multiStatus'
            ? shape.responses.map(r => responseClassName(methodBase, r.statusCode)).join(' | ')
            : shape.kind === 'multiMime'
              ? responseClassName(methodBase)
              : hasRespHeaders
                ? isVoid
                    ? headersTypeName
                    : `tuple[${dataType}, ${headersTypeName}]`
                : dataType;

    // Description
    const desc = op.description ?? route.description;
    if (op.name || desc) {
        lines.push(`    async def ${methodName}(${selfParam}${paramStr}) -> ${returnType}:`);
        lines.push(`        """`);
        if (op.name) lines.push(...docstringLines(op.name, '        '));
        if (desc) lines.push(...docstringLines(desc, '        '));
        lines.push(`        """`);
    } else {
        lines.push(`    async def ${methodName}(${selfParam}${paramStr}) -> ${returnType}:`);
    }

    // Build URL
    const urlExpr = buildUrlExpression(route.path, route.params);

    // Query params
    const hasQuery = !!op.query;
    const primaryBody = op.request?.bodies[0];
    const hasBody = !!primaryBody;
    const isMultipart = primaryBody?.contentType === 'multipart/form-data';
    const hasCustomHeaders = !!op.headers;

    // Build kwargs for _fetch
    const fetchKwargs: string[] = [];
    fetchKwargs.push(`method="${httpMethod}"`);

    const reqCategory = primaryBody?.contentType ? classifyContentType(primaryBody.contentType) : 'json';
    if (hasBody) {
        const bodyParam = params.find(p => p.name === 'body');
        if (isMultipart) {
            fetchKwargs.push('body=body');
        } else if (reqCategory === 'text' || reqCategory === 'binary') {
            // Pass-through: caller supplies a str / bytes payload that goes on the wire as-is.
            fetchKwargs.push('body=body');
        } else if (bodyParam?.isModel) {
            // `by_alias` puts each field on the wire under its contract name (`unitPrice`, not
            // `unit_price`), which a strict server schema requires. `exclude_unset` leaves out an
            // optional the caller never set, rather than sending it as null for `.optional()` to
            // reject; a required nullable field is always set by the constructor, so its null stays.
            fetchKwargs.push('body=body.model_dump(mode="json", by_alias=True, exclude_unset=True)');
        } else {
            // Anything else: a list, record, tuple or union of models, or a type holding values
            // httpx cannot encode itself (`date`, `Decimal`, `UUID`). The same flags, so models
            // inside it go out exactly as a lone model would.
            fetchKwargs.push(`body=${bodyAdapterName(route, op, typeAliases)}.dump_python(body, mode="json", by_alias=True, exclude_unset=True)`);
        }
        // Forward the declared content-type so `_fetch` sets the correct Content-Type header
        // (vendor JSON types like `application/vnd.api+json` still serialize as JSON but need
        // their literal mime on the wire).
        if (primaryBody.contentType !== 'application/json') {
            fetchKwargs.push(`content_type=${JSON.stringify(primaryBody.contentType)}`);
        }
        // Without this, urlencoded and multipart fell through to the `"json"` default and httpx
        // sent them via `json=` — a JSON document under a form Content-Type, which no server
        // parses, and a TypeError outright when the body is bytes.
        if (reqCategory !== 'json') {
            fetchKwargs.push(`body_kind="${reqCategory === 'urlencoded' ? 'form' : reqCategory}"`);
        }
    }
    if (shape.kind !== 'simple') {
        // Several mimes or statuses in play — only the response knows how to read itself.
        fetchKwargs.push(`response_kind="auto"`);
    } else if (respCategory === 'text' || respCategory === 'binary') {
        fetchKwargs.push(`response_kind="${respCategory}"`);
    }

    const observable = shape.kind === 'multiStatus' ? shape.responses : shape.resp ? [shape.resp] : [];
    const expectStatuses = observable.filter(r => r.statusCode < 200 || r.statusCode >= 300).map(r => r.statusCode);
    if (expectStatuses.length > 0) {
        // A single-element tuple needs the trailing comma or Python reads it as parentheses.
        const tuple = expectStatuses.length === 1 ? `(${expectStatuses[0]},)` : `(${expectStatuses.join(', ')})`;
        fetchKwargs.push(`expect_statuses=${tuple}`);
    }

    if (hasQuery) {
        fetchKwargs.push('params=query');
    }

    if (hasCustomHeaders) {
        fetchKwargs.push('extra_headers=custom_headers');
    }

    const kwargsStr = fetchKwargs.length > 1 ? fetchKwargs.join(', ') : (fetchKwargs[0] ?? '');

    if (shape.kind !== 'simple') {
        lines.push(`        _status, _content_type, result, _response_headers = await self._fetch_full(${urlExpr}, ${kwargsStr})`);
        lines.push(...buildMultiReturnLines(shape, op, methodBase, where, dataExpr));
        return lines;
    }

    if (hasRespHeaders) {
        lines.push(`        result, _response_headers = await self._fetch_with_headers(${urlExpr}, ${kwargsStr})`);
        lines.push(...buildHeadersDictLines(respHeaders, headersTypeName, where));
    } else {
        lines.push(`        result = await self._fetch(${urlExpr}, ${kwargsStr})`);
    }

    if (isVoid) {
        if (hasRespHeaders) {
            lines.push(`        return headers`);
        } else {
            lines.push(`        return None`);
        }
    } else {
        const data = returnsRawBody(op) ? `cast(${dataType}, result)` : dataExpr(primaryBodies[0]!);
        lines.push(hasRespHeaders ? `        return ${data}, headers` : `        return ${data}`);
    }

    return lines;
}

/**
 * The expression that turns a decoded body into its declared type: `model_validate` for a single
 * model, the body's module-level `TypeAdapter` for any other JSON type, and the decoded value as
 * it is for text, binary and `Any`.
 */
function pyDataExpr(
    body: OpResponseBodyNode,
    responseAdapterNames: Map<OpResponseBodyNode, string>,
    modelsWithInput?: Set<string>,
    typeAliases?: Set<string>,
): string {
    const adapter = responseAdapterNames.get(body);
    if (adapter) return `${adapter}.validate_python(result)`;
    if (classifyContentType(body.contentType) === 'json' && isModelRef(body.bodyType, typeAliases)) {
        return `${renderPyType(body.bodyType, modelsWithInput)}.model_validate(result)`;
    }
    return 'result';
}

/**
 * The module-level `TypeAdapter` each of an operation's JSON response bodies is validated with.
 *
 * Only a single model used to be validated. Everything else was returned as decoded JSON under
 * the declared annotation, so `record(string, Item)` came back as plain dicts, a union as a dict,
 * and `array(bigint)` or `array(date)` as the strings on the wire.
 *
 * Left out: a single model, which keeps `model_validate`; a type rendered `Any`, which has nothing
 * to check; and text and binary bodies, which are returned as they arrived. The name is
 * `_<METHOD>_RESPONSE`, with the status appended when the method reports several. Bodies of one
 * status that share a type share an adapter, and a status's second distinct type gets its mime
 * appended, since the status alone no longer tells them apart.
 */
function responseAdapters(
    route: OpRouteNode,
    op: OpOperationNode,
    shape: PyResponseShape,
    modelsWithInput?: Set<string>,
    typeAliases?: Set<string>,
    enums?: EnumAliases,
): { body: OpResponseBodyNode; name: string; type: string }[] {
    const method = deriveMethodName(op, route).toUpperCase();
    const responses = shape.kind === 'multiStatus' ? shape.responses : shape.resp ? [shape.resp] : [];
    return responses.flatMap(resp => {
        const base = shape.kind === 'multiStatus' ? `_${method}_RESPONSE_${resp.statusCode}` : `_${method}_RESPONSE`;
        const namesByType = new Map<string, string>();
        return resp.bodies.flatMap(body => {
            if (classifyContentType(body.contentType) !== 'json' || isModelRef(body.bodyType, typeAliases)) return [];
            const type = renderPyType(body.bodyType, modelsWithInput, false, enums);
            if (type === 'Any') return [];
            let name = namesByType.get(type);
            if (!name) {
                const mime = body.contentType
                    .replace(/^application\//, '')
                    .replace(/[^A-Za-z0-9]+/g, '_')
                    .toUpperCase();
                name = namesByType.size === 0 ? base : `${base}_${mime}`;
                namesByType.set(type, name);
            }
            return [{ body, name, type }];
        });
    });
}

/**
 * Return statements for a method that reports its status or mime.
 *
 * Dispatch is a chain of `if`s on the runtime status (or content type), with the first declared
 * alternative as the fall-through so the function always returns.
 */
function buildMultiReturnLines(
    shape: Extract<PyResponseShape, { kind: 'multiMime' | 'multiStatus' }>,
    op: OpOperationNode,
    methodBase: string,
    where: string,
    dataExpr: (body: OpResponseBodyNode) => string,
): string[] {
    const lines: string[] = [];

    const returnFor = (
        resp: OpResponseNode,
        body: OpResponseBodyNode | undefined,
        indent: string,
        includeStatus: boolean,
        headersVar?: string,
    ): string[] => {
        const entries: string[] = [];
        if (includeStatus) entries.push(`"status": ${resp.statusCode}`);
        if (body) {
            entries.push(`"content_type": ${JSON.stringify(body.contentType)}`);
            entries.push(`"data": ${dataExpr(body)}`);
        }
        if (headersVar) entries.push(`"headers": ${headersVar}`);
        return [`${indent}return {${entries.length > 0 ? ` ${entries.join(', ')} ` : ''}}`];
    };

    /** One status, dispatching over its mimes when they do not all decode the same way. */
    const emitStatus = (resp: OpResponseNode, indent: string, includeStatus: boolean): string[] => {
        const out: string[] = [];
        // Built once per status, under a name of its own: two statuses in the same method can
        // declare different headers, and Python has no block scope to keep them apart.
        let headersVar: string | undefined;
        if ((resp.headers?.length ?? 0) > 0) {
            headersVar = includeStatus ? `headers_${resp.statusCode}` : 'headers';
            const typeName = headersClassName(op, methodBase, includeStatus ? resp.statusCode : undefined);
            out.push(...buildHeadersDictLines(resp.headers!, typeName, where, indent, headersVar));
        }

        const bodies = resp.bodies;
        if (bodies.length <= 1) {
            out.push(...returnFor(resp, bodies[0], indent, includeStatus, headersVar));
            return out;
        }
        for (const body of bodies.slice(1)) {
            out.push(`${indent}if _content_type == ${JSON.stringify(body.contentType)}:`);
            out.push(...returnFor(resp, body, `${indent}    `, includeStatus, headersVar));
        }
        out.push(...returnFor(resp, bodies[0], indent, includeStatus, headersVar));
        return out;
    };

    if (shape.kind === 'multiMime') {
        lines.push(...emitStatus(shape.resp, '        ', false));
        return lines;
    }

    const [fallback, ...rest] = shape.responses;
    for (const resp of rest) {
        lines.push(`        if _status == ${resp.statusCode}:`);
        lines.push(...emitStatus(resp, '            ', true));
    }
    lines.push(...emitStatus(fallback!, '        ', true));
    return lines;
}

/** Build the lines that construct a TypedDict literal of declared response headers. */
/**
 * The Python type of one response header, and the expression that reads it out of the response.
 *
 * Header values arrive as strings, so the TypedDict annotated everything `str` and assigned raw —
 * which was at least self-consistent, but discarded the declared type and left `mypy` users with
 * a `str` where the contract said `int`. The annotation now comes from the contract and the value
 * is coerced to match.
 *
 * The accepted set mirrors the TypeScript SDK's, with one asymmetry: temporals need real
 * conversion here, because `renderPyType` maps them to `date`/`time`/`datetime` objects while the
 * TypeScript side maps them to `string` and can pass the raw value straight through. `duration` is
 * the exception in the other direction — it maps to `timedelta`, and the standard library has no
 * ISO 8601 duration parser to convert with, so it is rejected rather than half-supported.
 */
function pyHeaderReader(h: OpResponseHeaderNode, where: string): { type: string; read: (raw: string) => string } {
    const scalar = h.type.kind === 'scalar' ? h.type.name : undefined;
    switch (scalar) {
        case 'string':
        case 'email':
        case 'url':
        case 'interval':
            return { type: 'str', read: raw => raw };
        case 'unknown':
            return { type: 'Any', read: raw => raw };
        case 'number':
            return { type: 'float', read: raw => `float(${raw})` };
        case 'int':
        case 'bigint':
            return { type: 'int', read: raw => `int(${raw})` };
        case 'boolean':
            return { type: 'bool', read: raw => `${raw} == "true"` };
        case 'uuid':
            return { type: 'UUID', read: raw => `UUID(${raw})` };
        case 'date':
            return { type: 'date', read: raw => `date.fromisoformat(${raw})` };
        case 'time':
            return { type: 'time', read: raw => `time.fromisoformat(${raw})` };
        case 'datetime':
            return { type: 'datetime', read: raw => `datetime.fromisoformat(${raw})` };
        default:
            throw new Error(
                `Response header '${h.name}' on ${where} is declared as ${describeHeaderType(h.type)}, which cannot be read from an HTTP header. ` +
                    `Header values arrive as strings — declare it as string, email, url, uuid, date, time, datetime, interval, int, number, boolean or bigint.`,
            );
    }
}

/** A short, contract-facing description of a header type, for the rejection message above. */
function describeHeaderType(type: ContractTypeNode): string {
    if (type.kind === 'scalar') return `the '${type.name}' scalar`;
    if (type.kind === 'ref') return `the model '${type.name}'`;
    return `${type.kind === 'array' || type.kind === 'inlineObject' ? 'an' : 'a'} ${type.kind}`;
}

function buildHeadersDictLines(headers: OpResponseHeaderNode[], typeName: string, where: string, indent = '        ', varName = 'headers'): string[] {
    const lines: string[] = [];
    lines.push(`${indent}${varName}: ${typeName} = {}`);
    for (const h of headers) {
        const pyName = toPythonFieldName(h.name);
        const key = JSON.stringify(h.name.toLowerCase());
        lines.push(`${indent}if ${key} in _response_headers:`);
        lines.push(`${indent}    ${varName}[${JSON.stringify(pyName)}] = ${pyHeaderReader(h, where).read(`_response_headers[${key}]`)}`);
    }
    return lines;
}

/**
 * Render `text` as indented docstring body lines, neutralizing anything that
 * could terminate the enclosing `"""` docstring early. `op.name` / descriptions
 * come from user `.ck` source and may contain `"""` runs or embedded newlines.
 * Each `"` is escaped to `\"` (inside a Python string `\"` cannot close a `"""`). Backslashes
 * are doubled first: a docstring is not a raw string, so `C:\users` would otherwise start a `\u`
 * escape and be a SyntaxError for the whole module, and a trailing one would escape the delimiter.
 */
function docstringLines(text: string, indent: string): string[] {
    return text.split('\n').map(line => `${indent}${line.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}`);
}

/** snake_case → PascalCase. */
function snakeToPascal(s: string): string {
    return s
        .split('_')
        .filter(Boolean)
        .map(p => p.charAt(0).toUpperCase() + p.slice(1))
        .join('');
}

// ─── URL building ─────────────────────────────────────────────────────────

/**
 * Placeholder names as the `.ck` grammar allows them: `identStart identPart*`, where `identPart`
 * admits `-` and `.` alongside the usual identifier characters. Matching only `[a-zA-Z_]\w*` left
 * `{payment-id}` untouched, so the braces travelled to the server verbatim.
 */
const PATH_PLACEHOLDER = /\{([a-zA-Z_$][a-zA-Z0-9_$.-]*)\}/g;

/**
 * Render a route path as the Python expression that produces the request URL.
 *
 * The placeholder in the path carries the name as written in the contract, while the method
 * signature carries its snake_cased form — so interpolating the raw name emits an f-string
 * referring to something nothing binds, and the method raises `NameError` when called. `params`
 * says where the value lives: spread across the signature, or behind a single `params` argument
 * when the route declares its params as a model.
 *
 * Values are percent-encoded, which the TypeScript SDK has always done via `encodeURIComponent`
 * and Python did not do at all. `safe=''` because a path segment must escape `/` too. Each goes
 * through `_path_text` rather than `str()` first, which would write a `Decimal` of 0.00000001 as
 * `1E-8`, a segment the server's decimal pattern rejects.
 */
function buildUrlExpression(path: string, params?: ParamSource): string {
    if (!PATH_PLACEHOLDER.test(path)) return `"${path}"`;
    PATH_PLACEHOLDER.lastIndex = 0;

    const interpolated = path.replace(PATH_PLACEHOLDER, (_m, name: string) => {
        let expr: string;
        if (params?.kind === 'ref') {
            // Looked up by contract name rather than as `params.<attribute>`: the model generator
            // picks the attribute name knowing the model's other fields, which this one does not.
            expr = `params.model_dump(by_alias=True)['${name}']`;
        } else if (params?.kind === 'type') {
            expr = `params.${toPythonFieldName(name)}`;
        } else {
            expr = toPathParamName(name);
        }
        return `{quote(_path_text(${expr}), safe='')}`;
    });
    return `f"${interpolated}"`;
}

/**
 * Names a spread path param cannot take, because the method already uses them: its own other
 * parameters (a second `body` is a duplicate-argument SyntaxError) and the functions the URL
 * expression calls (a `quote` argument would shadow `urllib.parse.quote` and fail at call time).
 */
const METHOD_RESERVED_NAMES: ReadonlySet<string> = new Set(['self', 'body', 'query', 'custom_headers', 'quote', 'str', '_path_text']);

/** The method argument a spread path param becomes. Signature and URL both go through here. */
function toPathParamName(name: string): string {
    const py = toPythonFieldName(name);
    return METHOD_RESERVED_NAMES.has(py) ? `${py}_` : py;
}

// ─── Parameter building ───────────────────────────────────────────────────

function buildMethodParams(
    route: OpRouteNode,
    op: OpOperationNode,
    modelsWithInput?: Set<string>,
    typeAliases?: Set<string>,
    enums?: EnumAliases,
): MethodParam[] {
    const params: MethodParam[] = [];

    // Path params
    if (route.params) {
        if (route.params.kind === 'params') {
            for (const p of route.params.nodes) {
                params.push({
                    name: toPathParamName(p.name),
                    type: renderPyType(p.type, modelsWithInput, false, enums),
                    optional: false,
                    isModel: false,
                });
            }
        } else if (route.params.kind === 'ref') {
            const typeName = modelsWithInput?.has(route.params.name) ? `${route.params.name}Input` : route.params.name;
            params.push({ name: 'params', type: typeName, optional: false, isModel: true });
        } else {
            params.push({ name: 'params', type: renderPyType(route.params.node, modelsWithInput, false, enums), optional: false, isModel: false });
        }
    }

    // Body — use the first declared MIME's body type as the parameter type.
    // Multi-MIME support in Python collapses to a single signature using the primary body.
    const primaryBody = op.request?.bodies[0];
    if (primaryBody) {
        const cat = classifyContentType(primaryBody.contentType);
        if (cat === 'multipart') {
            // httpx's `files=` takes a mapping of part name to content, and generates the
            // boundary from it. `bytes` could never have worked: it is the whole payload with no
            // boundary, and there is no way for the client to supply one.
            params.push({ name: 'body', type: 'dict[str, Any]', optional: false, isModel: false });
        } else if (cat === 'binary') {
            params.push({ name: 'body', type: 'bytes', optional: false, isModel: false });
        } else if (cat === 'text') {
            params.push({ name: 'body', type: 'str', optional: false, isModel: false });
        } else {
            const bodyType = renderInputPyType(primaryBody.bodyType, modelsWithInput, enums);
            const isModel = isModelRef(primaryBody.bodyType, typeAliases);
            params.push({ name: 'body', type: bodyType, optional: false, isModel });
        }
    }

    // Query and custom headers. A `params` block is optional only when every field is, matching
    // the TypeScript SDK; a ref or whole type stays optional, since deciding needs the model.
    const base = snakeToPascal(deriveMethodName(op, route));
    if (op.query) {
        params.push({
            name: 'query',
            type: renderParamSourceType(op.query, modelsWithInput, true, `${base}Query`, enums),
            optional: allFieldsOptional(op.query),
            isModel: false,
        });
    }
    if (op.headers) {
        params.push({
            name: 'custom_headers',
            type: renderParamSourceType(op.headers, modelsWithInput, true, `${base}Headers`, enums),
            optional: allFieldsOptional(op.headers),
            isModel: false,
        });
    }

    // Python has the same ordering constraint as TypeScript, but as a SyntaxError rather than a
    // type error: a parameter with a default cannot precede one without. Widen the earlier
    // arguments rather than reordering, which would break every positional call site.
    const lastRequired = params.reduce((last, p, i) => (p.optional ? last : i), -1);
    return params.map((p, i) => (i < lastRequired ? { ...p, optional: false } : p));
}

/** Whether every field of a param source may be omitted — `?` in the contract, or a default. */
function allFieldsOptional(source: ParamSource): boolean {
    if (source.kind !== 'params') return true;
    return source.nodes.every(p => Boolean(p.optional) || p.default !== undefined);
}

function renderParamSourceType(
    source: ParamSource,
    modelsWithInput?: Set<string>,
    forInput = false,
    typedDictName?: string,
    enums?: EnumAliases,
): string {
    if (source.kind === 'ref') {
        const typeName = forInput && modelsWithInput?.has(source.name) ? `${source.name}Input` : source.name;
        return typeName;
    }
    if (source.kind === 'params') {
        // The module-level TypedDict emitted for this method, or a bare dict when the block
        // declares nothing to describe.
        return source.nodes.length > 0 ? typedDictName! : 'dict[str, Any]';
    }
    return renderPyType(source.node, modelsWithInput, forInput, enums);
}

function renderInputPyType(type: ContractTypeNode, modelsWithInput?: Set<string>, enums?: EnumAliases): string {
    return renderPyType(type, modelsWithInput, true, enums);
}

// ─── Model reference detection ────────────────────────────────────────────

/**
 * Whether a type is a single Pydantic class, which validates and dumps itself. A contract emitted
 * as a type alias (`Tier = Literal[...]`) is not one, whatever its name looks like.
 */
function isModelRef(type: ContractTypeNode, typeAliases?: Set<string>): boolean {
    if (type.kind === 'ref') return /^[A-Z]/.test(type.name) && !typeAliases?.has(type.name);
    if (type.kind === 'lazy') return isModelRef(type.inner, typeAliases);
    return false;
}

/**
 * The module-level `TypeAdapter` that serializes an operation's JSON or urlencoded request body,
 * or `undefined` when the body needs none: a single model has `model_dump`, and multipart, text
 * and binary bodies go to httpx as the caller supplied them.
 *
 * Before this, any body that was not a single model went out raw, so `array(Item)` handed httpx a
 * list of Pydantic objects and failed with "Object of type Item is not JSON serializable".
 */
function bodyAdapterName(route: OpRouteNode, op: OpOperationNode, typeAliases?: Set<string>): string | undefined {
    const body = op.request?.bodies[0];
    if (!body) return undefined;
    const category = classifyContentType(body.contentType);
    if (category !== 'json' && category !== 'urlencoded') return undefined;
    if (isModelRef(body.bodyType, typeAliases)) return undefined;
    return `_${deriveMethodName(op, route).toUpperCase()}_BODY`;
}

// ─── Referenced model collection ─────────────────────────────────────────

/**
 * Collect all model names and scalar sentinels referenced in public operations.
 * Sentinels: __datetime__, __date__, __time__, __decimal__, __uuid__, __any__, and __unknown__ for
 * an enum's `ReadsUnknown`
 */
function collectReferencedModels(root: OpRootNode, modelsWithInput?: Set<string>, includeInternal = false, enums?: EnumAliases): Set<string> {
    const refs = new Set<string>();

    for (const route of root.routes) {
        for (const op of route.operations) {
            if (!includeInternal && resolveModifiers(route, op).includes('internal')) continue;

            if (route.params) collectParamSourceRefs(route.params, refs, modelsWithInput, enums);
            if (op.request) {
                for (const body of op.request.bodies) collectTypeRefs(body.bodyType, refs, modelsWithInput, true, enums);
                // A multipart body is typed `dict[str, Any]` whatever its schema says.
                if (op.request.bodies[0]?.contentType === 'multipart/form-data') refs.add('__any__');
            }
            for (const resp of op.responses) {
                for (const body of resp.bodies) collectTypeRefs(body.bodyType, refs, modelsWithInput, false, enums);
                // Response headers are typed from the contract too, so a header declared
                // `datetime` or `uuid` needs the same stdlib import a body of that type would.
                for (const h of resp.headers ?? []) collectTypeRefs(h.type, refs, modelsWithInput, false, enums);
            }
            for (const source of [op.query, op.headers]) {
                if (!source) continue;
                collectParamSourceRefs(source, refs, modelsWithInput, enums);
                // An inline block that declares nothing is typed `dict[str, Any]`.
                if (source.kind === 'params' && source.nodes.length === 0) refs.add('__any__');
            }
        }
    }

    return refs;
}

function collectParamSourceRefs(source: ParamSource, out: Set<string>, modelsWithInput?: Set<string>, enums?: EnumAliases): void {
    if (source.kind === 'ref') {
        addModelRef(source.name, out, modelsWithInput);
    } else if (source.kind === 'params') {
        for (const p of source.nodes) collectTypeRefs(p.type, out, modelsWithInput, false, enums);
    } else {
        collectTypeRefs(source.node, out, modelsWithInput, false, enums);
    }
}

function addModelRef(name: string, out: Set<string>, modelsWithInput?: Set<string>): void {
    if (/^[A-Z]/.test(name)) {
        out.add(name);
        if (modelsWithInput?.has(name)) out.add(`${name}Input`);
    }
}

function collectTypeRefs(type: ContractTypeNode, out: Set<string>, modelsWithInput?: Set<string>, forInput = false, enums?: EnumAliases): void {
    switch (type.kind) {
        case 'scalar':
            switch (type.name) {
                case 'date':
                    out.add('__date__');
                    break;
                case 'time':
                    out.add('__time__');
                    break;
                case 'datetime':
                    out.add('__datetime__');
                    break;
                case 'decimal':
                    out.add('__decimal__');
                    break;
                case 'uuid':
                    out.add('__uuid__');
                    break;
                case 'duration':
                    out.add('__timedelta__');
                    break;
                case 'bigint':
                    out.add('__bigint__');
                    break;
                case 'unknown':
                case 'json':
                case 'object':
                    out.add('__any__');
                    break;
            }
            break;
        case 'ref':
            if (forInput && modelsWithInput?.has(type.name)) {
                out.add(`${type.name}Input`);
            } else {
                addModelRef(type.name, out, modelsWithInput);
            }
            break;
        case 'array':
            collectTypeRefs(type.item, out, modelsWithInput, forInput, enums);
            break;
        case 'tuple':
            type.items.forEach(t => collectTypeRefs(t, out, modelsWithInput, forInput, enums));
            break;
        case 'record':
            collectTypeRefs(type.key, out, modelsWithInput, forInput, enums);
            collectTypeRefs(type.value, out, modelsWithInput, forInput, enums);
            break;
        case 'union': {
            const shape = enumUnionShape(type, enums);
            if (shape === 'plain') {
                type.members.forEach(m => collectTypeRefs(m, out, modelsWithInput, forInput, enums));
                break;
            }
            // The enum members render as bare literals, so a named one needs no import of its own.
            out.add('__literal__');
            if (shape === 'fallback') out.add('__unknown__');
            type.members.filter(m => !isEnumMember(m, enums)).forEach(m => collectTypeRefs(m, out, modelsWithInput, forInput, enums));
            break;
        }
        case 'discriminatedUnion':
            out.add('__annotated__');
            type.members.forEach(m => collectTypeRefs(m, out, modelsWithInput, forInput, enums));
            break;
        case 'enum':
            out.add('__literal__');
            out.add('__unknown__');
            break;
        case 'literal':
            out.add('__literal__');
            break;
        case 'intersection':
            out.add('__any__');
            break;
        case 'lazy':
            collectTypeRefs(type.inner, out, modelsWithInput, forInput, enums);
            break;
        case 'inlineObject':
            out.add('__any__');
            break;
    }
}

// ─── Naming helpers ───────────────────────────────────────────────────────

function deriveBaseName(file: string): string {
    const base =
        file
            .split('/')
            .pop()
            ?.replace(/\.(op\.)?ck$/, '') ?? 'Resource';
    return base
        .split('.')
        .map(s => s.charAt(0).toUpperCase() + s.slice(1))
        .join('');
}

export function deriveClientClassName(file: string): string {
    return `${deriveBaseName(file)}Client`;
}

export function deriveClientModuleName(file: string): string {
    const base =
        file
            .split('/')
            .pop()
            ?.replace(/\.(op\.)?ck$/, '') ?? 'client';
    const clean = base.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
    return `_client_${clean}`;
}

export function deriveClientPropertyName(file: string): string {
    const base = deriveBaseName(file);
    return base.charAt(0).toLowerCase() + base.slice(1);
}

/** An inferred name always starts with the HTTP verb; only a declared `sdk:` or `name:` can be a keyword. */
function deriveMethodName(op: OpOperationNode, route: OpRouteNode): string {
    if (op.sdk) return escapePythonKeyword(toSnakeCase(op.sdk));
    // `name:` is free text: it can start with a digit, or snake_case down to nothing.
    const fromName = op.name ? toSnakeCase(op.name) : '';
    if (fromName) return escapePythonKeyword(/^\d/.test(fromName) ? `_${fromName}` : fromName);
    return inferMethodName(op.method, route.path);
}

function inferMethodName(method: string, path: string): string {
    const segments = path.split('/').filter(s => s.length > 0);
    const parts: string[] = [method.toLowerCase()];

    for (const seg of segments) {
        if (seg.startsWith('{')) {
            const paramName = seg.slice(1, -1);
            parts.push('by_' + toSnakeCase(paramName));
        } else {
            parts.push(toSnakeCase(seg.replace(/[.-]/g, '_')));
        }
    }

    return parts.join('_').replace(/_+/g, '_');
}

function toSnakeCase(s: string): string {
    return s
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/[^a-zA-Z0-9]/g, '_')
        .toLowerCase()
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');
}

// ─── Shared base client content ───────────────────────────────────────────

export const BASE_CLIENT_PY = `# Auto-generated by contractkit-plugin-python-sdk. Do not edit manually.
from __future__ import annotations

import httpx
from collections.abc import Mapping
from decimal import Decimal
from typing import Any, Self

from pydantic import BaseModel
from pydantic_core import to_jsonable_python

from ._enums import refuse_unknown


def _wire_values(values: Mapping[str, Any] | BaseModel | None) -> dict[str, Any]:
    """Query or header values in the JSON forms the server's schemas parse, unset ones left out.

    A model (a \`query:\` or \`headers:\` declared as a model ref) is dumped by contract name with the
    flags a request body uses. A mapping (the TypedDict of an inline block) holds Python values,
    which httpx would str(): a datetime into "2026-01-02 03:04:00+00:00", which no ISO 8601 parser
    accepts, and None into an empty string. A Decimal would become "1E-8" for 0.00000001, which the
    server's decimal pattern rejects, so it is written in plain digits first. An enum's UNKNOWN has
    no wire spelling, so it raises rather than being sent.
    """
    if values is None:
        return {}
    if isinstance(values, BaseModel):
        data = values.model_dump(mode="json", by_alias=True, exclude_unset=True)
    else:
        data = to_jsonable_python({key: _wire_value(value) for key, value in values.items()})
    # Neither a query string nor a header can say null, so a None is sent as nothing at all.
    return {key: value for key, value in data.items() if value is not None}


def _wire_value(value: Any) -> Any:
    """A Decimal, or a list of them, in plain digits rather than str()'s exponent form, refusing UNKNOWN."""
    if isinstance(value, Decimal):
        return format(value, "f")
    if isinstance(value, list):
        return [_wire_value(item) for item in value]
    return refuse_unknown(value)


def _path_text(value: Any) -> str:
    """A path parameter as text, before percent-encoding: a Decimal in plain digits, not "1E-8".

    "." and ".." are refused: percent-encoding leaves them alone and httpx resolves them, so the
    request would go to a different URL than the one the method names.
    """
    refuse_unknown(value)
    if isinstance(value, Decimal):
        return format(value, "f")
    text = str(value)
    if text in (".", ".."):
        raise ValueError(f"Path parameter cannot be {text!r}: it would change which URL is requested")
    return text


def _header_text(value: Any) -> str:
    """A header value as text, which is all httpx accepts: booleans as the router parses them."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, list):
        return ",".join(_header_text(item) for item in value)
    return str(value)


class SdkError(Exception):
    def __init__(self, status: int, status_text: str, body: Any):
        super().__init__(f"{status} {status_text}")
        self.status = status
        self.status_text = status_text
        self.body = body


class BaseClient:
    def __init__(self, base_url: str, headers: dict[str, str] | None = None):
        self._base_url = base_url.rstrip("/")
        self._headers = headers or {}
        self._http = httpx.AsyncClient()
        self._last_status = 0
        self._last_content_type = ""

    async def aclose(self) -> None:
        """Close the connections this client holds. \`async with\` does it for you."""
        await self._close()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *_exc: object) -> None:
        await self._close()

    async def _close(self) -> None:
        await self._http.aclose()

    async def _fetch(
        self,
        path: str,
        *,
        method: str,
        body: Any = None,
        params: Mapping[str, Any] | BaseModel | None = None,
        extra_headers: Mapping[str, Any] | BaseModel | None = None,
        content_type: str | None = None,
        body_kind: str = "json",
        response_kind: str = "json",
        expect_statuses: tuple[int, ...] = (),
    ) -> Any:
        result, _ = await self._fetch_with_headers(
            path,
            method=method,
            body=body,
            params=params,
            extra_headers=extra_headers,
            content_type=content_type,
            body_kind=body_kind,
            response_kind=response_kind,
            expect_statuses=expect_statuses,
        )
        return result

    async def _fetch_full(
        self,
        path: str,
        *,
        method: str,
        body: Any = None,
        params: Mapping[str, Any] | BaseModel | None = None,
        extra_headers: Mapping[str, Any] | BaseModel | None = None,
        content_type: str | None = None,
        body_kind: str = "json",
        response_kind: str = "json",
        expect_statuses: tuple[int, ...] = (),
    ) -> tuple[int, str, Any, dict[str, str]]:
        """Like _fetch_with_headers, but also reports the status and content type.

        Used by operations that declare more than one status, or more than one mime for a
        status, where the caller cannot know which it got without being told.
        """
        result, headers = await self._fetch_with_headers(
            path,
            method=method,
            body=body,
            params=params,
            extra_headers=extra_headers,
            content_type=content_type,
            body_kind=body_kind,
            response_kind=response_kind,
            expect_statuses=expect_statuses,
        )
        return self._last_status, self._last_content_type, result, headers

    async def _fetch_with_headers(
        self,
        path: str,
        *,
        method: str,
        body: Any = None,
        params: Mapping[str, Any] | BaseModel | None = None,
        extra_headers: Mapping[str, Any] | BaseModel | None = None,
        content_type: str | None = None,
        body_kind: str = "json",
        response_kind: str = "json",
        expect_statuses: tuple[int, ...] = (),
    ) -> tuple[Any, dict[str, str]]:
        headers = {**self._headers, **{key: _header_text(value) for key, value in _wire_values(extra_headers).items()}}
        # multipart is the exception: httpx has to generate the boundary itself, and it can only
        # do that if it owns the Content-Type header. Setting it here would produce a header with
        # no boundary parameter, which no server can parse.
        if body is not None and body_kind != "multipart":
            headers["Content-Type"] = content_type or "application/json"
        # body_kind controls how httpx serializes the request body:
        #   "json"      — a JSON-serializable object, sent via httpx's json= kwarg
        #   "form"      — a mapping sent as application/x-www-form-urlencoded via data=
        #   "multipart" — a mapping of file parts sent via files=, boundary generated by httpx
        #   "text"/"binary" — a raw str/bytes payload, sent via content= unchanged
        request_kwargs: dict[str, Any] = {"method": method, "url": f"{self._base_url}{path}", "params": _wire_values(params), "headers": headers}
        if body is not None:
            if body_kind == "json":
                request_kwargs["json"] = body
            elif body_kind == "form":
                request_kwargs["data"] = body
            elif body_kind == "multipart":
                # The caller builds a multipart body by hand, so no serializer has seen its values.
                for value in body.values():
                    refuse_unknown(value)
                request_kwargs["files"] = body
            else:
                request_kwargs["content"] = body
        response = await self._http.request(**request_kwargs)
        # expect_statuses carries the codes this operation declares as values rather than
        # errors — a 304 from conditional-GET middleware, or an error status the service
        # returns deliberately. Anything else outside 2xx still raises.
        if not response.is_success and response.status_code not in expect_statuses:
            try:
                error_body = response.json()
            except Exception:
                error_body = response.text
            raise SdkError(response.status_code, response.reason_phrase, error_body)
        # HTTP headers are case-insensitive — normalize to lowercase keys for stable lookup.
        response_headers = {k.lower(): v for k, v in response.headers.items()}
        self._last_status = response.status_code
        self._last_content_type = response.headers.get("content-type", "").split(";")[0].strip()
        if response.status_code == 204 or not response.content:
            return None, response_headers
        # "auto" is for a status declaring several mimes that do not read the same way: the
        # response itself is the only thing that knows which one came back.
        kind = response_kind
        if kind == "auto":
            ct = self._last_content_type
            if ct.startswith("text/"):
                kind = "text"
            elif ct == "application/json" or ct.endswith("+json"):
                kind = "json"
            else:
                kind = "binary"
        if kind == "text":
            return response.text, response_headers
        if kind == "binary":
            return response.content, response_headers
        return response.json(), response_headers
`;
