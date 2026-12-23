# @contractkit/cli

## 0.14.0

### Minor Changes

- 855cbdc: `rootDir` resolves against the config file's directory instead of the current one, so `contractkit` works from a subfolder. If you pass `--config` a file in another directory and relied on the current directory as the root, set `rootDir` to point there.

    A `contractkit.config.json` that is not valid JSON is an error. It was skipped, and the CLI printed its help text as if there were no config.

### Patch Changes

- 7700e9f: A failed build no longer deletes generated files or marks changed ones as up to date. Plugins deleted stale outputs and saved their incremental manifest before the outcome was known, so with `cache` on, the next good build skipped the affected files and left them stale until `--force`.

    Plugins defer that work with `commitOutputs(ctx, { beforeWrite, afterWrite })`, new in core, over the optional `PluginContext.onCommit`. The CLI runs it only when the build succeeds. A host without `onCommit` gets the old behaviour.

- 7700e9f: `import-openapi` keeps every endpoint when two tags reduce to one filename, such as `User Accounts` and `user-accounts`, or any two tags with no ASCII letters. The later file replaced the earlier one; it is now numbered (`user-accounts-2.ck`).

    `import-openapi` and `openapi-to-markdown` exit 1 with a message when the spec is missing, malformed or not an object. They reported success with no files.

- 02cac0c: Update `glob`, `minimatch` and `@faker-js/faker` to versions without known vulnerabilities.
- 02cac0c: The guard on `http://` plugin extension URLs blocks an IPv4 address written inside an IPv6 one. `http://[::ffff:169.254.169.254]/` passed it, since the URL parser rewrites that to a hex form. It also blocks `100.64.0.0/10` and the other ranges that are not public.
- 0db57a6: A plugin extension URL connects only to the addresses that were checked. The host was looked up once for the check and again for the request, so a DNS server could answer the second with a private address.
- 855cbdc: Watch mode runs one build at a time and keeps watching after a build that throws. A `file://` plugin extension that points at a directory is a warning instead of a crash.
- Updated dependencies [7700e9f]
- Updated dependencies [7700e9f]
- Updated dependencies [855cbdc]
- Updated dependencies [02cac0c]
    - @contractkit/core@0.41.0
    - @contractkit/openapi-to-ck@0.13.1
    - @contractkit/plugin-docs@0.11.1

## 0.13.0

### Minor Changes

- b41fdc6: Add `contractkit openapi-to-markdown <spec>`, which renders an OpenAPI 2.0/3.0/3.1 spec as a single Markdown API reference headed by the spec's `info.title`. The spec is imported to `.ck` in memory and rendered by the `@contractkit/plugin-docs` markdown target, grouped by OpenAPI tag. Options: `-o/--output` (file, or `-` for stdout), `--split`, `--area-label <tag>=<label>`, `--no-comments`.

    `convertOpenApiToCk` now returns the spec's `title`, and `generateMarkdown` takes an optional `title` for the document heading (default `API Reference`).

### Patch Changes

- Updated dependencies [b41fdc6]
    - @contractkit/openapi-to-ck@0.13.0
    - @contractkit/plugin-docs@0.11.0

## 0.12.4

### Patch Changes

- Updated dependencies [a220b2b]
    - @contractkit/core@0.40.0
    - @contractkit/openapi-to-ck@0.12.17

## 0.12.3

### Patch Changes

- Updated dependencies [e5a622c]
- Updated dependencies [c7e1b49]
    - @contractkit/core@0.39.0
    - @contractkit/openapi-to-ck@0.12.16

## 0.12.2

### Patch Changes

- Updated dependencies [7e5e2f8]
    - @contractkit/core@0.38.0
    - @contractkit/openapi-to-ck@0.12.15

## 0.12.1

### Patch Changes

- 3f267db: Correct shipped READMEs and `llms.txt` against current behaviour. `servicePathTemplate` examples use `{kebab}` (the template supports `{name}` and `{kebab}`, not `{module}`), the core README documents `op.pluginExtensions` and the real `generateTargets` inputs, and the plugin lists name Fastify and `@contractkit/plugin-docs`. `@contractkit/plugin-kotlin`, `@contractkit/plugin-swift` and `@contractkit/plugin-csharp` now ship an `llms.txt` like the other packages.
- Updated dependencies [3f267db]
- Updated dependencies [c41b937]
    - @contractkit/core@0.37.0
    - @contractkit/openapi-to-ck@0.12.14

