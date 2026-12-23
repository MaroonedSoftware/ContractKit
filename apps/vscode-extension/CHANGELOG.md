# @contractkit/vscode-extension

## 0.14.26

### Patch Changes

- 02cac0c: Update `glob`, `minimatch` and `@faker-js/faker` to versions without known vulnerabilities.
- Updated dependencies [7700e9f]
- Updated dependencies [02cac0c]
- Updated dependencies [02cac0c]
    - @contractkit/core@0.41.0
    - @contractkit/explorer-ui@0.5.18
    - @contractkit/prettier-plugin@0.14.21

## 0.14.25

### Patch Changes

- Updated dependencies [a220b2b]
    - @contractkit/core@0.40.0
    - @contractkit/prettier-plugin@0.14.20
    - @contractkit/explorer-ui@0.5.17

## 0.14.24

### Patch Changes

- Updated dependencies [e5a622c]
- Updated dependencies [c7e1b49]
    - @contractkit/core@0.39.0
    - @contractkit/prettier-plugin@0.14.19
    - @contractkit/explorer-ui@0.5.16

## 0.14.23

### Patch Changes

- Updated dependencies [7e5e2f8]
    - @contractkit/core@0.38.0
    - @contractkit/prettier-plugin@0.14.18
    - @contractkit/explorer-ui@0.5.15

## 0.14.22

### Patch Changes

- Updated dependencies [3f267db]
- Updated dependencies [c41b937]
    - @contractkit/core@0.37.0
    - @contractkit/prettier-plugin@0.14.17
    - @contractkit/explorer-ui@0.5.14

## 0.14.21

### Patch Changes

- Updated dependencies [38507f9]
- Updated dependencies [5e405ca]
    - @contractkit/core@0.36.0
    - @contractkit/prettier-plugin@0.14.16
    - @contractkit/explorer-ui@0.5.13

## 0.14.20

### Patch Changes

- Updated dependencies [72873b2]
    - @contractkit/core@0.35.0
    - @contractkit/prettier-plugin@0.14.15
    - @contractkit/explorer-ui@0.5.12

## 0.14.19

### Patch Changes

- Updated dependencies [19d2ae1]
- Updated dependencies [fb11cdd]
    - @contractkit/core@0.34.0
    - @contractkit/prettier-plugin@0.14.14
    - @contractkit/explorer-ui@0.5.11

## 0.14.18

### Patch Changes

- Updated dependencies [059eec6]
    - @contractkit/core@0.33.0
    - @contractkit/prettier-plugin@0.14.13
    - @contractkit/explorer-ui@0.5.10

## 0.14.17

### Patch Changes

- Updated dependencies [8b299f6]
    - @contractkit/core@0.32.0
    - @contractkit/prettier-plugin@0.14.12
    - @contractkit/explorer-ui@0.5.9

## 0.14.16

### Patch Changes

- Updated dependencies [b1bb346]
    - @contractkit/core@0.31.1
    - @contractkit/prettier-plugin@0.14.11
    - @contractkit/explorer-ui@0.5.8

## 0.14.15

### Patch Changes

- 153134e: A default on a `bigint` field is parsed as an exact `bigint`, and the generated TypeScript for one compiles.

    `quantity: bigint = 9007199254740993` used to parse to the JS number `9007199254740992`, so every generator emitted the rounded value and `pnpm format` wrote it back into the file. The parser now reads the literal's digits into a `bigint`, for a `bigint` field or a `bigint | null` one. A non-integer default such as `= 1.5` is reported as an error instead. `FieldNode.default` and `OpParamNode.default` are typed `FieldDefault`, which adds `bigint`, so plugins that read a default have one more case to handle. The new `coerceDefault` export applies the rule.

    The TypeScript plugin wrote a bigint default as `.default(5)`. Zod requires a default to be the schema's output type, so every generated project with a bigint default failed to typecheck (TS2769). At runtime the handler would also have received a `number`, because Zod returns a default without parsing it. It now writes `.default(5n)`.

    Every other consumer handles the new value: Kotlin, Swift and C# initialize from the exact digits, Bruno and the `openapi` target write the digit string a `bigint` travels as, `openapi-to-ck` reads that string back with `BigInt()` rather than `Number()`, and the VS Code hover no longer throws when a referenced model carries a bigint default.

    A default on a field whose type is a `ref` to a `bigint` alias is still parsed as a number, because the alias is not resolved at parse time.

- Updated dependencies [a440886]
- Updated dependencies [153134e]
    - @contractkit/core@0.31.0
    - @contractkit/prettier-plugin@0.14.10
    - @contractkit/explorer-ui@0.5.7

