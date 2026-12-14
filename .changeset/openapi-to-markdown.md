---
'@contractkit/cli': minor
'@contractkit/openapi-to-ck': minor
'@contractkit/plugin-docs': minor
---

Add `contractkit openapi-to-markdown <spec>`, which renders an OpenAPI 2.0/3.0/3.1 spec as a single Markdown API reference headed by the spec's `info.title`. The spec is imported to `.ck` in memory and rendered by the `@contractkit/plugin-docs` markdown target, grouped by OpenAPI tag. Options: `-o/--output` (file, or `-` for stdout), `--split`, `--area-label <tag>=<label>`, `--no-comments`.

`convertOpenApiToCk` now returns the spec's `title`, and `generateMarkdown` takes an optional `title` for the document heading (default `API Reference`).
