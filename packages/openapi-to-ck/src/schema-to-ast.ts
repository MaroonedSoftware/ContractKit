import type { ContractTypeNode, FieldDefault, ScalarTypeNode, ModelNode, FieldNode, SourceLocation } from '@contractkit/core';
import { regexFromJsonSchemaPattern, regexHasAnchor } from '@contractkit/core';
import type { NormalizedSchema } from './types.js';
import { extractRefName } from './circular-refs.js';
import type { WarningCollector } from './warnings.js';

// ─── Conversion Context ───────────────────────────────────────────────────

export interface SchemaContext {
    /** Schema names involved in circular references — see {@link insideModel}. */
    circularRefs: Set<string>;
    /**
     * Whether the type being built sits inside a `contract` body. Default `true`.
     *
     * `lazy()` exists to break a definition cycle: `topoSortModels` in the TypeScript plugin
     * emits dependencies before dependents and can only fall back to source order for a cycle,
     * so a reference from one cycle member to another has to be deferred. A reference from an
     * operation — a response body, request body, param, or response header — is not part of any
     * such cycle: it names a model the generated module has already imported and fully
     * evaluated. Wrapping it achieves nothing and makes every contract importing a
     * self-referential schema noisier than it needs to be.
     */
    insideModel: boolean;
    /** Warning collector for unsupported features. */
    warnings: WarningCollector;
    /** Current JSON pointer path (for warnings). */
    path: string;
    /** Whether to include descriptions. */
    includeComments: boolean;
    /** All named schemas (for inline extraction). */
    namedSchemas: Record<string, NormalizedSchema>;
    /** Extracted inline models (accumulated during conversion). */
    extractedModels: ModelNode[];
    /** Counter for generating unique names for inline models. */
    inlineCounter: number;
}

const LOC: SourceLocation = { file: '', line: 0 };

// ─── Format → Scalar Name Mapping ────────────────────────────────────────

const FORMAT_TO_SCALAR: Record<string, ScalarTypeNode['name']> = {
    email: 'email',
    'idn-email': 'email',
    uri: 'url',
    'uri-reference': 'url',
    iri: 'url',
    'iri-reference': 'url',
    url: 'url',
    uuid: 'uuid',
    date: 'date',
    'date-time': 'datetime',
    time: 'time',
    duration: 'duration',
    binary: 'binary',
    int64: 'bigint',
    decimal: 'decimal',
};

// ─── Public API ───────────────────────────────────────────────────────────

/**
 * Convert all named schemas in components/schemas to ModelNodes.
 */
export function schemasToModels(schemas: Record<string, NormalizedSchema>, ctx: SchemaContext): ModelNode[] {
    const models: ModelNode[] = [];

    for (const [name, schema] of Object.entries(schemas)) {
        const modelCtx = { ...ctx, path: `#/components/schemas/${name}` };
        const model = schemaToModel(name, schema, modelCtx);
        if (model) models.push(model);
    }

    // Append any inline models extracted during conversion
    models.push(...ctx.extractedModels);

    return models;
}

/**
 * Convert a named schema to a ModelNode.
 */
function schemaToModel(name: string, schema: NormalizedSchema, ctx: SchemaContext): ModelNode | null {
    warnUnsupported(schema, ctx);

    const description = ctx.includeComments ? schema.description : undefined;

    // allOf with exactly 2 members, one being a $ref → inheritance
    if (schema.allOf && schema.allOf.length === 2) {
        const [first, second] = schema.allOf;
        const refMember = first?.$ref ? first : second?.$ref ? second : null;
        const objectMember = first?.$ref ? second : first;

        if (refMember?.$ref && objectMember?.properties) {
            const baseName = extractRefName(refMember.$ref);
            if (baseName) {
                const fields = schemaPropertiesToFields(objectMember, ctx);
                return {
                    kind: 'model',
                    name,
                    bases: [baseName],
                    fields,
                    description,
                    loc: LOC,
                };
            }
        }
    }

    // Object with properties → struct
    if (schema.properties || (schema.type === 'object' && !schema.additionalProperties)) {
        const fields = schemaPropertiesToFields(schema, ctx);
        return {
            kind: 'model',
            name,
            fields,
            // `additionalProperties: true` says unknown keys are allowed, which is `mode(loose)`.
            // `false` and absent both match `.ck`'s `strict` default, so neither needs a mode.
            ...(schema.additionalProperties === true ? { mode: 'loose' as const } : {}),
            description,
            loc: LOC,
        };
    }

    // Otherwise → type alias
    const typeNode = schemaToTypeNode(schema, ctx);
    return {
        kind: 'model',
        name,
        fields: [],
        type: typeNode,
        description,
        loc: LOC,
    };
}

