# ContractKit language reference

Contract files use the `.ck` extension. A file can contain an optional `options` block followed by any number of `contract` and `operation` declarations in any order.

## File Structure

```
options { keys: { area: billing } }   # optional — file metadata

contract Foo: { id: uuid }            # type declarations
contract Bar: Foo & { name: string }

operation /path: {                    # route declarations
    get: {}
}
```

---

## Options Block

Declares file-level metadata: key/value pairs, service import paths, security defaults, and global request/response headers.

```
options {
    keys: {
        area: ledger
    }
    services: {
        LedgerService: "#src/modules/ledger/ledger.service.js"
    }
    request: {
        headers: {
            authorization: string
            x-request-id?: uuid
        }
    }
    response: {
        headers: {
            x-request-id: uuid
        }
    }
    security: {
        policy: paymentsWrite
    }
}
```

- **`keys`** — arbitrary key/value pairs attached to the file's metadata (e.g. `area` is used for grouping in generated docs). Any key can also be referenced from any string in the file as `{{name}}`; see [Variable substitution](#variable-substitution).
- **`services`** — maps service identifiers to import paths; used in `service:` bindings within operations. Paths starting with `#` are resolved as package-relative imports.
- **`request: { headers }`** — request headers applied to every operation in the file. Op-level headers with the same name override; an operation can opt out entirely with `headers: none`. A name collision with a path parameter raises an error.
- **`response: { headers }`** — response headers applied to every status code on every operation. Per-status override is `headers: { same-name: <type> }`; per-status opt-out is `headers: none`. Note: OpenAPI and Markdown reflect these on every status, while the TS server and the SDKs only emit them for statuses the service actually produces or a client can receive — a header on a documentation-only status has nowhere to be written at runtime.
- **`security`** — file-level default security applied to all operations unless overridden at the route or operation level. Accepts the same syntax as operation-level `security:` blocks.

### Variable substitution

Any string in a `.ck` file can reference a value from `options.keys` with `{{name}}`:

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

Behavior:

- `{{name}}` resolves to `options.keys[name]` first, then to a workspace-wide fallback collected by the CLI from each plugin's `keys` config in `contractkit.config.json`. If neither layer defines the name, the literal string `undefined` is emitted and a warning is raised.
- `\{{name}}` escapes the substitution; the literal characters `{{name}}` are emitted with no warning.
- Substitution applies to every string field in the AST except `options.keys` itself — keys are not recursively expanded.

---

## Contract Declarations

`contract` declares a named type that compiles to a Zod schema and a TypeScript type.

### Basic Model

```
contract User: {
    id: readonly uuid
    name: string
    email: email
    age?: int
    role: enum(admin, member) = member
    active: boolean = true
}
```

### Inheritance

Use `&` to extend one or more base models. The generated Zod schema uses chained `.extend()`s, OpenAPI emits `allOf`, plain TypeScript emits `extends` (with `Omit<...>` per base when fields are overridden), and Python emits a comma-separated parent list.

```
contract Admin: User & {
    permissions: array(string)
    department: string
}
```

**Multi-base** — list bases left-to-right, inline block last:

```
contract Test5: Test1 & Test2 & Test3 & Test4 & {
    e: string
}
```

When two or more bases declare a field with the **same name and same shape**, no action is needed — the duplicate is silently deduplicated.

When two or more bases declare a field with the **same name but different shape** (different type, optionality, nullability, visibility, default, or deprecation), this is a **conflict**. The model must redeclare that field in its inline block with the `override` modifier; otherwise compilation fails:

```
contract A: { x: string }
contract B: { x: int }

contract C: A & B & {
    x: override int     # required — bases disagree
}
```

`override` also acts as a deliberate redeclaration when extending a single base — it makes shadowing intent explicit. It must shadow at least one base-contributed field; using `override` on a name that no base declares is an error.

The override declaration **fully replaces** the field — visibility, optionality, defaults, and deprecation flags from the base are not inherited. Re-add them on the override line if needed:

```
override x: readonly int = 0
```

### Type Alias

A contract that maps directly to a type expression — no braces, no fields.

```
contract UserId: uuid
contract Status: enum(active, inactive, pending)
contract Tags: array(string)
contract MaybeUser: User | null
```

A trailing `#` comment on a type alias becomes the schema's `.describe()` string:

```
contract OfferStatus: enum(active, accepted, declined, expired) # The status of the offer
```

---

## Contract Modifiers

Modifiers appear between the `contract` keyword and the model name, in any order.

### `deprecated`

Marks the entire type as deprecated.

```
contract deprecated LegacyUser: {
    id: uuid
    username: string
}
```

Effect:

- Emits `/** @deprecated */` JSDoc on the generated schema and TypeScript type
- Sets `deprecated: true` in the OpenAPI schema object
- Adds a deprecation notice in generated markdown docs

### `mode(strict|strip|loose)`

Controls how Zod handles unknown keys on the object schema. Default is `strict`.

```
contract mode(strip) UserInput: {
    name: string
    email: email
}
```

| Mode     | Zod Method       | Behavior                       |
| -------- | ---------------- | ------------------------------ |
| `strict` | `z.strictObject` | Rejects unknown keys (default) |
| `strip`  | `z.object`       | Silently removes unknown keys  |
| `loose`  | `z.looseObject`  | Passes unknown keys through    |

### `format(input=camel|snake|pascal)` and `format(output=camel|snake|pascal)`

Applies a key-casing transform when parsing input and/or serializing output. Useful for external data sources that use a different naming convention than the application's internal camelCase convention.

```
contract format(input=camel) mode(loose) WebhookPayload: {
    eventType: string
    createdAt: datetime
    organizationId: uuid
}
```

With `format(input=camel)`, the schema accepts camelCase keys (e.g. `eventType`) and transforms them to the internal camelCase representation. Use `format(input=snake)` to accept `snake_case` keys, or `format(input=pascal)` to accept `PascalCase` keys.