## 0.12.0

### Minor Changes

- 38507f9: `contractkit` now fails the build on a `decimal` in an undiscriminated union or a `decimal` response header. These checks ran only in the editor, so a CLI build accepted both. Core now exports `validateDecimal`.

### Patch Changes

- Updated dependencies [38507f9]
- Updated dependencies [5e405ca]
    - @contractkit/core@0.36.0
    - @contractkit/openapi-to-ck@0.12.13

## 0.11.10

### Patch Changes

- Updated dependencies [72873b2]
    - @contractkit/core@0.35.0
    - @contractkit/openapi-to-ck@0.12.12

## 0.11.9

### Patch Changes

- Updated dependencies [19d2ae1]
- Updated dependencies [fb11cdd]
    - @contractkit/core@0.34.0
    - @contractkit/openapi-to-ck@0.12.11

## 0.11.8

### Patch Changes

- Updated dependencies [059eec6]
    - @contractkit/core@0.33.0
    - @contractkit/openapi-to-ck@0.12.10

## 0.11.7

### Patch Changes

- Updated dependencies [8b299f6]
    - @contractkit/core@0.32.0
    - @contractkit/openapi-to-ck@0.12.9

## 0.11.6

### Patch Changes

- Updated dependencies [b1bb346]
    - @contractkit/core@0.31.1
    - @contractkit/openapi-to-ck@0.12.8

## 0.11.5

### Patch Changes

- Updated dependencies [a440886]
- Updated dependencies [153134e]
    - @contractkit/core@0.31.0
    - @contractkit/openapi-to-ck@0.12.7

## 0.11.4

### Patch Changes

- Updated dependencies [5674cf4]
    - @contractkit/openapi-to-ck@0.12.6

## 0.11.3

### Patch Changes

- b0f3778: Published builds no longer wrap every function in a `__name()` call, so a bundler can drop the
  exports it does not use. The shared tsconfig enabled `emitDecoratorMetadata`, which made tsup compile
  through swc with `keepNames` forced on, and nothing in the repo uses decorators. `@contractkit/core`
  shrinks by about 7%, and anything that bundles it, the VS Code extension included, no longer
  carries core functions it never calls.
- Updated dependencies [b0f3778]
    - @contractkit/core@0.30.1
    - @contractkit/openapi-to-ck@0.12.5

## 0.11.2

### Patch Changes

- Updated dependencies [17f4261]
    - @contractkit/core@0.30.0
    - @contractkit/openapi-to-ck@0.12.4

## 0.11.1

### Patch Changes

- 5b1873f: Compile `.ck` files in a deterministic order.

    `glob` returns matches in filesystem order, which varies between runs, between machines, and as
    files are added or removed. That order reached the plugins as the order of `contractRoots` and
    `opRoots`, and every generator walks those in sequence, so a rebuild with no source change could
    reorder whole sections of the generated OpenAPI spec, Markdown reference and SDK files. On a
    project with 98 contracts, three consecutive builds produced three different documents.

    Matches within a pattern are now sorted by code unit, which is locale-independent so a laptop and
    CI agree. Patterns keep their configured order and the first pattern to match a file still wins, so
    a config listing types before operations keeps that intent.

## 0.11.0

### Minor Changes

- 135947f: Add an optional `warn` channel to `PluginContext`, so a plugin can report a non-fatal problem against the build's diagnostics.

    Plugins previously had two options for a misconfiguration: emit something wrong and stay silent, or throw. Throwing is too blunt for a problem that affects one file — the CLI catches a `generateTargets` throw and continues to the next plugin, so a single bad path template would silently cost you that plugin's entire output.

    ```ts
    ctx.warn?.('output path contains an unresolved {area}', file, line);
    ```

    lands as `[plugin:typescript] output path contains an unresolved {area}` in the same diagnostics the rest of the build reports through.

    The member is **optional**, and callers should use `ctx.warn?.(…)`. `PluginContext` is constructed as an object literal by test harnesses and by third-party tooling, and a required member would break every one of them at compile time.

    `makePluginContext` takes the collector and the plugin name as a single argument, since a warning with no plugin name in it is not much use in a build log and the two should not be separable.

    No plugin calls it yet and no generated output changes.

### Patch Changes

