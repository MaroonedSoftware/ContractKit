# @contractkit/contractkit-plugin-python

## 0.19.0

### Minor Changes

- 855cbdc: The generated Python SDK can close its HTTP connections, with `async with Sdk(...) as sdk:` or `await sdk.aclose()`. Every client held an `httpx.AsyncClient` that nothing closed.

### Patch Changes

- 7700e9f: A failed build no longer deletes generated files or marks changed ones as up to date. Plugins deleted stale outputs and saved their incremental manifest before the outcome was known, so with `cache` on, the next good build skipped the affected files and left them stale until `--force`.

    Plugins defer that work with `commitOutputs(ctx, { beforeWrite, afterWrite })`, new in core, over the optional `PluginContext.onCommit`. The CLI runs it only when the build succeeds. A host without `onCommit` gets the old behaviour.

- 7700e9f: Backslashes in a description are escaped in the generated Python docstring. `C:\users` started a `\u` escape, which made the whole module a `SyntaxError`.
- 7700e9f: Generated SDKs refuse a path parameter of `.` or `..`. Percent-encoding leaves both alone and URL parsers resolve them, so `deleteItem('..')` on `/orgs/acme/items/{id}` sent `DELETE /orgs/acme/`. The call now fails before a request is made.

    The Kotlin SDK also encodes a `/` inside a path parameter. Ktor split on it, so a value could add segments of its own.

- 02cac0c: Plugins no longer delete a file outside the project root when their cache manifest names one. They warn and leave it alone, as the CLI does for its own orphans. The cleanup is shared, as `deleteStaleOutputs` in core.
- Updated dependencies [7700e9f]
- Updated dependencies [02cac0c]
    - @contractkit/core@0.41.0

## 0.18.3

### Patch Changes

- Updated dependencies [a220b2b]
    - @contractkit/core@0.40.0

## 0.18.2

### Patch Changes

- Updated dependencies [e5a622c]
- Updated dependencies [c7e1b49]
    - @contractkit/core@0.39.0

## 0.18.1

### Patch Changes

- Updated dependencies [7e5e2f8]
    - @contractkit/core@0.38.0

## 0.18.0

### Minor Changes

- c41b937: Derive a valid SDK method name from any `name:` value. `name:` is free text, so `name: Generate C# client` used to emit `generateC#Client`, which does not compile. The TypeScript SDK and the docs' SDK method note now treat characters an identifier cannot hold as word breaks (`generateCClient`), prefix a leading digit with `_` (`_2faSetup`), and use the verb and path when nothing usable remains. The Python SDK and the MCP tool classes get the same leading-digit and empty-name handling. Two forms that happened to compile are renamed: a quoted name (`name: "Get User"` was the method `GetUser`, now `getUser`) and an all-digit name (`name: 123` is now `_123`). Every other name that compiled before keeps its method name.

### Patch Changes

- Updated dependencies [3f267db]
- Updated dependencies [c41b937]
    - @contractkit/core@0.37.0

## 0.17.1

### Patch Changes

- Updated dependencies [38507f9]
- Updated dependencies [5e405ca]
    - @contractkit/core@0.36.0

## 0.17.0

### Minor Changes

- 025cf97: Read an enum value the SDK does not know instead of failing validation, so a service that adds an enum member no longer breaks an older client. Every generated enum is now `Annotated[Literal[...] | UnknownValue, ReadsUnknown]` instead of a bare `Literal[...]`: a known value reads and writes exactly as before, as its plain string, and an unrecognised string reads as `UNKNOWN`, in nullable fields, lists, dict keys and query parameters alike. A value that is not a string is still rejected. `UNKNOWN` and its type `UnknownValue` live in the new `_enums.py` and are exported from the package; `x is UNKNOWN` narrows an enum to its known members for a type checker. Sending `UNKNOWN` raises `PydanticSerializationError`, since it has no wire spelling, whether in a request body or a path, query, header or form value. In a plain union, an enum member claims only a string it lists, so a later `str` member still receives one it does not, and when no member takes every string, a string no member claims reads as `UNKNOWN`.

### Patch Changes

- 6d8eb55: Cast a text, event-stream or binary response body to `str` or `bytes` before a method returns it. The base client's `_fetch` returns `Any`, so the bare `return result` failed `mypy --strict` with `no-any-return` in every project that type-checks the generated SDK.

## 0.16.2

### Patch Changes

- 72873b2: Support Server-Sent Events responses. A `text/event-stream` body is now its own `event-stream` content-type category, checked before the `text/` rule, and its declared type is the schema of each event's JSON `data`. `validateOp` errors when a stream is not the only body of a 2xx status, when the operation has another non-error outcome, when the event type is `binary`, or when a request body uses `text/event-stream`. `eventStreamResponse(op)` and `eventStreamOperations(root)` find streaming operations for generators.

    The TypeScript SDK method for a streaming operation returns `Promise<SseEventStream<Event>>`, an async iterable of parsed events with `lastEventId` for resuming, and takes optional `requestOptions: { signal?, lastEventId? }`. It goes through the existing `SdkFetch`, so custom fetch, auth headers and the `SdkError` path are unchanged, and parses frames with the new `parseSse` helper in `sdk-options.ts`, applying the same revivers a buffered body gets.

    The Python, Kotlin, Swift and C# SDKs do not stream: they warn on a streaming operation and keep reading the response as one string.