`format(output=snake)` transforms the output keys from internal camelCase to `snake_case` before serialization. Both args can be combined:

```
contract format(input=pascal, output=snake) ExternalEvent: {
    eventType: string
    createdAt: datetime
}
```

This accepts `PascalCase` input keys and emits `snake_case` output keys.

A contract inherits the casing of a base that sets one, and a base's fields are renamed along with the contract's own, whichever of them declares the `format()`. `contract format(input=snake) Stamped: Stamp & { stampNote: string }` accepts `stamped_by` from `Stamp` as well as `stamp_note`. A contract with `readonly` or `writeonly` fields is renamed the same way on both sides: requests are parsed from the input casing without the readonly fields, and responses carry the output casing without the writeonly ones.

A generated SDK follows the same split. A request is sent in the `input` casing and a response is read in the `output` casing. In the TypeScript SDK, a request body, query or header object that carries such a contract, directly or nested, is typed with `ExternalEventWireInput`, which has the keys the server parses (`EventType`, `CreatedAt`), while the response keeps `ExternalEventOutput`.

Multiple modifiers may appear in any order:

```
contract deprecated format(input=camel) mode(strip) OldWebhookPayload: {
    eventType: string
}
```

---

## Scalar Types

| Type       | Zod Output                                                           | Notes                                                                                                           |
| ---------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `string`   | `z.string()`                                                         |                                                                                                                 |
| `number`   | `z.number()`, preprocessed                                           | A non-blank numeric string converts; anything else reaches `z.number()` as it is, so `[]` and `""` are rejected |
| `int`      | `z.number().int()`, preprocessed                                     | Same conversion as `number`                                                                                     |
| `bigint`   | `z.bigint()`, preprocessed                                           | Integer of any size, sent as a digit string (`"123"`, or `"123n"`); any other text is rejected                  |
| `decimal`  | decimal.js `Decimal`                                                 | Exact decimal sent as a quoted string; see below                                                                |
| `boolean`  | `z.boolean()`, preprocessed                                          | Only the strings `"true"` and `"false"` convert; any other non-boolean is rejected                              |
| `date`     | Luxon `DateTime`                                                     | Text in the field's format on the wire, `yyyy-MM-dd` by default                                                 |
| `time`     | Luxon `DateTime`                                                     | Text in the field's format on the wire, `HH:mm:ss` by default                                                   |
| `datetime` | Luxon `DateTime`                                                     | Full ISO 8601 datetime                                                                                          |
| `duration` | Luxon `Duration`                                                     | ISO 8601 duration (e.g. `PT1H30M`, `P1D`)                                                                       |
| `interval` | Luxon `Interval`                                                     | ISO 8601 interval (e.g. `2024-01-01/2024-12-31`); serialized back to ISO string                                 |
| `email`    | `z.email()`                                                          |                                                                                                                 |
| `url`      | `z.url()`                                                            |                                                                                                                 |
| `uuid`     | `z.uuid()`                                                           |                                                                                                                 |
| `unknown`  | `z.unknown()`                                                        |                                                                                                                 |
| `null`     | `z.null()`                                                           | Typically used in union: `T \| null`                                                                            |
| `object`   | `z.record(z.string(), z.unknown())`                                  | Untyped/passthrough object                                                                                      |
| `binary`   | `z.custom<Buffer>(...)` on a server, `z.custom<Blob>(...)` in an SDK | Binary data validation                                                                                          |
| `json`     | Recursive `_ZodJson`                                                 | Any JSON-serializable value                                                                                     |

### `decimal`

`number` compiles to `z.number()`, an IEEE-754 double. Use `decimal` wherever a value has
to be exact: money, tax rates, anything a rounding error would corrupt.

```
contract Payslip: {
    gross: decimal(min=0, scale=2)
    rate: decimal
}
```

A decimal travels as a **quoted JSON string** (`{"gross": "1250.00"}`) and is parsed into a
decimal.js `Decimal` — the same class Prisma hands you for a `Decimal` column, so a value moves
between the two with no conversion. A raw JSON number is **rejected**, not coerced: by the time one
arrives it has already been through a double, which is exactly the loss the type prevents.

The string must be **plain digits**: an optional `-`, one or more digits, then optionally a `.`
and one or more digits. This is the OpenAPI `pattern` the docs plugin publishes,
`^-?[0-9]+(\.[0-9]+)?$`, and every generated server and SDK enforces the same grammar, so a value a
spec-validating client accepts is a value the server accepts. Exponents (`"1e5"`), hex or binary
(`"0x1F"`), a leading `+`, `_` separators, a bare `".5"` or `"5."`, surrounding whitespace, and
`"NaN"` or `"Infinity"` are all rejected. The server answers them with a 400.

| Argument | Meaning                                                                  |
| -------- | ------------------------------------------------------------------------ |
| `min`    | Minimum value, inclusive. Compared as an exact decimal, never as a float. |
| `max`    | Maximum value, inclusive.                                                |
| `scale`  | Maximum decimal places, counted after trailing zeros are dropped.        |

`scale` is a **validation** constraint — "at most N decimal places" — not a formatting directive.
The wire value stays decimal.js-normalized, so `"1250.00"` reads back as `"1250"`; the two are the
same number. Format at the display edge if you need trailing zeros. Places are counted on that
normalized value, so trailing zeros are free: `"1.10"` passes `scale=1`, and `"1.01"` does not. The
published OpenAPI `pattern` counts them the same way (`^-?[0-9]+(\.[0-9]{1,N}0*)?$`), as does
pydantic `condecimal(decimal_places=)`. `scale=0` allows only a whole number, optionally written with
an all-zero fraction such as `"5.00"`.