- Updated dependencies [27af3f2]
- Updated dependencies [227c224]
- Updated dependencies [135947f]
- Updated dependencies [cb06aec]
    - @contractkit/core@0.29.0
    - @contractkit/openapi-to-ck@0.12.3

## 0.10.11

### Patch Changes

- Updated dependencies [74b8a28]
    - @contractkit/core@0.28.2
    - @contractkit/openapi-to-ck@0.12.2

## 0.10.10

### Patch Changes

- ffb2ec6: Ship an `llms.txt` in every package, so an AI assistant reading the package out of `node_modules` gets its exact name, a config block with real key names, the full option table, the programmatic API, and the mistakes specific to it — without needing the repo checked out.

    Correct several documented snippets that could not work as written. The five plugin READMEs named packages that do not exist (`@contractkit/contractkit-plugin-*`, and `-python-sdk` for the Python plugin) in both their install commands and their `contractkit.config.json` keys. `@contractkit/core`'s README exported `Diagnostics` and `validateOperation`, which are really `DiagnosticCollector` and `validateOp`, and gave the wrong signatures for three validation passes. `@contractkit/cli`'s README documented the OpenAPI importer as `contractkit openapi-to-ck --input <spec>`; it is `contractkit import-openapi <spec>`, with the path positional. `@contractkit/plugin-openapi` described its output as OpenAPI 3.0, but it emits 3.1.

- Updated dependencies [ffb2ec6]
    - @contractkit/core@0.28.1
    - @contractkit/openapi-to-ck@0.12.1

## 0.10.9

### Patch Changes

- Updated dependencies [e102a2c]
    - @contractkit/core@0.28.0
    - @contractkit/openapi-to-ck@0.12.0

## 0.10.8

### Patch Changes

- Updated dependencies [fd62377]
- Updated dependencies [7b3b270]
- Updated dependencies [841af6e]
- Updated dependencies [aea5e21]
- Updated dependencies [5dc2693]
    - @contractkit/openapi-to-ck@0.11.0
    - @contractkit/core@0.27.0

## 0.10.7

### Patch Changes

- ca1c139: Declare the MIT license explicitly: every package now ships a `LICENSE` file in its published tarball and sets `"license": "MIT"` in its manifest, so license scanners and registries report the terms correctly.
- Updated dependencies [ca1c139]
    - @contractkit/core@0.26.1
    - @contractkit/openapi-to-ck@0.10.2

## 0.10.6

### Patch Changes

- Updated dependencies [ab69718]
    - @contractkit/core@0.26.0
    - @contractkit/openapi-to-ck@0.10.1

## 0.10.5

### Patch Changes

- Updated dependencies [85d7566]
- Updated dependencies [90d19ee]
    - @contractkit/core@0.25.0
    - @contractkit/openapi-to-ck@0.10.0

## 0.10.4

### Patch Changes

- Updated dependencies [23e4beb]
    - @contractkit/core@0.24.0
    - @contractkit/openapi-to-ck@0.9.3

## 0.10.3

### Patch Changes

- 2bf01f1: Contain per-operation plugin `file://` reads and all generated-file writes/deletes within the project root, so a crafted `.ck` file can't read or overwrite files outside the repo. Add SSRF guardrails to `http(s)://` plugin-extension fetches (block private/loopback/link-local/metadata targets with DNS-rebinding protection, refuse redirects, and enforce a request timeout and response-size cap). Validate the HTTP response cache with a stored content hash and TTL, treating tampered, mismatched, or stale entries as misses.
- Updated dependencies [2bf01f1]
- Updated dependencies [2bf01f1]
    - @contractkit/core@0.23.0
    - @contractkit/openapi-to-ck@0.9.2

## 0.10.2

### Patch Changes

- 0d3b8e2: Add opt-in `sdk.scaffold` to the TypeScript plugin, which emits a starter `package.json` and `tsconfig.json` at the SDK `baseDir` so generated output is a buildable, publishable package. Dependencies are derived from the contracts (`zod` when `zod: true`; `luxon`/`@types/luxon` when a date/time scalar is used). Scaffold files are write-once: a new `ctx.emitFile(path, content, { ifAbsent: true })` option writes them only when absent and never overwrites or orphan-deletes them, so disabling `scaffold` or editing the files later is always safe.
- Updated dependencies [0d3b8e2]
    - @contractkit/core@0.22.0
    - @contractkit/openapi-to-ck@0.9.1

## 0.10.1

### Patch Changes

