# Configuration

Create `contractkit.config.json` in your project root. The CLI itself only handles file discovery, caching, and prettier formatting — all code generation happens in **plugins** declared under `"plugins"`.

```json
{
    "rootDir": ".",
    "cache": true,
    "prettier": true,
    "patterns": ["contracts/types/**/*.ck", "contracts/operations/**/*.ck"],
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
            },
            "sdk": {
                "baseDir": "packages/sdk/",
                "name": "myapp",
                "output": {
                    "sdk": "src/{name}.sdk.ts",
                    "types": "src/{area}/types/{filename}.ts",
                    "clients": "src/{area}/{filename}.client.ts"
                }
            }
        },
        "@contractkit/plugin-docs": {
            "openapi": {
                "baseDir": "docs/api/",
                "output": "openapi.yaml",
                "info": { "title": "My API", "version": "1.0.0" },
                "servers": [{ "url": "https://api.example.com" }],
                "security": [{ "bearerAuth": [] }],
                "securitySchemes": {
                    "bearerAuth": { "type": "http", "scheme": "bearer", "bearerFormat": "JWT" }
                }
            },
            "markdown": {
                "baseDir": "docs/",
                "output": "api-reference.md"
            }
        }
    }
}
```

## Top-level fields

| Field      | Type                | Description                                                                                                                                                     |
| ---------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rootDir`  | `string`            | Base directory for resolving relative paths, itself relative to the config file. Supports `~` for `$HOME`. Default: `.`                                         |
| `cache`    | `boolean \| string` | Enable on-disk caching (build hashes + fetched HTTP responses). Pass a string to override the cache directory (default: `.contractkit/cache`). Default: `false` |
| `prettier` | `boolean`           | Format generated TypeScript files with your local prettier. Default: `false`                                                                                    |
| `patterns` | `string[]`          | Glob patterns for `.ck` files to compile, relative to `rootDir`                                                                                                 |
| `plugins`  | `object`            | Map of plugin package name → options. See plugins below.                                                                                                        |

## Built-in plugins

Each plugin is its own npm package and is loaded by listing it under `"plugins"`. The value of each entry is passed to the plugin as `ctx.options`.

| Package                          | Generates                                                                                      |
| -------------------------------- | ---------------------------------------------------------------------------------------------- |
| `@contractkit/plugin-typescript` | Koa or Fastify routers, TypeScript SDK clients, Zod schemas, plain TS types, MCP tool handlers |
| `@contractkit/plugin-docs`       | OpenAPI 3.1 YAML, a Markdown reference, a Mintlify site, and a Docusaurus docs folder          |
| `@contractkit/plugin-bruno`      | Bruno REST collection                                                                          |
| `@contractkit/plugin-python`     | Python SDK client (Pydantic v2 + httpx)                                                        |
| `@contractkit/plugin-kotlin`     | Kotlin Multiplatform SDK client (Ktor + kotlinx.serialization)                                 |
| `@contractkit/plugin-swift`      | Swift SDK client (SwiftPM package, Codable + URLSession)                                       |
| `@contractkit/plugin-csharp`     | C#/.NET SDK client (System.Text.Json + HttpClient)                                             |

### `@contractkit/plugin-typescript`

Has up to five optional sub-configs. Each is independent — include only the ones you need.

#### `server`

Generates server router files from `operation` declarations, targeting Koa or Fastify. Optionally also emits Zod schemas or plain TypeScript types from `contract` declarations (used for typing route handlers).

| Field                 | Type      | Description                                                                                                                  |
| --------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `baseDir`             | `string`  | Directory (relative to `rootDir`) where server files are written                                                             |
| `framework`           | `string`  | HTTP framework the routers target: `koa` (default) or `fastify`. Also selects the `mcp.router.ts` flavour.                   |
| `zod`                 | `boolean` | When true, `output.types` emits Zod schemas. When false/omitted, emits plain TypeScript interfaces.                          |
| `output.routes`       | `string`  | Path template for router files. Default: `{filename}.router.ts`                                                              |
| `output.types`        | `string`  | Path template for type/schema files                                                                                          |
| `servicePathTemplate` | `string`  | Import path template for service implementations. Supports `{name}` (`LedgerService` → `Ledger`) and `{kebab}` (→ `ledger`). |
| `includeInternal`     | `boolean` | Whether to emit handlers for `internal` operations. Default: `true`.                                                         |
| `validateResponses`   | `boolean` | Re-parse the service result against its response schema before writing `ctx.body`. Requires `zod: true`. Default: `false`.   |

##### `validateResponses`

Generated handlers always validate what comes _in_ — params, query, headers and request body all go
through `parseAndValidate`. `validateResponses` extends that to what goes _out_: the value the
service returns is re-parsed against the response schema declared in the contract, and the parsed
value is what reaches `ctx.body`.

```ts
const result: User = await service.getById(id);