Generated code keeps values out of exponential notation, which would otherwise send `0.00000001`
as `"1e-8"`. Server code (routers, MCP servers and server types) does it with
`Decimal.set({ toExpNeg: -9e15, toExpPos: 9e15 })`. That is global decimal.js configuration and
affects every `Decimal` in the server process, which is what reaches the values a handler builds
and returns. The TypeScript SDK leaves the global alone, because it runs inside someone else's
app: it builds the decimals it revives with a private `Decimal.clone()` carrying those settings,
and writes request values with `toFixed()`.

---

## Compound Types

Compound types take arguments in parentheses. Arguments may be type expressions, key=value constraint pairs, or literals.

| Syntax                             | Zod Output                             |
| ---------------------------------- | -------------------------------------- |
| `array(T)`                         | `z.array(T)`                           |
| `array(T, min=1, max=10)`          | `z.array(T).min(1).max(10)`            |
| `tuple(A, B, C)`                   | `z.tuple([A, B, C])`                   |
| `record(K, V)`                     | `z.record(K, V)`                       |
| `enum(a, b, c)`                    | `z.enum(["a", "b", "c"])`              |
| `literal("val")`                   | `z.literal("val")`                     |
| `literal(42)`                      | `z.literal(42)`                        |
| `literal(true)`                    | `z.literal(true)`                      |
| `lazy(T)`                          | `z.lazy(() => T)`                      |
| `discriminated(by=k, A \| B \| C)` | `z.discriminatedUnion("k", [A, B, C])` |

An object field whose type contains `lazy(T)` is emitted as a getter that names `T` directly, for
example `get parent() { return T.optional(); }`. Zod 4 reads the getter when it parses, and TypeScript
can infer a recursive type through it. `z.lazy` inside the schema's own initializer would leave the
schema typed `any`.

---

## Type Constraints

Scalar types accept constraint arguments in parentheses:

```
contract Validated: {
    slug: string(min=1, max=50, regex=/^[a-z0-9-]+$/)
    code: string(length=3)
    score: number(min=0, max=100)
    count: int(min=1)
    tags: array(string, min=1, max=20)
}
```

| Constraint        | Applies To            | Description                     |
| ----------------- | --------------------- | ------------------------------- |
| `min=N`           | string, number, array | Minimum length / value / count  |
| `max=N`           | string, number, array | Maximum length / value / count  |
| `length=N`        | string                | Exact string length             |
| `regex=/pattern/` | string                | Regex pattern validation. Patterns without `^`/`$` are auto-anchored for full-match semantics, in the Zod schema and the OpenAPI `pattern` alike, with a group around a top-level alternation (`/cat\|dog/` becomes `^(?:cat\|dog)$`); patterns with explicit anchors are emitted as-written. |
| `format=name`     | string                | Named format hint (passthrough) |

---

## Union and Intersection Types

Types can be composed with `|` (union) and `&` (intersection):

```
contract Response: {
    data: User | Team | null
    meta: Pagination & { total: int }
}
```

- `A | B` compiles to `z.union([A, B])`
- `A & B` compiles to `A.and(B)` — or `.extend()` when one side is an inline object and the other is a model reference

A leading `|` is permitted so multi-line unions read cleanly:

```
contract AuthenticationRequest:
    | ClientCredentialsAuthenticationRequest
    | PasswordAuthenticationRequest
    | RefreshTokenAuthenticationRequest
    | LinkAuthenticationRequest
    | OtpAuthenticationRequest
    | FidoAuthenticationRequest
```

---

## Discriminated Unions

When every member of a union carries a shared literal field, wrap it in
`discriminated(by=<field>, ...)` to emit a faster, narrower runtime check
and a richer OpenAPI schema:

```
contract CardPayment: { kind: literal("card"), last4: string(len=4) }
contract BankPayment: { kind: literal("bank"), accountId: string }
contract WirePayment: { kind: literal("wire"), swift: string }

contract PaymentMethod:
    discriminated(by=kind, CardPayment | BankPayment | WirePayment)
```

What you get:

| Output           | Result                                                                  |
| ---------------- | ----------------------------------------------------------------------- |
| **Zod**          | `z.discriminatedUnion("kind", [CardPayment, BankPayment, WirePayment])` |
| **TypeScript**   | `CardPayment \| BankPayment \| WirePayment` (TS narrows on `kind`)      |
| **OpenAPI**      | `oneOf` with a `discriminator: { propertyName, mapping }` block         |
| **Python (SDK)** | `Annotated[Union[...], Field(discriminator="kind")]` (Pydantic v2)      |

The compiler validates discriminated unions at parse time:

- Every member must be a model reference or inline object
- Every member must contain a field matching the discriminator name
- That field must be a `literal(...)` or `enum(...)` type
- At least two members are required

Failing any check produces a warning that points to the offending member.

---

## Field Syntax

Fields follow the pattern:

```
name?: [modifiers] TypeExpression [= defaultValue]  # optional comment
```

### Optionality

`?` after the field name marks it optional:

```
nickname?: string
```

Compiles to `.optional()` on the field's schema.

### Nullability

Include `null` in a union to allow null values:

```
middleName: string | null
deletedAt: datetime | null
```

Compiles to `.nullable()` on the field's schema.

### Field Modifiers

Modifiers appear after `:` and before the type expression, in any order.

**`readonly`** — present only in the read schema (excluded from write/input). Use for server-generated values:

```
id: readonly uuid
createdAt: readonly datetime
```

**`writeonly`** — present only in the write/input schema (excluded from read). Use for secrets:

```
password: writeonly string
```

**`deprecated`** — marks the field as deprecated. Can be combined with `readonly`/`writeonly` in either order:

```
legacyId: deprecated string
token: deprecated writeonly string
apiKey: writeonly deprecated string   # order doesn't matter
```

