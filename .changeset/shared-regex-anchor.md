---
'@contractkit/core': minor
'@contractkit/plugin-typescript': patch
---

Add `anchorRegex`, the one rule for turning a `regex=/.../` constraint into a full-match pattern, and use it in the generated Zod schemas. A pattern with a top-level alternation is now grouped before it is anchored, so `regex=/cat|dog/` emits `/^(?:cat|dog)$/` and no longer accepts `"cats"` or `"hotdog"`.