## 0.14.14

### Patch Changes

- Updated dependencies [05679dd]
    - @contractkit/explorer-ui@0.5.6

## 0.14.13

### Patch Changes

- b2f6d15: The ContractKit Explorer view no longer appears in a workspace whose only `.ck` files or
  `contractkit.config.json` sit in `dist/` or another gitignored folder. Workspace detection now
  applies the same gitignore rules as the index.
- 1debddf: When a `.ck` file's nearest `contractkit.config.json` lists `patterns`, the workspace index keeps
  the file only if one of those patterns matches it, the same set the CLI compiles. Test fixtures and
  scratch contracts outside the patterns stop feeding cross-file diagnostics and the Explorer. Files
  with no config, a config without `patterns`, or a config whose `rootDir` does not contain them fall
  back to the gitignore rules. Files open in the editor stay indexed either way, and editing a config
  re-indexes the workspace.
- 937469f: The workspace index now skips every path git ignores, not just `node_modules` and `.git`. It reads
  `.gitignore` files at every level and `.git/info/exclude`, so `.ck` copies in `dist/`, `build/`, or
  any other ignored folder no longer shadow the real contracts in go-to-definition, the Explorer, or
  cross-file diagnostics. File-watcher events follow the same rules, so a `pnpm install` or a build
  that writes `.ck` files into an ignored folder no longer pulls them into the index. Editing a
  `.gitignore` re-indexes the workspace.

## 0.14.12

### Patch Changes

- Updated dependencies [b0f3778]
    - @contractkit/core@0.30.1
    - @contractkit/prettier-plugin@0.14.9
    - @contractkit/explorer-ui@0.5.5

## 0.14.11

### Patch Changes

- Updated dependencies [17f4261]
    - @contractkit/core@0.30.0
    - @contractkit/prettier-plugin@0.14.8
    - @contractkit/explorer-ui@0.5.4

## 0.14.10

### Patch Changes

- b7f9572: Ship a production build to the VS Code Marketplace: minify the client, server, and
  webview bundles behind a new `--production` esbuild flag, drop source maps, tests, and
  turbo logs from the VSIX, and publish from the release workflow. Packaged size drops
  from 1.7 MB to 559 KB.

## 0.14.9

### Patch Changes

- Updated dependencies [27af3f2]
- Updated dependencies [227c224]
- Updated dependencies [135947f]
- Updated dependencies [cb06aec]
    - @contractkit/core@0.29.0
    - @contractkit/prettier-plugin@0.14.7
    - @contractkit/explorer-ui@0.5.3

## 0.14.8

### Patch Changes

- Updated dependencies [74b8a28]
    - @contractkit/core@0.28.2
    - @contractkit/prettier-plugin@0.14.6
    - @contractkit/explorer-ui@0.5.2

## 0.14.7

### Patch Changes

- Updated dependencies [ffb2ec6]
    - @contractkit/core@0.28.1
    - @contractkit/explorer-ui@0.5.1
    - @contractkit/prettier-plugin@0.14.5

## 0.14.6

### Patch Changes

- Updated dependencies [e102a2c]
    - @contractkit/core@0.28.0
    - @contractkit/explorer-ui@0.5.0
    - @contractkit/prettier-plugin@0.14.4

## 0.14.5

### Patch Changes

- Updated dependencies [aea5e21]
- Updated dependencies [5dc2693]
    - @contractkit/core@0.27.0
    - @contractkit/prettier-plugin@0.14.3
    - @contractkit/explorer-ui@0.4.3

## 0.14.4

### Patch Changes

- Updated dependencies [ca1c139]
    - @contractkit/core@0.26.1
    - @contractkit/explorer-ui@0.4.2
    - @contractkit/prettier-plugin@0.14.2

## 0.14.3

### Patch Changes

- Updated dependencies [ab69718]
    - @contractkit/core@0.26.0
    - @contractkit/prettier-plugin@0.14.1
    - @contractkit/explorer-ui@0.4.1

## 0.14.2

### Patch Changes

- Updated dependencies [85d7566]
- Updated dependencies [90d19ee]
    - @contractkit/core@0.25.0
    - @contractkit/explorer-ui@0.4.0
    - @contractkit/prettier-plugin@0.14.0

## 0.14.1

### Patch Changes