Effect: emits `/** @deprecated */` in generated TypeScript, sets `deprecated: true` in OpenAPI property schema.

When a model contains `readonly` or `writeonly` fields, the compiler generates three schemas:

- `ModelBase` — all fields (internal, used for `.extend()`)
- `Model` — read schema (omits `writeonly` fields)
- `ModelInput` — write schema (omits `readonly` fields)

### Default Values

```
status: enum(active, inactive) = active
retries: int = 3
label: string = "untitled"
enabled: boolean = true
```

Compiles to `.default(value)` on the schema.

### Inline Object Types

Fields can declare anonymous nested objects inline. Mode modifiers are supported:

```
contract Order: {
    id: uuid
    address: {
        street: string
        city: string
        zip: string(length=5)
    }
    metadata: mode(strip) {
        source: string
        campaign?: string
    }
}
```

Inline objects also support intersection with a model reference:

```
query: Pagination & {
    status?: array(Status)
    from?: date
}
```

---

## Descriptions and Comments

`#` starts a line comment. Comments are contextually attached to the node they precede or follow inline.

```
# Represents an authenticated user
contract User: {
    id: readonly uuid     # server-assigned identifier
    name: string          # full display name
    email: email
}
```

- A `#` comment on the line **before** a `contract` becomes the model's `.describe()` string and appears in generated docs
- A `#` comment on a **type alias** line becomes its description: `contract Status: enum(a, b) # desc`
- A `#` comment **inline on a field** (same line) becomes the field's `.describe()` string
- A `#` comment on the line **before** a field becomes that field's description
- A `#` comment separated from the declaration below it by a **blank line** is standalone — a
  section divider rather than a description, and is not attached to any node
- A `#` comment may sit directly inside an `options { ... }` block, between its sub-blocks
- A `#` comment may sit **above** the `options` keyword, as a file header
- A `#` comment may sit inside a `security { ... }` block, above or below `policy:`, and above a
  `security:` key on a verb. This is where the reason for a policy floor is normally written
- A `#` comment run that **opens** an operation body, on the lines below the verb's `{` and above
  its first key, is the operation's description, every line of it
- A `#` comment may sit above any other key in an operation body, and after the last one
- A `#` comment may sit above a verb that already has its own inline `# ...`; the two are
  separate, and only the inline one becomes the operation's description
- A `#` comment may sit **after the last declaration** in a file
- A `#` comment may trail a `keys`/`services` entry or a `name:` value, provided a space
  separates it from the value. A `#` with no space before it belongs to the value, so an
  unquoted subpath import (`PetService: #modules/pet/pet.service.js`) and a name containing a
  `#` (`name: Generate C# client`) both parse as written. A `keys`/`services` value that needs a
  space followed by `#` inside it can be quoted. A `name:` value cannot: quotes are not syntax
  there and stay in the value, and the name still ends at the first space or tab followed by `#`

```
options {
    # resolved from the deploy environment
    keys: { area: payments }
}

# ─── Pet endpoints ───

# An order placed for purchasing a pet
contract Order: {
    id: readonly int
}
```

---

## Operation Declarations

`operation` declares a route with one or more HTTP method handlers. Compiles to a server router (Koa or Fastify; see `server.framework`).

### Basic Structure

```
operation /path: {
    get: {}
    post: {}
    put: {}
    patch: {}
    delete: {}
}
```

### Route Modifiers

Modifiers use function-call syntax on the `operation` keyword:

```
operation(internal) /admin/users: { get: {} }
operation(deprecated) /v1/users: { get: {} }
```

Every modifier binds tightly to the keyword it follows — `operation (internal)`, `get (public)`
and `404 (documented)` are all parse errors. The rule is deliberate: the syntax highlighter and
the formatter both assume there is no gap, so allowing one would mean a file that parses, never
highlights, and gets rewritten on save.

| Modifier     | Effect                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------- |
| `internal`   | By default: excluded from SDK / Python SDK / OpenAPI / Markdown output, included in the server router and Bruno collection. Each plugin accepts an `includeInternal: boolean` config option to override its default. |
| `deprecated` | Adds `@deprecated` JSDoc and `deprecated: true` in OpenAPI output for all operations on this route.     |

Route-level modifiers cascade to all operations. Individual operations can override using the same modifier syntax on the HTTP method verb (see below).

---

## Path Parameters

Declare path parameters with `{paramName}` in the route path:

```
operation /users/{id}: {
    params: {
        id: uuid
    }
    get: {}
}
```

Multiple parameters:

```
operation /orgs/{orgId}/members/{memberId}: {
    params: {
        orgId: uuid
        memberId: uuid # the member to fetch
    }
    get: {}
}
```

The `params` block can also reference a named contract type:

```
operation /users/{id}: {
    params: UserParams
    get: {}
}
```

An `objectMode` modifier can be applied to the params block:

```
params: mode(strip) {
    id: uuid
}
```

Path parameter types accept the full type-expression syntax — including constraints, enums, and unions:

```
operation /orders/{orderId}: {
    params: {
        orderId: int(min=1, max=5)
    }
    get: {}
}

operation /pets/{status}: {
    params: {
        status: enum(available, pending, sold)
    }
    get: {}
}
```

The compiler validates that every `{param}` in the path has a corresponding entry in the `params` block and warns on mismatches. Path parameters are compiled to the target framework's placeholder syntax in the generated router (`:param` for Koa).

---

## HTTP Method Blocks

Each HTTP verb opens a block with its operation details. An inline `#` comment after `{` becomes the operation's description:

```
get: { # list all active users
    service: UserService.list
    ...
}
```

A `#` comment on the line **before** a verb also becomes its description:

```
# Create a new user
post: {
    service: UserService.create
    ...
}
```

So does a comment run that opens the block, on the lines below `{`. Every line of it is kept, which
makes it the place for a description too long for one line:

