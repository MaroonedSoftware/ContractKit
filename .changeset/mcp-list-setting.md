---
'@contractkit/core': minor
'@contractkit/plugin-typescript': patch
---

Add `list` to the `mcp` settings block. A settings block lists its tool in `tools/list` as it always has, and `list: false` now keeps the block's settings (the description, the hints, `confirm`) on the operation's handler in the catalog of every operation without listing it, so an operation a meta tool reaches through the catalog can be marked `mcp: { confirm: true, list: false }`. `isMcpTool` is false for it. Without `mcp.catalog` nothing is generated for such an operation. Any value other than `true` or `false` is a compile-time error.