- 217d3f6: Fix two unhandled cases in the language server and preview panel, and start typechecking the extension in CI.

    `ItemSelection` gained a `file` variant that `preview-panel.ts` never handled, so opening a preview for a file produced an `undefined` panel key (breaking the reuse-existing-panel lookup) and an `undefined` tab title. Hover rendered a `discriminated(by=..., A | B)` field as `undefined`, because `formatType` had no `discriminatedUnion` case.

    Both were type errors the compiler already knew about: the extension's `build:ci` ran ESLint and esbuild but never `tsc`, so nothing caught them. The package now has a `typecheck` script wired into `build:ci`. The webview gets its own `tsconfig.json` with the DOM lib — mirroring the separate browser bundle esbuild already produces — so the client and server code stays honest about running under Node instead of loosening `lib` for everything.

    Also adds highlighting for options-level `request:`/`response:` header blocks, which parsed correctly but rendered unhighlighted.

- Updated dependencies [23e4beb]
    - @contractkit/core@0.24.0
    - @contractkit/prettier-plugin@0.13.0
    - @contractkit/explorer-ui@0.3.5

## 0.14.0

### Minor Changes

- 697e341: Go-to-definition on an operation's `service:` method now jumps into the TypeScript service source. Placing the cursor on the method segment (the `getById` in `service: PetService.getById`) resolves the service's module path relative to the TS plugin's `server.baseDir` (from `contractkit.config.json`) via the generated server's `package.json` `imports` map or the nearest `tsconfig.json` `compilerOptions.paths`, maps the compiled `.js` back to `.ts`, and lands on the method declaration (falling back to the file top, then to the `.ck` service declaration).

## 0.13.5

### Patch Changes

- 2bf01f1: Fix hover, go-to-definition, and find-references returning nothing when the cursor sits at the end of a line on the last token (e.g. right after `datetime` in `createdAt: readonly datetime`).
- Updated dependencies [2bf01f1]
- Updated dependencies [2bf01f1]
    - @contractkit/core@0.23.0
    - @contractkit/prettier-plugin@0.12.2
    - @contractkit/explorer-ui@0.3.4

## 0.13.4

### Patch Changes

- Updated dependencies [0d3b8e2]
    - @contractkit/core@0.22.0
    - @contractkit/prettier-plugin@0.12.1
    - @contractkit/explorer-ui@0.3.3

## 0.13.3

### Patch Changes

- Updated dependencies [fff30df]
    - @contractkit/core@0.21.0
    - @contractkit/prettier-plugin@0.12.0
    - @contractkit/explorer-ui@0.3.2

## 0.13.2

### Patch Changes

- df2bcff: VS Code extension: fix Explorer view and preview panels going stale on file changes. The LSP client now synchronizes `.ck` and `contractkit.config.json` file events to the server, so edits made outside the active editor (saves to closed files, git operations, external tools) are picked up. The **Refresh Explorer** command now forces a full server-side re-walk of every `.ck` file on disk, and the refresh title-bar button is also exposed on the preview/overview panels.

    Explorer UI: sort endpoints within each area on the Overview by route path then method, so the listing order is stable instead of reflecting parse order.

- Updated dependencies [df2bcff]
    - @contractkit/explorer-ui@0.3.1

## 0.13.1

### Patch Changes

- Updated dependencies [4c6bd6f]
    - @contractkit/explorer-ui@0.3.0

## 0.13.0

### Minor Changes

- 90f45ff: LSP cross-file diagnostics; CLI compiler-fingerprint helpers extracted
    - VS Code extension now surfaces cross-file diagnostics (unknown model refs, multi-base inheritance conflicts, operation-validation errors, options-block normalization warnings) directly in the editor. A new `ProjectValidator` debounces project-wide validation across all parsed `.ck` ASTs and merges its results with per-document parse diagnostics. Multi-config workspaces are supported via the existing `WorkspaceConfigCache`.
    - `@contractkit/core` `validateProject` accepts a new optional `getKeysForFile(filePath)` resolver so each file can use its own `contractkit.config.json` fallback keys. Falls through to the workspace-wide `fallbackKeys` when the resolver returns `undefined`. Strictly additive.
    - `@contractkit/cli` extracts the compiler-fingerprint helpers (`readNearestPackageVersion`, `computeCompilerFingerprint`) into a dedicated module with direct unit-test coverage. No behavior change.

### Patch Changes

- Updated dependencies [bdebb9c]
- Updated dependencies [90f45ff]
    - @contractkit/core@0.20.0
    - @contractkit/prettier-plugin@0.11.2
    - @contractkit/explorer-ui@0.2.1

## 0.12.0

### Minor Changes

