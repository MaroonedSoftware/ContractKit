import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { applyOptionsDefaults, decomposeCk, DiagnosticCollector, parseCk } from '@contractkit/core';
import type { CommandContext, ContractKitPlugin, ContractRootNode, Diagnostic, OpRootNode } from '@contractkit/core';
import { convertOpenApiToCk, type Warning } from '@contractkit/openapi-to-ck';
import { generateMarkdown } from '@contractkit/plugin-docs';

export interface OpenApiToMarkdownOptions {
    /** File path, JSON/YAML string, or pre-parsed OpenAPI document. */
    input: string | Record<string, unknown>;
    /** `by-tag` groups endpoints and models under one section per OpenAPI tag. Default: `by-tag`. */
    split?: 'single' | 'by-tag';
    /** Carry OpenAPI descriptions into the document. Default: `true`. */
    includeComments?: boolean;
    /** Display names for tag sections, keyed by tag: `{ "pets": "Pet Store" }`. */
    areaLabels?: Record<string, string>;
    onWarning?: (warning: Warning) => void;
}

export interface OpenApiToMarkdownResult {
    markdown: string;
    warnings: Warning[];
    /** Errors from compiling the intermediate `.ck`. When non-empty, `markdown` is empty. */
    errors: Diagnostic[];
}

/**
 * OpenAPI → Markdown, by way of `.ck`.
 *
 * Rather than a second Markdown renderer that reads OpenAPI directly, the spec goes through the
 * importer and then the same normalization a build runs, and is rendered by plugin-docs' markdown
 * target. The output therefore matches what `contractkit` would emit for the imported contracts,
 * and any fix to either half reaches this command too. No `.ck` file is written.
 */
export async function convertOpenApiToMarkdown(options: OpenApiToMarkdownOptions): Promise<OpenApiToMarkdownResult> {
    const converted = await convertOpenApiToCk({
        input: options.input,
        split: options.split ?? 'by-tag',
        includeComments: options.includeComments ?? true,
        onWarning: options.onWarning,
    });

    const diag = new DiagnosticCollector();
    const contractRoots: ContractRootNode[] = [];
    const opRoots: OpRootNode[] = [];
    for (const [filename, source] of converted.files) {
        const ast = parseCk(source, filename, diag);
        // Mirrors the CLI build: options-level header globals are merged before decomposing.
        // Variable substitution is skipped; the importer never emits `{{…}}` references.
        applyOptionsDefaults(ast, diag);
        const { contract, op } = decomposeCk(ast);
        contractRoots.push(contract);
        opRoots.push(op);
    }

    const errors = diag.getAll().filter(d => d.severity === 'error');
    if (errors.length > 0) return { markdown: '', warnings: converted.warnings, errors };

    const markdown = generateMarkdown({ contractRoots, opRoots, areaLabels: options.areaLabels, title: converted.title });
    return { markdown, warnings: converted.warnings, errors };
}

// ─── CLI command ──────────────────────────────────────────────────────────

interface Args {
    specPath: string;
    output: string;
    split: 'single' | 'by-tag';
    includeComments: boolean;
    areaLabels: Record<string, string>;
}

const USAGE = `Usage: contractkit openapi-to-markdown <spec-path> [options]

Render an OpenAPI 2.0/3.0/3.1 YAML or JSON spec as a single Markdown API reference.

Arguments:
  <spec-path>          Path to the OpenAPI spec file

Options:
  -o, --output <file>  Output file, or "-" for stdout (default: api-reference.md)
      --split <mode>   "by-tag" groups endpoints and models by OpenAPI tag; "single" puts
                       everything in one ungrouped list (default: by-tag)
      --area-label <tag>=<label>
                       Display name for a tag's section, e.g. --area-label pets="Pet Store".
                       Repeatable. Tags without one are humanized.
      --no-comments    Leave out OpenAPI descriptions
  -h, --help           Show this help message`;

function parseArgs(argv: string[]): Args | string {
    const args: Args = { specPath: '', output: 'api-reference.md', split: 'by-tag', includeComments: true, areaLabels: {} };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === '--output' || arg === '-o') {
            const val = argv[++i];
            if (!val) return `${arg} needs a value`;
            args.output = val;
        } else if (arg === '--split') {
            const val = argv[++i];
            if (val !== 'single' && val !== 'by-tag') return `--split must be "by-tag" or "single", got "${val ?? ''}"`;
            args.split = val;
        } else if (arg === '--area-label') {
            const val = argv[++i] ?? '';
            const eq = val.indexOf('=');
            if (eq <= 0) return `--area-label must look like <tag>=<label>, got "${val}"`;
            args.areaLabels[val.slice(0, eq)] = val.slice(eq + 1);
        } else if (arg === '--no-comments') {
            args.includeComments = false;
        } else if (arg === '-') {
            return 'reading the spec from stdin is not supported; pass a file path';
        } else if (arg.startsWith('-')) {
            return `unknown option "${arg}"`;
        } else if (!args.specPath) {
            args.specPath = arg;
        } else {
            return `unexpected argument "${arg}"`;
        }
    }

    if (!args.specPath) return 'missing <spec-path>';
    return args;
}

const plugin: ContractKitPlugin = {
    name: 'openapi-to-markdown',
    command: {
        name: 'openapi-to-markdown',
        description: 'Render an OpenAPI YAML/JSON spec as a Markdown API reference',
        usage: USAGE,
        async run(argv: string[], _ctx: CommandContext): Promise<void> {
            const parsed = parseArgs(argv);
            if (typeof parsed === 'string') {
                console.error(`Error: ${parsed}\n\n${USAGE}`);
                process.exit(1);
            }

            const toStdout = parsed.output === '-';
            // Keep stdout clean for the document itself when it is the destination.
            const log = toStdout ? console.error : console.log;
            log(`Converting ${parsed.specPath} → Markdown...`);

            const result = await convertOpenApiToMarkdown({
                input: resolve(parsed.specPath),
                split: parsed.split,
                includeComments: parsed.includeComments,
                areaLabels: parsed.areaLabels,
                onWarning: w => console.warn(`  ${w.severity === 'warn' ? '⚠' : 'ℹ'}  ${w.path}: ${w.message}`),
            }).catch((err: Error) => {
                console.error(`  ✗  ${err.message}`);
                process.exit(1);
            });

            if (result.errors.length > 0) {
                for (const d of result.errors) console.error(`  ✗  ${d.file}:${d.line}: ${d.message}`);
                console.error(`\nThe spec could not be converted: ${result.errors.length} error(s).`);
                process.exit(1);
            }

            if (toStdout) {
                process.stdout.write(result.markdown);
            } else {
                const outPath = resolve(parsed.output);
                mkdirSync(dirname(outPath), { recursive: true });
                writeFileSync(outPath, result.markdown, 'utf-8');
                log(`  ✓  ${outPath}`);
            }

            if (result.warnings.length > 0) log(`\n${result.warnings.length} warning(s) during conversion.`);
        },
    },
};

export default plugin;
