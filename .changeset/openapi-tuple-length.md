---
'@contractkit/plugin-docs': patch
---

The OpenAPI target bounds a `tuple(...)` to its arity with `minItems` and `maxItems`. `prefixItems` alone constrains only the positions present, so the published schema accepted `[]`, a short tuple and one with extra elements, all of which the generated validators reject.