ctx.status = 200;
ctx.type = 'application/json';
ctx.body = await parseAndValidate(result, User, 500);
```

It is opt-in, and off by default, for one reason worth understanding before you turn it on.
TypeScript only rejects excess properties on object _literals_, so a service that returns a database
row carrying columns the contract never declared satisfies `const result: User` today and quietly
ships them. Under the default `strict` object mode that becomes a 500 on every request, so expect
the first run with the flag on to surface real contract drift. Switching a model to `mode(strip)`
makes the extra keys disappear from the wire instead — the parsed value is what is written, so
stripping now has a visible effect on responses.

Requirements and limits:

- **`zod: true` is required.** Without it `output.types` emits plain interfaces, which are types with
  no runtime schema value to validate against. Setting `validateResponses` without it fails the
  build with an explicit error rather than emitting code that cannot compile.
- **`@maroonedsoftware/zod` 0.6.1 or later**, for the `statusCode` argument and its handling of it.
- **Failures are 500s, and the detail is log-only.** A service returning a shape its own contract
  rejects is a server fault, not a client one. At 5xx `parseAndValidate` puts the field-level map on
  the error's `internalDetails` rather than `details`, so `errorMiddleware` keeps it out of the
  response body — which does mean you need the app's error logging wired up to see _which_ field
  was wrong.
- **Bodies that reference a `format(input=…)` or `format(output=…)` model are skipped.** Those
  schemas transform keys between the wire casing and the developer-facing casing, and the service
  already returns the post-transform shape, so re-parsing it through the same schema would fail on
  every key. The skip follows model references transitively.
- **A status declaring several content types with _different_ body shapes is skipped.** When the
  shapes match (`image/png` and `image/jpeg` both `binary`) one schema covers them and validation
  applies as normal.

#### `sdk`

Generates a typed TypeScript HTTP client. Each operation file becomes a client class; an aggregator class plus a shared `sdk-options.ts` runtime helper file are emitted automatically. Operations marked `internal` are excluded from the SDK by default — set `includeInternal: true` for an internal-use SDK.

| Field             | Type      | Description                                                                                                                                                |
| ----------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseDir`         | `string`  | Directory (relative to `rootDir`) where SDK files are written                                                                                              |
| `name`            | `string`  | Used for the aggregator SDK class name (e.g. `"myapp"` → `MyappSdk`)                                                                                       |
| `zod`             | `boolean` | When true, `output.types` emits Zod schemas. When false/omitted, emits plain TypeScript interfaces.                                                        |
| `output.sdk`      | `string`  | Path template for the SDK aggregator file. Supports `{name}`. Default: `sdk.ts`                                                                            |
| `output.types`    | `string`  | Path template for SDK type files                                                                                                                           |
| `output.clients`  | `string`  | Path template for client class files                                                                                                                       |
| `includeInternal` | `boolean` | Whether to emit SDK methods for `internal` operations. Default: `false`.                                                                                   |
| `scaffold`        | `boolean` | Emit a starter `package.json` and `tsconfig.json` at `baseDir` so the SDK is a buildable package. Opt-in and **write-once** — see below. Default: `false`. |

