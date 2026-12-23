# @contractkit/plugin-csharp

## 0.4.7

### Patch Changes

- 7700e9f: A failed build no longer deletes generated files or marks changed ones as up to date. Plugins deleted stale outputs and saved their incremental manifest before the outcome was known, so with `cache` on, the next good build skipped the affected files and left them stale until `--force`.

    Plugins defer that work with `commitOutputs(ctx, { beforeWrite, afterWrite })`, new in core, over the optional `PluginContext.onCommit`. The CLI runs it only when the build succeeds. A host without `onCommit` gets the old behaviour.

- 7700e9f: Generated SDKs refuse a path parameter of `.` or `..`. Percent-encoding leaves both alone and URL parsers resolve them, so `deleteItem('..')` on `/orgs/acme/items/{id}` sent `DELETE /orgs/acme/`. The call now fails before a request is made.

    The Kotlin SDK also encodes a `/` inside a path parameter. Ktor split on it, so a value could add segments of its own.

- 02cac0c: Plugins no longer delete a file outside the project root when their cache manifest names one. They warn and leave it alone, as the CLI does for its own orphans. The cleanup is shared, as `deleteStaleOutputs` in core.
- Updated dependencies [7700e9f]
- Updated dependencies [02cac0c]
    - @contractkit/core@0.41.0

## 0.4.6

### Patch Changes

- e435cc4: The scaffolded `.csproj` now references `System.Text.Json` 10.0.16 on the `netstandard2.0` leg. 10.0.0 through 10.0.15 are flagged for GHSA-jhxf-6qff-p2jg and GHSA-mr7c-36pq-2g89, which fails `dotnet build` with NU1903 wherever warnings are errors. The `.csproj` is written once and never overwritten, so an existing project keeps its pin: change its `System.Text.Json` reference to 10.0.16 yourself.

## 0.4.5

### Patch Changes

- Updated dependencies [a220b2b]
    - @contractkit/core@0.40.0

## 0.4.4

### Patch Changes

- Updated dependencies [e5a622c]
- Updated dependencies [c7e1b49]
    - @contractkit/core@0.39.0

## 0.4.3

### Patch Changes

- Updated dependencies [7e5e2f8]
    - @contractkit/core@0.38.0

## 0.4.2

### Patch Changes

- 3f267db: Correct shipped READMEs and `llms.txt` against current behaviour. `servicePathTemplate` examples use `{kebab}` (the template supports `{name}` and `{kebab}`, not `{module}`), the core README documents `op.pluginExtensions` and the real `generateTargets` inputs, and the plugin lists name Fastify and `@contractkit/plugin-docs`. `@contractkit/plugin-kotlin`, `@contractkit/plugin-swift` and `@contractkit/plugin-csharp` now ship an `llms.txt` like the other packages.
- Updated dependencies [3f267db]
- Updated dependencies [c41b937]
    - @contractkit/core@0.37.0

## 0.4.1

### Patch Changes

- Updated dependencies [38507f9]
- Updated dependencies [5e405ca]
    - @contractkit/core@0.36.0

## 0.4.0

### Minor Changes

- 05c019a: Read an enum value the SDK does not know instead of throwing, so a service that adds an enum member no longer breaks an older client. Every generated enum gains an `Unknown = 0` member and a converter of its own, `<Enum>Converter`, replacing `JsonStringEnumConverter<T>`: a known wire spelling reads and writes exactly as before, an unrecognised string reads as `Unknown`, and a non-string token is still rejected. It applies to nullable properties, lists, dictionary keys and query, path, header and form values alike. Writing `Unknown` throws a `JsonException`, since it has no wire spelling. In a plain union, an enum member claims only a string it knows, so a later `string` member still receives one it does not, and a string no member claims falls back to the first enum member's `Unknown`.

    `Unknown` is the first member, so `default(T)` is now `Unknown` and the numeric value of every existing member goes up by one; wire spellings and member names are unchanged. A contract with its own `unknown` value keeps `Unknown` for it and the sentinel becomes `Unknown2`.

## 0.3.2

### Patch Changes

- 72873b2: Support Server-Sent Events responses. A `text/event-stream` body is now its own `event-stream` content-type category, checked before the `text/` rule, and its declared type is the schema of each event's JSON `data`. `validateOp` errors when a stream is not the only body of a 2xx status, when the operation has another non-error outcome, when the event type is `binary`, or when a request body uses `text/event-stream`. `eventStreamResponse(op)` and `eventStreamOperations(root)` find streaming operations for generators.

    The TypeScript SDK method for a streaming operation returns `Promise<SseEventStream<Event>>`, an async iterable of parsed events with `lastEventId` for resuming, and takes optional `requestOptions: { signal?, lastEventId? }`. It goes through the existing `SdkFetch`, so custom fetch, auth headers and the `SdkError` path are unchanged, and parses frames with the new `parseSse` helper in `sdk-options.ts`, applying the same revivers a buffered body gets.

    The Python, Kotlin, Swift and C# SDKs do not stream: they warn on a streaming operation and keep reading the response as one string.