/**
 * Convert an OpenAPI schema to a ContractTypeNode.
 */
export function schemaToTypeNode(schema: NormalizedSchema, ctx: SchemaContext): ContractTypeNode {
    warnUnrepresentableConstraints(schema, ctx);

    // $ref
    if (schema.$ref) {
        const refName = extractRefName(schema.$ref);
        if (refName) {
            if (ctx.insideModel && ctx.circularRefs.has(refName)) {
                return { kind: 'lazy', inner: { kind: 'ref', name: refName } };
            }
            return { kind: 'ref', name: refName };
        }
        ctx.warnings.warn(ctx.path, `Unresolvable $ref: ${schema.$ref}`);
        return { kind: 'scalar', name: 'unknown' };
    }

    // const
    if (schema.const !== undefined) {
        return { kind: 'literal', value: schema.const as string | number | boolean };
    }

    // enum
    if (schema.enum) {
        return { kind: 'enum', values: schema.enum.map(String) };
    }

    // oneOf / anyOf → union (or discriminatedUnion when discriminator.propertyName is set)
    if (schema.oneOf && schema.oneOf.length > 0) {
        if (schema.discriminator?.propertyName) {
            return toDiscriminatedUnion(schema.oneOf, schema.discriminator.propertyName, ctx);
        }
        return toUnion(schema.oneOf, ctx);
    }
    if (schema.anyOf && schema.anyOf.length > 0) {
        if (schema.discriminator?.propertyName) {
            return toDiscriminatedUnion(schema.anyOf, schema.discriminator.propertyName, ctx);
        }
        return toUnion(schema.anyOf, ctx);
    }

    // allOf → intersection
    if (schema.allOf && schema.allOf.length > 0) {
        if (schema.allOf.length === 1) {
            return schemaToTypeNode(schema.allOf[0]!, ctx);
        }
        return {
            kind: 'intersection',
            members: schema.allOf.map(s => schemaToTypeNode(s, ctx)),
        };
    }

    // Handle nullable type arrays: [string, null] → nullable
    const types = normalizeTypeField(schema);

    if (types === null) {
        // No type information at all
        if (schema.properties) {
            return schemaToInlineObject(schema, ctx);
        }
        return { kind: 'scalar', name: 'unknown' };
    }

    const { baseType, nullable } = types;

    let typeNode: ContractTypeNode;

    switch (baseType) {
        case 'string':
            typeNode = stringSchemaToType(schema, ctx);
            break;
        case 'integer':
            typeNode = integerSchemaToType(schema);
            break;
        case 'number':
            typeNode = numberSchemaToType(schema);
            break;
        case 'boolean':
            typeNode = { kind: 'scalar', name: 'boolean' };
            break;
        case 'null':
            typeNode = { kind: 'scalar', name: 'null' };
            break;
        case 'array':
            typeNode = arraySchemaToType(schema, ctx);
            break;
        case 'object':
            typeNode = objectSchemaToType(schema, ctx);
            break;
        default:
            ctx.warnings.warn(ctx.path, `Unknown type: ${baseType}`);
            typeNode = { kind: 'scalar', name: 'unknown' };
    }

    if (nullable) {
        return { kind: 'union', members: [typeNode, { kind: 'scalar', name: 'null' }] };
    }

    return typeNode;
}

// ─── Type-Specific Converters ─────────────────────────────────────────────

