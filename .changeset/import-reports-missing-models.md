---
'@contractkit/openapi-to-ck': patch
---

`import-openapi` warns about a model the generated contracts refer to and never define. Its check of its own output read only errors, and an undefined model is a warning.