When `scaffold: true`, the SDK output becomes a standalone, buildable package: a `package.json` (with a `build` script, `exports`, and dependency ranges) and a self-contained `tsconfig.json` are written at `baseDir`. Dependencies are derived from the contracts and the emitted operations: `zod` is added when `zod: true`, `luxon` (plus `@types/luxon`) when a surfaced model uses a `date`/`time`/`datetime`/`duration`/`interval` scalar or an emitted operation uses a `date`/`time`/`datetime`/`duration`, and `decimal.js` when either uses a `decimal`. These files are **written only when absent**: they are never overwritten on later builds and never removed by orphan cleanup, so once created they are yours to edit. Disabling `scaffold` later leaves your files untouched.

#### `zod` and `types`

Standalone generators that emit one Zod (or plain TS) file per `.ck` source file. Use these when you don't need a router or SDK — just schemas/types.

| Field     | Type     | Description                                                                                            |
| --------- | -------- | ------------------------------------------------------------------------------------------------------ |
| `baseDir` | `string` | Directory (relative to `rootDir`) where files are written                                              |
| `output`  | `string` | Path template. Default: `{filename}.schema.ts` (zod) or `{filename}.types.ts` (types) alongside source |

All path templates support `{filename}`, `{dir}`, any key from the source file's `options { keys: { ... } }` block (so `{area}` and `{subarea}` resolve to those values), and (for `output.sdk`) `{name}`. A variable with no value stays in the path literally and the plugin warns.

#### `mcp`