- Updated dependencies [72873b2]
    - @contractkit/core@0.35.0

## 0.16.1

### Patch Changes

- Updated dependencies [19d2ae1]
- Updated dependencies [fb11cdd]
    - @contractkit/core@0.34.0

## 0.16.0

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

## 0.15.5

### Patch Changes

- Updated dependencies [8b299f6]
    - @contractkit/core@0.32.0

## 0.15.4

### Patch Changes

- Updated dependencies [b1bb346]
    - @contractkit/core@0.31.1

## 0.15.3

### Patch Changes

- Updated dependencies [a440886]
- Updated dependencies [153134e]
    - @contractkit/core@0.31.0

## 0.15.2

### Patch Changes

- 9726e29: Give an operation's response-headers `TypedDict` its own name when the operation also declares request headers.

    Both were named `<Method>Headers`. Python accepts the second definition without complaint and keeps it, so the method's return type pointed at the request headers, and a type checker checked the returned headers against the wrong keys. The request `TypedDict` keeps `<Method>Headers`, since it is the one a caller builds, and the response one becomes `<Method>ResponseHeaders`. Operations declaring only one of the two are unchanged.

## 0.15.1

### Patch Changes

- 772aa77: The generated Python SDK passes `mypy --strict`.

    A multipart body and an inline `query:` or `headers:` block that declares no fields were typed as a bare `dict`, which `--strict` reports as a missing type argument in every project that type-checks its use of the SDK. They are now `dict[str, Any]`, with the `Any` import they need. Every module-level `TypeAdapter` is now annotated (`_TIER_RESPONSE: TypeAdapter[Tier] = TypeAdapter(Tier)`), because mypy cannot infer the parameter of one built from an `Annotated` alias such as a discriminated union. Together with the base client's `Mapping[str, Any] | BaseModel | None` parameters, the output-tests snapshot package now type-checks clean under `mypy --strict`; on 0.15.0 it reported 14 errors, most of them generated calls that pass a query or header `TypedDict`.

    `PYTHON_CODEGEN_VERSION` is bumped to `4`, so a warm `.contractkit/cache` does not keep the 0.15.0 clients across the upgrade.

- cca6eae: Send query and header params in the forms a ContractKit router parses, including a `query:` or `headers:` declared as a model.

    **Model refs.** An operation declaring `query: Filter` or `headers: Tenant` took a Pydantic model and passed it straight to httpx, which raised `AttributeError: 'Filter' object has no attribute 'items'`; the header merge raised `TypeError: 'Tenant' object is not a mapping`. The base client now dumps a model the way it dumps a request body, `model_dump(mode="json", by_alias=True, exclude_unset=True)`, so each field goes out under its contract name and unset optionals are left out.

    **Inline blocks.** The `TypedDict` for an inline block holds Python values, and httpx `str()`s them. A `datetime` went out as `2026-01-02 03:04:00+00:00`, which the router's ISO 8601 parser rejects, and a `None` as an empty value, which a numeric schema rejects. Values are now converted to their JSON forms first (ISO dates and datetimes, decimal and UUID strings, exact bigints), and a `None` is left out, since neither a query string nor a header can express null.

    **Headers.** httpx accepts only text header values, so any inline header typed `int`, `boolean`, `date` or `uuid` raised `TypeError` before the request was sent. Header values are now sent as text, booleans as `true`/`false`, lists comma-joined.

    The base client's `params` and `extra_headers` parameters are typed `Mapping[str, Any] | BaseModel | None`, which accepts a `TypedDict` or a model.

## 0.15.0

### Minor Changes

- 80af3cd: Send and read `bigint` the way the other ContractKit clients do: as a digit string.

    `bigint` mapped to a bare `int`, so `model_dump(mode="json")` put a JSON number on the wire. A ContractKit server's schema for a bigint only accepts a string (`"123"`, or the TypeScript SDK's `"123n"`), so every request carrying one was rejected with "expected bigint, received number". A JSON number also loses precision past 2\*\*53, which is the reason the contract said bigint. On the way in, a `"123n"` failed validation against `int`.

    A new `_scalars.py` defines `BigInt`, an `int` annotated to read a digit string, a `"123n"` string or a JSON number, and to write a plain digit string in JSON mode. Every `bigint` in a model, request body, query param or response now uses it. That matches what the Kotlin, Swift and C# SDKs write, and the server accepts it. In Python the value is still an `int`, and `model_dump()` in Python mode still returns one.

    **Minor rather than patch, because the wire format changes.** Against a ContractKit server nothing that worked stops working, since the number was always rejected. A server that took the OpenAPI output at its word, which documents bigint as `type: integer`, now receives a string.

    No bump to `PYTHON_CODEGEN_VERSION` is needed; it was already raised to `3` earlier in this batch.

