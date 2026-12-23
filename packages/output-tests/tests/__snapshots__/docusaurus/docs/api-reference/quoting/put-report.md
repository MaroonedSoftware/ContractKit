---
title: "One inline body per content type, each validated by its own schema"
sidebar_label: "One inline body per content type, each validated by its own schema"
sidebar_position: 2
mdx:
    format: "md"
---

**`PUT`** `/reports/{reportId}`

:::note
SDK method: `putReport`
:::

## Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `reportId` | `string` | Yes | Path parameter. |

</details>

## Request body (`application/json`)

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `title` | `string` | Yes |  |

</details>

## Request body (`application/vnd.report+json`)

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `pages` | `number` | Yes |  |

</details>

## Response

`204 No Content`