Turns `mcp`-flagged operations into a [`@maroonedsoftware/mcp`](https://github.com/MaroonedSoftware/ServerKit/tree/main/packages/mcp) tool server: one `@Injectable()` tool-handler class per operation, an aggregator that assembles the `McpToolHandlerMap`, and the `POST /mcp` route that mounts the dispatcher.

| Field                 | Type      | Description                                                                                                          |
| --------------------- | --------- | -------------------------------------------------------------------------------------------------------------------- |
| `baseDir`             | `string`  | Directory (relative to `rootDir`) where MCP files are written                                                        |
| `output.tools`        | `string`  | Path template for per-file tool handlers. Default: `{filename}.mcp.ts`                                               |
| `output.index`        | `string`  | Path for the aggregator. Default: `mcp.tools.ts`                                                                     |
| `output.router`       | `string`  | Path for the route file. Default: `mcp.router.ts`                                                                    |
| `output.types`        | `string`  | Path template for the **Zod schema** files tools import. Falls back to `server.output.types` or the `zod` sub-config |
| `emitRouter`          | `boolean` | Emit `mcp.router.ts`. Its framework follows `server.framework`. Default: `true`                                      |
| `path`                | `string`  | Mount path used in the emitted router. Default: `/mcp`                                                               |
| `servicePathTemplate` | `string`  | Import path template for service implementations                                                                     |
| `includeInternal`     | `boolean` | Expose operations marked `internal` as tools. Default: `false`                                                       |
| `security`            | `object`  | Guard on the emitted route. See below. Default: derived from the exposed tools                                       |
| `resolve`             | `string`  | When a tool resolves its service and `PolicyService`: `boot` or `perCall`. See below. Default: `boot`                |
| `catalog`             | `boolean` | Also generate an unlisted handler for every operation a tool can serve. See below. Default: `false`                  |

##### Resolving per call

A tool resolves its operation's service and `PolicyService` in one of two ways:

- `"boot"` (default): constructor injection, once, from the container the tool map is built from. Tools are singletons, so a request-scoped service resolved this way belongs to no request.
- `"perCall"`: the tool takes no constructor dependencies. `handle()` resolves both from the request's scoped container on the MCP context, the way the HTTP router resolves a service from `ctx.container`, so two concurrent calls each see their own actor.

```json
"mcp": { "resolve": "perCall" }
```

In per-call mode the emitted `mcp.router.ts` passes `container: ctx.container` (Koa) or `container: request.container` (Fastify) to `createMcpRequestContext`. A hand-written route must do the same, or the tool throws an error naming the fix. This needs a `@maroonedsoftware/mcp` whose `McpToolContext` carries `container`.

##### The catalog

With `"catalog": true`, every operation a tool can serve gets a handler, flagged `mcp:` or not, and `mcp.tools.ts` gains `registerMcpCatalog(container)` beside `registerMcpTools`. The catalog is an `McpToolCatalog`, a `McpToolHandlerMap` under its own token, since `McpToolHandlerMap` is already bound to the listed tools:

```typescript
registerMcpToolClasses(registry);
registry.register(McpToolHandlerMap).useFactory(registerMcpTools).asSingleton();
registry.register(McpToolCatalog).useFactory(registerMcpCatalog).asSingleton();
```

An operation flagged with a settings block that says `list: false` is in the catalog with its settings (description, hints, `confirm`) and stays out of `registerMcpTools`. Nothing lists the catalog in `tools/list`. It is for a meta tool you write, one that searches the API, say, which looks a handler up by name, reads its `definition`, and calls `handle()` the same way the dispatcher would. `registerMcpTools` still holds the flagged operations only.

An operation stays out of the catalog when it declares `mcp: exclude`, or when a tool cannot serve it: a multipart request, a response that is not JSON (audio, an HLS playlist), or a `format()` result. `internal` operations stay out unless `includeInternal` is set. Every handler is named the way a tool is (`mcp.name`, `sdk`, `name`, then method and path), and two operations deriving the same name are a generation error.

##### Security

An MCP tool is another way to invoke an operation, so it enforces the same `security` the operation's HTTP route does. Each generated handler opens with `requireMcpPolicy`, which validates the caller's session and asserts the policy, before it parses any arguments:

| Operation's effective `security` | Emitted in the tool handler                                                  |
| -------------------------------- | ---------------------------------------------------------------------------- |
| not declared                     | `requireMcpPolicy(context, this.policies, { policy: MFA_SATISFIED_POLICY })` |
| `none`                           | nothing — the tool is public                                                 |
| `{ policy: false }`              | `requireMcpPolicy(context, this.policies)` — a valid session, no policy      |
| `{ policy: name }`               | `requireMcpPolicy(context, this.policies, { policy: 'name' })`               |

The security cascades operation → route → file, the same way it does for a router. A tool that runs no check injects no `PolicyService`. In per-call mode, `this.policies` is `container.get(PolicyService)`.

Each tool's definition also reports that security in `_meta`, under `contractkit/security`, in the same vocabulary: `'none'`, or `{ policy }` with the policy the tool asserts (`false` for a bare session check, the `MFA_SATISFIED_POLICY` value for an operation that declares nothing). A meta tool that searches the tools can filter by it without a second source.

An operation with `mcp: { confirm: true }` adds `'contractkit/confirm': true` to the same `_meta`. The generated handler does not act on it: the server reads it from the definition and asks the person to confirm the call (for example through MCP elicitation) before dispatching, so every confirmed tool goes through the one gate. Tools without it carry no `contractkit/confirm` key.

The guard on the route itself closes the **mount**, not the tools: one `tools/call` reaches every registered tool. So the mount defaults to a bare session check, `requirePolicy({ policy: false })`, and drops to no guard at all when any exposed tool declares `security: none` — a single route cannot be stricter than the most permissive tool behind it without locking that tool out. Set `mcp.security` to override it, using the same vocabulary an operation does:

```json
"mcp": { "security": { "policy": "auth.session.assurance.level" } }
```

`"none"`, `{ "policy": false }` and `{ "policy": "name" }` are the three forms. This only decides where an unauthenticated caller is turned away — at the door or inside the tool — so it can never weaken a tool below what its contract declares.

##### Wiring the runtime

The generated code reads the session the authentication stack resolved, so the MCP route has to run behind it. Three things belong in your app, not in generated code:

- **A `bearer` scheme handler that authenticates the MCP caller.** `authenticationMiddleware` / `authenticationPlugin` resolve the `Authorization` header and then delete it, so nothing downstream can re-read the credential. ServerKit's `McpAuthenticationHandler` turns its shared MCP token into a session; chain it with your JWT handler via `ChainedAuthenticationHandler`, since a scheme holds one handler.
- **A policy override, if static-token callers must reach undeclared tools.** The session `McpAuthenticationHandler` mints carries no factors, so the default `MFA_SATISFIED_POLICY` gate rejects it. Re-register that policy to accept a session whose `claims.mcp` is true.
- **The tool classes and the aggregator on your `Registry`.** `registerMcpToolClasses(registry)` registers the classes; bind `registerMcpTools` to `McpToolHandlerMap` from a factory. See "Wiring the MCP tools" in the plugin README.

An error thrown inside a tool handler — `requireMcpPolicy`'s 401 or 403 — comes back as a JSON-RPC error in a 200 response, not as an HTTP status. The `WWW-Authenticate` header does not reach the client.

### `@contractkit/plugin-docs`

Every documentation output. Each key is one target, enabled by being present, the same way
plugin-typescript turns on `server` / `sdk` / `mcp`. Include only the ones you need.

```json
"@contractkit/plugin-docs": {
    "openapi":    { "baseDir": "docs/", "output": "openapi.yaml", "info": { "title": "Acme API" } },
    "markdown":   { "baseDir": "reference/", "output": "api-reference.md" },
    "mintlify":   { "baseDir": "docs/", "docs": { "theme": "mint" } },
    "docusaurus": { "baseDir": "site/docs/", "label": "API Reference" }
}
```

`areaLabels`, at the plugin level or on the `markdown`, `mintlify` or `docusaurus` target, names the
group an `area` becomes: `{ "openai": "OpenAI" }`. An area with no entry is humanized, which turns
`bankConnections` into "Bank Connections" but cannot know that `openai` should read "OpenAI". A
target's own map is merged over the plugin-level one.

#### `openapi`

One OpenAPI 3.1 document. This is the interchange artifact gateways, contract tests and client
generators consume, so it is worth turning on by itself. It is YAML, or JSON when `output` ends in
`.json`.

| Field               | Type      | Description                                                                                                                    |
| ------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `baseDir`           | `string`  | Directory for the output file                                                                                                  |
| `output`            | `string`  | Output filename. Default: `openapi.yaml`. A `.json` name writes JSON                                                           |
| `info`              | `object`  | OpenAPI `info` block (`title`, `version`, `description`)                                                                       |
| `servers`           | `array`   | List of `{ url, description }` server entries                                                                                  |
| `security`          | `array`   | Global OpenAPI security requirement                                                                                            |
| `securitySchemes`   | `object`  | Map of scheme name → OpenAPI security scheme (`{ type, scheme }`, or `{ type: 'oauth2', flows }`)                              |
| `operationSecurity` | `object`  | `{ read, write }` security requirements for every authenticated operation, chosen by its MCP `readOnlyHint`. See below         |
| `tags`              | `boolean` | Tag each operation with its file's `area` and list the areas under `tags`. Default: `false`                                    |
| `omitMcpExcluded`   | `boolean` | Leave out operations marked `mcp: exclude`. Default: `false`                                                                   |
| `operationIds`      | `string`  | `service` (default): `sdk:`, else the service method, else the SDK method name. `sdk`: always the TypeScript SDK's method name |
| `mcpAnnotations`    | `boolean` | Add `x-mcp-annotations` (the four MCP tool hints) to every operation. Default: `false`                                         |
| `includeInternal`   | `boolean` | Whether to document `internal` operations. Default: `false`.                                                                   |

Only types referenced by emitted operations are included.

Every `operationId` is unique: one that collides with an earlier operation's falls back to the SDK
method name, then gets a number. A model used as a whole query or header source (`query: PageQuery`)
becomes one parameter per field, its bases included, named as the router reads it (a `format(input=)`
renames them), rather than a single object-typed parameter many client generators cannot take.

A spec published for AI agents to build connectors from usually wants all four of the newer fields.
`operationSecurity` names the scopes each call needs: an operation counts as a read when its `mcp`
block says `hint: readOnly`, or, with no hint, when it is a `GET`, the same rule the MCP tool
annotations follow. `omitMcpExcluded` keeps out the operations a contract already withholds from
agents.

```json
"openapi": {
    "output": "openapi.json",
    "tags": true,
    "omitMcpExcluded": true,
    "securitySchemes": {
        "oauth": {
            "type": "oauth2",
            "flows": {
                "authorizationCode": {
                    "authorizationUrl": "https://app.acme.com/oauth/authorize",
                    "tokenUrl": "https://api.acme.com/oauth/token",
                    "scopes": { "acme.read": "Read", "acme.write": "Read and change" }
                }
            }
        }
    },
    "operationSecurity": { "read": [{ "oauth": ["acme.read"] }], "write": [{ "oauth": ["acme.write"] }] }
}
```

`omitMcpExcluded` applies to the spec only: a Mintlify site configured with it still writes a page
for each excluded operation, pointing at an entry the spec no longer has, so leave it off there.

#### `markdown`

One self-contained API reference document. Unlike the Mintlify pages, this is meant to be read raw:
it renders on GitHub, greps, and diffs in a pull request with no build step.

| Field             | Type      | Description                                                |
| ----------------- | --------- | ---------------------------------------------------------- |
| `baseDir`         | `string`  | Directory for the output file                              |
| `output`          | `string`  | Output filename. Default: `api-reference.md`               |
| `includeInternal` | `boolean` | Whether to render `internal` operations. Default: `false`. |

Unreachable types are excluded.

#### `mintlify`

A Mintlify site: an OpenAPI spec, one MDX page per endpoint and per documented model, a `docs.json`,
and a starter `index.mdx`. Mintlify renders parameters, schemas and the interactive playground from
the spec, so the pages themselves are frontmatter only.

| Field             | Type              | Description                                                                                                |
| ----------------- | ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `baseDir`         | `string`          | Docs root, relative to `rootDir`. Default: `docs`                                                          |
| `apiDir`          | `string`          | Endpoint page directory under `baseDir`. Default: `api-reference`                                          |
| `modelsDir`       | `string`          | Model page directory under `baseDir`. Default: `<apiDir>/models`                                           |
| `openapi`         | `object`          | Spec settings, taking the same fields as the `openapi` target. Default output: `openapi.yaml`              |
| `tab`             | `string \| false` | Generated tab title. `false` puts the groups under `navigation.groups` instead. Default: `API Reference`   |
| `modelPages`      | `boolean`         | Emit a page per documented model. Default: `true`                                                          |
| `includeInternal` | `boolean`         | Whether to document `internal` operations. Default: `false`                                                |
| `docs`            | `object`          | Merged over the generated `docs.json` — `name`, `theme`, `colors`, `logo`, extra navigation tabs or groups |

With the `openapi` target also configured and its spec landing inside this `baseDir`, one spec is
emitted and the pages reference it rather than a second copy being written.

`docs.json` is regenerated on every build so navigation cannot drift from the contracts. Anything
you want to keep goes in `docs`: its keys override the generated defaults, and under `navigation`
your `tabs` (or `groups`) are kept with the generated API reference appended after them. Other
`navigation` keys such as `global` pass through untouched.

Keep the `markdown` target's output outside the Mintlify `baseDir`: Mintlify parses every markdown
file under its docs root as MDX, and the Markdown reference is GitHub-flavored, so a description
containing something like `/documents/<id>/content` becomes a parse error. The same applies to a
Docusaurus docs root, where that file would become another doc page.

Endpoint and model pages are both grouped by the source file's `area`. Models with an area become
a nested subgroup inside `Models` and live under `<modelsDir>/<area>/`; models from files that
declare no area stay directly in `Models`. A project with no areas therefore gets the flat list it
would have had anyway.

Page titles follow `name:`, then the description, then the service method, then the HTTP verb and
path. `index.mdx` is written only when absent, so it is yours to edit; every other file is
regenerated.

#### `docusaurus`

A Docusaurus docs folder: one Markdown page per endpoint and per documented model, plus the
`_category_.json` files the autogenerated sidebar reads. Unlike the Mintlify pages these carry
their whole body, because there is no spec for Docusaurus to render from.

| Field             | Type      | Description                                                                   |
| ----------------- | --------- | ----------------------------------------------------------------------------- |
| `baseDir`         | `string`  | The site's docs directory, relative to `rootDir`. Default: `docs`             |
| `apiDir`          | `string`  | Endpoint page directory under `baseDir`. Default: `api-reference`             |
| `modelsDir`       | `string`  | Model page directory under `baseDir`. Default: `<apiDir>/models`              |
| `label`           | `string`  | Sidebar label for the generated category. Default: `API Reference`            |
| `position`        | `number`  | `sidebar_position` for that category. Unset leaves the ordering to Docusaurus |
| `modelPages`      | `boolean` | Emit a page per documented model. Default: `true`                             |
| `includeInternal` | `boolean` | Whether to document `internal` operations. Default: `false`                   |

The folder needs nothing installed or configured on the site: the default autogenerated sidebar
picks it up, and a hand-written sidebar takes it as
`{ type: 'autogenerated', dirName: 'api-reference' }`.

Every page carries the `mdx.format: md` frontmatter, which opts it into CommonMark. Docusaurus
parses `.md` as MDX by default and would reject the `<details>` blocks and the `<br>` inside table
cells, so the opt-in is what lets these pages render with no site-wide `markdown.format` setting.

Model references are relative file links, so a broken one fails the site build rather than
rendering as a dead anchor. Endpoint and model grouping, page titles and slugs follow the same
rules as the Mintlify target. `index.md` is written only when absent, so it is yours to edit;
every other file is regenerated.

### `@contractkit/plugin-bruno`

| Field             | Type      | Description                                                                                       |
| ----------------- | --------- | ------------------------------------------------------------------------------------------------- |
| `baseDir`         | `string`  | Directory for the output collection                                                               |
| `output`          | `string`  | Output directory name. Default: `bruno-collection`                                                |
| `collectionName`  | `string`  | Bruno collection name. Default: the rootDir basename                                              |
| `auth`            | `object`  | `{ defaultScheme, schemes }` — schemes use the same shape as OpenAPI security schemes plus `hmac` |
| `includeInternal` | `boolean` | Whether to generate request files for `internal` operations. Default: `true`.                     |
| `environments`    | `object`  | Map of environment name → variables. Each entry produces a `environments/<name>.yml` file.        |

Regenerates the output directory cleanly on each run.

### `@contractkit/plugin-python`

| Field             | Type      | Description                                                                 |
| ----------------- | --------- | --------------------------------------------------------------------------- |
| `baseDir`         | `string`  | Output directory relative to `rootDir`. Default: `python-sdk`               |
| `packageName`     | `string`  | Used in the aggregator class name. Default: `Sdk`                           |
| `includeInternal` | `boolean` | Whether to emit client methods for `internal` operations. Default: `false`. |

Emits one Pydantic v2 module per contract file and one httpx client per operation file. Method names follow the same priority as the TS SDK (`sdk:` → `name:` → derived from HTTP verb + path), converted to `snake_case`.

### `@contractkit/plugin-kotlin`

| Field             | Type      | Description                                                                                    |
| ----------------- | --------- | ---------------------------------------------------------------------------------------------- |
| `baseDir`         | `string`  | Output directory relative to `rootDir`. Default: `kotlin-sdk`                                  |
| `packageName`     | `string`  | Kotlin package for the generated sources. Default: `contractkit.sdk`                           |
| `sdkName`         | `string`  | Aggregator class name, and the Gradle project name when scaffolding. Default: `Sdk`            |
| `includeInternal` | `boolean` | Whether to emit client methods for `internal` operations. Default: `false`.                    |
| `scaffold`        | `boolean` | Emit `build.gradle.kts`, `settings.gradle.kts` and `gradle.properties` once. Default: `false`. |

Emits one `kotlinx.serialization` models file per contract file and one Ktor client per operation file, into a `commonMain` source set. Method names follow the same priority as the TS SDK (`sdk:` → `name:` → derived from HTTP verb + path), kept in `camelCase` and backtick-escaped when they land on a Kotlin keyword.

Kotlin data classes cannot extend one another, so a contract's bases are flattened into the generated class. Unions become sealed interfaces with generated serializers. The scaffold files are written once and never overwritten — they are yours to edit.

### `@contractkit/plugin-swift`

| Field             | Type      | Description                                                                                         |
| ----------------- | --------- | --------------------------------------------------------------------------------------------------- |
| `baseDir`         | `string`  | Output directory relative to `rootDir`. Default: `swift-sdk`                                        |
| `moduleName`      | `string`  | SwiftPM target and product name; sources land in `Sources/<moduleName>/`. Default: `ContractKitSdk` |
| `sdkName`         | `string`  | Aggregator class name. Must differ from `moduleName`. Default: `Sdk`                                |
| `includeInternal` | `boolean` | Whether to emit client methods for `internal` operations. Default: `false`.                         |
| `scaffold`        | `boolean` | Emit `Package.swift` once, as a user-owned file. Default: `false`.                                  |

Emits one `Codable` models file per contract file and one `async throws` client per operation file, into a single Swift module that depends on nothing but Foundation. Method names follow the same priority as the TS SDK (`sdk:` → `name:` → derived from HTTP verb + path), kept in `camelCase` and backtick-escaped when they land on a Swift reserved word.

A Swift struct cannot extend another, so a contract's bases are flattened into the generated struct, and one that would contain itself is routed through a generated box. Unions become `indirect` enums. Every struct writes its own `CodingKeys`, `init(from:)` and `encode(to:)`, so an optional field, a required nullable one, a default and a `literal()` each mean on the wire exactly what the contract says. The scaffold file is written once and never overwritten — it is yours to edit.

### `@contractkit/plugin-csharp`

| Field              | Type       | Description                                                                   |
| ------------------ | ---------- | ----------------------------------------------------------------------------- |
| `baseDir`          | `string`   | Output directory relative to `rootDir`. Default: `csharp-sdk`                 |
| `namespace`        | `string`   | Root namespace for the generated sources. Default: `ContractKit.Sdk`          |
| `sdkName`          | `string`   | Aggregator class name, and the assembly name when scaffolding. Default: `Sdk` |
| `includeInternal`  | `boolean`  | Whether to emit client methods for `internal` operations. Default: `false`.   |
| `scaffold`         | `boolean`  | Emit `<SdkName>.csproj` once. Default: `false`.                               |
| `targetFrameworks` | `string[]` | Frameworks to build for: `netstandard2.0`, `net10.0`. Default: `["net10.0"]`  |
| `dateTypes`        | `string`   | Which C# type a `date` maps to: `dateonly` or `datetime`. Default: `dateonly` |

Emits one `System.Text.Json` models file per contract file and one `HttpClient`-based client per operation file. Method names follow the same priority as the TS SDK (`sdk:` → `name:` → derived from HTTP verb + path), spelled `PascalCase` with an `Async` suffix; a parameter that lands on a C# keyword is `@`-escaped. The generated SDK targets `net10.0` and takes no NuGet dependencies, so it restores and builds with no feed reachable.

Adding `netstandard2.0` to `targetFrameworks` makes the output referenceable from a UWP or .NET Framework project: an emitted `Runtime/Polyfills.cs` supplies what that framework lacks, and a fresh scaffold multi-targets and references `System.Text.Json` on that leg alone. The generated sources and the public surface are the same on both. `dateTypes: "datetime"` maps a `date` to a `DateTime` at midnight for a UI stack that binds to one, on every framework rather than only the old one. See the plugin's README for what the consuming project has to set.

Bases are flattened into each record. An optional field and a required nullable field are told apart per property, so a null the contract requires is written and an absent field is omitted. A plain union becomes an abstract record with one member record each; a discriminated union becomes an interface its members implement, so one contract can belong to several unions. The project file is written once and never overwritten — it is yours to edit.

## Writing your own plugin

Plugins implement the `ContractKitPlugin` interface from `@contractkit/core`. Hooks: `transform` (mutate AST per file), `validate` (throw to fail compilation), `validateExtension` (check this plugin's per-operation `plugins` entry), `generateTargets` (emit output files), and `command` (register a CLI subcommand). See `packages/contractkit/src/plugin.ts`.

---