- f7ab553: Keep model field names clear of Pydantic's `BaseModel` attributes, and of the type names their own class annotates with.

    **`BaseModel` attributes.** A field named `model_config`, or anything in the `model_dump` and `model_validate` families, failed class creation, so the module did not import. A field named after any other `BaseModel` attribute (`json`, `copy`, `schema`, `validate`, `model_copy`...) imported with a `UserWarning` and replaced the method, which breaks under `-W error` and breaks any caller of that method. All of these now get a trailing underscore and an alias: `json_: str = Field(alias="json")`. A model with a `model_` field that collides with nothing (`model_name`) keeps the name and gets `protected_namespaces=()`, since Pydantic before 2.10 warned on any `model_` prefix.

    **Type names.** Pydantic evaluates a model's annotations against the class namespace, so a field that puts a value there under a type's name replaced that type for the whole class. `date: date | None = None` failed to import, and `date: str | None = None` next to `when: date` imported fine and then validated `when` as `None`. Such a field is now `date_` with an alias. A field with no default (`date: date`) puts nothing in the namespace, already works, and keeps its name.

    A model and its `Input` variant always agree on a field's name. Every escaped field still goes on the wire under its contract name.

    **Minor rather than patch, because some attributes are renamed.** A field named after a `BaseModel` method that only warned (`json`, `copy`, `schema`, `validate` and the like) used to be reachable as `seat.json`, and is now `seat.json_`. Every other rename here is of a field whose module could not be imported.

    The client now reads a path param off a `params` model by contract name, `params.model_dump(by_alias=True)['paymentId']`, rather than as an attribute. The attribute name now depends on the model's other fields, which the client generator never sees.

    No bump to `PYTHON_CODEGEN_VERSION` is needed; it was already raised to `3` earlier in this batch.

- 0256246: Key the query and header `TypedDict`s by the names that go on the wire.

    The `TypedDict` for an inline `query:` or `headers:` block is passed to httpx as-is, so its keys are what the server receives. They were snake_cased Python names: a call typed correctly against `ListPaymentsHeaders` sent an `x_tenant` header where the server reads `x-tenant`, and a query typed against `pageSize` sent `page_size`, which the router's strict query schema rejects. A keyword such as a `from` query param could not be written in the class syntax at all, and was a `SyntaxError`.

    The `TypedDict`s now use the functional form, whose keys can be any string:

    ```python
    ListPaymentsHeaders = TypedDict("ListPaymentsHeaders", {
        "api-key": NotRequired[str],
        "x-tenant": str,
    })
    ```

    The class names and the method signatures that take them are unchanged.

    **Minor rather than patch, because the keys a type checker accepts change.** Code that passes `{"x_tenant": ...}` is now a type error. It never reached the server as `x-tenant`, so it could not have been working, and at runtime the dict is still sent as given.

    No bump to `PYTHON_CODEGEN_VERSION` is needed; it was already raised to `3` earlier in this batch.

### Patch Changes

- 9659ace: Send model request bodies under their contract field names, and leave out optionals the caller never set.

    Model bodies were serialized with `body.model_dump(mode="json")`, which uses Python names. Every renamed field went out as `unit_price` instead of `unitPrice` or `refresh_token` instead of `refreshToken`, and a ContractKit server's `z.strictObject` rejects both the unknown key and the missing one. Every absent optional also went out as `null`, which a field declared `.optional()` rejects too.

    The generated call is now `body.model_dump(mode="json", by_alias=True, exclude_unset=True)`, for JSON and urlencoded bodies alike.

    `exclude_unset` rather than `exclude_none`, because a required nullable field (`billTo: Address | null`) must be able to send an explicit `null`. The constructor forces the caller to set such a field, so it always survives `exclude_unset`, while `exclude_none` would drop it and the server would report the key missing. A field with a contract default that the caller leaves alone is omitted too, and the server applies the same default. Fields set by attribute assignment or `model_copy(update=...)` count as set.

    One case this does not cover: passing `None` explicitly to an optional field that is not nullable (`tracking_code=None`) still sends `null`. Leave the argument out instead.

    No bump to `PYTHON_CODEGEN_VERSION` is needed; it was already raised to `3` earlier in this batch.

- 5317658: Serialize request bodies that are not a single model: lists, records, tuples and unions of models.

    Only a body that was exactly one model went through `model_dump`. Anything else was handed to httpx as the caller passed it, so `request: { application/json: array(Item) }` failed before the request left the process with `TypeError: Object of type Item is not JSON serializable`. The same happened for `record(string, Item)`, a union of models, and any body holding a `date`, `Decimal` or `UUID` that httpx cannot encode itself.

    Each such operation now gets a module-level `TypeAdapter` for its body type, built once at import:

    ```python
    _CREATE_PAYMENTS_BODY = TypeAdapter(list[PaymentInput])
    ...
    body=_CREATE_PAYMENTS_BODY.dump_python(body, mode="json", by_alias=True, exclude_unset=True)
    ```

    It uses the same flags as a single model's `model_dump`, so every model inside the body goes out under its contract field names, with unset optionals left out and a required nullable field's `null` kept. JSON and urlencoded bodies both use it. A single-model body keeps `model_dump`, and multipart, text and binary bodies still go out as passed.

    No bump to `PYTHON_CODEGEN_VERSION` is needed; it was already raised to `3` earlier in this batch.

- 8f9c5d8: A path param can no longer take a name its method already uses, which produced a module that failed to import or a method that failed when called.

    `body`, `query`, `custom_headers` and `self` are the method's own arguments, so a path param with one of those names was a duplicate-argument `SyntaxError`. `quote` and `str` are the functions the URL expression calls, so a path param named either shadowed it and the call failed. Those names now get a trailing underscore (`body_`, `quote_`), as a keyword already does since 0.14.3. Only the Python argument is renamed; the request path is unchanged.

    No bump to `PYTHON_CODEGEN_VERSION` is needed; it was already raised to `3` earlier in this batch.