- 0271384: Add a collapsible "Endpoints by area" list to the API Overview page. Each operation renders as a row with its method badge, route, and optional human-readable name; areas auto-expand when there are three or fewer. In the VS Code extension, clicking a row opens that operation in its own preview panel via a new `openOperation` webview message.

### Patch Changes

- Updated dependencies [0271384]
    - @contractkit/explorer-ui@0.2.0

## 0.11.0

### Minor Changes

- a049895: Add `resolveEffectiveFields` and `buildModelIndex` to `@contractkit/core` for flattening multi-base inheritance into a fully-resolved field list. The explorer UI gains `renderSchemaTree` and `renderCodeSamples` for structured request/response rendering with deterministic curl + JSON examples, a two-column operation layout with a right rail, faker-seeded Try-It pre-fill, and a file-level preview page. The VS Code extension follows the active `.ck` editor with a new live preview panel, gates its tree view on detected ContractKit projects, and supports multiple preview tabs for pinned items.

### Patch Changes

- Updated dependencies [a049895]
    - @contractkit/core@0.19.0
    - @contractkit/explorer-ui@0.1.0
    - @contractkit/prettier-plugin@0.11.1

## 0.10.0

### Minor Changes

- af1a6c0: Add an API Explorer to the VS Code extension and a new shared rendering package.

    The extension now contributes an **API Explorer** tree view to the Explorer view container, listing every endpoint and model across the workspace's `.ck` files. Clicking a node opens a Stoplight-style detail panel beside the editor with description, parameters, request and response schemas, security badges, and plugin extensions. Model refs inside operations expand inline as collapsible blocks with cycle detection. Every section has a jump-to-source button.

    Adjacent capabilities:
    - **Filter & grouping** — title-bar buttons for case-insensitive filtering and switching between `file` / `area` / `method` / `flat` grouping (persisted per workspace).
    - **Right-click actions** on tree nodes — Reveal in Editor, Copy Path, Copy as cURL.
    - **Markdown rendering** in operation/model/field descriptions and in tree tooltips.
    - **Try-it** — every operation card gets a collapsible form prefilled with schema params; the Send button runs the request from the extension host (Node `fetch`) and shows status / headers / body in-place. Configure the default base URL via the new `contractkit.tryItOut.baseUrl` setting.
    - **Status bar** entry showing API title and counts, with a warning badge when the builder collects diagnostics.

    The rendering layer ships as a new `@contractkit/explorer-ui` package — pure HTML strings, themable via `--ce-*` CSS custom properties, no runtime dependency on `@contractkit/core` (types only). The package is consumed by the VS Code extension today and is structured for a future `@contractkit/plugin-explorer` static-site generator.

### Patch Changes

- Updated dependencies [af1a6c0]
    - @contractkit/explorer-ui@0.10.0

## 0.9.0

### Minor Changes

- dd8197b: **Breaking:** Replace the `requireMfa: boolean` field in `security: { ... }` blocks with `policy: <ident|none>`, and switch the generated Koa router middleware from `requireSecurity` to ServerKit's new `requirePolicy`.

    The `security` declaration on operations, routes, and the file-level `options { security: { ... } }` block no longer accepts a `requireMfa:` line. The new field is `policy:` and takes a bare identifier (the named policy) or the keyword `none` to explicitly bypass policy enforcement. Existing `.ck` files that use `requireMfa:` will fail to parse.

    ```ck
    # Before
    security: {
        requireMfa: true
    }

    # After
    security: {
        policy: paymentsWrite
    }

    # Explicit bypass
    security: {
        policy: none
    }
    ```

    **`@contractkit/core`** — `SecurityFields` interface drops `requireMfa` / `requireMfaDescription` and adds `policy?: string | false` / `policyDescription?: string`. The grammar's `SecurityRequireMfaLine` is replaced by `SecurityPolicyLine` (`policyKw ":" (noneKw | identifier)`). `security: none` (the route-level public sentinel) is unchanged.

    **`@contractkit/plugin-typescript`** — Generated Koa routers now import `requirePolicy` from `@maroonedsoftware/koa` (previously `requireSecurity`) and emit `requirePolicy({ policy: 'name' })`, `requirePolicy({ policy: false })`, or bare `requirePolicy()`. Consumers must upgrade ServerKit alongside.

    **`@contractkit/prettier-plugin`** — Formats `policy: <name>` and `policy: none` lines inside security blocks. Files containing `requireMfa:` will no longer round-trip and will surface as parse errors.

    **`@contractkit/plugin-markdown`** — The "Security: authenticated" admonition now shows `policy: <name|none>` instead of `requireMfa: <bool>`.

    **`@contractkit/openapi-to-ck`** — Non-empty OpenAPI `security` requirements continue to collapse to an empty `security: {}` (authenticated, default policy); the serializer now emits `policy:` lines when the field is set.

    **`contractkit-vscode-extension`** — TextMate grammar highlights `policy:` inside the security block; LSP completion offers `policy` instead of `requireMfa`. Re-run `pnpm run vscode:install` to pick up the change.

