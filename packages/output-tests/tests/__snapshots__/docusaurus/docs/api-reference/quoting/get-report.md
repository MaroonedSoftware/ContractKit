---
title: "Read from C:\\users\\new\\x, never \"\"\" or */"
sidebar_label: "Read from C:\\users\\new\\x, never \"\"\" or */"
sidebar_position: 1
mdx:
    format: "md"
---

**`GET`** `/reports/{reportId}`

:::note
SDK method: `getReport`
:::

## Attributes

<details>
<summary>Attributes (1)</summary>

| Attribute | Type | Required | Description |
| --- | --- | --- | --- |
| `reportId` | `string` | Yes | Path parameter. |

</details>

## Response

`200 OK` — Returns a [Report](../models/quoting/report.md) object.

Response headers:

| Header | Type | Description |
| ------ | ---- | ----------- |
| `x-month` | `string` *(required)* |  |
