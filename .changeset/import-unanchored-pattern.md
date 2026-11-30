---
'@contractkit/core': minor
'@contractkit/openapi-to-ck': patch
---

The OpenAPI importer keeps the meaning of an unanchored `pattern`. JSON Schema treats `[a-z]+` as a search, so the spec accepts `"ABCa"`, while a `.ck` `regex=` must match the whole value. Such a pattern is now imported as `regex=/^[\s\S]*[a-z]+/`, which accepts exactly what the spec does, with an `info` note pointing out that the pattern was unanchored. Core gains `regexFromJsonSchemaPattern`, the inverse of `anchorRegex`.
