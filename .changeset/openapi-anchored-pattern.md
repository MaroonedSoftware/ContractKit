---
'@contractkit/plugin-docs': patch
---

The OpenAPI target publishes a `regex=/.../` constraint anchored, as the generated validators enforce it. JSON Schema `pattern` is an unanchored search, so `regex=/[a-z]+/` was published as `[a-z]+` and accepted `"ABCa"`; it is now `^[a-z]+$`.
