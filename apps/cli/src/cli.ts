#!/usr/bin/env node

// ─── Built-in command plugins ─────────────────────────────────────────────
// Each plugin may expose a `command` hook — the CLI dispatches subcommands
// to the first plugin whose command.name matches argv[2].
import { default as importOpenApiPlugin } from '@contractkit/openapi-to-ck/plugin';
import { default as openApiToMarkdownPlugin } from './commands/openapi-to-markdown.js';

import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { resolveFiles } from './resolve-files.js';
import {
    DiagnosticCollector,
    parseCk,
    decomposeCk,
    validateOp,
    validateRefs,
    validateInheritance,
    validateDecimal,
    applyOptionsDefaults,
    applyVariableSubstitution,
    computeModelsWithInput,
    computeModelsWithOutput,
} from '@contractkit/core';
import type { CommitHooks, ContractRootNode, OpRootNode, ContractKitPlugin } from '@contractkit/core';
import { loadConfig, mergeConfig, type PluginEntry } from './config.js';
import { CacheService, COMPILER_FINGERPRINT_KEY, computeHash } from './cache.js';
import { loadPlugins, makePluginContext, computePluginFingerprint, pluginOutputsExist } from './plugin.js';
import { computeCompilerFingerprintFromImportMeta } from './compiler-fingerprint.js';
import { resolvePluginExtensions } from './resolve-plugin-extensions.js';
import { assertWithinRoot, isOutsideRoot } from './path-utils.js';
import { serializeBuilds } from './watch.js';
import type { FileHashMap } from './cache.js';

// ─── Arg parsing ───────────────────────────────────────────────────────────

interface CliArgs {
    config?: string;
    watch: boolean;
    force: boolean;
    help: boolean;
}

const BUILTIN_COMMAND_PLUGINS = [importOpenApiPlugin, openApiToMarkdownPlugin];

function printHelp(): void {
    console.log('Usage: contractkit [command] [options]');
    console.log('');
    console.log('Commands:');
    for (const plugin of BUILTIN_COMMAND_PLUGINS) {
        if (plugin.command) {
            console.log(`  ${plugin.command.name.padEnd(20)} ${plugin.command.description}`);
        }
    }
    console.log('');
    console.log('Options:');
    console.log('  -c, --config <path>  Path to config file (default: contractkit.config.json)');
    console.log('  -w, --watch          Watch for changes and recompile');
    console.log('      --force          Skip cache and recompile all files');
    console.log('  -h, --help           Show this help message');
    console.log('');
    console.log('Configure patterns, output dirs, and plugins in contractkit.config.json.');
}

function parseArgs(argv: string[]): CliArgs {
    const args = argv.slice(2);
    let config: string | undefined;
    let watch = false;
    let force = false;
    let help = false;

    for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (arg === '--config' || arg === '-c') {
            config = args[++i];
        } else if (arg === '--watch' || arg === '-w') {
            watch = true;
        } else if (arg === '--force') {
            force = true;
        } else if (arg === '--help' || arg === '-h') {
            help = true;
        }
    }

    return { config, watch, force, help };
}

// ─── Fallback keys for {{var}} substitution ────────────────────────────────

/**
 * Built-in variables available inside plugin-config `keys` values. These let a
 * user write `"{{rootDir}}/path"` in `contractkit.config.json` and have the
 * absolute resolved root substituted in at load time.
 */
const FALLBACK_BUILTINS_RE = /\\\{\{(\w+)\}\}|\{\{(\w+)\}\}/g;

function substituteBuiltins(input: string, builtins: Record<string, string>, onMissing: (name: string) => void): string {
    if (!input.includes('{{')) return input;
    return input.replace(FALLBACK_BUILTINS_RE, (_match, escapedName: string | undefined, varName: string | undefined) => {
        if (escapedName !== undefined) return `{{${escapedName}}}`;
        const value = builtins[varName!];
        if (value === undefined) {
            onMissing(varName!);
            return 'undefined';
        }
        return value;
    });
}

