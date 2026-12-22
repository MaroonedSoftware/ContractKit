# API Reference

## Table of Contents

**Endpoints**

- [Fetch an invoice](#fetch-an-invoice)
- [Fetch one seat](#fetch-one-seat)
- [Fetch a row by its seat class](#fetch-a-row-by-its-seat-class)
- [Replace a note](#replace-a-note)
- [Generate C# client](#generate-c-client)
- [2fa setup](#2fa-setup)
- [Current service status](#current-service-status)

<details>
<summary><strong>Billing</strong> (14)</summary>

- [Create a payment](#create-a-payment)
- [List payments](#list-payments)
- [Search payments with a filter model](#search-payments-with-a-filter-model)
- [Create several payments at once](#create-several-payments-at-once)
- [Fetch one payment](#fetch-one-payment)
- [Update a payment with form data](#update-a-payment-with-form-data)
- [Delete a payment — declares only a documented error status](#delete-a-payment-declares-only-a-documented-error-status)
- [Upload a receipt image](#upload-a-receipt-image)
- [Look up a refund by its originating payment](#look-up-a-refund-by-its-originating-payment)
- [Store a credential](#store-a-credential)
- [Open a session](#open-a-session)
- [Search payments with snake_case filter and header models](#search-payments-with-snake-case-filter-and-header-models)
- [Search payments with a snake_case filter extended inline](#search-payments-with-a-snake-case-filter-extended-inline)
- [Save a scoped search](#save-a-scoped-search)

</details>

<details>
<summary><strong>Kitchen</strong> (9)</summary>

- [Several statuses, and two content types on one of them](#several-statuses-and-two-content-types-on-one-of-them)
- [A method name that is a keyword in the target languages](#a-method-name-that-is-a-keyword-in-the-target-languages)
- [The one verb with no HttpMethod static of its own on every C# target framework](#the-one-verb-with-no-httpmethod-static-of-its-own-on-every-c-target-framework)
- [Post ledger](#post-ledger)
- [Stamp](#stamp)
- [Mint](#mint)
- [List tokens](#list-tokens)
- [One status with two content types and response headers, so the headers are read before the mime dispatch](#one-status-with-two-content-types-and-response-headers-so-the-headers-are-read-before-the-mime-dispatch)
- [An enum query parameter, sent by its wire spelling and never as the unknown member](#an-enum-query-parameter-sent-by-its-wire-spelling-and-never-as-the-unknown-member)

</details>

<details>
<summary><strong>Quoting</strong> (2)</summary>

- [Read from C:\users\new\x, never """ or */](#read-from-c-users-new-x-never-or-)
- [One inline body per content type, each validated by its own schema](#one-inline-body-per-content-type-each-validated-by-its-own-schema)

</details>

<details>
<summary><strong>Chat</strong> (1)</summary>

- [Stream](#stream)

</details>

**Models**

- [Invoice](#invoice)
- [Seat](#seat)
- [SeatRef](#seatref)
- [Note](#note)
- [Heartbeat](#heartbeat)

<details>
<summary><strong>Billing</strong> (14)</summary>

- [Payment](#payment)
- [Credential](#credential)
- [AdminCredential](#admincredential)
- [Session](#session)
- [PaymentRef](#paymentref)
- [UpdatePaymentForm](#updatepaymentform)
- [UploadReceiptForm](#uploadreceiptform)
- [PaymentFilter](#paymentfilter)
- [TenantHeaders](#tenantheaders)
- [SnakeFilter](#snakefilter)
- [SnakeHeaders](#snakeheaders)
- [PaymentScope](#paymentscope)
- [ScopedFilter](#scopedfilter)
- [SavedSearch](#savedsearch)

</details>

<details>
<summary><strong>Kitchen</strong> (14)</summary>

- [Rating](#rating)
- [Folder](#folder)
- [Tally](#tally)
- [Doc](#doc)
- [Card](#card)
- [Bank](#bank)
- [Instrument](#instrument)
- [Token](#token)
- [Owned](#owned)
- [Named](#named)
- [Shared](#shared)
- [Stamp](#stamp)
- [Stamped](#stamped)
- [Ledger](#ledger)

</details>

<details>
<summary><strong>Quoting</strong> (1)</summary>

- [Report](#report)

</details>

<details>
<summary><strong>Chat</strong> (3)</summary>

- [ChatDelta](#chatdelta)
- [ChatDone](#chatdone)
- [ChatStreamEvent](#chatstreamevent)

</details>

---

## Endpoints

### Fetch an invoice

**`GET`** `/invoices/{invoice-id}`

> [!NOTE]
> SDK method: `getInvoice`

#### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `invoice-id` | `string` | Yes | Path parameter. |

</details>

#### Response

`200 OK` — Returns a [Invoice](#invoice) object.

`404 Not Found`


---

### Fetch one seat

**`GET`** `/seats/{class}`

> [!NOTE]
> SDK method: `getSeat`

#### Attributes

<details>
<summary>Attributes (5)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `class` | `string` | Yes | Path parameter. |
| `from` | `string` | No |  |
| `from` | `string` | No |  |
| `in` | `string` | No |  |
| `pageSize` | `number` | No |  |

</details>

#### Response

`200 OK` — Returns a [Seat](#seat) object.

Response headers:

| Header | Type | Description |
| ------ | ---- | ----------- |
| `from` | `string` |  |


---

### Fetch a row by its seat class

**`GET`** `/rows/{class}`

> [!NOTE]
> SDK method: `getRow`

#### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `class` | `string` | Yes | Path parameter. |

</details>

#### Response

`200 OK` — Returns a [Seat](#seat) object.


---

### Replace a note

**`PUT`** `/notes/{body}`

> [!NOTE]
> SDK method: `putNote`

#### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `body` | `string` | Yes | Path parameter. |

</details>

#### Request body (`application/json`)

Accepts a [Note](#note) object.

#### Response

`200 OK` — Returns a [Note](#note) object.


---

### Generate C# client

**`GET`** `/names`

> [!NOTE]
> SDK method: `generateCClient`

#### Response

`200 OK` — Returns a [Note](#note) object.


---

### 2fa setup

**`POST`** `/names`

> [!NOTE]
> SDK method: `_2faSetup`

#### Response

`200 OK` — Returns a [Note](#note) object.


---

### Current service status

**`GET`** `/status`

> [!NOTE]
> SDK method: `getStatus`

#### Response

`200 OK` — Returns a [Heartbeat](#heartbeat) object.


### Billing

#### Create a payment

**`POST`** `/payments`

> [!NOTE]
> SDK method: `createPayment`

##### Request body (`application/json`)

Accepts a [Payment](#payment) object.

##### Response

`200 OK` — Returns a [Payment](#payment) object.

Response headers:

| Header | Type | Description |
| ------ | ---- | ----------- |
| `x-request-id` | `string` *(required)* |  |
| `x-ratelimit-remaining` | `number` *(required)* |  |
| `x-cache-hit` | `boolean` |  |
| `x-expires-after` | `string` |  |

`400 Bad Request`


---

#### List payments

**`GET`** `/payments`

> [!NOTE]
> SDK method: `listPayments`

##### Attributes

<details>
<summary>Attributes (5)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `cursor` | `string` | Yes |  |
| `x-tenant` | `string` | Yes |  |
| `api-key` | `string` | No |  |
| `limit` | `number` | No |  |
| `status` | `'pending' \| 'completed' \| 'failed'` | No |  |

</details>

##### Response

`200 OK` — Returns a list of [Payment](#payment) objects.


---

#### Search payments with a filter model

**`GET`** `/payments/search`

> [!NOTE]
> SDK method: `searchPayments`

##### Attributes

<details>
<summary>Attributes (5)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `x-tenant` | `string` | Yes |  |
| `ids` | `string[]` | No |  |
| `since` | `string` | No |  |
| `status` | `'pending' \| 'completed' \| 'failed'` | No |  |
| `xCorrelationId` | `string` | No |  |

</details>

##### Response

`200 OK` — Returns a list of [Payment](#payment) objects.


---

#### Create several payments at once

**`POST`** `/payments/batch`

> [!NOTE]
> SDK method: `createPayments`

##### Request body (`application/json`)

Accepts a list of [Payment](#payment) objects.

##### Response

`200 OK` — Returns a list of [Payment](#payment) objects.


---

#### Fetch one payment

**`GET`** `/payments/{paymentId}`

> [!NOTE]
> SDK method: `getPayment`

##### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `paymentId` | `string` | Yes | Path parameter. |

</details>

##### Response

`200 OK` — Returns a [Payment](#payment) object.

`404 Not Found`


---

#### Update a payment with form data

**`POST`** `/payments/{paymentId}`

> [!NOTE]
> SDK method: `updatePaymentWithForm`

##### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `paymentId` | `string` | Yes | Path parameter. |

</details>

##### Request body (`application/x-www-form-urlencoded`)

Accepts a [UpdatePaymentForm](#updatepaymentform) object.

##### Response

`204 No Content`


---

#### Delete a payment — declares only a documented error status

**`DELETE`** `/payments/{paymentId}`

> [!NOTE]
> SDK method: `deletePayment`

##### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `paymentId` | `string` | Yes | Path parameter. |

</details>

##### Response

`400 Bad Request`


---

#### Upload a receipt image

**`POST`** `/payments/{paymentId}/receipt`

> [!NOTE]
> SDK method: `uploadReceipt`

##### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `paymentId` | `string` | Yes | Path parameter. |

</details>

##### Request body (`multipart/form-data`)

Accepts a [UploadReceiptForm](#uploadreceiptform) object.

##### Response

`200 OK` — Returns a [Payment](#payment) object.


---

#### Look up a refund by its originating payment

> [!WARNING]
> **Deprecated** — this endpoint is deprecated and may be removed in a future version.

**`GET`** `/refunds/{paymentId}`

> [!NOTE]
> SDK method: `getRefund`

##### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `paymentId` | `string` | Yes | Path parameter. |

</details>

##### Response

`200 OK` — Returns a [Payment](#payment) object.

`404 Not Found`


---

#### Store a credential

**`POST`** `/credentials`

> [!NOTE]
> SDK method: `createCredential`

##### Request body (`application/json`)

Accepts a [AdminCredential](#admincredential) object.

##### Response

`200 OK` — Returns a [Credential](#credential) object.


---

#### Open a session

**`POST`** `/sessions`

> [!NOTE]
> SDK method: `createSession`

##### Request body (`application/json`)

Accepts a [Session](#session) object.

##### Response

`200 OK` — Returns a [Session](#session) object.


---

#### Search payments with snake_case filter and header models

**`GET`** `/payments/by-date`

> [!NOTE]
> SDK method: `searchPaymentsByDate`

##### Attributes

<details>
<summary>Attributes (3)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `fromDate` | `string` | No |  |
| `tagIds` | `string[]` | No |  |
| `tenantId` | `string` | No |  |

</details>

##### Response

`204 No Content`


---

#### Search payments with a snake_case filter extended inline

**`GET`** `/payments/by-date/scoped`

> [!NOTE]
> SDK method: `searchPaymentsScoped`

##### Attributes

<details>
<summary>Attributes (5)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `q` | `string` | Yes |  |
| `fromDate` | `string` | No |  |
| `tagIds` | `string[]` | No |  |
| `tenantId` | `string` | No |  |
| `xTrace` | `string` | No |  |

</details>

##### Response

`200 OK` — Returns `SnakeFilter & { q: string }`.


---

#### Save a scoped search

**`POST`** `/payments/by-date/scoped`

> [!NOTE]
> SDK method: `saveScopedSearch`

##### Request body (`application/json`)

Accepts `PaymentScope & SnakeFilter`.

##### Response

`200 OK` — Returns a [SavedSearch](#savedsearch) object.


### Kitchen

#### Several statuses, and two content types on one of them

**`GET`** `/folders/{folder-id}`

> [!NOTE]
> SDK method: `getFolder`

##### Attributes

<details>
<summary>Attributes (5)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `folder-id` | `string` | Yes | Path parameter. |
| `x-trace` | `string` | Yes |  |
| `depth` | `number` | No |  |
| `tags` | `string[]` | No |  |
| `x-opt` | `number` | No |  |

</details>

##### Response

`200 OK` `application/json` — Returns a [Folder](#folder) object.

`200` `text/plain` — Returns `string`.

Response headers:

| Header | Type | Description |
| ------ | ---- | ----------- |
| `x-count` | `number` *(required)* |  |
| `x-when` | `string` |  |
| `x-seq` | `bigint` |  |

`204 No Content`

`404 Not Found` — Returns a [Shared](#shared) object.


---

#### A method name that is a keyword in the target languages

**`PUT`** `/folders/{folder-id}`

> [!NOTE]
> SDK method: `import`

##### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `folder-id` | `string` | Yes | Path parameter. |

</details>

##### Request body (`application/json`)

Accepts a [Shared](#shared) object.

##### Response

`200 OK` — Returns a [Instrument](#instrument) object.


---

#### The one verb with no HttpMethod static of its own on every C# target framework

**`PATCH`** `/folders/{folder-id}`

> [!NOTE]
> SDK method: `touchFolder`

##### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `folder-id` | `string` | Yes | Path parameter. |

</details>

##### Request body (`application/json`)

Accepts a [Named](#named) object.

##### Response

`200 OK` — Returns a [Folder](#folder) object.


---

#### Post ledger

**`POST`** `/ledgers`

> [!NOTE]
> SDK method: `postLedger`

##### Request body (`application/json`)

Accepts a [Ledger](#ledger) object.

##### Response

`201 Created` — Returns a [Ledger](#ledger) object.


---

#### Stamp

**`POST`** `/stamps`

> [!NOTE]
> SDK method: `stamp`

##### Request body (`application/json`)

Accepts a [Stamped](#stamped) object.

##### Response

`201 Created` — Returns a [Stamped](#stamped) object.


---

#### Mint

**`POST`** `/tokens`

> [!NOTE]
> SDK method: `mint`

##### Request body (`application/json`)

Accepts a [Token](#token) object.

##### Response

`201 Created` — Returns a [Token](#token) object.

`400 Bad Request`


---

#### List tokens

**`GET`** `/tokens`

> [!NOTE]
> SDK method: `listTokens`

##### Response

`200 OK` — Returns a list of [Token](#token) objects.


---

#### One status with two content types and response headers, so the headers are read before the mime dispatch

**`GET`** `/folders/{folder-id}/export`

> [!NOTE]
> SDK method: `exportFolder`

##### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `folder-id` | `string` | Yes | Path parameter. |

</details>

##### Response

`200 OK` `application/json` — Returns a [Folder](#folder) object.

`200` `text/csv` — Returns `string`.

Response headers:

| Header | Type | Description |
| ------ | ---- | ----------- |
| `x-export-id` | `string` *(required)* |  |
| `x-rows` | `number` |  |


---

#### An enum query parameter, sent by its wire spelling and never as the unknown member

**`GET`** `/tallies`

> [!NOTE]
> SDK method: `listTallies`

##### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `rating` | `Rating` | No |  |

</details>

##### Response

`200 OK` — Returns a list of [Tally](#tally) objects.


### Quoting

#### Read from C:\users\new\x, never """ or */

**`GET`** `/reports/{reportId}`

> [!NOTE]
> SDK method: `getReport`

##### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `reportId` | `string` | Yes | Path parameter. |

</details>

##### Response

`200 OK` — Returns a [Report](#report) object.

Response headers:

| Header | Type | Description |
| ------ | ---- | ----------- |
| `x-month` | `string` *(required)* |  |


---

#### One inline body per content type, each validated by its own schema

**`PUT`** `/reports/{reportId}`

> [!NOTE]
> SDK method: `putReport`

##### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `reportId` | `string` | Yes | Path parameter. |

</details>

##### Request body (`application/json`)

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `title` | `string` | Yes |  |

</details>

##### Request body (`application/vnd.report+json`)

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `pages` | `number` | Yes |  |

</details>

##### Response

`204 No Content`


### Chat

#### Stream

**`GET`** `/conversations/{id}/stream`

> [!NOTE]
> SDK method: `streamConversation`

##### Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | Path parameter. |

</details>

##### Response

`200 OK` — Returns a stream of [ChatStreamEvent](#chatstreamevent) events (Server-Sent Events).

`404 Not Found`


## Models

### Invoice

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | *read-only* |
| `total` | `Decimal` | Yes |  |

</details>

### Seat

> A seat, whose field names are all reserved somewhere

<details>
<summary>Attributes (11)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `class` | `string` | Yes |  |
| `from` | `string` | No |  |
| `date` | `string` | Yes |  |
| `time` | `string` | No |  |
| `copy` | `string` | No |  |
| `modelDump` | `string` | No |  |
| `json` | `string` | No |  |
| `in` | `string` | No |  |
| `is` | `boolean` | No |  |
| `object` | `string` | No |  |
| `default` | `string` | No |  |

</details>

### SeatRef

> Path params declared as a model whose field is a keyword, referenced via `params: SeatRef`

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `class` | `string` | Yes |  |

</details>

### Note

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `text` | `string` | Yes |  |

</details>

### Heartbeat

> A service heartbeat — deliberately no bigint field and no `area` key

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `status` | `string` | Yes |  |
| `checkedAt` | `string` | Yes |  |

</details>

### Billing

#### Payment

> A customer payment

<details>
<summary>Attributes (7)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | *read-only* |
| `amount` | `number` | Yes |  |
| `unitPrice` | `Decimal` | Yes |  |
| `quantity` | `bigint` | Yes | *sent as a digit string, "123" or "123n"* |
| `createdAt` | `string` | Yes |  |
| `processingTime` | `string` | No |  |
| `status` | `'pending' \| 'completed' \| 'failed'` | Yes | *default: `pending`* |

</details>

#### Credential

> A stored credential — has a writeonly child, so its Base schema is read

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | *read-only* |
| `secret` | `string` | Yes | *write-only* |

</details>

#### AdminCredential

> Extends a writeonly base and is itself writeonly

Extends [`Credential`](#credential)

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `scope` | `string` | Yes |  |
| `token` | `string` | Yes | *write-only* |

</details>

#### Session

> A writeonly model nothing extends — its Base schema has no reader

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes |  |
| `refreshToken` | `string` | Yes | *write-only* |

</details>

#### PaymentRef

> Path params declared as a model, referenced via `params: PaymentRef`

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `paymentId` | `string` | Yes |  |

</details>

#### UpdatePaymentForm

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `note` | `string` | No |  |

</details>

#### UploadReceiptForm

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `caption` | `string` | No |  |
| `file` | `Blob` | No |  |

</details>

#### PaymentFilter

> Query params declared as a model, referenced via `query: PaymentFilter`

<details>
<summary>Attributes (3)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `status` | `'pending' \| 'completed' \| 'failed'` | No |  |
| `since` | `string` | No |  |
| `ids` | `string[]` | No |  |

</details>

#### TenantHeaders

> Request headers declared as a model. Header names are case-insensitive, so any casing of `xCorrelationId` matches.

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `x-tenant` | `string` | Yes |  |
| `xCorrelationId` | `string` | No |  |

</details>

#### SnakeFilter

> Query params and headers declared as format() models. Each schema is a pipe with no `.strict()` of
> its own, so the router applies the block's object mode to the object inside it. A query array is
> split on commas there too, read off the object's shape under its snake_case key.

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `fromDate` | `string` | No |  |
| `tagIds` | `string[]` | No |  |

</details>

#### SnakeHeaders

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `tenantId` | `string` | No |  |

</details>

#### PaymentScope

> A format() member of an intersection has no `.extend()` or `.shape`, being a pipe. The router and the
> schemas build the object from the member's own object (`SnakeFilter.in`) and end in one transform
> that renames the member's keys through its `.out`, passing every other key through.

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `region` | `string` | Yes |  |

</details>

#### ScopedFilter

> An alias of such an intersection, which is a pipe itself

```typescript
type ScopedFilter = SnakeFilter & PaymentScope
```

#### SavedSearch

> A field typed as one

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `label` | `string` | Yes |  |
| `filter` | `SnakeFilter & { q: string }` | Yes |  |

</details>

### Kitchen

#### Rating

> A named enum, so a field default has to resolve to a member rather than its wire spelling

```typescript
type Rating = 'good' | 'neutral' | 'bad'
```

#### Folder

> Self recursion through lazy(), mutual recursion through Doc, every container, both union
> forms, every scalar, unanchored string patterns, and field names that are keywords in the target languages

<details>
<summary>Attributes (25)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes |  |
| `class` | `string` | Yes |  |
| `default` | `string` | No |  |
| `rating` | `Rating` | No | *default: `neutral`* |
| `parent` | `Folder` | No |  |
| `readme` | `Doc` | No |  |
| `children` | `Folder[]` | Yes |  |
| `byName` | `Record<string, Folder>` | No |  |
| `span` | `[number, number]` | No |  |
| `stamped` | `[string, string, boolean]` | No |  |
| `slug` | `string` | No |  |
| `kind` | `string` | No |  |
| `label` | `string \| number` | Yes |  |
| `pinned` | `Doc \| Folder` | Yes | *nullable* |
| `instrument` | `Card \| Bank` | No |  |
| `origin` | `{ x: number; y: number }` | No |  |
| `size` | `bigint` | Yes | *sent as a digit string, "123" or "123n"* |
| `generation` | `bigint` | Yes | *default: `9007199254740993`*. *sent as a digit string, "123" or "123n"* |
| `price` | `Decimal` | Yes |  |
| `day` | `string` | No |  |
| `at` | `string` | No |  |
| `ttl` | `string` | No |  |
| `blob` | `Blob` | No |  |
| `extra` | `unknown` | No |  |
| `raw` | `JsonValue` | No |  |

</details>

#### Tally

> A service that adds an enum member must not break an older client: an SDK reads a value it does
> not know as unknown wherever an enum sits, and a plain string beside an enum in a union still gets
> one the enum does not know

<details>
<summary>Attributes (6)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `rating` | `Rating` | Yes |  |
| `status` | `'open' \| 'closed'` | No |  |
| `maybe` | `Rating` | Yes | *nullable* |
| `many` | `Rating[]` | Yes |  |
| `either` | `'open' \| 'closed' \| string` | Yes |  |
| `fallback` | `'open' \| 'closed' \| number` | Yes |  |

</details>

#### Doc

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes |  |
| `folder` | `Folder` | No |  |

</details>

#### Card

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `kind` | `'card'` | Yes |  |
| `last4` | `string` | Yes |  |

</details>

#### Bank

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `kind` | `'bank'` | Yes |  |
| `iban` | `string` | Yes |  |

</details>

#### Instrument

```typescript
type Instrument = Card | Bank
```

#### Token

> Decodes snake_case keys and encodes PascalCase ones

<details>
<summary>Attributes (3)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `accessToken` | `string` | Yes |  |
| `expiresIn` | `number` | No | *default: `3600`* |
| `refreshAfter` | `bigint` | No | *default: `9007199254740993`*. *sent as a digit string, "123" or "123n"* |

</details>

#### Owned

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | *read-only* |
| `secret` | `string` | Yes | *write-only* |

</details>

#### Named

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | `string` | Yes |  |

</details>

#### Shared

> Two flattened bases, split into a read and an input shape

Extends [`Owned`](#owned), [`Named`](#named)

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `label` | `string` | No | *default: `x`* |
| `instrument` | `Instrument` | No |  |

</details>

#### Stamp

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `stampedBy` | `string` | Yes |  |
| `stampedAt` | `string` | Yes |  |

</details>

#### Stamped

> A plain base under format(), which the schema inlines rather than extends

Extends [`Stamp`](#stamp)

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `stampNote` | `string` | No |  |

</details>

#### Ledger

> format() on a contract split for readonly and writeonly fields, applied to both of its schemas

<details>
<summary>Attributes (3)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | *read-only* |
| `entryCode` | `string` | Yes | *write-only* |
| `postedAt` | `string` | Yes |  |

</details>

### Quoting

#### Report

> A report stored under C:\users\reports, with a date format holding a quoted literal

<details>
<summary>Attributes (4)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes |  |
| `month` | `string` | Yes |  |
| `at` | `string` | No |  |
| `timeout` | `string` | No |  |

</details>

### Chat

#### ChatDelta

> A token of the reply as it is generated

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `type` | `'delta'` | Yes |  |
| `text` | `string` | Yes |  |

</details>

#### ChatDone

> The reply is complete

<details>
<summary>Attributes (2)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `type` | `'done'` | Yes |  |
| `tokens` | `bigint` | Yes | Total tokens, a bigint so each event goes through the reviver. *sent as a digit string, "123" or "123n"* |

</details>

#### ChatStreamEvent

```typescript
type ChatStreamEvent = ChatDelta | ChatDone
```