function stringSchemaToType(schema: NormalizedSchema, ctx: SchemaContext): ContractTypeNode {
    // `decimal` carries its constraints in extensions rather than in `minimum`/`maximum`, and its
    // `pattern` is derived from `scale` — reimporting that pattern as a `regex=` modifier would
    // both duplicate the constraint and stop the value round-tripping to the same `.ck` source.
    if (schema.format === 'decimal') {
        const mods: Partial<ScalarTypeNode> = {};
        if (schema['x-contractkit-min'] !== undefined) mods.min = schema['x-contractkit-min'];
        if (schema['x-contractkit-max'] !== undefined) mods.max = schema['x-contractkit-max'];
        if (schema['x-contractkit-scale'] !== undefined) mods.scale = schema['x-contractkit-scale'];
        return { kind: 'scalar', name: 'decimal', ...mods };
    }

    // `bigint` is a digit string on the wire, so plugin-docs writes it as `type: string` with a
    // `pattern` and its bounds in the same extensions `decimal` uses. Like decimal's, that pattern
    // is implied by the scalar and must not come back as a `regex=` modifier.
    if (schema.format === 'bigint') {
        const mods: Partial<ScalarTypeNode> = {};
        if (schema['x-contractkit-min'] !== undefined) mods.min = BigInt(schema['x-contractkit-min']);
        if (schema['x-contractkit-max'] !== undefined) mods.max = BigInt(schema['x-contractkit-max']);
        return { kind: 'scalar', name: 'bigint', ...mods };
    }

    // Check format first
    if (schema.format) {
        const scalarName = FORMAT_TO_SCALAR[schema.format];
        if (scalarName) {
            return { kind: 'scalar', name: scalarName };
        }
    }

    const mods: Partial<ScalarTypeNode> = {};
    if (schema.minLength !== undefined && schema.maxLength !== undefined && schema.minLength === schema.maxLength) {
        mods.len = schema.minLength;
    } else {
        if (schema.minLength !== undefined) mods.min = schema.minLength;
        if (schema.maxLength !== undefined) mods.max = schema.maxLength;
    }
    if (schema.pattern) {
        // A JSON Schema `pattern` is a search and `regex=` a full match, so an unanchored pattern
        // is rewritten to keep the spec's meaning. Many specs leave the anchors off by accident, so
        // say so: anchoring the result in the `.ck` file is the fix when a full match was meant.
        mods.regex = regexFromJsonSchemaPattern(schema.pattern);
        if (!regexHasAnchor(schema.pattern)) {
            ctx.warnings.info(ctx.path, `pattern /${schema.pattern}/ is unanchored, so it matches any value containing a match; imported as regex=/${mods.regex}/`);
        }
    }
    if (schema.format && !FORMAT_TO_SCALAR[schema.format]) mods.format = schema.format;

    return { kind: 'scalar', name: 'string', ...mods };
}

function integerSchemaToType(schema: NormalizedSchema): ContractTypeNode {
    const name: ScalarTypeNode['name'] = schema.format === 'int64' ? 'bigint' : 'int';
    const mods: Partial<ScalarTypeNode> = {};
    if (schema.minimum !== undefined) mods.min = schema.minimum;
    if (schema.maximum !== undefined) mods.max = schema.maximum;
    return { kind: 'scalar', name, ...mods };
}

function numberSchemaToType(schema: NormalizedSchema): ContractTypeNode {
    // A hand-written spec may say `type: number, format: decimal`. Honour the intent — an exact
    // decimal — even though we never emit that shape ourselves.
    if (schema.format === 'decimal') {
        const mods: Partial<ScalarTypeNode> = {};
        if (schema.minimum !== undefined) mods.min = String(schema.minimum);
        if (schema.maximum !== undefined) mods.max = String(schema.maximum);
        return { kind: 'scalar', name: 'decimal', ...mods };
    }
    const mods: Partial<ScalarTypeNode> = {};
    if (schema.minimum !== undefined) mods.min = schema.minimum;
    if (schema.maximum !== undefined) mods.max = schema.maximum;
    return { kind: 'scalar', name: 'number', ...mods };
}

