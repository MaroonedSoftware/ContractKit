import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import type { ConvertOptions, ConvertResult, NormalizedDocument } from './types.js';
import { WarningCollector } from './warnings.js';
import { normalize } from './normalize.js';
import { detectCircularRefs } from './circular-refs.js';
import { schemasToModels, sanitizeName } from './schema-to-ast.js';
import type { SchemaContext } from './schema-to-ast.js';
import { pathsToRoutes } from './paths-to-ast.js';
import { splitByTag, mergeIntoSingle } from './tag-splitter.js';
import { astToCk } from './ast-to-ck.js';
import type { NormalizedSchema } from './types.js';
import type { ModelNode } from '@contractkit/core';
import { parseCk, decomposeCk, validateRefs, DiagnosticCollector } from '@contractkit/core';

/**
 * Convert an OpenAPI spec (2.0, 3.0, or 3.1) to Contract Kit .ck source files.
 */
export async function convertOpenApiToCk(options: ConvertOptions): Promise<ConvertResult> {
    const { split = 'by-tag', includeComments = true, errorResponses = 'documented' } = options;
    const warnings = new WarningCollector(options.onWarning);

    // Step 1: Parse the input into a document object
    const rawDoc = await parseInput(options.input);

    // Step 2: Normalize to 3.1 shape
    const doc = normalize(rawDoc, warnings);

    // Step 3: Sanitize schema names
    const schemas = sanitizeSchemaNames(doc, warnings);

    // Step 4: Detect circular references
    const circularRefs = detectCircularRefs(schemas);

    // Step 5: Convert schemas to model AST nodes
    const extractedModels: ModelNode[] = [];
    const schemaCtx: SchemaContext = {
        circularRefs,
        warnings,
        path: '#/components/schemas',
        includeComments,
        namedSchemas: schemas,
        extractedModels,
        inlineCounter: 0,
        insideModel: true,
    };

    const models = schemasToModels(schemas, schemaCtx);

    // Step 6: Convert paths to route AST nodes
    const { routes, routeTags } = pathsToRoutes(doc, {
        circularRefs,
        warnings,
        includeComments,
        namedSchemas: schemas,
        extractedModels,
        globalSecurity: doc.security,
        errorResponses,
    });

    // Models extracted from inline request/response body schemas arrive during step 6, after
    // `schemasToModels` has already read the array — without this they are referenced by the
    // generated operations and never defined.
    const known = new Set(models.map(m => m.name));
    for (const extracted of extractedModels) {
        if (known.has(extracted.name)) continue;
        known.add(extracted.name);
        models.push(extracted);
    }

    // Step 7: Split or merge
    const files = new Map<string, string>();

    if (split === 'by-tag') {
        const ckRoots = splitByTag(models, routes, routeTags);
        for (const [filename, root] of ckRoots) {
            files.set(filename, astToCk(root));
        }
    } else {
        const root = mergeIntoSingle(models, routes);
        files.set('api.ck', astToCk(root));
    }

    // Step 8: Check what we are about to hand back actually compiles
    checkGeneratedFiles(files, warnings);

    // Read from the raw document: `normalize` fills a missing title with a placeholder.
    const rawTitle = (rawDoc.info as { title?: unknown } | undefined)?.title;
    const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : undefined;

    return { files, warnings: warnings.warnings, ...(title ? { title } : {}) };
}

/**
 * Re-parse the generated files and report anything that does not survive.
 *
 * The converter builds core AST nodes and prints them, so a bug in either half produces `.ck`
 * that will not compile — and, because the output is written straight to disk, the first sign of
 * it is an error in the user's own build. Spec content is more adversarial than anything a
 * hand-written contract contains (patterns full of punctuation, descriptions full of newlines,
 * schema names that are not identifiers), so it is worth the round trip to find out here.
 *
 * Reference validation runs across all the files together, because `by-tag` deliberately splits
 * a model into one file and its users into another. Parsing alone is not enough: a reference to
 * a contract that was never emitted is perfectly good syntax, which is exactly how the importer
 * shipped operations pointing at inline body models it had dropped.
 */