### Patch Changes

- Updated dependencies [dd8197b]
    - @contractkit/core@0.18.0
    - @contractkit/prettier-plugin@0.11.0

## 0.8.6

### Patch Changes

- Updated dependencies [79af33b]
    - @contractkit/core@0.17.0

## 0.8.5

### Patch Changes

- Updated dependencies [4ac6d4d]
    - @contractkit/core@0.16.0

## 0.8.4

### Patch Changes

- Updated dependencies [130d53b]
    - @contractkit/core@0.15.1

## 0.8.3

### Patch Changes

- Updated dependencies [10ca07b]
    - @contractkit/core@0.15.0

## 0.8.2

### Patch Changes

- Updated dependencies [a9e9ec0]
    - @contractkit/core@0.14.0

## 0.8.1

### Patch Changes

- Updated dependencies [7555412]
    - @contractkit/core@0.13.0

## 0.8.0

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

- Updated dependencies [876696f]
    - @contractkit/core@0.12.0

## 0.7.1

### Patch Changes

- 9269093: chore: update dependencies across multiple projects

    This commit updates various dependencies in the package.json files for several projects, including:
    - Upgraded `@changesets/cli`, `@types/node`, `@vitest/coverage-v8`, `eslint`, `prettier`, `turbo`, and `typescript` to their latest versions.
    - Updated `@types/vscode`, `@vscode/vsce`, and `esbuild` in the vscode extension.
    - Adjusted `@scalar/openapi-parser` and `yaml` in the openapi-to-ck package.
    - Enhanced ESLint and TypeScript configurations in the config-eslint package.

    These updates improve compatibility and maintainability across the codebase.

- Updated dependencies [c9f2166]
    - @contractkit/core@0.11.0

## 0.7.0

### Minor Changes

- bbee232: prep for public release

### Patch Changes

- Updated dependencies [bbee232]
    - @contractkit/core@0.10.0

## 0.6.0

### Minor Changes

- d13614c: Enhance content type handling in contract DSL. This update introduces support for vendor JSON MIME types and improves the classification of content types, allowing for better handling of text and binary responses. The grammar has been updated to accept a wider range of MIME types, and tests have been added to ensure correct parsing and serialization behavior. Additionally, the code has been refactored to normalize content types for stable comparisons and to support multi-MIME request bodies.

### Patch Changes

- Updated dependencies [d13614c]
    - @maroonedsoftware/contractkit@0.9.0

## 0.5.0

### Minor Changes

- 888ded5: Enhance contract DSL with multi-base inheritance support and override modifier. This update introduces the ability to declare multiple base contracts, along with validation rules for field conflicts across bases. The `override` modifier is now required for redeclaring conflicting fields, and the documentation has been updated to reflect these changes. Tests have been added to ensure correct behavior for inheritance and modifier usage.

### Patch Changes

- Updated dependencies [353aa10]
- Updated dependencies [888ded5]
    - @maroonedsoftware/contractkit@0.8.0

## 0.4.3

### Patch Changes

- Updated dependencies [16ac3a7]
    - @maroonedsoftware/contractkit@0.7.0

## 0.4.2

### Patch Changes

- Updated dependencies [d3ea773]
    - @maroonedsoftware/contractkit@0.6.0

## 0.4.1

### Patch Changes

- Updated dependencies [181dadb]
    - @maroonedsoftware/contractkit@0.5.0

## 0.4.0

### Minor Changes

- ada5f84: Implement discriminated unions in ContractKit with validation and code generation support. Update README and tests to reflect new functionality, including parsing, rendering, and OpenAPI generation for discriminated unions.

### Patch Changes

- Updated dependencies [ada5f84]
    - @maroonedsoftware/contractkit@0.4.0

## 0.3.0

### Minor Changes

- f396a68: Enhance scalar type support by adding 'interval' to the ContractKit

### Patch Changes

- Updated dependencies [f396a68]
    - @maroonedsoftware/contractkit@0.3.0

## 0.2.0

### Minor Changes

- db7345b: updating to contractkit as the org

### Patch Changes

- Updated dependencies [db7345b]
    - @contractkit/core@0.2.0