function arraySchemaToType(schema: NormalizedSchema, ctx: SchemaContext): ContractTypeNode {
    // Tuple: prefixItems (OAS 3.1)
    if (schema.prefixItems && schema.prefixItems.length > 0) {
        return {
            kind: 'tuple',
            items: schema.prefixItems.map(s => schemaToTypeNode(s, ctx)),
        };
    }

    const item = schema.items ? schemaToTypeNode(schema.items, ctx) : { kind: 'scalar' as const, name: 'unknown' as const };
    const mods: { min?: number; max?: number } = {};
    if (schema.minItems !== undefined) mods.min = schema.minItems;
    if (schema.maxItems !== undefined) mods.max = schema.maxItems;

    return { kind: 'array', item, ...mods };
}

function objectSchemaToType(schema: NormalizedSchema, ctx: SchemaContext): ContractTypeNode {
    // Record type: additionalProperties with no named properties
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object' && !schema.properties) {
        return {
            kind: 'record',
            key: { kind: 'scalar', name: 'string' },
            value: schemaToTypeNode(schema.additionalProperties, ctx),
        };
    }

    // Object with properties → inline object or extracted model
    if (schema.properties) {
        return schemaToInlineObject(schema, ctx);
    }

    // Empty object
    return { kind: 'scalar', name: 'object' };
}

function schemaToInlineObject(schema: NormalizedSchema, ctx: SchemaContext): ContractTypeNode {
    const fields = schemaPropertiesToFields(schema, ctx);
    return { kind: 'inlineObject', fields };
}

// ─── Field Conversion ─────────────────────────────────────────────────────

function schemaPropertiesToFields(schema: NormalizedSchema, ctx: SchemaContext): FieldNode[] {
    const properties = schema.properties ?? {};
    const required = new Set(schema.required ?? []);
    const fields: FieldNode[] = [];

    for (const [name, propSchema] of Object.entries(properties)) {
        const propCtx = { ...ctx, path: `${ctx.path}/properties/${name}` };
        const fieldType = schemaToTypeNode(propSchema, propCtx);

        // Determine nullable from the type (if it's a union with null)
        let nullable = false;
        let effectiveType = fieldType;
        if (fieldType.kind === 'union') {
            const nonNull = fieldType.members.filter(m => !(m.kind === 'scalar' && m.name === 'null'));
            if (nonNull.length < fieldType.members.length) {
                nullable = true;
                effectiveType = nonNull.length === 1 ? nonNull[0]! : { kind: 'union', members: nonNull };
            }
        }

        const visibility = propSchema.readOnly ? ('readonly' as const) : propSchema.writeOnly ? ('writeonly' as const) : ('normal' as const);

        fields.push({
            name,
            optional: !required.has(name),
            nullable,
            visibility,
            type: effectiveType,
            default: fieldDefault(propSchema.default, effectiveType),
            deprecated: propSchema.deprecated,
            description: ctx.includeComments ? propSchema.description : undefined,
            loc: LOC,
        });
    }

    return fields;
}

// ─── Helpers ──────────────────────────────────────────────────────────────

/**
 * A property's `default`, as the `.ck` field default it came from.
 *
 * A `bigint` default is written as a digit string, to match the `type: string` the scalar is
 * documented as, but a `.ck` source spells it as a bare number (`= 5`), and parsing one produces a
 * `bigint`. Turning it back keeps a round trip byte-stable, and reading it with `BigInt()` keeps
 * the digits a `Number()` would round past 2**53.
 */
function fieldDefault(value: unknown, type: ContractTypeNode): FieldDefault | undefined {
    if (type.kind === 'scalar' && type.name === 'bigint' && typeof value === 'string' && /^-?\d+n?$/.test(value)) {
        return BigInt(value.replace(/n$/, ''));
    }
    return value as FieldDefault | undefined;
}

function normalizeTypeField(schema: NormalizedSchema): { baseType: string; nullable: boolean } | null {
    if (!schema.type) return null;

    if (typeof schema.type === 'string') {
        return { baseType: schema.type, nullable: false };
    }

    if (Array.isArray(schema.type)) {
        const types = schema.type as string[];
        const nonNull = types.filter(t => t !== 'null');
        const nullable = types.includes('null');
        if (nonNull.length === 1) {
            return { baseType: nonNull[0]!, nullable };
        }
        // Multiple non-null types — unusual but handle gracefully
        if (nonNull.length === 0) {
            return { baseType: 'null', nullable: false };
        }
        // Multiple types → treat as unknown
        return { baseType: nonNull[0]!, nullable };
    }

    return null;
}