- Updated dependencies [fff30df]
    - @contractkit/core@0.21.0
    - @contractkit/openapi-to-ck@0.9.0

## 0.10.0

### Minor Changes

- bdebb9c: cli: orphan cleanup + compiler-version cache invalidation; core: shared validateProject
    - The CLI now deletes generated files whose owning plugin no longer claims them (plugin removed from config, renamed, or output set shrank). Cleanup is best-effort and never deletes a file emitted under another plugin in the same run.
    - Build cache is now stamped with a fingerprint of `@contractkit/cli`, `@contractkit/core`, and every loaded plugin's package version. A mismatch on load drops the cache, so a `pnpm update` of any codegen-affecting package forces a full rebuild instead of silently serving stale `.ts`.
    - `computePluginFingerprint` accepts an optional plugin version so a single plugin upgrade invalidates only its slice when the top-level fingerprint changes are noisy.
    - New `validateProject` helper in `@contractkit/core` runs parse + options-defaults + variable-substitution + decompose + cross-file `validateRefs`/`validateInheritance`/`validateOp` in one call. Designed to be the single source of truth for CLI and LSP semantics. The LSP can adopt it incrementally to surface cross-file diagnostics in the editor; the CLI keeps its inline pipeline for now so plugin `validate`/`transform` hooks continue to run between normalization and validation.

- 90f45ff: LSP cross-file diagnostics; CLI compiler-fingerprint helpers extracted
    - VS Code extension now surfaces cross-file diagnostics (unknown model refs, multi-base inheritance conflicts, operation-validation errors, options-block normalization warnings) directly in the editor. A new `ProjectValidator` debounces project-wide validation across all parsed `.ck` ASTs and merges its results with per-document parse diagnostics. Multi-config workspaces are supported via the existing `WorkspaceConfigCache`.
    - `@contractkit/core` `validateProject` accepts a new optional `getKeysForFile(filePath)` resolver so each file can use its own `contractkit.config.json` fallback keys. Falls through to the workspace-wide `fallbackKeys` when the resolver returns `undefined`. Strictly additive.
    - `@contractkit/cli` extracts the compiler-fingerprint helpers (`readNearestPackageVersion`, `computeCompilerFingerprint`) into a dedicated module with direct unit-test coverage. No behavior change.

### Patch Changes

- Updated dependencies [bdebb9c]
- Updated dependencies [90f45ff]
    - @contractkit/core@0.20.0
    - @contractkit/openapi-to-ck@0.8.2

## 0.9.7

### Patch Changes

- Updated dependencies [a049895]
    - @contractkit/core@0.19.0
    - @contractkit/openapi-to-ck@0.8.1

## 0.9.6

### Patch Changes

- Updated dependencies [dd8197b]
    - @contractkit/core@0.18.0
    - @contractkit/openapi-to-ck@0.8.0

## 0.9.5

### Patch Changes

- 14deb80: Skip writing generated files when the on-disk content already matches. Avoids spurious mtime bumps that triggered downstream rebuild cascades (tsc watch, vite, etc.) for plugins that emit unconditional global files (TS SDK barrels, aggregator, Bruno collections). The compile summary now reports written vs. unchanged counts.

## 0.9.4

### Patch Changes

- Updated dependencies [79af33b]
    - @contractkit/core@0.17.0
    - @contractkit/openapi-to-ck@0.7.8

## 0.9.3

### Patch Changes

- 4ac6d4d: Move plugin incremental-build manifests under the CLI cache directory (default `.contractkit/cache/`, configurable via `config.cache.dir`). Bruno's `.contractkit-bruno-manifest.json` (in the bruno-collection dir), Python's `.contractkit-python-manifest.json` (in the python-sdk dir), and TypeScript's `.contractkit-typescript-manifest.json` (at rootDir) now all live as `bruno-manifest.json` / `python-manifest.json` / `typescript-manifest.json` under `ctx.cacheDir`, alongside the CLI's existing `build.json` and HTTP cache. Output dirs no longer contain build state.

    `PluginContext` gains a `cacheDir: string` field. `runIncrementalCodegen` no longer takes a `manifestFilename` argument and no longer bundles the manifest into `filesToWrite` — the result's `manifest` is returned separately so plugins can persist it wherever they want. New helper `serializeIncrementalManifest(manifest)` produces the JSON form.

    After upgrading, the old in-output manifests can be deleted manually (or with `--force`); plugins will simply do a full regen on the first run since they won't find a manifest at the new path.