function collectFallbackKeys(entries: PluginEntry[], builtins: Record<string, string>): Record<string, string> {
    const merged: Record<string, string> = {};
    for (const entry of entries) {
        const keys = entry.options?.['keys'];
        if (keys === undefined) continue;
        if (typeof keys !== 'object' || keys === null || Array.isArray(keys)) {
            console.warn(`  ⚠  [plugin:${entry.plugin}] 'keys' must be an object of string→string; ignoring.`);
            continue;
        }
        for (const [name, value] of Object.entries(keys)) {
            if (typeof value !== 'string') {
                console.warn(`  ⚠  [plugin:${entry.plugin}] 'keys.${name}' must be a string; ignoring.`);
                continue;
            }
            merged[name] = substituteBuiltins(value, builtins, missing => {
                console.warn(`  ⚠  [plugin:${entry.plugin}] 'keys.${name}' references unknown built-in '{{${missing}}}'.`);
            });
        }
    }
    return merged;
}

// ─── Prettier formatting ──────────────────────────────────────────────────

async function formatWithPrettier(results: { outPath: string; content: string }[]): Promise<void> {
    let prettier: typeof import('prettier');
    try {
        prettier = await import('prettier');
    } catch {
        console.warn('  ⚠  prettier not found — skipping format step');
        return;
    }
    for (const result of results) {
        try {
            const options = (await prettier.resolveConfig(result.outPath)) ?? {};
            result.content = await prettier.format(result.content, {
                ...options,
                filepath: result.outPath,
            });
        } catch {
            // Leave content unformatted if prettier fails (e.g. unsupported parser)
        }
    }
}

// ─── Main ─────────────────────────────────────────────────────────────────

/** `loadConfig`, reporting a broken config as the user's mistake it is rather than with a stack trace. */
function loadConfigOrExit(configPath?: string): ReturnType<typeof loadConfig> {
    try {
        return loadConfig(configPath);
    } catch (err) {
        console.error(`  ✗  ${(err as Error).message}`);
        process.exit(1);
    }
}

