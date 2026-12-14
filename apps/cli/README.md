# @contractkit/cli

The `contractkit` binary — orchestrates parsing, plugin loading, incremental caching, and prettier formatting for `.ck` contract files.

## Installation

```bash
pnpm add -D @contractkit/cli
```

This package only handles file discovery, configuration, caching, and dispatch to plugins. **All code generation lives in plugins** that you list under `"plugins"` in `contractkit.config.json`.

## Usage

```bash
contractkit [options]

Options:
  -c, --config <path>  Path to config file (default: searches for contractkit.config.json)
  -w, --watch          Watch for changes and recompile
      --force          Skip incremental cache, recompile all
  -h, --help           Show help
```

The CLI walks upward from the current directory looking for `contractkit.config.json` if `-c` is not provided.

## Configuration

Create `contractkit.config.json` at your project root:

```json
{
    "rootDir": ".",
    "cache": true,
    "prettier": true,
    "patterns": ["contracts/**/*.ck"],
    "plugins": {
        "@contractkit/plugin-typescript": {
            "server": {
                "baseDir": "apps/api/",
                "zod": true,
                "output": {
                    "routes": "src/routes/{filename}.router.ts",
                    "types": "src/modules/{area}/types/{filename}.ts"
                },
                "servicePathTemplate": "#modules/{kebab}/{kebab}.service.js"
            }
        },
        "@contractkit/plugin-docs": {
            "openapi": {
                "baseDir": "docs/api/",
                "output": "openapi.yaml",
                "info": { "title": "My API", "version": "1.0.0" }
            }
        }
    }
}
```

### Top-level fields

| Field      | Type                | Description                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rootDir`  | `string`            | Base directory for resolving relative paths. Supports `~` for `$HOME`. Default: `.`                                                                                                                                                                                                                                                                                                                                                         |
| `cache`    | `boolean \| string` | Enable incremental compilation cache. Pass a string to use a custom cache filename. Default: `false`.                                                                                                                                                                                                                                                                                                                                       |
| `prettier` | `boolean`           | Format generated TypeScript files with the project's local prettier. Default: `false`.                                                                                                                                                                                                                                                                                                                                                      |
| `patterns` | `string[]`          | Glob patterns for `.ck` files to compile, relative to `rootDir`.                                                                                                                                                                                                                                                                                                                                                                            |
| `plugins`  | `object`            | Map of plugin package name → options. The CLI loads each key as a plugin and passes its value to the plugin as `ctx.options`. Any `keys: { ... }` entries inside a plugin's options are also merged into a workspace-wide fallback map for `{{var}}` substitution in `.ck` files (file-local `options.keys` still wins). The values themselves can reference the built-ins `{{rootDir}}` and `{{configDir}}` for the resolved config paths. |

## Incremental cache

When `"cache": true`, the CLI hashes each `.ck` file plus the resolved plugin config and skips files whose inputs haven't changed since the last run. Caches live under `.contractkit/cache/` (override the directory by passing a string for `cache`): `build.json` for build hashes, and `http/<sha256(url)>` for any fetched plugin extension HTTP responses. Use `--force` to bypass everything.

The build cache is stamped with a fingerprint of the `@contractkit/cli`, `@contractkit/core`, and every loaded plugin's package version. When any of those versions changes, the fingerprint no longer matches and the entire cache is dropped on the next run — a `pnpm update` of any codegen-affecting package forces a clean rebuild instead of silently serving stale generated files.

At the end of each run, the CLI also deletes any generated file that a previous run claimed but no plugin claims this run (because the plugin was removed from `contractkit.config.json`, renamed, or its output set shrank). Cleanup is best-effort: stale paths or permission failures log nothing and never fail the build, and the CLI never deletes a file emitted by another plugin in the same run.

## Built-in plugins

Each plugin is its own npm package, listed under `"plugins"`:

| Package                                                              | Generates                                                                                      |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [`@contractkit/plugin-typescript`](../../packages/plugin-typescript) | Koa or Fastify routers, TypeScript SDK clients, Zod schemas, plain TS types, MCP tool handlers |
| [`@contractkit/plugin-docs`](../../packages/plugin-docs)             | OpenAPI 3.1 YAML, a Markdown reference, a Mintlify site, a Docusaurus docs folder              |
| [`@contractkit/plugin-bruno`](../../packages/plugin-bruno)           | Bruno REST collection                                                                          |
| [`@contractkit/plugin-python`](../../packages/plugin-python)         | Python SDK client (Pydantic v2 + httpx)                                                        |
| [`@contractkit/plugin-kotlin`](../../packages/plugin-kotlin)         | Kotlin Multiplatform SDK client (Ktor + kotlinx.serialization)                                 |
| [`@contractkit/plugin-swift`](../../packages/plugin-swift)           | Swift SDK client (SwiftPM package, Codable + URLSession)                                       |
| [`@contractkit/plugin-csharp`](../../packages/plugin-csharp)         | C#/.NET SDK client (System.Text.Json + HttpClient, no NuGet dependencies)                      |

For writing your own plugin, see [@contractkit/core](../../packages/contractkit#plugin-api).

## Subcommands

Plugins can register additional CLI subcommands via the `command` hook. `@contractkit/openapi-to-ck` registers `import-openapi`, which converts an OpenAPI YAML or JSON spec back into `.ck` files. It ships as a dependency of the CLI, so the subcommand is available without any extra install or config. The spec path is positional:

```bash
contractkit import-openapi openapi.yaml --output contracts/
```

`openapi-to-markdown` renders an OpenAPI spec as a single Markdown API reference, without writing any `.ck` files. It runs the spec through `import-openapi` in memory and renders the result with the [`@contractkit/plugin-docs`](../../packages/plugin-docs) markdown target, so the document matches what a build of the imported contracts would produce. The heading is the spec's `info.title`, or `API Reference` when it has none. Endpoints and models are grouped by OpenAPI tag:

```bash
contractkit openapi-to-markdown openapi.yaml --output docs/api-reference.md --area-label pets="Pet Store"
```

Pass `-o -` to write the document to stdout. `--split single` drops the grouping by tag, and `--no-comments` leaves out the spec's descriptions.

Run `contractkit --help` to list registered subcommands.