- 66af2aa: Render literal types as `Literal[...]`, so models with a literal field, and the discriminated unions built from them, can be used.

    `literal("card")` rendered as a bare `"card"`, which as an annotation is a forward reference to a type named `card`. The module imported, and then the first attempt to build or validate the model failed with "`Card` is not fully defined". Every discriminated union member declares its discriminator this way, so no discriminated union worked in the Python SDK. Numeric literals rendered as a bare number, which is not a type either, and `literal(true)` as `true`, which is not Python.

    They are now `Literal["card"]`, `Literal[42]` and `Literal[True]`, with the `Literal` import added wherever one appears.

    No bump to `PYTHON_CODEGEN_VERSION` is needed; it was already raised to `3` earlier in this batch.

- 3731d54: Optional fields that need an alias are optional again.

    A field whose Python name differs from its contract name (`processingTime` → `processing_time`, `x-topic` → `x_topic`) is emitted with `Field(alias=...)`. That moved the right-hand side into the `Field` call and dropped the `= None` every other optional field gets, and to Pydantic a `Field` with no default is required. So `processingTime?: duration` became a field every caller had to pass, and every response that omitted it (which is what a ContractKit server does with an absent optional) failed `model_validate`.

    An optional field with no declared default now emits `Field(alias="processingTime", default=None)`. A declared default still wins, and a required nullable field (`billTo: Address | null`) stays required, as the contract says.

    `PYTHON_CODEGEN_VERSION` is bumped to `3`, so a warm `.contractkit/cache` does not keep the old models across the upgrade.

- 0c64336: Validate every JSON response against its declared type, not only a single model or a list of models.

    Any other response went back to the caller as decoded JSON under the declared annotation. A method annotated `-> dict[str, Item]` returned plain dicts. A union of models, or a discriminated union, returned a dict. `array(bigint)` returned the wire strings (`["1", "2n"]`) instead of ints, and `array(date)` or `record(string, decimal)` returned strings instead of `date` and `Decimal`. Nested lists, tuples and lists of unions did the same.

    Each such response type now gets a module-level `TypeAdapter`, built once at import, and the method returns its `validate_python` result:

    ```python
    _ITEMS_BY_ID_RESPONSE = TypeAdapter(dict[str, Item])
    ...
    return _ITEMS_BY_ID_RESPONSE.validate_python(result)
    ```

    This covers methods that return the body directly, methods that also return response headers, and methods that report their status or content type. A method with several statuses gets one adapter per status (`_MULTI_RESPONSE_202`). Content types of one status that share a type share an adapter, and a second type is named after its mime (`_MIME_RESPONSE_VND_API_JSON`). A list of models now goes through an adapter too, replacing the list comprehension over `model_validate`. A single model keeps `model_validate`. Text, binary and `Any` responses are returned as they arrive.

    A response that does not match its declared type now raises `pydantic.ValidationError`, which a single-model response already did. Before, it came back unchecked.

    No bump to `PYTHON_CODEGEN_VERSION` is needed; it was already raised to `3` earlier in this batch.

- f477e39: Stop calling `model_validate` and `model_dump` on contracts that are not Pydantic classes.

    A contract declared as a type rather than an object is emitted as a Python type alias: `contract Tier: enum(free, pro)` becomes `Tier = Literal["free", "pro"]`, and `contract Method: discriminated(by=kind, Card | Bank)` becomes `Method = Annotated[Card | Bank, Field(discriminator="kind")]`. The client treated every capitalised ref as a model class, so a method returning one of these raised `AttributeError: model_validate` on every call, and a request body of `Tier` raised `'str' object has no attribute 'model_dump'` before the request was sent.

    The plugin now works out which contracts are aliases. A request body of one is serialized through a module-level `TypeAdapter`, like any other body that is not a single model:

    ```python
    _PUT_TIER_BODY = TypeAdapter(Tier)
    ...
    body=_PUT_TIER_BODY.dump_python(body, mode="json", by_alias=True, exclude_unset=True)
    ```

    A response of one is returned without the failing call. A contract that only renames a model (`contract B: A`, emitted as `B = A`) is still a class and keeps `model_validate`.

    The client file's cache fingerprint now includes which referenced contracts are aliases, so changing a contract between an object and a type regenerates the clients that use it.

    No bump to `PYTHON_CODEGEN_VERSION` is needed; it was already raised to `3` earlier in this batch.

## 0.14.3

### Patch Changes

- 3c6580a: A field, parameter or method whose name is a Python keyword no longer breaks the generated module.
  `class: string` emitted `class: str` in the model body and `sdk: import` emitted `async def import(...)`,
  and either one is a syntax error that stops the whole package from importing. Such names now take a
  trailing underscore, the PEP 8 convention (`class_`, `import_`), and a renamed field carries a Pydantic
  alias for its wire name, the same as any other renamed field.

## 0.14.2

### Patch Changes

- b0f3778: Published builds no longer wrap every function in a `__name()` call, so a bundler can drop the
  exports it does not use. The shared tsconfig enabled `emitDecoratorMetadata`, which made tsup compile
  through swc with `keepNames` forced on, and nothing in the repo uses decorators. `@contractkit/core`
  shrinks by about 7%, and anything that bundles it, the VS Code extension included, no longer
  carries core functions it never calls.
- Updated dependencies [b0f3778]
    - @contractkit/core@0.30.1