async function main() {
    const cliArgs = parseArgs(process.argv);

    if (cliArgs.help) {
        printHelp();
        process.exit(0);
    }

    // ── Built-in subcommand dispatch ──────────────────────────────────────
    const subcommand = process.argv[2];
    if (subcommand && !subcommand.startsWith('-')) {
        const matched = BUILTIN_COMMAND_PLUGINS.find(p => p.command?.name === subcommand);
        if (matched?.command) {
            const subArgs = process.argv.slice(3);
            if (subArgs.includes('--help') || subArgs.includes('-h')) {
                console.log(matched.command.usage);
                process.exit(0);
            }
            const { config: fileConfig, configDir } = loadConfigOrExit(cliArgs.config);
            const resolved = mergeConfig(fileConfig, { watch: false, force: false }, configDir);
            await matched.command.run(subArgs, { rootDir: resolved.rootDir, configDir });
            process.exit(0);
        }
        console.error(`Unknown command: "${subcommand}". Run "contractkit --help" for usage.`);
        process.exit(1);
    }

    const { config: fileConfig, configDir } = loadConfigOrExit(cliArgs.config);
    const config = mergeConfig(fileConfig, cliArgs, configDir);
    const plugins = await loadPlugins(config.plugins, config.configDir);

    // Merge `keys` from each plugin entry's options into a single workspace-wide fallback
    // map for `{{var}}` substitution. File-local `options { keys }` always wins; this map
    // catches anything that isn't defined per-file. Built-in variables (`rootDir`,
    // `configDir`) can be referenced inside the values themselves.
    const fallbackKeys = collectFallbackKeys(config.plugins, {
        rootDir: config.rootDir,
        configDir: config.configDir,
    });

    if (config.patterns.length === 0) {
        printHelp();
        process.exit(1);
    }

    const run = async () => {
        const files = await resolveFiles(config.patterns, config.rootDir);

        if (files.length === 0) {
            console.warn(`No matching files found for patterns:`, config.patterns.join(', '));
            return;
        }

        const diag = new DiagnosticCollector();
        const resolvedBase = resolve(config.rootDir);
        const cacheEnabled = config.cache.enabled && !config.force;
        const cacheService = new CacheService(resolvedBase, { enabled: cacheEnabled, dir: config.cache.dir });
        const compilerFingerprint = computeCompilerFingerprintFromImportMeta(plugins, import.meta.url);
        const cache: FileHashMap = cacheService.loadBuildCache(compilerFingerprint);
        const newCache: FileHashMap = { [COMPILER_FINGERPRINT_KEY]: compilerFingerprint };

        // ── Parse all .ck files ────────────────────────────────────────
        const allContracts: ContractRootNode[] = [];
        const allOps: OpRootNode[] = [];

        for (const filePath of files) {
            if (!filePath.endsWith('.ck')) {
                diag.warn(filePath, 0, `Skipping unknown file extension (expected .ck)`);
                continue;
            }

            const source = readFileSync(filePath, 'utf-8');
            newCache[filePath] = computeHash(source);

            let ckAst = parseCk(source, filePath, diag);
            // Merge options-level header globals into each operation before plugins run,
            // so transform/validate hooks see the fully-resolved AST.
            applyOptionsDefaults(ckAst, diag);
            applyVariableSubstitution(ckAst, diag, fallbackKeys);

            // Plugin: validate + transform hooks (run before decompose and cross-file validation)
            for (const { plugin, entry } of plugins) {
                const ctx = makePluginContext(entry, config, cacheEnabled, cacheService.root, undefined, { diag, pluginName: plugin.name });
                if (plugin.validate) {
                    try {
                        await plugin.validate(ckAst, ctx);
                    } catch (err) {
                        diag.error(filePath, 0, `[plugin:${plugin.name}] ${(err as Error).message}`);
                    }
                }
                if (plugin.transform) {
                    try {
                        ckAst = await plugin.transform(ckAst, ctx);
                    } catch (err) {
                        diag.error(filePath, 0, `[plugin:${plugin.name}] ${(err as Error).message}`);
                    }
                }
            }

            const { contract, op } = decomposeCk(ckAst);
            if (contract.models.length > 0) allContracts.push(contract);
            if (op.routes.length > 0) allOps.push(op);
        }

        // ── Resolve plugin extension URL references (file:// and http(s)://) ──
        await resolvePluginExtensions(allOps, resolvedBase, diag, { httpCache: cacheService.httpCache() });

        // ── Per-plugin extension validation ───────────────────────────
        const validatorsByName = new Map<string, NonNullable<ContractKitPlugin['validateExtension']>>();
        for (const { plugin } of plugins) {
            if (plugin.validateExtension) validatorsByName.set(plugin.name, plugin.validateExtension);
        }
        for (const root of allOps) {
            for (const route of root.routes) {
                for (const op of route.operations) {
                    if (!op.pluginExtensions) continue;
                    for (const [name, value] of Object.entries(op.pluginExtensions)) {
                        const validator = validatorsByName.get(name);
                        if (!validator) continue;
                        const result = validator(value);
                        if (!result) continue;
                        if (result.errors) {
                            for (const msg of result.errors) {
                                diag.error(root.file, op.loc.line, `plugins.${name}: ${msg}`);
                            }
                        }
                        if (result.warnings) {
                            for (const msg of result.warnings) {
                                diag.warn(root.file, op.loc.line, `plugins.${name}: ${msg}`);
                            }
                        }
                    }
                }
            }
        }

        // ── Compute cross-file semantics ───────────────────────────────
        // modelsWithInput: which model names need an Input variant (have readonly/writeonly
        // fields, or transitively reference models that do). Used by all code generators.
        const modelsWithInput = computeModelsWithInput(allContracts.flatMap(r => r.models));
        // modelsWithOutput: which model names need an Output variant (have format(output=...),
        // or transitively reference models that do). Used by codegen for the post-transform
        // wire shape on response bodies.
        const modelsWithOutput = computeModelsWithOutput(allContracts.flatMap(r => r.models));

        // ── Dependency fingerprint ─────────────────────────────────────
        const depsFingerprint = computeHash([...modelsWithInput].sort().join(',') + '|' + [...modelsWithOutput].sort().join(','));
        const depsChanged = cacheEnabled && cache['__deps__'] !== depsFingerprint;
        newCache['__deps__'] = depsFingerprint;

        if (diag.hasErrors()) {
            diag.report();
            console.error('\nCompilation failed.');
            process.exitCode = 1;
            return;
        }

        // ── Cross-file validation ──────────────────────────────────────
        validateRefs(allContracts, allOps, diag);
        validateInheritance(allContracts, diag);
        validateDecimal(allContracts, allOps, diag);

        for (const op of allOps) {
            validateOp(op, diag);
        }

        // ── Generate via plugins ───────────────────────────────────────
        const results: { outPath: string; content: string; ifAbsent?: boolean }[] = [];
        const commitHooks: CommitHooks[] = [];

        for (const { plugin, entry, version } of plugins) {
            if (!plugin.generateTargets) continue;

            const optionsSuffix = entry.options && Object.keys(entry.options).length > 0 ? `:${JSON.stringify(entry.options)}` : '';
            const cacheKey = plugin.cacheKey ? `${plugin.cacheKey}${optionsSuffix}` : undefined;
            if (cacheKey && !config.force && cacheEnabled && !depsChanged) {
                const fingerprint = computePluginFingerprint(newCache, cacheKey, version);
                if (cache[`__plugin_${cacheKey}__`] === fingerprint && pluginOutputsExist(cache, cacheKey)) {
                    console.log(`  -  [plugin:${plugin.name}] (unchanged)`);
                    newCache[`__plugin_${cacheKey}__`] = fingerprint;
                    newCache[`__plugin_${cacheKey}__files__`] = cache[`__plugin_${cacheKey}__files__`] ?? '';
                    continue;
                }
            }

            const pluginEmitted: { outPath: string; content: string; ifAbsent?: boolean }[] = [];
            const ctx = makePluginContext(
                entry,
                config,
                cacheEnabled,
                cacheService.root,
                (outPath, content, opts) => {
                    pluginEmitted.push({ outPath, content, ifAbsent: opts?.ifAbsent });
                },
                { diag, pluginName: plugin.name },
                hooks => commitHooks.push(hooks),
            );

            try {
                await plugin.generateTargets(
                    {
                        contractRoots: allContracts,
                        opRoots: allOps,
                        modelsWithInput,
                        modelsWithOutput,
                    },
                    ctx,
                );
            } catch (err) {
                diag.error('', 0, `[plugin:${plugin.name}] generateTargets failed: ${(err as Error).message}`);
                continue;
            }

            results.push(...pluginEmitted);

            if (cacheKey) {
                newCache[`__plugin_${cacheKey}__`] = computePluginFingerprint(newCache, cacheKey, version);
                // ifAbsent (scaffold) files are user-owned starter files: exclude them
                // from orphan tracking so disabling the feature never deletes them.
                newCache[`__plugin_${cacheKey}__files__`] = pluginEmitted
                    .filter(f => !f.ifAbsent)
                    .map(f => f.outPath)
                    .join('|');
            }
        }

        if (diag.hasErrors()) {
            diag.report();
            console.error('\nCompilation failed.');
            process.exitCode = 1;
            return;
        }

        // ── Format with prettier (opt-in) ────────────────────────────
        if (config.prettier && results.length > 0) {
            await formatWithPrettier(results);
        }

        // ── Write output files ──────────────────────────────────────
        mkdirSync(resolvedBase, { recursive: true });

        // Containment backstop: a `.ck`-derived template var must never steer a
        // write outside the project root, no matter which plugin emitted it. Checked
        // for every file up front, so a refusal leaves the previous output untouched.
        for (const { outPath } of results) assertWithinRoot(resolvedBase, outPath);

        for (const hooks of commitHooks) hooks.beforeWrite?.();

        let writtenCount = 0;
        for (const { outPath, content, ifAbsent } of results) {
            // Scaffold files are written once and never overwritten thereafter.
            if (ifAbsent && existsSync(outPath)) continue;
            if (existsSync(outPath) && readFileSync(outPath, 'utf-8') === content) continue;
            mkdirSync(dirname(outPath), { recursive: true });
            writeFileSync(outPath, content, 'utf-8');
            console.log(`  ✓  ${outPath}`);
            writtenCount++;
        }

        for (const hooks of commitHooks) hooks.afterWrite?.();

        // ── Orphan cleanup ──────────────────────────────────────────
        // Files emitted by a previous run but no longer claimed by any plugin
        // this run (because the plugin was removed, renamed, or its output set
        // shrank). Cached plugins also write their files into newCache, so the
        // new file set is the union of fresh emits and reused cache entries.
        const collectPluginFiles = (map: FileHashMap): Set<string> => {
            const out = new Set<string>();
            for (const [key, value] of Object.entries(map)) {
                if (!key.startsWith('__plugin_') || !key.endsWith('__files__')) continue;
                if (typeof value !== 'string') continue;
                for (const f of value.split('|').filter(Boolean)) out.add(f);
            }
            return out;
        };
        const prevFiles = collectPluginFiles(cache);
        const newFiles = collectPluginFiles(newCache);
        let orphanedCount = 0;
        for (const file of prevFiles) {
            if (newFiles.has(file)) continue;
            // Containment backstop: never unlink a path outside the project root
            // (a poisoned manifest entry must not delete arbitrary files). Skip
            // rather than throw so one bad entry can't abort the rest of cleanup.
            if (isOutsideRoot(resolvedBase, file)) {
                console.warn(`  ⚠  refusing to delete path outside project root: ${file}`);
                continue;
            }
            if (!existsSync(file)) continue;
            try {
                unlinkSync(file);
                console.log(`  ✗  ${file} (orphaned)`);
                orphanedCount++;
            } catch {
                // best-effort: stale paths or permission issues should not fail the build
            }
        }

        // Save cache
        if (config.cache.enabled) {
            cacheService.saveBuildCache(newCache);
        }

        // Report all collected warnings/errors after file writes so they
        // appear at the bottom of the output and are easy to spot.
        diag.report();

        const orphanedNote = orphanedCount > 0 ? `, ${orphanedCount} orphaned` : '';
        console.log(`\nCompiled ${results.length} file(s) (${writtenCount} written, ${results.length - writtenCount} unchanged${orphanedNote}).`);
    };

    if (!config.watch) {
        await run();
    } else {
        const build = serializeBuilds(run, err => console.error('Unexpected error:', err));
        await build();

        const { watch } = await import('node:fs');
        const watchFiles = await resolveFiles(config.patterns, config.rootDir);
        const allDirs = new Set(watchFiles.map(f => dirname(f)));
        console.log('\nWatching for changes...');
        for (const dir of allDirs) {
            const watcher = watch(dir, { recursive: false }, (_event, filename) => {
                if (!filename) return;
                const full = join(dir, filename);
                if (!full.endsWith('.ck')) return;
                console.log(`\nChange detected: ${filename}`);
                void build();
            });
            // Such as the directory being deleted. Unhandled, it would end the process.
            watcher.on('error', err => console.warn(`  ⚠  stopped watching ${dir}: ${(err as Error).message}`));
        }
    }
}

main().catch(err => {
    console.error('Unexpected error:', err);
    process.exit(1);
});