function toUnion(schemas: NormalizedSchema[], ctx: SchemaContext): ContractTypeNode {
    const members = schemas.map(s => schemaToTypeNode(s, ctx));
    if (members.length === 1) return members[0]!;
    return { kind: 'union', members };
}

function toDiscriminatedUnion(schemas: NormalizedSchema[], discriminator: string, ctx: SchemaContext): ContractTypeNode {
    const members = schemas.map(s => schemaToTypeNode(s, ctx));
    if (members.length === 1) return members[0]!;
    return { kind: 'discriminatedUnion', discriminator, members };
}

/** JSON Schema keywords with no `.ck` counterpart, warned about rather than silently dropped. */
const UNREPRESENTABLE_KEYWORDS = ['exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'uniqueItems'] as const;

function warnUnsupported(schema: NormalizedSchema, ctx: SchemaContext): void {
    if (schema.xml) ctx.warnings.warn(ctx.path, 'xml metadata is not supported, skipping');
    if (schema.externalDocs) ctx.warnings.info(ctx.path, 'externalDocs is not supported, skipping');
    if (schema.not) ctx.warnings.warn(ctx.path, 'not keyword is not supported, skipping');
}

/**
 * Report constraints `.ck` has no vocabulary for.
 *
 * Its scalar and array arguments are `min`, `max`, `len`, `regex` and `format`. Folding
 * `exclusiveMinimum` into `min=` would be an off-by-one lie and `multipleOf` has no analogue at
 * all, so the constraint is reported as lost rather than approximated.
 */
function warnUnrepresentableConstraints(schema: NormalizedSchema, ctx: SchemaContext): void {
    for (const keyword of UNREPRESENTABLE_KEYWORDS) {
        if (schema[keyword] !== undefined) ctx.warnings.warn(ctx.path, `${keyword} has no .ck equivalent, dropping the constraint`);
    }
}

/**
 * Extract a named model from an inline object schema (used for request/response bodies).
 */
export function extractInlineModel(
    schema: NormalizedSchema,
    suggestedName: string,
    ctx: SchemaContext,
): { typeNode: ContractTypeNode; model?: ModelNode } {
    // If it's a $ref, just use the ref
    if (schema.$ref) {
        return { typeNode: schemaToTypeNode(schema, ctx) };
    }

    // If it's an object with properties, extract as a named model
    if (schema.properties || (schema.type === 'object' && schema.additionalProperties === undefined)) {
        // The extracted model is a `contract` body like any other, so references inside it are
        // subject to the same ordering problem an authored one would be.
        const fields = schemaPropertiesToFields(schema, { ...ctx, insideModel: true });
        const model: ModelNode = {
            kind: 'model',
            name: suggestedName,
            fields,
            description: ctx.includeComments ? schema.description : undefined,
            loc: LOC,
        };
        return {
            typeNode: { kind: 'ref', name: suggestedName },
            model,
        };
    }

    // Otherwise return the type node directly
    return { typeNode: schemaToTypeNode(schema, ctx) };
}

/**
 * Sanitize an OpenAPI schema name to a valid .ck identifier (PascalCase).
 */
export function sanitizeName(name: string, warnings: WarningCollector): string {
    // Replace dots, hyphens, spaces, and other invalid chars with word boundaries
    const cleaned = name
        .replace(/[^a-zA-Z0-9_$]/g, ' ')
        .split(/\s+/)
        .filter(Boolean)
        .map(part => part.charAt(0).toUpperCase() + part.slice(1))
        .join('');

    // `identStart` excludes digits, so a schema named "3DModel" would sanitize to something the
    // parser rejects. Prefix rather than drop the digit, which would collide names.
    const safe = /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;

    if (safe !== name) {
        warnings.info(`#/components/schemas/${name}`, `Schema name sanitized: "${name}" → "${safe}"`);
    }

    return safe || 'UnnamedSchema';
}