## 0.14.1

### Patch Changes

- Updated dependencies [17f4261]
    - @contractkit/core@0.30.0

## 0.14.0

### Minor Changes

- 729d59c: Send multipart and urlencoded request bodies as forms.

    `body_kind` was emitted only for `text` and `binary`, so `application/x-www-form-urlencoded` and `multipart/form-data` fell through to the `"json"` default and the base client sent them via httpx's `json=`. A urlencoded body went out as a JSON document under a form `Content-Type`, which no server parses; a multipart body raised a `TypeError` before it left the process.

    The generated call now passes `body_kind="form"` or `body_kind="multipart"`, and `_request` routes them to httpx's `data=` and `files=` respectively.

    The `Content-Type` header is no longer set for multipart. httpx has to generate the boundary itself, and it can only do that if it owns the header; setting it here produced a multipart content type with no boundary parameter. This mirrors why the TypeScript SDK omits the header for `FormData` bodies.

    **Minor rather than patch, because a multipart body's parameter type changes** from `bytes` to `dict`. httpx's `files=` takes a mapping of part name to content and derives the boundary from it, so `bytes` could never have worked: it is the whole payload with no boundary, and a caller had no way to supply one. Anyone with a multipart operation has code that raises today, so the signature change cannot break a working call site.

    No bump to `PYTHON_CODEGEN_VERSION` is needed; it was already raised to `2` earlier in this batch.

- 164983e: Type and coerce response headers from the contract, instead of calling everything `str`.

    The generated per-method `TypedDict` annotated every response header `str` and assigned the raw value. That was at least self-consistent, but it discarded the declared type: a header the contract calls `int` reached the caller as a string, and `mypy` and `pyright` users saw `str` where they had written `int`.

    The annotation now comes from the contract and the value is coerced to match it. The accepted set mirrors the TypeScript SDK's, with one asymmetry worth stating: temporals need real conversion here, because `renderPyType` maps them to `date`/`time`/`datetime` objects, while the TypeScript side maps them to `string` and passes the raw value straight through.

    | Declared type                        | Python type        | Read as                   |
    | ------------------------------------ | ------------------ | ------------------------- |
    | `string`, `email`, `url`, `interval` | `str`              | the raw value             |
    | `int`, `bigint`                      | `int`              | `int(...)`                |
    | `number`                             | `float`            | `float(...)`              |
    | `boolean`                            | `bool`             | compared against `"true"` |
    | `uuid`                               | `UUID`             | `UUID(...)`               |
    | `date`, `time`, `datetime`           | the matching class | `.fromisoformat(...)`     |
    | anything else                        |                    | rejected at codegen       |

    `duration` is rejected even though the TypeScript SDK accepts it: it maps to `timedelta`, and the standard library has no ISO 8601 duration parser to convert a header string with. Half-supporting it would mean an annotation the runtime does not honour, which is the defect being fixed.

    A related gap goes with it: `collectReferencedModels` walked response _bodies_ but not response _headers_, so a header declared `datetime` or `uuid` would have missed the stdlib import it needs.

    **Minor rather than patch**, because the annotation on a generated `TypedDict` changes and type-checked call sites will see it.

    No bump to `PYTHON_CODEGEN_VERSION` is needed; it was already raised to `2` earlier in this batch.

- 769947d: Emit a `TypedDict` for inline `query:` and `headers:` blocks, instead of a bare `dict`.

    `renderParamSourceType` returned `dict` for an inline param block, so the generated signature said nothing about what the request actually accepts:

    ```python
    async def list_payments(self, query: dict | None = None, custom_headers: dict | None = None) -> list[Payment]:
    ```

    The router has always validated those fields, so a typo in a key was a runtime 400 with nothing to catch it first. Each block now gets a module-level `TypedDict` named after its method, alongside the response-header ones already emitted there:

    ```python
    class ListPaymentsQuery(TypedDict):
        limit: NotRequired[int]  # limit
        cursor: str  # cursor
    ```

    Optionality follows the contract, with the same rule the TypeScript SDK and the OpenAPI document now use: a field is omittable when it is declared with `?` or carries a default, and the argument itself is optional only when every field is. `NotRequired` rather than `total=False`, so a required field in a mixed block stays required.

    Python's parameter ordering constraint is the same as TypeScript's but stricter in kind: a defaulted parameter cannot precede a bare one, and that is a `SyntaxError` rather than a type error. Arguments before the last required one are widened to required, which keeps the positional order every call site depends on.

    A `query:` or `headers:` declared as a model reference is unchanged and stays optional — deciding needs the model's own fields, which this generator does not have.

    ### What this breaks

    **`query: dict | None` narrows to a `TypedDict`.** `mypy` and `pyright` users will see new errors on loosely typed call sites, which is the point: those call sites were passing dictionaries nothing checked.

    **`NotRequired` requires Python 3.11.** `requirements.txt` pins only `httpx` and `pydantic>=2.0` and states no floor, so this is the first version constraint the generated SDK carries. It applies only to clients that have an inline `query:` or `headers:` block with an optional field.

    No bump to `PYTHON_CODEGEN_VERSION` is needed; it was already raised to `2` earlier in this batch.

### Patch Changes