```
get: {
    # Every declared user, active or not. Never pages: the list is what an admin
    # reads to find an account, and it is short.
    service: UserService.list
    ...
}
```

A comment on the `{` line itself is the inline form above, and a run below that one is prose above
the first key, not part of the description.

### Operation Modifiers

Apply a modifier to a specific verb:

```
operation(internal) /admin/users: {
    get(public): {   # overrides route-level internal — this one IS in the SDK
        response: { 200: { application/json: array(User) } }
    }
    post: {}         # still internal
    delete(deprecated): {}  # internal AND deprecated
}
```

| Modifier     | Scope          | Effect                                                                              |
| ------------ | -------------- | ----------------------------------------------------------------------------------- |
| `internal`   | operation      | Overrides a route-level `public` or no modifier to make this operation internal.    |
| `deprecated` | operation      | Marks this operation deprecated in OpenAPI and JSDoc.                               |
| `public`     | operation only | Overrides a route-level `internal` modifier to make this specific operation public. |

---

## Query Parameters

Declare query parameters inline or by reference:

```
get: {
    query: {
        page?: int
        limit?: int = 20
        search?: string
    }
}
```

Reference a named type:

```
get: {
    query: PaginationQuery
}
```

Intersection with inline additions:

```
get: {
    query: Pagination & {
        status?: array(Status)
        from?: date
        to?: date
    }
}
```

Apply an object mode to control unknown key handling:

```
get: {
    query: mode(strip) {
        page?: int
    }
}
```

---

## Request Headers

```
post: {
    headers: {
        authorization: string
        x-request-id?: uuid
        x-idempotency-key?: string
    }
}
```

Or by type reference, with optional mode:

```
post: {
    headers: mode(strip) WebhookHeaders
}
```

---

## Request Body

```
post: {
    request: {
        application/json: CreateUserInput
    }
}
```

Supported content types: `application/json`, `multipart/form-data`.

Inline body types are supported:

```
post: {
    request: {
        application/json: {
            name: string
            email: email
        }
    }
}
```

---

## Response

```
get: {
    response: {
        200: {
            application/json: User
        }
    }
}
```

Multiple status codes:

```
post: {
    response: {
        201: {
            application/json: User
        }
        422: {
            application/json: ValidationError
        }
    }
}
```

No-body response (status only):

```
delete: {
    response: {
        204:
    }
}
```

### Several content types for one status

A status may declare more than one mime. The service picks which it produced, and the router
sets `ctx.type` from that choice rather than from a fixed literal.

```
get: {
    response: {
        200: {
            image/png: binary
            image/jpeg: binary
        }
    }
}
```

The service returns `{ contentType: 'image/png' | 'image/jpeg'; body: Buffer }`, and the SDK
reports which mime came back alongside the data. When the declared bodies have different types,
`contentType` and `body` stay correlated as a union of members.

### Which statuses the service produces

A status is **emitted** — returned by the service and written by the router — if it has a block,
or is 2xx. Everything else is **documented**: it appears in OpenAPI, the SDKs and the docs, but
something other than the service produces it (middleware, a framework short-circuit, or the
thrown-error path).

| Declaration | Default | Why |
| --- | --- | --- |
| any status with a block — `200: { … }`, `422: { application/json: Problem }` | emitted | the block describes what the service produces |
| 2xx bare — `204:` | emitted | a real outcome the handler chooses |
| 3xx/4xx/5xx bare — `304:`, `400:`, `404:` | documented | middleware or the error path produces it |

Two ways to override the default:

```
304: {}                                  # empty block: the service returns this, with no body
404(documented): { application/json: Problem }   # declared shape, but thrown rather than returned
```

An error status carrying a body is emitted like any other, so the handler returns the problem
document instead of throwing:

```
get: {
    response: {
        200: { application/json: Pet }
        422: { application/json: Problem }
        404:
    }
}
```

The service returns `{ status: 200; … } | { status: 422; … }` and the router switches on
`result.status`. Marking the 422 `(documented)` puts it back on the throw path and restores the
single-status shape. `(documented)` on a bare bodyless 3xx/4xx/5xx changes nothing and warns.

Client-side, the SDK's return type covers every status a caller can *receive* as a value: every
emitted status, plus non-emitted ones below 400 such as a `304` produced by conditional-GET
middleware. Those are passed to the shared fetch as `expectStatuses` so they no longer surface as
`SdkError`. What remains — non-emitted 4xx/5xx — is the throw path, typed via a per-operation
`…ErrorBody` alias referenced from the method's `@throws` tag.

### Server-Sent Events (streaming)

A `text/event-stream` body makes the operation a stream of Server-Sent Events. The declared type is
the schema of one event's JSON `data`, usually a discriminated union:

```
contract ChatStreamEvent: discriminated(by=type, ChatDelta | ChatDone)

operation /conversations/{id}/stream: {
    params: { id: uuid }
    get: {
        sdk: streamConversation
        service: ChatService.stream
        response: {
            200: { text/event-stream: ChatStreamEvent }
            404:
        }
    }
}
```

A streaming operation has one shape, checked at build time:

- the stream is on a 2xx status, and is that status's only content type;
- every other status is an error the service throws (a bare `404:`, or a body marked
  `(documented)`), so the stream is the only outcome the service writes;
- the event type is JSON, so it cannot be `binary`;
- a request body cannot be `text/event-stream`.

Generated effects:

- **TypeScript SDK** returns `Promise<SseEventStream<ChatStreamEvent>>`, an async iterable of
  parsed events, and takes a trailing optional `requestOptions: { signal?, lastEventId? }`. The
  request goes through the same `SdkFetch` as every other method, so custom fetch, auth headers and
  a non-2xx `SdkError` behave as before. Each event's `data` is parsed with `JSON.parse` and the
  same revivers a buffered body gets. Leaving the `for await` loop
  early, or aborting the signal, closes the connection. To resume after a drop, call again with
  `lastEventId: stream.lastEventId`, which is sent as `Last-Event-ID`.

  ```typescript
  const stream = await sdk.chat.streamConversation(id, { signal });
  for await (const event of stream) {
      if (event.type === 'delta') render(event.text);
  }
  ```
