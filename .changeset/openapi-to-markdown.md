---
'@contractkit/cli': minor
---

Add `contractkit openapi-to-markdown <spec>`, which renders an OpenAPI 2.0/3.0/3.1 spec as a single Markdown API reference. The spec is imported to `.ck` in memory and rendered by the `@contractkit/plugin-docs` markdown target, grouped by OpenAPI tag. Options: `-o/--output` (file, or `-` for stdout), `--split`, `--area-label <tag>=<label>`, `--no-comments`.