- 4a284d1: Fix generated Python SDK methods raising `NameError` on every path parameter whose contract name is not already snake_case.

    `buildUrlExpression` interpolated the placeholder exactly as written in the contract, while `buildMethodParams` snake_cases it for the signature. A route declaring `{paymentId}` produced:

    ```python
    async def get_payment(self, payment_id: UUID) -> Payment:
        result = await self._fetch(f"/payments/{paymentId}", method="GET")
    ```

    The module imports cleanly and the call raises `NameError: name 'paymentId' is not defined`, which is why `ast.parse` never caught it. The URL now interpolates the name the signature actually binds.

    Two related cases are fixed with it:
    - **Placeholders that are not Python identifiers.** The old pattern matched only `[a-zA-Z_]\w*`, so `{payment-id}` was left alone, no f-string was produced at all, and the literal braces went out on the wire. The pattern now covers what the `.ck` grammar allows, where `identPart` admits `-` and `.`.
    - **Path params declared as a model.** When a route says `params: PaymentRef`, the method takes a single `params` argument, so the value is read as `params.payment_id`.

    Path values are also percent-encoded now, via `urllib.parse.quote` with `safe=''` so that a `/` inside a value cannot forge a path segment. Nothing encoded them before, while the TypeScript SDK has always used `encodeURIComponent`. The import is emitted only when a route actually interpolates something.

    `PYTHON_CODEGEN_VERSION` is bumped to `2`, so a warm `.contractkit/cache` does not preserve the broken clients across an upgrade.

    Visible in diffs but not breaking: URLs that were already correct gain percent-encoding.

- Updated dependencies [27af3f2]
- Updated dependencies [227c224]
- Updated dependencies [135947f]
- Updated dependencies [cb06aec]
    - @contractkit/core@0.29.0

## 0.13.2

### Patch Changes

- Updated dependencies [74b8a28]
    - @contractkit/core@0.28.2

## 0.13.1

### Patch Changes

- ffb2ec6: Ship an `llms.txt` in every package, so an AI assistant reading the package out of `node_modules` gets its exact name, a config block with real key names, the full option table, the programmatic API, and the mistakes specific to it — without needing the repo checked out.

    Correct several documented snippets that could not work as written. The five plugin READMEs named packages that do not exist (`@contractkit/contractkit-plugin-*`, and `-python-sdk` for the Python plugin) in both their install commands and their `contractkit.config.json` keys. `@contractkit/core`'s README exported `Diagnostics` and `validateOperation`, which are really `DiagnosticCollector` and `validateOp`, and gave the wrong signatures for three validation passes. `@contractkit/cli`'s README documented the OpenAPI importer as `contractkit openapi-to-ck --input <spec>`; it is `contractkit import-openapi <spec>`, with the path positional. `@contractkit/plugin-openapi` described its output as OpenAPI 3.0, but it emits 3.1.

- Updated dependencies [ffb2ec6]
    - @contractkit/core@0.28.1

## 0.13.0

### Minor Changes

- e102a2c: Add a `decimal` scalar, for money and anything else that has to be exact

    `number` compiles to `z.coerce.number()` — an IEEE-754 double. Anything monetary has to be exact,
    so contracts either lied about their types or routed the value through `string` by hand. `decimal`
    gives the language a type for it:

    ```
    contract Payslip: {
        gross: decimal(min=0, scale=2)
        rate: decimal
    }
    ```

    A decimal travels as a **quoted JSON string** (`{"gross": "1250.00"}`) and becomes a decimal.js
    `Decimal` — the same class Prisma hands you for a `Decimal` column, so a value moves between the
    two with no conversion. Python gets `decimal.Decimal`; OpenAPI gets `type: string, format: decimal`.

    A raw JSON number is **rejected**, not coerced. By the time one reaches the schema it has already
    been through a double, which is precisely the loss the scalar exists to prevent, so accepting it
    would defeat the point silently.

    **`scale=` is a validation constraint — at most N decimal places — not a formatting directive.**
    It cannot be one: the router assigns `ctx.body` and Koa serializes it with a `JSON.stringify` we
    have no replacer for, so the wire form is whatever decimal.js normalizes to and `"1250.00"` reads
    back as `"1250"`. The two are the same number; format at the display edge if you need the trailing
    zeros. This is also what `scale` means in OpenAPI `pattern`, pydantic `condecimal(decimal_places=)`
    and Prisma `@db.Decimal(_, n)`, so every downstream mapping stays honest.

    Generated code sets `Decimal.set({ toExpNeg: -9e15, toExpPos: 9e15 })` so values never serialize in
    exponential notation — without it `0.00000001` ships as `"1e-8"` and any peer validating
    `^-?\d+(\.\d+)?$` rejects it. Note this is global decimal.js configuration and affects every
    `Decimal` in the consuming process.

    SDK clients rehydrate decimals through generated `reviveX` functions. The `bigint` approach does
    not transfer — it works only because bigint invented a tagged `"123n"` wire encoding, and tagging a
    decimal would corrupt the format for every non-ContractKit consumer. Re-parsing responses through
    the Zod schema is not available either: `XOutput` is a type alias with no runtime value, and models
    default to `z.strictObject`, so any field the server added would throw in every deployed client.
    The revivers mutate in place, which preserves unknown server-added keys.

    Two placements are rejected at parse time, both errors rather than warnings since no existing
    contract can be relying on them. A decimal inside an **undiscriminated union** cannot be rehydrated
    — the SDK has no way to tell which arm arrived, and a convert-if-string fallback would silently
    rewrite a genuine `string` field in a sibling arm. A decimal in a **response header** has no
    parsing step at all, so the annotation would simply be false at runtime.

    `min`/`max` are kept as exact decimal strings rather than coerced through `Number()`, and OpenAPI
    carries them in `x-contractkit-min`/`-max` extensions, since JSON Schema's numeric `minimum` and
    `maximum` are ignored on a string type. A contract round-trips through OpenAPI and back with its
    bounds intact.

    SDKs that scaffold a `package.json` gain `decimal.js` as a dependency when a covered model uses the
    scalar. Existing scaffolds are write-once and are not updated, so add it by hand there.