function checkGeneratedFiles(files: Map<string, string>, warnings: WarningCollector): void {
    const diag = new DiagnosticCollector();
    const roots = [];
    for (const [filename, text] of files) {
        roots.push(parseCk(text, filename, diag));
    }
    const parsed = !diag.hasErrors();

    if (parsed) {
        const decomposed = roots.map(decomposeCk);
        validateRefs(
            decomposed.map(d => d.contract),
            decomposed.map(d => d.op),
            diag,
        );
    }

    for (const d of diag.getAll()) {
        // An undefined model is only a warning in a build, where the contract may be on its way. Here
        // the files are all there will be, so it means the spec, or this converter, left one out.
        const problem = d.severity === 'error' ? 'is not valid' : 'may not work as written';
        warnings.warn(d.file, `generated .ck ${problem} (line ${d.line}): ${d.message}`);
    }
}

// ─── Input Parsing ────────────────────────────────────────────────────────

/**
 * Read the spec from a parsed document, a file path, or JSON/YAML text.
 *
 * @throws When a named file cannot be read, or the text is not a JSON or YAML mapping. A path that
 *   does not exist is itself valid YAML (a plain string), so without the mapping check a typo in the
 *   path converts "successfully" to zero files.
 */
async function parseInput(input: string | Record<string, unknown>): Promise<Record<string, unknown>> {
    // Already a parsed object
    if (typeof input === 'object') {
        return input;
    }

    let content: string;
    let readError: Error | undefined;
    try {
        content = readFileSync(input, 'utf-8');
    } catch (err) {
        // Not a readable file, so take the input as the document itself
        content = input;
        readError = err as Error;
    }

    const source = readError ? 'the OpenAPI document' : input;
    let doc: unknown;
    try {
        doc = parseJsonOrYaml(content);
    } catch (err) {
        throw new Error(`Failed to parse ${source}: ${(err as Error).message}`, { cause: err });
    }
    if (doc !== null && typeof doc === 'object' && !Array.isArray(doc)) return doc as Record<string, unknown>;

    // A single line that is no document was meant as a path.
    if (readError && !input.trim().includes('\n')) {
        throw new Error(`Failed to read OpenAPI spec: ${readError.message}`, { cause: readError });
    }
    throw new Error(`Failed to parse ${source}: expected a JSON or YAML object at the top level`);
}

function parseJsonOrYaml(content: string): unknown {
    // Try JSON first (faster)
    try {
        return JSON.parse(content);
    } catch {
        // Fall back to YAML
        return parseYaml(content);
    }
}

// ─── Schema Name Sanitization ─────────────────────────────────────────────

function sanitizeSchemaNames(doc: NormalizedDocument, warnings: WarningCollector): Record<string, NormalizedSchema> {
    const original = doc.components?.schemas ?? {};
    const sanitized: Record<string, NormalizedSchema> = {};
    const nameMap = new Map<string, string>(); // original → sanitized

    for (const name of Object.keys(original)) {
        const clean = sanitizeName(name, warnings);
        if (sanitized[clean]) {
            warnings.warn(`#/components/schemas/${name}`, `Name collision after sanitization: "${name}" and another schema both map to "${clean}"`);
            // Disambiguate with a suffix
            let i = 2;
            while (sanitized[`${clean}${i}`]) i++;
            nameMap.set(name, `${clean}${i}`);
            sanitized[`${clean}${i}`] = original[name] as NormalizedSchema;
        } else {
            nameMap.set(name, clean);
            sanitized[clean] = original[name] as NormalizedSchema;
        }
    }

    // Update $refs in the document to use sanitized names
    if (nameMap.size > 0) {
        updateRefs(doc, nameMap);
    }

    return sanitized;
}

function updateRefs(obj: unknown, nameMap: Map<string, string>): void {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
        for (const item of obj) updateRefs(item, nameMap);
        return;
    }

    const record = obj as Record<string, unknown>;
    if (typeof record.$ref === 'string') {
        const match = record.$ref.match(/^#\/components\/schemas\/(.+)$/);
        if (match?.[1] && nameMap.has(match[1])) {
            record.$ref = `#/components/schemas/${nameMap.get(match[1])}`;
        }
    }

    for (const value of Object.values(record)) {
        updateRefs(value, nameMap);
    }
}