- **TypeScript router** hands the service an `EventSink<ChatStreamEvent>` and the client's resume
  point in place of taking a returned body: `stream(id, events, lastEventId)`, after the usual
  params, body, query and headers arguments. `lastEventId` is ServerKit's `resolveLastEventId` over
  the `Last-Event-ID` header and a `?lastEventId=` query value, `0` for a fresh client.

  ```typescript
  import type { EventSink } from '../routes/chat.router.js'; // the router generated for chat.ck

  async stream(id: string, events: EventSink<ChatStreamEvent>, lastEventId: number): Promise<void> {
      const conversation = await this.load(id); // throwing here still answers 404
      for await (const token of this.llm.reply(conversation, { signal: events.signal })) {
          events.send({ type: 'delta', text: token.text }, { id: token.seq });
      }
      events.send({ type: 'done', tokens: conversation.tokens });
  }
  ```

  The response opens on the service's first use of the sink (`send`, `onClose` or `signal`), so a
  service can still throw an error status before then. The stream ends when the service method
  settles; a service that streams until the client leaves awaits `events.signal`. `signal` also
  aborts when the client disconnects or the server shuts down. Events are serialized like a JSON
  body (`bigint` and `date`/`time` formatting included), but `validateResponses` does not apply.
  The router exports `EventSink` for the service to name the type.

  On Fastify the stream is ServerKit's `openSseReply`, and the route carries
  `config: { contractkit: { stream: true } }` so an application hook can skip work that does not
  suit a long-lived request, such as a per-request database transaction. The plugin aborts its
  streams from a `preClose` hook, which ServerKit reaches when its lifecycle signal aborts, so
  shutdown drains them without passing `builder.lifecycleSignal` in. On Koa the stream is
  `openSseStream`; a Koa router has no close hook to reach, so its streams end when ServerKit's
  shutdown grace closes the socket.
- **MCP** never generates a tool for a streaming operation (a tool returns one result); one marked
  `mcp` warns.
- **OpenAPI** emits `content['text/event-stream'].schema` as the event schema, with
  `x-contractkit-stream: true` on the media type, since OpenAPI 3.1 cannot say the schema is per
  event. **Markdown, Mintlify and Docusaurus** label the response "a stream of `<Event>` events".
- **Python, Kotlin, Swift and C# SDKs** do not stream. Each warns at build time and reads the
  whole response as one string, as they did before `text/event-stream` had a meaning of its own.

### Typed response headers

Each status code can declare typed response headers alongside the body. Names use the on-the-wire form (hyphens allowed, case-insensitive). The `?` suffix marks a header optional.

```
get: {
    response: {
        200: {
            application/json: Transfer
            headers: {
                preference-applied?: string
                vary?: string
                etag: string # cache validator
            }
        }
    }
}
```

Generated effects:

- **OpenAPI** emits `headers:` under each response with the schema and required flag.
- **TypeScript SDK** changes the method's return shape from `Promise<T>` to `Promise<{ data: T; headers: { preferenceApplied?: string; ... } }>` (or `Promise<{ headers: ... }>` for void responses). Header names are camelCased. Each value is read from the `Headers` object and converted to its declared type: `number` and `int` through `Number()`, `boolean` as `=== 'true'`, `bigint` through a strict parser that throws on anything else, and `datetime`, `date`, `time` and `duration` to Luxon objects. String-like types and `interval` stay strings. An absent optional header is `undefined`, and a type that cannot be read from a header fails generation.
- **TypeScript router** types the service method's return as `{ body, headers }` (or `{ headers }` for void), and the wrapper sets each declared header (`ctx.set` on Koa, `reply.header` on Fastify) with `String(value)`, or `toFormat()` for a `date` or `time`.
- **Python SDK** generates a per-method `TypedDict` (e.g. `GetTransferHeaders`) and changes the return type to `tuple[T, GetTransferHeaders]` (or `GetTransferHeaders` for void). Header keys are snake_cased; values come from the lower-cased response-header dict.
- **Bruno** adds an `isDefined` runtime assertion for each required response header on the asserted status code, and lists all declared headers in the request's `docs` block.
- **Markdown docs** render a `Response headers` table per status code.

Operations without a `headers` block on their response keep the current return shape — this change is opt-in per response.

---

## Security

Security can be declared at the file level (inside the `options` block), at the route level, or at the operation level. It cascades from operation → route → file → config default.

**Explicitly public** (no auth required):

```
post: {
    security: none
    ...
}
```

**Require a named policy** (e.g. for step-up auth or scope enforcement):

```
get: {
    security: {
        policy: paymentsWrite
    }
    ...
}
```

Use `policy: none` to explicitly bypass policy enforcement on an otherwise-authenticated route. Route-level security applies to all operations in the route unless overridden:

```
operation /admin/users: {
    security: {
        policy: adminWrite
    }

    get: {}      # requires the adminWrite policy
    post: {}     # requires the adminWrite policy

    delete: {
        security: none   # overridden — public
    }
}
```

---

## Service Binding

Binds the operation to a service method. The service name must be declared in the `options` block.

```
post: {
    service: UserService.create
    ...
}
```

The generated router imports and calls `UserService.create(ctx)`.

---

## SDK Method Name

By default the SDK method name is derived from the route path and HTTP verb. To override it explicitly:

```
get: {
    sdk: getById
    service: UserService.getById
    ...
}
```

---

## MCP Exposure