### Patch Changes

- Updated dependencies [e102a2c]
    - @contractkit/core@0.28.0

## 0.12.3

### Patch Changes

- Updated dependencies [aea5e21]
- Updated dependencies [5dc2693]
    - @contractkit/core@0.27.0

## 0.12.2

### Patch Changes

- ca1c139: Declare the MIT license explicitly: every package now ships a `LICENSE` file in its published tarball and sets `"license": "MIT"` in its manifest, so license scanners and registries report the terms correctly.
- Updated dependencies [ca1c139]
    - @contractkit/core@0.26.1

## 0.12.1

### Patch Changes

- Updated dependencies [ab69718]
    - @contractkit/core@0.26.0

## 0.12.0

### Minor Changes

- 85d7566: Let an operation emit more than one status, and a status serve more than one content type.

    A status code could previously declare only one mime — the parser warned `Duplicate response body` and dropped the rest — and the generated router pinned both `ctx.status` and `ctx.type` to whichever response happened to be listed first with a body. An endpoint serving several formats had to declare one lying mime and let browsers sniff, and a service had no way to say which status it produced.

    A status now holds every declared `mime: Type` line (`OpResponseNode.bodies`). When there is more than one, the service picks at runtime and the router sets `ctx.type` from the returned `contentType`. When an operation produces more than one status, the service returns a union discriminated on `status` and the handler switches on it, so each status writes only its own headers, mime and body. Both SDKs mirror the router: the TypeScript and Python clients return a matching union, report which mime came back, and pass the non-2xx statuses they expect to the shared fetch so a declared `304` no longer surfaces as an error. `SdkError` now takes a body type parameter, and each operation exports a `…ErrorBody` alias for the statuses that stay on the throw path.

    Which statuses the service produces is derived from the declaration: **a status is emitted if it has a block, or is 2xx.** An empty block (`304: {}`) says the service returns that status carrying nothing; a bare `304:` says it is documented and something else produces it. `404(documented): { … }` is the one modifier, forcing a block-carrying status back out.

    Two long-standing bugs in the same area go with it. The formatter deleted any comment written inside a `response` block — above a status code, above a mime line, above a `headers:` block, or before a closing brace — so `pnpm format` silently threw away the notes explaining why a contract looks the way it does; all four positions now round-trip. And the generated router declared a `_ZodBinary` helper for a binary _response_ body, which is a plain `Buffer` annotation with no schema behind it, leaving an unused const that tripped `noUnusedLocals` downstream; helpers are now chosen from the code that was actually generated, the same way imports already were.

    **If you are already on a pre-release version, two things change under you.** A contract that declares a body on an error status — `404: { application/json: Problem }` alongside a `200` — now returns it from the service instead of throwing, and the SDK return type becomes a union; add `(documented)` to that status to keep the previous behaviour. Contracts whose error statuses are bodyless (`400:`, `404:`) are unaffected. Anything reading the AST directly should move from `OpResponseNode.contentType`/`bodyType` to `bodies`, which replaces them.

### Patch Changes

- Updated dependencies [85d7566]
- Updated dependencies [90d19ee]
    - @contractkit/core@0.25.0

## 0.11.8

### Patch Changes

- Updated dependencies [23e4beb]
    - @contractkit/core@0.24.0

## 0.11.7

### Patch Changes

- 2bf01f1: Split multi-line descriptions across `#` comment lines and escape `"""` in generated method docstrings so ordinary multi-line doc comments can no longer produce invalid Python. Render the `interval` scalar as `str` and throw on an unmapped scalar type instead of falling back to `Any`.
- Updated dependencies [2bf01f1]
    - @contractkit/core@0.23.0

## 0.11.6

### Patch Changes

- Updated dependencies [0d3b8e2]
    - @contractkit/core@0.22.0

## 0.11.5

### Patch Changes

- Updated dependencies [fff30df]
    - @contractkit/core@0.21.0

## 0.11.4

### Patch Changes

- Updated dependencies [bdebb9c]
- Updated dependencies [90f45ff]
    - @contractkit/core@0.20.0

## 0.11.3

### Patch Changes

- Updated dependencies [a049895]
    - @contractkit/core@0.19.0

## 0.11.2

### Patch Changes

- Updated dependencies [dd8197b]
    - @contractkit/core@0.18.0

## 0.11.1

### Patch Changes

- Updated dependencies [79af33b]
    - @contractkit/core@0.17.0

## 0.11.0

### Minor Changes