- Updated dependencies [4ac6d4d]
    - @contractkit/core@0.16.0
    - @contractkit/openapi-to-ck@0.7.7

## 0.9.2

### Patch Changes

- Updated dependencies [130d53b]
    - @contractkit/core@0.15.1
    - @contractkit/openapi-to-ck@0.7.6

## 0.9.1

### Patch Changes

- 10ca07b: Add per-output incremental caching to the Bruno, Python, and TypeScript plugins. Editing a single contract or operation no longer regenerates every output file — only the units whose transitive inputs actually changed are re-rendered, with the rest reused from a per-plugin manifest. `@contractkit/core` exposes the shared utility (`runIncrementalCodegen`, `parseIncrementalManifest`, `hashFingerprint`, `collectTransitiveModelRefs`, manifest types) for plugin authors. `PluginContext` gains a `cacheEnabled` flag so plugins can honor `--force` / `cache: false`.
- Updated dependencies [10ca07b]
    - @contractkit/core@0.15.0
    - @contractkit/openapi-to-ck@0.7.5

## 0.9.0

### Minor Changes

- a9e9ec0: Replace per-operation `pluginFiles` with structured `pluginExtensions`. The `plugins:` block on an operation now accepts JSON-like values (string, number, boolean, null, object, array) so each plugin owns its own schema for its entry. `file://` URLs in any string position are resolved relative to the `.ck` source file before plugins run, and `http://` / `https://` URLs are fetched via GET. `op.pluginExtensions` carries the resolved tree; the raw form lives at `op.plugins`. The Bruno plugin now expects `{ template: "file://..." }` (was a bare path string) and ships a `validateBrunoExtension` hook that fails compilation on unknown fields or non-string `template`.

    Plugins can now implement `validateExtension(value)` on the `ContractKitPlugin` interface to surface compilation-time errors/warnings on their entry.

    All CLI caching is unified under `<rootDir>/.contractkit/cache/` via a new `CacheService` class: `build.json` for file/plugin hashes and `http/<sha256(url)>` for fetched HTTP response bodies. The `cache: string` config field is reinterpreted as a custom cache **directory** (was a custom build-cache filename); previous file paths under `.contractkit-cache` and `.contractkit-http-cache/` are abandoned. Add `.contractkit/` to `.gitignore`.

### Patch Changes

- Updated dependencies [a9e9ec0]
    - @contractkit/core@0.14.0
    - @contractkit/openapi-to-ck@0.7.4

## 0.8.0

### Minor Changes

- d211c21: Allow `{{rootDir}}` and `{{configDir}}` inside plugin-config `keys` values.

    Values inside a plugin's `keys: { ... }` block in `contractkit.config.json` can now reference two built-in variables — `{{rootDir}}` and `{{configDir}}` — which the CLI substitutes at config load time with the resolved absolute paths. Useful when a plugin needs to point at an absolute path relative to the project root:

    ```json
    "@contractkit/plugin-bruno": {
        "keys": { "bruno": "{{rootDir}}/apps/api/contracts/bruno" }
    }
    ```

    Unknown built-ins emit a warning and substitute the literal string `undefined`. The `\{{name}}` escape works the same way it does inside `.ck` files.

## 0.7.0

### Minor Changes

- 7555412: Add `{{var}}` variable substitution in `.ck` files.

    Variables declared in a file's `options { keys: { ... } }` block can now be referenced from any string in the file as `{{name}}`. The CLI also collects a workspace-wide fallback map from each plugin entry's `options.keys` in `contractkit.config.json`, so an author can define a key once and use it across every `.ck` file.
    - `{{name}}` → resolved from `options.keys` first, then the plugin-config fallback. Unknown variables emit the literal string `undefined` and a warning (`Unknown variable '{{name}}'`).
    - `\{{name}}` → escapes the substitution; the literal characters `{{name}}` are emitted with no warning.

    Substitution runs as a post-parse normalization pass (after `applyOptionsDefaults`), so the prettier plugin still round-trips the source form.

    Example:

    ```
    options {
        keys: { bruno: "../../bruno" }
    }

    operation /auth/token: {
        post: {
            plugins: { bruno: "{{bruno}}/authentication/request.token.yml" }
            response: { 201: { application/json: AuthenticationToken } }
        }
    }
    ```

### Patch Changes

