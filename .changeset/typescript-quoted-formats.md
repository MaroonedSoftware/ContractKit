---
'@contractkit/plugin-typescript': patch
---

A date or time format holding a quoted literal, such as `date(format="yyyy'M'MM")`, no longer breaks the generated schemas, revivers and SDK client.

A request with several content types whose bodies are inline objects now generates a router that compiles. Each schema is bound to a const, since `z.infer<typeof …>` cannot take a call.