- 4ac6d4d: Move plugin incremental-build manifests under the CLI cache directory (default `.contractkit/cache/`, configurable via `config.cache.dir`). Bruno's `.contractkit-bruno-manifest.json` (in the bruno-collection dir), Python's `.contractkit-python-manifest.json` (in the python-sdk dir), and TypeScript's `.contractkit-typescript-manifest.json` (at rootDir) now all live as `bruno-manifest.json` / `python-manifest.json` / `typescript-manifest.json` under `ctx.cacheDir`, alongside the CLI's existing `build.json` and HTTP cache. Output dirs no longer contain build state.

    `PluginContext` gains a `cacheDir: string` field. `runIncrementalCodegen` no longer takes a `manifestFilename` argument and no longer bundles the manifest into `filesToWrite` — the result's `manifest` is returned separately so plugins can persist it wherever they want. New helper `serializeIncrementalManifest(manifest)` produces the JSON form.

    After upgrading, the old in-output manifests can be deleted manually (or with `--force`); plugins will simply do a full regen on the first run since they won't find a manifest at the new path.

### Patch Changes

- Updated dependencies [4ac6d4d]
    - @contractkit/core@0.16.0

## 0.10.1

### Patch Changes

- Updated dependencies [130d53b]
    - @contractkit/core@0.15.1

## 0.10.0

### Minor Changes

- 10ca07b: Add per-output incremental caching to the Bruno, Python, and TypeScript plugins. Editing a single contract or operation no longer regenerates every output file — only the units whose transitive inputs actually changed are re-rendered, with the rest reused from a per-plugin manifest. `@contractkit/core` exposes the shared utility (`runIncrementalCodegen`, `parseIncrementalManifest`, `hashFingerprint`, `collectTransitiveModelRefs`, manifest types) for plugin authors. `PluginContext` gains a `cacheEnabled` flag so plugins can honor `--force` / `cache: false`.

### Patch Changes

- Updated dependencies [10ca07b]
    - @contractkit/core@0.15.0

## 0.9.4

### Patch Changes

- Updated dependencies [a9e9ec0]
    - @contractkit/core@0.14.0

## 0.9.3

### Patch Changes

- Updated dependencies [7555412]
    - @contractkit/core@0.13.0

## 0.9.2

### Patch Changes

- Updated dependencies [876696f]
    - @contractkit/core@0.12.0

## 0.9.1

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

## 0.9.0

### Minor Changes

- bbee232: prep for public release

### Patch Changes

- Updated dependencies [bbee232]
    - @contractkit/core@0.10.0

## 0.8.0

### Minor Changes

- e27b771: Add an `includeInternal: boolean` config option to every plugin so consumers can override whether `internal` operations are emitted. Defaults preserve today's behavior: server router and Bruno default to `true` (include); TS SDK, Python SDK, OpenAPI, and Markdown default to `false` (exclude).

## 0.7.0

### Minor Changes

- d13614c: Enhance content type handling in contract DSL. This update introduces support for vendor JSON MIME types and improves the classification of content types, allowing for better handling of text and binary responses. The grammar has been updated to accept a wider range of MIME types, and tests have been added to ensure correct parsing and serialization behavior. Additionally, the code has been refactored to normalize content types for stable comparisons and to support multi-MIME request bodies.

### Patch Changes

- Updated dependencies [d13614c]
    - @maroonedsoftware/contractkit@0.9.0

## 0.6.0

### Minor Changes

- 888ded5: Enhance contract DSL with multi-base inheritance support and override modifier. This update introduces the ability to declare multiple base contracts, along with validation rules for field conflicts across bases. The `override` modifier is now required for redeclaring conflicting fields, and the documentation has been updated to reflect these changes. Tests have been added to ensure correct behavior for inheritance and modifier usage.

### Patch Changes

- Updated dependencies [353aa10]
- Updated dependencies [888ded5]
    - @maroonedsoftware/contractkit@0.8.0

## 0.5.0

### Minor Changes

- 5d42e39: Enhance Python and TypeScript SDKs to support typed response headers. Updated the Python client to generate `TypedDict` for response headers and modified return types accordingly. The TypeScript SDK now includes runtime assertions for required headers and documents them in the generated markdown. Tests were added to verify the correct handling of response headers in both SDKs.

## 0.4.2

### Patch Changes

- Updated dependencies [16ac3a7]
    - @maroonedsoftware/contractkit@0.7.0

## 0.4.1

### Patch Changes

- Updated dependencies [d3ea773]
    - @maroonedsoftware/contractkit@0.6.0

## 0.4.0

### Minor Changes

- 181dadb: Refactor request handling to support multiple content types in operations. Updated OpRequestNode to accept an array of bodies, modified related functions and tests to accommodate multi-MIME requests, and enhanced validation for nested structures in URL-encoded bodies. Improved code generation across various plugins to handle new request structure.

### Patch Changes

- Updated dependencies [181dadb]
    - @maroonedsoftware/contractkit@0.5.0

## 0.3.0

### Minor Changes

- ada5f84: Implement discriminated unions in ContractKit with validation and code generation support. Update README and tests to reflect new functionality, including parsing, rendering, and OpenAPI generation for discriminated unions.

### Patch Changes

- Updated dependencies [ada5f84]
    - @maroonedsoftware/contractkit@0.4.0

## 0.2.1

### Patch Changes

- Updated dependencies [f396a68]
    - @maroonedsoftware/contractkit@0.3.0

## 0.2.0

### Minor Changes

- db7345b: updating to contractkit as the org

### Patch Changes

- Updated dependencies [db7345b]
    - @contractkit/core@0.2.0