- Updated dependencies [7555412]
    - @contractkit/core@0.13.0
    - @contractkit/openapi-to-ck@0.7.3

## 0.6.0

### Minor Changes

- 876696f: Add a `plugins` block to operations for attaching external files to individual code-generators.

    ```
    post: {
        plugins: {
            bruno: "request-token.yml"
        }
    }
    ```

    Each entry maps a plugin name to a path relative to the contract's `.ck` file. The CLI resolves the path before plugins run and exposes the file content on the AST as `op.pluginFiles[name]`; missing files emit a warning. Plugins keyed by their own `name` can read their entry to override or augment generated output. The raw paths remain on `op.plugins` for round-trip use cases (the prettier plugin and VS Code syntax highlighting consume the raw form).

### Patch Changes

- 876696f: Print all warnings and errors once at the end of the run, after file writes, instead of interleaving them with intermediate compilation phases. Errors that previously appeared twice (once at parse-time, once at the end) now appear only at the bottom of the output where they're easier to spot.
- Updated dependencies [876696f]
    - @contractkit/core@0.12.0
    - @contractkit/openapi-to-ck@0.7.2

## 0.5.1

### Patch Changes

- Updated dependencies [c9f2166]
- Updated dependencies [9269093]
    - @contractkit/core@0.11.0
    - @contractkit/openapi-to-ck@0.7.1

## 0.5.0

### Minor Changes

- bbee232: prep for public release

### Patch Changes

- Updated dependencies [bbee232]
    - @contractkit/core@0.10.0
    - @contractkit/openapi-to-ck@0.7.0

## 0.4.1

### Patch Changes

- Updated dependencies [d13614c]
    - @maroonedsoftware/contractkit@0.9.0
    - @maroonedsoftware/openapi-to-ck@0.6.1

## 0.4.0

### Minor Changes

- 353aa10: Implement options-level header globals for request and response in the contract DSL. This update allows headers to be declared at the file level, merging them into every operation's request and response. Added normalization logic to handle header collisions and opt-out scenarios. Updated documentation and tests to reflect these changes, ensuring proper round-trip formatting and validation of headers.
- 888ded5: Enhance contract DSL with multi-base inheritance support and override modifier. This update introduces the ability to declare multiple base contracts, along with validation rules for field conflicts across bases. The `override` modifier is now required for redeclaring conflicting fields, and the documentation has been updated to reflect these changes. Tests have been added to ensure correct behavior for inheritance and modifier usage.

### Patch Changes

- Updated dependencies [353aa10]
- Updated dependencies [888ded5]
    - @maroonedsoftware/contractkit@0.8.0
    - @maroonedsoftware/openapi-to-ck@0.6.0

## 0.3.2

### Patch Changes

- Updated dependencies [9b13e28]
    - @maroonedsoftware/openapi-to-ck@0.5.0

## 0.3.1

### Patch Changes

- Updated dependencies [16ac3a7]
    - @maroonedsoftware/contractkit@0.7.0
    - @maroonedsoftware/openapi-to-ck@0.4.2

## 0.3.0

### Minor Changes

- d3ea773: Enhance model handling by introducing Output variants for response types in code generation. Updated functions to compute and collect models with Output variants, ensuring compatibility with serialization logic. Added tests to verify correct generation of Output types based on model configurations.

### Patch Changes

- Updated dependencies [d3ea773]
    - @maroonedsoftware/contractkit@0.6.0
    - @maroonedsoftware/openapi-to-ck@0.4.1

## 0.2.3

### Patch Changes

- Updated dependencies [181dadb]
    - @maroonedsoftware/openapi-to-ck@0.4.0
    - @maroonedsoftware/contractkit@0.5.0

## 0.2.2

### Patch Changes

- Updated dependencies [ada5f84]
    - @maroonedsoftware/openapi-to-ck@0.3.0
    - @maroonedsoftware/contractkit@0.4.0

## 0.2.1

### Patch Changes

- Updated dependencies [f396a68]
    - @maroonedsoftware/contractkit@0.3.0
    - @maroonedsoftware/openapi-to-ck@0.2.1

## 0.2.0

### Minor Changes

- db7345b: updating to contractkit as the org

### Patch Changes

- Updated dependencies [db7345b]
- Updated dependencies [6aa2aa0]
    - @contractkit/core@0.2.0
    - @contractkit/openapi-to-ck@0.2.0