- Updated dependencies [72873b2]
    - @contractkit/core@0.35.0

## 0.3.1

### Patch Changes

- Updated dependencies [19d2ae1]
- Updated dependencies [fb11cdd]
    - @contractkit/core@0.34.0

## 0.3.0

### Minor Changes

- 059eec6: Every generated runtime now accepts exactly the `decimal` strings the published OpenAPI `pattern` does: plain digits, `^-?[0-9]+(\.[0-9]+)?$`. This is a breaking narrowing for anyone sending exponents, hex, `+5`, `.5`, `5.` or non-finite values.
    - **core** exports `DECIMAL_PATTERN` and `decimalPattern(scale)`, the single definition every plugin now uses.
    - **plugin-typescript**: `_ZodDecimal` and the SDK's `__dec` reviver hand a string to decimal.js only when it matches the pattern, and require a finite value. A bare `decimal` field used to accept `"NaN"`, `"Infinity"`, `"1e5"`, `"0x1F"`, `"+5"` and `"1_000"`. The server now answers those with a 400.
    - **plugin-docs**: the `scale=N` pattern allows trailing zeros past the scale (`^-?[0-9]+(\.[0-9]{1,N}0*)?$`), matching the validator, which counts places after trailing zeros are dropped. Previously the spec rejected `"1.10"` at `scale=1` while the server accepted it. `scale=0` now publishes a valid pattern instead of `\d{1,0}`. Patterns are spelled with `[0-9]`, which is equivalent under ECMA-262 and means the same in every SDK language.
    - **plugin-python**: a `decimal` field is typed `ExactDecimal`. It reads only plain digit strings (plus an exact `Decimal` or `int` when building a model), and writes plain digits. A `Decimal` in a model, query, header or path parameter used to go out as `str(value)`, which sends `0.00000001` as `"1E-8"`.
    - **plugin-csharp**: `DecimalStringConverter` reads only plain digits, where `NumberStyles.Float` also took exponents, `+` and whitespace. A value past `System.Decimal`'s range raises a `JsonException` instead of an `OverflowException`.
    - **plugin-kotlin**: `Decimal` checks its text on construction (`IllegalArgumentException`) and on decoding (`SerializationException`).
    - **plugin-swift**: `DecimalValue` throws when decoding or encoding text outside the pattern. `init(_:)` is unchanged.

    The TypeScript, Python, C#, Kotlin and Swift codegen versions are bumped, so an existing incremental cache regenerates.

### Patch Changes

- Updated dependencies [059eec6]
    - @contractkit/core@0.33.0

## 0.2.1

### Patch Changes

- Updated dependencies [8b299f6]
    - @contractkit/core@0.32.0

## 0.2.0

### Minor Changes

- aab7560: The generated C# SDK can now be built for `netstandard2.0`, which is what a UWP or .NET Framework project can reference.

    `targetFrameworks: ["netstandard2.0", "net10.0"]` adds a `Runtime/Polyfills.cs` to the output and, in a fresh scaffold, multi-targets the project file with a `System.Text.Json` reference on the old leg alone. The generated sources are the same either way — everything framework-specific sits behind `#if NETSTANDARD2_0` — and so is the public surface, so consuming code is portable across both.

    Leaving the option out changes nothing. A single-framework scaffold is byte-for-byte what it was, with no package reference and a restore that needs no feed at all.

    `dateTypes: "datetime"` is new alongside it: a contract's `date` maps to a `DateTime` at midnight with an unspecified kind instead of a `DateOnly`, for a UI stack whose date controls bind to that and nothing else, XAML's `DatePicker` among them. The mapping applies on every framework the SDK is built for, not only the old one, and the wire form stays `yyyy-MM-dd`. A `time` is `TimeOnly` in both modes.

    Three smaller fixes went with it, and they apply on every framework:
    - PATCH goes out through a verb the runtime declares itself. `HttpMethod.Patch` is the one verb the grammar allows that the framework does not spell everywhere, and no fixture had declared a PATCH operation, so no generator had golden output for it.
    - The `bigint` converter no longer reads a JSON number through an overload of `Encoding.GetString` that only newer frameworks have.
    - The README's `Headers` sample used `ValueTask.FromResult`, a static that arrived in .NET 5, where the constructor works everywhere.

    **An existing project keeps its own `.csproj`**, which is never regenerated. Set the option, rebuild to pick up `Runtime/Polyfills.cs`, then paste the project-file snippet from the plugin's README. That README also covers what the consuming project has to set — chiefly `<LangVersion>11</LangVersion>` or higher, since a legacy UWP project defaults to C# 7.3 and cannot construct a type with `required` members.

    The output tests now compile both legs with warnings as errors and round-trip every scalar through the netstandard2.0 one. No UWP or .NET Native Release build is part of that, so smoke-test one call from the app before relying on it.