Mark an individual HTTP verb as MCP-exposed so an MCP plugin can generate a tool/route for it. The `mcp` field is per-verb (each verb maps to one MCP tool) and defaults to `false` — an absent `mcp` or `mcp: false` means "not exposed."

The simplest form is a boolean, which derives all tool metadata from the operation:

```
get: {
    name: Get Route
    mcp: true
    service: RoutesService.getRoute
    response: {
        200: { application/json: Application }
    }
}
```

`mcp: exclude` is `false` and more: the operation is no tool, and it is also kept out of an MCP
catalog of every operation (the TypeScript plugin's `mcp.catalog`, see
[config.md](./config.md#the-catalog)). Use it for an operation an agent must never reach, even
through a meta tool that searches the API.

For explicit MCP tool metadata, use the settings block:

```
post: {
    service: RoutesService.search
    mcp: {
        name: "searchRoutes"
        title: "Search routes"
        description: "Full-text search across routes; returns matches."
        hint: readOnly, idempotent, nonDestructive
    }
    request:  { application/json: RouteQuery }
    response: { 200: { application/json: RouteList } }
}
```

Settings:

| Key | Value | Meaning |
| --- | --- | --- |
| `name` | quoted string | Tool id override (else derived from `sdk` → `name` → HTTP method + path) |
| `title` | quoted string | Human display title |
| `description` | quoted string | LLM-facing tool description (distinct from the `#` doc comment) |
| `hint` | comma-separated tokens | MCP tool annotation hints |
| `ui` | quoted `ui://` URI | The MCP App (MCP UI) a host renders with the tool's results |
| `confirm` | `true` / `false` | Whether a call needs the person's own confirmation in their MCP client before it runs |
| `list` | `true` / `false` | Whether the tool is listed in `tools/list`. Default `true`; `false` keeps the settings for the catalog only |

`hint` is a bracket-less comma-separated token list (like `enum(...)` args without the parens). Each token sets one MCP annotation; positive/negative pairs let you turn a hint on or off (two of the four default to `true` in MCP):

| Token | Sets | Token | Sets |
| --- | --- | --- | --- |
| `readOnly` | `readOnlyHint = true` | `nonReadOnly` | `readOnlyHint = false` |
| `idempotent` | `idempotentHint = true` | `nonIdempotent` | `idempotentHint = false` |
| `destructive` | `destructiveHint = true` | `nonDestructive` | `destructiveHint = false` |
| `openWorld` | `openWorldHint = true` | `closedWorld` | `openWorldHint = false` |

Unknown keys, unknown or conflicting hint tokens (e.g. both `readOnly` and `nonReadOnly`), and duplicates are compile-time errors.

A generated tool always publishes all four annotations, so a client never falls back to MCP's own defaults (under which an unannotated tool is destructive and open-world). Each hint `hint:` leaves unset comes from the HTTP method:

| Method | Hints |
| --- | --- |
| `GET` | `readOnly`, `idempotent` |
| `PUT` | `idempotent` |
| `DELETE` | `destructive` |
| `POST`, `PATCH` | none: not read-only, not destructive |

Every other hint is `false`, `openWorldHint` included: a tool calls the app's own service in-process.

`ui` links the tool to an [MCP App](https://github.com/modelcontextprotocol/ext-apps): a `ui://` HTML resource the host renders in a sandboxed frame beside the conversation. The TypeScript plugin wraps the tool's definition in `@maroonedsoftware/mcp`'s `withMcpUi`, which sets `_meta.ui.resourceUri`; the server registers the resource itself (an `McpUiResource`). A value that is not a `ui://` URI is a compile-time error.

```ck
get: {
    service: OrdersService.get
    mcp: {
        hint: readOnly
        ui: "ui://acme/order.review"
    }
    response: { 200: { application/json: Order } }
}
```

`confirm: true` declares that a call to the tool must be confirmed by the person using the MCP client, not just by the model choosing it: moving money, changing pay, or adding a person, say. ContractKit only declares the requirement; the server enforces it, typically by asking the client to show the exact change (MCP elicitation) and refusing the call when the client cannot. The annotation hints are advice a client may ignore, so `confirm` is separate from them and never implied by `destructive`. `confirm: false` and leaving it out both mean no confirmation. Any value other than `true` or `false` is a compile-time error. The TypeScript plugin publishes it in the tool definition's `_meta` as `'contractkit/confirm': true`, and leaves the generated handler unchanged: the server's dispatcher or transport reads the flag from the definition and runs its own confirmation before calling the tool.

```ck
post: {
    service: PayoutsService.create
    mcp: {
        hint: destructive
        confirm: true
    }
    request: { application/json: PayoutRequest }
    response: { 201: { application/json: Payout } }
}
```

A settings block lists its tool in `tools/list`, as `mcp: true` does. `list: false` keeps the block's settings without listing it: the operation's handler in the catalog of every operation (`mcp.catalog` in the TypeScript plugin) carries the description, the hints and `confirm`, and `tools/list` leaves it out. That is how an operation a meta tool reaches through the catalog is marked `confirm: true` without joining the listed set. Without the catalog nothing is generated for it. Any value other than `true` or `false` is a compile-time error.

```ck
post: {
    service: PlayoutService.stop
    mcp: {
        confirm: true
        list: false
    }
}
```

### Generating an MCP server (TypeScript plugin)

The `@contractkit/plugin-typescript` plugin turns `mcp`-flagged operations into a
[`@maroonedsoftware/mcp`](https://github.com/MaroonedSoftware/ServerKit/tree/main/packages/mcp) server
via an `mcp` sub-config:

```json
"@contractkit/plugin-typescript": {
    "mcp": {
        "baseDir": "apps/api/",
        "output": { "tools": "src/mcp/{filename}.mcp.ts" },
        "servicePathTemplate": "#modules/{kebab}/{kebab}.service.js"
    }
}
```

For each `.ck` file with at least one flagged op it emits `<filename>.mcp.ts` — one `@Injectable()`
tool-handler class per operation (mirroring the server router split) — plus a `mcp.tools.ts` aggregator
exporting `registerMcpTools(container)` (which assembles the DI `McpToolHandlerMap`) and, unless
`emitRouter: false`, a `mcp.router.ts` with the `POST /mcp` route. Each tool handler:

- derives its tool name from `mcp.name` → `sdk` → `name` → the HTTP method + path (the last three
  snake-cased), and its class name from that with an `McpTool` suffix;
- advertises `inputSchema`/`outputSchema` (JSON Schema) generated from the operation's Zod schemas via
  `z.toJSONSchema()`, and validates incoming args against the same schema;
- constructor-injects the operation's `service` and calls it in-process, returning the result as MCP
  tool content. MCP requires `structuredContent` to be an object, so a list result is reported as
  `{ items }` and a scalar or `null` as `{ value }`, with `outputSchema` wrapped to match. A
  `format()` result and one the service hands back in an envelope (several statuses, response
  headers) are reported as text only.

`registerMcpTools` **builds and returns** the map; it registers nothing. Registration belongs to
InjectKit's `Registry` (composition phase), not to a `Container` (resolution phase), so bind the
aggregator from a factory, which is what supplies the `Container` it needs:

```typescript
registry.register(McpToolHandlerMap).useFactory(registerMcpTools).asSingleton();
```

`registerMcpToolClasses(registry)`, also in `mcp.tools.ts`, registers every tool class on the same
`Registry` so the aggregator can resolve them.

By default a tool constructor-injects its service and `PolicyService` once, when the map is built.
Set `mcp.resolve: "perCall"` to resolve both in `handle()` from the request's scoped container
instead, the way the HTTP router resolves a service from `ctx.container`, so a request-scoped
service sees the caller's actor. See [config.md](./config.md#mcp).

Each tool handler also enforces its operation's `security`, cascaded operation → route → file, before
it parses any arguments: a tool is another way to invoke the operation, not a way around its gate. An
operation that declares nothing takes the same MFA policy `requirePolicy()` applies to its HTTP route;
`security: none` emits no check. The `POST /mcp` route's own guard closes the mount rather than the
individual tools, and `mcp.security` configures it — see [config.md](./config.md#mcp) for both rules
and the runtime wiring they expect.

Tools require the model **Zod schemas** to be generated (via the `server` sub-config with `zod: true`,
or the `zod` sub-config); set `mcp.output.types` to point at them explicitly if neither is configured.
`internal` operations are excluded unless `includeInternal: true`. The generated code depends on
`@maroonedsoftware/mcp` (>= 0.3.0, for `requireMcpPolicy`), `@maroonedsoftware/policies` (>= 0.6.9),
`@maroonedsoftware/authentication` (>= 4.31.0, for `MFA_SATISFIED_POLICY`),
`@modelcontextprotocol/sdk`, `injectkit`, and `zod`; the runtime owns the JSON-RPC lifecycle, session
management, Streamable HTTP transport, and authentication.

---

## Webhook Signature

For HMAC-authenticated webhooks, bind the operation to a signature key:

```
post: {
    signature: MODERN_TREASURY_WEBHOOK
    security: none
    headers: WebhookHeaders
    request: {
        application/json: unknown
    }
    response: {
        204:
    }
}
```

The `signature` value must match an HMAC scheme name in the config. The generated router middleware validates the HMAC signature before the handler runs.

To attach a signature-scoped policy, use the block form. `options:` carries the HMAC scheme name (same value as the bare form), and `policy:` names a policy that gates the signature check:

```
post: {
    signature: {
        options: SLACK_WEBHOOK
        policy: slackSignatureValid
    }
    security: none
    response: {
        204:
    }
}
```

Both forms are interchangeable — the bare `signature: KEY` is shorthand for a block with only `options:`. The block's `policy:` is distinct from `security: { policy: }`; it is passed through to the generated `requireSignature('SLACK_WEBHOOK', { policy: 'slackSignatureValid' })` middleware.

---

## Per-Operation Plugin Extensions

An operation can attach plugin-specific configuration via the `plugins:` block. Each entry maps a plugin name to a JSON-like value (string, number, boolean, null, object, array) — the plugin owns its schema for that value:

```
post: {
    plugins: {
        bruno: {
            template: "file://request-token.yml"
        }
    }
    request: {
        application/json: AuthRequest
    }
    response: {
        200: { application/json: AuthResponse }
    }
}
```

Any string starting with `file://` is treated as a path relative to the `.ck` file, and any string starting with `http://` or `https://` is fetched via GET; in both cases the CLI replaces the URL with the response body before plugins run. The original (raw) tree lives at `op.plugins`; the resolved tree lives at `op.pluginExtensions`. Missing files, network errors, and non-2xx responses emit a warning and leave the URL string in place.

When the build cache is enabled, successful HTTP responses are persisted under `<rootDir>/.contractkit/cache/http/` (keyed by URL hash) and reused on subsequent runs without hitting the network. The build hash cache lives next to it at `<rootDir>/.contractkit/cache/build.json`. Add `.contractkit/` to `.gitignore`. Pass `--force` (or set `cache: false`) to bypass both caches. Each unique URL is also deduplicated within a single run.

Plugins can validate their entry shape at compile time by implementing `validateExtension(value)` on the `ContractKitPlugin` interface and returning `{ errors?: string[]; warnings?: string[] }`. The CLI matches each entry's key against each plugin's `name` and runs the validator post-resolution. The Bruno plugin uses this to enforce a `{ template?: string }` shape and reject unknown fields.

This is the escape hatch for cases where a plugin's generated output needs to be replaced or augmented with hand-authored content (for example, a Bruno request that needs a post-response script to extract an auth token).

---