## 0.1.6

### Patch Changes

- Updated dependencies [b1bb346]
    - @contractkit/core@0.31.1

## 0.1.5

### Patch Changes

- 153134e: A default on a `bigint` field is parsed as an exact `bigint`, and the generated TypeScript for one compiles.

    `quantity: bigint = 9007199254740993` used to parse to the JS number `9007199254740992`, so every generator emitted the rounded value and `pnpm format` wrote it back into the file. The parser now reads the literal's digits into a `bigint`, for a `bigint` field or a `bigint | null` one. A non-integer default such as `= 1.5` is reported as an error instead. `FieldNode.default` and `OpParamNode.default` are typed `FieldDefault`, which adds `bigint`, so plugins that read a default have one more case to handle. The new `coerceDefault` export applies the rule.

    The TypeScript plugin wrote a bigint default as `.default(5)`. Zod requires a default to be the schema's output type, so every generated project with a bigint default failed to typecheck (TS2769). At runtime the handler would also have received a `number`, because Zod returns a default without parsing it. It now writes `.default(5n)`.

    Every other consumer handles the new value: Kotlin, Swift and C# initialize from the exact digits, Bruno and the `openapi` target write the digit string a `bigint` travels as, `openapi-to-ck` reads that string back with `BigInt()` rather than `Number()`, and the VS Code hover no longer throws when a referenced model carries a bigint default.

    A default on a field whose type is a `ref` to a `bigint` alias is still parsed as a number, because the alias is not resolved at parse time.

- Updated dependencies [a440886]
- Updated dependencies [153134e]
    - @contractkit/core@0.31.0

## 0.1.4

### Patch Changes

- 6f8f55b: Fix two naming collisions that made the generated SDK fail to compile.

    A path param named after one of the method's own arguments or locals was declared twice: `/notes/{body}` on an operation with a request body gave `PutNoteAsync(string body, Note body, ...)`, error CS0100. A path param now gets a trailing underscore when it lands on `body`, `query`, `customHeaders`, `pathParams`, `cancellationToken`, the `response` and `headers` locals, or the client's `http` field, so that method takes `string body_`. Keyword escaping is unchanged (`string @class`). The pattern variable an optional response header is read into is renamed the same way, so a header named like a parameter no longer redeclares it (CS0136).

    An operation that declares both a request `headers:` block and response headers generated two records named `<Method>Headers` in one namespace, error CS0101. The request record keeps that name, since it is the one a caller constructs, and the response record becomes `<Method>ResponseHeaders`. Operations declaring only one of the two are unchanged.

## 0.1.3

### Patch Changes

- ad6b72e: A default on a field whose property shares its enum's name now compiles. `rating?: Rating = neutral`
  generated `public Rating? Rating { get; init; } = Rating.Neutral;`, and inside the record `Rating`
  resolved to the property rather than the type, so the build failed with CS0236. C#'s rule that lets a
  member share its type's name only applies when the member's type is exactly that type, and `Rating?`
  is `Nullable<Rating>`. The initializer is now written from the global namespace whenever a property of
  the same record would shadow the enum.

## 0.1.2

### Patch Changes

- b0f3778: Published builds no longer wrap every function in a `__name()` call, so a bundler can drop the
  exports it does not use. The shared tsconfig enabled `emitDecoratorMetadata`, which made tsup compile
  through swc with `keepNames` forced on, and nothing in the repo uses decorators. `@contractkit/core`
  shrinks by about 7%, and anything that bundles it, the VS Code extension included, no longer
  carries core functions it never calls.
- Updated dependencies [b0f3778]
    - @contractkit/core@0.30.1

## 0.1.1

### Patch Changes

- Updated dependencies [17f4261]
    - @contractkit/core@0.30.0

## 0.1.0

### Minor Changes

- 024df73: Add `@contractkit/plugin-csharp`, a C#/.NET SDK generator built on `System.Text.Json` and `HttpClient` with no NuGet dependencies, so a generated SDK restores and builds with no feed reachable.

    It emits one file of `sealed record` models per contract file and one client of `Task`-returning `...Async` methods per operation file, alongside a small runtime (`SdkHttp`, `SdkException`, `SdkOptions`, the wire converters) and an aggregator sharing one `HttpClient` across every client. `scaffold: true` writes `<SdkName>.csproj` once, as a user-owned file.

    Where it differs from the Kotlin generator it mirrors: an optional field and a required-nullable field are told apart per property (`T?` with `[JsonIgnore(WhenWritingNull)]` versus `required T?`), so a null the contract requires is written and an absent field is omitted; every tuple is hoisted with a type-level converter, so one nested in a collection still travels as a JSON array; a discriminated union is a marker interface its member records implement, so one contract can belong to several unions; and the generated output is compiled by `dotnet build` in the cross-plugin test suite wherever a .NET SDK is installed.
